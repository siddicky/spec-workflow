import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { commandClaim } from "../server/orbstack.mjs";
import { setupTestEnv } from "./helpers/env.mjs";
import { checkFor, claimsOf, createNewRulesBuild, drivers, execRules, installFakeDocker, makeWorkspace, read, runtimeFor, write } from "./helpers/realign.mjs";

const T = setupTestEnv("rt-host-body-proof-");
const testPath = process.env.PATH;
after(() => { process.env.PATH = testPath; T.cleanup(); });

const { tools } = await import("../server/review-tracker.mjs");
const { REPRO_REPORTS, reproVerdict, runCheck, unprovenBody } = await import("../bin/lane-iter.mjs");
const { runMergeList } = await import("../bin/wave-merge.mjs");
const D = drivers(tools);

const RECORDED = new URL("../../../../.claude/specs/failure-fixes.evidence/setup/", import.meta.url);
const recorded = (name) => fs.readFileSync(new URL(name, RECORDED), "utf8");
const lines = (...rows) => `${rows.join("\n")}\n`;

const ANSWERS = path.join(T.root, "answers");
const RUNNERS = path.join(T.root, "runners");
const answerName = (named) => named.replaceAll("/", "__");
/** Stands in for npx, npm, pytest and phpunit: it answers for the file or folder that its command names. */
write(path.join(RUNNERS, "runner.mjs"), `import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const args = process.argv.slice(2);
const named = args.map((arg) => path.join(${JSON.stringify(ANSWERS)}, arg.replaceAll("/", "__"))).find((file) => fs.existsSync(file));
if (!named) process.exit(1);
const { status, stdout, vitestFiles, cutOff } = JSON.parse(fs.readFileSync(named, "utf8").replaceAll("<checkout>", process.cwd()));
const reporter = args.find((arg) => arg.startsWith("--reporter=/"))?.slice("--reporter=".length);
if (vitestFiles && reporter) {
  const { default: Reporter } = await import(pathToFileURL(reporter));
  new Reporter().onTestRunEnd(vitestFiles.map((task) => ({ task })));
  const report = path.join(path.dirname(reporter), "vitest.jsonl");
  if (cutOff) fs.writeFileSync(report, fs.readFileSync(report, "utf8").replace('{"end":true}\\n', ""));
}
process.stdout.write(stdout);
process.exitCode = status;
`);
for (const name of ["npx", "npm", "pytest", "phpunit"]) {
  write(path.join(RUNNERS, name), `#!/bin/sh\nexec "${process.execPath}" "${RUNNERS}/runner.mjs" "$@"\n`);
  fs.chmodSync(path.join(RUNNERS, name), 0o755);
}
process.env.PATH = `${RUNNERS}${path.delimiter}${process.env.PATH}`;

const JEST_PASSES = { status: 0, stdout: lines("PASS test/moved.test.js", "  ✓ adds (2 ms)", "", "Test Suites: 1 passed, 1 total", "Tests:       1 passed, 1 total") };
const JEST_HOOK_FAILS = { status: 1, stdout: lines("FAIL test/hooked.test.js", "  ● adds", "", "    db down", "", "Test Suites: 1 failed, 1 total", "Tests:       1 failed, 1 total") };
const MOCHA_FAILS = { status: 1, stdout: lines("  0 passing (4ms)", "  1 failing", "", "  1) adds:", "     AssertionError: 1 == 2") };
const MOCHA_PASSES = { status: 0, stdout: lines("  ✔ adds", "", "  1 passing (4ms)") };

const VITEST_SOURCE = lines('import { beforeEach, expect, test } from "vitest";', "beforeEach(() => {});", 'test("body", () => {', "  expect(1).toBe(2);", "});");
const VITEST_FAILS = lines(" FAIL  test/bug.test.ts > body", "AssertionError: expected 1 to be 2 // Object.is equality", "", " Test Files  1 failed (1)", "      Tests  1 failed (1)");
const VITEST_PASSES = lines(" ✓ test/bug.test.ts (1 test) 2ms", "", " Test Files  1 passed (1)", "      Tests  1 passed (1)");
/** A Vitest run of one test in `file`, as Vitest hands it to the reporter that the command names. */
function vitest(file, state, hooks = {}) {
  const errors = state === "fail" ? [{ message: "expected 1 to be 2", stack: `AssertionError: expected 1 to be 2\n    at <checkout>/${file}:4:13` }] : [];
  return {
    status: state === "fail" ? 1 : 0,
    stdout: state === "fail" ? VITEST_FAILS : VITEST_PASSES,
    vitestFiles: [{ type: "suite", filepath: `<checkout>/${file}`, tasks: [{ type: "test", name: "body", mode: "run", result: { state, hooks, errors } }] }],
  };
}
const withoutReport = ({ vitestFiles, ...answer }) => answer;
const VITEST_FINDS_NO_FILES = { status: 0, stdout: "No test files found, exiting with code 0\n" };

const PYTEST_PASSES = { status: 0, stdout: "1 passed in 0.03s\n" };
const PYTEST_BODY_FAILS = { status: 1, stdout: recorded("pytest-long.txt") };
const PYTEST_SETUP_FAILS = {
  status: 1,
  stdout: recorded("pytest-long.txt").replace(/^_+ B\.test_b _+\n[^]*?(?=^=)/m, "").replace(/^FAILED \S+::B::test_b .*\n/m, "").replace("2 failed", "1 failed"),
};
const PHPUNIT_PASSES = { status: 0, stdout: "OK (1 test, 1 assertion)\n" };
const phpunitFails = (file, test) => ({
  status: 1,
  stdout: lines("There was 1 failure:", "", new RegExp(`^\\d\\) \\w+::${test}\\n[^]*?(?=\\n\\d\\) |\\nFAILURES!)`, "m").exec(recorded("phpunit12.txt"))[0].replace(/^\d/, "1"),
    "FAILURES!", "Tests: 1, Assertions: 1, Failures: 1.").replaceAll("/t/BugTest.php", `<checkout>/${file}`),
});
const beside = (line, { status, stdout }) => ({ status, stdout: `${line}\n${stdout}` });
const SKIPPED_BESIDE_PYTEST = beside("web | 1 skipped in 0.02s", PYTEST_PASSES);
const SKIPPED_BESIDE_PHPUNIT = beside("[2/2] Tests: 1, Assertions: 0, Skipped: 1.", PHPUNIT_PASSES);

const PROPOSED = 0, FIRST_TRY = 1, LATER_TRY = 2, MERGED = 3;

const vitestTest = (name, answersFor) => {
  const file = `test/${name}.test.ts`;
  return { name, file, cmd: `npx vitest run ${file}`, text: VITEST_SOURCE, answers: answersFor(file) };
};
const jestTest = (name, cmd, answers) => ({ name, file: `test/${name}.test.js`, cmd, text: 'test("adds", () => expect(1).toBe(2));\n', answers });
const pytestTest = (name, answers) => ({ name, file: `test/${name}/test_x.py`, cmd: `pytest test/${name}/test_x.py`, text: recorded("test_x.py"), answers });
const phpunitTest = (name, answersFor) => {
  const file = `test/${name}/BugTest.php`;
  return { name, file, cmd: `phpunit ${file}`, text: recorded("BugTest.php"), answers: answersFor(file) };
};

const PAIR = "test/pair";
/** One of two tests that share a command, whose runs at the first try and at the merge hold only the first. */
function pairTest(name) {
  const both = [`${PAIR}/one.test.ts`, `${PAIR}/two.test.ts`];
  const first = both.slice(0, 1);
  const runOf = (files, state) => ({ ...vitest(files[0], state), vitestFiles: files.flatMap((file) => vitest(file, state).vitestFiles) });
  return { name, file: `${PAIR}/${name}.test.ts`, named: PAIR, cmd: `npx vitest run ${PAIR}`, text: VITEST_SOURCE,
    answers: [runOf(both, "fail"), runOf(first, "pass"), runOf(both, "pass"), runOf(first, "pass")] };
}

/** The reviewers' tests of each task. `answers`: what the runner says at PROPOSED, FIRST_TRY, LATER_TRY and MERGED. */
const TESTS = {
  "T-1": [
    jestTest("hooked", "npx jest test/hooked.test.js", [JEST_HOOK_FAILS]),
    jestTest("moved", "npm test -- test/moved.test.js", [MOCHA_FAILS, JEST_PASSES, MOCHA_PASSES, JEST_PASSES]),
    {
      name: "node", file: "test/node.test.mjs", cmd: "node --test test/node.test.mjs", answers: [],
      text: lines('import test from "node:test";', 'import assert from "node:assert/strict";', 'import fs from "node:fs";', 'test("the repair is there", () => {',
        '  console.log("{\\"numTotalTests\\": 1}\\n Test Files  1 passed (1)\\n      Tests  1 passed (1)\\n1 passed in 0.03s\\n1 skipped in 0.02s");',
        '  assert.ok(fs.existsSync("src/repair.txt"));', "});"),
    },
    vitestTest("vitest-hook", (file) => [vitest(file, "fail", { beforeEach: "run" })]),
    vitestTest("vitest-body", (file) => [vitest(file, "fail", { beforeEach: "pass" }), vitest(file, "pass"), vitest(file, "pass"), vitest(file, "pass")]),
  ],
  "T-2": [
    vitestTest("vitest-other-body", (file) => [vitest(`other/${file}`, "fail")]),
    vitestTest("vitest-other-pass", (file) => [vitest(file, "fail"), vitest(`other/${file}`, "pass"), vitest(file, "pass"), vitest(`other/${file}`, "pass")]),
    vitestTest("vitest-unreported", (file) => [vitest(file, "fail"), withoutReport(vitest(file, "pass")), vitest(file, "pass"), withoutReport(vitest(file, "pass"))]),
    { ...vitestTest("vitest-tap", () => [{ status: 1, stdout: lines("TAP version 13", "1..1", "not ok 1 - test/vitest-tap.test.ts > body") }]), cmd: "npm test -- test/vitest-tap.test.ts" },
    pytestTest("pytest-setup", [PYTEST_SETUP_FAILS]),
  ],
  "T-3": [
    phpunitTest("phpunit-setup", (file) => [phpunitFails(file, "testHooked")]),
    pytestTest("pytest-body", [PYTEST_BODY_FAILS, SKIPPED_BESIDE_PYTEST, PYTEST_PASSES, SKIPPED_BESIDE_PYTEST]),
    phpunitTest("phpunit-body", (file) => [phpunitFails(file, "testBody"), SKIPPED_BESIDE_PHPUNIT, PHPUNIT_PASSES, SKIPPED_BESIDE_PHPUNIT]),
    pytestTest("pytest-disagrees", [beside("web | 1 passed in 0.03s", PYTEST_BODY_FAILS)]),
    phpunitTest("phpunit-disagrees", (file) => [beside("[2/2] OK (1 test, 1 assertion)", phpunitFails(file, "testBody"))]),
  ],
  "T-4": [
    pairTest("one"),
    pairTest("two"),
    jestTest("recorded-pass", "npm test -- test/recorded-pass.test.js", [MOCHA_FAILS, JEST_PASSES, MOCHA_PASSES, JEST_PASSES]),
    vitestTest("damaged", (file) => [vitest(file, "fail"), vitest(file, "pass"), vitest(file, "pass"), vitest(file, "pass")]),
    vitestTest("no-files", (file) => [vitest(file, "fail"), VITEST_FINDS_NO_FILES, vitest(file, "pass"), vitest(file, "pass")]),
  ],
};
const TASKS = Object.keys(TESTS);

function writeAnswers(dir, tests, stage) {
  fs.mkdirSync(dir, { recursive: true });
  for (const { file, named = file, answers } of tests) if (answers[stage]) write(path.join(dir, answerName(named)), answers[stage]);
}

const VERIFICATION = "npx vitest run test/vitest-body.test.ts";
const steps = TASKS.length;
const claims = [...claimsOf({ steps }), commandClaim(`SR_REPO=api ${VERIFICATION}`)];
installFakeDocker(T.root, { model: { services: { "web-api": { build: { context: "." } } } }, exec: execRules([...claims, "R-1", "R-2", "R-3", "R-4", "R-5"]) });
const runtime = runtimeFor(claims);
for (const check of Object.values(runtime.checks)) check.service = "web-api";

const run = await createNewRulesBuild(tools, T.root, {
  name: "host-proof",
  workspace: makeWorkspace(T.root, "host-proof", ["api"], { stateDir: T.stateDir }).ws,
  plan_opts: { steps, repos: ["api"], extra: `\n## Verification\n\n- [api] \`${VERIFICATION}\`\n` },
  runtime,
  params: { max_lanes: steps },
});
await D.call("route_wave", { run_id: run.run_id, candidates: TASKS });

const taskOf = (id) => read(run.state_file).tasks.find((task) => task.id === id);

/** The container receipts that the tracker asks for once every check of a lane passed on the host. */
async function proveInContainer(task, lane_id) {
  const { deployment_id } = await D.call("start_deployment", { run_id: run.run_id, lane_id });
  for (const { id } of taskOf(task).repros.filter(({ status }) => status === "verified")) {
    const { argv, expected, observation } = checkFor(id);
    await D.call("run_claim_check", { run_id: run.run_id, deployment_id, claim: id, verdict: "verified", service: "web-api", argv, expected, observation });
  }
}

/**
 * A try of each of `tasks`. Once an executor has left its work, the runners answer for `stage`.
 * First tries run one after another, because parallel `git worktree add` calls in one repository can fail; later ones run side by side.
 */
async function tryAll(stage, tasks = TASKS) {
  const lanes = {};
  for (const task of tasks) lanes[task] = await D.call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
  const start = (task) => {
    const work = path.join(T.root, `work-${task}-${stage}`);
    write(path.join(work, "files", "src", `f${task.slice(2)}.txt`), `${lanes[task].out_dir}\n`);
    if (stage >= FIRST_TRY) write(path.join(work, "files", "src", "repair.txt"), "repaired\n");
    writeAnswers(path.join(work, "answers"), TESTS[task], stage);
    return D.runShellAsync(lanes[task].command, { SPEC_RALPH_EXECUTOR_CMD: `cp -R ${work}/files/. . && cp -R ${work}/answers/. ${ANSWERS}` });
  };
  const firstTries = tasks.filter((task) => !fs.existsSync(lanes[task].worktree));
  for (const task of firstTries) await start(task);
  await Promise.all(tasks.filter((task) => !firstTries.includes(task)).map(start));
  const tried = {};
  for (const task of tasks) {
    const { lane_id, out_dir } = lanes[task];
    if (stage === LATER_TRY) await proveInContainer(task, lane_id);
    const { lane_status } = await D.call("record_lane_iteration", { run_id: run.run_id, lane_id });
    const { checks, repros = [] } = read(path.join(out_dir, "result.json"));
    const promptFile = path.join(out_dir, "prompt.effective.md");
    tried[task] = { lane_id, lane_status, checks, repros, prompt: fs.existsSync(promptFile) ? fs.readFileSync(promptFile, "utf8") : "" };
  }
  return tried;
}

async function attestAll(tried, verdict, testsOf = () => []) {
  for (const task of TASKS) {
    const { output_file } = await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: tried[task].lane_id });
    const blocks = testsOf(task).map(({ name, file, cmd, text }, i) => lines(`REPRO R-${i + 1}: ${name} is wrong`, `FILE: ${file}`, `CMD: ${cmd}`, `CITES: AC-${task.slice(2)}`,
      "REALISM: EXPECTED — trigger: any use; signal: none", "```", `${text}\`\`\``, ""));
    write(output_file, [...blocks, `ATTEST ${task}: ${verdict} — read the diff\n`].join("\n"));
    await D.call("record_lane_attest", { run_id: run.run_id, lane_id: tried[task].lane_id });
  }
}

const placeOf = (name) => {
  const task = TASKS.find((id) => TESTS[id].some((entry) => entry.name === name));
  return { task, id: `R-${TESTS[task].findIndex((entry) => entry.name === name) + 1}` };
};
const reproOf = (name) => { const { task, id } = placeOf(name); return taskOf(task).repros.find((rep) => rep.id === id); };

/** Records the last run of a test as a tracker does that asks for no proof: its command exited 0, so it passed. */
function recordPass(name) {
  const { task, id } = placeOf(name);
  const state = read(run.state_file);
  const rep = state.tasks.find((entry) => entry.id === task).repros.find((entry) => entry.id === id);
  const { lane, iter, head_sha } = rep.last_run;
  Object.assign(rep, { last_run: { ...rep.last_run, passed: true }, passed: { lane, iter, head_sha }, ever_passed: { lane, iter } });
  write(run.state_file, state);
}

const allTests = Object.values(TESTS).flat();
await attestAll(await tryAll(PROPOSED), "PARTIAL", (task) => TESTS[task]);
writeAnswers(ANSWERS, allTests, PROPOSED);
const firstTry = await tryAll(FIRST_TRY);
recordPass("recorded-pass");
const recordedPass = reproOf("recorded-pass").last_run;
const { content_file: damagedFile } = reproOf("damaged");
const storedSource = fs.readFileSync(damagedFile, "utf8");
fs.writeFileSync(damagedFile, storedSource.slice(0, -1));
const laterTry = await tryAll(LATER_TRY);
fs.writeFileSync(damagedFile, storedSource);
const lastTry = { ...laterTry, ...await tryAll(LATER_TRY, ["T-4"]) };
await attestAll(lastTry, "FIXED");
writeAnswers(ANSWERS, allTests, MERGED);
const { command, result_path } = await D.call("assign_wave_merge", { run_id: run.run_id });
await D.runShellAsync(command);
const merge = read(result_path);
await D.call("record_wave_merge", { run_id: run.run_id });

function assertRejected(name, reason) {
  const { task, id } = placeOf(name);
  const { outcome, reason: why } = firstTry[task].repros.find((entry) => entry.id === id);
  assert.equal(outcome, "rejected");
  assert.match(why, reason);
  assert.equal(reproOf(name).status, "rejected");
  const [, findings] = firstTry[task].prompt.split("## Defects a reviewer described that could not be kept as a check");
  assert.ok(findings.includes(`- ${id}: ${name} is wrong: not kept (${why})`), findings);
  assert.ok(!firstTry[task].checks.some(({ repro }) => repro === id));
}

function assertVerified(name) {
  const { task, id } = placeOf(name);
  assert.equal(firstTry[task].repros.find((entry) => entry.id === id).outcome, "verified");
  assert.equal(reproOf(name).status, "verified");
}

const rowAtTry = (tried, name) => { const { task, id } = placeOf(name); return tried[task].checks.find(({ repro }) => repro === id); };
const rowAtMerge = (name) => { const { task, id } = placeOf(name); return merge.merge_checks.find(({ repro }) => repro === `${task}/${id}`); };

function assertCredited(row) {
  assert.deepEqual([row.exit, row.acceptance_valid], [0, true], JSON.stringify(row));
}

/** What the prompt of a try says about a confirmed test after "now: ". */
function nowInPrompt(tried, name) {
  const { task, id } = placeOf(name);
  const [, entry] = tried[task].prompt.split(`- ${id}: ${name} is wrong\n`);
  return /^  now: (.*)$/m.exec(entry)[1];
}

/** The command exits 0 at the first try and at the merge, and neither row is accepted or counts a test. */
function assertPassRefused(name, reason) {
  for (const row of [rowAtTry(firstTry, name), rowAtMerge(name)]) {
    assert.deepEqual([row.exit, row.acceptance_valid, row.executed_count], [0, false, 0], JSON.stringify(row));
    assert.match(row.acceptance_reason, reason);
  }
  assert.equal(firstTry[placeOf(name).task].lane_status, "checking");
  assert.equal(reproOf(name).merge.passed, false);
}

test("P-1.1 a proposed Jest test whose hook throws is rejected, and the prompt names Jest as the reason", () => {
  assertRejected("hooked", /runs with Jest is not credited/);
});

test("P-1.2 a confirmed test that runs with Jest is refused at a try and at the merge, although its command passes", () => {
  assertVerified("moved");
  assertPassRefused("moved", /runs with Jest is not credited/);
  assert.match(nowInPrompt(laterTry, "moved"), /^not credited \(a test that runs with Jest/);
});

test("P-1.2 the prompt does not repeat a pass with Jest that an older tracker recorded on the same commit", () => {
  const { base_sha } = laterTry["T-4"].repros.find(({ id }) => id === placeOf("recorded-pass").id);
  assert.deepEqual([recordedPass.passed, recordedPass.head_sha], [true, base_sha]);
  assert.match(nowInPrompt(laterTry, "recorded-pass"), /^not credited \(a test that runs with Jest/);
});

test("P-1.3 a Node test with a failing body is verified, and credited after the repair, whatever other runner's summary it prints", () => {
  assertVerified("node");
  for (const row of [rowAtTry(firstTry, "node"), rowAtTry(laterTry, "node"), rowAtMerge("node")]) assertCredited(row);
});

test("P-2.1 a proposed Vitest test that failed in its hook is rejected, and the reason names the hook", () => {
  assertRejected("vitest-hook", /"body" failed in its beforeEach hook/);
});

test("P-2.1 a proposed Vitest test is rejected when the failed body is in another file with the same path ending", () => {
  assertRejected("vitest-other-body", /holds no test of \S+\/test\/vitest-other-body\.test\.ts/);
});

test("P-2.2 a Vitest test with a failing body is verified, and credited after the repair, also when a Verification entry starts its run", () => {
  assertVerified("vitest-body");
  const atMerge = rowAtMerge("vitest-body");
  for (const row of [rowAtTry(firstTry, "vitest-body"), rowAtTry(laterTry, "vitest-body"), atMerge]) assertCredited(row);
  assert.equal(reproOf("vitest-body").merge.passed, true);
  const [verification] = merge.verification;
  assert.deepEqual([verification.cmd, verification.log], [atMerge.cmd, atMerge.log]);
  assert.match(atMerge.log, /vcheck-1\.log$/);
});

test("P-2.2 a Vitest run whose only passing test is in another file with the same path ending credits nothing", () => {
  assertVerified("vitest-other-pass");
  assertPassRefused("vitest-other-pass", /holds no test of \S+\/test\/vitest-other-pass\.test\.ts/);
});

test("P-2.2 a Vitest pass is proven in a checkout behind a link, whose files Vitest reports by their real paths", async () => {
  const { file, cmd, text } = vitestTest("linked", () => []);
  const root = path.join(T.root, "linked");
  write(path.join(T.root, "checkout", file), text);
  fs.symlinkSync(path.join(T.root, "checkout"), root);
  writeAnswers(ANSWERS, [{ file, answers: [vitest(file, "pass")] }], 0);
  const ran = await runCheck(cmd, { cwd: root, pathEnv: process.env.PATH, timeoutSec: 60, log: path.join(T.root, "linked.log"), ...REPRO_REPORTS });
  assert.equal(unprovenBody(ran, { cmd, root, test: { id: "R-1", file, source: text }, phase: "fix" }), null);
});

test("P-2.2 the prompt judges the pass of a carried test by its stored source, not by the file in the checkout", () => {
  assert.match(nowInPrompt(laterTry, "damaged"), /^not credited \(the stored source of R-4 is not known/);
  assert.equal(nowInPrompt(lastTry, "damaged"), "passes");
});

test("P-2.2 neither the merge's result nor the tracker's state holds a test's source, also for a row that only the container judges", async () => {
  const named = { id: "T-1/R-1", lane: "L-1", file: "test/a.test.ts" };
  const [unrun] = await runMergeList([{ cmd: "npx vitest run test/a.test.ts", container_only: true, repros: [{ ...named, source: VITEST_SOURCE }] }], async () => []);
  assert.deepEqual(unrun.repros, [named]);
  for (const holder of [merge, read(run.state_file)]) assert.ok(!JSON.stringify(holder).includes(JSON.stringify(VITEST_SOURCE.trimEnd()).slice(1, -1)));
});

test("P-2.2 a merge row that two tests share is refused when the run holds a passed test of only one of them", () => {
  for (const name of ["one", "two"]) {
    assertVerified(name);
    assertCredited(rowAtTry(laterTry, name));
  }
  const row = rowAtMerge("one");
  assert.deepEqual(row.repros.map(({ id }) => id), ["T-4/R-1", "T-4/R-2"]);
  assert.equal(row.acceptance_valid, false);
  assert.match(row.acceptance_reason, /^T-4\/R-2: the Vitest report holds no test of \S+\/test\/pair\/two\.test\.ts/);
});

test("P-2.3 a Vitest test without the tracker's report is neither kept nor credited, and the reason names the missing report", () => {
  assertRejected("vitest-tap", /Vitest report is missing/);
  assertVerified("vitest-unreported");
  assertPassRefused("vitest-unreported", /Vitest report is missing/);
});

test("P-2.3 a row that ran no test keeps its own reason when the proof is missing too", () => {
  assertVerified("no-files");
  const row = rowAtTry(firstTry, "no-files");
  assert.deepEqual([row.exit, row.acceptance_valid, row.executed_count], [0, false, 0], JSON.stringify(row));
  assert.match(row.non_run, /^no test files found/);
  assert.equal(row.acceptance_reason, `exits without running a test: ${row.non_run}`);
});

const BUG = "test/bug.test.ts";
const VITEST = `npx vitest run ${BUG}`;
let checkouts = 0;
/** Runs a reviewer's test on the host, in a checkout of its own. `reason`: why a failing run does not confirm it, or a passing one does not credit it. */
async function judgeOnHost(cmd, answer, source = VITEST_SOURCE) {
  const root = path.join(T.root, `checkout-${++checkouts}`);
  const log = `${root}.log`;
  write(path.join(root, BUG), source);
  writeAnswers(ANSWERS, [{ file: BUG, answers: [answer] }], 0);
  const ran = await runCheck(cmd, { cwd: root, pathEnv: process.env.PATH, timeoutSec: 60, log, ...REPRO_REPORTS });
  assert.deepEqual([ran.exit, fs.readFileSync(log, "utf8").includes(answer.stdout)], [answer.status, true]);
  const reviewed = { id: "R-1", file: BUG, source };
  const reason = ran.exit === 0 ? unprovenBody(ran, { cmd, root, test: reviewed, phase: "fix" }) : reproVerdict(ran, log, root, cmd, [], reviewed).reason;
  return { reason: reason ?? null, vitestReport: ran.vitestReport };
}

test("P-2.1 a failed Vitest run confirms nothing on the host when the failure can lie outside the body of the reviewer's test", async () => {
  const failingBody = (...head) => lines(...head, 'test("body", () => {', "  expect(1).toBe(2);", "});");
  const fails = vitest(BUG, "fail");
  const failsBesideIt = { ...fails, vitestFiles: [...vitest(`other/${BUG}`, "fail").vitestFiles, ...vitest(BUG, "pass").vitestFiles] };
  const nestedTap = { status: 1, stdout: lines("TAP version 13", "1..1", `not ok 1 - ${BUG} # time=3.00ms {`, "    1..1", "    not ok 1 - body # time=2.00ms", "}") };
  assert.equal((await judgeOnHost(VITEST, fails)).reason, null);
  for (const [cmd, answer, source, expected] of [
    [VITEST, fails, failingBody('import { expect, test as base } from "vitest";', "const test = base.extend({ db: 1 });"), /source uses \.extend/],
    [VITEST, fails, failingBody('import { aroundEach, expect, test } from "vitest";', "aroundEach(async (run) => { await run(); });"), /source uses aroundEach/],
    [VITEST, fails, failingBody('import { expect } from "vitest";', 'import { test } from "./fixtures";'), /in the body of a test that Vitest's own test or it registers/],
    [VITEST, failsBesideIt, VITEST_SOURCE, /Vitest report has no failed test/],
    [`npm test -- ${BUG}`, nestedTap, VITEST_SOURCE, /Vitest report is missing/],
  ]) assert.match(String((await judgeOnHost(cmd, answer, source)).reason), expected);
});

test("P-2.3 a Vitest run without the tracker's complete report proves nothing on the host, failing and passing", async () => {
  const json = (failed) => ({
    status: failed,
    stdout: `${JSON.stringify({ numTotalTests: 1, numPassedTests: 1 - failed, numFailedTests: failed, success: !failed, testResults: [] })}\n`,
  });
  for (const state of ["fail", "pass"]) {
    const complete = vitest(BUG, state);
    const printsJson = json(complete.status);
    for (const [cmd, answer] of [
      [`npm test -- ${BUG}`, complete],
      [`${VITEST} --reporter=json`, printsJson],
      [`npm --silent test -- ${BUG}`, printsJson],
      [VITEST, withoutReport(complete)],
    ]) {
      const { reason, vitestReport } = await judgeOnHost(cmd, answer);
      assert.equal(vitestReport, null);
      assert.match(String(reason), /Vitest report is missing or not complete/);
    }
    const { reason, vitestReport } = await judgeOnHost(VITEST, { ...complete, cutOff: true });
    assert.equal(JSON.parse(vitestReport).state, state);
    assert.match(String(reason), /Vitest report is missing or not complete/);
  }
});

test("P-3.1 a proposed unittest case whose setUp raises under pytest is rejected", () => {
  assertRejected("pytest-setup", /no failed test has a printed frame in its own function/);
});

test("P-3.2 a proposed PHPUnit test whose setUp fails an assertion is rejected", () => {
  assertRejected("phpunit-setup", /no failed test has a printed frame in its own function/);
});

test("P-3.3 a proposed test with a failing body is verified under pytest and PHPUnit, and credited once it passes", () => {
  for (const name of ["pytest-body", "phpunit-body"]) {
    assertVerified(name);
    assertCredited(rowAtTry(laterTry, name));
  }
});

test("P-4.1 closing lines that disagree neither confirm a proposed test nor credit a verified one, under pytest and PHPUnit", () => {
  for (const name of ["pytest-disagrees", "phpunit-disagrees"]) assertRejected(name, /closing lines .* disagree/);
  for (const name of ["pytest-body", "phpunit-body"]) assertPassRefused(name, /closing lines .* disagree/);
});
