import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { snapshot } from "../server/orbstack.mjs";
import { observingSetup } from "../server/setup-output.mjs";
import { git, makeRepo, tmpRoot } from "./helpers/realign.mjs";

test("the setup-installed executable runs from the snapshot after an installation retry", async (t) => {
  const root = tmpRoot("rt-snapshot-setup-retry-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const setup = [
    "mkdir -p node_modules/.bin",
    "rm -f node_modules/.bin/eslint",
    `printf '%s\\n' '#!/bin/sh' 'echo "eslint ok $1"' > node_modules/.bin/eslint`,
    "chmod +x node_modules/.bin/eslint",
  ].join(" && ");
  const repo = makeRepo(root, "repo", {
    stateDir: path.join(root, "state"),
    files: { ".gitignore": "/node_modules/\n", "src/index.js": "" },
    recipeOverrides: { setup_cmds: [setup] },
  });
  const tree = path.join(root, "lane");
  git(repo, "worktree", "add", "-q", "-b", "fixture-lane", tree);

  const argv = ["-c", "./node_modules/.bin/eslint src"];
  const install = () => observingSetup([{ dir: tree, secretFiles: [] }], () => {
    execFileSync("/bin/sh", ["-c", setup], { cwd: tree });
  });
  const check = (cwd) => {
    const ran = spawnSync("/bin/sh", argv, { cwd, encoding: "utf8" });
    assert.deepEqual([ran.status, ran.stdout], [0, "eslint ok src\n"], ran.stderr);
  };

  assert.equal(fs.existsSync(path.join(tree, "node_modules/.bin/eslint")), false);
  await install();
  const first = path.join(root, "first-snapshot");
  snapshot([{ dir: tree }], first, { setupOutput: true });
  check(first);

  git(tree, "reset", "--hard");
  git(tree, "clean", "-fd");
  assert.equal(fs.existsSync(path.join(tree, "node_modules/.bin/eslint")), true);
  await install();
  check(tree);

  const retry = path.join(root, "retry-snapshot");
  snapshot([{ dir: tree }], retry, { setupOutput: true });
  check(retry);
});
