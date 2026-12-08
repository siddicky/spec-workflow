// A deployment snapshot of a worktree whose setup output was never recorded observes the recipe's setup_cmds itself
// (orbstack.mjs copySetupOutput). A setup command that needs Git metadata (as `npm ci` does through a `prepare` script, or
// husky, or a tool that stamps the revision) must succeed there too, so its output (an ESLint entry point) reaches the
// deployed tree and runs, instead of the deployment missing it and the check exiting 127 (KI-5, setup half).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { snapshot } from "../server/orbstack.mjs";
import { git, makeRepo, tmpRoot, write } from "./helpers/realign.mjs";

test("a Git-dependent setup's executable runs from a snapshot that observed setup itself", (t) => {
  const root = tmpRoot("rt-snapshot-setup-git-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const setup = [
    "top=$(git rev-parse --show-toplevel)",
    "rev=$(git rev-parse HEAD)",
    'test "$top" = "$(pwd -P)"',
    // the setup sees the worktree's uncommitted change, as it would in the worktree itself
    "! git diff --quiet HEAD -- src/index.js",
    "mkdir -p node_modules/.bin node_modules/eslint/bin",
    `printf '%s\\n' '#!/bin/sh' "echo \\"eslint $rev \\$1\\"" > node_modules/eslint/bin/eslint`,
    "chmod +x node_modules/eslint/bin/eslint",
    "ln -s ../eslint/bin/eslint node_modules/.bin/eslint",
  ].join(" && ");
  const repo = makeRepo(root, "repo", {
    stateDir: path.join(root, "state"),
    files: { ".gitignore": "/node_modules/\n", "src/index.js": "" },
    recipeOverrides: { setup_cmds: [setup] },
  });
  const tree = path.join(root, "worktree");
  git(repo, "worktree", "add", "-q", "--detach", tree);
  const head = git(tree, "rev-parse", "HEAD");
  write(path.join(tree, "src/index.js"), "changed\n");
  const worktrees = () => git(tree, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length;
  const before = worktrees();

  const deployed = path.join(root, "source");
  snapshot([{ dir: tree }], deployed, { setupOutput: true });
  const ran = spawnSync("/bin/sh", ["-c", "./node_modules/.bin/eslint src"], { cwd: deployed, encoding: "utf8" });
  assert.deepEqual([ran.status, ran.stdout], [0, `eslint ${head} src\n`], ran.stderr);
  assert.equal(fs.existsSync(path.join(deployed, ".git")), false, "no Git metadata enters the snapshot");
  assert.equal(fs.existsSync(path.join(tree, "node_modules")), false, "setup did not run in the source worktree");
  assert.equal(worktrees(), before, "the observation worktree is removed");
});
