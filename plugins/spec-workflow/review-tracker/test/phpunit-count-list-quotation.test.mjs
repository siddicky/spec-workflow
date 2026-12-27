import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";

const tap = "TAP version 13\nok 1 - works\n1..1\n# tests 1\n# pass 1\n# fail 0\n";
const check = { cmd: "npm test", check_kind: "behavioral_test" };
const result = (line) => checkResult(check, { exit: 0 }, { output: `${tap}${line}\n` });

test("P-6.2 distinguish a list of PHPUnit counts from a quotation", async (t) => {
  const count = "Tests: 5, Assertions: 5, Failures: 1.";
  const refusal = "runner reported a test failure despite the command exiting zero";
  assert.equal(result("").acceptance_valid, true);
  assert.equal(result(count).acceptance_reason, refusal);
  assert.equal(result(`the log says ${count}`).acceptance_valid, true);

  for (const line of [`Retries: 1, ${count}`, `1 skipped, ${count}`]) {
    await t.test(line, () => {
      const { acceptance_valid, acceptance_reason } = result(line);
      assert.deepEqual([acceptance_valid, acceptance_reason], [false, refusal]);
    });
  }
  await t.test("quotation with column padding", () => {
    assert.equal(result("the log says Tests: 5,  Assertions: 5, Failures: 1.").acceptance_valid, true);
  });
});
