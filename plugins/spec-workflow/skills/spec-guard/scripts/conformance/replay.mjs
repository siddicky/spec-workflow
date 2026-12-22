// The replay harness (model-conformance plan step 3): replays model traces against a recorder, two child processes per trace,
// each paused by the preload before every watched file operation. A step consumes exactly the operations the step-to-operation
// table names; the state is read when the recorder pauses before its next watched operation (or after it exits) and classified
// by the conformance definition (abstraction.mjs).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { observe, expected as expectedOf, classify, differingFields, settleBlockedWrite } from "./abstraction.mjs";
import { FIXTURE_FILES, loadFixture } from "./traces.mjs";
import { SLUG, ENTRY, buildTemplate, createRunRoot, removeRoot, traceSandbox } from "./sandbox.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const RECORDER = path.resolve(HERE, "../guard-record.mjs");
export const PRELOAD = path.join(HERE, "preload.mjs");
export const DEFAULT_TIMEOUT_MS = 20000;
export const DEFAULT_JOBS = 4;

const CRASHED = new Set(["crashed", "crashedPersisted"]);
const FIELDS = ["attempts", "section", "status", "lock"];
const POLL_MS = 2;
const STDERR_KEEP = 4096;

export const fileSha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const KI_REL = `${SLUG}.known-issues.md`;
const GUARDS_REL = `${SLUG}.guards.md`;
const LOCK_REL = `${SLUG}.guards.lock`;
const RECLAIM_REL = `${LOCK_REL}.reclaim`;
const ENTRY_REL = path.join(`${SLUG}.guards.evidence`, ENTRY);

const exact = (op, rel, extra = {}) => ({ op, path: rel, ...extra });
const OPS = {
  openLock: () => exact("openSync", LOCK_REL),
  openReclaim: () => exact("openSync", RECLAIM_REL),
  unlinkLock: () => exact("unlinkSync", LOCK_REL),
  unlinkReclaim: () => exact("unlinkSync", RECLAIM_REL),
  renameKi: (extra) => exact("renameSync", KI_REL, extra),
  renameGuards: () => exact("renameSync", GUARDS_REL),
  mkdirAttempt: () => ({ op: "mkdirSync", parent: ENTRY_REL }),
  createResult: (attemptDir) => (attemptDir ? exact("writeFileSync", path.join(attemptDir, "result.json")) : { op: "writeFileSync", basename: "result.json" }),
};

const describeExpected = (e) => (e === "exit" ? "exit" : e === "pause" ? "pause"
  : `${e.op} ${e.path ?? (e.parent ? `${e.parent}/<attempt>` : `<attempt>/${e.basename}`)}`);
const describeOp = (op) => `${op.op} ${op.path}`;

function matches(want, op) {
  if (want.op !== op.op) return false;
  if (want.path !== undefined) return op.path === want.path;
  if (want.parent !== undefined) return path.dirname(op.path) === want.parent;
  return path.basename(op.path) === want.basename;
}

const lastPersistedOutcome = (attempts) => [...(attempts ?? [])].reverse().find((a) => a.persisted)?.outcome ?? "none";

/** The watched operations a step consumes, in order (the step-to-operation table); `optional` marks one that may be absent. */
export function stepOperations({ action, pre, deadLockPresent, attemptDir }) {
  const passPublication = lastPersistedOutcome(pre.attempts) === "pass";
  switch (action) {
    case "TakeLock":
      return deadLockPresent
        ? [OPS.openLock(), OPS.openReclaim(), OPS.unlinkLock(), OPS.unlinkReclaim(), OPS.openLock()]
        : [OPS.openLock()];
    case "DemoteStatus": return pre.status === "guarded" ? [OPS.renameKi()] : [];
    case "WriteAheadSection": return [OPS.renameGuards()];
    case "CreateAttempt": return [OPS.mkdirAttempt()];
    case "PersistResult": return [OPS.createResult(attemptDir)];
    case "PublishSection": return passPublication ? [OPS.renameGuards()] : [OPS.renameKi({ optional: true }), OPS.renameGuards()];
    case "PublishStatus": return passPublication ? [OPS.renameKi()] : [];
    case "ReleaseLock": return [OPS.unlinkLock()];
    default: return [];
  }
}

function recorderOutcomes(trace, fixture) {
  const out = { r1: "pass", r2: "pass" };
  for (const i of trace.edges) {
    const e = fixture.edges[i];
    if (e.action === "CreateAttempt") out[e.params.r] = e.params.o;
  }
  return out;
}

function recorderEnv(box, root, outcome) {
  const env = { ...process.env };
  for (const k of [
    "GUARD_RECORD_NOW", "TLC_EVIDENCE_DIR", "TLA2TOOLS_JAR", "TLC_FORCE_CONTAINER", "TLC_CMD", "GIT_DIR", "GIT_WORK_TREE",
    "GIT_INDEX_FILE", "NODE_OPTIONS", "NODE_TEST_CONTEXT", "CONF_GATE",
  ]) delete env[k];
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
  };
}

class Recorder {
  constructor(name, box, child) {
    this.name = name;
    this.box = box;
    this.child = child;
    this.pid = child.pid;
    this.next = 1;
    this.made = 0;
    this.pending = null;
    this.exit = null;
    this.killedByHarness = false;
    this.stderr = "";
    this.attemptDir = null;
    child.stdout.resume();
    child.stderr.on("data", (d) => { this.stderr = (this.stderr + d.toString()).slice(-STDERR_KEEP); });
    this.exited = new Promise((resolve) => {
      child.on("exit", (code, signal) => { this.exit = { code, signal }; resolve(this.exit); });
    });
  }

  get alive() { return this.exit === null; }

  readPending() {
    if (this.pending) return this.pending;
    const file = path.join(this.box.ctl, `op.${this.pid}.${this.next}`);
    let text;
    try { text = fs.readFileSync(file, "utf8"); } catch (err) {
      if (err?.code === "ENOENT") return null;
      throw err;
    }
    const doc = JSON.parse(text);
    this.pending = { op: doc.op, path: doc.path, n: this.next };
    return this.pending;
  }

  /** Waits until the recorder pauses before a watched operation, exits, or the timeout passes. */
  async settle(timeoutMs) {
    const begin = Date.now();
    for (;;) {
      if (this.readPending()) return { type: "op", op: this.pending };
      if (this.exit) return { type: "exit", exit: this.exit };
      if (Date.now() - begin > timeoutMs) return { type: "timeout" };
      await sleep(POLL_MS);
    }
  }

  release() {
    fs.writeFileSync(path.join(this.box.ctl, `go.${this.pid}.${this.next}`), "");
    this.pending = null;
    this.next += 1;
    this.made += 1;
  }

  async kill() {
    if (this.exit) return this.exit;
    this.killedByHarness = true;
    this.child.kill("SIGKILL");
    return this.exited;
  }
}

const errorText = (err) => err?.message ?? String(err);

const OBSERVED_SOURCES = {
  attempts: `${SLUG}.guards.evidence`,
  section: `${SLUG}.guards.md`,
  status: `${SLUG}.known-issues.md`,
  lock: `${SLUG}.guards.lock`,
};

function failedField(err, specsDir) {
  const rel = typeof err?.path === "string" ? path.relative(specsDir, err.path) : null;
  if (rel === null) return null;
  return FIELDS.find((f) => rel === OBSERVED_SOURCES[f] || rel.startsWith(`${OBSERVED_SOURCES[f]}${path.sep}`)) ?? null;
}

/**
 * The abstract state under `specsDir`, with every field whose files cannot be read named in `unreadable` ({field: error code})
 * instead of throwing: the readable fields are observed through `shadowDir`, a dir of links to the readable sources only.
 */
function observeTolerant({ specsDir, shadowDir, pids }) {
  const unreadable = {};
  for (;;) {
    const readable = FIELDS.filter((f) => !(f in unreadable));
    let dir = specsDir;
    if (readable.length < FIELDS.length) {
      fs.rmSync(shadowDir, { recursive: true, force: true });
      fs.mkdirSync(shadowDir, { recursive: true });
      for (const f of readable) fs.symlinkSync(path.join(specsDir, OBSERVED_SOURCES[f]), path.join(shadowDir, OBSERVED_SOURCES[f]));
      dir = shadowDir;
    }
    try {
      const observed = observe({ specsDir: dir, slug: SLUG, id: ENTRY, pids });
      for (const f of Object.keys(unreadable)) observed[f] = `unreadable (${unreadable[f]})`;
      return { observed, unreadable: FIELDS.filter((f) => f in unreadable) };
    } catch (err) {
      const field = failedField(err, dir);
      if (field === null || field in unreadable) throw err;
      unreadable[field] = err.code ?? "error";
    } finally {
      if (dir === shadowDir) fs.rmSync(shadowDir, { recursive: true, force: true });
    }
  }
}

function classifyObserved({ action, params, pre, want, observed, unreadable, ops, crashedHolder }) {
  if (!unreadable.length) return classify({ action, params, pre, expected: want, observed, ops, crashedHolder });
  const readable = { ...observed };
  for (const f of unreadable) readable[f] = want[f];
  const differing = new Set([...unreadable, ...differingFields(want, readable)]);
  const fields = FIELDS.filter((f) => differing.has(f));
  return { kind: "discrepancy", ad: null, fields: settleBlockedWrite(ops) ? ["settleBlocked", ...fields] : fields };
}

const describeExit = (exit) => (exit.signal ? `killed by ${exit.signal}` : `exit rc ${exit.code}`);

function startRecorder({ name, box, root, recorderPath, outcome }) {
  const args = ["--import", pathToFileURL(PRELOAD).href, recorderPath, box.specs, SLUG, ENTRY, box.modelDir, box.tracker];
  const child = spawn(process.execPath, args, { env: recorderEnv(box, root, outcome), stdio: ["ignore", "pipe", "pipe"] });
  return new Recorder(name, box, child);
}

function reapCheck(pid) {
  try { process.kill(pid, 0); return "alive"; } catch (err) { return err?.code ?? "error"; }
}

function persistedAttempts(entryDir) {
  let names = [];
  try { names = fs.readdirSync(entryDir); } catch { return []; }
  const out = [];
  for (const name of names.sort()) {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(entryDir, name, "result.json"), "utf8"));
      out.push({ attempt: name, outcome: doc.outcome, reason: doc.reason });
    } catch { /* not persisted */ }
  }
  return out;
}

/** The trace's result from its records: inconclusive, discrepancy, admitted divergence or conforms. */
function newRecord(trace) {
  return {
    id: trace.id, result: null, truncated: false, steps: trace.edges.length, steps_run: 0,
    step_records: [], ledger: [], discrepancies: [], admitted: [], exits: [], pids: {}, attempts: [], end_state: null,
  };
}

function inconclusiveRecord(trace, reason) {
  return { ...newRecord(trace), result: "inconclusive", reason };
}

function traceResult({ inconclusive, discrepancies, admitted }) {
  if (inconclusive) return "inconclusive";
  if (discrepancies.length) return "discrepancy";
  if (admitted.length) return "admitted divergence";
  return "conforms";
}

/**
 * Replays one trace with the recorder at `recorderPath`, whose sha256 must equal `expectedSha256` before each recorder start.
 * `root` is a run root (createRunRoot) whose template is built on first use; without one, a root is made and removed.
 * Returns the trace record: {id, result, reason?, truncated, steps, steps_run, step_records, ledger, discrepancies, admitted,
 * exits, pids, attempts, end_state, recorder_mismatch?}.
 */
export async function replayTrace({ trace, fixture, recorderPath = RECORDER, expectedSha256, root, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const ownRoot = !root;
  let runRoot = root ?? null;
  const record = newRecord(trace);
  const recorders = {};
  const started = [];
  let box = null;
  let inconclusive = null;
  try {
    try {
      runRoot ??= createRunRoot();
      box = traceSandbox(runRoot, trace.id);
    } catch (err) {
      inconclusive = `sandbox setup: ${errorText(err)}`;
    }
    if (box) {
      try {
        inconclusive = await runSteps();
      } catch (err) {
        inconclusive = `harness: ${errorText(err)}`;
      }
    }
  } finally {
    for (const rec of started) {
      if (rec.alive) await rec.kill();
    }
    for (const rec of started) record.exits.push(exitText(rec));
    if (box) {
      record.attempts = persistedAttempts(box.entryDir).map(({ outcome, reason }) => ({ outcome, reason }));
      box.remove();
    }
    if (ownRoot && runRoot) removeRoot(runRoot);
  }
  if (inconclusive) record.reason = inconclusive;
  record.result = traceResult({ inconclusive, discrepancies: record.discrepancies, admitted: record.admitted });
  return record;

  function exitText(rec) {
    if (rec.crashedAt !== undefined) return `crash@${rec.crashedAt}`;
    if (rec.killedByHarness) return `teardown@${rec.next}`;
    if (rec.exit?.signal) return `signal ${rec.exit.signal} after ${rec.made} ops`;
    return `rc ${rec.exit?.code} after ${rec.made} ops`;
  }

  async function runSteps() {
    const outcomes = recorderOutcomes(trace, fixture);
    const applied = { r1: false, r2: false };
    let deadLockPresent = false;
    let reclaimWindow = false;
    for (let k = 0; k < trace.edges.length; k++) {
      const stepNo = k + 1;
      const edgeIndex = trace.edges[k];
      const edge = fixture.edges[edgeIndex];
      const preModel = fixture.states[edge.from];
      const postModel = fixture.states[edge.to];
      const pre = expectedOf(preModel);
      const want = expectedOf(postModel);
      const { action, params } = edge;
      const r = params?.r ?? null;
      const stepRecord = { step: stepNo, edge: edgeIndex, action, params, ops: [] };
      const stopWith = (expectedText, observedText, fields) => {
        const d = { step: stepNo, action, params, expected: expectedText, observed: observedText, fields };
        Object.assign(stepRecord, { kind: "discrepancy", fields, expected: expectedText, observed: observedText });
        record.step_records.push(stepRecord);
        record.discrepancies.push(d);
        record.truncated = true;
        return null;
      };

      let rec = r ? recorders[r] : null;
      if (action === "TakeLock") {
        const other = r === "r1" ? "r2" : "r1";
        try {
          if (applied[other]) { box.restoreInputs(outcomes[other]); applied[other] = false; }
          box.applyInputs(outcomes[r]);
          applied[r] = true;
        } catch (err) {
          return `sandbox setup: ${errorText(err)}`;
        }
        const actual = fileSha256(recorderPath);
        if (actual !== expectedSha256) {
          record.recorder_mismatch = { expected: expectedSha256, actual };
          return `recorder sha256 ${actual} differs from ${expectedSha256}`;
        }
        rec = startRecorder({ name: r, box, root: runRoot, recorderPath, outcome: outcomes[r] });
        recorders[r] = rec;
        started.push(rec);
        record.pids[r] = rec.pid;
      } else if (r && !rec) {
        return `step ${stepNo}: ${action}(${r}) before ${r} started`;
      }

      if (action === "Crash") {
        if (!rec.alive) return stopWith("pause", describeExit(rec.exit), ["exit"]);
        rec.crashedAt = rec.readPending()?.n ?? rec.next;
        const exit = await rec.kill();
        const reaped = reapCheck(rec.pid);
        stepRecord.exit = { code: exit.code, signal: exit.signal };
        stepRecord.reaped = reaped;
        if (reaped !== "ESRCH") {
          record.step_records.push(stepRecord);
          return `step ${stepNo}: kill(${rec.pid}, 0) after SIGKILL gave ${reaped}, not ESRCH`;
        }
      } else if (rec) {
        const ops = stepOperations({ action, pre, deadLockPresent: action === "TakeLock" && deadLockPresent, attemptDir: rec.attemptDir });
        const outcome = await consume(rec, ops, stepRecord.ops, { thenExit: action === "ReleaseLock" });
        if (outcome.inconclusive) {
          record.step_records.push(stepRecord);
          return `step ${stepNo}: ${outcome.inconclusive}`;
        }
        if (outcome.mismatch) {
          const { want: w, op } = outcome.mismatch;
          const settle = settleBlockedWrite([...stepRecord.ops, op]);
          return stopWith(describeExpected(w), describeOp(op), settle ? ["operation", "settleBlocked"] : ["operation"]);
        }
        if (outcome.early) return stopWith(describeExpected(outcome.early.want), describeExit(outcome.early.exit), ["exit"]);
        if (action === "CreateAttempt") rec.attemptDir = stepRecord.ops[0].path;
      }

      if (action === "TakeLock") { deadLockPresent = false; reclaimWindow = false; }
      if (action === "Reclaim") { deadLockPresent = true; reclaimWindow = true; }
      const crashedHolder = reclaimWindow ? (["r1", "r2"].find((x) => CRASHED.has(preModel.phase?.[x])) ?? null) : null;
      const { observed, unreadable } = observeTolerant({
        specsDir: box.specs, shadowDir: path.join(box.dir, "observe"), pids: { r1: recorders.r1?.pid, r2: recorders.r2?.pid },
      });
      const verdict = classifyObserved({ action, params, pre, want, observed, unreadable, ops: stepRecord.ops, crashedHolder });
      Object.assign(stepRecord, { kind: verdict.kind, ad: verdict.ad, fields: verdict.fields, crashedHolder, expected: want, observed });
      record.step_records.push(stepRecord);
      record.ledger.push({ edge: edgeIndex, kind: verdict.kind });
      record.steps_run = stepNo;
      record.end_state = observed;
      if (verdict.kind === "discrepancy") {
        record.discrepancies.push({ step: stepNo, action, params, expected: want, observed, fields: verdict.fields });
      } else if (verdict.kind === "admitted") {
        record.admitted.push({ ad: verdict.ad, step: stepNo });
      }
    }
    return null;
  }

  async function consume(rec, ops, consumed, { thenExit }) {
    let i = 0;
    while (i < ops.length) {
      const ev = await rec.settle(timeoutMs);
      if (ev.type === "timeout") return { inconclusive: `no watched operation within ${timeoutMs} ms` };
      if (ev.type === "exit") return { early: { want: ops[i], exit: ev.exit } };
      if (!matches(ops[i], ev.op)) {
        if (ops[i].optional && i + 1 < ops.length && matches(ops[i + 1], ev.op)) { i += 1; continue; }
        return { mismatch: { want: ops[i], op: ev.op } };
      }
      consumed.push({ op: ev.op.op, path: ev.op.path });
      rec.release();
      i += 1;
    }
    if (!rec.alive && ops.length === 0) return { early: { want: "pause", exit: rec.exit } };
    const ev = await rec.settle(timeoutMs);
    if (ev.type === "timeout") return { inconclusive: `no watched operation within ${timeoutMs} ms` };
    if (thenExit && ev.type === "op") return { mismatch: { want: "exit", op: ev.op } };
    return {};
  }
}

/**
 * The run's result from its trace records: `conforms` only when every trace ran all its steps and conforms or is an admitted
 * divergence; otherwise `not established: <cause>`, the first cause in the order: no traces, recorder sha256, inconclusive,
 * truncated, discrepancies.
 */
export function runResult(traces) {
  if (!traces.length) return "not established: no traces";
  const mismatch = traces.find((t) => t.recorder_mismatch);
  if (mismatch) return `not established: recorder sha256 ${mismatch.recorder_mismatch.actual} differs from ${mismatch.recorder_mismatch.expected}`;
  const inconclusive = traces.find((t) => t.result === "inconclusive");
  if (inconclusive) return `not established: inconclusive ${inconclusive.id} (${inconclusive.reason})`;
  const truncated = traces.find((t) => t.truncated || t.steps_run < t.steps);
  if (truncated) return `not established: truncated ${truncated.id} at step ${truncated.steps_run + 1}`;
  const all = traces.flatMap((t) => (t.discrepancies ?? []).map((d) => ({ id: t.id, step: d.step })));
  if (all.length) return `not established: ${all.length} discrepancies (first ${all[0].id} step ${all[0].step})`;
  return "conforms";
}

async function recorderFor(variant, root) {
  if (variant === "base") {
    const sha256 = fileSha256(RECORDER);
    return { path: RECORDER, sha256, reported: sha256 };
  }
  const { buildMutant } = await import("./mutants.mjs");
  const built = buildMutant(variant, path.join(root, "mutant"));
  return { path: built.path, sha256: built.sha256, reported: built.sourceSha256 };
}

/**
 * Replays the fixture's traces (all of them, or `traces`: ids or trace objects) with the variant's recorder: `base` the repo's
 * guard-record.mjs, or a mutant id (the file buildMutant writes). Runs `jobs` traces at a time and removes every temp dir.
 * Returns {variant, recorder_sha256, result, traces} with the trace records in trace order.
 */
export async function replayRun({ fixture = FIXTURE_FILES["Normal.cfg"], traces, variant = "base", jobs = DEFAULT_JOBS, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const fx = typeof fixture === "string" ? loadOrThrow(fixture) : fixture;
  const byId = new Map(fx.traces.map((t) => [t.id, t]));
  const list = (traces ?? fx.traces).map((t) => {
    if (typeof t !== "string") return t;
    if (!byId.has(t)) throw new Error(`no trace ${t} in the fixture`);
    return byId.get(t);
  });
  let root = null;
  let setupFailure = null;
  try {
    try {
      root = createRunRoot();
    } catch (err) {
      setupFailure = `sandbox setup: ${errorText(err)}`;
    }
    const recorder = root || variant === "base" ? await recorderFor(variant, root) : { reported: null };
    if (!setupFailure && list.length) {
      try {
        buildTemplate(root);
      } catch (err) {
        setupFailure = `sandbox setup: ${errorText(err)}`;
      }
    }
    const results = new Array(list.length);
    if (setupFailure) {
      list.forEach((trace, i) => { results[i] = inconclusiveRecord(trace, setupFailure); });
    } else {
      let next = 0;
      const worker = async () => {
        while (next < list.length) {
          const i = next++;
          results[i] = await replayTrace({ trace: list[i], fixture: fx, recorderPath: recorder.path, expectedSha256: recorder.sha256, root, timeoutMs });
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, list.length)) }, worker));
    }
    return { variant, recorder_sha256: recorder.reported, result: runResult(results), traces: results, root };
  } finally {
    if (root) removeRoot(root);
  }
}

function loadOrThrow(file) {
  const { fixture, problems } = loadFixture(file);
  if (problems.length) throw new Error(`fixture ${file} refused: ${problems.join("; ")}`);
  return fixture;
}
