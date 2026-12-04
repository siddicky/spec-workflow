import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";

const skip = Number(process.versions.node.split(".")[0]) < 24
  ? "pin runner needs Node 24 (KI-8)"
  : false;

test("C-2 isolates a nonzero child exit from failed tests", { skip }, (t) => {
  const reporter = fileURLToPath(new URL("./routing-pins-reporter.mjs", import.meta.url));
  const fixture = fileURLToPath(new URL(
    "./fixtures/routing-pins/ac5-exit-nonzero.mjs", import.meta.url,
  ));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.ROUTING_PIN_LOG;
  delete env.ROUTING_REPRO_PIN_SCENARIO;

  const result = spawnSync(process.execPath, [
    "--test", `--test-reporter=${reporter}`, fixture,
  ], { env, encoding: "utf8" });

  assert.ifError(result.error);
  assert.ok(Number.isInteger(result.status) && result.status !== 0, result.stdout + result.stderr);
  const events = result.stdout.trim().split("\n").map((line) => JSON.parse(line));
  const summary = events.findLast((event) => event.e === "summary");
  assert.equal(summary.counts.passed, 18);
  assert.equal(summary.counts.failed, 0, "the terminal summary must still report zero test failures");
  pinRan(t, "R:routing-repro-c2-exit-with-clean-summary");
});
