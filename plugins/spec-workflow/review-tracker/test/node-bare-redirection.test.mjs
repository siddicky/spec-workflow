import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

test("redirecting a bare Node test run does not turn a test title into a file entry", (t) => {
  const report = [
    "TAP version 13",
    "# Subtest: result",
    "ok 1 - result",
    "1..1",
    "# tests 1",
    "# pass 1",
    "# fail 0",
    "",
  ].join("\n");
  t.mock.method(fs, "readFileSync", () => report);

  const result = checkResult(
    { cmd: "node --test > result", check_kind: "behavioral_test" },
    { exit: 0, log: "result" },
  );

  assert.equal(result.executed_count, 1);
  assert.equal(result.execution_status, "ran");
  assert.equal(result.acceptance_valid, true);
});
