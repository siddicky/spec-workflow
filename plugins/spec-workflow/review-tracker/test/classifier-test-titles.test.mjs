// KI-10: a runner phrase quoted by a test's own title or output is not the runner's verdict. A check whose runner counts
// show tests ran is not "no test ran", and a test title naming an infrastructure error is not an infrastructure failure.
import assert from "node:assert/strict";
import { test } from "node:test";
import { nonRunReason, infrastructureFailure, passedWithoutRunning } from "../bin/check-delta.mjs";

test("a node:test run whose titles and fixture output say 'no tests ran' ran tests", () => {
  const log = [
    "✔ a pytest log that says no tests ran is a non-run (2.1ms)",
    "fixture said: no tests ran in 0.01s",
    "ℹ tests 3",
    "ℹ pass 3",
    "ℹ fail 0",
  ].join("\n");
  assert.equal(nonRunReason(log), null);
  assert.equal(passedWithoutRunning({ exit: 0 }, log), null);
});

test("the tracker's own scenario scripts (PASS: lines, N passed) are runs", () => {
  const log = ["PASS: the preflight reports no tests ran for an empty selector", "PASS: command not found is an infrastructure failure", "34 passed, 0 failed"].join("\n");
  assert.equal(nonRunReason(log), null);
  assert.equal(infrastructureFailure(log), false);
});

test("a test title naming an infrastructure error is not one; the runner's own message still is", () => {
  assert.equal(infrastructureFailure("not ok 3 - ECONNREFUSED from the store is retried\n# fail 1"), false);
  assert.equal(infrastructureFailure("✖ docker daemon is not running gives a clear error (2ms)"), false);
  assert.equal(infrastructureFailure("Error: connect ECONNREFUSED 127.0.0.1:5432\n    at TCPConnectWrap"), true);
  assert.equal(infrastructureFailure("sh: 1: vitest: command not found"), true);
});

test("a real non-run is still reported", () => {
  assert.match(nonRunReason("ok\tgithub.com/x\t0.1s [no tests to run]") ?? "", /^$/, "go: a package that ran is a run");
  assert.match(nonRunReason("testing: warning: no tests to run\nPASS") ?? "", /no tests to run/);
  assert.match(nonRunReason("ℹ tests 0\nℹ pass 0\nℹ fail 0") ?? "", /zero tests ran/);
  assert.match(nonRunReason("1..0\n# tests 0") ?? "", /zero tests ran/);
  assert.match(nonRunReason("no tests ran in 0.01s") ?? "", /no tests ran/);
  assert.match(nonRunReason("npm ERR! missing script: test") ?? "", /missing package script/);
});
