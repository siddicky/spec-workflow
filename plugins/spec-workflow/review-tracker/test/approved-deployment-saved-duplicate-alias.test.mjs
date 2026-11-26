import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpRoot, makeRepo, installFakeDocker, read, write } from "./helpers/realign.mjs";

test("a saved workspace review preserves collisions between aliases of one checkout", async () => {
  const root = tmpRoot("rt-saved-duplicate-alias-");
  const stateDir = path.join(root, "state");
  const workspace = path.join(root, "workspace");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;

  makeRepo(workspace, "app", { stateDir });
  write(path.join(workspace, ".spec-workspace.json"), {
    id: "duplicate-alias",
    repos: { alternate: "app" },
  });
  const docker = installFakeDocker(root);
  const { tools } = await import("../server/review-tracker.mjs");
  const { run_id, tracker_file } = await tools.create_run.run({
    name: "saved duplicate alias",
    workspace,
    base_dir: workspace,
    lanes: ["codex", "claude-blind"],
    runtime: {},
    confirmation_scope: "full",
    review_contract_version: 0,
  });
  const collision = /service name web is defined by both alternate and app/;
  await assert.rejects(tools.start_deployment.run({ run_id }), collision);

  const saved = read(tracker_file);
  for (const repo of saved.runtime_baseline.repos) delete repo.alias;
  write(tracker_file, saved);

  const before = docker.calls().length;
  let deployment;
  try {
    await assert.rejects(async () => {
      deployment = await tools.start_deployment.run({ run_id });
    }, collision);
    assert.equal(docker.calls().length, before);
  } finally {
    if (deployment) {
      await tools.stop_deployment.run({ run_id, deployment_id: deployment.deployment_id });
    }
  }
});
