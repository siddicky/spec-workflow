import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const gate = "test/helpers/require-pins.mjs";
const passing = "test/verification-map-malformed-step-errors.test.mjs";
const empty = "./test/helpers/verification-map-fixture.mjs";

test("the gate rejects a zero-test file passed with a dot-relative path", () => {
  const run = (...files) => spawnSync(
    process.execPath,
    [gate, "--pins", "validateMap", ...files],
    { cwd, encoding: "utf8" },
  );

  const baseline = run(passing);
  assert.ifError(baseline.error);
  assert.equal(baseline.status, 0, baseline.stdout + baseline.stderr);

  const mixed = run(passing, empty);
  assert.ifError(mixed.error);
  assert.equal(mixed.status, 1, mixed.stdout + mixed.stderr);
});
