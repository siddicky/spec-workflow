import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runEnvironmentPreflight } from "../server/env-preflight.mjs";
import { installFakeDocker, makeRepo, tmpRoot } from "./helpers/realign.mjs";

test("preflight reports successful deployment cleanup in its environment results", async (t) => {
  const root = tmpRoot("rt-preflight-stop-result-");
  const originalPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = originalPath;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const stateDir = path.join(root, "state");
  const repo = makeRepo(root, "repo", { stateDir });
  const docker = installFakeDocker(root);
  const result = await runEnvironmentPreflight({
    repos: { repo },
    pathEnv: process.env.PATH,
    stateDir,
  });

  assert.equal(result.ok, true);
  assert.equal(docker.calls().filter(({ sub }) => sub === "down").length, 1);
  assert.deepEqual(
    result.environment
      .filter(({ kind, item }) => kind === "deployment" && item === "stop")
      .map(({ ok }) => ok),
    [true],
  );
});
