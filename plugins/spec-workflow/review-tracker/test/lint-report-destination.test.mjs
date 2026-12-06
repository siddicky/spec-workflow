import assert from "node:assert/strict";
import test from "node:test";
import { parsePlan, reportLeavesLog } from "../server/impl.mjs";

// A test check's executed count is read from the lane's log. A runner's JSON report on stdout is counted there (Jest/Vitest,
// Playwright, go test -json, pytest); a report sent to a file, or stdout redirected away, leaves the log with no count and
// the check is rejected after the lanes have run. The plan is linted for that when it is created.
const stays = [
  "jest --json src/a.test.js",
  "vitest run --reporter=json a.test.ts",
  "node --test a.test.mjs",
  "pytest -q tests/test_a.py",
  "node --test a.test.mjs 2>&1",
  "node --test a.test.mjs | tee out.tap",
  "node --test a.test.mjs > out.tap; cat out.tap",
  "jest --reporters=default --json --outputFile=out.json a.test.js",
  "node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=tap --test-reporter-destination=out.tap a.test.mjs",
  "node --test --test-reporter=tap a.test.mjs",
  "grep -q '>' a.test.mjs && node --test a.test.mjs",
];
const leaves = [
  "jest --json --outputFile=out.json a.test.js",
  "jest --json --output-file out.json a.test.js",
  'jest --json --outputFile="out.json" a.test.js',
  "vitest run --reporter=json --outputFile out.json a.test.ts",
  "jest --json a.test.js > out.json",
  "jest --json a.test.js >out.json",
  "node --test a.test.mjs >> out.tap",
  "node --test a.test.mjs &> out.log",
  "node --test a.test.mjs > /dev/null 2>&1",
  "node --test --test-reporter=tap --test-reporter-destination=out.tap a.test.mjs",
];

test("a test command whose report reaches the log is not flagged", () => {
  for (const cmd of stays) assert.equal(reportLeavesLog(cmd), null, cmd);
});

test("a test command that sends its only report away from the log is flagged, with where it goes", () => {
  for (const cmd of leaves) assert.match(reportLeavesLog(cmd) ?? "", /\S/, cmd);
  assert.match(reportLeavesLog("jest --json --outputFile=out.json a.test.js"), /out\.json/);
  assert.match(reportLeavesLog("node --test a.test.mjs > out.tap"), /out\.tap/);
});

const plan = (verified) => `
## Steps

1. Write the state.
   Files: \`state.mjs\`
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | ${verified} |
`;
const warnings = (verified) => parsePlan(plan(verified), process.env.PATH, process.cwd()).warnings;

test("the plan warns when a behavioral or regression check sends its report to a file", () => {
  for (const tag of ["[behavioral_test]", "[regression_check]"]) {
    const w = warnings(`${tag} \`node --test a.test.mjs > out.tap\``);
    assert.ok(w.some((x) => x.startsWith("AC-1:") && /out\.tap/.test(x) && /log/.test(x)), `${tag}: ${w.join(" | ")}`);
  }
});

test("the plan does not warn for a static check, or for a report that stays on stdout", () => {
  assert.deepEqual(warnings("[static_assertion] `node --test a.test.mjs > out.tap`").filter((x) => /out\.tap|report/.test(x)), []);
  assert.deepEqual(warnings("[behavioral_test] `node --test a.test.mjs`").filter((x) => /report/.test(x)), []);
  assert.deepEqual(warnings("[behavioral_test] `node --test a.test.mjs | tee out.tap`").filter((x) => /report/.test(x)), []);
});
