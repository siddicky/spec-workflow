import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";
import { classifyRun } from "../server/repro-evidence.mjs";

const check = { cmd: "npm test", check_kind: "behavioral_test" };
const passing = "1 passing (5ms)\n";

const judgments = (line) => {
  const output = `${passing}${line}\n`;
  return [
    checkResult(check, { exit: 0 }, { output }).acceptance_valid,
    classifyRun({ cmd: check.cmd, phase: "validate", exit: 1, text: output }).class,
  ];
};

test("P-6.1 application headings and diagnostics leave a passing report accepted", async (t) => {
  assert.deepEqual(judgments(""), [true, "unresolved"]);
  assert.deepEqual(judgments("Tests: 1, Assertions: 1, Failures: 1."), [false, "confirmed"]);
  assert.deepEqual(judgments("FAILED (failures=1)"), [false, "confirmed"]);

  for (const line of [
    "osa.emails_run: 1 failure",
    "osa.takedown_sync_run: 1 failed, 1 restored",
    "Summary: restored=1 failed=1",
    "Email dispatch failed: 1",
    "Recorded Tests: 1, Assertions: 1, Failures: 1.",
    "log says Tests: 1, Assertions: 1, Failures: 1.",
    "FAILED (delivery.failures=1, queued=2)",
    "FAILED (failures=1.5%)",
  ]) {
    await t.test(line, () => assert.deepEqual(judgments(line), [true, "unresolved"]));
  }
});
