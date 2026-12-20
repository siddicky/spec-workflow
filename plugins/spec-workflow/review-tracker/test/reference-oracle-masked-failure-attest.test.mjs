import assert from "node:assert/strict";
import test from "node:test";
import { checkPassed, checkResult, oracleSnapshot } from "../bin/check-delta.mjs";

test("an oracle refuses a reported failure with or without a check tag", async (t) => {
  const cwd = process.cwd();
  const output = "REFERENCE AC-4: cases=200 seed=42 corpus=0\nREFERENCE AC-4: holds\n1 failed\n";
  for (const kind of ["behavioral_test", "regression_check", undefined]) {
    await t.test(kind ?? "untagged", () => {
      const check = {
        cmd: "node harness.mjs",
        ...(kind ? { check_kind: kind } : {}),
        oracle: { ac: "AC-4", files: ["README.md"], corpus: "oracle-repro-corpus/", min_cases: 200 },
      };
      const start = oracleSnapshot(check, cwd);
      assert.equal(start.problem, null);
      check.oracle.frozen_files = start.files;
      const row = checkResult(check, { exit: 0 }, { cwd, output, oracle_start: start });
      assert.equal(checkPassed(row), false);
      assert.equal(row.acceptance_reason, "runner reported a test failure despite the command exiting zero");
    });
  }
});
