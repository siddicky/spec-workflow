import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";

test("the ordinary Node 22 shard can load the pin-runner reproduction", (t) => {
  const fixture = new URL("./routing-repro-pin-run-no-partial-credit.test.mjs", import.meta.url);
  if (existsSync(fixture)) {
    // Reproduce the version gate on the harness's installed Node.
    const asNode22 = 'Object.defineProperty(process.versions, "node", { value: "22.0.0" });';
    const env = {
      ...process.env,
      NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(asNode22),
    };
    delete env.NODE_TEST_CONTEXT;
    delete env.ROUTING_PIN_LOG;
    delete env.ROUTING_REPRO_PIN_SCENARIO;
    const preload = fileURLToPath(new URL("./helpers/todo-body-marker.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [
      "--import", preload, "--test", "--test-reporter=tap", fileURLToPath(fixture),
    ], { env, encoding: "utf8" });

    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
  pinRan(t, "R:routing-repro-ordinary-node22");
});
