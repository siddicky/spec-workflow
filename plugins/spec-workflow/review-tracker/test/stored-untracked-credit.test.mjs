import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { storedTestRow } from "../bin/lane-iter.mjs";
import { environmentReceipt } from "../bin/check-delta.mjs";

let root;
after(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

test("a stored test cannot credit an untracked fix to a committed head", async (t) => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "stored-untracked-"));
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  const git = (...args) => {
    const run = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "README.md"), "base\n");
  git("add", "README.md");
  git("-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "-qm", "base");
  const head = git("rev-parse", "HEAD");
  assert.equal(git("ls-tree", "--name-only", head, "src/fixed.txt"), "");

  const source = `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
test("the fix is committed", () => assert.equal(fs.existsSync("src/fixed.txt"), true));
`;
  const content_file = path.join(root, "stored.src");
  fs.writeFileSync(content_file, source);
  fs.mkdirSync(path.join(repo, "src"));
  fs.writeFileSync(path.join(repo, "src/fixed.txt"), "untracked\n");

  const stored = {
    id: "R-1",
    file: "test/reviewer.test.mjs",
    cmd: "node --test test/reviewer.test.mjs",
    content_file,
    content_sha256: createHash("sha256").update(source).digest("hex"),
    failed_tests: ["the fix is committed"],
  };
  for (const stage of ["reviewer test", "merge"]) {
    await t.test(stage, async () => {
      const row = await storedTestRow(
        { ac: "repro R-1", repro: "R-1" },
        stored,
        head,
        {
          dir: repo,
          stage,
          log: path.join(root, `${stage.replaceAll(" ", "-")}.log`),
          pathEnv: process.env.PATH,
          environment: environmentReceipt(repo, process.env.PATH, []),
          identify: () => undefined,
        },
      );
      assert.ok(row.executed_count > 0);
      assert.notEqual(
        row.exit === 0 && row.acceptance_valid !== false,
        true,
        "the committed head has no src/fixed.txt",
      );
    });
  }
});
