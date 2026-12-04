import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";

// IC-7: the scenario fixtures are committed files under test/fixtures/routing-pins/; this file registers only its own tests and
// reads no environment variable to decide what it registers.
const runner = fileURLToPath(new URL("./routing-pins.mjs", import.meta.url));
const fixture = (name) => fileURLToPath(new URL("./fixtures/routing-pins/" + name, import.meta.url));
const marker = "R:routing-repro-pin-run-no-partial-credit";
const ids = Array.from({ length: 18 }, (_, i) => "P-5." + (i + 1));
// The runner needs Node 24 (KI-8); on Node 22 and 23 the ordinary suite skips these tests.
const skip = Number(process.versions.node.split(".")[0]) < 24 ? "pin runner needs Node 24 (KI-8)" : false;

function runFixture(name) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.ROUTING_PIN_LOG;
  delete env.ROUTING_REPRO_PIN_SCENARIO;
  const result = spawnSync(process.execPath, [runner, "AC-5", "--file", fixture(name)], { encoding: "utf8", env });
  assert.ifError(result.error);
  return result;
}

test("an all-passing, fully marked fixture earns every credit", { skip }, (t) => {
  const result = runFixture("ac5-conforming.mjs");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  // T-2 iter 2 (operator decision): the runner now ends every run with the child's Node summary lines; only those lines are new.
  assert.deepEqual(result.stdout.trim().split("\n"), [...ids.map((id) => id + " credited"), "# tests 18", "# pass 18", "# fail 0"]);
  pinRan(t, marker);
});

for (const [scenario, name, rule] of [["duplicate", "ac5-duplicate.mjs", 3], ["unmarked", "ac5-no-marker.mjs", 4]]) {
  test(scenario + " pin prevents all credit", { skip }, (t) => {
    const result = runFixture(name);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, new RegExp("^P-5\\.3 FAILED rule " + rule + ":", "m"));
    assert.doesNotMatch(result.stdout, / credited$/m);
    pinRan(t, marker);
  });
}
