import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpRoot } from "./helpers/realign.mjs";
import {
  makeMapRepo,
  installVmapDocker,
  FIXTURE_FEATURE,
} from "./helpers/verification-map-fixture.mjs";
import { cleanupPath } from "../server/verification-map.mjs";
import { runFeature } from "../server/verification-run.mjs";

test("failed Compose down keeps a bare stderr value out of the cleanup record", async () => {
  const root = tmpRoot("vmap-cleanup-redaction-");
  const dock = installVmapDocker(root, {});
  try {
    const value = "fixture-bare-down-value-5c91e2a7";
    dock.setControl({
      fail: { down: { status: 1, stderr: `removal refused for ${value}\n` } },
    });
    const h = makeMapRepo(root, "repo");
    const result = await runFeature({
      stateDir: h.stateDir,
      repo: h.repo,
      featureId: FIXTURE_FEATURE,
    });

    assert.equal(result.classification, "pass");
    assert.ok(dock.calls().some((call) => call.sub === "down" && call.status === 1));

    const saved = fs.readFileSync(
      cleanupPath(h.stateDir, h.repo, result.execution_id),
      "utf8",
    );
    const record = JSON.parse(saved);
    assert.equal(record.ok, false);
    assert.ok(record.steps.some((step) => step.name === "stop" && step.outcome === "blocked"));
    assert.equal(saved.includes(value), false, "cleanup record contains Compose down stderr");
  } finally {
    dock.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
