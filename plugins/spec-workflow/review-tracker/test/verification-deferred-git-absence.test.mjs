import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { installFakeDocker, makeRepo } from "./helpers/realign.mjs";
import { commandClaim } from "../server/orbstack.mjs";
import { runEnvironmentPreflight } from "../server/env-preflight.mjs";

test("P-13.4 deferred preflight preserves the Git-absence block", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), ".deferred-no-git-")));
  const { PATH, TMPDIR } = process.env;
  t.after(() => {
    process.env.PATH = PATH;
    if (TMPDIR === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = TMPDIR;
    fs.rmSync(root, { recursive: true, force: true });
  });
  process.env.TMPDIR = root;

  const stateDir = path.join(root, "state");
  const repo = makeRepo(root, "repo", {
    stateDir,
    files: { "scripts/check.sh": "git diff --name-only HEAD\n" },
  });
  const cmd = "sh scripts/check.sh";
  const claim = commandClaim(cmd);
  const dock = installFakeDocker(root, {
    exec: [{
      when: `web ${cmd}`,
      status: 1,
      stdout: "not ok 1 - changed files check\n# fail 1\n",
      stderr: "fatal: not a git repository (or any of the parent directories): .git\n",
    }],
  });

  const result = await runEnvironmentPreflight({
    repos: { repo },
    stateDir,
    pathEnv: process.env.PATH,
    verification: [{
      cmd, claim, state: "deferred", waiting_on: ["T-1"],
      definition: {
        service: "web", argv: ["sh", "scripts/check.sh"],
        expected: "changed files check passed", observation: "changed files check passed",
      },
    }],
  });
  assert.equal(dock.calls().filter((call) => call.sub === "exec").length, 1);
  const row = result.environment.find((item) => item.claim === claim);
  assert.equal(row.disposition, "blocked", JSON.stringify(row));
  assert.equal(result.ok, false);
  assert.match(row.detail, /needs repository history: read the tracker-supplied changed-file list/);
});
