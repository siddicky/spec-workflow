import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, makeWorkspace, read, runtimeFor, write } from "./helpers/realign.mjs";
import { failureSignatures } from "../bin/check-delta.mjs";
import { runTwins } from "../bin/twin-run.mjs";
import { nodeReportFlags, readTestLines } from "../server/repro-evidence.mjs";
import { readJUnit } from "../server/test-reports.mjs";
import { judgeTwins, owedTwins, twinFailures } from "../server/twins.mjs";

const T = setupTestEnv("rt-twin-iteration-");
after(T.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);
const CLAIMS = ["AC-1", "P-1.1", "P-1.2"];
const DOCKER = { model: { services: { web: { build: { context: "." } } } }, exec: execRules([...CLAIMS, "AC-2", "P-2.1", "AC-3", "P-3.1"]) };
const dock = installFakeDocker(T.root, DOCKER);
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

const planText = (alias) => `# Return four
> Status: APPROVED by user on 2026-12-24

${alias ? `## Repos\n\n- \`${alias}\` the only repo it changes\n\n` : ""}## Steps

1. **Return four.**
   Files: \`src/value.mjs\`, \`test/value.test.mjs\`.
   Depends on: none${alias ? `\n   Repo: ${alias}` : ""}

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`${CHECK}\` |

## Pins

- P-1.1 the function gives 4
  Wrong answer: returns 5
- P-1.2 nothing is printed
  no twin: absence, nothing runs
`;

let builds = 0;
async function startBuild() {
  const name = `twins-${++builds}`;
  const repo = makeRepo(T.root, name, { stateDir: T.stateDir, files: { "src/value.mjs": VALUE(0) } });
  const plan = path.join(T.root, `${name}.plan.md`);
  write(plan, planText());
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan, runtime: runtimeFor(CLAIMS) });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  return { ...run, repo };
}

const assign = (run, task = "T-1") => D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
const record = (run, lane) => D.call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
const twinsDirOf = (lane) => path.join(path.dirname(lane.qa_dir), "twins");
const laneOf = (run, lane) => read(run.state_file).lanes.find((l) => l.id === lane.lane_id);
const sectionOf = ({ prompt_file }, heading) =>
  fs.readFileSync(prompt_file, "utf8").split(/^(?=## )/m).find((part) => part.startsWith(`## ${heading}`)) ?? "";
const wrongAnswers = (lane) => sectionOf(lane, "Wrong answers");
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
async function assertAttesterSees(run, lane, row) {
  const section = sectionOf(await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id }), "Must-fail twins");
  assert.ok(row.failed_tests[0].endsWith("gives 4"), row.failed_tests[0]);
  for (const text of ["P-1.1", "returns 5", "rejected", row.failed_tests[0], row.control_log, row.log, row.confirm_log])
    assert.ok(section.includes(text), `the attester's section lacks ${text}:\n${section}`);
}

/** One iteration whose executor writes `files` in the worktree and `twins` in the lane's twins folder, up to its result file. */
async function iterate(run, { files = {}, twins = {}, task } = {}) {
  const lane = await assign(run, task);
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

test("P-3.1 a task owes only the twins of the criteria one step delivers and whose check it holds", () => {
  const criterion = (n, steps) => ({ ac: `AC-${n}`, steps, check: { cmd: `node --test ${n}.test.mjs` }, pins: [{ id: `P-${n}.1`, text: "gives 4", wrong_answer: "gives 5" }] });
  const holding = (...ns) => ns.map((n) => ({ ac: `AC-${n}`, cmd: `node --test ${n}.test.mjs` }));
  const planned = { id: "T-1", source: "plan", plan_step: "1", files_line: ["src/one.mjs"], ac_refs: ["AC-1", "AC-2"], local_checks: holding(1) };
  const later = { id: "T-2", source: "plan", plan_step: "2", files_line: ["src/two.mjs"], ac_refs: ["AC-2", "AC-3"], local_checks: holding(3) };
  const repair = { id: "T-3", source: "verification", plan_step: null, ac_refs: ["AC-3", "AC-2"], local_checks: holding(3, 2) };
  const run = { twins: true, acs: [criterion(1, [1]), criterion(2, [1, 2]), criterion(3, [2])], tasks: [planned, later, repair] };
  const owed = (task) => owedTwins(run, task).map(({ pin, files }) => [pin, files]);
  assert.deepEqual(owed(planned), [["P-1.1", ["src/one.mjs"]]]);
  assert.deepEqual(owed(later), [["P-3.1", ["src/two.mjs"]]]);
  assert.deepEqual(owed(repair), [["P-3.1", ["src/two.mjs"]]]);
  assert.deepEqual(owedTwins({ ...run, twins: undefined }, planned), []);
});

test("P-3.1 a criterion handed to a task that already holds the same check brings its twin, with the files of its own step", async () => {
  const plan = path.join(T.root, "shared-check.plan.md");
  write(plan, `# Two values
> Status: APPROVED by user on 2026-12-24

## Steps

1. **Return the first value.**
   Files: \`src/first.mjs\`, \`test/value.test.mjs\`.
   Depends on: none
2. **Return the second value.**
   Files: \`src/second.mjs\`, \`test/value.test.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`${CHECK}\` |
| AC-2 | 2 | [behavioral_test] [new] \`${CHECK}\` |

## Pins

- P-1.1 the first value is 4
  Wrong answer: returns 5 for the first value
- P-2.1 the second value is 6
  Wrong answer: returns 7 for the second value
`);
  const repo = makeRepo(T.root, "shared-check", { stateDir: T.stateDir });
  const run = await createNewRulesBuild(tools, T.root, { name: "shared-check", repo, plan, runtime: runtimeFor(["AC-1", "AC-2", "P-1.1", "P-2.1"]) });
  await D.call("resolve_task", { run_id: run.run_id, task_id: "T-1", resolution: "superseded_by", by_task: "T-2", reason: "one step delivers both values" });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-2"] });
  const lane = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-2" });
  const { args } = laneOf(run, lane).launch_spec;
  assert.deepEqual(read(args[args.indexOf("--twins-file") + 1]).twins.map(({ pin, wrong_answer, files }) => [pin, wrong_answer, files]), [
    ["P-1.1", "returns 5 for the first value", ["src/first.mjs", "test/value.test.mjs"]],
    ["P-2.1", "returns 7 for the second value", ["src/second.mjs", "test/value.test.mjs"]],
  ]);
  const section = wrongAnswers(lane);
  for (const text of ["P-1.1 (AC-1)", "returns 5 for the first value", "P-2.1 (AC-2)"]) assert.ok(section.includes(text), section);
});

test("P-3.5 a rejected row is believed only when it names a failing test and all three logs", () => {
  const twin = { pin: "P-3.1", ac: "AC-3", cmd: CHECK };
  const dir = path.join(T.root, "judged");
  write(path.join(dir, "P-3.1.json"), FIVE);
  const whole = { ...twin, head_sha: OTHER_SHA, file_sha256: sha256(fs.readFileSync(path.join(dir, "P-3.1.json"))), outcome: "rejected",
    reason: "a test fails", failed_tests: ["gives 4"], control_log: "/control.log", log: "/patched.log", confirm_log: "/confirm.log" };
  const failuresOf = (change) => twinFailures(judgeTwins({ owed: [twin], rows: [{ ...whole, ...change }], headSha: OTHER_SHA, dir }));
  assert.deepEqual(failuresOf({}), []);
  const noTest = [undefined, null, [], [""], [4], "gives 4"].map((failed_tests) => [{ failed_tests }, /failing test/]);
  const noLog = [["control_log", /control log/], ["log", /patched log/], ["confirm_log", /third run's log/]]
    .flatMap(([field, missing]) => [null, undefined, ""].map((value) => [{ [field]: value }, missing]));
  for (const [change, missing] of [...noTest, ...noLog]) {
    const failures = failuresOf(change);
    assert.deepEqual(failures.map(({ ac }) => ac), ["twin P-3.1"], JSON.stringify(change));
    assert.match(failures[0].reason, missing);
  }
});

test("P-3.5 a workspace build judges a twin in the repo of its step", async () => {
  const services = { "web-api": { build: { context: "." } } };
  dock.setControl({ model: { services }, exec: execRules(CLAIMS) });
  const { ws } = makeWorkspace(T.root, "ws", ["api"], { stateDir: T.stateDir, files: { "src/value.mjs": VALUE(0) } });
  const plan = path.join(T.root, "ws.plan.md");
  write(plan, planText("api"));
  const { checks } = runtimeFor(CLAIMS);
  for (const check of Object.values(checks)) check.service = "web-api";
  const run = await createNewRulesBuild(tools, T.root, { name: "ws", workspace: ws, plan, runtime: { checks } });
  assert.equal(run.twins, true);
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  const lane = await iterate(run, GREEN);
  assert.equal(lane.result.twins[0].outcome, "rejected", lane.result.twins[0].reason);
  const rec = await record(run, lane);
  assert.deepEqual(rec.failing, []);
  assert.equal(rec.lane_status, "attesting");
  dock.setControl(DOCKER);
});

test("P-3.4 a test that accepts the wrong answer fails the iteration, and the next prompt says which test is too weak", async () => {
  const run = await startBuild();
  const before = containerRuns();
  const lane = await iterate(run, { files: { "src/value.mjs": VALUE(4), "test/value.test.mjs": WEAK }, twins: { "P-1.1": FIVE } });
  assert.equal(lane.result.all_passed, true, JSON.stringify(lane.result.checks));
  const state = read(run.state_file);
  const oracle = path.join(T.root, "kept-reproduction.src");
  write(oracle, STRONG);
  state.tasks[0].repros = [{ id: "R-1", status: "verified", behaviour: "gives 4", file: "test/repro.test.mjs", cmd: "node --test test/repro.test.mjs",
    content_file: oracle, content_sha256: sha256(STRONG), from_lane: "L-1", reviewed_sha: lane.result.head_sha }];
  write(run.state_file, state);
  const rec = await record(run, lane);
  assert.equal(rec.all_passed, false);
  assert.equal(rec.lane_status, "checking");
  assert.deepEqual(rec.failing, [{ ac: "twin P-1.1", cmd: CHECK, exit: null, reason: lane.result.twins[0].reason }]);
  assert.equal(containerRuns(), before, "the container checks are held back");
  assert.equal(read(run.state_file).tasks[0].repros[0].runs, undefined, "the kept reproduction is held back too");
  assert.equal(laneOf(run, lane).history.at(-1).repro_failures, undefined);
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
  await assertAttesterSees(run, lane, lane.result.twins[0]);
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

async function rerunAfterOutage(run, name, body) {
  const service = outsideService(name);
  const lane = await iterate(run, { files: { ...GREEN.files, "test/value.test.mjs": body + service.connect }, twins: GREEN.twins });
  assert.equal(lane.result.all_passed, false);
  assert.equal(lane.result.twins, undefined);
  service.start();
  const rerun = await D.call("rerun_lane_checks", { run_id: run.run_id, lane_id: lane.lane_id, reason: "the database was down", accept_unclassified: true });
  await D.runShellAsync(rerun.command);
  const [row] = read(path.join(rerun.out_dir, "result.json")).twins;
  return { lane, row };
}

test("P-3.5 a criterion is not handed to a task under attestation while its twin was not run on that head", async () => {
  const plan = path.join(T.root, "late-hand-over.plan.md");
  write(plan, `# Three steps
> Status: APPROVED by user on 2026-12-24

## Steps

1. **Return the first value.**
   Files: \`src/first.mjs\`, \`test/value.test.mjs\`.
   Depends on: none
2. **Return the second value.**
   Files: \`src/second.mjs\`, \`test/value.test.mjs\`.
   Depends on: none
3. **Print nothing.**
   Files: \`src/second.mjs\`, \`test/value.test.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] \`${CHECK}\` |
| AC-2 | 2 | [behavioral_test] [new] \`${CHECK}\` |
| AC-3 | 3 | [behavioral_test] [new] \`${CHECK}\` |

## Pins

- P-1.1 the first value is 4
  Wrong answer: returns 5
- P-2.1 the second value is 6
  Wrong answer: returns 7
- P-3.1 nothing is printed
  no twin: absence, nothing runs
`);
  const files = { "src/first.mjs": "export const first = () => 4;\n", "src/second.mjs": "export const second = () => 0;\n" };
  const repo = makeRepo(T.root, "late-hand-over", { stateDir: T.stateDir, files });
  const run = await createNewRulesBuild(tools, T.root, { name: "late-hand-over", repo, plan, runtime: runtimeFor(["AC-1", "AC-2", "AC-3", "P-1.1", "P-2.1", "P-3.1"]) });
  const handOver = async (task) => D.call("resolve_task", { run_id: run.run_id, task_id: task, resolution: "superseded_by", by_task: "T-2", reason: "one step delivers them all" });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-2"] });
  const lane = await iterate(run, {
    task: "T-2",
    files: {
      "src/second.mjs": "export const second = () => 6;\n",
      "test/value.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { first } from "../src/first.mjs";
import { second } from "../src/second.mjs";
test("the first is a number", () => assert.equal(typeof first(), "number"));
test("the second is 6", () => assert.equal(second(), 6));
`,
    },
    twins: { "P-2.1": { edits: [{ file: "src/second.mjs", before: "=> 6;", after: "=> 7;" }] } },
  });
  assert.equal((await record(run, lane)).lane_status, "attesting");
  assert.deepEqual(laneOf(run, lane).history.at(-1).twins.map(({ pin, outcome }) => [pin, outcome]), [["P-2.1", "rejected"]]);

  assert.deepEqual((await handOver("T-3")).handed.acs, ["AC-3"], "a criterion without a wrong answer is handed over as before");
  assert.equal(laneOf(run, lane).status, "attesting");

  const before = fs.readFileSync(run.state_file, "utf8");
  await assert.rejects(handOver("T-1"), ({ message }) => {
    for (const text of ["twin", "P-1.1", `reset_lane ${lane.lane_id}`, "assign_lane_iteration T-2", "record_lane_attest"]) assert.ok(message.includes(text), message);
    assert.doesNotMatch(message, /P-2\.1|P-3\.1/);
    return true;
  });
  assert.equal(fs.readFileSync(run.state_file, "utf8"), before);

  await D.call("reset_lane", { run_id: run.run_id, lane_id: lane.lane_id });
  assert.deepEqual((await handOver("T-1")).handed.acs, ["AC-1"]);
  const next = await assign(run, "T-2");
  const { args } = laneOf(run, next).launch_spec;
  assert.deepEqual(read(args[args.indexOf("--twins-file") + 1]).twins.map(({ pin }) => pin), ["P-1.1", "P-2.1"]);
  for (const text of ["P-1.1 (AC-1)", "P-2.1 (AC-2)"]) assert.ok(wrongAnswers(next).includes(text), wrongAnswers(next));
});

test("P-3.7 the attester's prompt holds the rows of the rerun", async () => {
  const run = await startBuild();
  const { lane, row } = await rerunAfterOutage(run, "service-down-attested", STRONG);
  await record(run, lane);
  await assertAttesterSees(run, lane, row);
});

for (const [outcome, body] of [["rejected", STRONG], ["accepted", WEAK]])
  test(`P-3.7 the rerun of spoiled checks runs the twins, and its ${outcome} row is the one recorded`, async () => {
    const run = await startBuild();
    const { lane, row } = await rerunAfterOutage(run, `service-down-${outcome}`, body);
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

test("P-3.6 a missing twin, one that edits a test and one that does not compile each fail the iteration with the row's reason", async () => {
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

let cases = 0;
/** Runs `twins` ([{pin, edits, cmd?, ac?}]) on a lane one commit ahead of its base, that commit changing only a file no check reads. */
async function runOnLane(files, twins, { checks, setup = [] } = {}) {
  const root = path.join(T.root, `lane-${++cases}`);
  const { git, dir: repo } = initGitRepo(path.join(root, "repo"), { ".gitignore": "cache/\nvendor/\n", ...files });
  const worktree = path.join(root, "L-1");
  git("worktree", "add", "-q", "-b", "lane", worktree);
  fs.writeFileSync(path.join(worktree, "NOTES.md"), "no check reads this\n");
  const inLane = (...args) => git("-C", worktree, ...args);
  inLane("add", ".");
  inLane("commit", "-qm", "notes");
  const headSha = inLane("rev-parse", "HEAD");
  for (const { pin, edits } of twins) write(path.join(root, "twins", `${pin}.json`), { edits });
  const listed = twins.map(({ pin, ac = "AC-3", cmd = CHECK }) => ({ pin, ac, wrong_answer: "another value", cmd, files: ["src"] }));
  const rows = await runTwins({ repo, worktree, headSha, twins: listed, dir: path.join(root, "twins"), setup,
    checks: checks ?? listed.map(({ ac, cmd }) => ({ ac, cmd, check_kind: "behavioral_test" })),
    pathEnv: [path.join(T.root, "programs"), path.dirname(process.execPath), process.env.PATH].join(path.delimiter),
    outDir: path.join(root, "out"), checkTimeoutSec: 60, setupTimeoutSec: 60 });
  return { headSha, rows: Object.fromEntries(rows.map((row) => [row.pin, row])) };
}
const logText = (file) => fs.readFileSync(file, "utf8");

const PAIR = "export const four = () => 4;\nexport const six = () => 6;\n";
const PAIR_TWINS = [
  { pin: "four", edits: [{ file: "src/pair.mjs", before: "=> 4;", after: "=> 5;" }] },
  { pin: "six", edits: [{ file: "src/pair.mjs", before: "=> 6;", after: "=> 7;" }] },
];

test("P-3.2 each twin runs alone on the lane's head, in a worktree as setup left it", async () => {
  const { headSha, rows } = await runOnLane({
    "src/pair.mjs": PAIR,
    "test/pair.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { four, six } from "../src/pair.mjs";
test("prints what it sees", () => {
  console.log(\`four=\${four()} six=\${six()}\`);
  console.log(\`head=\${execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()}\`);
  console.log(\`marker=\${fs.existsSync("cache/marker")} setup=\${fs.readFileSync("cache/setup", "utf8").trim()}\`);
  fs.writeFileSync("cache/marker", "left by a check");
  fs.writeFileSync("cache/setup", "left by a check");
});
test("gives 4", () => assert.equal(four(), 4));
test("gives 6", () => assert.equal(six(), 6));
`,
  }, PAIR_TWINS.map((twin) => ({ ...twin, cmd: "node --test test/pair.test.mjs" })), { setup: ["mkdir -p cache && echo made > cache/setup"] });
  for (const [pin, patched] of [["four", "four=5 six=6"], ["six", "four=4 six=7"]]) {
    const row = rows[pin];
    assert.equal(row.outcome, "rejected", row.reason);
    assert.equal(row.head_sha, headSha);
    assert.ok(logText(row.log).includes(patched), logText(row.log));
    assert.ok(logText(row.control_log).includes("four=4 six=6"));
    for (const log of [row.control_log, row.log]) {
      assert.ok(logText(log).includes(`head=${headSha}`));
      assert.ok(logText(log).includes("marker=false setup=made"));
    }
  }
});

test("P-3.2 each twin is run by the check of its own criterion", async () => {
  const testOf = (letter, name, value) => `import test from "node:test";
import assert from "node:assert/strict";
import { ${name} } from "../src/pair.mjs";
console.log("check ${letter}");
test("gives ${value}", () => assert.equal(${name}(), ${value}));
test("loads", () => {});
`;
  const { rows } = await runOnLane({ "src/pair.mjs": PAIR, "test/a.test.mjs": testOf("A", "four", 4), "test/b.test.mjs": testOf("B", "six", 6) }, [
    { ...PAIR_TWINS[0], ac: "AC-3", cmd: "node --test test/a.test.mjs" },
    { ...PAIR_TWINS[1], ac: "AC-4", cmd: "node --test test/b.test.mjs" },
  ]);
  for (const [pin, own, other, title] of [["four", "check A", "check B", "gives 4"], ["six", "check B", "check A", "gives 6"]]) {
    const row = rows[pin];
    assert.equal(row.outcome, "rejected", row.reason);
    assert.equal(row.failed_tests.length, 1);
    assert.ok(row.failed_tests[0].endsWith(title), row.failed_tests[0]);
    for (const log of [row.control_log, row.log]) {
      assert.ok(logText(log).includes(own));
      assert.ok(!logText(log).includes(other));
    }
  }
});

test("P-3.8 a check that cannot be repeated proves nothing, and one that can is run a third time without the edits", async () => {
  const outside = path.join(T.root, "outside-lines");
  const twin = [{ pin: "p", edits: FIVE.edits }];
  const once = testFile(`import fs from "node:fs";
test("finds no line of an earlier run", () => {
  const seen = fs.existsSync(${JSON.stringify(outside)}) ? fs.readFileSync(${JSON.stringify(outside)}, "utf8") : "";
  fs.appendFileSync(${JSON.stringify(outside)}, "a line\\n");
  assert.equal(seen, "");
});`);
  const unrepeatable = (await runOnLane({ "src/value.mjs": VALUE(4), "test/value.test.mjs": once }, twin)).rows.p;
  assert.equal(unrepeatable.outcome, "unchecked");
  assert.match(unrepeatable.reason, /does not pass again without the wrong answer/);
  assert.equal(logText(outside), "a line\n".repeat(3), "the control, the patched and the third run each reached the test");

  const printing = testFile('test("gives 4", () => { console.log(`value=${four()}`); assert.equal(four(), 4); });');
  const repeatable = (await runOnLane({ "src/value.mjs": VALUE(4), "test/value.test.mjs": printing }, twin)).rows.p;
  assert.equal(repeatable.outcome, "rejected", repeatable.reason);
  assert.match(logText(repeatable.log), /value=5/);
  assert.match(logText(repeatable.confirm_log), /value=4/);
});

const nodeTwin = (cmd = CHECK) => [{ pin: "p", cmd, edits: FIVE.edits }];

test("P-3.3 a Node test that passed without the edits and fails with them rejects the twin, and is named", async () => {
  const { rows } = await runOnLane({ "src/value.mjs": VALUE(4), "test/value.test.mjs": STRONG }, nodeTwin());
  assert.equal(rows.p.outcome, "rejected", rows.p.reason);
  assert.equal(rows.p.failed_tests.length, 1);
  assert.match(rows.p.failed_tests[0], /gives 4$/);
});

test("P-3.3 a check judged against its baseline accepts the twin when only the old failure is left", async () => {
  const oldFailure = testFile('test("gives 3", () => assert.equal(3, 4));', 'test("is a number", () => assert.equal(typeof four(), "number"));');
  const files = { "src/value.mjs": VALUE(4), "test/value.test.mjs": oldFailure };
  const measured = await runOnLane(files, nodeTwin());
  assert.match(measured.rows.p.reason, /^the check does not pass without the wrong answer/);
  const checks = [{ ac: "AC-3", cmd: CHECK, check_kind: "behavioral_test", delta_of: 0, baseline_sigs: failureSignatures(measured.rows.p.control_log) }];
  const { rows } = await runOnLane(files, nodeTwin(), { checks });
  assert.equal(rows.p.outcome, "accepted", rows.p.reason);
});

test("P-3.3 a Node test that did not pass without the edits proves nothing when it fails with them", async () => {
  const files = {
    "src/value.mjs": VALUE(4),
    "test/suite.test.mjs": testFile(`import { describe } from "node:test";
describe("first", () => { test("gives 4", { skip: four() === 4 }, () => assert.equal(four(), 4)); });
describe("second", () => { test("gives 4", () => {}); });`),
    "test/skips.test.mjs": testFile('test("gives 4", { skip: four() === 4 }, () => assert.equal(four(), 4));'),
    "test/passes.test.mjs": testFile('test("gives 4", () => {});'),
    "test/a.test.mjs": testFile('if (four() === 4) test("gives 4", () => assert.equal(four(), 4));'),
    "test/b.test.mjs": testFile('if (four() !== 4) test("gives 4", () => assert.equal(four(), 4));'),
  };
  const twins = [
    { pin: "other-suite", cmd: "node --test test/suite.test.mjs" },
    { pin: "other-file", cmd: "node --test test/skips.test.mjs test/passes.test.mjs" },
    { pin: "moved", cmd: "node --test test/a.test.mjs test/b.test.mjs" },
  ].map((twin) => ({ ...twin, edits: FIVE.edits }));
  const { rows } = await runOnLane(files, twins);
  for (const row of Object.values(rows)) {
    assert.equal(row.outcome, "unchecked", `${row.pin}: ${row.reason}`);
    assert.match(row.reason, /the failed test is new, skipped or unclear in the control run/, row.pin);
  }
});

const SHARED_CASE = 'const reusableCase = () => test("gives 4", () => assert.equal(four(), 4));';
const inSuites = (...lines) => testFile('import { describe } from "node:test";', SHARED_CASE, ...lines);

test("P-3.3 a test that a shared helper registers in two suites is not taken for the one that passed in the other suite", async () => {
  const files = {
    "src/value.mjs": VALUE(4),
    "test/skipped.test.mjs": inSuites('describe("first", { skip: four() === 4 }, reusableCase);', 'describe("second", { skip: four() !== 4 }, reusableCase);'),
    "test/registered.test.mjs": inSuites('if (four() !== 4) describe("first", reusableCase);', 'if (four() === 4) describe("second", reusableCase);'),
    "test/nested.test.mjs": inSuites("const inner = () => describe(\"inner\", reusableCase);",
      'describe("first", { skip: four() === 4 }, inner);', 'describe("second", { skip: four() !== 4 }, inner);'),
    "test/parents.test.mjs": inSuites('const step = (t) => t.test("gives 4", () => assert.equal(four(), 4));',
      'test("first", { skip: four() === 4 }, step);', 'test("second", { skip: four() !== 4 }, step);'),
    "test/same-name.test.mjs": inSuites('for (const right of [true, false]) describe("same", { skip: (four() === 4) !== right }, reusableCase);'),
  };
  const pins = ["skipped", "registered", "nested", "parents", "same-name"];
  const { rows } = await runOnLane(files, pins.map((pin) => ({ pin, cmd: `node --test test/${pin}.test.mjs`, edits: FIVE.edits })));
  for (const pin of pins) {
    assert.equal(rows[pin].outcome, "unchecked", `${pin}: ${rows[pin].reason}`);
    assert.match(rows[pin].reason, /the failed test is new, skipped or unclear in the control run/, pin);
  }
});

test("P-3.3 a test in a suite that passed without the edits and fails with them rejects the twin, and is named with its suite", async () => {
  const suites = inSuites('describe("first", reusableCase);', 'describe("second", () => { test("is a number", () => assert.equal(typeof four(), "number")); });');
  const { rows } = await runOnLane({ "src/value.mjs": VALUE(4), "test/value.test.mjs": suites }, nodeTwin());
  assert.equal(rows.p.outcome, "rejected", rows.p.reason);
  assert.equal(rows.p.failed_tests.length, 1);
  assert.match(rows.p.failed_tests[0], /first .*gives 4$/);
});

test("P-3.3 a test that a helper file registers in two test files has two names", () => {
  const line = (entry_file) => ({ file: "helper.mjs", line: 1, column: 1, title: "gives 4", entry_file, suites: [], result: "passed" });
  const report = [line("a.test.mjs"), line("b.test.mjs"), { end: true, file_failures: 0 }].map((entry) => `${JSON.stringify(entry)}\n`).join("");
  assert.equal(new Set(readTestLines(report).tests.map(({ name }) => name)).size, 2);
});

const NO_ISOLATION = Number(process.versions.node.split(".")[0]) < 24 ? "--experimental-test-isolation=none" : "--test-isolation=none";
const registersWhen = (label, value) => testFile('import { sharedCase } from "./shared.mjs";', `test("${label} loads", () => {});`, `if (four() === ${value}) sharedCase();`);
const SHARED_FILES = {
  "src/value.mjs": VALUE(4),
  "test/a.test.mjs": registersWhen("A", 4),
  "test/b.test.mjs": registersWhen("B", 5),
  "test/shared.mjs": `import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { four } from "../src/value.mjs";
export const sharedCase = () => describe("value suite", () => test("gives 4", () => assert.equal(four(), 4)));
`,
};

test("P-3.3 shared entry files without isolation cannot borrow a control pass", async () => {
  const { rows } = await runOnLane(SHARED_FILES, nodeTwin(`node --test ${NO_ISOLATION} test/a.test.mjs test/b.test.mjs`));
  assert.equal(rows.p.outcome, "unchecked", rows.p.reason);
  assert.match(rows.p.reason, /the report does not say which test file ran the failed test: test\/shared\.mjs:4:.*gives 4$/);
  assert.deepEqual(rows.p.failed_tests, []);
});

test("P-3.3 shared entry files with default isolation cannot borrow a control pass", async () => {
  const { rows } = await runOnLane(SHARED_FILES, nodeTwin("node --test test/a.test.mjs test/b.test.mjs"));
  assert.equal(rows.p.outcome, "unchecked", rows.p.reason);
});

test("P-3.3 a failure that is also there without the edits does not accept the twin when its test file is unknown", async () => {
  const cmd = `node --test ${NO_ISOLATION} test/value.test.mjs test/other.test.mjs`;
  const files = { "src/value.mjs": VALUE(4), "test/other.test.mjs": testFile(),"test/value.test.mjs": testFile('test("gives 3", () => assert.equal(3, 4));') };
  const measured = await runOnLane(files, nodeTwin(cmd));
  const checks = [{ ac: "AC-3", cmd, check_kind: "behavioral_test", delta_of: 0, baseline_sigs: failureSignatures(measured.rows.p.control_log) }];
  const { rows } = await runOnLane(files, nodeTwin(cmd), { checks });
  assert.equal(rows.p.outcome, "unchecked", rows.p.reason);
  assert.match(rows.p.reason, /does not say which test file ran the failed test: .*gives 3$/);
});

test("P-3.3 a test file that Node runs without its test runner rejects the twin, and is named", async () => {
  const { rows } = await runOnLane({ "src/value.mjs": VALUE(4), "test/value.test.mjs": STRONG }, nodeTwin("node test/value.test.mjs"));
  assert.equal(rows.p.outcome, "rejected", rows.p.reason);
  assert.match(rows.p.failed_tests[0], /^test\/value\.test\.mjs:\d+:\d+ gives 4$/);
});

let reporters = 0;
/** What readTestLines reads from the report of a Node process started with `execArgv` and the arguments `named` that sends these events. */
async function readEvents(events, { execArgv, named }) {
  const dir = path.join(T.root, `reporter-${++reporters}`);
  const { files } = nodeReportFlags(dir, "", (file) => pathToFileURL(file).href, path.join, undefined, { testLines: true });
  for (const { path: file, source } of files) write(file, source);
  const own = { execArgv: process.execArgv, argv: process.argv };
  let reporter;
  try {
    process.execArgv = execArgv;
    process.argv = [process.execPath, ...named];
    reporter = (await import(pathToFileURL(files[0].path).href)).default;
  } finally {
    process.execArgv = own.execArgv;
    process.argv = own.argv;
  }
  let text = "";
  for await (const line of reporter(events)) text += line;
  return readTestLines(text).tests;
}
const announced = (file, name = path.relative(process.cwd(), file)) => ({ type: "test:enqueue", data: { nesting: 0, name, file, line: 1, column: 1, type: "test" } });
const passed = (file, entryFile) => ["test:start", "test:pass"]
  .map((type) => ({ type, data: { nesting: 0, name: "gives 4", file, line: 4, column: 9, entryFile, details: {} } }));
const A = "/repo/a.test.mjs";
const B = "/repo/b.test.mjs";
const HELPER = "/repo/helper.mjs";
const IN_A = { name: "/repo/a.test.mjs:4:9 gives 4", result: "passed" };
const HELPER_IN_A = { name: "/repo/helper.mjs:4:9 /repo/a.test.mjs > gives 4", result: "passed" };
const HELPER_UNKNOWN = { name: "/repo/helper.mjs:4:9 gives 4", result: "passed", unknown_entry: true };
const HELPER_IN_B = { name: "/repo/helper.mjs:4:9 /repo/b.test.mjs > gives 4", result: "passed" };
const IN_A_UNKNOWN = { ...IN_A, unknown_entry: true };
const summary = (file, tests, suites = 0) => ({ type: "test:summary", data: { file, counts: { tests, suites } } });
const fileEntry = (file, exitCode) => ({ type: exitCode ? "test:fail" : "test:pass", data: { nesting: 0, name: file, file, line: 1, column: 1,
  details: exitCode ? { error: Object.assign(new Error("test failed"), { code: "ERR_TEST_FAILURE", failureType: "testCodeFailure", exitCode }) } : {} } });

test("P-3.3 the test file that ran a test is read from what Node 22 and Node 24 say of it", async () => {
  const runner = { execArgv: ["--test"], named: [A, B] };
  for (const only of [announced(A), announced(A, A)])
    assert.deepEqual(await readEvents([only, ...passed(A), ...passed(HELPER)], runner), [IN_A, HELPER_IN_A], `Node 22, one file: ${only.data.name}`);
  const two = [announced(A), announced(B)];
  assert.deepEqual(await readEvents([...two, ...passed(A), ...passed(HELPER)], runner), [IN_A_UNKNOWN, HELPER_UNKNOWN], "Node 22 before 22.12, two files");
  assert.deepEqual(await readEvents([...two, ...passed(A), ...passed(HELPER), summary(A, 2), ...passed(HELPER), summary(B, 1), summary(undefined, 3)], runner),
    [IN_A, HELPER_IN_A, HELPER_IN_B], "Node 22, two files");
  assert.deepEqual(await readEvents([announced(A), announced(B), ...passed(A, A), ...passed(HELPER, A)], runner), [IN_A, HELPER_IN_A], "Node 24");
});

test("P-3.3 a file's closing summary on Node 22 speaks for the results before it only when they are all its own", async () => {
  const runner = { execArgv: ["--test"], named: [A, B] };
  const readTwo = (...events) => readEvents([announced(A), announced(B), ...events], runner);
  assert.deepEqual(await readTwo(...passed(A), ...passed(HELPER), summary(B, 1)), [IN_A_UNKNOWN, HELPER_UNKNOWN], "the first file ended early with exit 0");
  assert.deepEqual(await readTwo(...passed(A), fileEntry(A, 3), ...passed(HELPER), summary(B, 1)), [IN_A_UNKNOWN, HELPER_IN_B], "the first file ended early with exit 3");
  assert.deepEqual(await readTwo(fileEntry(A, 1), ...passed(HELPER), summary(B, 1)), [HELPER_IN_B], "the first file did not load");
  assert.deepEqual(await readTwo(fileEntry(A), ...passed(HELPER), summary(B, 1)), [HELPER_IN_B], "the first file registered no test");
  assert.deepEqual(await readTwo(...passed(HELPER), summary(A, 1), ...passed(HELPER)), [HELPER_IN_A, HELPER_UNKNOWN], "the last file ended early");
  assert.deepEqual(await readTwo(...passed(HELPER), { type: "test:summary", data: { file: A } }), [HELPER_UNKNOWN], "a summary without counts");
});

test("P-3.3 a check over two ordinary test files rejects the twin, and names the test of the file that failed", async () => {
  const slow = testFile('test("waits", () => new Promise((done) => setTimeout(done, 500)));');
  const { rows } = await runOnLane({ "src/value.mjs": VALUE(4), "test/slow.test.mjs": slow, "test/value.test.mjs": STRONG },
    nodeTwin("node --test test/slow.test.mjs test/value.test.mjs"));
  assert.equal(rows.p.outcome, "rejected", rows.p.reason);
  assert.equal(rows.p.failed_tests.length, 1);
  assert.match(rows.p.failed_tests[0], /^test\/value\.test\.mjs:\d+:\d+ gives 4$/);
});

test("P-3.3 a Node test without a stated place is not identified", async () => {
  const nowhere = ["test:start", "test:pass"].map((type) => ({ type, data: { nesting: 0, name: "gives 4", details: {} } }));
  const [unplaced] = await readEvents(nowhere, { execArgv: [], named: [A] });
  assert.equal(unplaced.unidentified, true);
});

test("P-3.3 without isolation the test file that ran a test is known only when the command names one file", async () => {
  const events = [...passed(A), ...passed(HELPER)];
  const unknown = [{ ...IN_A, unknown_entry: true }, HELPER_UNKNOWN];
  const only = path.join(fs.realpathSync(T.root), "only.test.mjs");
  const pattern = path.join(path.dirname(only), "[a].test.mjs");
  for (const file of [only, pattern]) write(file, STRONG);
  const inOnly = [A, HELPER].map((file) => ({ name: `${file}:4:9 ${only} > gives 4`, result: "passed" }));
  for (const execArgv of [["--test", NO_ISOLATION], ["--experimental-config-file=node.json"], ["--experimental-default-config-file"]]) {
    for (const named of [[], [A, B], [only, B], [path.dirname(only)], [pattern], [A]])
      assert.deepEqual(await readEvents(events, { execArgv, named }), unknown, [...execArgv, ...named].join(" "));
    assert.deepEqual(await readEvents(events, { execArgv, named: [only] }), inOnly, `${execArgv.join(" ")} with one file`);
  }
  assert.deepEqual(await readEvents(events, { execArgv: [], named: [A, "an argument"] }), [IN_A, HELPER_IN_A], "run directly");
});

const FAILED = '<failure message="expected 5 to be 4">AssertionError</failure>';
const SKIPPED = "<skipped/>";
const OK = ["ok", ""];
// Per test file, the testcases [name, child] a stand-in runner reports for the right answer and for the wrong one.
const REPORTS = {
  "value.test": [[["gives 4", ""], OK], [["gives 4", FAILED], OK]],
  "new.test": [[OK], [["gives 4", FAILED], OK]],
  "skipped.test": [[["gives 4", SKIPPED], OK], [["gives 4", FAILED], OK]],
  "twice.test": [[["gives 4", ""], ["gives 4", SKIPPED]], [["gives 4", FAILED], ["gives 4", SKIPPED]]],
  "more.test": [[["gives 4", ""], OK], [["gives 4", ""], ["gives 4", FAILED], OK]],
};
const SUMMARY = {
  vitest: " Test Files  1 passed (1)\n      Tests  2 passed (2)\n",
  phpunit: "OK (2 tests, 2 assertions)\n",
  php: "  Tests:    2 passed (2 assertions)\n",
  pytest: "===== 2 passed in 0.01s =====\n",
};
const standIn = (summary) => `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const reports = ${JSON.stringify(REPORTS)};
const [right, wrong] = reports[Object.keys(reports).find((name) => args.some((arg) => arg.includes(name))) ?? "value.test"];
const cases = fs.readFileSync("src/answer.txt", "utf8").trim() === "4" ? right : wrong;
const joined = args.map((arg) => /^--(?:outputFile\\.junit|junitxml)=(.+)$/.exec(arg)?.[1]).find(Boolean);
const file = joined ?? args[args.indexOf("--log-junit") + 1];
const xml = cases.map(([name, child]) => \`<testcase classname="suite" name="\${name}">\${child}</testcase>\`).join("");
fs.writeFileSync(file, \`<testsuites><testsuite name="s">\${xml}</testsuite></testsuites>\`);
const failed = xml.includes("<failure");
process.stdout.write(failed ? "1 failed\\n" : ${JSON.stringify(summary)});
process.exitCode = failed ? 1 : 0;
`;
function installRunners() {
  const programs = path.join(T.root, "programs");
  const byProgram = { vitest: SUMMARY.vitest, npx: SUMMARY.vitest, encore: SUMMARY.vitest, phpunit: SUMMARY.phpunit, php: SUMMARY.php, pytest: SUMMARY.pytest };
  for (const [name, summary] of Object.entries(byProgram)) {
    write(path.join(programs, name), standIn(summary));
    fs.chmodSync(path.join(programs, name), 0o755);
  }
  return [`mkdir -p vendor/bin && cp ${programs}/phpunit vendor/bin/phpunit`];
}
const RUNNERS = ["vitest run", "npx vitest run", "encore test", "vendor/bin/phpunit", "php artisan test", "pytest"];
const ANSWER = [{ file: "src/answer.txt", before: "4", after: "5" }];

test("P-3.3 a test that passed in a runner's JUnit file and fails with the edits rejects the twin, for every runner", async () => {
  const cmds = ["vitest run value.test.ts", "npx vitest run value.test.ts", "encore test value.test.ts", "vendor/bin/phpunit", "php artisan test", "pytest"];
  const { rows } = await runOnLane({ "src/answer.txt": "4\n" }, cmds.map((cmd, i) => ({ pin: `r${i}`, cmd, edits: ANSWER })),
    { setup: installRunners() });
  for (const [i, cmd] of cmds.entries()) {
    assert.equal(rows[`r${i}`].outcome, "rejected", `${cmd}: ${rows[`r${i}`].reason}`);
    assert.equal(rows[`r${i}`].failed_tests.length, 1, cmd);
    assert.match(rows[`r${i}`].failed_tests[0], /gives 4/, cmd);
  }
});

test("P-3.3 a failed name that is new, skipped or unclear in the control's JUnit file proves nothing, for every runner", async () => {
  const cases = ["new", "skipped", "twice", "more"];
  const twins = RUNNERS.flatMap((cmd, i) => cases.map((name) => ({ pin: `r${i}-${name}`, cmd: `${cmd} ${name}.test`, edits: ANSWER })));
  const { rows } = await runOnLane({ "src/answer.txt": "4\n" }, twins, { setup: installRunners() });
  assert.equal(Object.keys(rows).length, 24);
  for (const { pin, cmd } of twins) {
    assert.equal(rows[pin].outcome, "unchecked", `${cmd}: ${rows[pin].reason}`);
    assert.match(rows[pin].reason, /new, skipped or unclear in the control run: .*gives 4/, cmd);
  }
});

const NAMELESS = {
  "no name": 'classname="Payments"',
  "no name in a file": 'file="test/payments.test.ts" classname="Payments"',
  "blank name": 'classname="Payments" name=" "',
};
const junitOf = (...cases) => `<testsuite>${cases.map(([attributes, child]) => `<testcase ${attributes}>${child}</testcase>`).join("")}</testsuite>`;

test("P-3.3 a JUnit case without a name is kept and marked as not identified", () => {
  const notLoaded = `<failure message="Cannot find module 'x'"/>`;
  for (const [label, attributes] of Object.entries(NAMELESS)) {
    for (const [child, result] of [["", "passed"], [FAILED, "failed"], [notLoaded, "error"]]) {
      const cases = readJUnit(junitOf([attributes, child]));
      assert.deepEqual(cases.map((c) => [c.result, c.unidentified, c.file_failure]), [[result, true, undefined]], `${label}: ${result}`);
    }
  }
});

/** Installs a `phpunit` that writes, for `phpunit <pin>`, the pin's first report for the right answer and its second for the wrong one. */
function installReports(reports) {
  const program = path.join(T.root, "programs", "phpunit");
  write(program, `#!${process.execPath}
const fs = require("node:fs");
const [pin, , file] = process.argv.slice(2);
const xml = ${JSON.stringify(reports)}[pin][fs.readFileSync("src/answer.txt", "utf8").trim() === "4" ? 0 : 1];
fs.writeFileSync(file, xml);
process.stdout.write(xml.includes("<failure") ? "1 failed\\n" : ${JSON.stringify(SUMMARY.phpunit)});
process.exitCode = xml.includes("<failure") ? 1 : 0;
`);
  fs.chmodSync(program, 0o755);
}

test("P-3.3 a JUnit case without a name earns neither rejected nor accepted", async () => {
  const named = 'classname="Payments" name="loads"';
  const twins = Object.entries(NAMELESS).flatMap(([label, attributes], i) => [
    { label: `${label}, fails`, right: [[named, ""], [attributes, ""]], wrong: [[named, ""], [attributes, FAILED]], reason: /report does not say which test failed/ },
    { label: `${label}, passes`, right: [[named, ""]], wrong: [[attributes, ""]], reason: /report does not say which test ran/ },
  ].map((twin, k) => ({ ...twin, pin: `u${i}-${k}` })));
  const reports = Object.fromEntries(twins.map(({ pin, right, wrong }) => [pin, [junitOf(...right), junitOf(...wrong)]]));
  installReports(reports);
  const { rows } = await runOnLane({ "src/answer.txt": "4\n" }, twins.map(({ pin }) => ({ pin, cmd: `phpunit ${pin}`, edits: ANSWER })));
  for (const { pin, label, reason } of twins) {
    assert.equal(rows[pin].outcome, "unchecked", `${label}: ${rows[pin].reason}`);
    assert.match(rows[pin].reason, reason, label);
  }
});

const suite = (attributes, ...children) => `<testsuite ${attributes}>${children.join("")}</testsuite>`;
const report = (...children) => `<testsuites name="all">${children.join("")}</testsuites>`;
const LOADS = '<testcase classname="Currency" name="loads"/>';
const givesFour = (child) => `<testcase classname="Currency" name="gives 4">${child}</testcase>`;

async function judgeReports(layouts) {
  const twins = Object.entries(layouts).map(([label, layout], i) => ({ label, pin: `s${i}`, ...layout }));
  installReports(Object.fromEntries(twins.map(({ pin, right, wrong }) => [pin, [right, wrong]])));
  const { rows } = await runOnLane({ "src/answer.txt": "4\n" }, twins.map(({ pin }) => ({ pin, cmd: `phpunit ${pin}`, edits: ANSWER })));
  return twins.map(({ label, pin }) => ({ label, ...rows[pin] }));
}
function assertUnclear(rows) {
  for (const { label, outcome, reason, failed_tests } of rows) {
    assert.equal(outcome, "unchecked", `${label}: ${reason}`);
    assert.match(reason, /new, skipped or unclear in the control run: .*gives 4/, label);
    assert.deepEqual(failed_tests, [], label);
  }
}

test("P-3.3 a JUnit failure cannot borrow a control pass from a sibling or nested suite in another place", async () => {
  const movedBetween = (first, second, inner = (child) => child) =>
    ({ right: report(suite(first, inner(givesFour("")))), wrong: report(suite(second, inner(givesFour(FAILED)))) });
  assertUnclear(await judgeReports({
    siblings: movedBetween('name="primary.test.ts"', 'name="fallback.test.ts"'),
    nested: movedBetween('name="primary"', 'name="fallback"', (child) => suite('name="shared"', child)),
    "another file": movedBetween('name="s" file="a.php"', 'name="s" file="b.php"'),
    "another package": movedBetween('name="s" package="a"', 'name="s" package="b"'),
    "both suites in both runs": {
      right: report(suite('name="a"', givesFour("")), suite('name="b"', LOADS)),
      wrong: report(suite('name="a"', LOADS), suite('name="b"', givesFour(FAILED))),
    },
    "a nested suite without a name": { right: report(suite('name="a"', suite("", givesFour("")))), wrong: report(suite('name="a"', givesFour(FAILED))) },
  }));
});

test("P-3.3 a JUnit failure in one of two sibling suites with the same name is unclear", async () => {
  const twoOf = (attributes, inner = (child) => child) => [
    [suite(attributes, inner(givesFour(""))), suite(attributes, LOADS)],
    [suite(attributes, LOADS), suite(attributes, inner(givesFour(FAILED)))],
  ];
  const inBoth = ([right, wrong], around = report) => ({ right: around(...right), wrong: around(...wrong) });
  assertUnclear(await judgeReports({
    "same name": inBoth(twoOf('name="same"')),
    "no name": inBoth(twoOf("")),
    "inside another suite": inBoth(twoOf('name="same"'), (...children) => report(suite('name="outer"', ...children))),
    "around the suite of the test": inBoth(twoOf('name="same"', (child) => suite('name="inner"', child))),
  }));
});

test("P-3.3 a JUnit test that passed in the same suite rejects the twin, and is named with its suites", async () => {
  const run = (changing, child) => report(
    suite(`name="outer" ${changing}`, suite('name="shared"', givesFour(child))),
    suite('name="other"', suite('name="shared"', givesFour(""))));
  const rows = await judgeReports({
    nested: { right: run('id="1" timestamp="t1" hostname="h1" time="0.1"', ""), wrong: run('id="2" timestamp="t2" hostname="h2" time="0.2"', FAILED) },
    "one suite without a name": { right: report(suite("", givesFour(""))), wrong: report(suite("", givesFour(FAILED))) },
  });
  for (const { label, outcome, reason } of rows) assert.equal(outcome, "rejected", `${label}: ${reason}`);
  assert.equal(rows[0].failed_tests.length, 1);
  assert.match(rows[0].failed_tests[0], /outer.*shared.*Currency \| gives 4$/);
});

test("P-3.3 only a root suite without attributes is left out of a JUnit name", () => {
  const T_CASE = '<testcase name="t"/>';
  assert.deepEqual(readJUnit(suite("", suite('name="a"', T_CASE))), [{ name: '{"name":"a"} > t', result: "passed" }]);
  assert.deepEqual(readJUnit(suite("", suite("", T_CASE))), [{ name: "{} > t", result: "passed" }]);
  const repeated = { name: "{} > t", result: "passed", unclear_suite: true };
  assert.deepEqual(readJUnit(report(suite("", T_CASE), suite("", T_CASE))), [repeated, repeated]);
});

test("P-3.3 JUnit cases that a report puts in different places have different names", () => {
  const T_CASE = '<testcase name="t"/>';
  const places = {
    "a suite's name": suite('name="a"', T_CASE),
    "a suite's file": suite('file="a"', T_CASE),
    "a suite's package": suite('package="a"', T_CASE),
    "two suites": suite('name="a"', suite('name="b"', T_CASE)),
    "one suite named like two": suite('name="a &gt; b"', T_CASE),
    "a case named like a suite and a case": '<a><testcase name="a &gt; t"/></a>',
    "a case's class": '<a><testcase classname="a" name="t"/></a>',
    "a case's file": '<a><testcase file="a" name="t"/></a>',
    "a case named like a class and a case": '<a><testcase name="a | t"/></a>',
    "a bar in the class": '<a><testcase classname="a | b" name="t"/></a>',
    "a bar in the name": '<a><testcase classname="a" name="b | t"/></a>',
  };
  const labels = new Map();
  for (const [label, xml] of Object.entries(places)) {
    const [{ name, unclear_suite }] = readJUnit(xml);
    assert.equal(labels.get(name), undefined, `${label}: ${name}`);
    assert.equal(unclear_suite, undefined, label);
    labels.set(name, label);
  }
});
