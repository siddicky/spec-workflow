import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { blockedReason } from "../companions/_shared/no-test-run.mjs";

test("directory selection stops at the nested checkout's outgoing link", async (t) => {
  const workspace = fs.mkdtempSync(path.join(process.cwd(), ".nested-boundary-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  delete process.env.SPEC_RALPH_ALLOW_FULL_SUITE;

  const web = path.join(workspace, "web");
  const nested = path.join(workspace, "nested");
  for (const repo of [workspace, web, nested]) {
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  }

  fs.mkdirSync(path.join(nested, "deep"));
  fs.mkdirSync(path.join(workspace, "shared"));
  const outsideLink = path.join(workspace, "shared-alias");
  fs.symlinkSync("shared", outsideLink);
  fs.symlinkSync("../../shared-alias", path.join(nested, "deep", "export"));
  fs.symlinkSync("nested/deep/export", path.join(workspace, "entry"));

  for (const command of ["pnpm -C ../entry vitest", "cd ../entry && vitest"]) {
    await t.test(command, (caseTest) => {
      const reads = [];
      const readlink = fs.readlinkSync;
      caseTest.mock.method(fs, "readlinkSync", (...args) => {
        const target = readlink(...args);
        if (args[0] === outsideLink) reads.push(target);
        return target;
      });

      blockedReason(command, web);
      assert.deepEqual(reads, [], "read a link beyond the nested worktree");
    });
  }
});
