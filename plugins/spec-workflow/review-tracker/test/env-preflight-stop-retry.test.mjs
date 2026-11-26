import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  claimsOf, installFakeDocker, makeRepo, runtimeFor, tmpRoot, writePlan,
} from "./helpers/realign.mjs";

test("stop_deployment retries a preflight cleanup after Docker recovers", async (t) => {
  const root = tmpRoot("rt-preflight-stop-retry-");
  const stateDir = path.join(root, "state");
  const repo = makeRepo(root, "repo", { stateDir });
  const plan = writePlan(root, "retry");
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  const docker = installFakeDocker(root, {
    fail: { down: { status: 1, stderr: "down failed\n" } },
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const { tools } = await import("../server/review-tracker.mjs");
  const preflight = await tools.preflight_impl_run.run({
    repo,
    plan_path: plan,
    path_env: process.env.PATH,
    runtime: runtimeFor(claimsOf()),
    qa_mcp_servers: { playwright: null },
  });
  assert.equal(preflight.ready, false, JSON.stringify(preflight));
  const stop = preflight.environment.find((row) =>
    row.kind === "deployment" && row.item === "stop");
  assert.equal(stop?.ok, false);
  const kept = /kept in (\S+)/.exec(stop.detail)?.[1];
  assert.ok(kept, stop.detail);
  t.after(() => fs.rmSync(kept, { recursive: true, force: true }));

  const deployments = path.join(kept, "orbstack");
  const [runId] = fs.readdirSync(deployments);
  const [deploymentId] = fs.readdirSync(path.join(deployments, runId));
  assert.equal(docker.calls().filter(({ sub }) => sub === "down").length, 1);
  docker.setControl({});

  const retried = await tools.stop_deployment.run({
    run_id: runId,
    deployment_id: deploymentId,
  });
  assert.equal(retried.status, "stopped");
  assert.equal(docker.calls().filter(({ sub }) => sub === "down").length, 2);
});
