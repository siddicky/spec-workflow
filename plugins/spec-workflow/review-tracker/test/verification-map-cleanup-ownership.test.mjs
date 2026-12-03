import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { approvedRecipe } from "../server/environment.mjs";
import { deploymentStore } from "../server/orbstack.mjs";
import { cleanupExecution } from "../server/verification-cleanup.mjs";
import { loadMap, writeExecution } from "../server/verification-map.mjs";
import { git } from "./helpers/realign.mjs";
import {
  FIXTURE_FEATURE,
  installVmapDocker,
  makeMapRepo,
  resourcesOf,
} from "./helpers/verification-map-fixture.mjs";

test("cleanup preserves a deployment reached through a foreign directory alias", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), ".cleanup-ownership-")));
  try {
    const dock = installVmapDocker(root);
    try {
      const { repo, stateDir } = makeMapRepo(root, "repo");
      const executionId = `i-${randomUUID()}`;
      const otherExecutionId = `i-${randomUUID()}`;
      const approved = approvedRecipe(stateDir, repo);
      const deployment = await deploymentStore(stateDir).start(
        otherExecutionId,
        { key: "verification-map", repos: [{ dir: repo, exclude: [] }] },
        {
          approved: {
            compose: approved.recipe.compose,
            services: approved.recipe.services,
            environment_sha256: approved.sha256,
          },
        },
      );
      const map = loadMap(repo);
      writeExecution(stateDir, repo, {
        execution_id: executionId,
        repo,
        feature_id: FIXTURE_FEATURE,
        feature_sha256: map.features.find((feature) => feature.id === FIXTURE_FEATURE).sha256,
        map_sha256: map.sha256,
        environment_sha256: approved.sha256,
        revision: git(repo, "rev-parse", "HEAD"),
        control_of: null,
        status: "running",
        worktree: null,
        deployment: null,
        phases: Object.fromEntries(
          ["launch", "doctor", "drive", "evidence"].map((phase) => [phase, { ran: false }]),
        ),
        artifacts: [],
        classification: null,
        control_execution_id: null,
        environment_changed_since_credit: false,
        started_at: new Date().toISOString(),
        finished_at: null,
      });

      const runDir = path.join(stateDir, "orbstack", executionId);
      const foreignDir = path.join(stateDir, "orbstack", otherExecutionId, deployment.deployment_id);
      fs.mkdirSync(runDir, { recursive: true });
      fs.symlinkSync(foreignDir, path.join(runDir, deployment.deployment_id), "dir");

      const before = resourcesOf(dock.registry(), deployment.project);
      assert.ok(before.containers.length && before.volumes.length && before.networks.length);
      const firstCleanupCall = dock.calls().length;

      const result = await cleanupExecution({ stateDir, repo, executionId });

      assert.deepEqual(resourcesOf(dock.registry(), deployment.project), before);
      assert.equal(deploymentStore(stateDir).list(otherExecutionId)[0].status, "ready");
      assert.deepEqual(
        dock.calls().slice(firstCleanupCall).filter((call) => ["exec", "down"].includes(call.sub)),
        [],
      );
      assert.deepEqual(result.removed, []);
      assert.ok(result.residual.some(
        (item) => item.id === deployment.deployment_id && item.reason === "ownership",
      ));
    } finally {
      dock.restore();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
