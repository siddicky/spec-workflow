import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpRoot } from "./helpers/realign.mjs";
import { makeMapRepo, installVmapDocker, FIXTURE_FEATURE } from "./helpers/verification-map-fixture.mjs";
import { runFeature } from "../server/verification-run.mjs";

test("Doctor keeps the observed project label out of the execution record", async () => {
  const root = tmpRoot("vmap-doctor-label-redaction-");
  const dock = installVmapDocker(root, {});
  try {
    const value = "fixture-bare-project-label-5c91e2a7";
    const h = makeMapRepo(root, "repo");
    const result = await runFeature({
      stateDir: h.stateDir,
      repo: h.repo,
      featureId: FIXTURE_FEATURE,
      hooks: {
        beforeDoctor({ deployment }) {
          const registry = dock.registry();
          const container = registry.containers.find(
            (row) => row.project === deployment.project && row.service === "app",
          );
          assert.ok(container);
          container.labels["com.docker.compose.project"] = value;
          dock.setRegistry(registry);
        },
      },
    });

    const saved = fs.readFileSync(result.record_path, "utf8");
    const record = JSON.parse(saved);
    assert.equal(record.phases.launch.ok, true);
    assert.equal(record.classification, "instance_mismatch");
    assert.ok(record.phases.doctor.steps.some(
      (step) => step.name === "check:ownership" && step.outcome === "failed",
    ));
    assert.equal(saved.includes(value), false, "execution record contains the observed Compose label");
  } finally {
    dock.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
