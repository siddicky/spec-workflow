import assert from "node:assert/strict";
import { test } from "node:test";
import { validateMap } from "../server/verification-map.mjs";
import { fixtureManifest } from "./helpers/verification-map-fixture.mjs";

test("validateMap reports each malformed field on the same step", () => {
  const manifest = fixtureManifest();
  Object.assign(manifest.features[0].doctor[0], {
    timeout_sec: "120",
    argv: 42,
    expected: 42,
    observation: 42,
    artifact_path: 42,
    level: 42,
  });

  const diagnostics = validateMap(process.cwd(), manifest)
    .filter((problem) => problem.includes("fixture-create doctor[helper-ready]"))
    .join("\n");
  for (const field of ["timeout_sec", "argv", "expected", "observation", "artifact_path", "level"]) {
    assert.match(diagnostics, new RegExp(`\\b${field}\\b`));
  }
});
