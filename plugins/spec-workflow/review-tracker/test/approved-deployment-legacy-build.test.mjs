import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { loadRecipe } from "../server/environment.mjs";
import { tmpRoot, makeRepo, installFakeDocker, writePlan } from "./helpers/realign.mjs";

test("a legacy build lane uses its currently approved recipe", async () => {
  const root = tmpRoot("rt-approved-legacy-build-");
  const stateDir = path.join(root, "state");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
  const repo = makeRepo(root, "repo", { stateDir });
  const plan = writePlan(root, "legacy", { steps: 1 });
  installFakeDocker(root);
  const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
  setLegacyRules(true);
  const { run_id } = await tools.create_impl_run.run({
    repo,
    plan_path: plan,
    path_env: process.env.PATH,
    qa_mcp_servers: { playwright: null },
    runtime: {},
  });
  await tools.route_wave.run({ run_id, candidates: [{ task_id: "T-1" }] });
  const lane = await tools.assign_lane_iteration.run({ run_id, task_id: "T-1" });
  const result = spawnSync("/bin/sh", ["-c", lane.command], {
    encoding: "utf8",
    timeout: 120000,
    env: {
      ...process.env,
      SPEC_RALPH_EXECUTOR_CMD: "mkdir -p src && echo 1 > src/f1.txt",
    },
  });
  assert.equal(result.status, 0, result.stderr);

  const deployment = await tools.start_deployment.run({ run_id, lane_id: lane.lane_id });
  try {
    assert.equal(deployment.environment_sha256, loadRecipe(repo).sha256);
  } finally {
    await tools.stop_deployment.run({ run_id, deployment_id: deployment.deployment_id });
  }
});
