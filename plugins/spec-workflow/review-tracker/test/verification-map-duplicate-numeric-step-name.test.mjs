import assert from "node:assert/strict";
import { test } from "node:test";
import { validateMap } from "../server/verification-map.mjs";
import { fixtureManifest } from "./helpers/verification-map-fixture.mjs";

test("validateMap checks duplicate raw step names independently of type", () => {
  const map = fixtureManifest();
  map.features[0].doctor[0].name = 42;
  map.features[0].cleanup[0].name = 42;

  const problems = validateMap(process.cwd(), map).join("\n");
  assert.match(problems, /doctor\[0\]: name must match/);
  assert.match(problems, /cleanup\[0\]: name must match/);
  assert.match(problems, /duplicate step name.*42/i);
});
