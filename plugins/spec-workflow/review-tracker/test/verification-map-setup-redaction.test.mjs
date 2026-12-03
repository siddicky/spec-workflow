import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpRoot } from "./helpers/realign.mjs";
import { makeMapRepo, FIXTURE_FEATURE } from "./helpers/verification-map-fixture.mjs";
import { runFeature } from "../server/verification-run.mjs";

test("a failed setup command keeps its inline credential out of the execution record", async () => {
  const root = tmpRoot("vmap-setup-redaction-");
  try {
    const value = "fixture-private-value-84b2d37";
    const { repo, stateDir } = makeMapRepo(root, "repo", {
      recipeOverrides: {
        setup_cmds: [`SETUP_TOKEN=${value} /bin/sh -c 'exit 1'`],
      },
    });

    const result = await runFeature({ stateDir, repo, featureId: FIXTURE_FEATURE });
    assert.equal(result.classification, "environment_blocked");
    const serialized = fs.readFileSync(result.record_path, "utf8");
    const record = JSON.parse(serialized);
    assert.equal(record.deployment, null);
    assert.ok(record.phases.launch.steps.some(
      (step) => step.exit_code === 1 && step.timed_out === false,
    ));
    assert.equal(serialized.includes(value), false, "record contains the inline credential");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
