import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runEnvironmentPreflight } from "../server/env-preflight.mjs";
import { installFakeDocker, makeRepo, tmpRoot } from "./helpers/realign.mjs";

test("preflight reports each service when Compose readiness fails", async (t) => {
  const root = tmpRoot("rt-preflight-partial-start-");
  const originalPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = originalPath;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const stateDir = path.join(root, "state");
  const model = {
    services: {
      web: { build: { context: "." } },
      api: { build: { context: "." } },
    },
  };
  const repo = makeRepo(root, "repo", {
    stateDir,
    recipeOverrides: { compose: model, services: ["web", "api"] },
  });
  const docker = installFakeDocker(root, {
    model,
    fail: { up: { status: 1, stderr: "api failed its health check\n" } },
    ps: [
      { ID: "c-web", Service: "web", State: "running", Health: "healthy" },
      { ID: "c-api", Service: "api", State: "running", Health: "unhealthy" },
    ],
  });

  const result = await runEnvironmentPreflight({
    repos: { repo },
    pathEnv: process.env.PATH,
    stateDir,
  });

  assert.equal(result.ok, false);
  assert.equal(docker.calls().filter(({ sub }) => sub === "down").length, 1);
  const start = result.environment.find(({ kind, item }) => kind === "deployment" && item === "start");
  assert.equal(start?.ok, false);
  assert.match(start.detail, /api failed its health check/);
  assert.deepEqual(
    Object.fromEntries(result.environment
      .filter(({ kind }) => kind === "service")
      .map(({ item, ok }) => [item, ok])),
    { web: true, api: false },
  );
});
