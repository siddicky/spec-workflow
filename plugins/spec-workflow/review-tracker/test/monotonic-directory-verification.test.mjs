import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("P-1.2 explicit verification refuses a directory that discovers only a testless module", () => {
  const cwd = fileURLToPath(new URL("../", import.meta.url));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;

  const verify = (file) => spawnSync(process.execPath, [
    "test/monotonic-pins.mjs", "--verify-files", file,
  ], { cwd, env, encoding: "utf8" });

  const module = verify("server/test-paths.mjs");
  assert.equal(module.status, 1, module.stdout + module.stderr);

  const directory = verify("server");
  assert.equal(directory.status, 1, directory.stdout + directory.stderr);
});
