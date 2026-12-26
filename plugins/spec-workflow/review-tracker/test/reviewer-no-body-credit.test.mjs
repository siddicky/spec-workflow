import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyRun } from "../server/repro-evidence.mjs";

const file = "one.test.js";
const jest = "npx jest one.test.js";
const pytest = "pytest test_one.py";
const phpunit = "vendor/bin/phpunit BugTest.php";
const lines = (...rows) => rows.join("\n") + "\n";
const message = "Expected three healthy nodes, but only 1 passed the readiness probe";
const body = 'test("one", () => expect(1).toBe(2));';
const hook = (error) => `beforeEach(() => { throw new Error("${error}"); });\n${body}`;
const failure = (error, frame) => lines(
  "FAIL ./one.test.js", "  ● one", "", `    ${error}`, "", `      at ${frame}`, "",
  "Test Suites: 1 failed, 1 total", "Tests:       1 failed, 1 total",
);
const hookFrame = "Object.<anonymous> (one.test.js:1:26)";
const pass = lines("Test Suites: 1 passed, 1 total", "Tests:       1 passed, 1 total");
const skipped = lines("Test Suites: 1 skipped, 0 of 1 total", "Tests:       1 skipped, 1 total");
const parameterized = lines(
  "function fixture(setup) {",
  "  beforeEach(setup);",
  "  return { quantity: 1 };",
  "}",
  "test.each([",
  "  fixture(async () => {",
  "    await Promise.resolve();",
  '    throw new Error("Database unavailable");',
  "  }),",
  '])("one", ({ quantity }) => expect(quantity).toBe(2));',
);
const json = JSON.stringify({
  numTotalTests: 1, numPassedTests: 0, numFailedTests: 1, numPendingTests: 0, success: false,
  testResults: [{
    assertionResults: [{
      title: "one", fullName: "one", status: "failed",
      failureMessages: [`Error: Database unavailable\n    at ${hookFrame}`],
    }],
  }],
});
const cases = [
  ["pytest earlier mixed run, then zero collected", pytest, "validate", 5,
    lines("=== 1 failed, 1 passed in 0.04s ===", "=== no tests ran in 0.01s ===")],
  ["pytest earlier pass, then skipped after the fix", pytest, "fix", 0,
    lines("1 passed in 0.03s", "1 skipped in 0.01s")],
  ["PHPUnit earlier OK, then only errors", phpunit, "validate", 2,
    lines("OK (1 test, 1 assertion)", "ERRORS!", "Tests: 1, Assertions: 0, Errors: 1.")],
  ["Jest earlier mixed run, then no tests found", jest, "validate", 1,
    lines("Tests:       1 failed, 1 passed, 2 total", "No tests found, exiting with code 1"), body],
  ["Jest earlier pass, then skipped after the fix", jest, "fix", 0, pass + skipped, body],
  ["Jest earlier pass, then hook failure", jest, "validate", 1,
    pass + failure("Database unavailable", hookFrame), hook("Database unavailable")],
  ["Jest hook diagnostic mentions a passing readiness probe", jest, "validate", 1,
    failure(message, hookFrame), hook(message)],
  ["Jest JSON reports the hook failure as a failed test", "npx jest --json one.test.js 2>/dev/null",
    "validate", 1, json, hook("Database unavailable")],
  ["Jest fixture in the test.each table registers a failing setup callback", jest, "validate", 1,
    failure("Database unavailable", "Object.<anonymous> (one.test.js:8:11)"), parameterized],
];
for (const [name, cmd, phase, exit, text, source] of cases) {
  test(name, () => {
    const actual = classifyRun({ cmd, phase, exit, text, file, source });
    assert.deepEqual({ class: actual.class, executed: actual.executed }, { class: "unresolved", executed: 0 });
  });
}
