import assert from "node:assert/strict";
import { test } from "node:test";
import { validateMap } from "../server/verification-map.mjs";
import { fixtureManifest } from "./helpers/verification-map-fixture.mjs";

test("validateMap reports that an absent helper is also untracked at HEAD", () => {
  const map = fixtureManifest();
  const helper = "vmap/absent-attestation-helper.mjs";
  map.features[0].helpers = [{ path: helper, sha256: "0".repeat(64) }];

  const diagnostics = validateMap(process.cwd(), map)
    .filter((problem) => problem.includes(helper))
    .join("\n");

  assert.match(diagnostics, /file is missing/);
  assert.match(diagnostics, /(?:not tracked|untracked).*HEAD/i);
});
