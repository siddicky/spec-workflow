import assert from "node:assert/strict";
import { test } from "node:test";
import { validateMap } from "../server/verification-map.mjs";
import { fixtureManifest } from "./helpers/verification-map-fixture.mjs";

test("a missing literal source path does not invalidate the map", () => {
  const map = fixtureManifest();
  const source = "missing-attestation-source.mjs";
  map.features[0].source_paths = [source];

  assert.deepEqual(
    validateMap(process.cwd(), map).filter((problem) => problem.includes(source)),
    [],
  );
});
