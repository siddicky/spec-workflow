import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpRoot, makeRepo, installFakeDocker } from "./helpers/realign.mjs";

test("a review without an approved recipe still discovers Compose", async () => {
  const root = tmpRoot("rt-legacy-deployment-");
  const stateDir = path.join(root, "state");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
  const repo = makeRepo(root, "legacy", { stateDir, recipe: "none" });
  const docker = installFakeDocker(root);
  const { tools } = await import("../server/review-tracker.mjs");
  const { run_id } = await tools.create_run.run({
    name: "legacy runtime",
    base_dir: repo,
    lanes: ["codex", "claude-blind"],
    runtime: { approved: true },
    confirmation_scope: "full",
    review_contract_version: 0,
  });

  const started = await tools.start_deployment.run({ run_id });
  try {
    assert.equal(started.status, "ready");
    assert.equal(started.environment_sha256, undefined);
    const config = docker.calls().find((call) => call.sub === "config");
    assert.equal(path.basename(config.args[config.args.indexOf("-f") + 1]), "compose.yaml");
  } finally {
    await tools.stop_deployment.run({ run_id, deployment_id: started.deployment_id });
  }
});
