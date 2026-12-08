import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { snapshot } from "../server/orbstack.mjs";
import { git, makeRepo, tmpRoot } from "./helpers/realign.mjs";

test("a setup-installed entry point pointing within its worktree runs from the snapshot", (t) => {
  const root = tmpRoot("rt-snapshot-setup-link-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const setup = [
    "mkdir -p node_modules/.bin node_modules/eslint/bin",
    `printf '%s\\n' '#!/bin/sh' 'echo "eslint ok $1"' > node_modules/eslint/bin/eslint`,
    "chmod +x node_modules/eslint/bin/eslint",
    'ln -s "$PWD/node_modules/eslint/bin/eslint" node_modules/.bin/eslint',
  ].join(" && ");
  const repo = makeRepo(root, "repo", {
    stateDir: path.join(root, "state"),
    files: { ".gitignore": "/node_modules/\n", "src/index.js": "" },
    recipeOverrides: { setup_cmds: [setup] },
  });
  const tree = path.join(root, "worktree");
  git(repo, "worktree", "add", "-q", "--detach", tree);
  const cmd = "./node_modules/.bin/eslint src";
  assert.equal(fs.existsSync(path.join(tree, "node_modules")), false);
  execFileSync("/bin/sh", ["-c", setup], { cwd: tree });
  assert.equal(git(tree, "check-ignore", "node_modules/.bin/eslint"), "node_modules/.bin/eslint");
  assert.equal(execFileSync("/bin/sh", ["-c", cmd], { cwd: tree, encoding: "utf8" }), "eslint ok src\n");

  const deployed = path.join(root, "source");
  snapshot([{ dir: tree }], deployed, { setupOutput: true });
  const ran = spawnSync("/bin/sh", ["-c", cmd], { cwd: deployed, encoding: "utf8" });
  assert.deepEqual([ran.status, ran.stdout], [0, "eslint ok src\n"], ran.stderr);
});
