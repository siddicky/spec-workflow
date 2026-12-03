import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpRoot } from "./helpers/realign.mjs";
import { makeMapRepo, installVmapDocker, FIXTURE_FEATURE } from "./helpers/verification-map-fixture.mjs";
import { runFeature } from "../server/verification-run.mjs";

test("Doctor keeps failed Compose ps stderr out of the saved execution record", async () => {
  const root = tmpRoot("vmap-doctor-redaction-");
  const dock = installVmapDocker(root, {});
  try {
    const value = "fixture-bare-value-doctor-5c91e2a7";
    const h = makeMapRepo(root, "repo");
    const result = await runFeature({
      stateDir: h.stateDir,
      repo: h.repo,
      featureId: FIXTURE_FEATURE,
      hooks: {
        beforeDoctor({ deployment }) {
          dock.setControl({
            fail: {
              [deployment.project]: {
                "app:ps": { status: 1, stderr: `first line\n${value}\nlast line\n` },
              },
            },
          });
        },
      },
    });

    const saved = fs.readFileSync(result.record_path, "utf8");
    const record = JSON.parse(saved);
    assert.equal(record.phases.launch.ok, true);
    assert.equal(record.classification, "instance_mismatch");
    assert.equal(saved.includes(value), false, "execution record contains Compose ps stderr");
  } finally {
    dock.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
