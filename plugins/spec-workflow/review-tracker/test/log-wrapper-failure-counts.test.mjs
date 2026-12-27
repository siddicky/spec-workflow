import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";

const check = { cmd: "npm test", check_kind: "behavioral_test" };
const tap = "TAP version 13\nok 1 - works\n1..1\n# tests 1\n# pass 1\n# fail 0\n";
const reason = "runner reported a test failure despite the command exiting zero";
const decision = (output) => {
  const { acceptance_valid, acceptance_reason } = checkResult(check, { exit: 0 }, { output });
  return [acceptance_valid, acceptance_reason];
};

test("P-6.2 failure summaries remain visible through standard log wrappers", async (t) => {
  assert.deepEqual(decision(tap), [true, undefined]);

  const pytest = "=================== 1 failed in 0.02s ===================";
  for (const [wrapper, line] of [
    ["moreutils ts with pytest", "Dec 27 09:00:00 " + pytest],
    ["moreutils ts with Mocha", "Dec 27 09:00:00   1 failing"],
    ["moreutils ts with PHPUnit", "Dec 27 09:00:00 There was 1 failure:"],
    ["GNU Parallel --tag with pytest", "api\t" + pytest],
    ["Nix build -L with pytest", "python3.13-example-1.0> " + pytest],
  ]) {
    await t.test(wrapper, () => {
      assert.deepEqual(decision(tap + line + "\n"), [false, reason]);
    });
  }
});
