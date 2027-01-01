import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { blockedReason } from "../companions/_shared/no-test-run.mjs";

let T;
after(() => T?.cleanup());
T = setupTestEnv("rt-jest-boolean-");
delete process.env.SPEC_RALPH_ALLOW_FULL_SUITE;

test("Jest escape hatches depend on whether the option is enabled", async (t) => {
  fs.mkdirSync(path.join(T.root, ".git"));
  fs.mkdirSync(path.join(T.root, "tests"));
  for (let i = 0; i < 16; i++) fs.writeFileSync(path.join(T.root, "tests", `t${i}.test.js`), "");

  for (const [command, allowed] of [
    ["jest --onlyChanged=false", false],
    ["jest --findRelatedTests=false tests", false],
    ["jest --listTests --no-listTests", false],
    ["jest --listTests=true", true],
  ]) {
    await t.test(command, () => {
      const reason = blockedReason(command, T.root);
      if (allowed) assert.equal(reason, null);
      else assert.match(reason ?? "", /reachable-tests\.mjs/);
    });
  }
});
