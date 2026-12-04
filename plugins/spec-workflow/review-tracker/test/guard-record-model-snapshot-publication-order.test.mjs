import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the guarded status write remains the last write of a credited recording", () => {
  const historySuite = fileURLToPath(
    new URL("./guard-record-history.test.mjs", import.meta.url),
  );
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;

  const run = spawnSync(process.execPath, [
    "--test",
    "--test-name-pattern",
    "^P-8\\.6 a crash at every write of a credited pass",
    historySuite,
  ], { env, encoding: "utf8" });

  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);
});
