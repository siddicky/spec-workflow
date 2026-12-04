import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("verify-map prints its usage when invoked without arguments", () => {
  const cli = fileURLToPath(new URL("../bin/verify-map.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [cli], { encoding: "utf8" });

  assert.match(result.stderr, /usage: verify-map\.mjs check <repo>/);
  assert.equal(result.status, 2);
});
