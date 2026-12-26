import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestEnv } from "./helpers/env.mjs";

const env = setupTestEnv("rt-failed-counts-");
after(env.cleanup);

const { checkResult, reportedTestFailure } = await import("../bin/check-delta.mjs");
const { classifyRun } = await import("../server/repro-evidence.mjs");

const PYTEST = "pytest tests/test_bug.py";
const PHPUNIT = "vendor/bin/phpunit tests/BugTest.php";
const JEST = "npx jest bug.test.js";

const classify = (phase, cmd, exit, text) => classifyRun({ phase, cmd, exit, timedOut: false, killed: false, text });
const check = (cmd, exit, text) => checkResult({ ac: "AC-1", cmd, check_kind: "behavioral_test" }, { exit }, { output: text });
const lines = (...rows) => `${rows.join("\n")}\n`;

const singleFailures = [
  ["pytest", PYTEST, "1 failed in 0.02s\n"],
  ["pytest with the row of =", PYTEST, "=================== 1 failed in 0.02s ===================\n"],
  ["PHPUnit", PHPUNIT, lines("FAILURES!", "Tests: 1, Assertions: 1, Failures: 1.")],
  ["Jest", JEST, lines("Test Suites: 1 failed, 1 total", "Tests:       1 failed, 1 total", "Snapshots:   0 total")],
];

for (const [runner, cmd, text] of singleFailures) {
  test(`P-5.1 ${runner}: the only test of a run is confirmed when it fails`, () => {
    assert.deepEqual(classify("validate", cmd, 1, text), { class: "confirmed", executed: 1 });
  });

  test(`P-5.1 ${runner}: a reported failure with exit 0 is never passed`, () => {
    assert.equal(classify("fix", cmd, 0, text).class, "unresolved");
    assert.equal(check(cmd, 0, text).acceptance_valid, false);
  });
}

for (const [runner, cmd, text] of [
  ["pytest", PYTEST, "1 passed in 0.02s\n"],
  ["pytest with the row of =", PYTEST, "=================== 1 passed in 0.02s ===================\n"],
  ["PHPUnit", PHPUNIT, "OK (1 test, 1 assertion)\n"],
  ["Jest", JEST, lines("Test Suites: 1 passed, 1 total", "Tests:       1 passed, 1 total", "Snapshots:   0 total")],
]) {
  test(`P-5.1 ${runner}: the same test is passed after the fix`, () => {
    const result = classify("fix", cmd, 0, text);
    assert.equal(result.class, "passed");
    assert.ok(result.executed > 0);
  });
}

for (const [what, cmd, text, failed] of [
  ["pytest with skipped tests", PYTEST, "1 failed, 2 skipped in 0.02s\n", 1],
  ["pytest with an error", PYTEST, "2 failed, 1 error in 0.02s\n", 2],
  ["pytest over a minute", PYTEST, "==== 1 failed in 65.32s (0:01:05) ====\n", 1],
  ["PHPUnit with an error and a skipped test", PHPUNIT, "Tests: 4, Assertions: 2, Errors: 1, Failures: 2, Skipped: 1.\n", 2],
  ["Jest with skipped and todo tests", JEST, "Tests:       2 failed, 1 skipped, 3 todo, 6 total\n", 2],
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
  ["PHPUnit", PHPUNIT, "the old run had Tests: 1, Assertions: 1, Failures: 1.\n"],
  ["Jest", JEST, "the old run had Tests: 1 failed, 1 total\n"],
]) {
  test(`P-5.2 ${what}: a count inside a sentence is not a closing line`, () => {
    assert.equal(check(cmd, 1, text).executed_count, null);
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
