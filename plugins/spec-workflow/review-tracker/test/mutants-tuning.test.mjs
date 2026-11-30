// AC-3: the mutant runner (mutants-run.mjs) and the tuning set. Every tuning mutant in test/mutants/ is applied to a private copy of the
// tracker and must end as its file's `expect` says: killed by the named test (node-test) or by a sequence failing with the expected
// message (impl-seq), or survived under the named suite. Every outcome is bound to an expectation, so a failure that matches none, a
// crash, a suite that did not start, a `find` that does not match exactly once, a malformed file and a "not run" are each an `error`
// and make the runner exit non-zero.
//
// Pins covered: P-3.1 to P-3.7 (see the titles below; each title starts with its pin).
// What the expectations are compared against comes from the mutant files and the plan, not from the runner: the set of tuning files is
// read from the directory, the expected outcome and the expected test or message from each file's `expect`, and the number of suites
// that --clean-only must report from the distinct suites those files name. Every negative case is a fixture mutant that differs from a
// positive control in the one respect under test.
// R-child: every child starts from childEnv() (no NODE_TEST_CONTEXT, RT_TRACKER_ROOT, RT_PBT_* ... inherited). The runner, the
// fixtures' test files and the replays all run in private copies or temp directories; the checkout is never mutated (P-3.7 checks it).
// R-out: the runs' logs, results and counterexample tapes are written to one s01Out("AC-3") directory, with a bundle.json that lists them.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv, execGuard } from "./helpers/node-report.mjs";
import { s01Out } from "./helpers/s01-out.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.resolve(HERE, "..");
const RUNNER = path.join(HERE, "mutants-run.mjs");
const MUTANTS = path.join(HERE, "mutants");
const IMPL_SEQ = path.join(HERE, "impl-seq.mjs");

// R-exec: a test counts as run only when its body reaches its last statement, which calls end()
const guard = execGuard();
const t = (name, fn) => test(name, { timeout: 900000 }, guard.wrap(name, fn));

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mut-tuning-")));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
let counter = 0;
const fresh = (name) => { const dir = path.join(scratch, `${name}-${counter++}`); fs.mkdirSync(dir, { recursive: true }); return dir; };

// ---------- the tuning files, read from the directory (P-3.1) ----------
const files = fs.readdirSync(MUTANTS).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(fs.readFileSync(path.join(MUTANTS, f), "utf8")));
const tuning = files.filter((m) => m.set === "tuning");
// the 14 mutants of plan step 4 (more may join the set in later steps)
const STEP4_IDS = [
  "check-delta-node-zero-off", "check-delta-test-kind-count-off", "env-delete-ignores-generation", "env-reserve-keeps-record", "env-write-ignores-token",
  "impl-attempt-id-kept", "impl-mergeable-held-branch", "impl-no-pause-off", "impl-record-retired-lane", "impl-resolve-keeps-branch",
  "impl-rollback-ignores-generation", "impl-route-no-path-clash", "impl-unowned-finding-dropped", "impl-unpause-touches-state",
];
const suiteKey = (s) => (s.kind === "node-test" ? `node-test ${s.file.replace(/^test\//, "")}` : `impl-seq ${s.mode} gen ${s.gen} seeds ${s.from}..${s.from + s.count - 1}`);

// ---------- running the runner ----------
function run(args, { env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [RUNNER, ...args], { cwd: RT, env: childEnv(env), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (status) => resolve({ status, out }));
  });
}
// What a run reported, read from its own output. A run that reports no mutant, or no summary, is refused (R-child: an empty selection).
function parse(res) {
  const mutants = new Map(), replays = new Map(), corpus = [];
  for (const line of res.out.split("\n")) {
    const m = /^MUTANT (\S+) \[(\S+)\] (killed|survived|error): ?(.*)$/.exec(line);
    if (m) mutants.set(m[1], { id: m[1], set: m[2], outcome: m[3], detail: m[4] });
    const r = /^REPLAY (\S+) (ok|FAIL): ?(.*)$/.exec(line);
    if (r) replays.set(r[1], { ok: r[2] === "ok", detail: r[3] });
    if (/^CORPUS /.test(line)) corpus.push(line);
  }
  const summary = JSON.parse(res.out.match(/^MUTANTS (.*)$/m)?.[1] ?? "null");
  if (!mutants.size || !summary) throw new Error(`the run reported no mutant: ${res.out.slice(-300)}`);
  const clean = JSON.parse(res.out.match(/^CLEAN (\{.*\})$/m)?.[1] ?? "null");
  return { ...res, mutants, replays, corpus, summary, clean, probe: res.out.match(/^PROBE (ok|FAIL): ?(.*)$/m) };
}

// ---------- R-out ----------
let outDir, full, cleanOnly;
const bundle = new Set(["tuning.log", "clean-only.log", "results.json", "mutants.json"]);
function start(ctx) {
  if (full) return;
  outDir = s01Out("AC-3", { t: ctx });
  full = run(["--set", "tuning", "--artifacts", outDir]);
  cleanOnly = run(["--set", "tuning", "--clean-only"]);
}
const fullRun = async (ctx) => { start(ctx); const r = await full; return parse(r); };
const cleanRun = async (ctx) => { start(ctx); return parse2(await cleanOnly); };
// a --clean-only run prints no MUTANT line, so it has its own reading
function parse2(res) {
  const clean = JSON.parse(res.out.match(/^CLEAN (\{.*\})$/m)?.[1] ?? "null");
  if (!clean) throw new Error(`the run reported no CLEAN line: ${res.out.slice(-300)}`);
  return { ...res, clean, probe: res.out.match(/^PROBE (ok|FAIL): ?(.*)$/m), suiteLines: res.out.split("\n").filter((l) => /^CLEAN (ok|FAIL) /.test(l)) };
}

// ---------- fixtures: mutants in a temp directory, run with --dir and --overlay ----------
const CD = fs.readFileSync(path.join(RT, "bin", "check-delta.mjs"), "utf8");
const FIND = "const nodeZero = executed === 0 && isNodeReport(text);";
assert.equal(CD.split(FIND).length - 1, 1, "the fixture mutant's find occurs exactly once in the checkout's check-delta.mjs");
// a text that occurs exactly twice (the fixture for a find that matches twice)
const TWICE = [...new Set(CD.split("\n").map((l) => l.trim()).filter((l) => l.length >= 20))].find((l) => CD.split(l).length - 1 === 2);
assert.ok(TWICE, "check-delta.mjs holds a line that occurs exactly twice");
const MARK = "RT-FX-MARK";
// the fixtures' own test files: each reads bin/check-delta.mjs through a relative URL, so it sees the mark only when it runs in the mutated copy
const SEE = `const mutated = fs.readFileSync(new URL("../bin/check-delta.mjs", import.meta.url), "utf8").includes(${JSON.stringify(MARK)});\n`;
const HEAD = `import assert from "node:assert/strict";\nimport fs from "node:fs";\nimport { test } from "node:test";\n${SEE}`;
const OVERLAY = {
  "fx-marks.test.mjs": `${HEAD}test("fx marks: A", () => { assert.equal(mutated, false, "A saw the mutation"); });\ntest("fx marks: B", () => { assert.ok(true); });\n`,
  "fx-calm.test.mjs": `${HEAD}test("fx calm: C", () => { assert.ok(true); });\n`,
  "fx-order.test.mjs": `${HEAD}let ran = false;\ntest("fx order: A", () => { ran = true; });\ntest("fx order: B", () => { assert.ok(!(ran && mutated), "B saw the mutation after A ran"); });\n`,
  "fx-skip.test.mjs": `${HEAD}test.skip("fx skip: S", () => { assert.ok(true); });\ntest("fx skip: ok", () => { assert.ok(true); });\n`,
  "fx-todo.test.mjs": `${HEAD}test.todo("fx todo: T");\ntest("fx todo: ok", () => { assert.ok(true); });\n`,
  "fx-empty.test.mjs": "// this file registers no tests\n",
  "fx-env.test.mjs": `${HEAD}test("fx env: no RT_ variable reaches the suite", () => { assert.deepEqual(Object.keys(process.env).filter((k) => /^RT_/.test(k)), []); });\n`,
  "fx-load.test.mjs": `${HEAD}throw new Error("fx load failure");\n`,
};
const mutant = (id, expect, over = {}) => ({ id, file: "bin/check-delta.mjs", find: FIND, replace: `${FIND} /* ${MARK} */`, set: "tuning", note: "fixture", expect, ...over });
const node = (file, test) => ({ kind: "node-test", file, test });
const seq = (over = {}) => ({ kind: "impl-seq", mode: "inproc", gen: 1, from: 1, count: 10, ...over });
const kill = (by) => ({ outcome: "killed", by });
const survive = (under) => ({ outcome: "survived", under, reason: "the fixture's suite does not observe the mutation" });
// a real mutant of the tuning set, with a smaller sequence count, for the impl-seq fixtures
const real = JSON.parse(fs.readFileSync(path.join(MUTANTS, "impl-attempt-id-kept.json"), "utf8"));
const realMut = (id, expect, over = {}) => ({ id, file: real.file, find: real.find, replace: real.replace, set: "tuning", note: "fixture", expect, ...over });

function fixtures(mutants) {
  const dir = fresh("fx-mutants"), overlay = fresh("fx-overlay");
  for (const [name, text] of Object.entries(OVERLAY)) fs.writeFileSync(path.join(overlay, name), text);
  for (const [id, m] of Object.entries(mutants)) fs.writeFileSync(path.join(dir, `${id}.json`), typeof m === "string" ? m : JSON.stringify(m, null, 1));
  return { dir, overlay, one: (id) => run(["--dir", dir, "--overlay", overlay, "--only", id]) };
}
// runs every fixture on its own (--only), a few at a time, and returns {id: parsed run}
async function runAll(fx, ids, n = 6) {
  const out = {};
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (next < ids.length) { const id = ids[next++]; out[id] = await fx.one(id); } }));
  return out;
}
const outcomeOf = (res, id) => parse(res).mutants.get(id);
// a case is an error: the runner reports `error` for the mutant and exits non-zero
function assertError(res, id, why) {
  const m = outcomeOf(res, id);
  assert.ok(m, `${id} is reported`);
  assert.equal(m.outcome, "error", `${id}: ${res.out.slice(-500)}`);
  assert.notEqual(res.status, 0, `${id}: the runner exits non-zero`);
  if (why) assert.match(m.detail, why, `${id}: the reason`);
}
// a positive control: the mutant ends as expected and the run exits 0
function assertOutcome(res, id, outcome) {
  const m = outcomeOf(res, id);
  assert.ok(m, `${id} is reported`);
  assert.equal(m.outcome, outcome, `${id}: ${res.out.slice(-500)}`);
  assert.equal(res.status, 0, `${id}: the runner exits 0: ${res.out.slice(-300)}`);
  return m;
}

// ---------- tests ----------
t("P-3.1 every set: tuning mutant file is reported, and the reported count equals the file count", async (ctx, end) => {
  const r = await fullRun(ctx);
  for (const id of STEP4_IDS) assert.ok(tuning.some((m) => m.id === id), `${id} is a tuning mutant file`);
  assert.equal(new Set(tuning.map((m) => m.id)).size, tuning.length, "the tuning ids are distinct");
  assert.deepEqual([...r.mutants.keys()].sort(), tuning.map((m) => m.id).sort(), "the reported mutants are exactly the set: tuning files");
  assert.equal(r.summary.total, tuning.length, "the reported count equals the file count");
  assert.equal(r.mutants.size, tuning.length);
  assert.ok(tuning.length >= 14);
  // a mutant of another set is not reported in a tuning run
  for (const m of files.filter((x) => x.set !== "tuning")) assert.ok(!r.mutants.has(m.id), `${m.id} (set ${m.set}) is not in a tuning run`);
  fs.writeFileSync(path.join(outDir, "tuning.log"), r.out);
  end();
});

t("P-3.2 every tuning mutant's reported outcome equals its expect.outcome, and every kill names the expected test or matches the expected message", async (ctx, end) => {
  const r = await fullRun(ctx);
  assert.equal(r.status, 0, r.out.slice(-800));
  assert.doesNotMatch(r.out, /^MUTANT \S+ \[\S+\] error/m, "no error line");
  assert.equal(r.summary.error, 0);
  const results = [];
  for (const m of tuning) {
    const got = r.mutants.get(m.id);
    assert.ok(got, `${m.id} is reported`);
    assert.equal(got.outcome, m.expect.outcome, `${m.id}: ${got.detail}`);
    if (m.expect.outcome === "killed") {
      const by = m.expect.by;
      assert.ok(got.detail.includes(suiteKey(by)), `${m.id}: killed by ${suiteKey(by)}: ${got.detail}`);
      if (by.kind === "node-test") assert.ok(got.detail.includes(`"${by.test}" failed`), `${m.id}: the failing test is "${by.test}": ${got.detail}`);
      else assert.match(got.detail, new RegExp(by.match), `${m.id}: a failure message matches ${by.match}`);
    } else assert.ok(got.detail.startsWith(`ran ${suiteKey(m.expect.under)}`), `${m.id}: ${got.detail}`);
    results.push({ id: m.id, expected: m.expect.outcome, reported: got.outcome, detail: got.detail });
  }
  fs.writeFileSync(path.join(outDir, "results.json"), `${JSON.stringify(results, null, 1)}\n`);
  assert.equal(r.summary.killed, tuning.filter((m) => m.expect.outcome === "killed").length);
  assert.equal(r.summary.survived, tuning.filter((m) => m.expect.outcome === "survived").length);
  assert.match(r.out.trimEnd().split("\n").at(-1), /^\d+ passed, 0 failed$/, "the run-all shard summary line");
  end();
});

// the failing impl-seq run, replayed on the checkout's own (clean) server from a saved tape: the half of a replay that needs no mutant
function replayOnCheckout(tapeFile) {
  const state = fresh("state");
  const env = childEnv({ REVIEW_TRACKER_JEV_FAKE: "1", REVIEW_TRACKER_STATE_DIR: state, REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"), SPEC_RALPH_SERVER_ROOT: RT });
  delete env.SPEC_RALPH_EXECUTOR_CMD;
  return spawnSync(process.execPath, [IMPL_SEQ, "--server", path.join(RT, "server"), "--work", fresh("work"), "--mode", "inproc", "--tape", tapeFile, "--no-shrink"], { cwd: RT, env, encoding: "utf8", timeout: 300000 });
}

t("P-3.3 every impl-seq kill replays from its tape and every node-test kill replays by its test name: each fails on the mutant and passes clean", async (ctx, end) => {
  const r = await fullRun(ctx);
  const kills = tuning.filter((m) => m.expect.outcome === "killed");
  assert.ok(kills.some((m) => m.expect.by.kind === "node-test") && kills.some((m) => m.expect.by.kind === "impl-seq"), "both kinds of kill are in the set");
  for (const m of kills) {
    const rp = r.replays.get(m.id);
    assert.ok(rp, `${m.id}: a REPLAY line`);
    assert.ok(rp.ok, `${m.id}: ${rp.detail}`);
    assert.match(rp.detail, m.expect.by.kind === "node-test" ? /re-run alone fails on the mutant and passes clean/ : /tape fails again on the mutant and passes on the clean copy/);
    if (m.expect.by.kind === "node-test") assert.ok(rp.detail.includes(`"${m.expect.by.test}"`), `${m.id}: the replay re-ran the named test`);
  }
  assert.equal([...r.replays.keys()].length, kills.length, "one replay per kill, none for a survivor");
  // the tape each impl-seq kill wrote is a saved counterexample that passes on the clean checkout (the mutant half is the runner's own replay above)
  for (const m of kills.filter((x) => x.expect.by.kind === "impl-seq")) {
    const file = path.join(outDir, `${m.id}.tape.json`);
    bundle.add(`${m.id}.tape.json`);
    const tape = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.ok(Array.isArray(tape.tape) && tape.tape.length > 0 && Number.isInteger(tape.seed) && [1, 2].includes(tape.gen), `${m.id}: a replayable tape`);
    const clean = replayOnCheckout(file);
    assert.equal(clean.status, 0, `${m.id}: the tape passes on the clean checkout: ${clean.stdout.slice(-300)}`);
    assert.match(clean.stdout, /"sequences":1,"failed":0/, `${m.id}: the clean replay ran its sequence`);
  }
  // a corpus tape named by a mutant still fails on it
  for (const m of tuning.filter((x) => x.corpus)) for (const c of m.corpus) assert.ok(r.corpus.some((l) => l.startsWith(`CORPUS ${m.id} ${c} ok`)), `${m.id}: corpus tape ${c} fails on the mutant`);
  end();
});

t("P-3.3 a kill that does not replay is an error (control: the same kind of mutant, whose named test fails alone, is killed)", async (ctx, end) => {
  const fx = fixtures({
    "pc-kill-node": mutant("pc-kill-node", kill(node("fx-marks.test.mjs", "fx marks: A"))),
    // B fails only after A ran in the same process, so re-running B alone passes on the mutant: the kill is not reproducible
    "n-replay-alone": mutant("n-replay-alone", kill(node("fx-order.test.mjs", "fx order: B"))),
  });
  const res = await runAll(fx, ["pc-kill-node", "n-replay-alone"]);
  const ok = assertOutcome(res["pc-kill-node"], "pc-kill-node", "killed");
  assert.match(ok.detail, /"fx marks: A" failed/);
  assert.match(res["pc-kill-node"].out, /^REPLAY pc-kill-node ok/m);
  assertError(res["n-replay-alone"], "n-replay-alone", /does not replay/);
  assert.match(res["n-replay-alone"].out, /^REPLAY n-replay-alone FAIL/m);
  // F-014: a mutant-side tape replay is credited from a SUMMARY with sequences >= 1 and failed >= 1, never from exit 1 and a matching FAIL
  // block alone. Each fixture is the real impl-attempt-id-kept mutant plus a hook that, only when the driver replays a tape (--tape), prints
  // the FAIL block the kill matches and exits 1 with the SUMMARY line `tail` says. The mutant run itself (no --tape) is the real kill.
  const hook = (tail) => `void dispatchId; if (process.argv.includes("--tape")) { const q = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf("--tape") + 1], "utf8")); console.log("FAIL: inproc sequence seed " + q.seed + " (1 steps, 1 calls)"); console.log("  lane L was dispatched again (iteration 2) on attempt id a1, which is not new"); ${tail} process.exit(1); }`;
  const by = real.expect.by;
  const fixture = (id, tail) => realMut(id, kill({ ...by }), { replace: hook(tail) });
  const fx2 = fixtures({
    "pc-replay-summary": fixture("pc-replay-summary", `console.log('SUMMARY {"mode":"inproc","sequences":1,"failed":1}');`),
    "n-replay-no-summary": fixture("n-replay-no-summary", ""),
    "n-replay-zero-sequences": fixture("n-replay-zero-sequences", `console.log('SUMMARY {"mode":"inproc","sequences":0,"failed":1}');`),
    "n-replay-no-failure": fixture("n-replay-no-failure", `console.log('SUMMARY {"mode":"inproc","sequences":1,"failed":0}');`),
  });
  const res2 = await runAll(fx2, ["pc-replay-summary", "n-replay-no-summary", "n-replay-zero-sequences", "n-replay-no-failure"], 4);
  assertOutcome(res2["pc-replay-summary"], "pc-replay-summary", "killed");
  assert.match(res2["pc-replay-summary"].out, /^REPLAY pc-replay-summary ok/m);
  for (const id of ["n-replay-no-summary", "n-replay-zero-sequences", "n-replay-no-failure"]) {
    assertError(res2[id], id, /does not replay/);
    assert.match(res2[id].out, new RegExp(`^REPLAY ${id} FAIL`, "m"));
  }
  assert.match(outcomeOf(res2["n-replay-no-summary"], "n-replay-no-summary").detail, /no SUMMARY/);
  assert.match(outcomeOf(res2["n-replay-zero-sequences"], "n-replay-zero-sequences").detail, /0 sequences/);
  end();
});

t("P-3.3 a declared corpus replay is credited only when it names the expected seed and its SUMMARY shows one completed sequence and one failure (wrong seed, no SUMMARY and an early exit are errors)", async (ctx, end) => {
  // F-019: a declared mutant-side corpus replay (seed-1199.json) counts toward the kill only from its own output. Each fixture is the real
  // impl-attempt-id-kept mutant (a real kill, and a kill replay the hook answers correctly) plus a hook that, only when the driver replays
  // the corpus tape, prints what `corpusTail` says. The clean-side replay of the same tape is the real driver and passes.
  const corpus = "seed-1199.json";
  const by = real.expect.by;
  const hook = (corpusTail) => `void dispatchId; if (process.argv.includes("--tape")) { const f = process.argv[process.argv.indexOf("--tape") + 1]; const q = JSON.parse(fs.readFileSync(f, "utf8")); const corpus = f.split("/").slice(-3).join("/") === "corpus/impl-seq/" + ${JSON.stringify(corpus)}; const hit = (s) => console.log("FAIL: inproc sequence seed " + s + " (1 steps, 1 calls)\\n  lane L was dispatched again (iteration 2) on attempt id a1, which is not new"); if (corpus) { ${corpusTail} } else { hit(q.seed); console.log('SUMMARY {"mode":"inproc","sequences":1,"failed":1}'); } process.exit(1); }`;
  const fixture = (id, corpusTail) => realMut(id, kill({ ...by }), { replace: hook(corpusTail), corpus: [corpus] });
  const ids = ["pc-corpus-credited", "n-corpus-wrong-seed", "n-corpus-no-summary", "n-corpus-early-exit"];
  const fx = fixtures({
    "pc-corpus-credited": fixture("pc-corpus-credited", `hit(q.seed); console.log('SUMMARY {"mode":"inproc","sequences":1,"failed":1}');`),
    "n-corpus-wrong-seed": fixture("n-corpus-wrong-seed", `hit(q.seed + 1); console.log('SUMMARY {"mode":"inproc","sequences":1,"failed":1}');`),
    "n-corpus-no-summary": fixture("n-corpus-no-summary", `hit(q.seed);`),
    "n-corpus-early-exit": fixture("n-corpus-early-exit", `hit(q.seed); console.log('SUMMARY {"mode":"inproc","sequences":0,"failed":1}');`),
  });
  const res = await runAll(fx, ids, 4);
  assertOutcome(res["pc-corpus-credited"], "pc-corpus-credited", "killed");
  assert.match(res["pc-corpus-credited"].out, new RegExp(`^CORPUS pc-corpus-credited ${corpus} ok`, "m"));
  const why = { "n-corpus-wrong-seed": /expected seed 1199/, "n-corpus-no-summary": /no SUMMARY/, "n-corpus-early-exit": /0 sequences/ };
  for (const id of ids.slice(1)) {
    assertError(res[id], id, new RegExp(`corpus tape ${corpus} is not credited.*${why[id].source}`));
    assert.match(res[id].out, new RegExp(`^CORPUS ${id} ${corpus} FAIL`, "m"));
  }
  end();
});

t("P-3.4 impl-rollback-ignores-generation is reported survived after its under suite ran and passed on the mutant, never not run or GAP", async (ctx, end) => {
  const r = await fullRun(ctx);
  const file = JSON.parse(fs.readFileSync(path.join(MUTANTS, "impl-rollback-ignores-generation.json"), "utf8"));
  assert.equal(file.expect.outcome, "survived");
  assert.deepEqual({ kind: file.expect.under.kind, mode: file.expect.under.mode, gen: file.expect.under.gen }, { kind: "impl-seq", mode: "inproc", gen: 1 }, "under names impl-seq inproc gen 1");
  assert.ok(file.expect.reason.trim().length > 0 && /equivalent within one process/.test(file.expect.reason), "the reason is kept");
  assert.equal(file.expect.by, undefined);
  assert.ok(!("killed_by" in file));
  const m = r.mutants.get(file.id);
  assert.equal(m.outcome, "survived");
  assert.match(m.detail, /^ran impl-seq inproc gen 1 seeds 1\.\.\d+ on the mutant and it passed: \d+ sequences passed$/, "the suite ran on the mutant");
  assert.equal(Number(m.detail.match(/: (\d+) sequences passed/)[1]), file.expect.under.count, "every sequence of the suite ran");
  assert.doesNotMatch(r.out, /GAP|not run/i);
  assert.ok(!r.replays.has(file.id), "a survivor has nothing to replay");
  end();
});

// the cases that must each be an error. The control for each is the pc-* mutant they derive from (one change).
const PC_KILL = () => mutant("pc-kill-node", kill(node("fx-marks.test.mjs", "fx marks: A")));
t("P-3.5 a mutant whose find matches zero or two times, a malformed mutant file, and a failure that matches no expectation are each reported error, and the runner exits non-zero", async (ctx, end) => {
  const pc = PC_KILL();
  const cases = {
    "pc-kill-node": pc,
    "pc-survive-node": mutant("pc-survive-node", survive(node("fx-calm.test.mjs", "fx calm: C"))),
    "n-find-zero": { ...pc, id: "n-find-zero", find: "this text is nowhere in check-delta.mjs", replace: "x" },
    "n-find-twice": { ...pc, id: "n-find-twice", find: TWICE, replace: `${TWICE} /* ${MARK} */` },
    "n-bad-json": "{ \"id\": \"n-bad-json\", ",
    "n-legacy-killed-by": (({ expect, ...rest }) => ({ ...rest, id: "n-legacy-killed-by", killed_by: { kind: "node-test", file: "test/fx-marks.test.mjs" } }))(pc),
    "n-no-expect": (({ expect, ...rest }) => ({ ...rest, id: "n-no-expect" }))(pc),
    "n-id-mismatch": { ...pc, id: "some-other-id" },
    "n-bad-set": { ...pc, id: "n-bad-set", set: "everything" },
    "n-file-outside": { ...pc, id: "n-file-outside", file: "test/helpers/pbt.mjs" },
    "n-seq-no-match": mutant("n-seq-no-match", kill(seq())),
    "n-bad-regex": mutant("n-bad-regex", kill(seq({ match: "(" }))),
    "n-unknown-key": { ...pc, id: "n-unknown-key", expect: { ...pc.expect, mach: "x" } },
    "n-survive-no-reason": (({ reason, ...u }) => mutant("n-survive-no-reason", u))(survive(node("fx-calm.test.mjs", "fx calm: C"))),
    "n-unparseable": { ...pc, id: "n-unparseable", replace: `${FIND} )))` },
    // a failure that matches no expectation: the suite fails, but not in the named test
    "n-wrong-test": mutant("n-wrong-test", kill(node("fx-marks.test.mjs", "fx marks: B"))),
    "n-wrong-message": realMut("n-wrong-message", kill(seq({ match: "no such failure message anywhere" }))),
    "pc-right-message": realMut("pc-right-message", kill(seq({ match: "was dispatched again .* attempt id .*, which is not new" }))),
  };
  const fx = fixtures(cases);
  const res = await runAll(fx, Object.keys(cases));
  // controls first: each positive control ends as expected and the run exits 0
  assertOutcome(res["pc-kill-node"], "pc-kill-node", "killed");
  assertOutcome(res["pc-survive-node"], "pc-survive-node", "survived");
  const right = assertOutcome(res["pc-right-message"], "pc-right-message", "killed");
  assert.match(right.detail, /was dispatched again/);
  // then each negative case
  assertError(res["n-find-zero"], "n-find-zero", /find matches 0 times/);
  assertError(res["n-find-twice"], "n-find-twice", /find matches 2 times/);
  for (const id of ["n-bad-json", "n-legacy-killed-by", "n-no-expect", "n-id-mismatch", "n-bad-set", "n-file-outside", "n-seq-no-match", "n-bad-regex", "n-unknown-key", "n-survive-no-reason"]) assertError(res[id], id, /malformed mutant file/);
  assertError(res["n-unparseable"], "n-unparseable", /does not parse/);
  assertError(res["n-wrong-test"], "n-wrong-test", /failing tests do not include "fx marks: B"/);
  assertError(res["n-wrong-message"], "n-wrong-message", /no failure message matches/);
  end();
});

t("P-3.5 a suite that did not start, ran no test, or whose named test is skipped, todo or absent is an error, and an empty selection is refused", async (ctx, end) => {
  const cases = {
    "pc-survive-ok-in-skip-file": mutant("pc-survive-ok-in-skip-file", survive(node("fx-skip.test.mjs", "fx skip: ok"))),
    "pc-survive-ok-in-todo-file": mutant("pc-survive-ok-in-todo-file", survive(node("fx-todo.test.mjs", "fx todo: ok"))),
    "n-named-skipped": mutant("n-named-skipped", survive(node("fx-skip.test.mjs", "fx skip: S"))),
    "n-named-skipped-kill": mutant("n-named-skipped-kill", kill(node("fx-skip.test.mjs", "fx skip: S"))),
    "n-named-todo": mutant("n-named-todo", survive(node("fx-todo.test.mjs", "fx todo: T"))),
    "n-named-todo-kill": mutant("n-named-todo-kill", kill(node("fx-todo.test.mjs", "fx todo: T"))),
    "n-named-absent": mutant("n-named-absent", kill(node("fx-marks.test.mjs", "fx marks: no such test"))),
    "n-no-tests": mutant("n-no-tests", survive(node("fx-empty.test.mjs", "fx empty: nothing"))),
    "n-file-does-not-load": mutant("n-file-does-not-load", survive(node("fx-load.test.mjs", "fx load: never"))),
    "n-no-such-file": mutant("n-no-such-file", kill(node("fx-not-there.test.mjs", "fx marks: A"))),
  };
  const fx = fixtures(cases);
  const res = await runAll(fx, Object.keys(cases));
  assertOutcome(res["pc-survive-ok-in-skip-file"], "pc-survive-ok-in-skip-file", "survived");
  assertOutcome(res["pc-survive-ok-in-todo-file"], "pc-survive-ok-in-todo-file", "survived");
  assertError(res["n-named-skipped"], "n-named-skipped", /did not run \(SKIP\)/);
  assertError(res["n-named-skipped-kill"], "n-named-skipped-kill", /did not run \(SKIP\)/);
  assertError(res["n-named-todo"], "n-named-todo", /did not run \(TODO\)/);
  assertError(res["n-named-todo-kill"], "n-named-todo-kill", /did not run \(TODO\)/);
  assertError(res["n-named-absent"], "n-named-absent", /is not among the results/);
  assertError(res["n-no-tests"], "n-no-tests", /no test of fx-empty\.test\.mjs ran/);
  assertError(res["n-file-does-not-load"], "n-file-does-not-load", /did not load|no test of/);
  assertError(res["n-no-such-file"], "n-no-such-file", /malformed mutant file/);
  // an empty selection (an id that matches no file) is refused by the runner, and by this harness's reader of what a run reported
  const none = await run(["--dir", fx.dir, "--overlay", fx.overlay, "--only", "no-such-mutant"]);
  assert.notEqual(none.status, 0, "the runner refuses an empty selection");
  assert.throws(() => parse(none), /reported no mutant/);
  const emptyDir = fresh("empty-mutants");
  const empty = await run(["--dir", emptyDir]);
  assert.notEqual(empty.status, 0);
  assert.throws(() => parse(empty), /reported no mutant/);
  end();
});

t("P-3.5 a survivor whose suite fails, or a mutant that survives when it was expected killed, fails the run (and impl-seq runs in real mode)", async (ctx, end) => {
  const cases = {
    "n-survive-but-suite-fails": mutant("n-survive-but-suite-fails", survive(node("fx-marks.test.mjs", "fx marks: B"))),
    "n-survives-unexpectedly": mutant("n-survives-unexpectedly", kill(node("fx-calm.test.mjs", "fx calm: C"))),
    "n-seq-survive-but-fails": realMut("n-seq-survive-but-fails", survive(seq())),
    "pc-survive-real": mutant("pc-survive-real", survive(seq({ mode: "real", from: 5081, count: 1 }))),
  };
  const fx = fixtures(cases);
  const res = await runAll(fx, Object.keys(cases));
  assertError(res["n-survive-but-suite-fails"], "n-survive-but-suite-fails", /named by under failed on the mutant/);
  assertError(res["n-seq-survive-but-fails"], "n-seq-survive-but-fails", /named by under failed on the mutant/);
  // a mutant that survives although its file expects a kill is reported as it happened and fails the run
  const unexpected = parse(res["n-survives-unexpectedly"]).mutants.get("n-survives-unexpectedly");
  assert.equal(unexpected.outcome, "survived");
  assert.notEqual(res["n-survives-unexpectedly"].status, 0, "the runner exits non-zero for a survivor that was expected killed");
  assert.match(res["n-survives-unexpectedly"].out, /\(expected killed\)/);
  // the real backend runs through the same runner: a clean real-mode pass, then the survivor
  const real = assertOutcome(res["pc-survive-real"], "pc-survive-real", "survived");
  assert.match(real.detail, /^ran impl-seq real gen 1 seeds 5081\.\.5081 on the mutant and it passed: 1 sequences passed$/);
  end();
});

t("P-3.6 --clean-only runs every suite the selected mutants name on the clean copy and reports a positive count with 0 failed", async (ctx, end) => {
  const r = await cleanRun(ctx);
  const suites = new Set(tuning.map((m) => suiteKey(m.expect.by ?? m.expect.under)));
  assert.equal(r.status, 0, r.out.slice(-800));
  assert.ok(r.clean.suites > 0, "a positive count");
  assert.equal(r.clean.suites, suites.size, "the count is the number of distinct suites the tuning mutants name");
  assert.equal(r.clean.failed, 0);
  assert.equal(r.suiteLines.length, suites.size);
  for (const s of suites) assert.ok(r.suiteLines.some((l) => l.startsWith(`CLEAN ok ${s}:`)), `${s} ran clean and passed`);
  assert.doesNotMatch(r.out, /^MUTANT /m, "--clean-only applies no mutant");
  fs.writeFileSync(path.join(outDir, "clean-only.log"), r.out);
  // the full run's clean pass ran the same suites
  const f = await fullRun(ctx);
  assert.deepEqual(f.clean, r.clean);
  // controls: a selection that names no suite is refused, and a clean copy that fails a suite fails the run
  const none = await run(["--clean-only", "--only", "no-such-mutant"]);
  assert.notEqual(none.status, 0, "zero suites is not a pass");
  const fx = fixtures({ "n-clean-fails": mutant("n-clean-fails", survive(node("fx-load.test.mjs", "fx load: never"))), "pc-clean-ok": mutant("pc-clean-ok", survive(node("fx-calm.test.mjs", "fx calm: C"))) });
  const bad = await run(["--clean-only", "--dir", fx.dir, "--overlay", fx.overlay, "--only", "n-clean-fails"]);
  assert.notEqual(bad.status, 0, "a suite that fails on the clean copy fails the run");
  assert.deepEqual(parse2(bad).clean, { suites: 1, failed: 1 });
  const good = await run(["--clean-only", "--dir", fx.dir, "--overlay", fx.overlay, "--only", "pc-clean-ok"]);
  assert.equal(good.status, 0, good.out.slice(-300));
  assert.deepEqual(parse2(good).clean, { suites: 1, failed: 0 });
  // a suite behaves the same under a shard's environment: no RT_ variable of the caller (RT_RUN_ID, RT_JOBS, RT_TD, RT_TRACKER_ROOT ...) reaches it.
  // The control: the same test file, started with those variables, fails.
  const POLLUTED = { RT_RUN_ID: "1.2", RT_JOBS: "3", RT_ONLY: "x", RT_TD: HERE, RT_TRACKER_ROOT: RT, RT_ALLOW_TRACKER_ROOT: "1", RT_PBT_SEED: "3", RT_IMPL_SEQ_DIR: "/x" };
  const envFx = fixtures({ "pc-env": mutant("pc-env", survive(node("fx-env.test.mjs", "fx env: no RT_ variable reaches the suite"))) });
  const bare = spawnSync(process.execPath, ["--test", path.join(envFx.overlay, "fx-env.test.mjs")], { cwd: envFx.overlay, env: childEnv({ RT_RUN_ID: "1.2" }), encoding: "utf8" });
  assert.notEqual(bare.status, 0, "the fixture test fails when an RT_ variable reaches it");
  const polluted = await run(["--dir", envFx.dir, "--overlay", envFx.overlay, "--only", "pc-env"], { env: POLLUTED });
  assertOutcome(polluted, "pc-env", "survived");
  end();
});

const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
t("P-3.7 a node-test kill runs the copy's own test/ tree: the clean-pass probe reads back a marker written into the copy's server/ through a test's relative import", async (ctx, end) => {
  const watched = ["bin/check-delta.mjs", "server/impl.mjs", "server/environment.mjs"].map((f) => path.join(RT, f));
  const before = watched.map(sha);
  const c = await cleanRun(ctx);
  assert.ok(c.probe, "the clean pass printed a probe line");
  assert.equal(c.probe[1], "ok", c.probe[0]);
  assert.match(c.probe[2], /marker written into the copy's server\/ and bin\/ was read back through a relative import \(and a wrong token fails\)/);
  const f = await fullRun(ctx);
  assert.equal(f.probe?.[1], "ok");
  // a test that reads ../bin through a relative URL sees the mutated copy and fails (it passes on the checkout, which holds no mark) ...
  const fx = fixtures({ "pc-kill-node": PC_KILL() });
  const k = await fx.one("pc-kill-node");
  assertOutcome(k, "pc-kill-node", "killed");
  assert.match(k.out, /^PROBE ok/m);
  // ... and the checkout itself was not touched by any of these runs
  assert.ok(!CD.includes(MARK) && !fs.readFileSync(path.join(RT, "bin", "check-delta.mjs"), "utf8").includes(MARK), "the checkout holds no mutation mark");
  assert.deepEqual(watched.map(sha), before, "the checkout's bin/ and server/ files are unchanged");
  // the node-test kills of the tuning set ran contract tests that import the tracker (importRT, which resolves to the copy next to the test dir)
  for (const m of tuning.filter((x) => x.expect.by?.kind === "node-test")) assert.equal(f.mutants.get(m.id).outcome, "killed", m.id);
  end();
});

// ---------- R-exec: the declared titles are exactly this list (written by hand, in file order), and every declared test finished ----------
const EXPECTED = [
  "P-3.1 every set: tuning mutant file is reported, and the reported count equals the file count",
  "P-3.2 every tuning mutant's reported outcome equals its expect.outcome, and every kill names the expected test or matches the expected message",
  "P-3.3 every impl-seq kill replays from its tape and every node-test kill replays by its test name: each fails on the mutant and passes clean",
  "P-3.3 a kill that does not replay is an error (control: the same kind of mutant, whose named test fails alone, is killed)",
  "P-3.3 a declared corpus replay is credited only when it names the expected seed and its SUMMARY shows one completed sequence and one failure (wrong seed, no SUMMARY and an early exit are errors)",
  "P-3.4 impl-rollback-ignores-generation is reported survived after its under suite ran and passed on the mutant, never not run or GAP",
  "P-3.5 a mutant whose find matches zero or two times, a malformed mutant file, and a failure that matches no expectation are each reported error, and the runner exits non-zero",
  "P-3.5 a suite that did not start, ran no test, or whose named test is skipped, todo or absent is an error, and an empty selection is refused",
  "P-3.5 a survivor whose suite fails, or a mutant that survives when it was expected killed, fails the run (and impl-seq runs in real mode)",
  "P-3.6 --clean-only runs every suite the selected mutants name on the clean copy and reports a positive count with 0 failed",
  "P-3.7 a node-test kill runs the copy's own test/ tree: the clean-pass probe reads back a marker written into the copy's server/ through a test's relative import",
];
test("guard: executed-count", () => {
  assert.deepEqual(guard.declared.map((d) => d.name), EXPECTED, "the declared tests are exactly the hand-written list");
  assert.deepEqual(guard.problems(), [], "declared tests that did not run to their last assertion");
  assert.ok(guard.declared.every((d) => !d.skip));
  for (const pin of ["P-3.1", "P-3.2", "P-3.3", "P-3.4", "P-3.5", "P-3.6", "P-3.7"]) assert.ok(EXPECTED.some((e) => e.startsWith(`${pin} `)), `a test for ${pin}`);
  // the artifact directory holds every file bundle.json lists
  assert.ok(outDir, "the artifact directory exists");
  fs.writeFileSync(path.join(outDir, "bundle.json"), `${JSON.stringify({ files: [...bundle, "bundle.json"] }, null, 1)}\n`);
  const listed = JSON.parse(fs.readFileSync(path.join(outDir, "bundle.json"), "utf8")).files;
  for (const f of listed) assert.ok(fs.statSync(path.join(outDir, f)).size > 0, `${f} is missing or empty in ${outDir}`);
  assert.ok(listed.length > 4);
  // negative controls: a removed registration and an extra one differ from the list
  assert.notDeepEqual(guard.declared.map((d) => d.name).slice(1), EXPECTED);
  assert.notDeepEqual([...guard.declared.map((d) => d.name), "P-3.9 an extra test"], EXPECTED);
  // a body that returns early is listed
  const early = execGuard();
  const body = early.wrap("early", (ctx, end) => { if (ctx) return; end(); });
  return assert.rejects(body(true), /returned before its last statement/).then(() => assert.deepEqual(early.problems(), ["early"]));
});
