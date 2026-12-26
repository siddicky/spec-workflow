import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyRun } from "../server/repro-evidence.mjs";

const file = "tests/one.test.js";
const source = 'test("one", () => { expect(readValue()).toBe(2); });';
const other = "packages/api/tests/one.test.js";

function json(status) {
  const failed = status === "failed";
  const name = "/app/" + other;
  return JSON.stringify({
    numTotalTests: 1, numPassedTests: failed ? 0 : 1, numFailedTests: failed ? 1 : 0,
    numRuntimeErrorTestSuites: 0, success: !failed,
    testResults: [{
      name,
      assertionResults: [{
        title: "one", fullName: "one", status,
        failureMessages: failed ? [
          "Error: database unavailable\n    at Object.<anonymous> (" + name + ":1:26)",
        ] : [],
      }],
    }],
  });
}

const skippedOracle = JSON.parse(json("passed"));
skippedOracle.numTotalTests = 2;
skippedOracle.numPendingTests = 1;
skippedOracle.testResults.push({
  name: "/app/" + file,
  assertionResults: [{ title: "one", fullName: "one", status: "pending", failureMessages: [] }],
});

for (const [label, phase, exit, flags, text] of [
  ["JSON hook failure", "validate", 1, "--json", json("failed")],
  ["JSON pass", "fix", 0, "--json", json("passed")],
  ["JSON pass while the oracle is skipped", "fix", 0, "--json", JSON.stringify(skippedOracle)],
  ["text pass", "fix", 0, "", [
    "PASS " + other,
    "Test Suites: 1 passed, 1 total",
    "Tests:       1 passed, 1 total",
  ].join("\n")],
]) {
  test("Jest credits no test for a sibling suite: " + label, () => {
    const cmd = `npx jest ${flags} ${file}${flags ? " 2>/dev/null" : ""}`;
    const { class: actual, executed } = classifyRun({ phase, exit, cmd, text, file, source });
    assert.deepEqual({ class: actual, executed }, { class: "unresolved", executed: 0 });
  });
}
