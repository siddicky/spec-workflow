import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { blockedReason } from "../companions/_shared/no-test-run.mjs";

let T;
after(() => T?.cleanup());
T = setupTestEnv("rt-symlink-directory-");
delete process.env.SPEC_RALPH_ALLOW_FULL_SUITE;

test("paths through a sibling checkout cannot narrow or resize the lane suite", async (t) => {
  const lane = path.join(T.root, "lane");
  const sibling = path.join(T.root, "sibling");
  for (const repo of [lane, sibling]) {
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  }
  for (let i = 0; i < 16; i++) {
    fs.writeFileSync(path.join(lane, `t${i}.test.js`), "");
  }
  fs.writeFileSync(path.join(T.root, "t0.test.js"), "");
  fs.symlinkSync(sibling, path.join(lane, "linked"), "dir");

  await t.test("changing sibling tests leaves the decision unchanged", () => {
    const command = "cd linked && jest";
    const before = blockedReason(command, lane);
    for (let i = 0; i < 16; i++) {
      fs.writeFileSync(path.join(sibling, `outside${i}.test.js`), "");
    }
    assert.equal(blockedReason(command, lane), before);
  });

  await t.test("a parent component after a symlink stays external", () => {
    assert.match(blockedReason("jest linked/../t0.test.js", lane) ?? "", /reachable-tests\.mjs/);
  });
});
