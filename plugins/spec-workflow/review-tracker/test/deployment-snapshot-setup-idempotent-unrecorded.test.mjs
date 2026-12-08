import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { snapshot } from "../server/orbstack.mjs";
import { observingSetup } from "../server/setup-output.mjs";
import { git, makeRepo, tmpRoot } from "./helpers/realign.mjs";

test("an idempotent setup retry preserves an executable from an unrecorded install", async (t) => {
  const root = tmpRoot("rt-setup-idempotent-unrecorded-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const setup = [
    "mkdir -p node_modules/.bin",
    "if [ ! -e node_modules/.bin/eslint ]; then",
    `  printf '%s\\n' '#!/bin/sh' 'echo "eslint ok $1"' > node_modules/.bin/eslint &&`,
    "  chmod +x node_modules/.bin/eslint",
    "fi",
  ].join("\n");
  const repo = makeRepo(root, "repo", {
    stateDir: path.join(root, "state"),
    files: { ".gitignore": "/node_modules/\n", "src/index.js": "" },
    recipeOverrides: { setup_cmds: [setup] },
  });
  const tree = path.join(root, "lane");
  git(repo, "worktree", "add", "-q", "--detach", tree);

  const install = () => execFileSync("/bin/sh", ["-c", setup], { cwd: tree });
  const check = (cwd) => {
    const run = spawnSync("/bin/sh", ["-c", "./node_modules/.bin/eslint src"], { cwd, encoding: "utf8" });
    assert.deepEqual([run.status, run.stdout], [0, "eslint ok src\n"], run.stderr);
  };

  assert.equal(fs.existsSync(path.join(tree, "node_modules/.bin/eslint")), false);
  install();
  await observingSetup([{ dir: tree, secretFiles: [] }], install);
  check(tree);

  const deployed = path.join(root, "source");
  snapshot([{ dir: tree }], deployed, { setupOutput: true });
  check(deployed);
});
