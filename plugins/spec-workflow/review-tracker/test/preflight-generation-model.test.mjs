// Model-based tests of the preflight generations (server/environment.mjs: reservePassGeneration, writePassRecord, deletePassRecord)
// against a Map model, in one process and across two child processes on one state directory.
//
// The contract (the comments above those functions): a repo has one current token, in a file beside its pass record.
//   reserve  gives the repo a new token and removes the repo's pass record
//   write    stores the record, carrying the token, only while the given token is the repo's current one; a stale, foreign, made-up or
//            missing token writes nothing and answers null. The stored repos are the set of the record's repos.
//   delete   with a generation removes only a record that holds that token (a newer preflight's record stays); without one it
//            removes the record whatever it holds. It never touches the token.
//   repos sharing a state directory never affect each other
// The model is a few Maps (tokens issued, current token, the record each repo holds) written from that contract. It shares no code with
// environment.mjs and imports nothing from it but the three functions above, which the steps call (through helpers/preflight-gen-child.mjs).
// The model's only view of the files is the layout the contract describes: a repo has a token file (`<key>.gen`, holding the token) and a
// record file (`preflight/<key>.json`) that share one key. The model reads the files per repo: for each repo, the token in its key's
// `.gen` file and the record in its key's `.json` file (or none), and compares both with that repo's entry in the Map model. A repo's key
// is learned from the first reservation (the one file that holds the token the call returned); after that a repo's token or record in
// another repo's file, or a file under a key no repo owns, is a difference. The model never asks the code under test what it holds.
//
// Every step is built valid in every respect except the one under test (the same state directory, repo and record; only the token or the
// delete's generation differs), and every refusal case has a positive control: the same call with the current token, which must work.
// Every property runs through `runProperty` of helpers/pbt.mjs. The last test (`guard: executed-count`) checks that every declared test ran
// to its last statement and that the declared titles are exactly the hand-written list below.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fc, handoffEnv, importRT, runProperty, selected, trackerRoot, UNSELECTED } from "./helpers/pbt.mjs";
import { childEnv, execGuard } from "./helpers/node-report.mjs";
import { perform } from "./helpers/preflight-gen-child.mjs";

const env = await importRT("server/environment.mjs");
// The repos here are plain directories, so the lookup each call makes answers the directory itself whether or not git runs; with git off
// PATH it skips a process spawn per call, for this process and its children.
const NO_BIN = path.join(os.tmpdir(), "rt-pgm-no-bin");
process.env.PATH = NO_BIN;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHILD = path.join(HERE, "helpers", "preflight-gen-child.mjs");
const REPOS = 3;
const tmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

// A child process starts from childEnv(): it inherits no override, so when this run uses a private tracker copy (RT_TRACKER_ROOT) the
// copy is handed over explicitly, the way the property runner's handoff describes.
function childExtra() {
  const extra = { PATH: NO_BIN };
  if (process.env.RT_TRACKER_ROOT !== undefined) {
    extra.RT_TRACKER_ROOT = process.env.RT_TRACKER_ROOT;
    extra.RT_ALLOW_TRACKER_ROOT = "1";
    extra.RT_TRACKER_COPY_HANDOFF = process.env.RT_TRACKER_COPY_HANDOFF ?? handoffEnv(trackerRoot());
  }
  return extra;
}

// ---- the systems the steps run against: this process, or two persistent child processes (a call is a file the child answers)
const local = { call: (_proc, msg) => JSON.parse(JSON.stringify(perform(env, msg))) };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function startPool(n) {
  const base = tmp("rt-pgm-ctl-");
  const kids = Array.from({ length: n }, (_, i) => {
    const ctl = path.join(base, `p${i}`);
    fs.mkdirSync(ctl);
    const child = spawn(process.execPath, [CHILD, ctl], { env: childEnv(childExtra()), stdio: ["ignore", "ignore", "inherit"] });
    return { ctl, child, next: 0 };
  });
  const served = []; // one { proc, pid, op } per call, in order: the process that answered it (the pid its answer carries)
  return {
    kids,
    served,
    call(proc, msg) {
      const kid = kids[proc % n];
      const id = kid.next++;
      const req = path.join(kid.ctl, `${id}.req`);
      fs.writeFileSync(`${req}.tmp`, JSON.stringify(msg));
      fs.renameSync(`${req}.tmp`, req);
      const res = path.join(kid.ctl, `${id}.res`);
      for (const deadline = Date.now() + 30_000; !fs.existsSync(res); sleep(1)) {
        if (Date.now() > deadline) throw new Error(`child ${proc % n} gave no answer to call ${id} (${msg.op}) within 30 s`);
      }
      const { pid, value, error } = JSON.parse(fs.readFileSync(res, "utf8"));
      served.push({ proc: proc % n, pid, op: msg.op });
      assert.equal(pid, kid.child.pid, `call ${id} to child ${proc % n} was served by process ${pid}, not the child that was asked (${kid.child.pid})`);
      if (error) throw new Error(`child ${proc % n}: ${error}`);
      return value;
    },
    close() {
      for (const kid of kids) kid.child.kill();
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

// ---- the model: per repo, the tokens issued, the current token, and the record the repo holds (or null)
const newModel = () => ({ issued: Array.from({ length: REPOS }, () => []), current: Array(REPOS).fill(null), record: Array(REPOS).fill(null) });
const recordFor = (r, rec) => ({ recipe_sha256: String(r + 1).repeat(64), base_commit: `c${r}`, path_env: `/bin:${rec.n}`, repos: rec.repos });
const canonical = (repos) => [...new Set(repos)].sort();
const BOGUS = "f".repeat(32);

// The generation argument a step names. kind: newest (the repo's current token), own (one it was issued, by index), first (the first it
// was issued), other (one another repo was issued), bogus (never issued), missing (no argument), null, empty ("") and number.
// -> { present, value }
function generationOf(m, r, pick) {
  const from = (pool) => (pool.length ? { present: true, value: pool[pick.i % pool.length] } : { present: true, value: BOGUS });
  switch (pick.kind) {
    case "newest": return { present: true, value: m.current[r] ?? BOGUS };
    case "own": return from(m.issued[r]);
    case "first": return { present: true, value: m.issued[r][0] ?? BOGUS };
    case "other": return from(m.issued.filter((_, i) => i !== r).flat());
    case "bogus": return { present: true, value: BOGUS };
    case "missing": return { present: false };
    case "null": return { present: true, value: null };
    case "empty": return { present: true, value: "" };
    case "number": return { present: true, value: 7 };
    default: throw new Error(`unknown pick ${pick.kind}`);
  }
}

// What is on disk, read only from the layout the contract describes, by file key (the base name the token file and the record file of
// one repo share). -> Map(key -> { token, record }); token is the `.gen` file's content, record the `preflight/<key>.json` content, each or null
function observe(stateDir) {
  const seen = new Map();
  const entry = (key) => { if (!seen.has(key)) seen.set(key, { token: null, record: null }); return seen.get(key); };
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".gen")) entry(e.name.slice(0, -".gen".length)).token = fs.readFileSync(p, "utf8").trim();
      else if (e.name.endsWith(".json") && path.basename(dir) === "preflight") entry(e.name.slice(0, -".json".length)).record = JSON.parse(fs.readFileSync(p, "utf8"));
    }
  };
  if (fs.existsSync(stateDir)) walk(stateDir);
  return seen;
}
const withoutTime = ({ passed_at, ...rest }) => rest;
// The full record (passed_at included) a repo held on disk right after the last successful write: what every later observation must
// still see, byte for byte, until a reservation or a delete takes the record away. The clock is never predicted: the value is captured.
const exactly = (rec) => JSON.parse(JSON.stringify(rec));

// every repo's token and record on disk agree with that repo's entry in the model (after each step: a call on one repo must not touch
// another, and nothing may sit in the file of a repo it does not belong to). keys: the file key of each repo, null until it reserved.
function agree(m, seen, keys, at, captured) {
  for (const key of seen.keys()) assert.ok(keys.includes(key), `${at}: a file under key ${key}, which no repo that reserved owns`);
  for (let r = 0; r < REPOS; r++) {
    const held = keys[r] === null ? null : seen.get(keys[r]) ?? null;
    assert.equal(held?.token ?? null, m.current[r], `${at}: repo ${r} holds its current token`);
    const rec = held?.record ?? null;
    if (m.record[r] === null) { assert.equal(rec, null, `${at}: repo ${r} holds no record`); assert.equal(captured[r], null, `${at}: no record is captured for repo ${r}`); continue; }
    assert.ok(rec, `${at}: repo ${r} holds its record`);
    assert.equal(typeof rec.passed_at, "string", `${at}: passed_at`);
    assert.equal(new Date(rec.passed_at).toISOString(), rec.passed_at, `${at}: passed_at is an ISO time`);
    assert.deepEqual(withoutTime(rec), m.record[r], `${at}: the record repo ${r} holds`);
    assert.ok(captured[r], `${at}: a record was captured for repo ${r} when it was written`);
    assert.deepEqual(rec, captured[r], `${at}: the record repo ${r} holds is exactly the one captured after its last successful write (passed_at included)`);
  }
}

// Runs the steps against `sys` and the model; every step is checked against the model's answer and every repo's files are checked after it.
// -> one entry per step, what the model said it must do: { op, wrote, removed, hadRecord }
//   wrong: a deliberately wrong model, for the negative controls: "reserve-keeps-record" (a reservation leaves the record),
//   "delete-any" (a delete with a generation removes whatever record the repo holds), "token-to-wrong-repo" (a reservation's token is
//   assigned to the next repo) or "record-to-wrong-repo" (a stored record is assigned to the next repo)
function runCase(steps, sys, { wrong = null } = {}) {
  const root = tmp("rt-pgm-");
  const stateDir = path.join(root, "state");
  const repos = Array.from({ length: REPOS }, (_, r) => { const d = path.join(root, `repo-${r}`); fs.mkdirSync(d); return d; });
  const m = newModel(), trace = [], keys = Array(REPOS).fill(null), captured = Array(REPOS).fill(null);
  const next = (r) => (r + 1) % REPOS;
  let lastGot = null;
  try {
    steps.forEach((s, k) => {
      const at = `step ${k} ${describe(s)}`;
      const base = { stateDir, repo: repos[s.r] };
      const hadRecord = m.record[s.r] !== null;
      let reserved = null, writtenTo = null; // writtenTo: the repo the model says this step stored a record for
      if (s.op === "reserve") {
        const token = sys.call(s.p, { op: "reserve", ...base });
        assert.equal(typeof token, "string", at);
        assert.notEqual(token, "", at);
        assert.ok(!m.issued.flat().includes(token), `${at}: a reserved token is new`);
        reserved = token;
        m.issued[s.r].push(token);
        m.current[wrong === "token-to-wrong-repo" ? next(s.r) : s.r] = token;
        if (wrong !== "reserve-keeps-record") m.record[s.r] = null;
        trace.push({ op: "reserve", hadRecord, removed: hadRecord && wrong !== "reserve-keeps-record" });
      } else if (s.op === "write") {
        const g = generationOf(m, s.r, s.pick);
        const input = recordFor(s.r, s.rec);
        const call = { op: "write", ...base, record: input, ...(g.present ? { generation: g.value } : {}) };
        const got = sys.call(s.p, call);
        lastGot = got;
        const wrote = g.present && typeof g.value === "string" && g.value !== "" && g.value === m.current[s.r];
        if (wrote) {
          assert.ok(got, `${at}: a write with the current token writes`);
          assert.equal(got.generation, g.value, at);
          writtenTo = wrong === "record-to-wrong-repo" ? next(s.r) : s.r;
          m.record[writtenTo] = { ...input, repos: canonical(input.repos), generation: g.value };
          assert.deepEqual(withoutTime(got), { ...input, repos: canonical(input.repos), generation: g.value }, `${at}: the stored record`);
        } else assert.equal(got, null, `${at}: a write with a stale, foreign, made-up or missing token writes nothing`);
        trace.push({ op: "write", wrote, hadRecord, p: s.p, call, stored: wrote ? withoutTime(got) : null });
      } else {
        const all = s.pick.kind === "all" || s.pick.kind === "missing";
        const g = all ? { present: false } : generationOf(m, s.r, s.pick);
        sys.call(s.p, { op: "delete", ...base, all, ...(g.present ? { generation: g.value } : {}) });
        const matches = g.present && typeof g.value === "string" && m.record[s.r]?.generation === g.value;
        const removed = hadRecord && (all || matches || wrong === "delete-any");
        if (removed) m.record[s.r] = null;
        trace.push({ op: "delete", all, removed, hadRecord });
      }
      const seen = observe(stateDir);
      if (reserved !== null) {
        // the repo's key: the one file that holds the token the call returned, the same file at every later reservation
        const owners = [...seen].filter(([, v]) => v.token === reserved).map(([key]) => key);
        assert.equal(owners.length, 1, `${at}: the returned token is in exactly one token file`);
        if (keys[s.r] === null) {
          assert.ok(!keys.includes(owners[0]), `${at}: repo ${s.r} shares a file key with another repo`);
          keys[s.r] = owners[0];
        } else assert.equal(owners[0], keys[s.r], `${at}: a repo keeps one token file`);
      }
      // the record on disk after a successful write is captured whole (passed_at too) and compared exactly at every later observation
      if (writtenTo !== null) {
        const onDisk = seen.get(keys[s.r])?.record ?? null;
        assert.ok(onDisk, `${at}: a successful write leaves its record on disk`);
        assert.deepEqual(onDisk, lastGot, `${at}: the record the write answered is the record on disk`);
        captured[writtenTo] = exactly(onDisk);
      }
      for (let r = 0; r < REPOS; r++) if (m.record[r] === null) captured[r] = null;
      agree(m, seen, keys, at, captured);
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  return trace;
}
const describe = (s) => `${s.op}(repo ${s.r}, proc ${s.p}${s.pick ? `, ${JSON.stringify(s.pick)}` : ""})`;

// ---- the generators
// mostly one repo, so its tokens and records pile up; the others check that repos never affect each other
const repo = fc.oneof({ arbitrary: fc.constant(0), weight: 4 }, { arbitrary: fc.integer({ min: 1, max: REPOS - 1 }), weight: 2 });
const proc = fc.integer({ min: 0, max: 1 });
const rec = fc.record({ n: fc.nat(9), repos: fc.array(fc.constantFrom("repo-a", "repo-b", "repo-c"), { maxLength: 4 }) });
const REFUSAL = ["own", "other", "bogus", "missing", "null", "empty", "number"];
const pickWith = (newestWeight) => fc.oneof(
  { arbitrary: fc.constant({ kind: "newest" }), weight: newestWeight },
  { arbitrary: fc.record({ kind: fc.constantFrom("own", "other"), i: fc.nat() }), weight: 3 },
  { arbitrary: fc.constantFrom(...REFUSAL.slice(2).map((kind) => ({ kind }))), weight: 2 },
);
// a write usually carries the current token (the common case a real preflight writes with), so that records exist often enough
const writePick = pickWith(12), deletePick = pickWith(2);
const reserveStep = fc.record({ op: fc.constant("reserve"), r: repo, p: proc });
const writeStep = fc.record({ op: fc.constant("write"), r: repo, p: proc, pick: writePick, rec });
const deleteStep = fc.record({ op: fc.constant("delete"), r: repo, p: proc, pick: fc.oneof({ arbitrary: deletePick, weight: 6 }, { arbitrary: fc.constant({ kind: "all" }), weight: 1 }) });
const steps = (maxLength) => fc.array(fc.oneof({ arbitrary: reserveStep, weight: 4 }, { arbitrary: writeStep, weight: 5 }, { arbitrary: deleteStep, weight: 5 }), { maxLength, size: "max" });
// a fixed ending built to be valid in every respect but the one under test: repo 0 has two tokens (a stale one and a current one) and
// repo 1 has one (a foreign one)
const reserveThree = (p) => [{ op: "reserve", r: 0, p }, { op: "reserve", r: 0, p }, { op: "reserve", r: 1, p }];
const newest = { kind: "newest" };

// ---- declared tests (R-exec: a declared test counts only when its body reached its last statement)
const guard = execGuard();
function property(title, arb, predicate, options = {}) {
  if (!selected(title)) return;
  test(title, guard.wrap(title, (ctx, end) => { runProperty(title, arb, predicate, options); end(); }));
}
const plain = (title, body) => test(title, guard.wrap(title, body));

const T = {
  one: "preflight generations: one process agrees with the Map model on every step",
  two: "preflight generations: two persistent child processes on one state directory agree with the Map model on every step",
  write: "preflight generations: a write with a stale, foreign, made-up or missing token writes nothing, and the same write with the current token writes",
  scoped: "preflight generations: a delete with a generation keeps a record that holds another generation, and the record's own generation removes it",
  unscoped: "preflight generations: a delete without a generation removes the repo's record, keeps its token and leaves other repos alone",
  reserve: "preflight generations: a reservation removes its own repo's record and no other repo's",
  reach: "preflight generations: the generated steps reach every branch (negative control for the generator)",
  wrong: "preflight generations: a model that disagrees with the contract is caught (negative control for the model)",
  wrongRepo: "preflight generations: a model that assigns a token or record to the wrong repo is caught (negative control for the per-repo observer)",
  crossed: "preflight generations: reserve in one child, reserve in the other, a stale write in the first is refused and the current write in the second is accepted, on one state directory",
  passedAt: "preflight generations: a refused write that changes only the held record's passed_at is caught (negative control for the exact record comparison)",
};

property(T.one, steps(60), (cmds) => { runCase(cmds, local); return true; }, { seed: 0x9e4e01, numRuns: 150 });

if (selected(T.two)) plain(T.two, (ctx, end) => {
  const pool = startPool(2);
  try {
    runProperty(T.two, steps(24), (cmds) => { runCase(cmds, pool); return true; }, { seed: 0x9e4e02, numRuns: 30 });
    // judged on what really ran: every call was answered by the child it was sent to (the pool checks that call by call), and both
    // children answered some of them, so the property did cross a process boundary
    assert.ok(pool.served.length > 0, "the children served calls");
    const pids = pool.kids.map((kid) => kid.child.pid);
    assert.equal(new Set(pids).size, 2, "two distinct child processes");
    for (const [i, pid] of pids.entries()) assert.ok(pool.served.some((s) => s.proc === i && s.pid === pid), `child ${i} (pid ${pid}) served at least one call`);
    assert.deepEqual([...new Set(pool.served.map((s) => s.pid))].sort(), [...pids].sort(), "no other process answered");
  } finally { pool.close(); }
  end();
});

// a write refused for each way of being wrong, with the current token as its control; the record the repo already holds is untouched.
// The control is the refused call itself with the token changed to the current one: same state directory, repo, record and process.
property(T.write, fc.record({ prefix: steps(8), kind: fc.constantFrom("first", "other", "bogus", "missing", "null", "empty", "number"), held: fc.boolean(), p: proc, rec }), ({ prefix, kind, held, p, rec: one }) => {
  const refusal = { op: "write", r: 0, p, pick: { kind, i: 0 }, rec: one };
  const trace = runCase([...prefix, ...reserveThree(p), ...(held ? [{ op: "write", r: 0, p, pick: newest, rec: one }] : []), refusal, { ...refusal, pick: newest }], local);
  const [refused, control] = trace.slice(-2);
  assert.equal(refused.wrote, false, `a write with a ${kind} token is a refusal`);
  assert.equal(refused.hadRecord, held);
  // the two calls differ in nothing but the token
  const { generation: refusedToken, ...refusedRest } = refused.call;
  const { generation: controlToken, ...controlRest } = control.call;
  assert.deepEqual(controlRest, refusedRest, "the control writes the refused call's state directory, repo and record");
  assert.equal(control.p, refused.p, "the control runs in the refused call's process");
  assert.equal(typeof controlToken, "string");
  assert.notEqual(controlToken, "");
  assert.notEqual(controlToken, refusedToken, "the control's token is not the refused one");
  assert.equal(control.wrote, true, "the same write with the current token is accepted");
  assert.deepEqual(control.stored, { ...refused.call.record, repos: canonical(refused.call.record.repos), generation: controlToken }, "the refused record is what the control stores");
  return true;
}, { seed: 0x9e4e03, numRuns: 60 });

// a delete with a generation that is not the record's: the record stays; its own generation is the control
property(T.scoped, fc.record({ prefix: steps(8), kind: fc.constantFrom("first", "other", "bogus", "null", "empty", "number"), p: proc, rec }), ({ prefix, kind, p, rec: one }) => {
  const record = { op: "write", r: 0, p, pick: newest, rec: one };
  const refusal = { op: "delete", r: 0, p, pick: { kind, i: 0 } };
  const trace = runCase([...prefix, ...reserveThree(p), record, refusal, { ...refusal, pick: newest }], local);
  const [kept, removed] = trace.slice(-2);
  assert.equal(kept.hadRecord, true);
  assert.equal(kept.removed, false, `a delete with a ${kind} generation keeps the record`);
  assert.equal(removed.removed, true, "a delete with the record's own generation removes it");
  return true;
}, { seed: 0x9e4e04, numRuns: 60 });

// the delete that names no generation: it removes the record whatever it holds, never the token, and no other repo's record
property(T.unscoped, fc.record({ prefix: steps(8), spelled: fc.constantFrom("all", "missing"), p: proc, rec }), ({ prefix, spelled, p, rec: one }) => {
  const trace = runCase([
    ...prefix, ...reserveThree(p),
    { op: "write", r: 0, p, pick: newest, rec: one }, { op: "write", r: 1, p, pick: newest, rec: one },
    { op: "delete", r: 0, p, pick: { kind: spelled } },
  ], local);
  const last = trace.at(-1);
  assert.equal(last.hadRecord, true);
  assert.equal(last.removed, true);
  return true;
}, { seed: 0x9e4e05, numRuns: 40 });

property(T.reserve, fc.record({ prefix: steps(8), p: proc, rec }), ({ prefix, p, rec: one }) => {
  const trace = runCase([
    ...prefix, ...reserveThree(p),
    { op: "write", r: 0, p, pick: newest, rec: one }, { op: "write", r: 1, p, pick: newest, rec: one },
    { op: "reserve", r: 0, p },
  ], local);
  const last = trace.at(-1);
  assert.equal(last.hadRecord, true);
  assert.equal(last.removed, true);
  return true;
}, { seed: 0x9e4e06, numRuns: 40 });

// count, over a pinned run, every branch of the contract the steps reach: if the generator never produced one of them, the tests
// above would prove less than they say
plain(T.reach, (ctx, end) => {
  const seen = { written: 0, overwrote: 0, refusedWrite: 0, removedByGeneration: 0, keptByGeneration: 0, removedUnscoped: 0, reserveRemovedRecord: 0, otherRepo: 0 };
  runProperty(`${T.reach} (calibration)`, steps(60), (cmds) => {
    const trace = runCase(cmds, local);
    cmds.forEach((c, k) => {
      const t = trace[k];
      if (c.r !== 0) seen.otherRepo++;
      if (t.op === "write") { if (t.wrote) { seen.written++; if (t.hadRecord) seen.overwrote++; } else seen.refusedWrite++; }
      else if (t.op === "delete") { if (t.all) { if (t.removed) seen.removedUnscoped++; } else if (t.removed) seen.removedByGeneration++; else if (t.hadRecord) seen.keptByGeneration++; }
      else if (t.removed) seen.reserveRemovedRecord++;
    });
    return true;
  }, { context: UNSELECTED, seed: 0x9e4e01, numRuns: 150 });
  for (const [branch, count] of Object.entries(seen)) assert.ok(count >= 20, `the steps reached "${branch}" only ${count} times: ${JSON.stringify(seen)}`);
  end();
});

// a model that gets the contract wrong must fail against the real code: the property can tell a right model from a wrong one
plain(T.wrong, (ctx, end) => {
  for (const wrong of ["reserve-keeps-record", "delete-any"]) {
    const result = runProperty(`${T.wrong} (${wrong})`, steps(60), (cmds) => { runCase(cmds, local, { wrong }); return true; }, { seed: 0x9e4e01, numRuns: 150, expectFailure: true });
    assert.equal(result.failed, true, wrong);
  }
  end();
});

// the files are read per repo: a model that puts a token, or a stored record, on the wrong repo must fail against the real code
plain(T.wrongRepo, (ctx, end) => {
  for (const wrong of ["token-to-wrong-repo", "record-to-wrong-repo"]) {
    const result = runProperty(`${T.wrongRepo} (${wrong})`, steps(60), (cmds) => { runCase(cmds, local, { wrong }); return true; }, { seed: 0x9e4e01, numRuns: 150, expectFailure: true });
    assert.equal(result.failed, true, wrong);
  }
  end();
});

// A fixed cross-process sequence on one state directory: A reserves, B reserves (A's token is now stale), A writes with its stale token
// (refused), B writes with its current one (accepted). Each step is checked against the model by runCase; the serving pid of every call
// is checked here, so the sequence cannot pass with one child serving all of it. Run in both orders of the two children.
plain(T.crossed, (ctx, end) => {
  const pool = startPool(2);
  try {
    const [pidA, pidB] = pool.kids.map((kid) => kid.child.pid);
    assert.notEqual(pidA, pidB);
    const one = { n: 3, repos: ["repo-b", "repo-a", "repo-b"] };
    for (const [a, b] of [[0, 1], [1, 0]]) {
      const first = pool.served.length;
      const trace = runCase([
        { op: "reserve", r: 0, p: a },
        { op: "reserve", r: 0, p: b },
        { op: "write", r: 0, p: a, pick: { kind: "first", i: 0 }, rec: one },
        { op: "write", r: 0, p: b, pick: newest, rec: one },
      ], pool);
      assert.deepEqual(trace.map((x) => x.op), ["reserve", "reserve", "write", "write"]);
      assert.equal(trace[2].wrote, false, "the stale write in the first child is refused");
      assert.equal(trace[3].wrote, true, "the current write in the second child is accepted");
      assert.notEqual(trace[2].call.generation, trace[3].call.generation, "the stale token is not the current one");
      assert.deepEqual(trace[3].stored.generation, trace[3].call.generation);
      const calls = pool.served.slice(first);
      assert.deepEqual(calls.map((c) => c.op), ["reserve", "reserve", "write", "write"], "four calls reached the children");
      assert.deepEqual(calls.map((c) => c.pid), [a, b, a, b].map((i) => [pidA, pidB][i]), "the calls were served by A, B, A, B");
    }
  } finally { pool.close(); }
  end();
});

// the exact record comparison: a refused write that moves only passed_at on the record the repo holds must fail the run. The control is
// the same steps against the unaltered code, which pass.
plain(T.passedAt, (ctx, end) => {
  const records = (stateDir) => {
    const found = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith(".json") && path.basename(dir) === "preflight") found.push(p);
      }
    };
    if (fs.existsSync(stateDir)) walk(stateDir);
    return found;
  };
  // a system whose refused writes also move the held record's passed_at (and nothing else) when `alter` is set
  const system = (alter) => {
    const moved = [];
    return {
      moved,
      call(proc, msg) {
        const answer = local.call(proc, msg);
        if (alter && msg.op === "write" && answer === null) {
          for (const file of records(msg.stateDir)) {
            const before = JSON.parse(fs.readFileSync(file, "utf8"));
            const after = { ...before, passed_at: new Date(Date.parse(before.passed_at) + 1000).toISOString() };
            assert.deepEqual(withoutTime(after), withoutTime(before), "only passed_at differs");
            assert.notEqual(after.passed_at, before.passed_at);
            fs.writeFileSync(file, JSON.stringify(after));
            moved.push(file);
          }
        }
        return answer;
      },
    };
  };
  const one = { n: 4, repos: ["repo-a"] };
  const held = [
    { op: "reserve", r: 0, p: 0 },
    { op: "write", r: 0, p: 0, pick: newest, rec: one },
  ];
  const refused = { op: "write", r: 0, p: 0, pick: { kind: "bogus" }, rec: one };
  // the control: with nothing altered the refused write leaves the held record as it was
  const calm = system(false);
  assert.equal(runCase([...held, refused, { op: "delete", r: 0, p: 0, pick: { kind: "missing" } }], calm).at(-2).wrote, false);
  assert.deepEqual(calm.moved, []);
  // the altered system: the refused write changed only passed_at, and the observer says so
  const altered = system(true);
  assert.throws(() => runCase([...held, refused], altered), /exactly the one captured after its last successful write \(passed_at included\)/);
  assert.equal(altered.moved.length, 1, "the refused write really did move the record's passed_at");
  end();
});

// ---- R-exec: the declared titles are exactly this list (written by hand, in file order), and every declared test finished
const EXPECTED = [
  "preflight generations: one process agrees with the Map model on every step",
  "preflight generations: two persistent child processes on one state directory agree with the Map model on every step",
  "preflight generations: a write with a stale, foreign, made-up or missing token writes nothing, and the same write with the current token writes",
  "preflight generations: a delete with a generation keeps a record that holds another generation, and the record's own generation removes it",
  "preflight generations: a delete without a generation removes the repo's record, keeps its token and leaves other repos alone",
  "preflight generations: a reservation removes its own repo's record and no other repo's",
  "preflight generations: the generated steps reach every branch (negative control for the generator)",
  "preflight generations: a model that disagrees with the contract is caught (negative control for the model)",
  "preflight generations: a model that assigns a token or record to the wrong repo is caught (negative control for the per-repo observer)",
  "preflight generations: reserve in one child, reserve in the other, a stale write in the first is refused and the current write in the second is accepted, on one state directory",
  "preflight generations: a refused write that changes only the held record's passed_at is caught (negative control for the exact record comparison)",
];
// a property test is registered only when RT_PBT_PROPERTY selects it (a replay of one property), so the list is cut the same way
const PROPERTY_TITLES = new Set(EXPECTED.slice(0, 6));
const expectedNow = () => EXPECTED.filter((title) => !PROPERTY_TITLES.has(title) || selected(title));

test("guard: executed-count", () => {
  assert.deepEqual(guard.declared.map((d) => d.name), expectedNow(), "the declared tests are exactly the hand-written list");
  assert.deepEqual(guard.problems(), [], "declared tests that did not run to their last assertion");
  // negative control: a registration that was removed (or added) shows as a difference from the list
  assert.throws(() => assert.deepEqual(guard.declared.map((d) => d.name).slice(1), expectedNow()));
  assert.throws(() => assert.deepEqual([...guard.declared.map((d) => d.name), "preflight generations: an extra test"], expectedNow()));
  // negative control: a body that returns early is listed
  const early = execGuard();
  const body = early.wrap("early", (ctx, end) => { if (ctx) return; end(); });
  return assert.rejects(body(true), /returned before its last statement/).then(() => assert.deepEqual(early.problems(), ["early"]));
});
