import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

for (const reporter of ["spec", "tap"]) {
  test(`a substituted name pattern preserves an explicit file run (${reporter})`, (t) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, [
      `--test-reporter=${reporter}`,
      "-e", 'require("node:test")("fixture.test.mjs", () => {})',
    ], { env, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    t.mock.method(fs, "readFileSync", () => run.stdout);

    for (const cmd of [
      "node --test --test-name-pattern=$(printf fixture) a.test.mjs",
      "node --test --test-name-pattern $(printf fixture) a.test.mjs",
    ]) {
      const result = checkResult({ cmd, check_kind: "behavioral_test" }, { exit: 0, log: "check.log" });
      assert.deepEqual([result.executed_count, result.acceptance_valid], [1, true], cmd);
    }
  });
}
