import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpRoot } from "./helpers/realign.mjs";
import { makeMapRepo, installVmapDocker, FIXTURE_FEATURE } from "./helpers/verification-map-fixture.mjs";
import { cleanupPath } from "../server/verification-map.mjs";
import { runFeature } from "../server/verification-run.mjs";

test("cleanup does not save arbitrary text from a Docker resource listing", async () => {
  const root = tmpRoot("vmap-cleanup-listing-");
  const dock = installVmapDocker(root, { leave: ["network"] });
  const marker = "fixture-bare-listing-value-5c91e2a7";
  try {
    const h = makeMapRepo(root, "repo");
    const result = await runFeature({
      stateDir: h.stateDir,
      repo: h.repo,
      featureId: FIXTURE_FEATURE,
      hooks: {
        beforeDoctor({ deployment }) {
          const registry = dock.registry();
          const network = registry.networks.find((item) => item.project === deployment.project);
          assert.ok(network);
          network.id = `unexpected listing text ${marker}`;
          dock.setRegistry(registry);
        },
      },
    });

    assert.equal(result.classification, "pass");
    assert.ok(dock.calls().some((call) => call.sub === "network ls" && call.status === 0));
    const saved = fs.readFileSync(cleanupPath(h.stateDir, h.repo, result.execution_id), "utf8");
    assert.equal(saved.includes(marker), false, "cleanup saved arbitrary Docker stdout");
  } finally {
    dock.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
