import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { claimsOf, createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, makeWorkspace, read, refused, runtimeFor, write } from "./helpers/realign.mjs";

const T = setupTestEnv("rt-handover-refused-");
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
const DEVIATES = { plan: "DEVIATES FAILS-CLOSED — it uses a helper file" };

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
      ...execRules(claimsOf({ steps: 4 })),
      ...containerTests.flatMap(({ file, text }) => [
        { when: `sha256sum -- ${file}`, stdout: `${createHash("sha256").update(text).digest("hex")}  ${file}\n` },
        { when: `readlink -f -- ${file}`, stdout: `/app/${file}\n` },
        { when: `pytest ${file}`, ...answer, ...(answer.stdoutOf && { stdout: answer.stdoutOf(file) }) },
      ]),
    ],
  });
}

let builds = 0;
async function startBuild({ workspace = false, steps, monotonic = true, route }) {
  const name = `refused-${++builds}`;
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
    params: { plan_adherence: true, max_lanes: steps, ...(monotonic ? { monotonic_gate: true } : {}) },
  });
  await D.call("route_wave", { run_id: run.run_id, candidates: route ?? Array.from({ length: steps }, (_, i) => `T-${i + 1}`) });
  return { ...run, workspace };
}

const stateOf = (run) => read(run.state_file);
const taskOf = (run, id) => stateOf(run).tasks.find((task) => task.id === id);
const laneOf = (run, id) => stateOf(run).lanes.findLast((lane) => lane.task_id === id);
const reproOf = (run, id) => taskOf(run, id).repros[0];

const assign = (run, task) => D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });

let tries = 0;
/** An executor that leaves the task's own file, new on every try, and the given ones in the lane. */
function workOn(task, files = {}) {
  const source = path.join(T.root, `executor-${++tries}`);
  const written = { [`src/f${task.slice(2)}.txt`]: `try ${tries}\n`, ...files };
  for (const [file, text] of Object.entries(written)) write(path.join(source, file), text);
  return `cp -R ${source}/. .`;
}

async function iterate(run, task, { files, expect = "attesting" } = {}) {
  answerInContainer(PASSES);
  const { lane_id, command } = await assign(run, task);
  await D.runShellAsync(command, { SPEC_RALPH_EXECUTOR_CMD: workOn(task, files) });
  const recorded = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id });
  assert.equal(recorded.lane_status, expect, JSON.stringify(recorded));
}

async function attest(run, task, verdict, { tests = [], plan = "FOLLOWS" } = {}) {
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
  answerInContainer(FAILS);
  return D.call("record_lane_attest", { run_id: run.run_id, lane_id });
}

const reset = (run, task) => D.call("reset_lane", { run_id: run.run_id, lane_id: laneOf(run, task).id });

async function finish(run, task, files) {
  await iterate(run, task, { files });
  const attested = await attest(run, task, "FIXED");
  assert.equal(attested.task_status, "done", JSON.stringify(attested));
}

async function hold(run, task) {
  await iterate(run, task);
  assert.equal((await attest(run, task, "FIXED", DEVIATES)).lane_status, "held");
}

/** A review attaches the tests to the task: the container confirms them at once, a workspace build only at the next try. */
async function attachTests(run, task, ...names) {
  await iterate(run, task);
  await attest(run, task, "PARTIAL", { tests: names.map(run.workspace ? nodeTest : pythonTest) });
  assert.deepEqual(taskOf(run, task).repros.map(({ status }) => status), names.map(() => (run.workspace ? "proposed" : "verified")));
}

const handOver = async (run, task, by, resolution = "superseded_by") =>
  D.call("resolve_task", { run_id: run.run_id, task_id: task, resolution, by_task: by, reason: "one step delivers both" });

async function assertRefused(run, task, by, { resolution, holder = task } = {}) {
  const before = fs.readFileSync(run.state_file);
  const message = await refused(handOver(run, task, by, resolution));
  assert.ok(fs.readFileSync(run.state_file).equals(before), "the refused call wrote to the state file");
  assert.ok(message.includes(`${holder}/R-1`), message);
  return message;
}

/** T-1 is done, T-2 was given back with a test that never passed, and the lane of T-3 is held. */
async function buildWithDoneAndHeld(options) {
  const run = await startBuild({ steps: 3, ...options });
  await finish(run, "T-1");
  await attachTests(run, "T-2", "kept");
  await reset(run, "T-2");
  await hold(run, "T-3");
  return run;
}

const inContainers = await buildWithDoneAndHeld({});
const inWorkspace = await buildWithDoneAndHeld({ workspace: true });
const TO_DONE_AND_HELD = [["T-1", "landed_by"], ["T-1", "superseded_by"], ["T-3", "superseded_by"]];

test("P-1.1 a confirmed test that never passed goes neither to a done task nor to one whose lane is held", async () => {
  const { status, passed } = reproOf(inContainers, "T-2");
  assert.deepEqual([status, passed ?? null], ["verified", null]);
  for (const [by, resolution] of TO_DONE_AND_HELD) await assertRefused(inContainers, "T-2", by, { resolution });
});

test("P-1.1 in a workspace build the same three calls are refused for a test nobody has judged yet", async () => {
  assert.equal(reproOf(inWorkspace, "T-2").status, "proposed");
  for (const [by, resolution] of TO_DONE_AND_HELD) await assertRefused(inWorkspace, "T-2", by, { resolution });
});

test("P-1.2 a test that passed only on a lane that was given back, before the call or by it, is not settled", async () => {
  const run = await startBuild({ steps: 3 });
  await finish(run, "T-1");
  for (const [task, name] of [["T-2", "early"], ["T-3", "late"]]) {
    await attachTests(run, task, name);
    await iterate(run, task);
    assert.equal(reproOf(run, task).passed.lane, laneOf(run, task).id);
  }
  await reset(run, "T-2");
  assert.equal(laneOf(run, "T-2").status, "returned");

  await attest(run, "T-3", "PARTIAL");
  await assign(run, "T-3");
  await reset(run, "T-3");
  assert.equal(laneOf(run, "T-3").status, "interrupted");

  for (const task of ["T-2", "T-3"]) {
    assert.ok(reproOf(run, task).passed);
    for (const resolution of ["landed_by", "superseded_by"]) await assertRefused(run, task, "T-1", { resolution });
  }
});

test("P-1.3 in a workspace build a lane that is running, interrupted or under review takes no open test, and one sent back to work does", async () => {
  const run = await startBuild({ workspace: true, steps: 3 });
  await attachTests(run, "T-2", "unjudged");
  await reset(run, "T-2");
  await attachTests(run, "T-3", "confirmed");
  await iterate(run, "T-3", { expect: "checking" });
  await reset(run, "T-3");
  assert.deepEqual([reproOf(run, "T-2").status, reproOf(run, "T-3").status], ["proposed", "verified"]);
  const refusalsWhile = async (status) => {
    assert.equal(laneOf(run, "T-1").status, status);
    return [await assertRefused(run, "T-2", "T-1"), await assertRefused(run, "T-3", "T-1")];
  };

  const lane = await assign(run, "T-1");
  await refusalsWhile("running");

  await reset(run, "T-1");
  const assertAsksForNewTry = async () => {
    for (const message of await refusalsWhile("interrupted")) {
      assert.match(message, /assign_lane_iteration T-1/);
      assert.doesNotMatch(message, /record_lane_iteration/);
    }
  };
  await assertAsksForNewTry();
  const resultFile = path.join(lane.out_dir, "result.json");
  write(resultFile, { error: "the runner failed" });
  await assertAsksForNewTry();
  fs.rmSync(resultFile);

  await D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: workOn("T-1") });
  for (const message of await refusalsWhile("interrupted")) {
    assert.ok(message.includes(`record_lane_iteration ${lane.lane_id}`), message);
    assert.doesNotMatch(message, /assign_lane_iteration/);
  }

  await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  await refusalsWhile("attesting");

  assert.equal((await attest(run, "T-1", "PARTIAL")).lane_status, "checking");
  for (const task of ["T-2", "T-3"]) assert.equal((await handOver(run, task, "T-1")).status, "skipped");
  assert.deepEqual(taskOf(run, "T-1").repros.map(({ moved_from }) => moved_from), ["T-2/R-1", "T-3/R-1"]);
});

test("P-1.3 with container tests but without monotonic_gate a lane that is running, interrupted or under review takes no open test", async () => {
  const run = await startBuild({ steps: 2, monotonic: false });
  await attachTests(run, "T-2", "loose");
  await reset(run, "T-2");
  await assign(run, "T-1");
  assert.equal(laneOf(run, "T-1").status, "running");
  await assertRefused(run, "T-2", "T-1");
  await reset(run, "T-1");
  assert.equal(laneOf(run, "T-1").status, "interrupted");
  await assertRefused(run, "T-2", "T-1");
  await iterate(run, "T-1");
  assert.equal(laneOf(run, "T-1").status, "attesting");
  await assertRefused(run, "T-2", "T-1");
});

test("P-1.4 the message names each open test and what is allowed now, and not the settled one", async () => {
  const run = await startBuild({ steps: 4, monotonic: false, route: ["T-1", "T-2", "T-3"] });
  await finish(run, "T-1", { "src/shared.txt": "from T-1\n" });
  await attachTests(run, "T-2", "settled");
  await finish(run, "T-2", { "src/shared.txt": "from T-2\n" });
  await attachTests(run, "T-3", "first", "second");
  await reset(run, "T-3");
  await D.merge(run);
  D.gateOpen(run);
  const repair = stateOf(run).tasks.find(({ conflict_branch }) => conflict_branch);

  const merged = stateOf(run);
  const neverPassed = structuredClone(merged);
  neverPassed.tasks.find(({ id }) => id === "T-2").repros[0].passed = null;
  write(run.state_file, neverPassed);
  assert.ok((await assertRefused(run, repair.id, "T-1", { holder: "T-2" })).includes("test/test_settled.py"));
  write(run.state_file, merged);

  await handOver(run, repair.id, "T-3");
  assert.deepEqual(taskOf(run, "T-3").repros.map(({ id, file }) => [id, file]), [
    ["R-1", "test/test_first.py"],
    ["R-2", "test/test_second.py"],
    ["R-3", "test/test_settled.py"],
  ]);

  const assertNames = async (by, named, notNamed = []) => {
    const message = await assertRefused(run, "T-3", by);
    const openTests = ["T-3/R-1", "test/test_first.py", "first is missing", "T-3/R-2", "test/test_second.py", "second is missing"];
    for (const text of [...openTests, ...named]) assert.ok(message.includes(text), `${text} is missing in: ${message}`);
    for (const text of ["R-3", "settled", ...notNamed]) assert.ok(!message.includes(text), `${text} is in: ${message}`);
  };
  await assertNames("T-1", ["on_base", "waived", "open task"]);

  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-4"] });
  const lane = await assign(run, "T-4");
  await assertNames("T-4", [`record_lane_iteration ${lane.lane_id}`], ["reset_lane"]);
  answerInContainer(PASSES);
  await D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: workOn("T-4") });
  await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  await assertNames("T-4", [`record_lane_attest ${lane.lane_id}`, `reset_lane ${lane.lane_id}`]);
  await attest(run, "T-4", "FIXED", DEVIATES);
  await assertNames("T-4", [`answer_plan_hold ${lane.lane_id}`]);
});

test("P-1.5 a refused call leaves the bytes of the state file as they were", async () => {
  for (const run of [inContainers, inWorkspace]) {
    const before = fs.readFileSync(run.state_file, "utf8");
    for (const [by, resolution] of TO_DONE_AND_HELD) {
      assert.match(await refused(handOver(run, "T-2", by, resolution)), /T-2\/R-1/);
      assert.equal(fs.readFileSync(run.state_file, "utf8"), before);
    }
  }
});
