import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runEnvironmentPreflight } from "../server/env-preflight.mjs";
import { makeRepo, tmpRoot, write } from "./helpers/realign.mjs";

test("an ignored tool-probe cache stays out of a deployment with no setup commands", async (t) => {
  const root = tmpRoot("rt-snapshot-no-setup-");
  const stateDir = path.join(root, "state");
  const docker = path.join(root, "bin", "docker");
  const previousPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = previousPath;
    fs.rmSync(root, { recursive: true, force: true });
  });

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
  const ran = spawnSync(argv[0], argv.slice(1), { stdio: "inherit" });
  process.exitCode = ran.status ?? 127;
} else if (!args.includes("up") && !args.includes("down")) {
  process.exitCode = 1;
}
`);
  fs.chmodSync(docker, 0o755);
  process.env.PATH = `${path.dirname(docker)}${path.delimiter}${previousPath}`;

  const repo = makeRepo(root, "repo", {
    stateDir,
    files: { ".gitignore": "/fixture-cache.log\n" },
    recipeOverrides: {
      setup_cmds: [],
      tools: [{
        name: "writes-cache",
        argv: ["/bin/sh", "-c", "printf 'tool cache\\n' > fixture-cache.log"],
      }],
    },
  });
  const cmd = "test ! -e fixture-cache.log && echo clean";
  const argv = ["/bin/sh", "-c", cmd];
  assert.equal(execFileSync(argv[0], argv.slice(1), { cwd: repo, encoding: "utf8" }), "clean\n");

  const result = await runEnvironmentPreflight({
    repos: { repo },
    stateDir,
    pathEnv: process.env.PATH,
    verification: [{
      cmd,
      definition: { service: "web", argv, expected: "clean", observation: "the snapshot is clean" },
    }],
  });
  const tool = result.environment.find((row) => row.kind === "tool" && row.item === "writes-cache");
  assert.equal(tool?.ok, true, JSON.stringify(result.environment));
  const row = result.environment.find((item) => item.kind === "verification" && item.item === cmd);
  assert.deepEqual([row?.disposition, row?.exit], ["ready", 0], JSON.stringify(row));
});
