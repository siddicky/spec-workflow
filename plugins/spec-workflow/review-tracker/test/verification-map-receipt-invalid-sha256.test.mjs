import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot } from "./helpers/realign.mjs";
import {
  makeMapRepo,
  installVmapDocker,
  FIXTURE_FEATURE,
} from "./helpers/verification-map-fixture.mjs";
import { runFeature } from "../server/verification-run.mjs";

test("verification receipts discard a digest-prefixed value that is not an image ID", async () => {
  const root = tmpRoot("vmap-invalid-image-");
  const dock = installVmapDocker(root, {});
  const invalidImage = "sha256:fixture-bare-image-value-5c91e2a7";
  try {
    const h = makeMapRepo(root, "repo");
    const result = await runFeature({
      stateDir: h.stateDir,
      repo: h.repo,
      featureId: FIXTURE_FEATURE,
      hooks: {
        beforeDoctor({ deployment }) {
          const registry = dock.registry();
          const app = registry.containers.find(
            (row) => row.project === deployment.project && row.service === "app",
          );
          assert.ok(app);
          app.image = invalidImage;
          dock.setRegistry(registry);
        },
      },
    });

    assert.equal(result.classification, "pass");
    const dir = path.join(h.stateDir, "orbstack", result.execution_id);
    const receiptFiles = fs.readdirSync(dir).filter((name) => /^E-.*\.json$/.test(name));
    assert.ok(receiptFiles.length > 0, "the run wrote verification receipts");
    for (const file of receiptFiles) {
      const saved = fs.readFileSync(path.join(dir, file), "utf8");
      assert.equal(saved.includes(invalidImage), false, `${file} saved an invalid image ID`);
    }
  } finally {
    dock.restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
