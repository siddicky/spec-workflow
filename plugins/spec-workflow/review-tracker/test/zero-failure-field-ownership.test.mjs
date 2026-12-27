import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";
import { classifyRun } from "../server/repro-evidence.mjs";

const check = { cmd: "npm test", check_kind: "behavioral_test" };
const passing = "1 passing (5ms)\n";

const judgments = (line) => {
  const output = `${passing}${line}\n`;
  return [
    checkResult(check, { exit: 0 }, { output }).acceptance_valid,
    classifyRun({ cmd: check.cmd, phase: "validate", exit: 1, text: output }).class,
  ];
};

test("P-6.1 an explicit zero failure field keeps its own count", async (t) => {
  assert.deepEqual(judgments("Total: 5 Failed: 0 Passed: 5"), [true, "unresolved"]);
  assert.deepEqual(judgments("Tests: 2 failed: 0 skipped"), [false, "confirmed"]);

  for (const line of [
    "Total: 5 Failed: 0 tests, Passed: 5 tests",
    "Tests: 5 Failed: 0 tests, Passed: 5 tests",
    "Delivery processed: 5 failed=0 retries",
  ]) {
    await t.test(line, () => assert.deepEqual(judgments(line), [true, "unresolved"]));
  }
});
