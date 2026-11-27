import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

for (const kind of ["behavioral_test", "regression_check", "static_assertion", "manual_evidence"]) {
  test(`npm test with a zero-test Node TAP report uses the required reason for ${kind}`, (t) => {
    t.mock.method(fs, "readFileSync", () => [
      "TAP version 13",
      "1..0",
      "# tests 0",
      "# pass 0",
      "# fail 0",
      "",
    ].join("\n"));

    const result = checkResult(
      { cmd: "npm test", check_kind: kind },
      { exit: 0, log: "check.log" },
    );

    assert.equal(result.executed_count, 0);
    assert.equal(result.execution_status, "did_not_run");
    assert.equal(result.acceptance_valid, false);
    assert.equal(result.acceptance_reason, "exits without running a test: zero executed tests");
  });
}
