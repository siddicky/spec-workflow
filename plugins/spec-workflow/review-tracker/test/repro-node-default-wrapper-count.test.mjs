import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { nodeFailedEntries } from "../bin/check-delta.mjs";
import { nodeReportEnv } from "../bin/lane-iter.mjs";

// Operator amendment to P-2.4 (2026-12-08): on the harness-requested TAP report the parse-error file and the
// passing-test-with-process.exitCode = 1 file each give { wrappers: 1, bodies: 0 }; their console (default-reporter) text alone
// gives null.
test("nodeFailedEntries counts wrappers in the harness-requested report of a default-reporter run, and reads no console text", () => {
  const env = { ...process.env };
  for (const key of ["NODE_TEST_CONTEXT", "NODE_OPTIONS", "FORCE_COLOR", "NO_COLOR"]) delete env[key];
  const carrier = "./plugins/spec-workflow/review-tracker/server/repro-evidence.mjs";
  for (const source of [
    "const = 2;",
    'import test from "node:test"; test("passes", () => {}); process.exitCode = 1;',
  ]) {
    const args = ["--test", "--import=data:text/javascript," + encodeURIComponent(source), carrier];
    const asked = nodeReportEnv(env, `node ${args.join(" ")}`);
    const result = spawnSync(process.execPath, args, { encoding: "utf8", env: asked.env });
    const report = asked.collect();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /^✖ failing tests:/m);
    const entries = nodeFailedEntries(report);
    assert.deepEqual([entries?.wrappers, entries?.bodies], [1, 0]);
    assert.equal(nodeFailedEntries(result.stdout), null);
  }
});
