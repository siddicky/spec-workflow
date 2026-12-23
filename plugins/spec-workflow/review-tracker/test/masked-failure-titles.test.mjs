// A passing test whose title contains "<n> failed" is not a masked failure (wave 1 of build i-179e39e4:
// "✔ P-4.3 failed startup leaves a blocked receipt ..." was read as "3 failed" and held a 45/45 merge).
import test from "node:test";
import assert from "node:assert/strict";
import { reportedTestFailure, checkResult } from "../bin/check-delta.mjs";

test("passing spec and TAP lines with 'N failed' in the title report no failure", () => {
  for (const out of [
    "✔ P-4.3 failed startup leaves a blocked receipt (2796.29ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0",
    "TAP version 13\nok 1 - P-4.3 failed startup leaves a blocked receipt\n1..1\n# pass 1\n# fail 0",
    "  ✔ nested: 2 failing retries are retried (1ms)\nℹ fail 0",
  ]) assert.equal(reportedTestFailure(out), false, out);
});

test("real failure summaries are still reported", () => {
  for (const out of [
    "✖ x (1ms)\nℹ tests 1\nℹ pass 0\nℹ fail 1",
    "not ok 1 - x\n# fail 2",
    "Tests:       2 failed, 3 passed, 5 total",
    "==== 1 failed, 4 passed in 0.12s ====",
    "FAILED (failures=1)",
    "Failed: 3",
  ]) assert.equal(reportedTestFailure(out), true, out);
});

test("a node --test check that exits 0 with a passing 'P-4.3 failed' title is accepted", () => {
  const out = "✔ P-4.3 failed startup leaves a blocked receipt (2796.29ms)\nℹ tests 1\nℹ suites 0\nℹ pass 1\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0";
  const r = checkResult({ cmd: "node --test x.test.mjs", check_kind: "behavioral_test" }, { exit: 0 }, { output: out });
  assert.equal(r.acceptance_valid, true, r.acceptance_reason);
});

test("a labelled count list with failed=0 reports no failure", () => {
  for (const out of [
    "total=205 passed=205 failed=0",
    "passed: 205 failed: 0",
    "ok=12 failures=0",
    "PASS=3 failed = 0\nexit:0",
    "passed: 205 failed: 0 skipped: 3",
    "passed: 205 failed: 0\nDone",
    "passed=205 failed=0 in 3.5s",
  ]) assert.equal(reportedTestFailure(out), false, out);
});

test("a labelled count list with failures, or one next to a real summary, is still reported", () => {
  for (const out of [
    "total=205 passed=200 failed=5",
    "passed: 200 failed: 5",
    "passed=9 failed=0.5",
    "passed=9 failed=01",
    "2 failed: 0 skipped",
    "Tests: 2 failed: 0 skipped",
    "Tests: 2 failed: 0 skipped, 3 passed",
    "total=205 passed=205 failed=0\n1 failed, 4 passed in 0.12s",
    "Tests: 2 failed, 3 passed",
  ]) assert.equal(reportedTestFailure(out), true, out);
});
