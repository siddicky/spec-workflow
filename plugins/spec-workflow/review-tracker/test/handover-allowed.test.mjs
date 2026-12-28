import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { checkFor, claimsOf, createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, makeWorkspace, read, runtimeFor, write } from "./helpers/realign.mjs";

const T = setupTestEnv("rt-handover-allowed-");
after(T.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const docker = installFakeDocker(T.root);

const PASSES = { status: 0, stdout: "1 passed in 0.01s\n" };
const failureOf = (file, title = path.basename(file, ".py")) => `=================================== FAILURES ===================================
_________________________________ ${title} _________________________________
${file}:2: in ${title}
    assert ${title.slice("test_".length)}
E   AssertionError
=========================== short test summary info ============================
FAILED ${file}::${title} - AssertionError
1 failed, 1 passed in 0.01s
`;
const FAILS = { status: 1, stdoutOf: failureOf };

const pythonTest = (name) => ({
  file: `test/test_${name}.py`,
  cmd: `python -m pytest test/test_${name}.py`,
  shows: `${name} is missing`,
  text: `def test_${name}():\n    assert ${name}\n`,
});
const nodeTest = (name) => ({
  file: `test/${name}.test.mjs`,
  cmd: `node --test test/${name}.test.mjs`,
  shows: `${name} is missing`,
  text: `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
test("${name} is there", () => assert.equal(fs.existsSync("src/${name}.txt"), true));
`,
});

const containerTests = [];
function answerInContainer(answer) {
  docker.setControl({
    model: { services: { web: { build: { context: "." } }, "web-api": { build: { context: "." } } } },
    exec: [
      ...execRules([...claimsOf({ steps: 6 }), "R-1"]),
      ...containerTests.flatMap(({ file, text }) => [
        { when: `sha256sum -- ${file}`, stdout: `${createHash("sha256").update(text).digest("hex")}  ${file}\n` },
        { when: `readlink -f -- ${file}`, stdout: `/app/${file}\n` },
        { when: `pytest ${file}`, ...answer, ...(answer.stdoutOf && { stdout: answer.stdoutOf(file) }) },
      ]),
    ],
  });
}

const tasksUpTo = (steps) => Array.from({ length: steps }, (_, i) => `T-${i + 1}`);

let builds = 0;
async function startBuild({ workspace = false, steps, route = tasksUpTo(steps) }) {
  const name = `allowed-${++builds}`;
  const runtime = runtimeFor(claimsOf({ steps }));
  if (workspace) for (const check of Object.values(runtime.checks)) check.service = "web-api";
  answerInContainer(PASSES);
  const run = await createNewRulesBuild(tools, T.root, {
    name,
    ...(workspace
      ? { workspace: makeWorkspace(T.root, name, ["api"], { stateDir: T.stateDir }).ws }
      : { repo: makeRepo(T.root, name, { stateDir: T.stateDir }) }),
    plan_opts: { steps, ...(workspace ? { repos: ["api"] } : {}) },
    runtime,
    params: { plan_adherence: true, monotonic_gate: true, max_lanes: steps },
  });
  await D.call("route_wave", { run_id: run.run_id, candidates: route });
  return { ...run, workspace };
}

const stateOf = (run) => read(run.state_file);
const taskOf = (run, id) => stateOf(run).tasks.find((task) => task.id === id);
const laneOf = (run, id) => stateOf(run).lanes.findLast((lane) => lane.task_id === id);
const reproOf = (run, id) => taskOf(run, id).repros[0];
const assign = (run, task) => D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
const reset = (run, task) => D.call("reset_lane", { run_id: run.run_id, lane_id: laneOf(run, task).id });

let tries = 0;
/** An executor that leaves the task's own file, new on every try, and the given ones in the lane. */
function workOn(task, files = {}) {
  const source = path.join(T.root, `executor-${++tries}`);
  const written = { [`src/f${task.slice(2)}.txt`]: `try ${tries}\n`, ...files };
  for (const [file, text] of Object.entries(written)) write(path.join(source, file), text);
  return `cp -R ${source}/. .`;
}

/** Records a receipt for a test that passed in a workspace build, where the tracker asks the orchestrator for one. */
async function proveInContainer({ run_id }, lane_id, claim) {
  const { deployment_id } = await D.call("start_deployment", { run_id, lane_id });
  const { argv, expected, observation } = checkFor(claim);
  await D.call("run_claim_check", { run_id, deployment_id, claim, verdict: "verified", service: "web-api", argv, expected, observation });
}

/** Runs the launched tries side by side and records each; `files` gives what a task's executor leaves besides its own file. */
async function finishTries(run, lanes, { files = {}, answer = PASSES, expect = "attesting", proven = [] } = {}) {
  answerInContainer(answer);
  await Promise.all(Object.entries(lanes).map(([task, { command }]) => D.runShellAsync(command, { SPEC_RALPH_EXECUTOR_CMD: workOn(task, files[task]) })));
  const failing = {};
  for (const [task, { lane_id }] of Object.entries(lanes)) {
    for (const claim of proven) await proveInContainer(run, lane_id, claim);
    const recorded = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id });
    assert.equal(recorded.lane_status, expect, JSON.stringify(recorded));
    failing[task] = recorded.failing.map(({ ac }) => ac);
  }
  return failing;
}

async function iterate(run, tasks, options) {
  const lanes = {};
  for (const task of tasks) lanes[task] = await assign(run, task);
  return finishTries(run, lanes, options);
}

async function attest(run, task, verdict, { tests = [], plan = "FOLLOWS", answer = FAILS } = {}) {
  const lane_id = laneOf(run, task).id;
  const { output_file } = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id });
  const blocks = tests.map(({ file, cmd, shows, text }, i) => `REPRO R-${i + 1}: ${shows}
FILE: ${file}
CMD: ${cmd}
CITES: AC-${task.slice(2)}
REALISM: EXPECTED — trigger: any use; signal: none
\`\`\`
${text}\`\`\`
`);
  write(output_file, [...blocks, `PLAN: ${plan}`, `ATTEST ${task}: ${verdict} — read the diff`, ""].join("\n"));
  containerTests.push(...tests);
  answerInContainer(answer);
  return D.call("record_lane_attest", { run_id: run.run_id, lane_id });
}

async function finish(run, task, files = {}) {
  await iterate(run, [task], { files: { [task]: files } });
  const attested = await attest(run, task, "FIXED");
  assert.equal(attested.task_status, "done", JSON.stringify(attested));
}

/** A review of the task's try attaches a test: the container judges it at once, a workspace build only at the next try. */
async function attachTest(run, task, name, { answer = FAILS, status = run.workspace ? "proposed" : "verified" } = {}) {
  await attest(run, task, "NOT-FIXED", { tests: [(run.workspace ? nodeTest : pythonTest)(name)], answer });
  assert.equal(reproOf(run, task).status, status);
}

/** Every named task is tried once and given back with one test. */
async function giveBackWithTests(run, names) {
  await iterate(run, Object.keys(names));
  for (const [task, name] of Object.entries(names)) {
    await attachTest(run, task, name);
    await reset(run, task);
    assert.equal(taskOf(run, task).status, "returned");
  }
}

async function resolve(run, task, resolution, by) {
  const answer = await D.call("resolve_task", { run_id: run.run_id, task_id: task, resolution, ...(by ? { by_task: by } : {}), reason: "one step delivers both" });
  assert.equal(answer.status, "skipped");
  return answer;
}

async function assertTaken(run, task, by) {
  const { file } = reproOf(run, task);
  await resolve(run, task, "superseded_by", by);
  const taken = taskOf(run, by).repros.find(({ moved_from }) => moved_from === `${task}/R-1`);
  assert.equal(taken.file, file);
  return taken;
}

const holders = await startBuild({ steps: 6 });
await giveBackWithTests(holders, { "T-4": "reviewed", "T-5": "running", "T-6": "interrupted" });

test("P-2.1 a task without a test, or whose only test was rejected or retired, goes to a done task and to one whose lane is held", async () => {
  const run = await startBuild({ steps: 5 });
  await finish(run, "T-1");
  await iterate(run, ["T-2", "T-4", "T-5"]);
  assert.equal((await attest(run, "T-2", "FIXED", { plan: "DEVIATES FAILS-CLOSED — it uses a helper file" })).lane_status, "held");

  await attachTest(run, "T-4", "refuted", { answer: PASSES, status: "rejected" });
  await reset(run, "T-4");
  await attachTest(run, "T-5", "dropped");
  await D.call("disposition_repro", {
    run_id: run.run_id, task_id: "T-5", repro_id: "R-1", expected_revision: stateOf(run).revision, reason: "it tests another step", decision_ref: "D-1",
  });
  await reset(run, "T-5");
  assert.equal(reproOf(run, "T-5").status, "retired");

  const beforeAny = stateOf(run);
  for (const [by, resolution] of [["T-1", "landed_by"], ["T-1", "superseded_by"], ["T-2", "superseded_by"]]) {
    write(run.state_file, beforeAny);
    for (const task of ["T-3", "T-4", "T-5"]) await resolve(run, task, resolution, by);
  }
});

/** T-1 to T-3 went through a merge: the test of T-3 passed on a merged lane, that of T-2 on the lane its open repair holds back. */
async function buildWithSettledTests({ steps }) {
  const run = await startBuild({ steps, route: tasksUpTo(3) });
  await finish(run, "T-1", { "src/shared.txt": "from T-1\n" });
  await iterate(run, ["T-2", "T-3"]);
  await attachTest(run, "T-2", "replaced");
  await attachTest(run, "T-3", "merged");
  await finish(run, "T-2", { "src/shared.txt": "from T-2\n" });
  await finish(run, "T-3");
  const [replacedLane, mergedLane] = [laneOf(run, "T-2").id, laneOf(run, "T-3").id];
  answerInContainer(PASSES);
  await D.merge(run);
  D.gateOpen(run);
  const { merged, status } = laneOf(run, "T-2");
  assert.deepEqual([merged, status, laneOf(run, "T-3").merged], [false, "done", true]);

  const reopened = stateOf(run);
  reopened.tasks.find(({ id }) => id === "T-3").status = "returned";
  write(run.state_file, reopened);
  const repair = reopened.tasks.find(({ conflict_branch }) => conflict_branch);
  return { run, repair, replacedLane, mergedLane };
}

async function handOverSettledTests({ run, repair, replacedLane }, resolution, by) {
  await resolve(run, "T-3", resolution, by);
  const { handed } = await resolve(run, repair.id, resolution, by);
  assert.deepEqual([handed.closed_with_it, handed.retired_branches], [["T-2"], [replacedLane]]);
}

async function assertNextMergeRunsSettledTests({ run, replacedLane, mergedLane }, by) {
  await D.call("assign_wave_merge", { run_id: run.run_id });
  assert.deepEqual(stateOf(run).waves.at(-1).merge_assigned.repro_rows, [
    { task: by, id: "R-1", lane: mergedLane, carried: true },
    { task: by, id: "R-2", lane: replacedLane, carried: true },
  ]);
}

test("P-2.1 a test that passed on a lane that has merged, or on a done lane this call marks superseded, goes to a done task", async () => {
  const build = await buildWithSettledTests({ steps: 3 });
  await handOverSettledTests(build, "landed_by", "T-1");
  await D.call("route_wave", { run_id: build.run.run_id, candidates: [] });
  await assertNextMergeRunsSettledTests(build, "T-1");
});

test("P-2.1 both go to a task whose lane is held, and the next merge runs them once the hold is answered", async () => {
  const build = await buildWithSettledTests({ steps: 4 });
  const { run } = build;
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-4"] });
  await iterate(run, ["T-4"]);
  assert.equal((await attest(run, "T-4", "FIXED", { plan: "DEVIATES FAILS-CLOSED — it uses a helper file" })).lane_status, "held");
  await handOverSettledTests(build, "superseded_by", "T-4");
  assert.equal(laneOf(run, "T-4").status, "held");

  const answered = await D.call("answer_plan_hold", {
    run_id: run.run_id, lane_id: laneOf(run, "T-4").id, answer: "accept_deviation", reason: "the helper file is fine", decision_ref: "D-2",
  });
  assert.equal(answered.task_status, "done", JSON.stringify(answered));
  await assertNextMergeRunsSettledTests(build, "T-4");
});

/** T-1 is pending, T-2 returned and the lane of T-3 between two tries; T-4, T-5 and T-6 were given back with a test each. */
async function buildWithOpenReceivers(options) {
  const run = await startBuild({ steps: 6, ...options });
  await iterate(run, ["T-2", "T-3"]);
  for (const task of ["T-2", "T-3"]) await attest(run, task, "NOT-FIXED");
  await reset(run, "T-2");
  assert.deepEqual([taskOf(run, "T-1").status, taskOf(run, "T-2").status, laneOf(run, "T-3").status], ["pending", "returned", "checking"]);
  await giveBackWithTests(run, { "T-4": "one", "T-5": "two", "T-6": "three" });
  return run;
}
const OPEN_RECEIVERS = ["T-1", "T-2", "T-3"];
const HOLDER_FOR = { "T-1": "T-4", "T-2": "T-5", "T-3": "T-6" };
const ONLY_THE_TEST_FAILS = { "T-1": ["repro R-1"], "T-2": ["repro R-1"], "T-3": ["repro R-1"] };
const FILES_OF_CLOSED_STEPS = { "T-1": { "src/f4.txt": "4\n" }, "T-2": { "src/f5.txt": "5\n" }, "T-3": { "src/f6.txt": "6\n" } };
const FILES_THAT_FIX = { "T-1": { "src/one.txt": "1\n" }, "T-2": { "src/two.txt": "2\n" }, "T-3": { "src/three.txt": "3\n" } };

function assertPassedOnOwnLanes(run) {
  for (const task of OPEN_RECEIVERS) assert.equal(reproOf(run, task).passed.lane, laneOf(run, task).id);
}

test("P-2.2 a confirmed test goes to a pending, a returned and a checking task, whose next try fails while the test fails", async () => {
  const run = await buildWithOpenReceivers();
  for (const by of OPEN_RECEIVERS) assert.equal((await assertTaken(run, HOLDER_FOR[by], by)).status, "verified");
  const failing = await iterate(run, OPEN_RECEIVERS, { files: FILES_OF_CLOSED_STEPS, answer: FAILS, expect: "checking" });
  assert.deepEqual(failing, ONLY_THE_TEST_FAILS);
  await iterate(run, OPEN_RECEIVERS);
  assertPassedOnOwnLanes(run);
});

test("P-2.2 in a workspace build a test nobody has judged yet goes to the same three, and the next try judges it", async () => {
  const run = await buildWithOpenReceivers({ workspace: true });
  for (const by of OPEN_RECEIVERS) assert.equal((await assertTaken(run, HOLDER_FOR[by], by)).status, "proposed");
  const failing = await iterate(run, OPEN_RECEIVERS, { files: FILES_OF_CLOSED_STEPS, expect: "checking" });
  assert.deepEqual(failing, ONLY_THE_TEST_FAILS);
  for (const task of OPEN_RECEIVERS) assert.equal(reproOf(run, task).status, "verified");
  await iterate(run, OPEN_RECEIVERS, { files: FILES_THAT_FIX, proven: ["R-1"] });
  assertPassedOnOwnLanes(run);
});

test("P-2.4 on_base and waived close a task with its confirmed test, and the answer names the test as not handed over", async () => {
  const beforeAny = stateOf(holders);
  for (const resolution of ["on_base", "waived"]) {
    const { handed } = await resolve(holders, "T-4", resolution);
    assert.deepEqual(handed.repros_not_handed, ["T-4/R-1"]);
    assert.equal(reproOf(holders, "T-4").status, "verified");
    write(holders.state_file, beforeAny);
  }
});

test("P-2.3 with container tests and monotonic_gate a lane under review takes a confirmed test, and FIXED does not close its task", async () => {
  await iterate(holders, ["T-1"]);
  await assertTaken(holders, "T-4", "T-1");
  const attested = await attest(holders, "T-1", "FIXED");
  assert.equal(attested.stance, "PARTIAL");
  assert.match(attested.evidence, /R-1/);
  assert.deepEqual([attested.lane_status, taskOf(holders, "T-1").status], ["checking", "active"]);
});

test("P-2.3 so does a lane that is running or interrupted, and its try fails while the test fails", async () => {
  const lanes = { "T-2": await assign(holders, "T-2"), "T-3": await assign(holders, "T-3") };
  await reset(holders, "T-3");
  assert.deepEqual([laneOf(holders, "T-2").status, laneOf(holders, "T-3").status], ["running", "interrupted"]);
  await assertTaken(holders, "T-5", "T-2");
  await assertTaken(holders, "T-6", "T-3");
  const failing = await finishTries(holders, lanes, { answer: FAILS, expect: "checking" });
  assert.deepEqual(failing, { "T-2": ["repro R-1"], "T-3": ["repro R-1"] });
});
