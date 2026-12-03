import assert from "node:assert/strict";
import { test } from "node:test";
import { validateMap } from "../server/verification-map.mjs";
import { fixtureManifest } from "./helpers/verification-map-fixture.mjs";

test("validateMap reports duplicate step names even when the name format is invalid", () => {
  const map = fixtureManifest();
  const feature = map.features[0];
  feature.doctor[0].name = "Bad Name";
  feature.cleanup[0].name = "Bad Name";

  const diagnostics = validateMap(process.cwd(), map).join("\n");
  assert.match(diagnostics, /doctor\[Bad Name\]: name must match/);
  assert.match(diagnostics, /cleanup\[Bad Name\]: name must match/);
  assert.match(diagnostics, /duplicate step name "Bad Name"/);
});
