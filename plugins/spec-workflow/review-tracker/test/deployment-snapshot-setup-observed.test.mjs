// A deployment snapshot gains exactly the files the recipe's setup_cmds produce in one clean run at snapshot time (KI-5),
// and no other ignored file of the worktree: not a tool's cache, not a file written after setup, not a secret file. The
// setup output is never read from the worktree where the tracker ran setup, so it does not depend on that worktree's
// history. An entry point npm-style linked by absolute path inside the tree runs from the snapshot.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runEnvironmentPreflight } from "../server/env-preflight.mjs";
import { snapshot } from "../server/orbstack.mjs";
import { observingSetup } from "../server/setup-output.mjs";
import { git, makeRepo, tmpRoot, write } from "./helpers/realign.mjs";

const SETUP = [
  "mkdir -p node_modules/.bin node_modules/eslint/bin",
  `printf '%s\\n' '#!/bin/sh' 'echo "eslint ok $1"' > node_modules/eslint/bin/eslint`,
  "chmod +x node_modules/eslint/bin/eslint",
  'ln -s "$PWD/node_modules/eslint/bin/eslint" node_modules/.bin/eslint',
].join(" && ");

test("preflight's deployment holds the setup-installed entry point and not the cache a tool probe wrote", async (t) => {
  const root = tmpRoot("rt-snapshot-setup-observed-");
  const stateDir = path.join(root, "state");
  const docker = path.join(root, "bin", "docker");
  const previousPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = previousPath;
    fs.rmSync(root, { recursive: true, force: true });
  });
  // `exec` runs the argv in the Compose project directory, the deployed tree
  write(docker, `#!/usr/bin/env node
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
if (args.includes("config")) {
  process.stdout.write(fs.readFileSync(args[args.indexOf("-f") + 1]));
} else if (args.includes("ps")) {
  console.log(JSON.stringify([{ ID: "fixture", Service: "web", State: "running" }]));
} else if (args.includes("exec")) {
  const argv = args.slice(args.indexOf("web", args.indexOf("exec")) + 1);
  const ran = spawnSync(argv[0], argv.slice(1), { stdio: "inherit", cwd: args[args.indexOf("--project-directory") + 1] });
  process.exitCode = ran.status ?? 127;
} else if (!args.includes("up") && !args.includes("down")) {
  process.exitCode = 1;
}
`);
  fs.chmodSync(docker, 0o755);
  process.env.PATH = `${path.dirname(docker)}${path.delimiter}${previousPath}`;

  const repo = makeRepo(root, "repo", {
    stateDir,
    files: { ".gitignore": "/node_modules/\n/fixture-cache.log\n", "src/index.js": "" },
    recipeOverrides: {
      setup_cmds: [SETUP],
      tools: [{ name: "writes-cache", argv: ["/bin/sh", "-c", "printf 'tool cache\\n' > fixture-cache.log"] }],
    },
  });
  const cmd = "test ! -e fixture-cache.log && ./node_modules/.bin/eslint src";
  const argv = ["/bin/sh", "-c", cmd];
  const result = await runEnvironmentPreflight({
    repos: { repo },
    stateDir,
    pathEnv: process.env.PATH,
    verification: [{ cmd, definition: { service: "web", argv, expected: "eslint ok src", observation: "eslint runs on a clean snapshot" } }],
  });
  assert.ok(result.environment.filter((row) => ["setup_cmd", "tool"].includes(row.kind)).every((row) => row.ok), JSON.stringify(result.environment));
  const row = result.environment.find((item) => item.kind === "verification" && item.item === cmd);
  assert.deepEqual([row?.disposition, row?.exit], ["ready", 0], JSON.stringify(row));
});

test("a worktree's snapshot gains the clean run's setup output; no stray, later or secret ignored file enters", async (t) => {
  const root = tmpRoot("rt-snapshot-setup-recorded-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runs = path.join(root, "setup-runs");
  // each run of setup notes where it ran and whether it could read the secret file
  const setup = `${SETUP} && { pwd -P; cat .env; } >> '${runs}'`;
  const repo = makeRepo(root, "repo", {
    stateDir: path.join(root, "state"),
    files: { ".gitignore": "/node_modules/\n*.log\n.env\n", "src/index.js": "" },
    recipeOverrides: { setup_cmds: [setup], secret_files: [".env"] },
  });
  const tree = path.join(root, "worktree");
  git(repo, "worktree", "add", "-q", "--detach", tree);
  write(path.join(tree, ".env"), "token=fixture\n");
  // a stray ignored file present before setup, as a lane's worktree may hold one
  write(path.join(tree, "before.log"), "before\n");
  await observingSetup([{ dir: tree, secretFiles: [".env"] }], async () => { execFileSync("/bin/sh", ["-c", setup], { cwd: tree }); });
  write(path.join(tree, "after.log"), "after\n");
  write(path.join(tree, "node_modules", ".cache", "x"), "cache\n");

  const deployed = path.join(root, "source");
  snapshot([{ dir: tree }], deployed, { setupOutput: true });
  const lines = fs.readFileSync(runs, "utf8").trim().split("\n");
  assert.equal(lines.length, 4, "setup ran where the tracker ran it and once more for the snapshot");
  assert.deepEqual([lines[0], lines[1], lines[3]], [fs.realpathSync(tree), "token=fixture", "token=fixture"], "both runs read the secret file");
  assert.notEqual(lines[2], fs.realpathSync(tree), "the snapshot's run is not in the worktree");
  assert.equal(fs.existsSync(lines[2]), false, "the clean tree is removed");
  for (const name of ["before.log", "after.log", ".env", "node_modules/.cache/x"]) assert.equal(fs.existsSync(path.join(deployed, name)), false, `${name} is not in the snapshot`);
  assert.ok(!path.isAbsolute(fs.readlinkSync(path.join(deployed, "node_modules/.bin/eslint"))), "the link is written relative");
  const ran = spawnSync("/bin/sh", ["-c", "./node_modules/.bin/eslint src"], { cwd: deployed, encoding: "utf8" });
  assert.deepEqual([ran.status, ran.stdout], [0, "eslint ok src\n"], ran.stderr);
});
