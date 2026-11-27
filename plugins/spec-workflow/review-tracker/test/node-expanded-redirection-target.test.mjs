import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

test("a word inside a redirection expansion cannot erase a real test", (t) => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, [
    "--test-reporter=tap", "-e", 'require("node:test")("result", () => {})',
  ], { env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^# pass 1$/m);
  t.mock.method(fs, "readFileSync", () => run.stdout);

  const result = checkResult(
    { cmd: "node --test a.test.mjs 0<$(printf /dev/null result )", check_kind: "behavioral_test" },
    { exit: 0, log: "check.log" },
  );
  assert.equal(result.executed_count, 1);
  assert.equal(result.execution_status, "ran");
  assert.equal(result.acceptance_valid, true);
});
