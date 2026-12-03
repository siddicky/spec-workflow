import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";

const runner = fileURLToPath(new URL("./routing-pins.mjs", import.meta.url));
const fixture = fileURLToPath(import.meta.url);
const marker = "R:routing-repro-pin-run-no-partial-credit";
const ids = Array.from({ length: 18 }, (_, i) => "P-5." + (i + 1));
// The runner needs Node 24 (KI-8); on Node 22 and 23 the ordinary suite skips these tests.
const skip = Number(process.versions.node.split(".")[0]) < 24 ? "pin runner needs Node 24 (KI-8)" : false;
const scenario = process.env.ROUTING_REPRO_PIN_SCENARIO;

if (scenario) {
  for (const id of ids) {
    test(id + " fixture", (t) => {
      if (id === "P-5.3" && scenario === "unmarked") return;
      pinRan(t, id);
    });
  }
  if (scenario === "duplicate") {
    test("P-5.3 second passing test", (t) => {
      pinRan(t, "P-5.3");
    });
  }
} else {
  function runFixture(scenario) {
    const result = spawnSync(process.execPath, [runner, "AC-5", "--file", fixture], {
      encoding: "utf8",
      env: { ...process.env, ROUTING_REPRO_PIN_SCENARIO: scenario },
    });
    assert.ifError(result.error);
    return result;
  }

  test("an all-passing, fully marked fixture earns every credit", { skip }, (t) => {
    const result = runFixture("control");
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(result.stdout.trim().split("\n"), ids.map((id) => id + " credited"));
    pinRan(t, marker);
  });

  for (const [scenario, rule] of [["duplicate", 3], ["unmarked", 4]]) {
    test(scenario + " pin prevents all credit", { skip }, (t) => {
      const result = runFixture(scenario);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout, new RegExp("^P-5\\.3 FAILED rule " + rule + ":", "m"));
      assert.doesNotMatch(result.stdout, / credited$/m);
      pinRan(t, marker);
    });
  }
}
