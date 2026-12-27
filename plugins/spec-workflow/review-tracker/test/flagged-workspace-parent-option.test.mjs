import assert from "node:assert/strict";
import { test } from "node:test";
import { commandRunsFile } from "../bin/check-delta.mjs";

const workspace = { folder: "api", repo: "web" };
const commands = [
  'env -C "$SPEC_RALPH_WS/.." node --test _merge/web/test/t.test.mjs',
  'env -C "${SPEC_RALPH_WS}/../_merge/web" node --test test/t.test.mjs',
  'make --directory="$SPEC_RALPH_WS/../_merge/web" test TEST_FILE=test/t.test.mjs',
];

for (const cmd of commands) {
  test(`P-6.6 holds a named test when a directory option routes through the workspace parent: ${cmd}`, () => {
    assert.equal(commandRunsFile(cmd, "test/t.test.mjs", workspace), true);
  });
}
