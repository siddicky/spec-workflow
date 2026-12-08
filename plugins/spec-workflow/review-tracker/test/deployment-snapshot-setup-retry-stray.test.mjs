import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { snapshot } from "../server/orbstack.mjs";
import { observingSetup } from "../server/setup-output.mjs";
import { git, makeRepo, tmpRoot, write } from "./helpers/realign.mjs";

test("a cache written between setup attempts stays outside the snapshot", async (t) => {
  const root = tmpRoot("rt-setup-retry-stray-");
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
    files: { ".gitignore": "/node_modules/\n/fixture-cache.log\n", "src/index.js": "" },
    recipeOverrides: { setup_cmds: [setup] },
  });
  const tree = path.join(root, "lane");
  git(repo, "worktree", "add", "-q", "--detach", tree);

  const moduleUrl = new URL("../server/setup-output.mjs", import.meta.url).href;
  const interrupted = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { execFileSync } from "node:child_process";
    import { observingSetup } from ${JSON.stringify(moduleUrl)};
    await observingSetup([{ dir: ${JSON.stringify(tree)}, secretFiles: [] }], () => {
      execFileSync("/bin/sh", ["-c", ${JSON.stringify(setup)}], { cwd: ${JSON.stringify(tree)} });
      process.exit(9);
    });
  `], { encoding: "utf8" });
  assert.equal(interrupted.status, 9, interrupted.stderr);
  assert.equal(fs.existsSync(path.join(tree, "node_modules/.bin/eslint")), true);

  write(path.join(tree, "fixture-cache.log"), "cache written between attempts\n");
  await observingSetup([{ dir: tree, secretFiles: [] }], () => {
    execFileSync("/bin/sh", ["-c", setup], { cwd: tree });
  });

  const deployed = path.join(root, "source");
  snapshot([{ dir: tree }], deployed, { setupOutput: true });
  const run = spawnSync("/bin/sh", ["-c", "./node_modules/.bin/eslint src"], { cwd: deployed, encoding: "utf8" });
  assert.deepEqual([run.status, run.stdout], [0, "eslint ok src\n"], run.stderr);
  assert.equal(fs.existsSync(path.join(deployed, "fixture-cache.log")), false);
});
