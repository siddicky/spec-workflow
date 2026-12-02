import assert from "node:assert/strict";
import { test } from "node:test";
import { claimCheckProblem } from "../server/orbstack.mjs";
import { validateMap } from "../server/verification-map.mjs";
import { fixtureManifest } from "./helpers/verification-map-fixture.mjs";

test("validateMap reports a step whose composed claim is rejected by OrbStack", () => {
  const map = fixtureManifest();
  const feature = map.features[0];
  const step = feature.doctor[0];
  feature.id = "f".repeat(64);
  step.name = "s".repeat(64);
  const claim = `${feature.id}.${step.name}`;

  assert.ok(claimCheckProblem({ ...step, claim }));
  assert.ok(
    validateMap(process.cwd(), map).some(
      (problem) => problem.includes(feature.id) && problem.includes(step.name),
    ),
    "the rejected claim must produce a diagnostic naming its feature and step",
  );
});
