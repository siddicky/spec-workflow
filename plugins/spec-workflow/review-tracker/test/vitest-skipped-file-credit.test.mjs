// check-delta credited a passing Vitest file as an executed test: the pytest "N passed" pattern ran first and matched the
// "Test Files  1 passed (1)" row, so a file whose tests were all skipped (in beforeEach) counted as 1 run, and real runs
// gained one per file (AC-14 gate A1: 18 run, 19 credited; 522 run, 546 credited). Only the anchored Tests row counts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult, vitestSummary } from "../bin/check-delta.mjs";

const check = { cmd: "npx vitest run messaging/erasure.test.ts", check_kind: "behavioral_test", ac: "AC-10" };
const run = (output) => checkResult(check, { exit: 0, timed_out: false }, { revision: "abc", output });
const summary = (files, tests) => ` RUN  v3.2.4 /repo\n\n ✓ messaging/erasure.test.ts (19 tests)\n\n Test Files  ${files}\n      Tests  ${tests}\n   Start at  10:00:00\n   Duration  1.20s\n`;

test("a file whose tests were all skipped is not a pass: zero executed", () => {
  const r = run(summary("1 passed (1)", "19 skipped (19)"));
  assert.equal(r.runner_adapter, "vitest");
  assert.equal(r.executed_count, 0);
  assert.equal(r.selected_count, 19);
  assert.equal(r.acceptance_valid, false);
  assert.equal(r.execution_status, "did_not_run");
});

test("a mixed run counts passed + failed tests only, never files", () => {
  const r = run(summary("2 passed | 1 skipped (3)", "18 passed | 4 skipped (22)"));
  assert.equal(r.executed_count, 18);
  assert.equal(r.selected_count, 22);
  assert.equal(r.acceptance_valid, true);
  const big = run(summary("24 passed (24)", "522 passed | 3 todo (525)"));
  assert.equal(big.executed_count, 522);
});

test("an all-passing run is credited its tests; ANSI colour does not hide the rows", () => {
  const r = run(`\x1b[2m Test Files \x1b[22m \x1b[1m\x1b[32m1 passed\x1b[39m\x1b[22m\x1b[90m (1)\x1b[39m\n\x1b[2m      Tests \x1b[22m \x1b[1m\x1b[32m5 passed\x1b[39m\x1b[22m\x1b[90m (5)\x1b[39m\n`);
  assert.equal(r.runner_adapter, "vitest");
  assert.equal(r.executed_count, 5);
  assert.equal(r.acceptance_valid, true);
});

test("vitestSummary sums several runs and returns null without a summary", () => {
  assert.deepEqual(vitestSummary(summary("1 passed (1)", "3 passed (3)") + summary("1 passed (1)", "2 failed | 1 passed (3)")), { executed: 6, selected: 6 });
  assert.equal(vitestSummary("=== 3 passed in 0.1s ==="), null);
});

test("AC-14 F-032 / KI-13: 24 files and 522 tests is 522 executed, not 546", () => {
  const r = run(summary("24 passed (24)", "522 passed (522)"));
  assert.equal(r.runner_adapter, "vitest");
  assert.equal(r.executed_count, 522);
  assert.equal(r.selected_count, 522);
});
