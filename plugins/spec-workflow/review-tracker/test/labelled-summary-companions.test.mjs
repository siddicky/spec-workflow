import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";

const tap = "TAP version 13\nok 1 - works\n1..1\n# tests 1\n# pass 1\n# fail 0\n";
const check = { cmd: "npm test", check_kind: "behavioral_test" };
const result = (output) => checkResult(check, { exit: 0 }, { output });

test("P-6.2 failure counts survive other counters in the closing summary", async (t) => {
  assert.equal(result(tap).acceptance_valid, true);

  for (const line of [
    "3 tests failed in 0.02s",
    "503 assertions, 1 assertion failed",
    "Failed: 1, Warnings: 1",
    "Failed: 1, Errors: 1, Warnings: 1",
    "Failed: 1, Retries: 1",
  ]) {
    await t.test(line, () => {
      const { acceptance_valid, acceptance_reason } = result(`${tap}${line}\n`);
      assert.deepEqual(
        [acceptance_valid, acceptance_reason],
        [false, "runner reported a test failure despite the command exiting zero"],
      );
    });
  }
});
