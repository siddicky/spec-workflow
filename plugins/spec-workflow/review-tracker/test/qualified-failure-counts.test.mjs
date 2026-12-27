import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";
import { classifyRun } from "../server/repro-evidence.mjs";

const tap = "TAP version 13\nok 1 - works\n1..1\n# tests 1\n# pass 1\n# fail 0\n";
const check = { cmd: "npm test", check_kind: "behavioral_test" };
const accept = (output) => checkResult(check, { exit: 0 }, { output });
const validate = (text) => classifyRun({ cmd: check.cmd, phase: "validate", exit: 1, text });

test("P-6.1 qualified counters remain application output", async (t) => {
  assert.equal(validate(tap).class, "unresolved");
  for (const row of [
    "mail.delivery.passed=7 mail.delivery.failed=1",
    "mail-delivery-passed=7 mail-delivery-failed=1",
  ]) {
    await t.test(row, () => {
      const output = `${tap}${row}\n`;
      assert.deepEqual([accept(output).acceptance_valid, validate(output).class], [true, "unresolved"]);
    });
  }
});
