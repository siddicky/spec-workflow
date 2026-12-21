import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { applyDelta, checkPassed, checkResult, oracleSnapshot } from "../bin/check-delta.mjs";

test("a baseline failure cannot credit an oracle that generated zero cases", (t) => {
  const cwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oracle-delta-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, "check.log");
  fs.writeFileSync(log, "REFERENCE AC-4: cases=0 seed=42 corpus=0\nnot ok 1 - harness failed\n");

  const check = {
    cmd: "node harness.mjs",
    baseline_sigs: ["not ok 1 - harness failed"],
    oracle: { ac: "AC-4", files: ["README.md"], corpus: "oracle-repro-corpus/", min_cases: 200 },
  };
  const start = oracleSnapshot(check, cwd);
  check.oracle.frozen_files = start.files;
  const row = applyDelta(check, checkResult(check, { exit: 1, log }, { cwd, oracle_start: start }));
  assert.equal(row.oracle.cases, 0);
  assert.equal(checkPassed(row), false);
});
