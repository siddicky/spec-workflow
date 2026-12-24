import assert from "node:assert/strict";
import { test } from "node:test";
import { commandRunsFile } from "../bin/check-delta.mjs";

const cases = [
  ["quoted dollar sign in an assignment", "TEST_FILE='other/$literal/t.test.mjs' node --test 'other/$literal/t.test.mjs'"],
  ["quoted braces in a loop word", `for file in 'other/{tag}/t.test.mjs'; do node --test "$file"; done`],
  ["quoted braces in a here-string", "node --test other/t.test.mjs <<< 'other/{tag}/t.test.mjs'"],
  ["unrelated shell after a here-document", "node --test other/t.test.mjs <<'EOF'\nother/t.test.mjs\nEOF\nbash -c true"],
  ["the word cd in a here-string", "node --test other/t.test.mjs <<< 'cd other; node other/t.test.mjs'"],
  ["env invokes a printer", "node --test other/t.test.mjs && env printf '%s\\n' sh -c 'node other/t.test.mjs'"],
  ["command invokes a printer", "node --test other/t.test.mjs && command printf '%s\\n' sh -c 'node other/t.test.mjs'"],
  ["builtin invokes a printer", "node --test other/t.test.mjs && builtin printf '%s\\n' sh -c 'node other/t.test.mjs'"],
  ["empty literal cd preserves the folder", "cd '' && node --test other/t.test.mjs"],
];

for (const [title, cmd] of cases) {
  test(title, () => assert.equal(commandRunsFile(cmd, "test/t.test.mjs"), false, cmd));
}
