import assert from "node:assert/strict";
import { test } from "node:test";
import { validateMap } from "../server/verification-map.mjs";
import { fixtureManifest } from "./helpers/verification-map-fixture.mjs";

test("validateMap reports missing evidence coverage alongside a malformed evidence section", () => {
  const manifest = fixtureManifest();
  manifest.features[0].evidence = false;

  const diagnostics = validateMap(process.cwd(), manifest).join("\n");
  assert.match(diagnostics, /fixture-create.*evidence.*list/);
  assert.match(diagnostics, /fixture-create.*evidence.*visible/);
  assert.match(diagnostics, /fixture-create.*evidence.*side_effect/);
});
