// S03 step 9: the boundary script (test/verification-map-boundary.mjs) names every changed file and exits 1. Only the failing
// direction is tested: the passing direction depends on the other 14 files staying as they were at 510b1c9, which the script
// itself checks at build time and which this suite must not pin after other sessions integrate their own changes.
// Test names that start with a pin id (P-10.n) are the pins an AC check requires; each id names exactly one test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BOUNDARY } from "./verification-map-boundary.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../../..");
const SCRIPT = path.join(HERE, "verification-map-boundary.mjs");

test("P-10.1 the boundary script reports a file changed by one byte and exits 1", () => {
  assert.equal(BOUNDARY.length, 14);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vmap-boundary-"));
  try {
    for (const [rel] of BOUNDARY) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.copyFileSync(path.join(REPO, rel), path.join(root, rel));
    }
    const victim = BOUNDARY[3][0];
    fs.appendFileSync(path.join(root, victim), "\n");
    const run = spawnSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.ok(run.stdout.split("\n").includes(`changed: ${victim}`));
    assert.match(run.stdout, /^boundary: \d+ of 14 unchanged$/m);
    assert.doesNotMatch(run.stdout, /^boundary: 14 of 14 unchanged$/m);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
