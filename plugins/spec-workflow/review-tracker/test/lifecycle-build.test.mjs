import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { claimsOf, createNewRulesBuild, drivers, git, makeRepo, planText, read, receiptsOf, runtimeFor, write } from "./helpers/realign.mjs";

let T;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => T.cleanup());
T = setupTestEnv("rt-lifecycle-build-");
putRealGitFirstOnPath();

const bin = path.join(T.root, "bin");
// A docker whose container is the deployment's own source folder on this machine.
write(path.join(bin, "docker"), `#!/bin/sh
case " $* " in
  *" exec "*) ;;
  *" inspect "*) echo "c sha256:image"; exit;;
  *" config "*) echo '{"services":{"web":{"build":{"context":"."}}}}'; exit;;
  *" ps "*) echo '[{"ID":"c","Service":"web","State":"running","Health":"healthy"}]'; exit;;
  *) exit;;
esac
while [ "$1" != exec ]; do [ "$1" = --project-directory ] && dir=$2; shift; done
while [ "$1" != web ]; do shift; done
shift
cd "$dir" && exec "$@"
`);
fs.chmodSync(path.join(bin, "docker"), 0o755);
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);

const PLAN = { steps: 2 };
const REVIEWERS_TEST = "test/first-file.test.mjs";
const TEST_ID = "T-1/R-1";
const REVIEW = `REPRO R-1: the first file has the wrong text
FILE: ${REVIEWERS_TEST}
CMD: node --test ${REVIEWERS_TEST}
CITES: AC-1
\`\`\`
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
test("the first file has the right text", () => assert.equal(fs.readFileSync("src/f1.txt", "utf8"), "right"));
\`\`\`
`;

async function createBuild(name, params) {
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir });
  const plan = path.join(T.root, `${name}.plan.md`);
  write(plan, planText(PLAN));
  return { ...(await createNewRulesBuild(tools, T.root, { name, repo, plan, runtime: runtimeFor(claimsOf(PLAN)), params })), repo, plan };
}

const stateOf = (run) => read(run.state_file);
const route = (run, task) => D.call("route_wave", { run_id: run.run_id, candidates: [task] });

/** One recorded try of the task, whose executor writes the text to the file, and the answer of its reviewer. */
async function tryAndReview(run, task, file, text, review) {
  const lane = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
  const executor = path.join(T.root, `executor-${lane.attempt_id}.sh`);
  write(executor, `#!/bin/sh\nmkdir -p src && printf %s '${text}' > ${file}\n`);
  fs.chmodSync(executor, 0o755);
  await D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  const recorded = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  assert.equal(recorded.lane_status, "attesting", JSON.stringify(recorded));
  const { output_file } = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  write(output_file, review);
  await D.call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
}

async function mergeAndGate(run) {
  const { command, manifest_file } = await D.call("assign_wave_merge", { run_id: run.run_id });
  await D.runShellAsync(command);
  const merged = await D.call("record_wave_merge", { run_id: run.run_id });
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged));
  await D.gateReview(run);
  return read(manifest_file);
}

async function firstWave(run) {
  await route(run, "T-1");
  await tryAndReview(run, "T-1", "src/f1.txt", "wrong", `${REVIEW}ATTEST T-1: PARTIAL — the text is wrong\n`);
  await tryAndReview(run, "T-1", "src/f1.txt", "right", "PRIOR L-1#1: FIXED — the text is right\nATTEST T-1: FIXED — read the diff and ran it\n");
  await mergeAndGate(run);
}

async function secondWaveAndClose(run) {
  await route(run, "T-2");
  await tryAndReview(run, "T-2", "src/f2.txt", "second", "ATTEST T-2: FIXED — read the diff and ran it\n");
  const manifest = await mergeAndGate(run);
  const { outcome, report } = await D.call("close_impl_run", { run_id: run.run_id, outcome: "complete" });
  return { manifest, outcome, report: fs.readFileSync(report, "utf8") };
}

const commitsWithTest = ({ repo, integration_branch }) => git(repo, "log", "--full-history", "--format=%H", integration_branch, "--", REVIEWERS_TEST).split("\n").filter(Boolean);
const storedTestOf = (run) => stateOf(run).tasks[0].repros[0];
const mergeRunsOf = (run) => storedTestOf(run).runs.filter(({ phase }) => phase === "merge").map(({ attempt, class: result }) => [attempt.wave, result]);
/** Which records of the new rules the build, the manifest of its last merge and its report hold. */
function newRecordsOf(run, { manifest, report }) {
  const { container_runs, lanes } = stateOf(run);
  const tries = lanes.flatMap(({ history }) => history);
  const receipts = receiptsOf(T.stateDir, run.run_id);
  return Object.entries({
    container_runs: container_runs !== undefined,
    failed_tests: storedTestOf(run).verified_on.failed_tests !== undefined,
    manifest_switch: manifest.test_lifecycle !== undefined,
    ...Object.fromEntries(["runs", "test_change"].map((field) => [field, tries.some((row) => field in row)])),
    ...Object.fromEntries(["duration_ms", "started_at", "stage", "files"].map((field) => [`receipt ${field}`, receipts.some((row) => field in row)])),
    report_section: report.includes("## Tests and check time"),
  }).filter(([, isThere]) => isThere).map(([name]) => name);
}

function assertOldRules(run, closed) {
  assert.equal(closed.outcome, "complete");
  assert.notDeepEqual(commitsWithTest(run), []);
  assert.equal(git(run.repo, "ls-tree", "--name-only", run.integration_branch, REVIEWERS_TEST), REVIEWERS_TEST);
  assert.equal(closed.manifest.checks.merge.filter(({ repro }) => repro === TEST_ID).length, 1, "the next wave's merge has a row of the reviewer's test");
  assert.deepEqual(mergeRunsOf(run), [[1, "passed"], [2, "passed"]]);
  assert.deepEqual(newRecordsOf(run, closed), []);
}

test("P-10.1 a build with the switch on closes as complete, and no commit of its branch holds the reviewer's test", async () => {
  const run = await createBuild("on", { test_lifecycle: true });
  await firstWave(run);
  const closed = await secondWaveAndClose(run);
  assert.equal(closed.outcome, "complete");
  assert.deepEqual(commitsWithTest(run), []);
  assert.deepEqual(mergeRunsOf(run), [[1, "passed"]], "only the merge that lands the fix runs the test");
  assert.deepEqual(newRecordsOf(run, closed), ["container_runs", "failed_tests", "manifest_switch", "runs", "test_change", "receipt duration_ms", "receipt started_at", "receipt stage", "receipt files", "report_section"]);
});

test("P-10.2 a build without the parameter, and one with false, follow the rules of 0.51.1", async () => {
  const builds = [await createBuild("default", { test_lifecycle: undefined }), await createBuild("off", { test_lifecycle: false })];
  for (const run of builds) {
    assert.equal(stateOf(run).test_lifecycle, false);
    await firstWave(run);
    assertOldRules(run, await secondWaveAndClose(run));
  }
});

test("an older build without the stored value is resumed and closes as complete under the old rules", async () => {
  const run = await createBuild("older", { test_lifecycle: undefined });
  const { test_lifecycle, ...olderState } = stateOf(run);
  write(run.state_file, olderState);
  await firstWave(run);
  const resumed = await D.call("create_impl_run", {
    plan_path: run.plan, repo: run.repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(claimsOf(PLAN)), test_lifecycle: true,
  });
  assert.deepEqual([resumed.resumed, resumed.run_id, "test_lifecycle" in resumed], [true, run.run_id, false]);
  assertOldRules(run, await secondWaveAndClose(run));
});
