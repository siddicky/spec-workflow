import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, read, runtimeFor, write } from "./helpers/realign.mjs";

const T = setupTestEnv("rt-twin-iteration-");
after(T.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const CLAIMS = ["AC-1", "P-1.1", "P-1.2"];
const dock = installFakeDocker(T.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(CLAIMS) });
const containerRuns = () => dock.calls().filter((c) => c.sub === "exec").length;

const VALUE = (n) => `export const four = () => ${n};\n`;
const testFile = (...tests) => `import test from "node:test";
import assert from "node:assert/strict";
import { four } from "../src/value.mjs";
${tests.join("\n")}
test("loads", () => assert.equal(typeof four, "function"));
`;
const STRONG = testFile('test("gives 4", () => assert.equal(four(), 4));');
const WEAK = testFile('test("is a number", () => assert.equal(typeof four(), "number"));');
const CHECK = "node --test test/value.test.mjs";
const FIVE = { edits: [{ file: "src/value.mjs", before: "=> 4;", after: "=> 5;" }] };
const TOO_WEAK = "the check passes with the wrong answer, so its test is too weak: strengthen the test, not the twin";

const planText = (check) => `# Return four
> Status: APPROVED by user on 2026-12-24

## Steps

1. **Return four.**
   Files: \`src/value.mjs\`, \`test/value.test.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`${check}\` |

## Pins

- P-1.1 the function gives 4
  Wrong answer: returns 5
- P-1.2 nothing is printed
  no twin: absence, nothing runs
`;

let builds = 0;
async function startBuild({ check = CHECK } = {}) {
  const name = `twins-${++builds}`;
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files: { "src/value.mjs": VALUE(0) } });
  const plan = path.join(T.root, `${name}.plan.md`);
  write(plan, planText(check));
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan, runtime: runtimeFor(CLAIMS) });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  return { ...run, repo };
}

const assign = (run) => D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
const record = (run, lane) => D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
const twinsDirOf = (lane) => path.join(path.dirname(lane.qa_dir), "twins");
const laneOf = (run, lane) => read(run.state_file).lanes.find((l) => l.id === lane.lane_id);
const wrongAnswers = (lane) =>
  fs.readFileSync(lane.prompt_file, "utf8").split(/^(?=## )/m).find((part) => part.startsWith("## Wrong answers")) ?? "";

/** One iteration whose executor writes `files` in the worktree and `twins` in the lane's twins folder, up to its result file. */
async function iterate(run, { files = {}, twins = {} } = {}) {
  const lane = await assign(run);
  const asText = (twin) => (typeof twin === "string" ? twin : JSON.stringify(twin));
  const written = { ...files, ...Object.fromEntries(Object.entries(twins).map(([pin, twin]) => [path.join(twinsDirOf(lane), `${pin}.json`), asText(twin)])) };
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
  const resultFile = path.join(lane.out_dir, "result.json");
  return { ...lane, resultFile, result: read(resultFile) };
}

test("P-3.1 the first prompt asks for the twin of the pin with a wrong answer and not for the pin with no twin", async () => {
  const run = await startBuild();
  assert.equal(run.twins, true);
  assert.equal(read(run.state_file).twins, true);
  const lane = await assign(run);
  const section = wrongAnswers(lane);
  for (const text of ["P-1.1", "the function gives 4", "returns 5", path.join(twinsDirOf(lane), "P-1.1.json"), '"edits"'])
    assert.ok(section.includes(text), `the section lacks ${text}:\n${section}`);
  assert.match(section, /may change: `src\/value\.mjs`$/m);
  assert.doesNotMatch(section, /P-1\.2|too weak/);
  const { args } = laneOf(run, lane).launch_spec;
  const asked = read(args[args.indexOf("--twins-file") + 1]);
  assert.equal(asked.dir, twinsDirOf(lane));
  assert.deepEqual(asked.twins.map(({ pin, ac, wrong_answer, cmd, files }) => ({ pin, ac, wrong_answer, cmd, files })),
    [{ pin: "P-1.1", ac: "AC-1", wrong_answer: "returns 5", cmd: CHECK, files: ["src/value.mjs", "test/value.test.mjs"] }]);
});

test("P-3.4 a test that accepts the wrong answer fails the iteration, and the next prompt says which test is too weak", async () => {
  const run = await startBuild();
  const before = containerRuns();
  const lane = await iterate(run, { files: { "src/value.mjs": VALUE(4), "test/value.test.mjs": WEAK }, twins: { "P-1.1": FIVE } });
  assert.equal(lane.result.all_passed, true, JSON.stringify(lane.result.checks));
  const rec = await record(run, lane);
  assert.equal(rec.all_passed, false);
  assert.equal(rec.lane_status, "checking");
  assert.deepEqual(rec.failing, [{ ac: "twin P-1.1", cmd: CHECK, exit: null, reason: lane.result.twins[0].reason }]);
  assert.equal(containerRuns(), before, "the container checks are held back");
  const section = wrongAnswers(await assign(run));
  assert.ok(section.includes("P-1.1") && section.includes(TOO_WEAK), section);
});

const GREEN = { files: { "src/value.mjs": VALUE(4), "test/value.test.mjs": STRONG }, twins: { "P-1.1": FIVE } };
const OTHER_SHA = "f".repeat(40);

test("P-3.5 a rejected twin lets the lane go to its attester, and the same result with one thing wrong about it does not", async () => {
  const changes = {
    "no twins key": (r) => { delete r.twins; },
    "another head": (r) => { r.twins[0].head_sha = OTHER_SHA; },
    "another command": (r) => { r.twins[0].cmd = "node --test test/other.test.mjs"; },
    "no list": (r) => { r.twins = { 0: r.twins[0] }; },
    "no row": (r) => { r.twins = []; },
    "a row for another pin": (r) => { r.twins[0].pin = "P-1.2"; },
    "two rows": (r) => { r.twins.push({ ...r.twins[0] }); },
    "an unknown outcome": (r) => { r.twins[0].outcome = "REJECTED"; },
    "another twin file": (r) => { r.twins[0].file_sha256 = "0".repeat(64); },
    "no twin file": (r) => { delete r.twins[0].file_sha256; },
  };
  const run = await startBuild();
  const lane = await iterate(run, GREEN);
  assert.equal(lane.result.twins[0].outcome, "rejected", lane.result.twins[0].reason);
  const state = read(run.state_file);
  const before = containerRuns();
  for (const [name, change] of Object.entries(changes)) {
    const result = structuredClone(lane.result);
    change(result);
    write(lane.resultFile, result);
    const rec = await record(run, lane);
    assert.equal(rec.all_passed, false, name);
    assert.deepEqual(rec.failing.map((f) => [f.ac, f.cmd, f.exit]), [["twin P-1.1", CHECK, null]], name);
    assert.ok(rec.failing[0].reason, name);
    assert.equal(rec.lane_status, "checking", name);
    write(run.state_file, state);
  }
  assert.equal(containerRuns(), before, "no container check ran for a twin that was not rejected");
  write(lane.resultFile, lane.result);
  const rec = await record(run, lane);
  assert.equal(rec.all_passed, true, JSON.stringify(rec.failing));
  assert.equal(rec.lane_status, "attesting");
  assert.ok(containerRuns() > before);
});

test("P-3.4 an iteration that changes only the twin file, with no commit, is judged by its twins", async () => {
  const run = await startBuild();
  const sameValue = { edits: [{ file: "src/value.mjs", before: "=> 4;", after: "=> 2 + 2;" }] };
  const first = await iterate(run, { ...GREEN, twins: { "P-1.1": sameValue } });
  assert.deepEqual((await record(run, first)).failing.map((f) => f.ac), ["twin P-1.1"]);
  const state = read(run.state_file);

  const unchanged = await iterate(run, { twins: { "P-1.1": sameValue } });
  assert.equal(unchanged.result.committed, false);
  assert.deepEqual((await record(run, unchanged)).failing.map((f) => f.ac), ["twin P-1.1", "executor"], "the same bytes written again are no change");

  const afterOtherFailure = await iterate(run, { twins: { "P-1.1": FIVE } });
  assert.equal(afterOtherFailure.result.twins[0].outcome, "rejected");
  assert.deepEqual((await record(run, afterOtherFailure)).failing.map((f) => f.ac), ["executor"], "the iteration before it did not fail on twins alone");

  write(run.state_file, state);
  fs.writeFileSync(path.join(twinsDirOf(first), "P-1.1.json"), JSON.stringify(sameValue));
  const corrected = await iterate(run, { twins: { "P-1.1": FIVE } });
  assert.equal(corrected.result.committed, false);
  assert.equal(corrected.result.head_sha, first.result.head_sha);
  const rec = await record(run, corrected);
  assert.deepEqual(rec.failing, []);
  assert.equal(rec.lane_status, "attesting");
});

const outsideService = (name) => {
  const down = path.join(T.root, name);
  fs.writeFileSync(down, "");
  const connect = `import fs from "node:fs";\ntest("connects", () => { if (fs.existsSync(${JSON.stringify(down)})) throw new Error("connect ECONNREFUSED 127.0.0.1:5432"); });\n`;
  return { connect, start: () => fs.rmSync(down) };
};

for (const [outcome, body] of [["rejected", STRONG], ["accepted", WEAK]])
  test(`P-3.7 the rerun of spoiled checks runs the twins, and its ${outcome} row is the one recorded`, async () => {
    const run = await startBuild();
    const service = outsideService(`service-down-${outcome}`);
    const lane = await iterate(run, { files: { ...GREEN.files, "test/value.test.mjs": body + service.connect }, twins: GREEN.twins });
    assert.equal(lane.result.all_passed, false);
    assert.equal(lane.result.twins, undefined);
    service.start();
    const rerun = await D.call("rerun_lane_checks", { run_id: run.run_id, lane_id: lane.lane_id, reason: "the database was down", accept_unclassified: true });
    await D.runShellAsync(rerun.command);
    const [row] = read(path.join(rerun.out_dir, "result.json")).twins;
    assert.equal(row.outcome, outcome, row.reason);
    const rec = await record(run, lane);
    const recorded = laneOf(run, lane).history.at(-1);
    assert.equal(recorded.twins.length, 1);
    assert.equal(recorded.twins[0].outcome, outcome);
    assert.equal(recorded.twins[0].log, row.log);
    assert.deepEqual(read(lane.resultFile).twins, [row]);
    assert.deepEqual(rec.failing, outcome === "rejected" ? [] : [{ ac: "twin P-1.1", cmd: CHECK, exit: null, reason: row.reason }]);
    assert.equal(rec.lane_status, outcome === "rejected" ? "attesting" : "checking");
  });

test("P-3.6 a missing twin,one that edits a test and one that does not compile each fail the iteration with the row's reason", async () => {
  const edit = (file, before, after) => ({ "P-1.1": { edits: [{ file, before, after }] } });
  const cases = [
    { twins: {}, outcome: "refused", reason: /missing/ },
    { twins: edit("test/value.test.mjs", "four(), 4", "four(), 5"), outcome: "refused", reason: /is a test file/ },
    { twins: edit("src/value.mjs", "=> 4;", "=> ;"), outcome: "unchecked", reason: /wrong answer/ },
  ];
  const run = await startBuild();
  for (const [i, { twins, outcome, reason }] of cases.entries()) {
    const lane = await iterate(run, { files: i === 0 ? GREEN.files : {}, twins });
    const [row] = lane.result.twins;
    assert.equal(row.outcome, outcome, row.reason);
    assert.match(row.reason, reason);
    const rec = await record(run, lane);
    assert.equal(rec.all_passed, false);
    assert.equal(rec.lane_status, "checking");
    assert.deepEqual(rec.failing, [{ ac: "twin P-1.1", cmd: CHECK, exit: null, reason: row.reason }]);
    assert.ok(wrongAnswers(await assign(run)).includes(row.reason));
    await D.call("reset_lane", { run_id: run.run_id, lane_id: lane.lane_id });
  }
});
