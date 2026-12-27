import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { installFakeDocker, write } from "./helpers/realign.mjs";

const env = setupTestEnv("rt-failed-counts-");
const testPath = process.env.PATH;
after(() => { process.env.PATH = testPath; env.cleanup(); });

const { applyDelta, checkPassed, checkResult, failureSignatures, reportedTestFailure } = await import("../bin/check-delta.mjs");
const { classifyRun, evidenceDigest } = await import("../server/repro-evidence.mjs");
const { deploymentStore } = await import("../server/orbstack.mjs");

const PYTEST = "pytest tests/test_bug.py";
const PHPUNIT = "vendor/bin/phpunit tests/BugTest.php";
const JEST = "npx jest bug.test.js";

const lines = (...rows) => `${rows.join("\n")}\n`;
const PYTEST_TEST = { file: "/app/tests/test_bug.py", source: lines("def test_bug():", "    assert 1 == 2") };
const PHPUNIT_TEST = {
  file: "/app/tests/BugTest.php",
  source: lines("<?php", "final class BugTest extends PHPUnit\\Framework\\TestCase", "{", "    public function testBody(): void", "    {",
    "        self::assertSame(1, 2);", "    }", "}"),
};
const PYTEST_BODY = lines("=================================== FAILURES ===================================",
  "___________________________________ test_bug ___________________________________", "tests/test_bug.py:2: in test_bug", "    assert 1 == 2", "E   assert 1 == 2");
const PHPUNIT_BODY = lines("There was 1 failure:", "", "1) BugTest::testBody", "Failed asserting that 2 is identical to 1.", "", "/app/tests/BugTest.php:6", "");

const classify = (phase, cmd, exit, text) =>
  classifyRun({ phase, cmd, exit, timedOut: false, killed: false, text, ...(cmd === PHPUNIT ? PHPUNIT_TEST : PYTEST_TEST) });
const check = (cmd, exit, text) => checkResult({ ac: "AC-1", cmd, check_kind: "behavioral_test" }, { exit }, { output: text });

const JEST_FAILURE = lines("FAIL ./bug.test.js", "  ● one", "", "    expect(received).toBe(expected) // Object.is equality", "",
  "      at Object.toBe (bug.test.js:1:31)", "", "Test Suites: 1 failed, 1 total", "Tests:       1 failed, 1 total", "Snapshots:   0 total");
const JEST_PASS = lines("PASS ./bug.test.js", "Test Suites: 1 passed, 1 total", "Tests:       1 passed, 1 total", "Snapshots:   0 total");
const NOT_CREDITED = ["unresolved", 0];
const creditOf = ({ class: outcome, executed }) => [outcome, executed];

const singleFailures = [
  ["pytest", PYTEST, `${PYTEST_BODY}1 failed in 0.02s\n`],
  ["pytest with the row of =", PYTEST, `${PYTEST_BODY}=================== 1 failed in 0.02s ===================\n`],
  ["PHPUnit", PHPUNIT, PHPUNIT_BODY + lines("FAILURES!", "Tests: 1, Assertions: 1, Failures: 1.")],
];

for (const [runner, cmd, text] of singleFailures) {
  test(`P-5.1 ${runner}: the only test of a run is confirmed when it fails`, () => {
    assert.deepEqual(classify("validate", cmd, 1, text), { class: "confirmed", executed: 1 });
  });
}

test("P-5.1 Jest: the only test of a run is not credited, when it fails and when it passes after the fix", () => {
  assert.deepEqual(creditOf(classify("validate", JEST, 1, JEST_FAILURE)), NOT_CREDITED);
  assert.deepEqual(creditOf(classify("fix", JEST, 0, JEST_PASS)), NOT_CREDITED);
});

for (const [runner, cmd, text] of [...singleFailures, ["Jest", JEST, JEST_FAILURE]]) {
  test(`P-5.1 ${runner}: a reported failure with exit 0 is never passed`, () => {
    assert.equal(classify("fix", cmd, 0, text).class, "unresolved");
    assert.equal(check(cmd, 0, text).acceptance_valid, false);
  });
}

for (const [runner, cmd, text] of [
  ["pytest", PYTEST, "1 passed in 0.02s\n"],
  ["pytest with the row of =", PYTEST, "=================== 1 passed in 0.02s ===================\n"],
  ["PHPUnit", PHPUNIT, "OK (1 test, 1 assertion)\n"],
]) {
  test(`P-5.1 ${runner}: the same test is passed after the fix`, () => {
    const result = classify("fix", cmd, 0, text);
    assert.equal(result.class, "passed");
    assert.ok(result.executed > 0);
  });
}

for (const [what, cmd, text, failed] of [
  ["pytest with skipped tests", PYTEST, `${PYTEST_BODY}1 failed, 2 skipped in 0.02s\n`, 1],
  ["pytest with an error", PYTEST, `${PYTEST_BODY}2 failed, 1 error in 0.02s\n`, 2],
  ["pytest over a minute", PYTEST, `${PYTEST_BODY}==== 1 failed in 65.32s (0:01:05) ====\n`, 1],
  ["PHPUnit with an error and a skipped test", PHPUNIT, `${PHPUNIT_BODY}Tests: 4, Assertions: 2, Errors: 1, Failures: 2, Skipped: 1.\n`, 2],
]) {
  test(`P-5.1 ${what}: only the failed tests are counted`, () => {
    assert.deepEqual(classify("validate", cmd, 1, text), { class: "confirmed", executed: failed });
  });
}

test("P-5.1 PHPUnit: reportedTestFailure reads a positive Failures count from the closing line only", () => {
  assert.equal(reportedTestFailure("Tests: 1, Assertions: 1, Failures: 1.\n"), true);
  assert.equal(reportedTestFailure("Tests: 1, Assertions: 1, Failures: 0.\n"), false);
  assert.equal(reportedTestFailure("Tests: 1, Assertions: 0, Errors: 1.\n"), false);
  assert.equal(reportedTestFailure("the log says Tests: 1, Assertions: 1, Failures: 1.\n"), false);
});

const withoutARunTest = [
  ["pytest: no tests ran", PYTEST, 5, "no tests ran in 0.02s\n"],
  ["pytest: 1 skipped", PYTEST, 1, "1 skipped in 0.02s\n"],
  ["pytest: 1 deselected", PYTEST, 5, "1 deselected in 0.02s\n"],
  ["PHPUnit: No tests executed!", PHPUNIT, 1, "No tests executed!\n"],
  ["Jest: 1 skipped", JEST, 1, "Tests:       1 skipped, 1 total\n"],
  ["Jest: No tests found", JEST, 1, "No tests found, exiting with code 1\n"],
];
const withAnError = [
  ["pytest: 1 error", PYTEST, 2, "1 error in 0.02s\n"],
  ["PHPUnit: Errors: 1", PHPUNIT, 2, lines("ERRORS!", "Tests: 1, Assertions: 0, Errors: 1.")],
];

for (const [what, cmd, exit, text] of [...withoutARunTest, ...withAnError]) {
  test(`P-5.2 ${what} with a non-zero exit is unresolved and counts no executed test`, () => {
    assert.equal(classify("validate", cmd, exit, text).class, "unresolved");
    assert.ok([0, null].includes(check(cmd, exit, text).executed_count));
  });
}

for (const [what, cmd, , text] of withoutARunTest) {
  test(`P-5.2 ${what} with exit 0 is not a passed test after a fix`, () => {
    assert.equal(classify("fix", cmd, 0, text).class, "unresolved");
    assert.equal(check(cmd, 0, text).acceptance_valid, false);
  });
}

test("P-5.2 pytest: 1 failed with exit 0 is unresolved", () => {
  assert.equal(classify("validate", PYTEST, 0, "1 failed in 0.02s\n").class, "unresolved");
});

for (const [what, cmd, text] of [
  ["pytest", PYTEST, "the old run had 1 failed in 0.02s\n"],
  ["pytest's word", PYTEST, "1 failed request in 0.02s\n"],
  ["PHPUnit", PHPUNIT, "the old run had Tests: 1, Assertions: 1, Failures: 1.\n"],
  ["Jest", JEST, "the old run had Tests: 1 failed, 1 total\n"],
]) {
  test(`P-5.2 ${what}: a count inside a sentence is not a closing line`, () => {
    assert.equal(check(cmd, 1, text).executed_count, null);
    assert.equal(classify("validate", cmd, 1, text).class, "unresolved");
  });
}

for (const [runner, cmd, text, executed] of [
  ["pytest", PYTEST, "=== 1 failed, 1 passed in 0.02s ===\n", 1],
  ["unittest", "python -m unittest test_bug", lines("Ran 2 tests in 0.001s", "", "FAILED (failures=1)"), 2],
  ["Jest", JEST, "Tests:       1 failed, 1 passed, 2 total\n", 1],
  ["Vitest", "npx vitest run bug.test.ts", lines(" Test Files  1 failed (1)", "      Tests  1 failed | 1 passed (2)"), 2],
  ["PHPUnit's OK beside a failing run", PHPUNIT, lines("OK (3 tests, 3 assertions)", "Tests: 2, Assertions: 2, Failures: 1."), 3],
  ["mocha", "npx mocha bug.test.js", lines("  1 passing (5ms)", "  1 failing"), 1],
  ["cargo", "cargo test", "test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n", 2],
  ["go", "go test -v ./...", lines("=== RUN   TestA", "--- PASS: TestA (0.00s)", "=== RUN   TestB", "--- FAIL: TestB (0.00s)", "FAIL", "FAIL\texample.com/app\t0.002s"), 2],
  ["node", "node --test bug.test.mjs", lines("TAP version 13", "ok 1 - works", "not ok 2 - breaks", "1..2", "# tests 2", "# pass 1", "# fail 1"), 2],
]) {
  test(`P-5.3 ${runner}: a mixed output keeps its count`, () => {
    assert.equal(check(cmd, 1, text).executed_count, executed);
  });
}

for (const [what, cmd, exit, text] of [
  ["pytest: no test ran", PYTEST, 5, lines("1 failed in 0.02s", "no tests ran in 0.01s")],
  ["pytest: the test was skipped", PYTEST, 1, lines("1 failed in 0.02s", "1 skipped in 0.01s")],
  ["pytest: only an error", PYTEST, 1, lines("1 failed in 0.02s", "1 error in 0.01s")],
  ["PHPUnit: only errors", PHPUNIT, 2, lines("Tests: 1, Assertions: 1, Failures: 1.", "", "ERRORS!", "Tests: 1, Assertions: 0, Errors: 1.")],
  ["PHPUnit: No tests executed!", PHPUNIT, 1, lines("Tests: 1, Assertions: 1, Failures: 1.", "", "No tests executed!")],
]) {
  test(`F-001 an earlier failing summary does not count, ${what}`, () => {
    assert.equal(classify("validate", cmd, exit, text).class, "unresolved");
  });
}

const mixedRuns = [
  ["pytest", PYTEST, `${PYTEST_BODY}1 failed, 1 passed in 0.01s\n`, "5 passed in 0.02s\n"],
  ["PHPUnit", PHPUNIT, PHPUNIT_BODY + lines("FAILURES!", "Tests: 2, Assertions: 2, Failures: 1."), "OK (5 tests, 5 assertions)\n"],
];

for (const [runner, cmd, mixed] of mixedRuns) {
  test(`F-001 ${runner}: a mixed run on its own is counted once, also when it is reported twice`, () => {
    assert.deepEqual(classify("validate", cmd, 1, mixed), { class: "confirmed", executed: 2 });
    assert.deepEqual(classify("validate", cmd, 1, mixed + mixed), { class: "confirmed", executed: 2 });
  });
}

const twoRuns = [
  ["pytest: two failing runs of other sizes", PYTEST, "3 failed in 0.02s\n", "1 failed in 0.01s\n"],
  ["pytest: a failing run and a pass", PYTEST, "1 failed in 0.02s\n", "1 passed in 0.01s\n"],
  ["PHPUnit: a failing run and a pass", PHPUNIT, "Tests: 1, Assertions: 1, Failures: 1.\n", "OK (1 test, 1 assertion)\n"],
  ["PHPUnit: no test and a pass", PHPUNIT, "No tests executed!\n", "OK (1 test, 1 assertion)\n"],
  ...mixedRuns.map(([runner, cmd, mixed, other]) => [`${runner}: a mixed run and another one`, cmd, other, mixed]),
];

for (const [what, cmd, one, two] of twoRuns) {
  test(`F-001 runs that differ count no test, in every phase and order, ${what}`, () => {
    for (const phase of ["validate", "fix"]) for (const exit of [0, 1]) for (const text of [one + two, two + one]) {
      const result = classify(phase, cmd, exit, text);
      assert.deepEqual(creditOf(result), NOT_CREDITED, `${phase}, exit ${exit}: ${text}`);
    }
  });
}

for (const [what, cmd, exit, text] of [
  ["pytest: the last run only collected", PYTEST, 1, lines("1 failed, 1 passed in 0.02s", "2 tests collected in 0.01s")],
  ["pytest: the last run collected nothing", PYTEST, 5, lines("1 failed, 1 passed in 0.02s", "=== no tests collected (2 deselected) in 0.02s ===")],
  ["pytest: the last run passed and the command failed", PYTEST, 1, lines("1 failed in 0.02s", "1 passed in 0.01s")],
]) {
  test(`F-001 a run without a failing body is not confirmed, ${what}`, () => {
    assert.equal(classify("validate", cmd, exit, text).class, "unresolved");
  });
}

for (const [what, cmd, text] of [
  ["pytest", PYTEST, "1 passed, 1 error in 0.02s\n"],
  ["PHPUnit", PHPUNIT, lines("ERRORS!", "Tests: 2, Assertions: 1, Errors: 1.")],
  ["PHPUnit's class without a test", PHPUNIT, lines("WARNINGS!", "Tests: 1, Assertions: 0, Warnings: 1.")],
]) {
  test(`F-001 ${what}: an error or a warning with exit 0 is not a passed test after a fix`, () => {
    assert.equal(classify("fix", cmd, 0, text).class, "unresolved");
  });
}

const JEST_ROWS = ["Test Suites: 1 failed, 1 total", "Tests:       1 failed, 1 total", "Snapshots:   0 total"];
const JEST_JSON = JSON.stringify({ numFailedTests: 0, numPassedTests: 1, numRuntimeErrorTestSuites: 0, numTotalTests: 1, success: true, testResults: [] });
const NODE_REPORT = lines("TAP version 13", "# Subtest: one", "ok 1 - one", "  ---", "  duration_ms: 1", "  type: 'test'", "  ...", "1..1");
const NPM = "npm test -- bug.test.js";

for (const [what, cmd, exit, text] of [
  ["one failing body", JEST, 1, JEST_FAILURE],
  ["one failing test beside a passing one", JEST, 1, JEST_FAILURE.replace("Tests:       1 failed, 1 total", "Tests:       1 failed, 1 passed, 2 total")],
  ["failing tests beside skipped and todo ones", JEST, 1, "Tests:       2 failed, 1 skipped, 3 todo, 6 total\n"],
  ["a pass", JEST, 0, JEST_PASS],
  ["another runner's words under Jest's name", JEST, 0, "1 passed in 0.02s\n"],
  ["Jest's own script", "node node_modules/jest/bin/jest.js bug.test.js", 0, "  1 passing (5ms)\n"],
  ["the JSON report", "npx jest --json bug.test.js", 0, JEST_JSON],
  ["the JSON report through npm test", NPM, 0, JEST_JSON],
  ["the JSON report over many lines, beside a pytest pass", NPM, 0, lines(JSON.stringify(JSON.parse(JEST_JSON), null, 2), "1 passed in 0.02s")],
  ["only the summary, through npm test", NPM, 0, JEST_PASS],
  ["no test found, beside a pytest pass", NPM, 0, lines("No tests found, exiting with code 0", "1 passed in 0.02s")],
  ["a summary behind turbo's prefix", "npx turbo run test", 0, JEST_PASS.replace(/^(?=.)/gm, "api:test: ")],
  ["a summary behind a time", NPM, 0, JEST_PASS.replace(/^(?=.)/gm, "2026-12-26T10:00:00Z ")],
  ["a summary in colors", NPM, 0, "\x1b[1mTests:       \x1b[22m\x1b[1m\x1b[32m1 passed\x1b[39m\x1b[22m, 1 total\n"],
  ["a hook that rethrows the error of an earlier test", JEST, 1, lines("FAIL ./bug.test.js", "  ● reproduction", "", "    Database unavailable", "",
    "      at Object.<anonymous> (bug.test.js:3:60)", "", "Test Suites: 1 failed, 1 total", "Tests:       1 failed, 1 passed, 2 total")],
  ["a summary beside a pytest failure", PYTEST, 1, lines("1 failed in 0.02s", "Tests:       1 failed, 1 total")],
  ...JEST_ROWS.map((row) => [`the row "${row}" beside a pytest pass`, PYTEST, 0, lines(row, "1 passed in 0.02s")]),
]) {
  test(`F-001 Jest is not credited in any phase: ${what}`, () => {
    for (const phase of ["validate", "fix"]) {
      const result = classify(phase, cmd, exit, text);
      assert.deepEqual(creditOf(result), NOT_CREDITED, phase);
      assert.match(result.reason, /Jest is not credited/);
    }
  });
}

test("F-001 Jest is not credited through the report of a Node run beside it", () => {
  const run = { phase: "fix", cmd: "npm test", exit: 0, report: NODE_REPORT };
  assert.deepEqual(creditOf(classifyRun({ ...run, text: "" })), ["passed", 1]);
  assert.deepEqual(creditOf(classifyRun({ ...run, text: JEST_PASS })), NOT_CREDITED);
});

test("F-001 Jest: a run that is not credited is of the kind infra", () => {
  for (const [phase, exit, text] of [["validate", 1, JEST_FAILURE], ["fix", 0, JEST_PASS]])
    assert.equal(classifyRun({ phase, cmd: JEST, exit, text, stderr: text, monotonicGate: true }).unresolved_kind, "infra");
});

for (const cmd of ["pytest tests/jest/test_bug.py", "pytest tests/test_jest.py", "pytest -c jest.config.ini tests/test_bug.py"]) {
  test(`F-001 a path with Jest's name in it does not make a run Jest's: ${cmd}`, () => {
    assert.deepEqual(creditOf(classify("fix", cmd, 0, "1 passed in 0.02s\n")), ["passed", 1]);
  });
}

function assertNoVitestReport(result) {
  assert.deepEqual(creditOf(result), NOT_CREDITED);
  assert.match(result.reason, /Vitest report is missing/);
}

test("F-001 Vitest's JSON report through a script keeps the count that checkResult gives", () => {
  const text = JSON.stringify({ numTotalTests: 2, numPassedTests: 1, numFailedTests: 1, success: false, testResults: [] });
  const cmd = "npm --silent test -- bug.test.ts --reporter=json";
  assert.equal(check(cmd, 1, text).executed_count, 2);
  assertNoVitestReport(classify("validate", cmd, 1, text));
});

test("F-001 Vitest's JSON report alone confirms no test", () => {
  const text = JSON.stringify({ numTotalTests: 2, numPassedTests: 1, numFailedTests: 1, success: false, testResults: [] });
  assertNoVitestReport(classify("validate", "npx vitest run bug.test.ts --reporter=json", 1, text));
});

for (const [runner, cmd, text] of [...singleFailures, ["Jest", JEST, JEST_FAILURE]]) {
  test(`F-002 ${runner}: a check that a plan names gets no count from a run with only failures`, () => {
    const row = check(cmd, 1, text);
    assert.equal(row.executed_count, null);
    assert.equal(row.acceptance_valid, false);
  });
}

test("F-002 PHPUnit: a check that is red on the base is refused when another test fails now", () => {
  const log = (name) => {
    const file = path.join(env.root, `${name}.log`);
    fs.writeFileSync(file, lines("There was 1 failure:", "", `1) Tests\\BugTest::${name}`, "Failed asserting that false is true.", "", "FAILURES!", "Tests: 3, Assertions: 3, Failures: 1."));
    return file;
  };
  const cmd = "vendor/bin/phpunit";
  const signatures = failureSignatures(log("testOld"));
  const planned = { ac: null, cmd, check_kind: "regression_check", delta_of: cmd, baseline_sigs: signatures.sigs ?? signatures };
  const row = applyDelta(planned, checkResult(planned, { exit: 1, timed_out: false, log: log("testNew") }, { revision: "x", cwd: env.root }));
  assert.equal(checkPassed(row), false);
});

const docker = installFakeDocker(env.root);
const containerRun = async ({ stdout = "", stderr = "", status, phase, cmd }) => {
  const run = "i-00000000-0000-0000-0000-000000000001";
  const deployment_id = "a".repeat(32);
  const source = "def test_bug():\n    assert True\n";
  const oracle = { path: "tests/test_bug.py", sha256: evidenceDigest(Buffer.from(source)) };
  const dir = path.join(env.stateDir, "orbstack", run, deployment_id);
  const model = { services: { web: { image: "python" } } };
  write(path.join(dir, "deployment.json"), {
    deployment_id, project: "specwf-test", status: "ready", environment_sha256: "e".repeat(64), overlay: { [oracle.path]: oracle.sha256 },
  });
  write(path.join(dir, "compose.json"), model);
  write(path.join(dir, "source", oracle.path), source);
  docker.setControl({ model, exec: [
    { when: "web sha256sum", stdout: `${oracle.sha256}  ${oracle.path}\n` },
    { when: `web readlink -f -- ${oracle.path}`, stdout: `/app/${oracle.path}\n` },
    { when: "web sh -c", status, stdout, stderr },
  ] });
  const { receipt } = await deploymentStore(env.stateDir).runRepro(run, {
    deployment_id, task: "T-1", id: "R-1", oracle, service: "web", cmd, phase, attempt: 1,
  });
  return creditOf(receipt.repro);
};

test("F-001 the container's run: two streams that say different things count no test", async () => {
  const run = { phase: "fix", status: 0, cmd: PYTEST, stderr: "1 passed in 0.02s\n" };
  assert.deepEqual(await containerRun(run), ["passed", 1]);
  assert.deepEqual(await containerRun({ ...run, stdout: "1 skipped in 0.02s\n" }), NOT_CREDITED);
});
