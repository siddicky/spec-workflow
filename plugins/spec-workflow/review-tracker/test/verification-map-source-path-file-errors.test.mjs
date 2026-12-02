import assert from "node:assert/strict";
import { test } from "node:test";
import { validateMap } from "../server/verification-map.mjs";
import { fixtureManifest } from "./helpers/verification-map-fixture.mjs";

test("validateMap reports a missing and untracked source file", () => {
  const map = fixtureManifest();
  const source = "missing-attestation-source.mjs";
  map.features[0].source_paths = [source];

  const problems = validateMap(process.cwd(), map)
    .filter((problem) => problem.includes(source))
    .join("\n");
  assert.match(problems, /missing|does not exist/i);
  assert.match(problems, /(?:not tracked|untracked).*HEAD/i);
});
