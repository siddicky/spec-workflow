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

test("P-6.1 an initial Failed label still needs a failure count", async (t) => {
  assert.deepEqual(judgments(`Failed: 1\n${passing}`), [false, "confirmed"]);
  for (const line of [
    "Failed: 10ms deadline elapsed",
    "Failed: 2nd attempt timed out",
    "Failed: 1 address was rejected and retried",
  ]) {
    await t.test(line, () => {
      assert.deepEqual(judgments(`${line}\n${passing}`), [true, "unresolved"]);
    });
  }
});
