import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, read, refused, runtimeFor, write } from "./helpers/realign.mjs";

const T = setupTestEnv("rt-review-rule-");
after(T.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const CLAIMS = ["AC-1"];
installFakeDocker(T.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(CLAIMS) });

const CHECK = "sh check.sh";
const RULE = { rule: "The value is right", command: CHECK, fails_with: "the value is wrong", passes_with: "the value is right" };
const WRONG = { line: RULE.fails_with, exit: 1 };
const RIGHT = { line: RULE.passes_with, exit: 0 };
const OTHER_FAILURE = { line: "the value is missing", exit: 1 };
const OTHER_PASS = { line: "the value is there", exit: 0 };
const NOT_SEEN_FAILING = "agreed check did not fail on the pre-executor head with the agreed observation";
const NOT_SEEN_PASSING = "agreed passing observation absent";

const PLAN = `# Set the value
> Status: APPROVED by user on 2026-12-24

## Steps

1. **Set the value.** Files: \`src/line.txt\`, \`src/exit.txt\`, \`src/try.txt\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [new] \`${CHECK}\` |
`;

const answering = ({ line, exit }) => ({ "src/line.txt": `${line}\n`, "src/exit.txt": `${exit}\n` });

let builds = 0;
async function startBuild({ base = WRONG } = {}) {
  const name = `rule-${++builds}`;
  const outage = path.join(T.root, `${name}.outage`);
  const checkScript = `if [ -e '${outage}' ]; then echo 'connect ECONNREFUSED 127.0.0.1:5432'; exit 1; fi
cat src/line.txt
exit "$(cat src/exit.txt)"
`;
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files: { "check.sh": checkScript, ...answering(base) } });
  const plan = path.join(T.root, `${name}.plan.md`);
  write(plan, PLAN);
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan, runtime: runtimeFor(CLAIMS) });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  return { ...run, outage };
}

/** Assigns a try and runs it with the real runner; its executor leaves the check with the given answer. */
async function runTry(run, answer, { rule, outage = false } = {}) {
  const lane = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1", ...(rule ? { review_rule: rule } : {}) });
  const trace = path.join(T.root, `trace-${lane.attempt_id}`);
  const files = { [trace]: "ran\n", ...answering(answer), "src/try.txt": `${lane.attempt_id}\n`, ...(outage ? { [run.outage]: "" } : {}) };
  const executor = path.join(T.root, `executor-${lane.attempt_id}.mjs`);
  write(executor, `#!${process.execPath}
import fs from "node:fs";
for (const [file, text] of Object.entries(${JSON.stringify(files)})) fs.writeFileSync(file, text);
`);
  fs.chmodSync(executor, 0o755);
  const resultFile = path.join(lane.out_dir, "result.json");
  await D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor }).catch((err) => {
    if (!fs.existsSync(resultFile)) throw err;
  });
  return { ...lane, resultFile, result: read(resultFile), executorRan: fs.existsSync(trace) };
}

const record = (run, lane) => D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
const reset = (run, lane) => D.call("reset_lane", { run_id: run.run_id, lane_id: lane.lane_id });
const attest = (run, lane, stance) => D.attest(run, lane.lane_id, "T-1", stance);
const taskOf = (run) => read(run.state_file).tasks.find(({ id }) => id === "T-1");
const checkRow = ({ result }) => result.checks.find(({ cmd }) => cmd === CHECK);

function assertStoppedBeforeExecutor(lane) {
  assert.equal(lane.result.error, NOT_SEEN_FAILING);
  assert.equal(lane.executorRan, false, "the executor ran");
}

async function assertAttesting(run, lane) {
  assert.equal(lane.result.error, undefined);
  assert.equal(lane.executorRan, true, "the executor did not run");
  const recorded = await record(run, lane);
  assert.equal(recorded.lane_status, "attesting", JSON.stringify(recorded));
}

async function firstTryWithPartial(run, options = { rule: RULE }) {
  const first = await runTry(run, RIGHT, options);
  await assertAttesting(run, first);
  await attest(run, first, "PARTIAL");
  return first;
}

test("P-4.1 a task with a review rule goes from the first try to a merge that passes", async () => {
  const run = await startBuild();
  const first = await runTry(run, RIGHT, { rule: RULE });
  await assertAttesting(run, first);
  await attest(run, first, "FIXED");
  assert.equal(taskOf(run).status, "done");
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged));
});

test("P-4.1 every try fails without the agreed passing line, and with that line and exit 1", async () => {
  const run = await startBuild();
  const withoutLine = await runTry(run, OTHER_PASS, { rule: RULE });
  assert.equal(withoutLine.executorRan, true);
  assert.equal(checkRow(withoutLine).exit, 0);
  assert.equal(checkRow(withoutLine).acceptance_reason, NOT_SEEN_PASSING);
  assert.equal((await record(run, withoutLine)).lane_status, "checking");

  const failsAfterLine = await runTry(run, { ...RIGHT, exit: 1 });
  assert.equal(failsAfterLine.executorRan, true);
  assert.equal(checkRow(failsAfterLine).exit, 1);
  assert.equal((await record(run, failsAfterLine)).lane_status, "checking");

  const laterWithoutLine = await runTry(run, OTHER_PASS);
  assert.equal(checkRow(laterWithoutLine).acceptance_reason, NOT_SEEN_PASSING);
  assert.equal((await record(run, laterWithoutLine)).lane_status, "checking");
});

test("P-4.2 a first try whose check does not fail with the agreed line stops before the executor", async () => {
  for (const base of [RIGHT, OTHER_PASS, OTHER_FAILURE]) {
    const run = await startBuild({ base });
    assertStoppedBeforeExecutor(await runTry(run, RIGHT, { rule: RULE }));
  }
});

test("P-4.3 a second and a third try run on the same lane after the check passed", async () => {
  const run = await startBuild();
  const first = await firstTryWithPartial(run);
  const { review_baseline } = read(first.resultFile);
  assert.deepEqual([review_baseline.cmd, review_baseline.exit], [CHECK, 1]);

  const second = await runTry(run, RIGHT);
  await assertAttesting(run, second);
  assert.equal(second.result.review_baseline, undefined);
  await attest(run, second, "PARTIAL");

  const third = await runTry(run, RIGHT);
  assert.deepEqual([second.lane_id, third.lane_id], [first.lane_id, first.lane_id]);
  await assertAttesting(run, third);
  await attest(run, third, "FIXED");
  assert.equal(taskOf(run).status, "done");
});

test("P-4.3 a second try runs after a first one that did not pass", async () => {
  const run = await startBuild();
  const first = await runTry(run, OTHER_FAILURE, { rule: RULE });
  assert.equal((await record(run, first)).lane_status, "checking");
  await assertAttesting(run, await runTry(run, RIGHT));
});

test("P-4.3 the first try with a rule needs the failing line in a task that had a try without one", async () => {
  const passing = await startBuild();
  await firstTryWithPartial(passing, {});
  assertStoppedBeforeExecutor(await runTry(passing, RIGHT, { rule: RULE }));

  const failing = await startBuild();
  const first = await runTry(failing, WRONG);
  assert.equal((await record(failing, first)).lane_status, "checking");
  const second = await runTry(failing, RIGHT, { rule: RULE });
  assert.equal(second.result.review_baseline.cmd, CHECK);
  await assertAttesting(failing, second);
});

test("P-4.3 the second try runs on a new lane of the task", async () => {
  const run = await startBuild();
  const first = await firstTryWithPartial(run);
  await reset(run, first);
  const second = await runTry(run, RIGHT);
  assert.notEqual(second.lane_id, first.lane_id);
  await assertAttesting(run, second);
  await attest(run, second, "FIXED");
  assert.equal(taskOf(run).status, "done");
});

test("P-4.3 a changed result of the first lane is refused on that lane, and a new one needs the failing line", async () => {
  const run = await startBuild();
  const first = await firstTryWithPartial(run);
  write(first.resultFile, { ...first.result, qa_dir: "elsewhere" });
  assert.match(await refused(runTry(run, RIGHT)), /does not match recorded attempt/);
  await reset(run, first);
  assertStoppedBeforeExecutor(await runTry(run, RIGHT));
});

test("P-4.3 a recorded result with an error, or with the baseline of another command, is no proof of the failing line", async () => {
  const changes = [
    () => ({ error: NOT_SEEN_FAILING }),
    ({ review_baseline }) => ({ review_baseline: { ...review_baseline, cmd: "sh other.sh" } }),
  ];
  for (const change of changes) {
    const run = await startBuild();
    const first = await firstTryWithPartial(run);
    const changed = { ...first.result, ...change(first.result) };
    write(first.resultFile, changed);
    const state = read(run.state_file);
    const entry = state.lanes[0].history.find(({ result_sha256 }) => result_sha256);
    entry.result_sha256 = createHash("sha256").update(JSON.stringify(changed)).digest("hex");
    write(run.state_file, state);
    await reset(run, first);
    assertStoppedBeforeExecutor(await runTry(run, RIGHT));
  }
});

test("P-4.3 after a first try that stopped at the rule and a reset the next one needs the failing line", async () => {
  const run = await startBuild({ base: RIGHT });
  const first = await runTry(run, RIGHT, { rule: RULE });
  assertStoppedBeforeExecutor(first);
  assert.equal(first.result.review_baseline.cmd, CHECK);
  assert.match(await refused(record(run, first)), /iteration failed in the runner/);
  await reset(run, first);
  assertStoppedBeforeExecutor(await runTry(run, RIGHT));
});

test("P-4.4 the rerun of spoiled checks keeps the rule", async () => {
  const cases = [
    { answer: OTHER_PASS, valid: false, reason: NOT_SEEN_PASSING, laneStatus: "checking" },
    { answer: RIGHT, valid: true, reason: undefined, laneStatus: "attesting" },
  ];
  for (const { answer, valid, reason, laneStatus } of cases) {
    const run = await startBuild();
    const lane = await runTry(run, answer, { rule: RULE, outage: true });
    assert.equal(checkRow(lane).execution_status, "infrastructure_failure");
    fs.rmSync(run.outage);
    const rerun = await D.call("rerun_lane_checks", { run_id: run.run_id, lane_id: lane.lane_id, reason: "the database was down" });
    await D.runShellAsync(rerun.command);
    const row = checkRow({ result: read(path.join(rerun.out_dir, "result.json")) });
    assert.deepEqual([row.exit, row.acceptance_valid, row.acceptance_reason], [0, valid, reason]);
    const recorded = await record(run, lane);
    assert.equal(recorded.lane_status, laneStatus, JSON.stringify(recorded));
  }
});
