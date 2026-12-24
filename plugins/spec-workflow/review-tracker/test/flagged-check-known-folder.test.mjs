import assert from "node:assert/strict";
import { test } from "node:test";
import { commandRunsFile } from "../bin/check-delta.mjs";

for (const cmd of [
  "TEST_FILE=other/t.test.mjs node other/t.test.mjs",
  'for f in other/t.test.mjs; do node "$f"; done',
  "node other/t.test.mjs <<EOF\nother/t.test.mjs\nEOF",
  "node other/t.test.mjs && printf '%s\\n' sh -c 'node other/t.test.mjs'",
  "cd te{st} && node t.test.mjs",
  "cd '~test' && node t.test.mjs",
  "cd \\~test && node t.test.mjs",
  "node other/{t.test.mjs}",
  "cd a; cd b; cd c; cd d; cd e; cd f; cd g; node other/t.test.mjs",
]) {
  test(cmd, () => assert.equal(commandRunsFile(cmd, "test/t.test.mjs"), false));
}
