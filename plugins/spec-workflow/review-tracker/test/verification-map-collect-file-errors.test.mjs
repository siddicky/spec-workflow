import assert from "node:assert/strict";
import { test } from "node:test";
import { validateMap } from "../server/verification-map.mjs";
import { fixtureManifest } from "./helpers/verification-map-fixture.mjs";

test("validateMap reports file problems alongside an invalid feature ID", () => {
  const manifest = fixtureManifest();
  manifest.features[0].id = 42;
  manifest.features[0].procedure_doc = "../../app.mjs";

  const problems = validateMap(process.cwd(), manifest);

  assert.match(problems.join("\n"), /id must match/);
  assert.match(problems.join("\n"), /procedure_doc .* is outside/);
});
