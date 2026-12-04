#!/usr/bin/env node
// Generator for calibration/routing-fixture.json (routing-v1): real executor calls of closed implement runs.
//
//   node make-routing-fixture.mjs --run <tracker.json>:<repo path> [--run <tracker.json>:<repo path> ...] [--out <file>]
//
// Each tracker is read only (never written) and must be a closed run. A lane's history mixes two kinds of entry: an iteration
// entry (`iter` and `head_sha`) and an attestation entry (`attest` and `reviewed_iter`, no `head_sha`).
//   head     the iteration's `head_sha`
//   base     the previous iteration entry's `head_sha` (the lane's `start_from` for the first); an attestation entry between
//            two iteration entries is not an iteration, so it never becomes a base
//   verdict  the attestation entry whose `reviewed_iter` equals the iteration's `iter` (the last one when there are several)
// An iteration with no such attestation is counted `unattested` (checked first); one whose base or head commit is missing from
// the repository is counted `missing_commits`; neither becomes an item. The diffstat is `git -C <repo> diff --numstat
// <base>..<head>` as IC-5a rows ({path, added, removed}, null counts for a binary file).
//
// Each item holds `state`, the 11-key IC-5 executor request state from the router's own `buildLaneState(input, "executor")`
// (the executor state carries no diffstat, so `diffstat` sits beside it), the attestation's `verdict` and the PD-9 `label`,
// derived by rule from that iteration's own verdict and diffstat (`label_source: "derived"`; not an operator label):
//   PARTIAL or NOT-FIXED                                   high
//   FIXED on the lane's first attested iteration with a
//     tests/docs-only diff or at most 50 changed lines     quick
//   every other FIXED                                      standard
//
// The state is rebuilt as the router would have seen it when the iteration was assigned: `reviews` and `streak` count the
// task's attestation entries (all of its lanes) recorded before the iteration's own entry; `streak` is the run of PARTIAL or
// NOT-FIXED since the last FIXED; `integrity_flags` is the number of test-integrity flags (likely_weakened, test_disabled,
// unclear) on the previous iteration entry of the lane (0 for the first). `stakes` are the "Never acceptable" lines of the
// `## Stakes` section of the spec beside the plan (PD-11), else of the plan itself, else "". A binary row (null counts) adds 0
// lines to the 50-line rule.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..");
const { buildLaneState, ROUTING_QSET } = await import(path.join(SERVER, "router.mjs"));
const { validate, EXECUTOR_STATE_SCHEMA } = await import(path.join(SERVER, "router-schema.mjs"));
const { TEST_PATH_RE } = await import(path.join(SERVER, "test-paths.mjs"));

const DOC_PATH_RE = /(^|\/)(docs?)\/|\.(md|mdx|rst|txt|adoc)$/i; // as impl.mjs
const VERDICTS = ["FIXED", "PARTIAL", "NOT-FIXED"];
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function fail(message) {
  process.stderr.write(`make-routing-fixture: ${message}\n`);
  process.exit(1);
}

function git(repo, args) {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}
// The commit `rev` names in `repo`, or null (a missing sha, or a branch name that no longer exists).
function commitOf(repo, rev) {
  if (typeof rev !== "string" || !rev) return null;
  try {
    return git(repo, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]).trim() || null;
  } catch {
    return null;
  }
}

export function parseNumstat(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(line);
    if (!m) throw new Error(`unreadable numstat line: ${line}`);
    rows.push({ path: m[3], added: m[1] === "-" ? null : Number(m[1]), removed: m[2] === "-" ? null : Number(m[2]) });
  }
  return rows;
}

// The "Never acceptable" lines of the `## Stakes` section of `file` (a line that is exactly `## Stakes`), or null when the file or
// the section is missing. A line starting `- Never acceptable` starts an entry; its indented continuation lines belong to it.
function stakesOf(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const lines = text.split("\n");
  const at = lines.findIndex((l) => l.replace(/\r$/, "") === "## Stakes");
  if (at < 0) return null;
  const out = [];
  let inEntry = false;
  for (const raw of lines.slice(at + 1)) {
    const l = raw.replace(/\r$/, "");
    if (/^## /.test(l)) break;
    if (/^\s*[-*]\s*Never acceptable\b/i.test(l)) {
      out.push(l.trim());
      inEntry = true;
    } else if (/^\s*[-*]\s/.test(l) || l.trim() === "") inEntry = false;
    else if (inEntry) out.push(l.trim());
  }
  return out;
}

function stakesFor(planPath) {
  if (typeof planPath !== "string" || !planPath) return "";
  const spec = planPath.replace(/\.plan\.md$/, ".md");
  const fromSpec = spec !== planPath ? stakesOf(spec) : null;
  const lines = fromSpec ?? stakesOf(planPath) ?? [];
  return lines.join("\n");
}

const flagCount = (flags) => (isObj(flags) ? ["likely_weakened", "test_disabled", "unclear"].reduce((n, k) => n + (Array.isArray(flags[k]) ? flags[k].length : 0), 0) : 0);
const isIteration = (h) => isObj(h) && Number.isInteger(h.iter) && typeof h.head_sha === "string" && h.head_sha !== "";
const isAttestation = (h) => isObj(h) && typeof h.attest === "string" && Number.isInteger(h.reviewed_iter) && !("head_sha" in h && h.head_sha);

function labelOf(verdict, firstAttested, diffstat) {
  if (verdict !== "FIXED") return "high";
  const lines = diffstat.reduce((n, r) => n + (r.added ?? 0) + (r.removed ?? 0), 0);
  const testsDocsOnly = diffstat.length > 0 && diffstat.every((r) => TEST_PATH_RE.test(r.path) || DOC_PATH_RE.test(r.path));
  return firstAttested && (testsDocsOnly || lines <= 50) ? "quick" : "standard";
}

// One tracker and its repository -> {source, items}.
export function itemsFromRun(trackerFile, repo) {
  const raw = fs.readFileSync(trackerFile);
  const sha = crypto.createHash("sha256").update(raw).digest("hex");
  const t = JSON.parse(raw.toString("utf8"));
  if (!isObj(t) || (t.kind !== undefined && t.kind !== "implement")) throw new Error(`${trackerFile}: not an implement-run tracker`);
  if (t.status !== "closed") throw new Error(`run ${t.run_id ?? trackerFile} is not closed (status ${JSON.stringify(t.status ?? null)}): a calibration fixture reads closed runs only`);
  if (!Array.isArray(t.lanes)) throw new Error(`${trackerFile}: no lanes`);
  let repoHead;
  try {
    repoHead = git(repo, ["rev-parse", "HEAD"]).trim();
  } catch (e) {
    throw new Error(`${repo}: not a git repository (${String(e.stderr || e.message).trim()})`);
  }
  const tasks = new Map((Array.isArray(t.tasks) ? t.tasks : []).filter(isObj).map((k) => [k.id, k]));
  const stakes = stakesFor(t.plan_path);
  // every attestation of a task across its lanes, for the review counts as of an iteration
  const attestsByTask = new Map();
  for (const l of t.lanes) for (const h of l.history ?? []) if (isAttestation(h) && VERDICTS.includes(h.attest)) {
    if (!attestsByTask.has(l.task_id)) attestsByTask.set(l.task_id, []);
    attestsByTask.get(l.task_id).push({ ts: Date.parse(h.ts), verdict: h.attest });
  }

  const source = { tracker_sha256: sha, run_id: t.run_id ?? null, repo_head: repoHead, iterations: 0, included: 0, unattested: 0, missing_commits: 0 };
  const items = [];
  for (const lane of t.lanes) {
    const history = Array.isArray(lane.history) ? lane.history : [];
    const iterations = history.filter(isIteration);
    const attested = (h) => history.filter((a) => isAttestation(a) && a.reviewed_iter === h.iter && VERDICTS.includes(a.attest)).at(-1) ?? null;
    const firstAttestedIter = iterations.find((h) => attested(h))?.iter ?? null;
    let prev = null;
    for (const h of iterations) {
      const baseRev = prev ? prev.head_sha : lane.start_from;
      const before = prev;
      prev = h;
      source.iterations += 1;
      const att = attested(h);
      if (!att) {
        source.unattested += 1;
        continue;
      }
      const base = commitOf(repo, baseRev);
      const head = commitOf(repo, h.head_sha);
      if (!base || !head) {
        source.missing_commits += 1;
        continue;
      }
      const diffstat = parseNumstat(git(repo, ["diff", "--numstat", `${base}..${head}`]));
      const seen = (attestsByTask.get(lane.task_id) ?? []).filter((a) => a.ts < Date.parse(h.ts)).sort((a, b) => a.ts - b.ts);
      let streak = 0;
      for (const a of seen) streak = a.verdict === "FIXED" ? 0 : streak + 1;
      const task = tasks.get(lane.task_id) ?? {};
      const state = buildLaneState(
        { task_id: lane.task_id, title: task.title ?? "", step_text: task.step_text, files: task.files, stakes, role: "executor", iteration: h.iter, reviews: seen.length, streak, integrity_flags: flagCount(before?.integrity_flags) },
        "executor",
      );
      const checked = validate(EXECUTOR_STATE_SCHEMA, state);
      if (!checked.ok) throw new Error(`${trackerFile}: lane ${lane.id} iteration ${h.iter}: state is not a valid executor state: ${checked.errors[0]}`);
      source.included += 1;
      items.push({
        tracker_sha256: sha,
        task_id: lane.task_id,
        lane: lane.id,
        iter: h.iter,
        state,
        diffstat,
        verdict: att.attest,
        label: labelOf(att.attest, h.iter === firstAttestedIter, diffstat),
        label_source: "derived",
      });
    }
  }
  return { source, items };
}

function main(argv) {
  const runs = [];
  let out = path.join(HERE, "routing-fixture.json");
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") out = argv[++i] ?? fail("--out needs a file");
    else if (argv[i] === "--run") {
      while (i + 1 < argv.length && !argv[i + 1].startsWith("--")) runs.push(argv[++i]);
    } else fail(`unknown argument ${argv[i]}`);
  }
  if (!runs.length) fail("usage: make-routing-fixture.mjs --run <tracker.json>:<repo path> [--run ...] [--out <file>]");
  const parts = runs.map((r) => {
    const at = r.indexOf(":");
    if (at <= 0 || at === r.length - 1) fail(`--run ${r}: expected <tracker.json>:<repo path>`);
    return [r.slice(0, at), r.slice(at + 1)];
  });
  const sources = [];
  const items = [];
  try {
    for (const [tracker, repo] of parts) {
      const r = itemsFromRun(path.resolve(tracker), path.resolve(repo));
      sources.push(r.source);
      items.push(...r.items);
    }
  } catch (e) {
    fail(e.message); // nothing is written when any run is refused
  }
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify({ qset: ROUTING_QSET, source: sources, items }, null, 2)}\n`);
  const labels = {};
  for (const it of items) labels[it.label] = (labels[it.label] ?? 0) + 1;
  console.log(`${out}: ${items.length} items from ${sources.length} run(s) (${sources.map((s) => `${s.included}/${s.iterations} included, ${s.unattested} unattested, ${s.missing_commits} missing commits`).join("; ")}); labels ${JSON.stringify(labels)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
