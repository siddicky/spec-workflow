import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpRoot, makeRepo, installFakeDocker, write } from "./helpers/realign.mjs";

test("a workspace review cannot replace conflicting approved recipes with a Compose file", async () => {
  const root = tmpRoot("rt-workspace-union-");
  const stateDir = path.join(root, "state");
  const workspace = path.join(root, "workspace");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;

  // Both repos have an approved recipe defining the same service, web.
  makeRepo(workspace, "alpha", { stateDir });
  makeRepo(workspace, "beta", { stateDir });
  write(path.join(workspace, ".spec-workspace.json"), { id: "union-review" });
  installFakeDocker(root);

  const { tools } = await import("../server/review-tracker.mjs");
  const { run_id } = await tools.create_run.run({
    name: "workspace union review",
    workspace,
    base_dir: workspace,
    lanes: ["codex", "claude-blind"],
    runtime: {},
    confirmation_scope: "full",
    review_contract_version: 0,
  });

  let deployment;
  try {
    await assert.rejects(async () => {
      deployment = await tools.start_deployment.run({
        run_id,
        compose_file: "alpha/compose.yaml",
      });
    }, /service name web is defined by both alpha and beta|approved (?:environment )?recipe is the only source/);
  } finally {
    if (deployment) {
      await tools.stop_deployment.run({ run_id, deployment_id: deployment.deployment_id });
    }
  }
});
