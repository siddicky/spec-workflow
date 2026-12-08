// A lane's first iteration killed while setup runs leaves setup's output in the worktree with no finished record. The retried
// setup finds those files already present; the deployment snapshot must still hold them (the record describes the setup
// output the worktree holds, not the difference made by the last run), and must not hold an ignored file that was there
// before setup first ran.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { snapshot } from "../server/orbstack.mjs";
import { observingSetup } from "../server/setup-output.mjs";
import { git, makeRepo, tmpRoot } from "./helpers/realign.mjs";

const setupModule = fileURLToPath(new URL("../server/setup-output.mjs", import.meta.url));

test("setup output of an interrupted run is in the snapshot after setup is retried", async (t) => {
  const root = tmpRoot("rt-snapshot-setup-interrupted-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const setup = [
    "mkdir -p node_modules/.bin",
    "rm -f node_modules/.bin/eslint",
    `printf '%s\\n' '#!/bin/sh' 'echo "eslint ok $1"' > node_modules/.bin/eslint`,
    "chmod +x node_modules/.bin/eslint",
  ].join(" && ");
  const repo = makeRepo(root, "repo", {
    stateDir: path.join(root, "state"),
    files: { ".gitignore": "/node_modules/\n/stray.log\n", "src/index.js": "" },
    recipeOverrides: { setup_cmds: [setup] },
  });
  const tree = path.join(root, "lane");
  git(repo, "worktree", "add", "-q", "-b", "fixture-lane", tree);
  fs.writeFileSync(path.join(tree, "stray.log"), "not setup output\n");

  // the first run installs, then its process dies before observingSetup can record (no finally runs on exit)
  const killed = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { observingSetup } from ${JSON.stringify(setupModule)};
    import { execFileSync } from "node:child_process";
    await observingSetup([{ dir: ${JSON.stringify(tree)}, secretFiles: [] }], async () => {
      execFileSync("/bin/sh", ["-c", ${JSON.stringify(setup)}], { cwd: ${JSON.stringify(tree)} });
      process.exit(9);
    });
  `], { encoding: "utf8" });
  assert.equal(killed.status, 9, killed.stderr);
  assert.equal(fs.existsSync(path.join(tree, "node_modules/.bin/eslint")), true);

  await observingSetup([{ dir: tree, secretFiles: [] }], () => {
    execFileSync("/bin/sh", ["-c", setup], { cwd: tree });
  });

  const deployed = path.join(root, "snapshot");
  snapshot([{ dir: tree }], deployed, { setupOutput: true });
  const ran = spawnSync("/bin/sh", ["-c", "./node_modules/.bin/eslint src"], { cwd: deployed, encoding: "utf8" });
  assert.deepEqual([ran.status, ran.stdout], [0, "eslint ok src\n"], ran.stderr);
  assert.equal(fs.existsSync(path.join(deployed, "stray.log")), false);
});

test("a rerun of setup that changes nothing keeps the recorded output, and a removed output file leaves it", async (t) => {
  const root = tmpRoot("rt-snapshot-setup-rerun-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const setup = "mkdir -p node_modules/.bin && test -e node_modules/.bin/tool || { printf '#!/bin/sh\\necho tool ok\\n' > node_modules/.bin/tool && chmod +x node_modules/.bin/tool; }";
  const repo = makeRepo(root, "repo", {
    stateDir: path.join(root, "state"),
    files: { ".gitignore": "/node_modules/\n", "src/index.js": "" },
    recipeOverrides: { setup_cmds: [setup] },
  });
  const tree = path.join(root, "lane");
  git(repo, "worktree", "add", "-q", "-b", "fixture-lane", tree);
  const install = () => observingSetup([{ dir: tree, secretFiles: [] }], () => {
    execFileSync("/bin/sh", ["-c", setup], { cwd: tree });
  });

  await install();
  await install(); // the file is already there: this run adds nothing
  const kept = path.join(root, "kept");
  snapshot([{ dir: tree }], kept, { setupOutput: true });
  assert.equal(spawnSync("/bin/sh", ["-c", "./node_modules/.bin/tool"], { cwd: kept, encoding: "utf8" }).stdout, "tool ok\n");

  fs.rmSync(path.join(tree, "node_modules"), { recursive: true });
  await observingSetup([{ dir: tree, secretFiles: [] }], () => {}); // setup no longer produces it
  const gone = path.join(root, "gone");
  snapshot([{ dir: tree }], gone, { setupOutput: true });
  assert.equal(fs.existsSync(path.join(gone, "node_modules/.bin/tool")), false);
});

test("setup output reinstalled over an unrecorded earlier install is in the snapshot", async (t) => {
  const root = tmpRoot("rt-snapshot-setup-unrecorded-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // like `npm ci`, the setup replaces what an earlier install left
  const setup = [
    "mkdir -p node_modules/.bin",
    "rm -f node_modules/.bin/eslint",
    `printf '%s\\n' '#!/bin/sh' 'echo "eslint ok $1"' > node_modules/.bin/eslint`,
    "chmod +x node_modules/.bin/eslint",
  ].join(" && ");
  const repo = makeRepo(root, "repo", {
    stateDir: path.join(root, "state"),
    files: { ".gitignore": "/node_modules/\n/stray.log\n", "src/index.js": "" },
    recipeOverrides: { setup_cmds: [setup] },
  });
  const tree = path.join(root, "lane");
  git(repo, "worktree", "add", "-q", "-b", "fixture-lane", tree);
  fs.writeFileSync(path.join(tree, "stray.log"), "not setup output\n");
  execFileSync("/bin/sh", ["-c", setup], { cwd: tree }); // an earlier install no record describes

  await observingSetup([{ dir: tree, secretFiles: [] }], () => {
    execFileSync("/bin/sh", ["-c", setup], { cwd: tree });
  });

  const deployed = path.join(root, "snapshot");
  snapshot([{ dir: tree }], deployed, { setupOutput: true });
  const ran = spawnSync("/bin/sh", ["-c", "./node_modules/.bin/eslint src"], { cwd: deployed, encoding: "utf8" });
  assert.deepEqual([ran.status, ran.stdout], [0, "eslint ok src\n"], ran.stderr);
  assert.equal(fs.existsSync(path.join(deployed, "stray.log")), false);
});
