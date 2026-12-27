import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";
import { classifyRun } from "../server/repro-evidence.mjs";

const passing = "  1 passing (5ms)\n";
const cmd = "npm test";
const check = { cmd, check_kind: "behavioral_test" };

function judgments(output) {
  return [
    checkResult(check, { exit: 0 }, { output }).acceptance_valid,
    classifyRun({ cmd, phase: "validate", exit: 1, text: output }).class,
  ];
}

test("P-6.1 application fields do not borrow another field's number", async (t) => {
  assert.deepEqual(judgments(passing), [true, "unresolved"]);

  for (const line of [
    "delivery claimed=1 checks=degraded failed=1",
    "delivery claimed=1 tests=queued failures=1",
  ]) {
    await t.test(line, () => {
      assert.deepEqual(judgments(`${line}\n${passing}`), [true, "unresolved"]);
    });
  }
});
