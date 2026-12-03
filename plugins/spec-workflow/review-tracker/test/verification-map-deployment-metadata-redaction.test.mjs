import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot } from "./helpers/realign.mjs";
import { makeMapRepo, installVmapDocker, FIXTURE_FEATURE } from "./helpers/verification-map-fixture.mjs";
import { runFeature } from "../server/verification-run.mjs";

test("failed Launch keeps Compose stderr out of deployment metadata", async () => {
  const root = tmpRoot("vmap-deployment-metadata-");
  const marker = "fixture-bare-metadata-value-5c91e2a7";
  const dock = installVmapDocker(root, {
    fail: { up: { status: 1, stderr: `pull access denied for registry.example/${marker}\n` } },
  });
  try {
    const h = makeMapRepo(root, "repo");
    const result = await runFeature({
      stateDir: h.stateDir,
      repo: h.repo,
      featureId: FIXTURE_FEATURE,
    });

    assert.equal(result.classification, "environment_blocked");
    assert.ok(dock.calls().some((call) => call.sub === "up" && call.status === 1));
    const execution = JSON.parse(fs.readFileSync(result.record_path, "utf8"));
    const file = path.join(
      h.stateDir, "orbstack", result.execution_id, execution.deployment.deployment_id, "deployment.json",
    );
    const saved = fs.readFileSync(file, "utf8");
    assert.equal(saved.includes(marker), false, "deployment metadata saved Compose stderr");
  } finally {
    dock.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
