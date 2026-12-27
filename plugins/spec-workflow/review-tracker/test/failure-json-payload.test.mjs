import { test } from "node:test";
import assert from "node:assert/strict";
import { checkResult } from "../bin/check-delta.mjs";
import { classifyRun } from "../server/repro-evidence.mjs";

const cmd = "npm test";
const check = { cmd, check_kind: "behavioral_test" };
const passing = "  1 passing (5ms)\n";
const judgments = (output) => [
  checkResult(check, { exit: 0 }, { output }).acceptance_valid,
  classifyRun({ cmd, phase: "validate", exit: 1, text: output }).class,
];

test("P-6.1 JSON string fields do not report failed tests", async (t) => {
  const report = {
    numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, success: true,
    testResults: [{ assertionResults: [{
      title: "accepts failed=5 passed=200 counters", status: "passed",
    }] }],
  };

  const reportPasses = (value, indent) => checkResult(check, { exit: 0 }, {
    output: JSON.stringify(value, null, indent),
  }).acceptance_valid;
  assert.equal(reportPasses({ ...report, numPassedTests: 0, numFailedTests: 1 }), false);
  for (const indent of [0, 2]) {
    await t.test(`JSON report with indent ${indent}`, () => {
      assert.equal(reportPasses(report, indent), true);
    });
  }

  await t.test("JSON application log", () => {
    const log = JSON.stringify({ level: "info", msg: "previous run: failed=2 passed=3" });
    assert.deepEqual(judgments(`${log}\n${passing}`), [true, "unresolved"]);
  });
});
