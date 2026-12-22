#!/usr/bin/env node
// The conformance run (model-conformance plan step 5): replays the KI-69 traces against the repo's guard-record.mjs (base), the
// six mutants and M1's Broken.cfg control, measures overhead against an unpaused replay, and writes or verifies the E4 report.
// Usage: run.mjs [--part all|base|M1|M2|M3|M4|M5|M6|control|timing] [--jobs N] [--out <dir>] [--verify [--expected <file>]]
// --part all (the default) writes conformance.json and Conformance.md to --out; any other part prints its fields as JSON.
// --verify replays only the named part into a temp dir and compares it, and the shared fields, with the expected report:
// exit 0 `conformance verify <part>: ok`, exit 1 `conformance verify <part>: <field> differs (expected <a>, replay <b>)`.
// Exit 1 also when a fixture is refused; exit 2 on a usage error.
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { observe } from "./abstraction.mjs";
import { controlRun } from "./mutants.mjs";
import { DEFAULT_JOBS, DEFAULT_TIMEOUT_MS, PRELOAD, RECORDER, fileSha256, replayRun } from "./replay.mjs";
import { ENTRY, SLUG, createRunRoot, removeRoot, traceSandbox } from "./sandbox.mjs";
import { FIXTURE_DIR, FIXTURE_FILES, MODEL_DIR, REPO_ROOT, loadFixture, modelDirDigest } from "./traces.mjs";
import {
  MUTANT_IDS, PARTS, basePart, buildReport, controlFields, crashSteps, firstDifference, mutantFields, render, sharedFields, timingFields,
} from "./report.mjs";

export const REPORT_JSON = "conformance.json";
export const REPORT_MD = "Conformance.md";
export const KNOWN_ISSUES = path.join(REPO_ROOT, ".claude/specs/model-conformance.known-issues.md");
const CLI_PARTS = ["all", ...PARTS, "timing"];
const POLL_MS = 2;

const USAGE = "usage: run.mjs [--part all|base|M1|M2|M3|M4|M5|M6|control|timing] [--jobs N] [--out <dir>] [--verify [--expected <file>]]";

class UsageError extends Error {}

export function parseArgs(argv) {
  const opts = { part: "all", jobs: DEFAULT_JOBS, out: FIXTURE_DIR, verify: false, expected: path.join(FIXTURE_DIR, REPORT_JSON) };
  let expectedGiven = false;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new UsageError(`${flag} needs a value`);
      return argv[++i];
    };
    if (flag === "--part") opts.part = value();
    else if (flag === "--jobs") opts.jobs = Number(value());
    else if (flag === "--out") opts.out = path.resolve(value());
    else if (flag === "--verify") opts.verify = true;
    else if (flag === "--expected") { opts.expected = path.resolve(value()); expectedGiven = true; }
    else throw new UsageError(`unknown argument ${flag}`);
  }
  if (!CLI_PARTS.includes(opts.part)) throw new UsageError(`unknown part ${opts.part}`);
  if (!Number.isInteger(opts.jobs) || opts.jobs < 1) throw new UsageError("--jobs needs a positive integer");
  if (expectedGiven && !opts.verify) throw new UsageError("--expected needs --verify");
  if (opts.verify && (opts.part === "all" || opts.part === "timing")) throw new UsageError(`--verify takes one of ${PARTS.join(", ")}; timing is never verified`);
  return opts;
}

/** Both committed fixtures through loadFixture; throws naming every problem. */
export function loadFixtures() {
  const out = {};
  const problems = [];
  for (const [config, file] of Object.entries(FIXTURE_FILES)) {
    const loaded = loadFixture(file);
    out[config] = loaded.fixture;
    problems.push(...loaded.problems.map((p) => `${path.basename(file)}: ${p}`));
  }
  if (problems.length) throw new Error(`fixture refused:\n${problems.join("\n")}`);
  return { normal: out["Normal.cfg"], broken: out["Broken.cfg"] };
}

/** The shared report fields, computed from the repo files. */
export const currentShared = () => sharedFields({
  recorderSha256: fileSha256(RECORDER),
  modelDirDigest: modelDirDigest(MODEL_DIR),
  normalSha256: fileSha256(FIXTURE_FILES["Normal.cfg"]),
  brokenSha256: fileSha256(FIXTURE_FILES["Broken.cfg"]),
});

async function pool(items, jobs, work) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      await work(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, items.length)) }, worker));
}

/**
 * The stepped base run: each trace (default all) replayed by its own replayRun call with the repo recorder, timed.
 * Returns {records, durations, total_ms, recorder_sha256}, records in trace order.
 */
export async function runBase({ fixture, traces = fixture.traces, jobs = DEFAULT_JOBS, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const records = new Array(traces.length);
  const durations = new Array(traces.length);
  const shas = new Set();
  const begin = performance.now();
  await pool(traces, jobs, async (trace, i) => {
    const start = performance.now();
    const run = await replayRun({ fixture, traces: [trace], variant: "base", jobs: 1, timeoutMs });
    durations[i] = performance.now() - start;
    records[i] = run.traces[0];
    shas.add(run.recorder_sha256);
  });
  return { records, durations, total_ms: performance.now() - begin, recorder_sha256: shas.size === 1 ? [...shas][0] : null };
}

/** A mutant part: replayRun with the mutant's recorder over every Normal trace. */
export async function runMutant(id, { fixture, jobs = DEFAULT_JOBS, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const run = await replayRun({ fixture, variant: id, jobs, timeoutMs });
  return mutantFields({ records: run.traces, recorderSha256: run.recorder_sha256 });
}

/** The control part: M1 over every Broken trace. */
export async function runControl({ fixture, jobs = DEFAULT_JOBS, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const run = await controlRun({ fixture, jobs, timeoutMs });
  return controlFields({ records: run.runs, masquerade: run.masquerade });
}

const startedOrder = (trace, fixture) => trace.edges.map((i) => fixture.edges[i]).filter((e) => e.action === "TakeLock").map((e) => e.params.r);

/** Each started recorder's CONF_GATE from the stepped record's exits: `crash:<k>` for `crash@<k>`, else `none`. */
export function gatesFor(trace, fixture, record) {
  const gates = {};
  startedOrder(trace, fixture).forEach((r, i) => {
    const m = /^crash@(\d+)$/.exec(record?.exits?.[i] ?? "");
    gates[r] = m ? `crash:${m[1]}` : "none";
  });
  return gates;
}

function recorderOutcomes(trace, fixture) {
  const out = { r1: "pass", r2: "pass" };
  for (const i of trace.edges) {
    const e = fixture.edges[i];
    if (e.action === "CreateAttempt") out[e.params.r] = e.params.o;
  }
  return out;
}

const SCRUBBED_ENV = [
  "GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "TLC_CMD", "GIT_DIR", "GIT_WORK_TREE",
  "GIT_INDEX_FILE", "NODE_OPTIONS", "NODE_TEST_CONTEXT", "CONF_GATE",
];

function unpausedEnv(box, root, outcome, gate) {
  const env = { ...process.env };
  for (const k of SCRUBBED_ENV) delete env[k];
  return {
    ...env,
    TMPDIR: box.tmp,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    CONF_CTL: box.ctl,
    CONF_WATCH: box.specs,
    CONF_ROOT: root,
    CONF_SLUG: SLUG,
    CONF_ENTRY: ENTRY,
    CONF_OUTCOME: outcome === "failed" ? "failed" : "pass",
    CONF_GATE: gate,
  };
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const opsMade = (ctl, pid) => fs.readdirSync(ctl).filter((n) => n.startsWith(`op.${pid}.`) && !n.endsWith(".tmp")).length;

function reapCheck(pid) {
  try { process.kill(pid, 0); return "alive"; } catch (err) { return err?.code ?? "error"; }
}

/**
 * One trace replayed with each recorder gated only at its scheduled crash point (`gates`: {r1, r2} of `crash:<k>` or `none`):
 * the recorders start in the trace's TakeLock order with the same per-recorder inputs as the stepped run, a crashing one is
 * killed when it pauses before its k-th watched operation, any other runs to its exit. Returns {id, exits, end_state, reason?}.
 */
export async function unpausedTrace({ trace, fixture, gates, recorderPath = RECORDER, expectedSha256 = fileSha256(RECORDER), timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const record = { id: trace.id, exits: [], end_state: null };
  const children = [];
  let root = null;
  try {
    root = createRunRoot();
    const box = traceSandbox(root, trace.id);
    const outcomes = recorderOutcomes(trace, fixture);
    const pids = {};
    let applied = null;
    for (const r of startedOrder(trace, fixture)) {
      if (applied) box.restoreInputs(outcomes[applied]);
      box.applyInputs(outcomes[r]);
      applied = r;
      const actual = fileSha256(recorderPath);
      if (actual !== expectedSha256) {
        record.reason = `recorder sha256 ${actual} differs from ${expectedSha256}`;
        return record;
      }
      const gate = gates[r] ?? "none";
      const args = ["--import", pathToFileURL(PRELOAD).href, recorderPath, box.specs, SLUG, ENTRY, box.modelDir, box.tracker];
      const child = spawn(process.execPath, args, { env: unpausedEnv(box, root, outcomes[r], gate), stdio: "ignore" });
      const state = { child, exit: null };
      state.exited = new Promise((resolve) => { child.on("exit", (code, signal) => { state.exit = { code, signal }; resolve(state.exit); }); });
      children.push(state);
      pids[r] = child.pid;
      const crashAt = /^crash:(\d+)$/.exec(gate)?.[1];
      const pausedFile = crashAt ? path.join(box.ctl, `op.${child.pid}.${crashAt}`) : null;
      const begin = Date.now();
      while (!state.exit && !(pausedFile && fs.existsSync(pausedFile))) {
        if (Date.now() - begin > timeoutMs) {
          record.exits.push(`timeout after ${opsMade(box.ctl, child.pid)} ops`);
          record.reason = `${r}: no exit or crash point within ${timeoutMs} ms`;
          return record;
        }
        await sleep(POLL_MS);
      }
      if (!state.exit && pausedFile) {
        child.kill("SIGKILL");
        await state.exited;
        const reaped = reapCheck(child.pid);
        if (reaped !== "ESRCH") {
          record.reason = `${r}: kill(${child.pid}, 0) after SIGKILL gave ${reaped}, not ESRCH`;
          return record;
        }
        record.exits.push(`crash@${crashAt}`);
      } else {
        const made = opsMade(box.ctl, child.pid);
        record.exits.push(state.exit.signal ? `signal ${state.exit.signal} after ${made} ops` : `rc ${state.exit.code} after ${made} ops`);
      }
    }
    record.end_state = observe({ specsDir: box.specs, slug: SLUG, id: ENTRY, pids });
  } catch (err) {
    record.reason = `harness: ${err?.message ?? String(err)}`;
  } finally {
    for (const c of children) {
      if (!c.exit) { c.child.kill("SIGKILL"); await c.exited; }
    }
    if (root) removeRoot(root);
  }
  return record;
}

/**
 * The unpaused run over the stepped base records' traces, each gated by `gates(trace, defaultGates)` (default: the gates the
 * stepped exits give). Returns {records, durations, total_ms}, records in the base order.
 */
export async function runUnpaused({ fixture, records, jobs = DEFAULT_JOBS, timeoutMs = DEFAULT_TIMEOUT_MS, gates = (_trace, g) => g }) {
  const byId = new Map(fixture.traces.map((t) => [t.id, t]));
  const out = new Array(records.length);
  const durations = new Array(records.length);
  const begin = performance.now();
  await pool(records, jobs, async (stepped, i) => {
    const trace = byId.get(stepped.id);
    const start = performance.now();
    out[i] = await unpausedTrace({ trace, fixture, gates: gates(trace, gatesFor(trace, fixture, stepped)), timeoutMs });
    durations[i] = performance.now() - start;
  });
  return { records: out, durations, total_ms: performance.now() - begin };
}

/** The timing object of a stepped base run, measured against its unpaused replay. */
export async function runTiming({ fixture, stepped, jobs = DEFAULT_JOBS, timeoutMs = DEFAULT_TIMEOUT_MS, gates }) {
  const unpaused = await runUnpaused({ fixture, records: stepped.records, jobs, timeoutMs, gates });
  return timingFields({ stepped, unpaused });
}

const readKnownIssues = () => { try { return fs.readFileSync(KNOWN_ISSUES, "utf8"); } catch { return ""; } };

/** The report fields of one part, replayed: {base, defects, result, verdict}, {mutants: {<id>}} or {control}. */
export async function replayPart(part, { fixtures, jobs }) {
  if (part === "base") {
    const stepped = await runBase({ fixture: fixtures.normal, jobs });
    return basePart({ fixture: fixtures.normal, records: stepped.records, recorderSha256: stepped.recorder_sha256, knownIssues: readKnownIssues() });
  }
  if (MUTANT_IDS.includes(part)) return { mutants: { [part]: await runMutant(part, { fixture: fixtures.normal, jobs }) } };
  if (part === "control") return { control: await runControl({ fixture: fixtures.broken, jobs }) };
  throw new Error(`unknown part ${part}`);
}

/** The full report: base (timed), the six mutants, the control and the timing replay. */
export async function runAll({ fixtures, jobs }) {
  const shared = currentShared();
  const stepped = await runBase({ fixture: fixtures.normal, jobs });
  const base = basePart({ fixture: fixtures.normal, records: stepped.records, recorderSha256: stepped.recorder_sha256, knownIssues: readKnownIssues() });
  const mutants = {};
  for (const id of MUTANT_IDS) mutants[id] = await runMutant(id, { fixture: fixtures.normal, jobs });
  const control = await runControl({ fixture: fixtures.broken, jobs });
  const timing = await runTiming({ fixture: fixtures.normal, stepped, jobs });
  return buildReport({ shared, base, mutants, control, timing });
}

/** `--verify`: the first difference of the part (and the shared fields) from `expected`, or null. */
export async function verifyPart(part, { expected, fixtures, jobs }) {
  const shared = currentShared();
  const before = firstDifference(expected, { ...shared }, part, { partReplayed: false });
  if (before) return before;
  const replayed = await replayPart(part, { fixtures, jobs });
  return firstDifference(expected, { ...shared, ...replayed }, part);
}

export const writeReport = (report, out) => {
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, REPORT_JSON), `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(path.join(out, REPORT_MD), render(report));
};

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    process.stderr.write(`${err.message}\n${USAGE}\n`);
    return 2;
  }
  let fixtures;
  try {
    fixtures = loadFixtures();
  } catch (err) {
    process.stderr.write(`conformance: ${err.message}\n`);
    return 1;
  }
  if (opts.verify) {
    let expected;
    try {
      expected = JSON.parse(fs.readFileSync(opts.expected, "utf8"));
    } catch (err) {
      process.stderr.write(`conformance verify ${opts.part}: cannot read ${opts.expected}: ${err.message}\n`);
      return 1;
    }
    const diff = await verifyPart(opts.part, { expected, fixtures, jobs: opts.jobs });
    if (diff) {
      process.stdout.write(`conformance verify ${opts.part}: ${diff.message}\n`);
      return 1;
    }
    process.stdout.write(`conformance verify ${opts.part}: ok\n`);
    return 0;
  }
  if (opts.part === "all") {
    const report = await runAll({ fixtures, jobs: opts.jobs });
    writeReport(report, opts.out);
    process.stdout.write(`${report.verdict}\nwrote ${path.join(opts.out, REPORT_JSON)} and ${path.join(opts.out, REPORT_MD)}\n`);
    return 0;
  }
  if (opts.part === "timing") {
    const stepped = await runBase({ fixture: fixtures.normal, jobs: opts.jobs });
    const timing = await runTiming({ fixture: fixtures.normal, stepped, jobs: opts.jobs });
    process.stdout.write(`${JSON.stringify({ timing, crash_steps: crashSteps(fixtures.normal, stepped.records) }, null, 2)}\n`);
    return 0;
  }
  process.stdout.write(`${JSON.stringify(await replayPart(opts.part, { fixtures, jobs: opts.jobs }), null, 2)}\n`);
  return 0;
}

const invokedPath = process.argv[1] ? fs.realpathSync(process.argv[1]) : null;
if (invokedPath === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
