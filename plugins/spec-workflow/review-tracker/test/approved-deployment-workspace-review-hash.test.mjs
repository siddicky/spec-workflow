import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { loadRecipe } from "../server/environment.mjs";
import { tmpRoot, makeRepo, installFakeDocker, write } from "./helpers/realign.mjs";

test("a workspace review deployment uses declared repo aliases in its environment hash", async () => {
  const root = tmpRoot("rt-workspace-review-hash-");
  const stateDir = path.join(root, "state");
  const workspace = path.join(root, "workspace");
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;

  const alphaService = { build: { context: "." } };
  const deepService = { build: { context: "." } };
  const alpha = makeRepo(workspace, "alpha", {
    stateDir,
    recipeOverrides: {
      compose: { services: { alpha: alphaService } },
      services: ["alpha"],
    },
  });
  const deep = makeRepo(path.join(workspace, "nested"), "deep", {
    stateDir,
    recipeOverrides: {
      compose: { services: { deep: deepService } },
      services: ["deep"],
    },
  });
  write(path.join(workspace, ".spec-workspace.json"), {
    id: "workspace-review",
    repos: { deep: "nested/deep" },
  });
  installFakeDocker(root, {
    model: {
      services: {
        alpha: { build: { context: "alpha" } },
        deep: { build: { context: "nested/deep" } },
      },
    },
  });

  const { tools } = await import("../server/review-tracker.mjs");
  const { run_id } = await tools.create_run.run({
    name: "workspace review hash",
    workspace,
    base_dir: workspace,
    lanes: ["codex", "claude-blind"],
    runtime: {},
    confirmation_scope: "full",
    review_contract_version: 0,
  });
  const expected = createHash("sha256")
    .update([`alpha:${loadRecipe(alpha).sha256}`, `deep:${loadRecipe(deep).sha256}`].join("\n"))
    .digest("hex");
  const deployment = await tools.start_deployment.run({ run_id });
  try {
    assert.equal(deployment.environment_sha256, expected);
  } finally {
    await tools.stop_deployment.run({ run_id, deployment_id: deployment.deployment_id });
  }
});
