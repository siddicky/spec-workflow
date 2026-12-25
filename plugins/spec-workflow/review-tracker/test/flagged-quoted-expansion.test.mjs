import assert from "node:assert/strict";
import { test } from "node:test";
import { commandRunsFile } from "../bin/check-delta.mjs";

const workspace = { folder: "api", repo: "clients/site checkout" };
const commands = [
  'F=test/t.test.mjs; node "../clients/site checkout/$F"',
  'F=test/t.test.mjs; node "$SPEC_RALPH_WS/clients/site checkout/$F"',
  'F=test/t.test.mjs; node "${SPEC_RALPH_WS}/clients/site checkout/$F"',
  'pnpm -C "../clients/site checkout/$PKG" exec vitest run test/t.test.mjs',
];

for (const cmd of commands) {
  test(`P-6.6 keeps the expanded path together in ${cmd}`, () => {
    assert.equal(commandRunsFile(cmd, "test/t.test.mjs", workspace), true);
  });
}
