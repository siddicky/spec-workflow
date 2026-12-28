import assert from "node:assert/strict";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

const check = { cmd: "nix build -L --log-format internal-json", check_kind: "behavioral_test" };
const tap = "TAP version 13\nok 1 - works\n1..1\n# tests 1\n# pass 1\n# fail 0\n";
const reason = "runner reported a test failure despite the command exiting zero";

function decision(row = "") {
  const { acceptance_valid, acceptance_reason } = checkResult(
    check, { exit: 0 }, { output: tap + row + "\n" },
  );
  return [acceptance_valid, acceptance_reason];
}

test("P-6.2 Nix internal-json build log records preserve runner failures", async (t) => {
  assert.deepEqual(decision(), [true, undefined]);

  for (const [runner, summary] of [
    ["pytest", "=================== 1 failed in 0.02s ==================="],
    ["pytest -q", "1 failed in 0.02s"],
    ["Python doctest", "***Test Failed*** 1 failure."],
    ["Jest", "Tests:       1 failed, 2 passed, 3 total"],
    ["Mocha", "  1 failing"],
    ["Vitest", "      Tests  1 failed (1)"],
  ]) {
    await t.test("P-6.2 " + runner, () => {
      assert.deepEqual(decision(summary), [false, reason]);
      const record = { action: "result", fields: [summary], id: 418969764757508, type: 101 };
      assert.deepEqual(decision("@nix " + JSON.stringify(record)), [false, reason]);
    });
  }
});
