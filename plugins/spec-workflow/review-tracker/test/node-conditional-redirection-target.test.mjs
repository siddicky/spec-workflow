import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

test("a case pattern inside a conditional stays inside the redirection target", (t) => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, [
    "--test-reporter=tap",
    "-e", 'require("node:test")("result", () => {})',
  ], { env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  t.mock.method(fs, "readFileSync", () => run.stdout);

  const result = checkResult(
    {
      cmd: "node --test a.test.mjs 0<$(if true; then case x in x) printf /dev/null result ;; esac; fi)",
      check_kind: "behavioral_test",
    },
    { exit: 0, log: "check.log" },
  );
  assert.deepEqual([result.executed_count, result.acceptance_valid], [1, true]);
});
