import assert from "node:assert/strict";
import { test } from "node:test";
import { helperScripts } from "../server/defect-files.mjs";

const script = "scripts/t.sh";
for (const [invocation, helper] of [
  ["node scripts/cli.mjs --test", false],
  ["node -- scripts/cli.mjs --test", false],
  ["node --test test/value.test.mjs", true],
]) {
  test(`helper classification for ${invocation}`, () => {
    const rows = [{ cmd: `bash ${script} -- ${invocation}`, executed_count: 1 }];
    assert.equal(helperScripts(rows).has(script), helper);
  });
}
