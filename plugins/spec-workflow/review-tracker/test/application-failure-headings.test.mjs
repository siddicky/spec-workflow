import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";
import { classifyRun } from "../server/repro-evidence.mjs";

const check = { cmd: "npm test", check_kind: "behavioral_test" };
const passing = "1 passing (5ms)\n";

const file = "/repo/BugTest.php";
const source = `<?php
final class BugTest extends PHPUnit\\Framework\\TestCase
{
    public function testBody(): void
    {
        self::assertSame(1, 2);
    }
}
`;
const phpunitFailure = `There was 1 failure:

1) BugTest::testBody
Failed asserting that 2 is identical to 1.

/repo/BugTest.php:6

FAILURES!
Tests: 1, Assertions: 1, Failures: 1.`;

const judgments = (line) => {
  const output = `${passing}${line}\n`;
  return [
    checkResult(check, { exit: 0 }, { output }).acceptance_valid,
    classifyRun({ cmd: check.cmd, phase: "validate", exit: 1, text: output, file, source }).class,
  ];
};

test("P-6.1 application headings and diagnostics leave a passing report accepted", async (t) => {
  assert.deepEqual(judgments(""), [true, "unresolved"]);
  assert.deepEqual(judgments(phpunitFailure), [false, "confirmed"]);
  assert.deepEqual(judgments("FAILED (failures=1)"), [false, "confirmed"]);

  for (const line of [
    "osa.emails_run: 1 failure",
    "osa.takedown_sync_run: 1 failed, 1 restored",
    "Summary: restored=1 failed=1",
    "Email dispatch failed: 1",
    "Recorded Tests: 1, Assertions: 1, Failures: 1.",
    "log says Tests: 1, Assertions: 1, Failures: 1.",
    "FAILED (delivery.failures=1, queued=2)",
    "FAILED (failures=1.5%)",
  ]) {
    await t.test(line, () => assert.deepEqual(judgments(line), [true, "unresolved"]));
  }
});
