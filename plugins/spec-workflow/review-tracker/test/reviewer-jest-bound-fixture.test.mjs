import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyRun } from "../server/repro-evidence.mjs";

const file = "one.test.js";
const source = [
  "function dbFixture(setup) { beforeEach(setup); }",
  'test("one", function () { expect(1).toBe(1); }.bind(',
  "  null, dbFixture(async () => {",
  "    await Promise.resolve();",
  '    throw new Error("Database unavailable");',
  "  }),",
  "));",
].join("\n");

const text = [
  "FAIL ./one.test.js", "  ● one", "", "    Database unavailable", "",
  "      at Object.<anonymous> (one.test.js:5:11)", "",
  "Test Suites: 1 failed, 1 total", "Tests:       1 failed, 1 total",
].join("\n");
const json = JSON.stringify({
  numTotalTests: 1, numFailedTests: 1, numPassedTests: 0,
  numRuntimeErrorTestSuites: 0, success: false,
  testResults: [{
    name: "/app/one.test.js",
    assertionResults: [{
      title: "one", status: "failed",
      failureMessages: ["Error: Database unavailable\n    at Object.<anonymous> (/app/one.test.js:5:11)"],
    }],
  }],
});

for (const [flags, output] of [["", text], ["--json ", json]]) {
  test(`Jest ${flags || "text"} does not credit the fixture’s hook`, () => {
    const actual = classifyRun({
      phase: "validate", cmd: `npx jest ${flags}${file}`, exit: 1, text: output, file, source,
    });
    assert.deepEqual(
      { class: actual.class, executed: actual.executed },
      { class: "unresolved", executed: 0 },
    );
  });
}
