import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { validateMap } from "../server/verification-map.mjs";
import { fixtureManifest, sha256 } from "./helpers/verification-map-fixture.mjs";

test("validateMap reports a duplicate helper and checks its independently declared digest", () => {
  const map = fixtureManifest();
  const path = "plugins/spec-workflow/review-tracker/test/helpers/realign.mjs";
  const correct = sha256(fs.readFileSync(path));
  const wrong = (correct[0] === "0" ? "1" : "0") + correct.slice(1);
  map.features[0].helpers = [
    { path, sha256: correct },
    { path, sha256: wrong },
  ];

  const problems = validateMap(process.cwd(), map)
    .filter((problem) => problem.includes(path))
    .join("\n");
  assert.match(problems, /duplicate helper path/i);
  assert.match(problems, /sha256.*(?:mismatch|does not match)/i);
});
