import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot } from "./helpers/realign.mjs";
import { makeMapRepo, installVmapDocker, FIXTURE_FEATURE } from "./helpers/verification-map-fixture.mjs";
import { runFeature } from "../server/verification-run.mjs";

test("a failed Compose up keeps a bare value from its stderr out of the execution record", async () => {
  const root = tmpRoot("vmap-launch-redaction-");
  const dock = installVmapDocker(root, {});
  try {
    const value = "fixture-bare-value-5c91e2a7";
    dock.setControl({ fail: { up: { status: 1, stderr: `pull access denied for registry.example/${value}\n` } } });
    const h = makeMapRepo(root, "repo", { stateDir: path.join(root, "state") });
    const result = await runFeature({ stateDir: h.stateDir, repo: h.repo, featureId: FIXTURE_FEATURE });
    assert.equal(result.classification, "environment_blocked");
    const serialized = fs.readFileSync(result.record_path, "utf8");
    const record = JSON.parse(serialized);
    assert.equal(record.phases.launch.ok, false);
    assert.ok(record.phases.launch.steps.some((s) => s.name === "deployment" && s.outcome === "failed"));
    assert.equal(serialized.includes(value), false, "record contains Compose stderr text");
  } finally {
    dock.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
