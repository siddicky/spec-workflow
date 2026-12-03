import assert from "node:assert/strict";
import { test } from "node:test";
import { validateMap } from "../server/verification-map.mjs";
import { fixtureManifest } from "./helpers/verification-map-fixture.mjs";

test("validateMap reports step and file errors when a step name is an object", () => {
  const manifest = fixtureManifest();
  const feature = manifest.features[0];
  feature.doctor[0].name = { toString: null };
  feature.doctor[0].service = "other";
  feature.procedure_doc = "../../app.mjs";

  const problems = validateMap(process.cwd(), manifest).join("\n");
  assert.match(problems, /doctor\[0\]: name must match/);
  assert.match(problems, /service "other" is not in launch\.services/);
  assert.match(problems, /procedure_doc .* is outside/);
});
