import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { blockedReason } from "../companions/_shared/no-test-run.mjs";

let T;
after(() => T?.cleanup());
T = setupTestEnv("rt-runner-boundary-");
delete process.env.SPEC_RALPH_ALLOW_FULL_SUITE;

test("files in a sibling worktree cannot narrow the current worktree's guard", async (t) => {
  const cwd = path.join(T.root, "lane");
  const sibling = path.join(T.root, "sibling");
  for (const dir of [cwd, sibling]) fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  for (let i = 0; i < 16; i++) fs.writeFileSync(path.join(cwd, `t${i}.test.js`), "");
  fs.symlinkSync(sibling, path.join(cwd, "linked"), "dir");

  const externalFile = path.join(sibling, "outside.test.js");
  const commands = [
    "jest ../sibling/outside.test.js",
    `jest "${externalFile}"`,
    "jest --root ../sibling outside.test.js",
    "jest linked/outside.test.js",
  ];
  const before = commands.map((command) => blockedReason(command, cwd));
  fs.writeFileSync(externalFile, "");

  for (const [index, command] of commands.entries()) {
    await t.test(command, () => {
      assert.equal(blockedReason(command, cwd), before[index]);
    });
  }
});
