import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";
import { classifyRun } from "../server/repro-evidence.mjs";

const cmd = "npm test";
const check = { cmd, check_kind: "behavioral_test" };
const passing = "  1 passing (5ms)\n";
const judgments = (output) => [
  checkResult(check, { exit: 0 }, { output }).acceptance_valid,
  classifyRun({ cmd, phase: "validate", exit: 1, text: output }).class,
];

test("P-6.1 an application count has only its own label", async (t) => {
  assert.deepEqual(judgments(passing), [true, "unresolved"]);
  for (const line of [
    "osa.emails_run claimed=1 notification failed; checks=2",
    "delivery processed: 1 notification failed; checks: 2",
    "passed=3 failed=true",
  ]) {
    await t.test(line, () => {
      assert.deepEqual(judgments(`${line}\n${passing}`), [true, "unresolved"]);
    });
  }
});

test("P-6.2 a warning count leaves the failed test count intact", () => {
  const output = `Tests: 2 failed: 0 warnings, 3 passed\n${passing}`;
  const { acceptance_valid, acceptance_reason } = checkResult(check, { exit: 0 }, { output });
  assert.deepEqual([acceptance_valid, acceptance_reason], [
    false,
    "runner reported a test failure despite the command exiting zero",
  ]);
});
