import assert from "node:assert/strict";
import { test } from "node:test";
import { commandRunsFile } from "../bin/check-delta.mjs";

const workspace = { folder: "api", repo: "web" };
const commands = [
  "pnpm -C./../web exec vitest run test/t.test.mjs",
  'pnpm -C"./../web" exec vitest run test/t.test.mjs',
  "make -C./../web test TEST_FILE=test/t.test.mjs",
  "cd .. && make -Cweb test TEST_FILE=test/t.test.mjs",
];

for (const cmd of commands) {
  test(`P-6.6 follows the directory option in ${cmd}`, () => {
    assert.equal(commandRunsFile(cmd, "test/t.test.mjs", workspace), true);
  });
}
