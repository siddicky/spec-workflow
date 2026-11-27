import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

test("an explicit stdin redirection preserves the real test count", (t) => {
  t.mock.method(fs, "readFileSync", () => [
    "TAP version 13",
    "# Subtest: result",
    "ok 1 - result",
    "1..1",
    "# tests 1",
    "# pass 1",
    "# fail 0",
    "",
  ].join("\n"));

  const result = checkResult(
    { cmd: "node --test 0< result", check_kind: "behavioral_test" },
    { exit: 0, log: "check.log" },
  );

  assert.equal(result.executed_count, 1);
  assert.equal(result.execution_status, "ran");
  assert.equal(result.acceptance_valid, true);
});
