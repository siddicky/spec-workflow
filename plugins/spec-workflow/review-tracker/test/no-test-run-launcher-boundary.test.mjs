import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { blockedReason } from "../companions/_shared/no-test-run.mjs";

test("a launcher directory cannot make the guard count outside its named worktree", (t) => {
  const fixture = fs.mkdtempSync(path.join(process.cwd(), ".launcher-boundary-"));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  delete process.env.SPEC_RALPH_ALLOW_FULL_SUITE;

  const web = path.join(fixture, "workspace", "web");
  const api = path.join(fixture, "workspace", "api");
  const outside = path.join(fixture, "outside");
  for (const repo of [web, api, outside]) {
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  }
  fs.symlinkSync("../../outside", path.join(api, "export"), "dir");

  const commands = [
    "pnpm -C ../api/export vitest",
    "yarn --cwd ../api/export jest",
  ];
  const before = commands.map((command) => blockedReason(command, web));

  for (let index = 1; index <= 16; index++) {
    fs.writeFileSync(path.join(outside, `case${index}.test.js`), "");
  }

  assert.deepEqual(commands.map((command) => blockedReason(command, web)), before);
});
