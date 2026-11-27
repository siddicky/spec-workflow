import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

test("relaying a Node zero-test report preserves its canonical refusal reason", (t) => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, [
    "-e",
    'require("node:test").run({ files: [] }).compose(require("node:test/reporters").tap).pipe(process.stdout)',
  ], { env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^# tests 0$/m);
  t.mock.method(fs, "readFileSync", () => run.stdout);

  const result = checkResult(
    { cmd: "cat node.tap", check_kind: "static_assertion" },
    { exit: 0, log: "check.log" },
  );
  assert.equal(result.executed_count, 0);
  assert.equal(result.execution_status, "did_not_run");
  assert.equal(result.acceptance_valid, false);
  assert.equal(result.acceptance_reason, "exits without running a test: zero executed tests");
});
