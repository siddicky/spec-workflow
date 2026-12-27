import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";

const tap = "TAP version 13\nok 1 - works\n1..1\n# tests 1\n# pass 1\n# fail 0\n";
const check = { cmd: "npm test", check_kind: "behavioral_test" };
const accept = (output) => checkResult(check, { exit: 0 }, { output });
const refusal = "runner reported a test failure despite the command exiting zero";

test("P-6.2 pytest subtest counts do not hide a failure", async (t) => {
  assert.equal(accept(tap).acceptance_valid, true);
  for (const row of [
    "1 failed, 1 subtests failed in 0.02s",
    "====== 1 failed, 1 skipped, 1 subtests failed in 0.02s ======",
    "web | 1 failed, 1 subtests failed in 0.02s",
    "====== 1 failed, 1 subtests skipped in 0.02s ======",
  ]) {
    await t.test(row, () => {
      const result = accept(`${tap}${row}\n`);
      assert.deepEqual([result.acceptance_valid, result.acceptance_reason], [false, refusal]);
    });
  }
});
