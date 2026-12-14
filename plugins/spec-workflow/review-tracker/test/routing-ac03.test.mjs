// AC-3 (model-routing plan, step 4): in shadow every executor and attester assignment makes one request, records one decision and
// leaves the command unchanged; on a live run any routing failure (timeout, error, low confidence, no key) leaves the assignment
// succeeding with today's settings; what is sent to TypeSafe is an allow-list. Run it through `node test/routing-pins.mjs AC-3`.
// Expected values are the plan's `## Pins` P-3.1 to P-3.6, written out here (not read from the router). Builds are created under old
// rules in their own temporary git repos, as test/repro-handover.test.mjs does; the fake stands in for TypeSafe.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";
import { noKeyChild, resetRouting, setFake, startLog } from "./routing-fixtures.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "routing-ac03-")));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
resetRouting();
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
delete process.env.REX_SESSION;
process.env.REVIEW_TRACKER_REX = "0";
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(HERE, "..", "companions");
const { tools, setLegacyRules } = await import(path.join(SERVER, "review-tracker.mjs"));
setLegacyRules(true);

const write = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, v);
};
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
// fixed dates: two fixtures built from the same files get the same base commit
const FIXED_DATE = "2026-01-01T00:00:00Z";
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_DATE: FIXED_DATE, GIT_COMMITTER_DATE: FIXED_DATE } }).trim();
const call = (name, args) => tools[name].run(args);

const STEPS = `## Steps

1. **Touch a file.** Files: \`src/a.mjs\`.
   Depends on: none

2. **Touch b.** Files: \`src/b.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |
| AC-2 | 2 | [behavioral] [new] \`test -f tests/b.test.mjs\` |

## Verification

- \`test -f README.md\`
`;
const PLAN = `# shadow plan
> Status: APPROVED by user on 2026-12-03

${STEPS}
## Stakes

- Never acceptable:
  - PLAN_STAKES_MARKER a plan-level line
- Routine scale and workflow: PLAN_ROUTINE_LINE
`;
const SPEC = `# spec

## Stakes

- Never acceptable:
  - SPEC_STAKES_MARKER first line
  - SPEC_STAKES_MARKER second line
- Routine scale and workflow: SPEC_ROUTINE_LINE

## Non-goals

- NOT_A_STAKE
`;
const makeRepo = (name) => {
  // each fixture has its own directory with the same inner names, so two builds differ only in the temp root
  const repo = path.join(root, name, "repo");
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "fixture@localhost");
  git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  write(path.join(repo, ".gitignore"), ".spec-ralph/\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  return repo;
};
let seq = 0;
const build = async (label, extra = {}, { spec = true } = {}) => {
  const name = `${label}-${seq++}`;
  const repo = makeRepo(name);
  const planFile = path.join(root, name, "p.plan.md");
  write(planFile, PLAN);
  if (spec) write(path.join(root, name, "p.md"), SPEC);
  const run = await call("create_impl_run", { plan_path: planFile, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, ...extra });
  return { name, repo, run };
};
const stateOf = (b) => read(b.run.state_file);
const decisions = (b, point) => stateOf(b).routing.decisions.filter((d) => d.point === point);

const settings = (command) => {
  const out = {};
  for (const m of command.matchAll(/\s'?--(executor-model|executor-effort|model|effort)'? '?([A-Za-z0-9._:/-]+)'?(?=\s)/g)) out[m[1]] = m[2];
  return out;
};
const normal = (b, command) => {
  const st = stateOf(b);
  return command
    .split(st.run_id).join("<RUN>")
    .split(st.run8).join("<RUN8>")
    .split(path.join(root, b.name)).join("<TMP>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<ATTEMPT>");
};
const runCommand = (command, executor) => {
  const env = { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor };
  delete env.NODE_TEST_CONTEXT; // the lane command is not part of this test run
  const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000, env });
  assert.equal(ran.status, 0, ran.stderr);
};
const ADD_A = "mkdir -p src && echo 'x' >> src/a.mjs";
const route = (b, ids = ["T-1"]) => call("route_wave", { run_id: b.run.run_id, candidates: ids.map((task_id) => ({ task_id })) });
const assignIteration = (b, task_id = "T-1") => call("assign_lane_iteration", { run_id: b.run.run_id, task_id });
// runs an assigned iteration and records it
const finishIteration = async (b, lane, executor = ADD_A) => {
  runCommand(lane.command, executor);
  return call("record_lane_iteration", { run_id: b.run.run_id, lane_id: lane.lane_id });
};
const assignAttest = (b, lane) => call("assign_lane_attest", { run_id: b.run.run_id, lane_id: lane.lane_id });
const recordAttest = (b, lane, at, verdict) => {
  write(at.output_file, `ATTEST ${at.task ?? "T-1"}: ${verdict} — checked the diff and ran it\n`);
  return call("record_lane_attest", { run_id: b.run.run_id, lane_id: lane.lane_id });
};
// "launch settings" of an executor: the --executor-lane, --executor-model and --executor-effort values of the lane's stored arguments
const launchOf = (args) => Object.fromEntries(["--executor-lane", "--executor-model", "--executor-effort"].map((k) => [k, args.includes(k) ? args[args.indexOf(k) + 1] : null]));
const laneOf = (b, id) => stateOf(b).lanes.find((l) => l.id === id);
// the same fixture driven with routing off: the commands today's code emits
const offCommands = async () => {
  const off = await build("off", { routing: "off" });
  await route(off);
  const lane = await assignIteration(off);
  await finishIteration(off, lane);
  const at = await assignAttest(off, lane);
  await call("close_impl_run", { run_id: off.run.run_id, outcome: "aborted" }); // frees its port reservation: the next run gets the same port
  return { off, lane, at };
};

test("P-3.1 on a shadow run each assignment makes one request, records one decision of its point, and the commands are the off commands", async (t) => {
  resetRouting();
  const log = startLog(root);
  const off = await offCommands();
  const b = await build("p31");
  assert.equal(b.run.routing.mode, "shadow");
  await route(b);
  let mark = log.count();
  const lane = await assignIteration(b);
  assert.equal(log.count() - mark, 1);
  assert.equal(decisions(b, "executor").length, 1);
  assert.equal(decisions(b, "attester").length, 0);
  await finishIteration(b, lane);
  mark = log.count();
  const at = await assignAttest(b, lane);
  assert.equal(log.count() - mark, 1);
  assert.equal(decisions(b, "attester").length, 1);
  assert.equal(stateOf(b).routing.decisions.length, 2);
  assert.equal(normal(b, lane.command), normal(off.off, off.lane.command));
  assert.equal(normal(b, at.command), normal(off.off, off.at.command));
  pinRan(t, "P-3.1");
});

test("P-3.2 with the fake at complexity 0 and capability 0 both shadow decisions route quick and run the run's fixed settings", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0 });
  const b = await build("p32");
  await route(b);
  const lane = await assignIteration(b);
  await finishIteration(b, lane);
  await assignAttest(b, lane);
  const [ex] = decisions(b, "executor");
  const [att] = decisions(b, "attester");
  assert.equal(ex.routed.tier, "quick");
  assert.equal(att.routed.tier, "quick");
  assert.equal(ex.mode, "shadow");
  assert.equal(att.mode, "shadow");
  assert.deepEqual(ex.ran, { vendor: "claude", model: null, effort: "high", tier: null });
  assert.deepEqual(att.ran, { vendor: "codex", model: null, effort: "medium", tier: null });
  pinRan(t, "P-3.2");
});

// ---- P-3.3: a live run whose routing cannot answer still assigns, with the off run's settings

const failures = [
  ["the fake delay_ms 10000", { delay_ms: 10000 }, (f) => f === "timeout"],
  ["the fake throw", { throw: true }, (f) => typeof f === "string" && f.includes("error")],
  ["low complexity confidence", { confidence_complexity: 0.2, confidence_capability: 0.9 }, (f) => f === "low confidence"],
  ["low capability confidence", { confidence_capability: 0.2, confidence_complexity: 0.9 }, (f) => f === "low confidence"],
];

test("P-3.3 a live run with a slow, failing, unsure or keyless router assigns anyway, with the off run's settings and one fallback decision each", async (t) => {
  resetRouting();
  const off = await offCommands();
  const offIter = launchOf(laneOf(off.off, off.lane.lane_id).launch_spec.args);
  assert.deepEqual(offIter, { "--executor-lane": "claude", "--executor-model": null, "--executor-effort": "high" });
  const offAttest = settings(off.at.command);
  for (const [label, cfg, ok] of failures) {
    setFake(cfg);
    const b = await build("p33", { routing: "live" });
    await route(b);
    let t0 = Date.now();
    const lane = await assignIteration(b);
    assert.ok(Date.now() - t0 < 4500, `${label}: the iteration assignment took ${Date.now() - t0} ms`);
    assert.deepEqual(launchOf(laneOf(b, lane.lane_id).launch_spec.args), offIter, label);
    assert.equal(laneOf(b, lane.lane_id).status, "running", label);
    assert.equal(laneOf(b, lane.lane_id).iterations, 0, label);
    const rec = await finishIteration(b, lane);
    assert.equal(rec.lane_status, "attesting", label);
    assert.equal(laneOf(b, lane.lane_id).iterations, 1, label);
    t0 = Date.now();
    const at = await assignAttest(b, lane);
    assert.ok(Date.now() - t0 < 4500, `${label}: the attest assignment took ${Date.now() - t0} ms`);
    assert.deepEqual(settings(at.command), offAttest, label);
    assert.equal(laneOf(b, lane.lane_id).status, "attesting", label);
    const [ex] = decisions(b, "executor");
    const [att] = decisions(b, "attester");
    assert.equal(decisions(b, "executor").length, 1, label);
    assert.equal(decisions(b, "attester").length, 1, label);
    assert.ok(ok(ex.fallback), `${label}: executor fallback ${ex.fallback}`);
    assert.ok(ok(att.fallback), `${label}: attester fallback ${att.fallback}`);
    assert.equal(ex.mode, "live", label);
    assert.deepEqual(ex.ran, ex.fixed_choice, label);
    assert.deepEqual(att.ran, att.fixed_choice, label);
  }
  // no TypeSafe key, the fake off: the whole flow runs in a child process with an empty HOME
  const script = `
    import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { execFileSync, spawnSync } from "node:child_process";
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "routing-ac03-nokey-")));
    process.env.REVIEW_TRACKER_NO_STDIO = "1"; process.env.REVIEW_TRACKER_REX = "0";
    process.env.REVIEW_TRACKER_STATE_DIR = path.join(dir, "state");
    process.env.REVIEW_TRACKER_COMPANION_ROOT = ${JSON.stringify(path.join(HERE, "..", "companions"))};
    const { tools, setLegacyRules } = await import(${JSON.stringify(path.join(SERVER, "review-tracker.mjs"))});
    setLegacyRules(true);
    const repo = path.join(dir, "repo"); fs.mkdirSync(repo);
    const git = (...a) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
    git("init", "-q", "-b", "main"); git("config", "user.email", "f@localhost"); git("config", "user.name", "f");
    fs.writeFileSync(path.join(repo, "README.md"), "base"); fs.writeFileSync(path.join(repo, ".gitignore"), ".spec-ralph/\\n");
    git("add", "."); git("commit", "-qm", "base");
    const plan = path.join(dir, "p.plan.md"); fs.writeFileSync(plan, ${JSON.stringify(PLAN)});
    const run = await tools.create_impl_run.run({ plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, routing: "live" });
    await tools.route_wave.run({ run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
    const t0 = Date.now();
    const lane = await tools.assign_lane_iteration.run({ run_id: run.run_id, task_id: "T-1" });
    const iterMs = Date.now() - t0;
    const env = { ...process.env, SPEC_RALPH_EXECUTOR_CMD: "mkdir -p src && echo x >> src/a.mjs" }; delete env.NODE_TEST_CONTEXT;
    const ran = spawnSync("/bin/sh", ["-c", lane.command], { encoding: "utf8", env });
    const rec = await tools.record_lane_iteration.run({ run_id: run.run_id, lane_id: lane.lane_id });
    const t1 = Date.now();
    const at = await tools.assign_lane_attest.run({ run_id: run.run_id, lane_id: lane.lane_id });
    const attMs = Date.now() - t1;
    const st = JSON.parse(fs.readFileSync(run.state_file, "utf8"));
    process.stdout.write(JSON.stringify({ iterCmd: lane.command, attCmd: at.command, iterMs, attMs, launchArgs: st.lanes[0].launch_spec.args, ranStatus: ran.status, recStatus: rec.lane_status, mode: st.routing.mode, mode_reason: st.routing.mode_reason, decisions: st.routing.decisions.map((d) => ({ point: d.point, fallback: d.fallback, ran: d.ran, fixed_choice: d.fixed_choice })) }));`;
  const got = noKeyChild(script);
  assert.equal(got.ranStatus, 0);
  assert.equal(got.recStatus, "attesting");
  assert.ok(got.iterMs < 4500 && got.attMs < 4500);
  assert.equal(got.mode, "live");
  assert.match(got.mode_reason, /no TypeSafe API key/);
  assert.deepEqual(launchOf(got.launchArgs), offIter);
  assert.deepEqual(settings(got.attCmd), offAttest);
  assert.deepEqual(got.decisions.map((d) => [d.point, d.fallback]), [["executor", "missing key"], ["attester", "missing key"]]);
  for (const d of got.decisions) assert.deepEqual(d.ran, d.fixed_choice);
  // a routing block that throws on its own (the PD-2 hook) is caught: the assignment succeeds with the fixed settings and records
  // one `error` decision with `caught: true`, whose state, hash and eight of ten facts are null, and the router asks at most once
  for (const [hook, requests] of [["before_facts", 0], ["after_facts", 1]]) {
    setFake({ throw_in_block: hook });
    const log = startLog(root);
    const b = await build("p33h", { routing: "live" });
    await route(b);
    const lane = await assignIteration(b);
    assert.deepEqual(launchOf(laneOf(b, lane.lane_id).launch_spec.args), offIter, hook);
    await finishIteration(b, lane);
    const at = await assignAttest(b, lane);
    assert.deepEqual(settings(at.command), offAttest, hook);
    assert.equal(log.count(), requests * 2, hook);
    assert.equal(stateOf(b).routing.decisions.length, 2, `${hook}: exactly one decision per assignment`);
    for (const d of stateOf(b).routing.decisions) {
      assert.equal(d.fallback, "error", hook);
      assert.equal(d.caught, true, hook);
      assert.equal(d.state, null, hook);
      assert.equal(d.state_sha256, null, hook);
      assert.equal(d.answers, null, hook);
      assert.deepEqual(d.facts, { protected: null, streak: null, iteration: null, replan: null, prev_tier: null, min_tier: null, fixed_reason: null, locked_vendor: null, tests_docs_only: null, changed_lines: null }, hook);
      assert.deepEqual(d.rules_only, { tier: "fixed", label: "routing error", model: d.fixed_choice.model, effort: d.fixed_choice.effort }, hook);
      assert.deepEqual(d.ran, d.fixed_choice, hook);
    }
  }
  pinRan(t, "P-3.3");
});

// ---- P-3.4: what the router is sent

test("P-3.4 the executor and attester requests are exactly the allow-listed state, with none of the sentinels in them", async (t) => {
  resetRouting();
  process.env.SENTINEL_ENV = "SENTINEL_SECRET";
  const log = startLog(root);
  const b = await build("p34", { routing: "live" });
  await route(b);
  const lane = await assignIteration(b);
  await finishIteration(b, lane, "mkdir -p src && printf 'line one\\nSENTINEL_HUNK\\nline three\\n' > src/a.mjs && echo SENTINEL_OUT");
  await assignAttest(b, lane);
  delete process.env.SENTINEL_ENV;
  const lines = log.lines();
  assert.equal(lines.length, 2);
  const stakes = "- SPEC_STAKES_MARKER first line\n- SPEC_STAKES_MARKER second line";
  const stepText = "**Touch a file.** Files: `src/a.mjs`.\n   Depends on: none";
  const common = { task_id: "T-1", title: "Touch a file", step_text: stepText, files: ["src/a.mjs"], stakes, iteration: 1, reviews: 0, streak: 0, integrity_flags: 0 };
  assert.deepEqual(lines[0].state, { point: "executor", role: "executor", ...common });
  assert.deepEqual(lines[1].state, { point: "attester", role: "attester", ...common, diffstat: [{ path: "src/a.mjs", added: 3, removed: 0 }], tests_docs_only: false });
  assert.equal(Object.keys(lines[0].state).length, 11);
  assert.equal(Object.keys(lines[1].state).length, 13);
  const whole = JSON.stringify(lines);
  for (const sentinel of ["SENTINEL_SECRET", "SENTINEL_HUNK", "SENTINEL_OUT", "PLAN_STAKES_MARKER"]) assert.ok(!whole.includes(sentinel), `${sentinel} was sent`);
  assert.ok(whole.includes("SPEC_STAKES_MARKER"));
  pinRan(t, "P-3.4");
});

// ---- P-3.5: the numstat an attestation is sized from

test("P-3.5 an attestation is sized from what no attestation has covered: the range since the last attested iteration, else the wave base", async (t) => {
  resetRouting();
  const log = startLog(root);
  const b = await build("p35");
  await route(b, ["T-1", "T-2"]);
  const attesterState = (taskId) => log.lines().filter((l) => l.state.point === "attester" && l.state.task_id === taskId).map((l) => l.state);
  // lane 1: iteration 1 changes src/a.mjs and is attested PARTIAL; iteration 2 changes only a test file
  const one = await assignIteration(b, "T-1");
  assert.equal((await finishIteration(b, one, "mkdir -p src && printf 'a1\\na2\\na3\\n' > src/a.mjs")).lane_status, "attesting");
  const at1 = await assignAttest(b, one);
  await recordAttest(b, one, at1, "PARTIAL");
  assert.deepEqual(attesterState("T-1")[0].diffstat, [{ path: "src/a.mjs", added: 3, removed: 0 }]);
  const two = await assignIteration(b, "T-1");
  assert.equal(two.lane_id, one.lane_id);
  assert.equal((await finishIteration(b, two, "mkdir -p tests && printf 't1\\nt2\\n' > tests/a.test.mjs")).lane_status, "attesting");
  await assignAttest(b, two);
  const second = attesterState("T-1")[1];
  assert.deepEqual(second.diffstat, [{ path: "tests/a.test.mjs", added: 2, removed: 0 }]);
  assert.equal(second.tests_docs_only, true);
  // lane 2: iteration 1 fails its check (nothing to attest), iteration 2 adds a test file
  const three = await assignIteration(b, "T-2");
  assert.equal((await finishIteration(b, three, "mkdir -p src && printf 'b1\\nb2\\nb3\\n' > src/b.mjs")).lane_status, "checking");
  assert.equal(attesterState("T-2").length, 0);
  const four = await assignIteration(b, "T-2");
  assert.equal((await finishIteration(b, four, "mkdir -p tests && printf 't1\\nt2\\n' > tests/b.test.mjs")).lane_status, "attesting");
  await assignAttest(b, four);
  const first = attesterState("T-2")[0];
  assert.deepEqual(first.diffstat, [{ path: "src/b.mjs", added: 3, removed: 0 }, { path: "tests/b.test.mjs", added: 2, removed: 0 }]);
  assert.equal(first.tests_docs_only, false);
  pinRan(t, "P-3.5");
});

test("P-3.6 in live mode both assignment tools return plain objects, not thenables, whose command is readable without await", async (t) => {
  resetRouting();
  const b = await build("p36", { routing: "live" });
  await route(b);
  const lane = tools.assign_lane_iteration.run({ run_id: b.run.run_id, task_id: "T-1" });
  assert.equal(typeof lane.then, "undefined");
  assert.equal(Object.getPrototypeOf(lane), Object.prototype);
  assert.equal(typeof lane.command, "string");
  runCommand(lane.command, ADD_A);
  const rec = tools.record_lane_iteration.run({ run_id: b.run.run_id, lane_id: lane.lane_id });
  assert.equal((await rec).lane_status, "attesting");
  const at = tools.assign_lane_attest.run({ run_id: b.run.run_id, lane_id: lane.lane_id });
  assert.equal(typeof at.then, "undefined");
  assert.equal(Object.getPrototypeOf(at), Object.prototype);
  assert.equal(typeof at.command, "string");
  pinRan(t, "P-3.6");
});
