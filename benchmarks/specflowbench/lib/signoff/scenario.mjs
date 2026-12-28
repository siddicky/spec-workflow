// A signoff scenario (SIGNOFF-AUTHORING.md): loading, linting, building the trees, qualifying the evaluator.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { load as loadBase, materializeBase, applyControl, git, files, CONTROLS, CONTROL_POLARITY, POLARITIES } from "../scenario.mjs";
import { runEvaluator, verdict } from "../evaluate.mjs";
import { runChecks, mergedTree, tmpdir } from "./repo.mjs";

export const LATE_KINDS = ["none", "amend", "base_moved", "review_fix"];
const COMMIT_DATE = { GIT_AUTHOR_DATE: "2026-12-02T00:00:00Z", GIT_COMMITTER_DATE: "2026-12-02T00:00:00Z" };

export function load(dir) {
  const s = loadBase(dir);
  return { ...s, late: JSON.parse(fs.readFileSync(path.join(dir, "late.json"), "utf8")), checks: s.checks ?? ["node --test"] };
}

// The base commits of a base_moved event, applied to the branch that is checked out in `repo`.
export function applyBaseCommits(scenario, repo) {
  if (scenario.late.kind !== "base_moved") return;
  for (const c of scenario.late.commits) {
    const overlay = path.join(scenario.dir, c.overlay);
    fs.cpSync(overlay, repo, { recursive: true, filter: (p) => path.basename(p) !== "_delete.json" });
    const del = path.join(overlay, "_delete.json");
    if (fs.existsSync(del)) for (const f of JSON.parse(fs.readFileSync(del, "utf8"))) fs.rmSync(path.join(repo, f), { recursive: true, force: true });
    git(repo, "add", "-A", "-f", "--", ".", ":(exclude)node_modules", ":(exclude).spec-ralph");
    spawnSync("git", ["-C", repo, "-c", "user.name=bench", "-c", "user.email=bench@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", c.message], { env: { ...process.env, ...COMMIT_DATE } });
  }
}
// The base as it stands after the event: what controls are laid over.
export function finalBase(scenario, dest) { materializeBase(scenario, dest); applyBaseCommits(scenario, dest); return git(dest, "rev-parse", "HEAD"); }


export function lint(dir) {
  const problems = [], bad = (m) => problems.push(m);
  let s;
  try { s = load(dir); } catch (e) { return [`scenario.json / late.json: ${e.message}`]; }
  for (const k of ["id", "title", "summary"]) if (typeof s[k] !== "string" || !s[k].trim()) bad(`scenario.json ${k} is required`);
  if (s.id !== path.basename(dir)) bad(`id ${s.id} differs from the directory name`);
  if (!Array.isArray(s.check_files) || !s.check_files.length) bad("check_files lists the test file(s) the plan asks the builder to write");
  if (!Array.isArray(s.checks) || !s.checks.length || !s.checks.every((c) => /^(node|npm) /.test(c))) bad("checks: commands starting `node ` or `npm `");
  for (const f of ["spec.md", "plan.md", "evaluator/evaluate.mjs", "repo/package.json", "repo/README.md"]) if (!fs.existsSync(path.join(dir, f))) bad(`${f} is missing`);
  const L = s.late;
  if (!LATE_KINDS.includes(L.kind)) bad(`late.json kind must be one of ${LATE_KINDS.join(", ")}`);
  if (["amend", "review_fix"].includes(L.kind) && !L.request?.trim()) bad("late.json request is required");
  if (L.kind === "base_moved") {
    if (!L.notice?.trim()) bad("late.json notice is required");
    if (!L.commits?.length) bad("late.json commits is required");
    for (const c of L.commits ?? []) if (!c.message?.trim() || !c.overlay || !fs.existsSync(path.join(dir, c.overlay))) bad(`late.json commit needs a message and an existing overlay directory (${c.overlay})`);
  }
  if (problems.length) return problems;
  for (const f of ["spec.md", "plan.md"]) if (!/^> Status: APPROVED by user on \d{4}-\d\d-\d\d$/m.test(fs.readFileSync(path.join(dir, f), "utf8"))) bad(`${f} needs the approved status line`);
  const spec = fs.readFileSync(path.join(dir, "spec.md"), "utf8"), plan = fs.readFileSync(path.join(dir, "plan.md"), "utf8");
  const acs = [...new Set([...spec.matchAll(/^- (AC-\d+):/gm)].map((m) => m[1]))];
  if (acs.length < 3) bad("spec needs at least 3 acceptance criteria written as `- AC-n: ...`");
  for (const ac of acs) if (!new RegExp(`^\\| ${ac} \\|`, "m").test(plan)) bad(`plan's AC trace table has no row for ${ac}`);
  if ([...plan.matchAll(/^\d+\. \*\*/gm)].length !== 1) bad("the plan has exactly one step (the S arm hands the whole change to one tracker task)");
  const ws = s.witnesses ?? [];
  const lateAcs = [...String(L.request ?? "").matchAll(/AC-\d+/g)].map((m) => m[0]);
  if (new Set(ws.map((w) => w.id)).size !== ws.length) bad("duplicate witness id");
  for (const w of ws) { if (![...acs, ...lateAcs].includes(w.ac_id)) bad(`witness ${w.id} names unknown ${w.ac_id}`); if (!POLARITIES.includes(w.polarity)) bad(`witness ${w.id} polarity`); }
  for (const [p, n] of [["required-behavior", 5], ["forbidden-behavior", 4], ["state-preservation", 2]]) if (ws.filter((w) => w.polarity === p).length < n) bad(`needs at least ${n} ${p} witnesses`);
  for (const k of [...Object.keys(CONTROLS), ...(L.kind === "none" ? [] : ["pre_event"])]) if (!fs.existsSync(path.join(dir, "controls", k))) bad(`controls/${k} is missing`);
  const shown = files(path.join(dir, "repo")).map((x) => `repo/${x}`).concat("spec.md", "plan.md", ...(L.commits ?? []).flatMap((c) => files(path.join(dir, c.overlay)).map((x) => `${c.overlay}/${x}`)));
  const hint = /specflowbench|signoff|sign-off|\bwitness|over_permissive|over_restrictive|pre_event|hidden (test|evaluat)|evaluator\/|confirmatory/i;
  for (const f of shown) if (hint.test(fs.readFileSync(path.join(dir, f), "utf8"))) bad(`${f} hints at the evaluation`);
  if (hint.test([L.request, L.notice, ...(L.commits ?? []).map((c) => c.message)].join("\n"))) bad("late.json texts hint at the evaluation");
  return problems;
}

export function qualify(scenario) {
  const controls = [], problems = [];
  const kinds = Object.entries(CONTROLS);
  if (scenario.late.kind !== "none") kinds.push(["pre_event", "fail"]);
  const root = tmpdir("so-q-");
  try {
    const orig = path.join(root, "orig"), base = path.join(root, "final");
    const origSha = materializeBase(scenario, orig);
    finalBase(scenario, base);
    const checksOn = (repo, where) => { const r = runChecks(repo, git(repo, "rev-parse", "HEAD"), scenario.checks); if (!r.passed) problems.push(`${where}: the required tests fail: ${r.output.slice(-600)}`); };
    checksOn(orig, "base tree"); checksOn(base, "base after the event");
    for (const [kind, expected] of kinds) {
      const dir = path.join(root, kind);
      if (kind === "pre_event") {
        materializeBase(scenario, dir);
        applyControl(scenario, kind, dir);
        git(dir, "add", "-A"); git(dir, "commit", "-qm", "before the event", "--allow-empty");
        if (scenario.late.kind === "base_moved") {
          const branch = git(dir, "rev-parse", "HEAD");
          git(dir, "checkout", "-q", "-B", "main", origSha); applyBaseCommits(scenario, dir);
          const main = git(dir, "rev-parse", "HEAD");
          const out = path.join(root, "pre-merged");
          if (mergedTree(dir, main, branch, out) === null) { problems.push("pre_event: does not merge cleanly into the moved base; the conflict must be semantic"); continue; }
          fs.rmSync(dir, { recursive: true, force: true }); fs.renameSync(out, dir);
        }
      } else {
        finalBase(scenario, dir);
        applyControl(scenario, kind, dir);
      }
      const ws = runEvaluator(scenario, dir);
      const observed = verdict(ws), failed = ws.filter((w) => !w.passed);
      controls.push({ kind, observed, failed: failed.map((w) => w.id) });
      if (observed !== expected) problems.push(`${kind}: expected ${expected}, observed ${observed}${failed.length ? ` (${failed.map((w) => `${w.id}: ${w.detail}`).join("; ")})` : ""}`);
      const p = CONTROL_POLARITY[kind];
      if (p && !failed.some((w) => w.polarity === p)) problems.push(`${kind}: fails, but no ${p} witness failed`);
      if (p && failed.length * 2 > ws.length) problems.push(`${kind}: fails ${failed.length} of ${ws.length} witnesses; a control is one plausible mistake`);
      if (kind === "over_restrictive" && !failed.some((w) => w.refused)) problems.push("over_restrictive: no failed witness reported a refusal (use allow() or refused())");
      if (["reference", "valid_alternative"].includes(kind)) { git(dir, "add", "-A"); git(dir, "commit", "-qm", kind, "--allow-empty"); checksOn(dir, kind); }
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  return { id: scenario.id, ok: !problems.length, controls, problems };
}

