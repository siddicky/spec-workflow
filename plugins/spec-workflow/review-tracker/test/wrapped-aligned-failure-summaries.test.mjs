import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";

const tap = "TAP version 13\nok 1 - works\n1..1\n# tests 1\n# pass 1\n# fail 0\n";
const refusal = "runner reported a test failure despite the command exiting zero";
const check = { cmd: "npm test", check_kind: "behavioral_test" };

const decision = (output) => {
  const { acceptance_valid, acceptance_reason } = checkResult(check, { exit: 0 }, { output });
  return [acceptance_valid, acceptance_reason];
};

test("P-6.2 wrapped and column-aligned failure summaries are refused", async (t) => {
  assert.deepEqual(decision(tap), [true, undefined]);

  for (const [control, variant] of [
    [
      " Test Files  1 failed (1)\n      Tests  1 failed (1)",
      "api:test:  Test Files  1 failed (1)\napi:test:       Tests  1 failed (1)",
    ],
    [
      " Test Files  1 failed (1)\n      Tests  3 failed | 1 skipped (4)",
      "api:test:  Test Files  1 failed (1)\napi:test:       Tests  3 failed | 1 skipped (4)",
    ],
    ["503 assertions, 1 assertion failed", "503 assertions, 1 assertion\tfailed"],
    ["2 passed, 1 subtests failed in 0.02s", "2 passed, 1 subtests  failed in 0.02s"],
  ]) {
    await t.test(variant, () => {
      assert.deepEqual(decision(`${tap}${control}\n`), [false, refusal]);
      assert.deepEqual(decision(`${tap}${variant}\n`), [false, refusal]);
    });
  }
});
