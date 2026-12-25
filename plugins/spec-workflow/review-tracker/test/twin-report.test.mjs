import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, git, installFakeDocker, makeRepo, read, runtimeFor, write } from "./helpers/realign.mjs";
import { gateTwinLines, twinReportSection } from "../server/twins.mjs";

const T = setupTestEnv("rt-twin-report-");
after(T.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const CLAIMS = ["AC-1", "P-1.1", "P-1.2", "AC-2", "P-2.1", "P-2.2", "T-2"];
installFakeDocker(T.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(CLAIMS) });

const VALUES = (four, six) => `export const four = () => ${four};\nexport const six = () => ${six};\n`;
const testOf = (name, value) => `import test from "node:test";
import assert from "node:assert/strict";
import { ${name} } from "../src/value.mjs";
test("gives ${value}", () => assert.equal(${name}(), ${value}));
`;
const FILES = { "src/value.mjs": VALUES(4, 6), "test/four.test.mjs": testOf("four", 4), "test/six.test.mjs": testOf("six", 6) };
const TWIN = { edits: [{ file: "src/value.mjs", before: "four = () => 4;", after: "four = () => 5555;" }] };

const WRONG = "  Wrong answer: returns 5555\n";
const NO_TWIN = "  no twin: absence, nothing runs\n";
const planText = ({ first = WRONG, second = NO_TWIN, shared = "  Wrong answer: returns 7777\n" } = {}) => `# Return two values
> Status: APPROVED by user on 2026-12-24

## Steps

1. **Return both values.**
   Files: \`src/value.mjs\`, \`test/four.test.mjs\`, \`test/six.test.mjs\`.
   Depends on: none
2. **Document them.**
   Files: \`docs/values.md\`.
   Depends on: step 1

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`node --test test/four.test.mjs\` |
| AC-2 | 1, 2 | [behavioral_test] [new] \`node --test test/six.test.mjs\` |

## Pins

- P-1.1 the first value is 4
${first}- P-1.2 nothing is printed
${second}- P-2.1 the second value is 6
${shared}- P-2.2 the second value is even
${second}`;

const HEADING = "## Must-fail twins";
const linesUnder = (text, heading) => {
  const [, rest] = `\n${text}`.split(`\n${heading}\n`);
  assert.ok(rest !== undefined, `${heading} is missing in:\n${text}`);
  return rest.split(/\n(?=## )/)[0].split("\n").filter(Boolean);
};
const stateOf = (run) => read(run.state_file);
const twinsDirOf = (lane) => path.join(path.dirname(lane.qa_dir), "twins");

async function startBuild(name, plan) {
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files: { "src/value.mjs": VALUES(0, 0) } });
  const file = path.join(T.root, `${name}.plan.md`);
  write(file, planText(plan));
  return { ...(await createNewRulesBuild(tools, T.root, { name, repo, plan: file, runtime: runtimeFor(CLAIMS) })), repo };
}

async function closeWith(run, outcome) {
  const { report } = await D.call("close_impl_run", { run_id: run.run_id, outcome });
  return fs.readFileSync(report, "utf8");
}

/** One iteration of `task`: its executor writes `files` in the worktree, `twins` in the lane's twins folder and one receipt. */
async function iterate(run, task, files, twins = {}) {
  const lane = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
  const twinFiles = Object.entries(twins).map(([pin, twin]) => [path.join(twinsDirOf(lane), `${pin}.json`), JSON.stringify(twin)]);
  const written = { ...files, ...Object.fromEntries(twinFiles), [path.join(lane.qa_dir, "receipt.txt")]: "ran it\n" };
  const executor = path.join(T.root, `executor-${lane.attempt_id}.mjs`);
  write(executor, `#!${process.execPath}
import fs from "node:fs";
import path from "node:path";
for (const [file, text] of Object.entries(${JSON.stringify(written)})) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
`);
  fs.chmodSync(executor, 0o755);
  await D.runShellAsync(lane.command, { SPEC_RALPH_EXECUTOR_CMD: executor });
  const rec = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  return lane;
}

const OK = "TWIN P-1.1: OK — the edit returns 5555 and the test fails on it";

async function attest(run, lane, task, { verdict = "FIXED", twinLines = [] } = {}) {
  const { output_file } = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  write(output_file, [...twinLines, `ATTEST ${task}: ${verdict} — read the diff and ran the check`, ""].join("\n"));
  return D.call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
}

async function mergeAll(run) {
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged));
}

const landed = await startBuild("landed");
await D.call("route_wave", { run_id: landed.run_id, candidates: ["T-1"] });
const firstLane = await iterate(landed, "T-1", FILES, { "P-1.1": TWIN });
assert.equal((await attest(landed, firstLane, "T-1", { twinLines: [OK] })).task_status, "done");
await mergeAll(landed);
const { ac_list: acList } = await D.call("open_wave_gate", { run_id: landed.run_id });
await D.gateReview(landed);
await D.call("route_wave", { run_id: landed.run_id, candidates: ["T-2"] });
const secondLane = await iterate(landed, "T-2", { "docs/values.md": "four and six\n" });
assert.equal((await attest(landed, secondLane, "T-2")).task_status, "done");
await mergeAll(landed);
await D.gateReview(landed);
const landedReport = await closeWith(landed, "complete");

test("P-7.1 the report says how each pin's twin ended", () => {
  const { last_head_sha: head, history } = stateOf(landed).lanes.find((lane) => lane.id === firstLane.lane_id);
  const [failing] = history.find((row) => row.twins).twins[0].failed_tests;
  assert.match(failing, /gives 4/);
  assert.deepEqual(linesUnder(landedReport, HEADING), [
    `- P-1.1: rejected at ${head.slice(0, 12)} (${failing})`,
    "- P-1.2: no twin: absence, nothing runs",
    "- P-2.1: not run (several steps deliver AC-2)",
    "- P-2.2: no twin: absence, nothing runs",
  ]);
});

test("P-7.2 the gate's criteria show the wrong answer of a pin several steps deliver and ask for the test that would reject it", () => {
  assert.ok(acList.includes("    - P-2.1: the second value is 6\n      wrong answer: returns 7777 (no twin was run: name the test on the merged head that would reject it)\n    - P-2.2: "), acList);
  assert.equal(acList.match(/wrong answer/gi).length, 1);
});

test("P-7.3 neither the wrong value nor a twin file reaches the integration branch, and no receipt line lists the twins folder", () => {
  const { integration_branch: branch } = stateOf(landed);
  assert.ok(fs.existsSync(path.join(twinsDirOf(firstLane), "P-1.1.json")));
  const history = git(landed.repo, "log", "-p", "-m", branch);
  const tree = git(landed.repo, "ls-tree", "-r", "--name-only", branch);
  assert.match(history, /four = \(\) => 4;/);
  assert.match(tree, /^src\/value\.mjs$/m);
  assert.doesNotMatch(history, /5555|P-1\.1\.json/);
  assert.doesNotMatch(tree, /P-1\.1|twins/);
  assert.match(git(landed.repo, "show", `${branch}:src/value.mjs`), /four = \(\) => 4;/);
  const receipts = linesUnder(landedReport, "## QA receipts");
  assert.equal(receipts.length, 2);
  for (const line of receipts) assert.match(line, /: 1 file\(s\) in `[^`]*\/qa` — receipt\.txt$/);
});
