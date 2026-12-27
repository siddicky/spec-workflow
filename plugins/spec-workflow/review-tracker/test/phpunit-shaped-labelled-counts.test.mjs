import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";

const tap = "TAP version 13\nok 1 - works\n1..1\n# tests 1\n# pass 1\n# fail 0\n";
const check = { cmd: "npm test", check_kind: "behavioral_test" };
const result = (line) => checkResult(check, { exit: 0 }, { output: `${tap}${line}\n` });

test("P-6.2 labelled closing lines preserve the failure count", async (t) => {
  assert.equal(result("the log says Tests: 1, Assertions: 1, Failures: 1.").acceptance_valid, true);

  for (const line of [
    "Tests: 2, Assertions: 3, Failures: 1.",
    "Tests: 2, Assertions: 3, Failed: 1.",
    "Tests: 2, Assertions: 3, Failed: 1, Passed: 1",
    "Tests: 2, Assertions: 3, Failing: 1, Passed: 1",
  ]) {
    await t.test(line, () => {
      const { acceptance_valid, acceptance_reason } = result(line);
      assert.deepEqual(
        [acceptance_valid, acceptance_reason],
        [false, "runner reported a test failure despite the command exiting zero"],
      );
    });
  }
});
