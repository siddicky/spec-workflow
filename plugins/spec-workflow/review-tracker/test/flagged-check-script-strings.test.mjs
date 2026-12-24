import assert from "node:assert/strict";
import { test } from "node:test";
import { commandRunsFile } from "../bin/check-delta.mjs";

for (const cmd of [
  "command eval 'node test/t.test.mjs'",
  "builtin eval 'node test/t.test.mjs'",
  "fish -c 'node test/t.test.mjs'",
  "ksh93 -c 'node test/t.test.mjs'",
]) {
  test(cmd, () => assert.equal(commandRunsFile(cmd, "test/t.test.mjs"), true));
}
