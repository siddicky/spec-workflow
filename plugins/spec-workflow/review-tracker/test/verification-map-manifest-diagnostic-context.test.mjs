import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { validateMap } from "../server/verification-map.mjs";
import { tmpRoot } from "./helpers/realign.mjs";
import { makeMapRepo } from "./helpers/verification-map-fixture.mjs";

test("each isolated manifest-level error names the fixture feature", (t) => {
  const root = tmpRoot("vmap-manifest-diagnostic-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { repo, manifest } = makeMapRepo(root, "fixture");
  assert.deepEqual(validateMap(repo, manifest), []);

  for (const change of [{ extra: true }, { schema_version: 2 }]) {
    const problems = validateMap(repo, { ...manifest, ...change });
    assert.equal(problems.length, 1);
    assert.ok(problems[0].includes(manifest.features[0].id), problems[0]);
  }
});
