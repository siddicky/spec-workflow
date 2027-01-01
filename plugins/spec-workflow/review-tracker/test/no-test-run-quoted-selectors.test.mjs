import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { blockedReason } from "../companions/_shared/no-test-run.mjs";

let T;
after(() => T?.cleanup());
T = setupTestEnv("rt-quoted-selectors-");
delete process.env.SPEC_RALPH_ALLOW_FULL_SUITE;

test("quoted selector arguments retain their literal content", async (t) => {
  fs.mkdirSync(path.join(T.root, ".git"));
  for (let i = 0; i < 16; i++) fs.writeFileSync(path.join(T.root, `t${i}.test.js`), "");

  for (const command of [
    "jest -t '#checkout'",
    "jest --testNamePattern '> checkout'",
    "vitest -t '( )'",
  ]) {
    await t.test(command, () => {
      assert.equal(blockedReason(command, T.root), null);
    });
  }
});
