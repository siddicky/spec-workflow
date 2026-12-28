import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";

const check = { cmd: "npm test", check_kind: "behavioral_test" };
const passingTap = "TAP version 13\nok 1 - works\n1..1\n# tests 1\n# pass 1\n# fail 0\n";
const reason = "runner reported a test failure despite the command exiting zero";

function decision(output) {
  const { acceptance_valid, acceptance_reason } = checkResult(check, { exit: 0 }, { output });
  return [acceptance_valid, acceptance_reason];
}

test("P-6.2 a failing Python doctest summary blocks an exit-zero check", async (t) => {
  assert.deepEqual(decision(passingTap), [true, undefined]);

  for (const summary of ["***Test Failed*** 1 failure.", "***Test Failed*** 2 failures."]) {
    await t.test(summary, () => {
      assert.deepEqual(decision(passingTap + summary + "\n"), [false, reason]);
    });
  }
});
