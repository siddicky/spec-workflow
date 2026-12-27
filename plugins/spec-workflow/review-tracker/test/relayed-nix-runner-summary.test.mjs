import assert from "node:assert/strict";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

const check = { cmd: "nix build -L --log-format internal-json", check_kind: "behavioral_test" };
const passing = "TAP version 13\nok 1 - works\n1..1\n# tests 1\n# pass 1\n# fail 0\n";
const reason = "runner reported a test failure despite the command exiting zero";

function decision(rows) {
  const output = passing + rows.map((row) => row + "\n").join("");
  const result = checkResult(check, { exit: 0 }, { output });
  return [result.acceptance_valid, result.acceptance_reason];
}

function buildLog(line) {
  const record = { action: "result", fields: [line], id: 418969764757508, type: 101 };
  return "@nix " + JSON.stringify(record);
}

test("P-6.2 relayed runner summaries remain failures in Nix build logs", async (t) => {
  assert.deepEqual(decision([]), [true, undefined]);

  for (const [name, prefix, rows] of [
    ["Nx with Vitest", "api: ", [" Test Files  1 failed (1)", "      Tests  1 failed (1)"]],
    ["Nx with Jest", "api: ", ["Test Suites: 1 failed, 1 total", "Tests:       1 failed, 2 passed, 3 total"]],
    ["Turborepo with Mocha", "api:test: ", ["  1 passing (5ms)", "  1 failing"]],
    ["moreutils ts with pytest", "Dec 27 09:00:00 ", ["=================== 1 failed in 0.02s ==================="]],
    ["GNU Parallel with PHPUnit", "api\t", ["There was 1 failure:"]],
  ]) {
    await t.test("P-6.2 " + name, () => {
      const relayed = rows.map((row) => prefix + row);
      assert.deepEqual(decision(relayed), [false, reason]);
      assert.deepEqual(decision(relayed.map(buildLog)), [false, reason]);
    });
  }
});
