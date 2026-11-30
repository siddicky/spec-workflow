import assert from "node:assert/strict";
import test from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

test("a command over the parser input budget fails with a diagnostic", () => {
  const cmd = "printf %s " + "a".repeat(32_768);
  const row = checkResult({ cmd }, { exit: 0 });
  assert.equal(row.acceptance_valid, false);
  assert.match(row.acceptance_reason, /shell parser input limit/);
  assert.equal(checkResult({ cmd: "printf %s 'a (literal)'" }, { exit: 0 }).acceptance_valid, true);
});
