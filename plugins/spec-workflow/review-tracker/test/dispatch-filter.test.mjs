import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const DISPATCH_TESTS = fileURLToPath(new URL("./dispatch.mjs", import.meta.url));

test("P-9.3 dispatch.mjs exits 1 when its scenario filter matches no scenario", () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const res = spawnSync(process.execPath, [DISPATCH_TESTS, "no-such-scenario-xyz"], { encoding: "utf8", env, timeout: 120000 });
  assert.equal(res.status, 1, `${res.stdout}\n${res.stderr}`);
  assert.match(res.stdout, /no scenario matches/);
});
