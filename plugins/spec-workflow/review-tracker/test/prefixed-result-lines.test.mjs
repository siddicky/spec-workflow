import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRun } from "../server/repro-evidence.mjs";

const lines = (...rows) => `${rows.join("\n")}\n`;
const pytest = {
  cmd: "pytest test_x.py", file: "/repo/test_x.py",
  source: lines("def test_b():", "    assert 1 == 2"),
  pass: "1 passed in 0.03s\n",
  failure: lines("=== FAILURES ===", "___ test_b ___", "test_x.py:2: in test_b", "    assert 1 == 2", "E   assert 1 == 2",
    "=== short test summary info ===", "FAILED test_x.py::test_b - assert 1 == 2", "=== 1 failed in 0.02s ==="),
};
const phpunit = {
  cmd: "vendor/bin/phpunit BugTest.php", file: "/repo/BugTest.php",
  source: lines("<?php", "final class BugTest extends PHPUnit\\Framework\\TestCase", "{", "    public function testBody(): void", "    {",
    "        self::assertSame(1, 2);", "    }", "}"),
  pass: "OK (1 test, 1 assertion)\n",
  failure: lines("There was 1 failure:", "", "1) BugTest::testBody", "Failed asserting that 2 is identical to 1.", "", "/repo/BugTest.php:6", "",
    "FAILURES!", "Tests: 1, Assertions: 1, Failures: 1."),
};

const judge = ({ cmd, file, source }, phase, exit, text) => {
  const { class: outcome, executed } = classifyRun({ phase, cmd, exit, timedOut: false, killed: false, text, file, source });
  return [outcome, executed];
};
const NOT_CREDITED = ["unresolved", 0];

function assertNotCreditedInAnyOrder(runner, exit, one, two) {
  for (const phase of ["validate", "fix"]) for (const text of [one + two, two + one])
    assert.deepEqual(judge(runner, phase, exit, text), NOT_CREDITED, `${phase}: ${text}`);
}

for (const [runner, prefixed] of [
  [pytest, "web | 1 failed in 0.02s"],
  [pytest, "web | 1 error in 0.02s"],
  [pytest, "web | 1 skipped in 0.02s"],
  [pytest, "\x1b[36mweb-1  | \x1b[0m=== 1 skipped in 0.02s ==="],
  [pytest, "[2/2] 1 skipped in 0.02s"],
  [pytest, "2026-12-26T10:00:00.123Z 1 skipped in 0.02s"],
  [pytest, "2026-12-26 10:00:00 1 skipped in 0.02s"],
  [pytest, "Dec 26 10:00:00 1 skipped in 0.02s"],
  [pytest, "10:00:00 web | [2/2] 1 skipped in 0.02s"],
  [phpunit, "[2/2] Tests: 1, Assertions: 1, Failures: 1."],
  [phpunit, "[2/2] Tests: 1, Assertions: 0, Errors: 1."],
  [phpunit, "[2/2] No tests executed!"],
]) {
  test(`P-4.1 a pass beside another run's prefixed line is not credited: ${JSON.stringify(prefixed)}`, () => {
    assertNotCreditedInAnyOrder(runner, 0, `${prefixed}\n`, runner.pass);
  });
}

test("P-4.1 closing lines that disagree are not credited when every one of them has a prefix", () => {
  for (const [runner, pass, others] of [
    [pytest, "web | 1 passed in 0.03s", ["web | 1 failed in 0.02s", "web | 1 error in 0.02s", "web | 1 skipped in 0.02s", "web | 2 passed in 0.02s"]],
    [phpunit, "[1/2] OK (1 test, 1 assertion)", ["[2/2] Tests: 1, Assertions: 1, Failures: 1.", "[2/2] Tests: 1, Assertions: 0, Errors: 1.",
      "[2/2] Tests: 1, Assertions: 0, Skipped: 1."]],
  ]) for (const other of others) for (const exit of [0, 1]) assertNotCreditedInAnyOrder(runner, exit, `${other}\n`, `${pass}\n`);
});

test("P-4.1 closing lines that differ in the count of any one outcome are not credited, whichever of them has a prefix", () => {
  for (const [runner, exit, prefix, line, others] of [
    [pytest, 0, "web | ", "1 passed in 0.03s", ["skipped", "deselected", "xfailed", "xpassed", "rerun", "subtests passed", "error"]
      .map((outcome) => `1 passed, 1 ${outcome} in 0.03s`)],
    [pytest, 0, "web | ", "1 passed, 1 skipped in 0.03s", ["1 passed, 2 skipped in 0.03s", "1 passed, 1 xfailed in 0.03s"]],
    [pytest, 1, "web | ", "1 failed in 0.02s", ["1 failed, 1 skipped in 0.02s", "1 failed, 1 error in 0.02s"]],
    [phpunit, 0, "[2/2] ", "OK (1 test, 1 assertion)", ["Skipped", "Incomplete", "Risky", "Errors"]
      .map((outcome) => `Tests: 2, Assertions: 1, ${outcome}: 1.`)],
    [phpunit, 1, "[2/2] ", "Tests: 1, Assertions: 1, Failures: 1.", ["Tests: 2, Assertions: 1, Failures: 1, Skipped: 1.",
      "Tests: 2, Assertions: 1, Errors: 1, Failures: 1."]],
  ]) for (const other of others) for (const [one, two] of [["", ""], [prefix, ""], ["", prefix], [prefix, prefix]])
    assertNotCreditedInAnyOrder(runner, exit, `${one}${line}\n`, `${two}${other}\n`);
});

test("P-4.1 a PHPUnit warning beside a pass counts no test, with a prefix as without one", () => {
  for (const warnings of ["Warnings", "PHPUnit Warnings"])
    for (const [one, two] of [["", ""], ["[2/2] ", ""], ["", "[2/2] "], ["[1/2] ", "[2/2] "]])
      assertNotCreditedInAnyOrder(phpunit, 0, `${one}OK (1 test, 1 assertion)\n`, `${two}Tests: 1, Assertions: 1, ${warnings}: 1.\n`);
});

test("P-4.2 closing lines that differ only in what is no outcome of a test leave the credit", () => {
  for (const [runner, prefixed, line] of [
    [pytest, "web | === 1 passed, 2 warnings in 90061.00s (1 day, 1:01:01) ===", "1 passed in 0.03s"],
    [phpunit, "[2/2] Tests: 1, Assertions: 3, Failures: 0, Deprecations: 1, PHPUnit Notices: 2.", "OK (1 test, 1 assertion)"],
  ]) for (const rows of [[prefixed, line], [line, prefixed]])
    assert.deepEqual(judge(runner, "fix", 0, lines(...rows)), ["passed", 1], rows.join(" / "));
});

for (const [name, runner, prefixed] of [
  ["pytest", pytest, "web | 1 passed in 0.03s\n"],
  ["PHPUnit", phpunit, "[2/2] OK (1 test, 1 assertion)\n"],
]) {
  test(`P-4.1 ${name}: a failing body beside another run's prefixed pass is not confirmed`, () => {
    assertNotCreditedInAnyOrder(runner, 1, prefixed, runner.failure);
  });

  test(`P-4.2 ${name}: one unprefixed closing line is judged as before`, () => {
    assert.deepEqual(judge(runner, "validate", 1, runner.failure), ["confirmed", 1]);
    assert.deepEqual(judge(runner, "fix", 0, runner.pass), ["passed", 1]);
  });

  test(`P-4.2 ${name}: an output with only a prefixed pass gets the same answer as before`, () => {
    assert.deepEqual(judge(runner, "fix", 0, prefixed), ["passed", 1]);
    assert.deepEqual(judge(runner, "fix", 1, prefixed), ["unresolved", 1]);
  });

  test(`P-4.2 ${name}: a prefixed line that says the same leaves the credit`, () => {
    assert.deepEqual(judge(runner, "fix", 0, prefixed + runner.pass), ["passed", 1]);
  });
}
