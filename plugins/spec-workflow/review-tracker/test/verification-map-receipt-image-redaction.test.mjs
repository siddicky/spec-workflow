import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot } from "./helpers/realign.mjs";
import { makeMapRepo, installVmapDocker, FIXTURE_FEATURE } from "./helpers/verification-map-fixture.mjs";
import { runFeature } from "../server/verification-run.mjs";

test("verification receipts do not save arbitrary Docker image inspection text", async () => {
  const root = tmpRoot("vmap-receipt-image-");
  const dock = installVmapDocker(root, {});
  const marker = "fixture-bare-inspect-value-5c91e2a7";
  try {
    const h = makeMapRepo(root, "repo");
    const result = await runFeature({
      stateDir: h.stateDir,
      repo: h.repo,
      featureId: FIXTURE_FEATURE,
      hooks: {
        beforeDoctor({ deployment }) {
          const registry = dock.registry();
          const container = registry.containers.find(
            (item) => item.project === deployment.project && item.service === "app",
          );
          assert.ok(container);
          container.image = `unexpected inspect text ${marker}`;
          dock.setRegistry(registry);
        },
      },
    });

    assert.ok(dock.calls().some((call) => call.sub.startsWith("inspect") && call.status === 0));
    const dir = path.join(h.stateDir, "orbstack", result.execution_id);
    for (const file of fs.readdirSync(dir).filter((name) => /^E-.*\.json$/.test(name))) {
      const saved = fs.readFileSync(path.join(dir, file), "utf8");
      assert.equal(saved.includes(marker), false, `${file} saved arbitrary Docker inspect stdout`);
    }
  } finally {
    dock.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
