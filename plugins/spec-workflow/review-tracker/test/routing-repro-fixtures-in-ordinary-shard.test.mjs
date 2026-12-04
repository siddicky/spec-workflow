import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";

test("the ordinary shard cannot discover R-1's internal fixture tests", (t) => {
  const testDir = new URL(".", import.meta.url);
  const preload = fileURLToPath(new URL("helpers/todo-body-marker.mjs", testDir));
  const repro = fileURLToPath(new URL("routing-repro-pin-run-no-partial-credit.test.mjs", testDir));
  const version = 'Object.defineProperty(process.versions, "node", { value: "22.0.0" });';
  const env = {
    ...process.env,
    NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(version),
    ROUTING_REPRO_PIN_SCENARIO: "duplicate",
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.ROUTING_PIN_LOG;
  const result = spawnSync(process.execPath, [
    "--import", preload, "--test", "--test-reporter=tap", repro,
  ], { env, encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const exposedPin = result.stdout.match(/^ok \d+ - P-5\.[^\n]+/m)?.[0];
  assert.equal(exposedPin, undefined, "the ordinary test file ran an internal pin fixture");
  assert.match(result.stdout, /all-passing, fully marked fixture earns every credit/);
  pinRan(t, "R:routing-repro-fixtures-in-ordinary-shard");
});
