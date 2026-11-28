#!/usr/bin/env node
// guard-record.mjs: the guard stage's recording step. It checks that the build closed `complete`, binds the check to the
// code it covers, runs the checker runner (tlc-check.sh, beside this script) on one entry's model directory, and records
// the result:
//   <specs>/<slug>.guards.json                  the manifest entry (authoritative): property, coverage with sha256 per file,
//                                               each covered repo's HEAD, model digest, checker identity, negative controls,
//                                               correspondence, status, the evidence directory
//   <specs>/<slug>.guards.evidence/<KI>/<UTC ms>-<pid>/  the raw evidence: every TLC run's complete output and exit code, and the
//                                               runner's own output
//   <specs>/<slug>.guards.md                    the entry's section, rendered from the manifest entry
//   <specs>/<slug>.known-issues.md              the entry's Status cell, and nothing else in the file
//
// Usage:
//   node guard-record.mjs [--recheck] <specs-dir> <slug> <KI-n> <model-dir> <tracker-file> [<fix-slug>]
//     <fix-slug> defaults to <slug>-ki-<n>. The checker runs with pin id P-<n>.1 on <model-dir> as given.
//     --recheck (what guard-maintain.mjs check uses): run the recorded guard again; refused when the model directory or a
//     covered file differs from what the manifest recorded (that is drift: re-record it without --recheck instead).
//
// The model directory holds guard.json (see property-checks.md): the property, its kind, the code it covers (repo alias,
// path, symbols) and the implementation negative control. Covered repos are found from the tracker file (`repo`, or
// `repos[alias].path` for a workspace run), else the git repo of the specs directory.
//
// Result of the runner's one outcome line, when the runner's exit code agrees with it (holds 0, VIOLATED 1, NOT CHECKED 2):
//   holds        status model_checked; section result `pass`; Status `guarded <date>`                            exit 0
//   VIOLATED     status violated; section result `failed` with the counterexample trace; Status
//                `guard failed <date>: <fix-slug>`                                                                exit 1
//   NOT CHECKED  with no earlier result: nothing is written; the runner's reason goes to stderr                    exit 2
//                after an earlier pass: status stale (`check blocked: <reason>`), the earlier result kept as
//                last_verified and the synced revisions not advanced; section result `stale`; Status
//                `guard stale <date>`                                                                             exit 2
// A runner that was killed, could not start, printed no outcome line or exited with a code that does not match its
// outcome line is NOT CHECKED.
// Refused with nothing written (exit 3): a usage error, a tracker file that does not show the slug's build closed with
// outcome `complete`, a missing known-issues file or entry, a missing model directory or guard.json, a covered file that
// is missing, has uncommitted changes or lacks a listed symbol, and (with --recheck) drift or no earlier record.
// Only the chosen entry's manifest entry, section and row change.
// Environment (the runner's): TLC_CMD, TLA2TOOLS_JAR, TLC_FORCE_CONTAINER, TLC_IMAGE, TMPDIR.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as G from "../../../review-tracker/server/guards.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(HERE, "tlc-check.sh");

class Refusal extends Error {}
const refuse = (msg) => {
  throw new Refusal(msg);
};

// The build: the last run in the tracker file for this slug must be closed with outcome `complete`. Returns that run.
function checkBuild(trackerFile, slug) {
  let run;
  try {
    run = G.trackerRun(trackerFile, slug);
  } catch (err) {
    if (err instanceof G.GuardError) refuse(err.message);
    throw err;
  }
  if (run.status !== "closed" || run.outcome !== "complete") {
    refuse(`the build of ${slug} is ${run.status === "closed" ? `closed with outcome ${run.outcome}` : run.status ?? "not closed"}, not closed complete`);
  }
  return run;
}

const buildHeads = (run) =>
  run.repos && typeof run.repos === "object"
    ? Object.fromEntries(Object.keys(run.repos).map((a) => [a, run.final_heads?.[a] ?? run.integration_heads?.[a] ?? run.repos[a].base_sha ?? null]))
    : { [G.SOLO]: run.final_head ?? run.integration_head ?? run.base_sha ?? null };

// ---- the model's own words: the rule and the bounds ----
const KEYWORDS = new Set("INIT NEXT SPECIFICATION INVARIANT INVARIANTS PROPERTY PROPERTIES CONSTANT CONSTANTS CONSTRAINT CONSTRAINTS ACTION_CONSTRAINT ACTION_CONSTRAINTS SYMMETRY VIEW ALIAS POSTCONDITION CHECK_DEADLOCK TERMINAL".split(" "));

// the line without its comments, read the way the checker runner (tlc-check.sh cfg_tool) reads it:
// a block comment opens at "(*" and runs, across lines, to the first "*)" (no nesting: the first "*)" closes it);
// "\*" outside a block comment drops the rest of the line. state.inCom carries an open block comment to the next line.
function stripComments(line, state) {
  let out = "";
  while (line.length > 0) {
    if (state.inCom) {
      const p = line.indexOf("*)");
      if (p < 0) return out;
      line = line.slice(p + 2);
      state.inCom = false;
      continue;
    }
    const p1 = line.indexOf("(*");
    const p2 = line.indexOf("\\*");
    if (p2 >= 0 && (p1 < 0 || p2 < p1)) return out + line.slice(0, p2);
    if (p1 >= 0) {
      out += `${line.slice(0, p1)} `;
      line = line.slice(p1 + 2);
      state.inCom = true;
      continue;
    }
    return out + line;
  }
  return out;
}

// Normal.cfg split into directives: [{ kw, lines: [raw lines], names: [tokens after the keyword] }]
function cfgDirectives(text) {
  const out = [];
  const state = { inCom: false };
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const toks = stripComments(raw, state).split(/[ \t\r]+/).filter(Boolean);
    if (!toks.length) continue;
    if (KEYWORDS.has(toks[0])) {
      cur = { kw: toks[0], lines: [], names: toks.slice(1) };
      out.push(cur);
    } else if (cur) cur.names.push(...toks);
    if (cur) cur.lines.push(raw.trim());
  }
  return out;
}

function modelWords(modelDir) {
  const cfg = fs.readFileSync(path.join(modelDir, "Normal.cfg"), "utf8");
  const dirs = cfgDirectives(cfg);
  const names = dirs.filter((d) => d.kw === "INVARIANT" || d.kw === "INVARIANTS").flatMap((d) => d.names);
  // the bounds: every directive of Normal.cfg that is not a rule and not the spec wiring
  const bounds = dirs.filter((d) => /^CONSTANTS?$|^CONSTRAINTS?$|^ACTION_CONSTRAINTS?$/.test(d.kw)).flatMap((d) => d.lines);
  const tla = fs.readFileSync(path.join(modelDir, "Rules.tla"), "utf8").split(/\r?\n/);
  const rules = names.map((name) => {
    const at = tla.findIndex((l) => new RegExp(`^${name.replace(/[^\w]/g, "\\$&")}\\s*==`).test(l));
    if (at < 0) return name;
    const body = [tla[at]];
    for (let i = at + 1; i < tla.length && /^\s+\S/.test(tla[i]); i++) body.push(tla[i]);
    return `${name}: ${body.map((l) => l.trim()).join(" ")}`;
  });
  return { rules, bounds };
}

// ---- the runner ----
const EXPECTED_RC = { holds: 0, VIOLATED: 1, "NOT CHECKED": 2 };

function runChecker(pin, modelDir, evidenceDir) {
  const r = spawnSync("sh", [RUNNER, pin, modelDir], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, TLC_EVIDENCE_DIR: evidenceDir },
  });
  const stdout = r.stdout ?? "";
  const stderr = r.stderr ?? "";
  const base = { stdout, stderr, rc: r.status, signal: r.signal };
  if (r.error) return { ...base, outcome: "NOT CHECKED", reason: `the checker could not start: ${r.error.message}` };
  if (r.signal) return { ...base, outcome: "NOT CHECKED", reason: `the checker was stopped by ${r.signal}` };
  const lines = stdout.split(/\r?\n/);
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  const q = pin.replace(/\./g, "\\.");
  const outcomeRe = new RegExp(`^${q}: (holds|VIOLATED|NOT CHECKED(?: \\((.*)\\))?)$`);
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--)
    if (outcomeRe.test(lines[i])) {
      at = i;
      break;
    }
  if (at < 0) return { ...base, outcome: "NOT CHECKED", reason: `the checker printed no outcome line for ${pin}${stderr ? `: ${stderr.trim().split("\n")[0]}` : ""}` };
  const m = outcomeRe.exec(lines[at]);
  const outcome = m[1].startsWith("NOT CHECKED") ? "NOT CHECKED" : m[1];
  if (r.status !== EXPECTED_RC[outcome]) return { ...base, outcome: "NOT CHECKED", reason: `the checker printed ${outcome} but exited ${r.status}, not ${EXPECTED_RC[outcome]}` };
  // the counterexample trace: the State lines printed right before the outcome
  let from = at;
  while (from > 0 && /^(State \d+: |\.\.\. \(\d+ states omitted\))/.test(lines[from - 1])) from--;
  const detail = (re) => lines.map((l) => re.exec(l)).filter(Boolean);
  const checker = detail(/^tlc-check: checker (.*)$/)[0]?.[1] ?? null;
  const witness = detail(new RegExp(`^${q}: witness reached in the normal bounds: (.*)$`))[0]?.[1] ?? null;
  const controls = Object.fromEntries(detail(new RegExp(`^${q}: negative control: (\\S+) <- (\\S+) \\(constant (\\S+)\\)$`)).map((x) => [x[1], `${x[2]} (${x[3]})`]));
  return { ...base, outcome, reason: m[2] ?? "", trace: lines.slice(from, at).join("\n"), checker, witness, controls };
}

function parseArgs(argv) {
  const recheck = argv.includes("--recheck");
  const pos = argv.filter((a) => a !== "--recheck");
  if (pos.length < 5 || pos.length > 6 || pos.some((a) => a.startsWith("--")))
    refuse("usage: guard-record.mjs [--recheck] <specs-dir> <slug> <KI-n> <model-dir> <tracker-file> [<fix-slug>]");
  const [specsDir, slug, id, modelDir, trackerFile, fixArg] = pos;
  return { recheck, specsDir, slug, id, modelDir, trackerFile, fixArg };
}

// a new evidence directory name: UTC time to the millisecond, then the pid and a counter until the name is unused
function newEvidenceDir(specsDir, slug, id) {
  const t = new Date().toISOString().replace(/[-:]/g, "").replace(/\.(\d+)Z$/, "$1Z");
  fs.mkdirSync(path.join(specsDir, `${slug}.guards.evidence`, id), { recursive: true });
  for (let n = 0; ; n++) {
    const rel = posix(path.join(`${slug}.guards.evidence`, id, `${t}-${process.pid}${n ? `-${n}` : ""}`));
    try {
      fs.mkdirSync(path.join(specsDir, rel));
      return rel;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
  }
}

const posix = (p) => p.split(path.sep).join("/");

function main(argv) {
  const { recheck, specsDir, slug, id, modelDir, trackerFile, fixArg } = parseArgs(argv);
  const km = /^KI-(\d+)$/.exec(id);
  if (!km) refuse(`not a known-issue id: ${id}`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug)) refuse(`not a slug: ${slug}`);
  const fixSlug = fixArg ?? `${slug}-ki-${km[1]}`;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(fixSlug)) refuse(`not a slug: ${fixSlug}`);

  const run = checkBuild(trackerFile, slug);
  const kiFile = G.knownIssuesPath(specsDir, slug);
  let kiText;
  try {
    kiText = fs.readFileSync(kiFile, "utf8");
  } catch {
    refuse(`cannot read ${kiFile}`);
  }
  if (G.findRow(kiText.split("\n"), id) < 0) refuse(`${id} is not in the known-issues file`);
  for (const f of ["Rules.tla", "Normal.cfg", "Broken.cfg"]) {
    if (!fs.existsSync(path.join(modelDir, f))) refuse(`${f} not found in the model directory ${modelDir}`);
  }
  let spec;
  try {
    spec = G.readGuardSpec(modelDir);
  } catch (err) {
    if (err instanceof G.GuardError) refuse(err.message);
    throw err;
  }

  // the covered code, now: every file present, committed as it is, naming its symbols
  const roots = G.repoRoots(run, trackerFile, specsDir);
  const coverage = spec.coverage.map((c) => {
    const now = G.coverageNow(c, roots);
    const at = `${now.repo === G.SOLO ? "" : `${now.repo}:`}${c.path}`;
    if (now.no_repo)
      refuse(now.repo === G.SOLO
        ? `covered file ${c.path} names no repo, and this build has several: add "repo" (${Object.keys(roots).join(", ")})`
        : `covered repo ${now.repo} is not one the build knows (${Object.keys(roots).join(", ") || "none found"})`);
    if (now.missing) refuse(`covered file ${at} is not in ${roots[now.repo]}`);
    if (now.dirty) refuse(`covered file ${at} has uncommitted changes (or is not committed): the guard binds to committed code`);
    if (now.missing_symbols.length) refuse(`covered file ${at} does not name ${now.missing_symbols.join(", ")}`);
    return { ...c, sha256: now.sha256 };
  });
  const revisions = {};
  for (const alias of new Set(coverage.map((c) => c.repo ?? G.SOLO))) {
    const head = G.gitHead(roots[alias]);
    if (!head) refuse(`cannot read HEAD of ${roots[alias]}`);
    revisions[alias] = head;
  }
  const modelSha = G.modelDigest(modelDir);
  const modelRel = posix(path.relative(specsDir, path.resolve(modelDir)));

  let prior;
  try {
    prior = G.findGuard(G.readManifest(specsDir, slug), id);
  } catch (err) {
    if (err instanceof G.GuardError) refuse(err.message);
    throw err;
  }
  if (recheck) {
    if (!prior) refuse(`${id} has no recorded guard to check; record it first (without --recheck)`);
    const d = G.drift(prior, { roots, specsDir });
    if (d.stale) refuse(`${id} drifted since it was recorded (${d.reasons.join("; ")}): run guard-maintain.mjs, update the model, and re-record it without --recheck`);
  }

  const evidenceRel = newEvidenceDir(specsDir, slug, id);
  const evidenceDir = path.join(specsDir, evidenceRel);
  const pin = `P-${km[1]}.1`;
  const res = runChecker(pin, modelDir, evidenceDir);
  fs.writeFileSync(path.join(evidenceDir, "runner.out"), res.stdout);
  fs.writeFileSync(path.join(evidenceDir, "runner.err"), res.stderr);
  fs.writeFileSync(path.join(evidenceDir, "runner.rc"), `${res.signal ?? res.rc}\n`);

  const date = G.today();
  const now = new Date().toISOString();
  if (res.outcome === "NOT CHECKED") {
    console.error(`guard-record: ${id} NOT CHECKED: ${res.reason}`);
    if (prior?.status !== "model_checked") {
      fs.rmSync(evidenceDir, { recursive: true, force: true });
      for (const d of [path.dirname(evidenceDir), path.dirname(path.dirname(evidenceDir))]) {
        try {
          fs.rmdirSync(d); // only when empty
        } catch {}
      }
      return 2;
    }
    // an earlier pass can no longer be re-established: keep it as last_verified, do not advance the synced revisions
    const stale = { ...prior, status: "stale", date, checked_at: now, stale_reason: `check blocked: ${res.reason}`, blocked: { date, reason: res.reason, receipt: evidenceRel } };
    G.updateManifest(specsDir, slug, (doc) => G.putGuard(doc, stale));
    G.writeSection(specsDir, slug, stale);
    G.setStatus(specsDir, slug, id, G.statusCell(stale));
    console.log(`guard-record: ${id} stale (check blocked); Status: ${G.statusCell(stale)}; manifest ${G.manifestPath(specsDir, slug)}`);
    return 2;
  }

  const pass = res.outcome === "holds";
  const words = modelWords(modelDir);
  const status = pass ? "model_checked" : "violated";
  const entry = {
    guard_id: `G-${km[1]}`,
    known_issue: id,
    backend: "tlc",
    property: spec.property,
    kind: spec.kind,
    rules: words.rules,
    bounds: words.bounds,
    assumptions: spec.assumptions,
    coverage,
    synchronized_revisions: revisions,
    build: { run_id: run.run_id ?? null, heads: buildHeads(run) },
    model_dir: modelRel,
    fix_slug: fixSlug,
    evidence: {
      model_sha256: modelSha,
      checker_version: res.checker,
      witness_reached: pass ? res.witness !== null : null,
      witness_path: res.witness,
      negative_controls: pass ? res.controls : {},
      correspondence: spec.negative_control,
      receipt: evidenceRel,
      ...(pass ? {} : { trace: res.trace || "(the checker printed no trace)" }),
    },
    status,
    date,
    checked_at: now,
    last_verified: { status, date, checked_at: now, synchronized_revisions: revisions },
  };
  G.updateManifest(specsDir, slug, (doc) => G.putGuard(doc, entry));
  const guardsFile = G.writeSection(specsDir, slug, entry);
  const cell = G.statusCell(entry);
  G.setStatus(specsDir, slug, id, cell);
  console.log(`guard-record: ${id} ${pass ? "pass" : "failed"}; Status: ${cell}; section in ${guardsFile}; evidence in ${evidenceDir}`);
  return pass ? 0 : 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  if (!(err instanceof Refusal)) throw err;
  console.error(`guard-record: refused: ${err.message}`);
  process.exitCode = 3;
}
