import assert from "node:assert/strict";
import { test } from "node:test";
import { validateMap } from "../server/verification-map.mjs";
import { fixtureManifest } from "./helpers/verification-map-fixture.mjs";

// plan: source_paths is typed only as repo-relative; a listed file that is missing or untracked at HEAD keeps the map valid
test("validateMap accepts a source_paths entry that is missing or untracked at HEAD", () => {
  const map = fixtureManifest();
  const source = "missing-attestation-source.mjs";
  map.features[0].source_paths = [source];

  const problems = validateMap(process.cwd(), map).filter((problem) => problem.includes(source));
  assert.deepEqual(problems, []);
});
