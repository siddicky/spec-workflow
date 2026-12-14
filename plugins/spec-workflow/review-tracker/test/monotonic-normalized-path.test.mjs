import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;

for (const file of ["./server/gate-model.mjs", "test/../server/gate-model.mjs"]) {
  test(`P-1.2 rejects the testless module at ${file}`, () => {
    const run = spawnSync(process.execPath, [
      "test/monotonic-pins.mjs", "--verify-files", file,
    ], { cwd, env, encoding: "utf8" });
    assert.equal(run.status, 1, run.stdout + run.stderr);
  });
}
