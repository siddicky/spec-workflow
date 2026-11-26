import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpRoot, makeRepo, installFakeDocker, read, write } from "./helpers/realign.mjs";

test("an existing workspace review without approved recipes still discovers Compose", async () => {
  const root = tmpRoot("rt-existing-workspace-");
  const stateDir = path.join(root, "state");
  const workspace = path.join(root, "workspace");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
  makeRepo(workspace, "app", { stateDir, recipe: "none" });
  write(path.join(workspace, ".spec-workspace.json"), { id: "existing-review" });
  write(path.join(workspace, "compose.yaml"), "services:\n  web:\n    build: ./app\n");
  const docker = installFakeDocker(root);
  const { tools } = await import("../server/review-tracker.mjs");
  const { run_id, tracker_file } = await tools.create_run.run({
    name: "existing workspace review",
    workspace,
    base_dir: workspace,
    lanes: ["codex", "claude-blind"],
    runtime: { compose_file: "app/compose.yaml" },
    confirmation_scope: "full",
    review_contract_version: 0,
  });

  const state = read(tracker_file);
  for (const repo of state.runtime_baseline.repos) delete repo.alias;
  write(tracker_file, state);

  const deployment = await tools.start_deployment.run({ run_id });
  try {
    assert.equal(deployment.status, "ready");
    assert.equal(deployment.environment_sha256, undefined);
    const config = docker.calls().find((call) => call.sub === "config");
    assert.equal(path.basename(config.args[config.args.indexOf("-f") + 1]), "compose.yaml");
  } finally {
    await tools.stop_deployment.run({ run_id, deployment_id: deployment.deployment_id });
  }
});
