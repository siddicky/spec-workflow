#!/usr/bin/env node
// Mutants as negative controls for the property suites: a suite that cannot fail on a broken tracker proves nothing.
//
// Each test/mutants/<id>.json is {id, file, find, replace, set, note, expect} (a mutant may also carry `corpus` and `fix`):
//   id       the file name without .json
//   file     the tracker file to mutate: bin/..., server/... or companions/... (never test/: the oracles are not mutable)
//   find     text that must occur exactly once in `file`; `replace` takes its place
//   set      "tuning" | "history" | "heldout"
//   expect   what must happen, so that every outcome is bound to an expectation:
//     {outcome: "killed", by: {kind: "node-test", file, test[, match]}}
//         the test named `test` of test/<file> is among the failing tests (and its failure matches `match`, a regex string, when given)
//     {outcome: "killed", by: {kind: "impl-seq", mode: "inproc"|"real", gen: 1|2, from, count, match}}
//         a sequence of impl-seq.mjs fails with a message matching `match` (a regex string)
//     {outcome: "survived", under: <one of the two forms above, without match>, reason}
//         the named suite runs on the mutant and passes
//   corpus   optional: tapes of test/corpus/impl-seq that must still fail on the mutant (a tape that replays on the clean tracker
//            proves nothing unless it still reaches the scenario it was kept for). For an impl-seq kill the tape must fail with a message
//            matching the kill's `match` too (the same failure class; the literal message carries seed-specific numbers and ids)
//   fix      optional, a history mutant's {commit, ref, defect}: the fix it reverses (checked against R-golden's fix-hunks fixture by mutants-history.test.mjs)
//
// Each tracker copy is a directory under os.tmpdir() (made with makeTrackerCopy, so it holds the .rt-tracker-copy marker of R-env) with
// bin/, server/ (server/node_modules linked), test/ (copied, test/node_modules linked) and companions/. A node-test kill or survivor
// runs the copy's own test/<file>, so a test that imports ../server/ or ../bin/ (or reaches them through helpers/pbt.mjs's default
// root, which is the directory two levels above the helper) exercises the mutated code, never the checkout. The clean pass checks
// that: a marker written into the copy's server/ and bin/ is read back through a test's relative import.
//
// Results, one per mutant: killed, survived or error. An error is: a failure that does not match the expectation, a crash, a suite that did
// not start (or ran no test, or whose named test was skipped, todo or absent), `find` not matching exactly once, a file that does not
// parse, and a malformed mutant file. The run exits non-zero on any error, on any outcome that differs from `expect.outcome`, and on a clean
// copy that fails a suite. An impl-seq kill must replay: the counterexample tape it wrote fails again on the mutant (with the same
// message) and passes on the clean copy. A node-test kill must replay: the named test re-run alone fails on the mutant and passes clean.
//
// usage: node mutants-run.mjs [--set tuning|history|heldout|all] [--only <id>] [--clean-only] [--dir <mutants dir>]
//                             [--overlay <dir of extra test files copied into every copy's test/>]
//                             [--artifacts <dir: the counterexample tape of every impl-seq kill (<id>.tape.json) and mutants.json go there>] [--verbose]
// Output lines: CLEAN ... (one per suite, then `CLEAN {"suites":n,"failed":m}`), PROBE ..., MUTANT <id> [<set>] <outcome>: <detail>,
// REPLAY <id> ..., CORPUS <id> ..., `MUTANTS {...}`, PASS:/FAIL: per expectation and a last line "N passed, M failed" (the run-all shard format).
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CHILD_ENV_SCRUBBED, childEnv, executedCount, tapCounts, TODO_BODY_ARGS } from "./helpers/node-report.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.resolve(HERE, "..");
// this process is itself a child of a test or a shard: it takes no override from them either (R-child)
for (const k of Object.keys(process.env)) if (CHILD_ENV_SCRUBBED.test(k)) delete process.env[k];
const { makeTrackerCopy } = await import(pathToFileURL(path.join(HERE, "helpers", "pbt.mjs")).href);

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const arg = (name, def) => { const i = argv.indexOf(`--${name}`); return i < 0 ? def : argv[i + 1]; };
const SET = arg("set", "tuning");
const ONLY = arg("only");
const VERBOSE = flag("verbose");
const CLEAN_ONLY = flag("clean-only");
const MUTANTS_DIR = path.resolve(arg("dir", path.join(HERE, "mutants")));
const OVERLAY = arg("overlay") ? path.resolve(arg("overlay")) : null;
const ARTIFACTS = arg("artifacts") ? path.resolve(arg("artifacts")) : null;
if (ARTIFACTS) fs.mkdirSync(ARTIFACTS, { recursive: true });
const JOBS = Math.max(1, Number(process.env.RT_MUTANTS_JOBS ?? 4) || 4);
const TIMEOUT_MS = Number(process.env.RT_MUTANTS_TIMEOUT_MS ?? 900000);
const SETS = ["tuning", "history", "heldout"];
if (!["all", ...SETS].includes(SET)) { console.log(`FAIL: --set ${SET}: expected tuning, history, heldout or all`); process.exit(2); }

const COPIES = [];
process.on("exit", () => { if (!process.env.RT_MUTANTS_KEEP) for (const d of COPIES) fs.rmSync(d, { recursive: true, force: true }); });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));

const oneLine = (s, n = 300) => String(s).replace(/\s+/g, " ").trim().slice(0, n);

// ---------------------------------------------------------------------------------------------------------------- the mutant files
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isRegexString = (s) => { if (typeof s !== "string" || s === "") return false; try { new RegExp(s); return true; } catch { return false; } };
const isRel = (p, root) => typeof p === "string" && p !== "" && !path.isAbsolute(p) && !p.split(/[\\/]/).includes("..") && (!root || p.startsWith(`${root}/`));
const onlyKeys = (o, keys, what, problems) => { for (const k of Object.keys(o)) if (!keys.includes(k)) problems.push(`${what} has the unknown key ${JSON.stringify(k)}`); };

// the suite a `by` or `under` names; problems are appended to `problems`
function checkSuite(s, what, { kill }, problems) {
  if (!isObj(s)) { problems.push(`${what} is not an object`); return; }
  if (s.kind === "node-test") {
    onlyKeys(s, kill ? ["kind", "file", "test", "match"] : ["kind", "file", "test"], what, problems);
    if (typeof s.file === "string") s.file = s.file.replace(/^test\//, ""); // test/<file> and <file> name the same test file
    if (!isRel(s.file) || !/\.m?js$/.test(s.file)) problems.push(`${what}.file must be a relative path of a test file`);
    else if (!OVERLAY_FILES.has(s.file) && !fs.existsSync(path.join(RT, "test", s.file))) problems.push(`${what}.file ${s.file} is not a test file`);
    if (typeof s.test !== "string" || s.test === "") problems.push(`${what}.test must name a test`);
    if (s.match !== undefined && !isRegexString(s.match)) problems.push(`${what}.match must be a regex string`);
  } else if (s.kind === "impl-seq") {
    onlyKeys(s, kill ? ["kind", "mode", "gen", "from", "count", "match"] : ["kind", "mode", "gen", "from", "count"], what, problems);
    if (!["inproc", "real"].includes(s.mode)) problems.push(`${what}.mode must be inproc or real`);
    if (![1, 2].includes(s.gen)) problems.push(`${what}.gen must be 1 or 2`);
    for (const k of ["from", "count"]) if (!Number.isInteger(s[k]) || s[k] < 1) problems.push(`${what}.${k} must be a positive integer`);
    if (kill && !isRegexString(s.match)) problems.push(`${what}.match must be a regex string`);
  } else problems.push(`${what}.kind must be node-test or impl-seq`);
}

const OVERLAY_FILES = new Set(OVERLAY && fs.existsSync(OVERLAY) ? fs.readdirSync(OVERLAY).filter((f) => /\.m?js$/.test(f)) : []);

// { problems: [...] } for a file that is not a mutant, else { mutant }
function validate(obj, base) {
  const problems = [];
  if (!isObj(obj)) return { problems: ["the file is not a JSON object"] };
  onlyKeys(obj, ["id", "file", "find", "replace", "set", "note", "expect", "corpus", "fix"], "the mutant", problems);
  if (obj.id !== base) problems.push(`id ${JSON.stringify(obj.id)} is not the file name ${JSON.stringify(base)}`);
  if (!isRel(obj.file) || !/^(bin|server|companions)\//.test(obj.file)) problems.push("file must be a relative path under bin/, server/ or companions/");
  if (typeof obj.find !== "string" || obj.find === "") problems.push("find must be a non-empty string");
  if (typeof obj.replace !== "string") problems.push("replace must be a string");
  else if (obj.replace === obj.find) problems.push("replace equals find");
  if (!SETS.includes(obj.set)) problems.push(`set must be one of ${SETS.join(", ")}`);
  if (obj.corpus !== undefined && !(Array.isArray(obj.corpus) && obj.corpus.every((c) => typeof c === "string" && /^[\w.-]+\.json$/.test(c) && fs.existsSync(path.join(HERE, "corpus", "impl-seq", c))))) problems.push("corpus must list tapes of test/corpus/impl-seq");
  const e = obj.expect;
  if (!isObj(e)) problems.push("expect is missing or not an object (killed_by is the old form)");
  else if (e.outcome === "killed") {
    onlyKeys(e, ["outcome", "by"], "expect", problems);
    checkSuite(e.by, "expect.by", { kill: true }, problems);
  } else if (e.outcome === "survived") {
    onlyKeys(e, ["outcome", "under", "reason"], "expect", problems);
    checkSuite(e.under, "expect.under", { kill: false }, problems);
    if (typeof e.reason !== "string" || e.reason.trim() === "") problems.push("expect.reason must say why the mutant survives");
  } else problems.push("expect.outcome must be killed or survived");
  // a history mutant reverses a fixed defect: some suite must kill it, there are no GAPs, so it can never expect to survive
  if ((obj.set === "history" || (typeof base === "string" && base.startsWith("history-"))) && isObj(e) && e.outcome !== "killed") problems.push(`a history mutant must expect killed, not ${JSON.stringify(e.outcome)}: there are no GAPs in the history set`);
  return problems.length ? { problems } : { mutant: obj };
}

// every selected file: { id, set, mutant } or { id, set, problems }. A file that does not parse is always selected (its set is unknown).
function loadMutants() {
  const out = [];
  for (const f of fs.readdirSync(MUTANTS_DIR).filter((x) => x.endsWith(".json")).sort()) {
    const base = f.slice(0, -5);
    let obj;
    try { obj = JSON.parse(fs.readFileSync(path.join(MUTANTS_DIR, f), "utf8")); } catch (e) { out.push({ id: base, set: "?", problems: [`not valid JSON: ${e.message}`] }); continue; }
    if (isObj(obj) && SETS.includes(obj.set) && SET !== "all" && obj.set !== SET) continue;
    const v = validate(obj, base);
    out.push({ id: base, set: isObj(obj) && SETS.includes(obj.set) ? obj.set : "?", ...v });
  }
  return ONLY ? out.filter((m) => m.id === ONLY) : out;
}

// ------------------------------------------------------------------------------------------------------------------ tracker copies
// The copy boundary. Every write the runner makes lands inside a private copy (the directory makeTrackerCopy returned, a real path): the
// directory a file is written into must resolve (realpath) to itself, lexically, inside that copy, so no link on the way leads out of it, and
// a file that already exists must not be a link. The only links in a copy are server/node_modules and test/node_modules, read-only
// dependencies that nothing the runner writes passes through. The one write outside a copy is the operator-chosen --artifacts directory.
function guardWrite(dir, target, { dirItself = false } = {}) {
  const root = fs.realpathSync(dir);
  const abs = path.resolve(target);
  const within = (p) => p === root || p.startsWith(`${root}${path.sep}`);
  if (!within(abs)) throw new Error(`refused: ${abs} is not inside the private copy ${root}`);
  const parent = dirItself ? abs : path.dirname(abs);
  let real;
  try { real = fs.realpathSync(parent); } catch (e) { throw new Error(`refused: ${parent} does not resolve: ${e.message}`); }
  if (!within(real)) throw new Error(`refused: ${abs} resolves outside the private copy (through a link to ${real})`);
  if (real !== parent) throw new Error(`refused: ${abs} goes through a link (${parent} resolves to ${real})`);
  if (!dirItself) {
    let st = null;
    try { st = fs.lstatSync(abs); } catch { /* a new file */ }
    if (st?.isSymbolicLink()) throw new Error(`refused: ${abs} is a link, not a file of the private copy`);
  }
  return abs;
}

function copyTracker(label) {
  const dir = makeTrackerCopy(`rt-mutants-${label.replace(/[^\w.-]/g, "_").slice(0, 40)}-`);
  COPIES.push(dir);
  // node_modules is linked, never copied. A dot-prefixed entry of test/ is another process's scratch (the runner is run while test files
  // make and remove theirs), never part of the suite: skipping them keeps the copy independent of concurrent test files.
  const testDir = path.join(RT, "test");
  const notModules = (src) => path.basename(src) !== "node_modules" && !(path.dirname(src) === testDir && path.basename(src).startsWith("."));
  // dereference: a link in the checkout becomes a real file copy, so no mutation can reach the checkout through one
  const copyInto = (src, dest) => { guardWrite(dir, dest); fs.cpSync(src, dest, { recursive: true, filter: notModules, dereference: true }); guardWrite(dir, dest, { dirItself: true }); };
  for (const d of ["bin", "server", "test", "companions", "hooks"]) {
    if (!fs.existsSync(path.join(RT, d))) continue;
    copyInto(path.join(RT, d), path.join(dir, d));
    if (fs.existsSync(path.join(RT, d, "node_modules"))) { guardWrite(dir, path.join(dir, d, "node_modules")); fs.symlinkSync(fs.realpathSync(path.join(RT, d, "node_modules")), path.join(dir, d, "node_modules")); }
  }
  if (OVERLAY) {
    for (const f of fs.readdirSync(OVERLAY)) if (f !== "node_modules") { const dest = path.join(dir, "test", f); guardWrite(dir, dest); fs.cpSync(path.join(OVERLAY, f), dest, { recursive: true, dereference: true }); guardWrite(dir, dest); }
  }
  return dir;
}

// the text of `file` with `find` replaced once, or the reason it cannot be
function applyMutant(dir, m) {
  const file = path.join(dir, m.file);
  let st;
  try { st = fs.lstatSync(file); } catch { return `${m.file} does not exist in the tracker copy`; }
  try { guardWrite(dir, file); } catch (e) { return `${m.file}: ${e.message}`; }
  if (!st.isFile()) return `${m.file} is not a regular file of the tracker copy`;
  const text = fs.readFileSync(file, "utf8");
  const n = text.split(m.find).length - 1;
  if (n !== 1) return `find matches ${n} times in ${m.file}, not exactly once`;
  fs.writeFileSync(file, text.replace(m.find, () => m.replace));
  if (/\.[cm]?js$/.test(file)) {
    const check = spawnSyncCheck(file);
    if (check) return `the mutated ${m.file} does not parse: ${oneLine(check, 200)}`;
  }
  return null;
}
const spawnSyncCheck = (file) => { const r = spawnSync(process.execPath, ["--check", file], { encoding: "utf8", env: childEnv() }); return r.status === 0 ? null : r.stderr; };

// ---------------------------------------------------------------------------------------------------------------------- child runs
// The environment of a child suite: childEnv() (R-child), and no other RT_* variable either (a shard's RT_RUN_ID, RT_JOBS, RT_ONLY ...), so a
// suite behaves the same under run-all.sh as under `node --test`. `extra` is added after the scrub.
function suiteEnv(extra = {}) {
  const env = childEnv(extra);
  for (const k of Object.keys(env)) if (/^RT_/.test(k) && !(k in extra)) delete env[k];
  return env;
}
function run(cmd, args, { cwd, env }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", timedOut = false;
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, TIMEOUT_MS);
    child.on("error", (e) => { clearTimeout(timer); resolve({ status: null, out: `${out}${e.message}`, timedOut }); });
    child.on("close", (status, signal) => { clearTimeout(timer); resolve({ status, signal, out, timedOut }); });
  });
}

// ------------------------------------------------------------------------------------------------------------------- node-test suites
// the top-level results of a TAP report: { ok, name, directive: null|"SKIP"|"TODO", text (the result line and its YAML block) }
function parseTap(out) {
  const results = [];
  let cur = null;
  for (const line of out.split("\n")) {
    const m = /^(not )?ok \d+ - (.*)$/.exec(line);
    if (m) {
      const d = /^(.*?) # (SKIP|TODO)\b.*$/.exec(m[2]);
      cur = { ok: !m[1], name: (d ? d[1] : m[2]).replace(/\\#/g, "#"), directive: d ? d[2] : null, text: line };
      results.push(cur);
    } else if (cur && /^\s/.test(line)) cur.text += `\n${line}`;
    else cur = null;
  }
  return results;
}
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Runs test/<file> of the copy (alone `only` when given). Returns {state: "error", detail} or {state: "pass"|"fail", results, counts, failing, detail}.
async function runNode(dir, { file, test }, { alone = false, env = {} } = {}) {
  const target = path.join(dir, "test", file);
  const args = ["--test", "--test-reporter=tap", ...TODO_BODY_ARGS, ...(alone ? ["--test-name-pattern", `^${escapeRe(test)}$`] : []), target];
  const r = await run(process.execPath, args, { cwd: dir, env: suiteEnv(env) });
  if (r.timedOut) return { state: "error", detail: `timed out after ${TIMEOUT_MS} ms` };
  const counts = tapCounts(r.out), results = parseTap(r.out);
  // a file that registers no test is still reported as one passing entry named by the file: that synthetic entry is not a test that ran
  const synthetic = results.filter((x) => x.ok && !x.directive && (x.name === target || x.name === file)).length;
  const executed = executedCount(counts) - synthetic;
  if (!(executed > 0)) return { state: "error", detail: `no test of ${file} ran (the suite did not start or registered nothing): ${oneLine(r.out.slice(-400))}` };
  const fileEntry = results.find((x) => !x.ok && !x.directive && (x.name === target || x.name === file));
  if (fileEntry) return { state: "error", detail: `${file} did not load: ${oneLine(fileEntry.text, 300)}` };
  const cancelled = results.find((x) => !x.ok && !x.directive && /failureType: '(?:cancelledByParent|testTimeoutFailure)'/.test(x.text));
  if (cancelled) return { state: "error", detail: `test "${cancelled.name}" was cancelled: ${oneLine(cancelled.text, 200)}` };
  const failing = results.filter((x) => !x.ok && !x.directive);
  if ((r.status === 0) !== (failing.length === 0)) return { state: "error", detail: `exit ${r.status} does not agree with the ${failing.length} failing tests: ${oneLine(r.out.slice(-300))}` };
  return { state: failing.length ? "fail" : "pass", results, counts, failing, detail: `${executed} tests ran, ${failing.length} failed` };
}

// what the named test did in a run: "pass" (executed and ok), "fail", or an error reason
function namedTest(r, name) {
  const hits = r.results.filter((x) => x.name === name);
  if (hits.length !== 1) return { error: hits.length ? `the test "${name}" is registered ${hits.length} times` : `the test "${name}" is not among the results` };
  const t = hits[0];
  if (t.directive) return { error: `the test "${name}" did not run (${t.directive})` };
  return t.ok ? { state: "pass" } : { state: "fail", text: t.text };
}

// ------------------------------------------------------------------------------------------------------------------ impl-seq suites
let seqN = 0;
const seqRun = (dir, spec, extra) => {
  const n = ++seqN;
  const state = path.join(dir, `state-${n}`);
  guardWrite(dir, state); fs.mkdirSync(state, { recursive: true }); guardWrite(dir, state, { dirItself: true });
  const env = suiteEnv({ REVIEW_TRACKER_JEV_FAKE: "1", REVIEW_TRACKER_STATE_DIR: state, REVIEW_TRACKER_COMPANION_ROOT: path.join(dir, "companions"), SPEC_RALPH_SERVER_ROOT: dir });
  delete env.SPEC_RALPH_EXECUTOR_CMD;
  return run(process.execPath, [path.join(HERE, "impl-seq.mjs"), "--server", path.join(dir, "server"), "--work", path.join(dir, `work-${n}`), "--mode", spec.mode, ...extra], { cwd: RT, env });
};

// the FAIL blocks of an impl-seq output: { head, messages (the driver's own failure lines), tape (the counterexample file) }
function seqFailures(out) {
  const blocks = [];
  let cur = null;
  for (const line of out.split("\n")) {
    if (/^FAIL: /.test(line)) { cur = { head: line, messages: [], tape: null }; blocks.push(cur); }
    else if (/^(?:COVER|SUMMARY|CORPUS|KNOWN ISSUE) /.test(line)) cur = null;
    else if (cur) {
      const ce = /^ {2}counterexample: (.*)$/.exec(line);
      if (ce) cur.tape = ce[1];
      else if (/^ {2}\S/.test(line) && !/^ {2}(?:shrunk|shrink|replay|no counterexample|the failure belongs|the failing call):?/.test(line)) cur.messages.push(line.trim());
    }
  }
  return blocks;
}
// The SUMMARY line of an impl-seq output as an object, or null when there is none (or it is not JSON).
function seqSummary(out) {
  const line = out.match(/^SUMMARY (.*)$/m)?.[1];
  if (line === undefined) return null;
  try { const s = JSON.parse(line); return isObj(s) ? s : null; } catch { return null; }
}
// A run is credited from its SUMMARY only: the backend it reports (`mode`) is the one that was requested (the requested label is never
// evidence of what ran), at least one sequence, a failure count within the sequence count, no more sequences than were
// asked for (`max`; exactly `max` when `exact`), and failures (`failing`) or none. Returns the reason it is not credited, or null.
function summaryProblem(out, { mode, max, exact = false, failing }) {
  const s = seqSummary(out);
  if (!s) return "it printed no SUMMARY";
  if (s.mode !== mode) return `its SUMMARY reports the backend ${JSON.stringify(s.mode)}, not the requested ${JSON.stringify(mode)}`;
  if (!Number.isInteger(s.sequences) || s.sequences < 1) return `its SUMMARY reports ${JSON.stringify(s.sequences)} sequences, not at least 1`;
  if (!Number.isInteger(s.failed) || s.failed < 0 || s.failed > s.sequences) return `its SUMMARY reports ${JSON.stringify(s.failed)} failed of ${s.sequences} sequences`;
  if (s.sequences > max || (exact && s.sequences !== max)) return `its SUMMARY reports ${s.sequences} sequences, expected ${exact ? "" : "at most "}${max}`;
  if (failing ? s.failed < 1 : s.failed !== 0) return `its SUMMARY reports ${s.failed} failed sequences, expected ${failing ? "at least 1" : "0"}`;
  return null;
}
// the seeds a saved counterexample tape runs, in order
function tapeSeeds(file) {
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  return Array.isArray(saved.sequences) ? saved.sequences.map((q) => q.seed) : [saved.seed];
}
const seedOf = (block) => { const m = /\bseed (-?\d+)\b/.exec(block.head); return m ? Number(m[1]) : null; };
const seqLabel = (s) => `impl-seq ${s.mode} gen ${s.gen} seeds ${s.from}..${s.from + s.count - 1}`;

// Runs the sequences of `spec` on the copy: {state: "error", detail} or {state: "pass"|"fail", ...}
async function runSeqSuite(dir, spec) {
  const r = await seqRun(dir, spec, ["--gen", String(spec.gen), "--from", String(spec.from), "--count", String(spec.count), "--shrink-seconds", "30"]);
  if (r.timedOut) return { state: "error", detail: `timed out after ${TIMEOUT_MS} ms` };
  const summary = seqSummary(r.out);
  if (!summary) return { state: "error", detail: `the driver printed no SUMMARY (exit ${r.status}): ${oneLine(r.out.slice(-400))}` };
  if (r.status !== 0 && r.status !== 1) return { state: "error", detail: `the driver exited ${r.status}: ${oneLine(r.out.slice(-300))}` };
  if (summary.mode !== spec.mode) return { state: "error", detail: `the driver ran the backend ${JSON.stringify(summary.mode)}, not the requested ${JSON.stringify(spec.mode)} (exit ${r.status}): ${oneLine(r.out.slice(-300))}` };
  const blocks = seqFailures(r.out);
  const bad = summaryProblem(r.out, { mode: spec.mode, max: spec.count, exact: !summary.failed, failing: summary.failed > 0 });
  if (bad) return { state: "error", detail: `${bad} (exit ${r.status}): ${oneLine(r.out.slice(-300))}` };
  if ((r.status === 1) !== (summary.failed > 0)) return { state: "error", detail: `exit ${r.status} does not agree with ${summary.failed} failed sequences: ${oneLine(r.out.slice(-300))}` };
  if (!summary.failed) {
    if (r.status !== 0 || summary.sequences !== spec.count) return { state: "error", detail: `${summary.sequences} of ${spec.count} sequences ran (exit ${r.status})` };
    return { state: "pass", detail: `${summary.sequences} sequences passed`, summary };
  }
  const driver = (b) => b.messages.length > 0 && b.messages.every((m) => m.startsWith("driver error"));
  if (!blocks.length || blocks.every(driver)) return { state: "error", detail: `the driver failed: ${oneLine(blocks[0]?.messages[0] ?? r.out.slice(-300))}` };
  return { state: "fail", blocks: blocks.filter((b) => !driver(b)), detail: `${summary.failed} of ${summary.sequences} sequences failed`, summary };
}

// -------------------------------------------------------------------------------------------------------------------------- the clean pass
const suiteKey = (s) => (s.kind === "node-test" ? `node-test ${s.file}` : seqLabel(s));
const cleanRuns = new Map(); // suite key -> Promise of its result on the clean copy
let clean;
const cleanOf = (s) => {
  if (!cleanRuns.has(suiteKey(s))) cleanRuns.set(suiteKey(s), s.kind === "node-test" ? runNode(clean, s) : runSeqSuite(clean, s));
  return cleanRuns.get(suiteKey(s));
};
// the clean verdict of the suite `s`: null when it passes (and, for a node-test, the named test ran and passed), else the reason it does not
async function cleanProblem(s) {
  const r = await cleanOf(s);
  if (r.state !== "pass") return `${r.state === "error" ? "" : "fails: "}${r.detail}${r.failing ? ` (first: ${r.failing[0].name})` : ""}`;
  if (s.kind === "node-test") { const t = namedTest(r, s.test); if (t.error || t.state !== "pass") return t.error ?? `the named test "${s.test}" fails`; }
  return null;
}

// a marker written into the copy's server/ and bin/ must be read back through a test's relative import; the probe fails when the token is wrong
async function probe() {
  const tokens = { server: crypto.randomBytes(16).toString("hex"), bin: crypto.randomBytes(16).toString("hex") };
  for (const d of ["server", "bin"]) fs.writeFileSync(guardWrite(clean, path.join(clean, d, "rt-mutants-probe-marker.mjs")), `export default ${JSON.stringify(tokens[d])};\n`);
  fs.writeFileSync(guardWrite(clean, path.join(clean, "test", "rt-mutants-probe.test.mjs")), [
    `import assert from "node:assert/strict";`, `import { test } from "node:test";`,
    `test("rt-mutants probe: the relative imports reach the copy", async () => {`,
    `  assert.equal((await import("../server/rt-mutants-probe-marker.mjs")).default, process.env.RT_PROBE_SERVER);`,
    `  assert.equal((await import("../bin/rt-mutants-probe-marker.mjs")).default, process.env.RT_PROBE_BIN);`, `});`, ``].join("\n"));
  const spec = { file: "rt-mutants-probe.test.mjs", test: "rt-mutants probe: the relative imports reach the copy" };
  const right = await runNode(clean, spec, { env: { RT_PROBE_SERVER: tokens.server, RT_PROBE_BIN: tokens.bin } });
  const wrong = await runNode(clean, spec, { env: { RT_PROBE_SERVER: "wrong", RT_PROBE_BIN: tokens.bin } });
  const ok = right.state === "pass" && wrong.state === "fail";
  return { ok, detail: ok ? "a marker written into the copy's server/ and bin/ was read back through a relative import (and a wrong token fails)" : `right token: ${right.state} ${right.detail}; wrong token: ${wrong.state} ${wrong.detail}` };
}

// ---------------------------------------------------------------------------------------------------------------------- one mutant
const cleanReplays = new Map();
async function replayNode(dir, m, by) {
  const onMutant = await runNode(dir, by, { alone: true });
  if (onMutant.state === "error") return `replay on the mutant: ${onMutant.detail}`;
  const t = namedTest(onMutant, by.test);
  if (t.error) return `replay on the mutant: ${t.error}`;
  if (t.state !== "fail") return "the named test re-run alone passes on the mutant";
  const key = `${by.file}\n${by.test}`;
  if (!cleanReplays.has(key)) cleanReplays.set(key, runNode(clean, by, { alone: true }));
  const onClean = await cleanReplays.get(key);
  if (onClean.state === "error") return `replay on the clean copy: ${onClean.detail}`;
  const c = namedTest(onClean, by.test);
  if (c.error || c.state !== "pass") return `the named test re-run alone does not pass on the clean copy: ${c.error ?? "it fails"}`;
  return null;
}
async function replaySeq(dir, by, tape, re) {
  const again = await seqRun(dir, by, ["--tape", tape, "--no-shrink"]);
  const onClean = await seqRun(clean, by, ["--tape", tape, "--no-shrink"]);
  // the tape's own sequences are the expected ones: the mutant-side replay must have run (some of) them and failed on one of them, and the
  // clean replay must have run all of them and passed
  const seeds = tapeSeeds(tape);
  const failed = seqFailures(again.out);
  const hit = again.status === 1 ? failed.find((b) => seeds.includes(seedOf(b)) && b.messages.some((l) => re.test(l))) : null;
  if (!hit) return `the tape does not fail again on the mutant with a message matching ${re} (exit ${again.status}): ${oneLine(again.out.slice(-200))}`;
  const badMutant = summaryProblem(again.out, { mode: by.mode, max: seeds.length, failing: true });
  if (badMutant) return `the replay on the mutant is not credited, ${badMutant} (exit ${again.status}): ${oneLine(again.out.slice(-200))}`;
  const badClean = onClean.status === 0 ? summaryProblem(onClean.out, { mode: by.mode, max: seeds.length, exact: true, failing: false }) : `it exited ${onClean.status}`;
  if (badClean) return `the tape does not pass on the clean copy, ${badClean}: ${oneLine(onClean.out.slice(-200))}`;
  return null;
}

// A declared corpus tape is one sequence of one seed (the seed its file names). Each leg is credited from its own output only: the mutant leg
// must exit 1, fail on that seed and print a SUMMARY of exactly one sequence and one failure; the clean leg must exit 0 with a SUMMARY of
// exactly one sequence and no failure. A different seed, no SUMMARY, zero sequences or an early exit is not credited. When the mutant's kill is an
// impl-seq one (`re`: its `match`), the tape's failure must be of the same class: a failure message of the expected seed matches `re`.
// Returns the reason, or null.
async function replayCorpus(dir, tape, re = null) {
  const file = path.join(HERE, "corpus", "impl-seq", tape);
  let seeds;
  try { seeds = tapeSeeds(file); } catch (e) { return `the tape cannot be read: ${oneLine(e.message, 120)}`; }
  if (seeds.length !== 1 || !Number.isInteger(seeds[0])) return `the tape does not name exactly one seed (${JSON.stringify(seeds)})`;
  const args = ["--tape", file, "--no-shrink"];
  const onMutant = await seqRun(dir, { mode: "inproc" }, args);
  const tail = (r) => oneLine(r.out.slice(-200));
  if (onMutant.status !== 1) return `the replay on the mutant exited ${onMutant.status}, not 1: ${tail(onMutant)}`;
  if (!seqFailures(onMutant.out).some((b) => seedOf(b) === seeds[0])) return `the replay on the mutant names no failing sequence of the expected seed ${seeds[0]}: ${tail(onMutant)}`;
  if (re && !seqFailures(onMutant.out).some((b) => seedOf(b) === seeds[0] && b.messages.some((l) => re.test(l)))) return `the replay on the mutant fails on seed ${seeds[0]}, but with no message matching ${re}: ${oneLine(seqFailures(onMutant.out).flatMap((b) => b.messages).join(" | "), 200)}`;
  const badMutant = summaryProblem(onMutant.out, { mode: "inproc", max: 1, exact: true, failing: true });
  if (badMutant) return `the replay on the mutant ${badMutant}: ${tail(onMutant)}`;
  const onClean = await seqRun(clean, { mode: "inproc" }, args);
  if (onClean.status !== 0) return `the replay on the clean copy exited ${onClean.status}, not 0: ${tail(onClean)}`;
  const badClean = summaryProblem(onClean.out, { mode: "inproc", max: 1, exact: true, failing: false });
  if (badClean) return `the replay on the clean copy ${badClean}: ${tail(onClean)}`;
  return null;
}

async function doMutant(entry, lines) {
  const m = entry.mutant, e = m.expect;
  const row = { id: m.id, set: m.set, expected: e.outcome, outcome: "error", detail: "", suite: e.by ?? e.under };
  const fail = (detail) => ({ ...row, outcome: "error", detail: oneLine(detail) });
  const spec = row.suite;
  const dir = copyTracker(m.id);
  const bad = applyMutant(dir, m);
  if (bad) return fail(bad);
  const problem = await cleanProblem(spec);
  if (problem) return fail(`the clean copy does not pass ${suiteKey(spec)}: ${problem}`);
  const r = spec.kind === "node-test" ? await runNode(dir, spec) : await runSeqSuite(dir, spec);
  if (r.state === "error") return fail(`${suiteKey(spec)}: ${r.detail}`);
  if (r.state === "pass") {
    if (spec.kind === "node-test") { const t = namedTest(r, spec.test); if (t.error) return fail(t.error); }
    return { ...row, outcome: "survived", detail: oneLine(`ran ${suiteKey(spec)}${spec.kind === "node-test" ? ` "${spec.test}"` : ""} on the mutant and it passed: ${r.detail}`) };
  }
  // the suite failed on the mutant
  if (e.outcome === "survived") return fail(`${suiteKey(spec)} named by under failed on the mutant: ${r.detail}`);
  let detail;
  if (spec.kind === "node-test") {
    const t = namedTest(r, spec.test);
    if (t.error) return fail(t.error);
    if (t.state === "pass") return fail(`failing tests do not include "${spec.test}": ${r.failing.map((x) => x.name).slice(0, 4).join("; ")}`);
    if (spec.match && !new RegExp(spec.match).test(t.text)) return fail(`"${spec.test}" failed, but its message does not match ${spec.match}: ${oneLine(t.text, 200)}`);
    detail = `${suiteKey(spec)}: "${spec.test}" failed (${r.detail})`;
    const bad = await replayNode(dir, m, spec);
    lines.push(`REPLAY ${m.id} ${bad ? `FAIL: ${oneLine(bad)}` : `ok: "${spec.test}" re-run alone fails on the mutant and passes clean`}`);
    if (bad) return fail(`the kill does not replay: ${bad}`);
  } else {
    const re = new RegExp(spec.match);
    const hit = r.blocks.find((b) => b.messages.some((l) => re.test(l)));
    if (!hit) return fail(`${r.detail}, but no failure message matches ${spec.match}: ${oneLine(r.blocks[0].messages.join(" | "), 250)}`);
    detail = `${suiteKey(spec)}: ${r.detail}; ${oneLine(hit.messages.find((l) => re.test(l)), 240)}`;
    if (!hit.tape) { lines.push(`REPLAY ${m.id} FAIL: the kill left no counterexample tape`); return fail("the kill left no counterexample tape"); }
    const bad = await replaySeq(dir, spec, hit.tape, re);
    lines.push(`REPLAY ${m.id} ${bad ? `FAIL: ${oneLine(bad)}` : `ok: the counterexample tape fails again on the mutant and passes on the clean copy`}`);
    if (bad) return fail(`the kill does not replay: ${bad}`);
    if (ARTIFACTS) fs.copyFileSync(hit.tape, path.join(ARTIFACTS, `${m.id}.tape.json`));
  }
  for (const tape of m.corpus ?? []) {
    const bad = await replayCorpus(dir, tape, spec.kind === "impl-seq" ? new RegExp(spec.match) : null);
    lines.push(`CORPUS ${m.id} ${tape} ${bad ? `FAIL: ${oneLine(bad)}` : "ok: still fails on the mutant (and passes on the clean copy)"}`);
    if (bad) return fail(`corpus tape ${tape} is not credited: ${bad}`);
  }
  return { ...row, outcome: "killed", detail: oneLine(detail) };
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } }));
  return out;
}

// ------------------------------------------------------------------------------------------------------------------------------- main
let pass = 0, failN = 0;
const check = (ok, what, detail = "") => {
  if (ok) pass++; else failN++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${what}${detail && (!ok || VERBOSE) ? `\n  ${oneLine(detail, 600)}` : ""}`);
};

const entries = loadMutants();
const valid = entries.filter((x) => x.mutant);
clean = copyTracker("clean");

// the clean pass: every suite any selected mutant names runs on the clean copy
const suites = [...new Map(valid.map((x) => x.mutant.expect.by ?? x.mutant.expect.under).map((s) => [suiteKey(s), s])).values()];
const failedSuites = new Set(); // keys of the suites that do not pass clean (or whose named test does not), and "probe"
await pool(suites, JOBS, (s) => cleanOf(s));
for (const s of suites) {
  const r = await cleanOf(s);
  const ok = r.state === "pass";
  if (!ok) failedSuites.add(suiteKey(s));
  check(ok, `clean copy passes ${suiteKey(s)}`, r.detail);
  console.log(`CLEAN ${ok ? "ok" : "FAIL"} ${suiteKey(s)}: ${oneLine(r.detail, 200)}`);
}
// the named tests: each must be an executed pass on the clean copy
for (const x of valid) {
  const s = x.mutant.expect.by ?? x.mutant.expect.under;
  if (s.kind !== "node-test" || failedSuites.has(suiteKey(s))) continue;
  const problem = await cleanProblem(s);
  if (problem) { failedSuites.add(suiteKey(s)); check(false, `clean copy runs the test "${s.test}" of ${s.file} and it passes`, problem); }
}
if (valid.some((x) => (x.mutant.expect.by ?? x.mutant.expect.under).kind === "node-test")) {
  const p = await probe();
  if (!p.ok) failedSuites.add("probe");
  check(p.ok, "a node-test runs the copy's own test/ tree (probe)", p.detail);
  console.log(`PROBE ${p.ok ? "ok" : "FAIL"}: ${oneLine(p.detail, 300)}`);
}
console.log(`CLEAN ${JSON.stringify({ suites: suites.length, failed: failedSuites.size })}`);
if (CLEAN_ONLY) {
  // a malformed, unreadable or invalid selected file is an error in every mode
  const malformed = entries.filter((x) => !x.mutant);
  for (const x of malformed) {
    console.log(`MUTANT ${x.id} [${x.set}] error: malformed mutant file: ${oneLine(x.problems.join("; "), 400)}`);
    check(false, `${x.id} [${x.set}] error`, `malformed mutant file: ${x.problems.join("; ")}`);
  }
  check(suites.length > 0, "--clean-only ran at least one suite", `${suites.length} suites`);
  console.log(`\n${pass} passed, ${failN} failed`);
  process.exit(failN ? 1 : 0);
}

if (!entries.length) {
  check(false, "at least one mutant is selected", `no mutant file in ${MUTANTS_DIR} for --set ${SET}${ONLY ? ` --only ${ONLY}` : ""}`);
  console.log(`\n${pass} passed, ${failN} failed`);
  process.exit(1);
}
const rows = [];
const linesOf = new Map();
const results = await pool(entries, JOBS, async (entry) => {
  const lines = [];
  linesOf.set(entry.id, lines);
  if (!entry.mutant) return { id: entry.id, set: entry.set, expected: null, outcome: "error", detail: `malformed mutant file: ${oneLine(entry.problems.join("; "), 400)}` };
  try { return await doMutant(entry, lines); } catch (err) { return { id: entry.id, set: entry.set, expected: entry.mutant.expect.outcome, outcome: "error", detail: oneLine(`the runner crashed on this mutant: ${err.stack ?? err}`, 400) }; }
});
for (const row of results) {
  rows.push(row);
  for (const l of linesOf.get(row.id) ?? []) console.log(l);
  console.log(`MUTANT ${row.id} [${row.set}] ${row.outcome}: ${row.detail}`);
  const ok = row.outcome !== "error" && row.outcome === row.expected;
  check(ok, `${row.id} [${row.set}] ${row.outcome}${row.expected && row.expected !== row.outcome ? ` (expected ${row.expected})` : ""}`, row.detail);
}
const count = (o) => rows.filter((r) => r.outcome === o).length;
if (ARTIFACTS) fs.writeFileSync(path.join(ARTIFACTS, "mutants.json"), `${JSON.stringify(rows.map(({ suite, ...r }) => r), null, 1)}\n`);
console.log(`MUTANTS ${JSON.stringify({ set: SET, total: rows.length, killed: count("killed"), survived: count("survived"), error: count("error"), mismatched: rows.filter((r) => r.outcome !== "error" && r.outcome !== r.expected).length })}`);
console.log(`\n${pass} passed, ${failN} failed`);
process.exit(failN ? 1 : 0);
