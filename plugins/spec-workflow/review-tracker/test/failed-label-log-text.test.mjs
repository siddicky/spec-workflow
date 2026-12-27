import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";

const tap = "TAP version 13\nok 1 - works\n1..1\n# tests 1\n# pass 1\n# fail 0\n";
const check = { cmd: "npm test", check_kind: "behavioral_test" };
const accept = (row) => checkResult(check, { exit: 0 }, { output: `${tap}${row}\n` });

test("P-6.1 Failed in diagnostic text leaves the check accepted", async (t) => {
  assert.equal(accept("Failed: 1").acceptance_valid, false);
  for (const row of [
    "Delivery metrics: Claimed: 7, Failed: 1",
    "Failed:\n1 address was rejected and retried",
  ]) {
    await t.test(row, () => assert.equal(accept(row).acceptance_valid, true));
  }
});
