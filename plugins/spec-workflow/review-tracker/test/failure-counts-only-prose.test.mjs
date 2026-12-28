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

test("P-6.1 an application sentence is not a counts-only summary", async (t) => {
  assert.deepEqual(judgments(passing), [true, "unresolved"]);
  for (const line of [
    "1 failed request was retried",
    "1 failing endpoint was removed from rotation",
    "2 failed-login requests",
  ]) {
    await t.test(line, () => {
      assert.deepEqual(judgments(`${line}\n${passing}`), [true, "unresolved"]);
    });
  }
});
