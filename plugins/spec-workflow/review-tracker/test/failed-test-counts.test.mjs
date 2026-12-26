import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { installFakeDocker, write } from "./helpers/realign.mjs";

const env = setupTestEnv("rt-failed-counts-");
const testPath = process.env.PATH;
after(() => { process.env.PATH = testPath; env.cleanup(); });

const { applyDelta, checkPassed, checkResult, failureSignatures, reportedTestFailure } = await import("../bin/check-delta.mjs");
const { classifyRun, evidenceDigest } = await import("../server/repro-evidence.mjs");
const { deploymentStore } = await import("../server/orbstack.mjs");

const PYTEST = "pytest tests/test_bug.py";
const PHPUNIT = "vendor/bin/phpunit tests/BugTest.php";
const JEST = "npx jest bug.test.js";

const classify = (phase, cmd, exit, text, oracle = {}) => classifyRun({ phase, cmd, exit, timedOut: false, killed: false, text, ...oracle });
const check = (cmd, exit, text) => checkResult({ ac: "AC-1", cmd, check_kind: "behavioral_test" }, { exit }, { output: text });
const lines = (...rows) => `${rows.join("\n")}\n`;

const JEST_FILE = "bug.test.js";
const TO_BE = "expect(received).toBe(expected) // Object.is equality";
const jestBlock = (message, frames, title = "one") => [`  ● ${title}`, "", `    ${message}`, "", ...frames.map((frame) => `      at ${frame}`), ""];
const jestClosing = (tests) => ["Test Suites: 1 failed, 1 total", `Tests:       ${tests}`, "Snapshots:   0 total", "Time:        0.108 s"];
const jestRun = (blocks, tests = "1 failed, 1 total") => lines(`FAIL ./${JEST_FILE}`, ...blocks.flat(), ...jestClosing(tests));
const FAILING_BODY = 'test("one", () => { expect(1).toBe(2); });\n';
const IN_BODY = `Object.toBe (${JEST_FILE}:1:31)`;
const jestOracle = { file: JEST_FILE, source: FAILING_BODY };
const jestPass = (name = `./${JEST_FILE}`, count = 1) =>
  lines(`PASS ${name}`, "Test Suites: 1 passed, 1 total", `Tests:       ${count} passed, ${count} total`, "Snapshots:   0 total");

const singleFailures = [
  ["pytest", PYTEST, "1 failed in 0.02s\n"],
  ["pytest with the row of =", PYTEST, "=================== 1 failed in 0.02s ===================\n"],
  ["PHPUnit", PHPUNIT, lines("FAILURES!", "Tests: 1, Assertions: 1, Failures: 1.")],
  ["Jest", JEST, jestRun([jestBlock(TO_BE, [IN_BODY])]), jestOracle],
];

for (const [runner, cmd, text, oracle] of singleFailures) {
  test(`P-5.1 ${runner}: the only test of a run is confirmed when it fails`, () => {
    assert.deepEqual(classify("validate", cmd, 1, text, oracle), { class: "confirmed", executed: 1 });
  });

  test(`P-5.1 ${runner}: a reported failure with exit 0 is never passed`, () => {
    assert.equal(classify("fix", cmd, 0, text, oracle).class, "unresolved");
    assert.equal(check(cmd, 0, text).acceptance_valid, false);
  });
}

for (const [runner, cmd, text, oracle] of [
  ["pytest", PYTEST, "1 passed in 0.02s\n"],
  ["pytest with the row of =", PYTEST, "=================== 1 passed in 0.02s ===================\n"],
  ["PHPUnit", PHPUNIT, "OK (1 test, 1 assertion)\n"],
  ["Jest", JEST, jestPass(), jestOracle],
]) {
  test(`P-5.1 ${runner}: the same test is passed after the fix`, () => {
    const result = classify("fix", cmd, 0, text, oracle);
    assert.equal(result.class, "passed");
    assert.ok(result.executed > 0);
  });
}

for (const [what, cmd, text, failed, oracle] of [
  ["pytest with skipped tests", PYTEST, "1 failed, 2 skipped in 0.02s\n", 1],
  ["pytest with an error", PYTEST, "2 failed, 1 error in 0.02s\n", 2],
  ["pytest over a minute", PYTEST, "==== 1 failed in 65.32s (0:01:05) ====\n", 1],
  ["PHPUnit with an error and a skipped test", PHPUNIT, "Tests: 4, Assertions: 2, Errors: 1, Failures: 2, Skipped: 1.\n", 2],
  ["Jest with skipped and todo tests", JEST,
    jestRun([jestBlock(TO_BE, [IN_BODY]), jestBlock(TO_BE, [`Object.toBe (${JEST_FILE}:2:31)`], "two")], "2 failed, 1 skipped, 3 todo, 6 total"), 2,
    { file: JEST_FILE, source: FAILING_BODY + FAILING_BODY.replace("one", "two") }],
]) {
  test(`P-5.1 ${what}: only the failed tests are counted`, () => {
    assert.deepEqual(classify("validate", cmd, 1, text, oracle), { class: "confirmed", executed: failed });
  });
}

test("P-5.1 PHPUnit: reportedTestFailure reads a positive Failures count from the closing line only", () => {
  assert.equal(reportedTestFailure("Tests: 1, Assertions: 1, Failures: 1.\n"), true);
  assert.equal(reportedTestFailure("Tests: 1, Assertions: 1, Failures: 0.\n"), false);
  assert.equal(reportedTestFailure("Tests: 1, Assertions: 0, Errors: 1.\n"), false);
  assert.equal(reportedTestFailure("the log says Tests: 1, Assertions: 1, Failures: 1.\n"), false);
});

const withoutARunTest = [
  ["pytest: no tests ran", PYTEST, 5, "no tests ran in 0.02s\n"],
  ["pytest: 1 skipped", PYTEST, 1, "1 skipped in 0.02s\n"],
  ["pytest: 1 deselected", PYTEST, 5, "1 deselected in 0.02s\n"],
  ["PHPUnit: No tests executed!", PHPUNIT, 1, "No tests executed!\n"],
  ["Jest: 1 skipped", JEST, 1, "Tests:       1 skipped, 1 total\n"],
  ["Jest: No tests found", JEST, 1, "No tests found, exiting with code 1\n"],
];
const withAnError = [
  ["pytest: 1 error", PYTEST, 2, "1 error in 0.02s\n"],
  ["PHPUnit: Errors: 1", PHPUNIT, 2, lines("ERRORS!", "Tests: 1, Assertions: 0, Errors: 1.")],
];

for (const [what, cmd, exit, text] of [...withoutARunTest, ...withAnError]) {
  test(`P-5.2 ${what} with a non-zero exit is unresolved and counts no executed test`, () => {
    assert.equal(classify("validate", cmd, exit, text).class, "unresolved");
    assert.ok([0, null].includes(check(cmd, exit, text).executed_count));
  });
}

for (const [what, cmd, , text] of withoutARunTest) {
  test(`P-5.2 ${what} with exit 0 is not a passed test after a fix`, () => {
    assert.equal(classify("fix", cmd, 0, text).class, "unresolved");
    assert.equal(check(cmd, 0, text).acceptance_valid, false);
  });
}

test("P-5.2 pytest: 1 failed with exit 0 is unresolved", () => {
  assert.equal(classify("validate", PYTEST, 0, "1 failed in 0.02s\n").class, "unresolved");
});

for (const [what, cmd, text] of [
  ["pytest", PYTEST, "the old run had 1 failed in 0.02s\n"],
  ["pytest's word", PYTEST, "1 failed request in 0.02s\n"],
  ["PHPUnit", PHPUNIT, "the old run had Tests: 1, Assertions: 1, Failures: 1.\n"],
  ["Jest", JEST, lines(...jestBlock(TO_BE, [IN_BODY]), "the old run had Tests: 1 failed, 1 total")],
]) {
  test(`P-5.2 ${what}: a count inside a sentence is not a closing line`, () => {
    assert.equal(check(cmd, 1, text).executed_count, null);
    assert.equal(classify("validate", cmd, 1, text, jestOracle).class, "unresolved");
  });
}

for (const [runner, cmd, text, executed] of [
  ["pytest", PYTEST, "=== 1 failed, 1 passed in 0.02s ===\n", 1],
  ["unittest", "python -m unittest test_bug", lines("Ran 2 tests in 0.001s", "", "FAILED (failures=1)"), 2],
  ["Jest", JEST, "Tests:       1 failed, 1 passed, 2 total\n", 1],
  ["Vitest", "npx vitest run bug.test.ts", lines(" Test Files  1 failed (1)", "      Tests  1 failed | 1 passed (2)"), 2],
  ["PHPUnit's OK beside a failing run", PHPUNIT, lines("OK (3 tests, 3 assertions)", "Tests: 2, Assertions: 2, Failures: 1."), 3],
  ["mocha", "npx mocha bug.test.js", lines("  1 passing (5ms)", "  1 failing"), 1],
  ["cargo", "cargo test", "test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n", 2],
  ["go", "go test -v ./...", lines("=== RUN   TestA", "--- PASS: TestA (0.00s)", "=== RUN   TestB", "--- FAIL: TestB (0.00s)", "FAIL", "FAIL\texample.com/app\t0.002s"), 2],
  ["node", "node --test bug.test.mjs", lines("TAP version 13", "ok 1 - works", "not ok 2 - breaks", "1..2", "# tests 2", "# pass 1", "# fail 1"), 2],
]) {
  test(`P-5.3 ${runner}: a mixed output keeps its count`, () => {
    assert.equal(check(cmd, 1, text).executed_count, executed);
  });
}

const THROWS = 'throw new Error("no database");';
const PASSING_BODY = 'test("one", () => { expect(1).toBe(1); });\n';
const frameAt = (source, needle, name = "Object.<anonymous>") => {
  const index = source.indexOf(needle);
  assert.notEqual(index, -1, `the fixture has no ${needle}`);
  const before = source.slice(0, index).split("\n");
  return `${name} (${JEST_FILE}:${before.length}:${before.at(-1).length + 1})`;
};
const jestCase = (source, needles, message) =>
  classify("validate", JEST, 1, jestRun([jestBlock(message, needles.map((needle) => frameAt(source, needle)))]), { file: JEST_FILE, source });

for (const [what, source, needles] of [
  ["beforeAll throws", `beforeAll(() => { ${THROWS} });\n${PASSING_BODY}`, ["new Error"]],
  ["beforeEach throws", `beforeEach(() => { ${THROWS} });\n${PASSING_BODY}`, ["new Error"]],
  ["an expect in beforeAll fails", `beforeAll(() => { expect(0).toBe(1); });\n${PASSING_BODY}`, ["toBe(1)"]],
  ["a hook of many lines calls a helper",
    `function open() { ${THROWS} }\nbeforeAll(() => {\n  const a = 1;\n  const b = 2;\n  const c = a + b;\n  open(c);\n});\n${PASSING_BODY}`,
    ["new Error", "open(c)"]],
  ["afterEach throws after a body that passed", `${PASSING_BODY}afterEach(() => { ${THROWS} });\n`, ["new Error"]],
  ["a hook stands after the test on its line", `${PASSING_BODY.trimEnd()} beforeEach(() => { ${THROWS} });\n`, ["new Error"]],
  ["a comment and a string in the hook name a test call",
    `beforeAll(() => {\n  // the server that test("one") needs\n  const label = "it(";\n  ${THROWS}\n});\n${PASSING_BODY}`, ["new Error"]],
  ["the hook calls the test method of a regular expression",
    `beforeAll(() => {\n  if (/["'(]/.test("(")) ${THROWS}\n});\n${PASSING_BODY}`, ["new Error"]],
  ["the stack names only a helper that stands after the test", `${PASSING_BODY}async function open() { ${THROWS} }\nbeforeAll(open);\n`, ["new Error"]],
  ["a hook that times out names its own call", `${PASSING_BODY}beforeAll(() => new Promise(() => {}));\n`, ["beforeAll"]],
]) {
  test(`F-001 Jest: ${what}: the test stays unresolved`, () => {
    assert.equal(jestCase(source, needles, "no database").class, "unresolved");
  });
}

for (const [what, source, needles] of [
  ["a failing body", FAILING_BODY, ["toBe(2)"]],
  ["a body that calls a helper beside a hook that works",
    'function f(){ throw new Error("bug"); }\nbeforeAll(() => {});\ntest("one", () => { f(); });\n', ["new Error", "f(); }"]],
  ["test.only", 'beforeEach(() => {});\ntest.only("one", () => { expect(1).toBe(2); });\n', ["toBe(2)"]],
  ["it in a describe", 'describe("a", () => {\n  beforeEach(() => {});\n  it("one", async () => {\n    expect(1).toBe(2);\n  });\n});\n', ["toBe(2)"]],
  ["a function expression", 'beforeEach(() => {});\ntest("one", function () { expect(1).toBe(2); });\n', ["toBe(2)"]],
  ["an async function expression with a name and a timeout", 'test("one", async function one() { expect(1).toBe(2); }, 500);\n', ["toBe(2)"]],
  ["an arrow with an expression", 'test("one", () => expect(1).toBe(2));\n', ["expect(1)"]],
  ["an arrow with a type and a comment behind it", 'test("one", async (): Promise<void> => { expect(1).toBe(2); } /* slow */);\n', ["toBe(2)"]],
  ["test.each with a list", 'test.each([[1, ")"], [2, "("]])("one", (n) => {\n  expect(n).toBe(3);\n});\n', ["toBe(3)"]],
  ["test.each with a table", 'test.each`\n  n | m\n  ${1} | ${2}\n`("one", ({ n, m }) => {\n  expect(n).toBe(m);\n});\n', ["toBe(m)"]],
]) {
  test(`F-001 Jest: ${what} is confirmed`, () => {
    assert.deepEqual(jestCase(source, needles, TO_BE), { class: "confirmed", executed: 1 });
  });
}

for (const [what, frames, oracle] of [
  ["no source", [IN_BODY], { file: JEST_FILE }],
  ["no file", [IN_BODY], { source: FAILING_BODY }],
  ["no frame", [], jestOracle],
  ["a frame in another file of that name", [`Object.toBe (other/${JEST_FILE}:1:31)`], jestOracle],
  ["a frame past the end of the source", [`Object.toBe (${JEST_FILE}:9:31)`], jestOracle],
]) {
  test(`F-001 Jest: a failure with ${what} is unresolved`, () => {
    assert.equal(classify("validate", JEST, 1, jestRun([jestBlock(TO_BE, frames)]), oracle).class, "unresolved");
  });
}

test("F-001 Jest: what a passing body logged does not turn a failing hook into its failure", () => {
  const source = `test("one", () => { console.log("ran"); });\nafterEach(() => { ${THROWS} });\n`;
  const text = jestRun([jestBlock("console.log", [frameAt(source, "log(", "Object.log")], "Console"), jestBlock("no database", [frameAt(source, "new Error")])]);
  assert.equal(classify("validate", JEST, 1, text, { file: JEST_FILE, source }).class, "unresolved");
});

for (const [what, cmd, exit, text, oracle] of [
  ["pytest: no test ran", PYTEST, 5, lines("1 failed in 0.02s", "no tests ran in 0.01s")],
  ["pytest: the test was skipped", PYTEST, 1, lines("1 failed in 0.02s", "1 skipped in 0.01s")],
  ["pytest: only an error", PYTEST, 1, lines("1 failed in 0.02s", "1 error in 0.01s")],
  ["PHPUnit: only errors", PHPUNIT, 2, lines("Tests: 1, Assertions: 1, Failures: 1.", "", "ERRORS!", "Tests: 1, Assertions: 0, Errors: 1.")],
  ["PHPUnit: No tests executed!", PHPUNIT, 1, lines("Tests: 1, Assertions: 1, Failures: 1.", "", "No tests executed!")],
  ["Jest: the test was skipped", JEST, 1, jestRun([jestBlock(TO_BE, [IN_BODY])]) + lines(...jestClosing("1 skipped, 1 total")), jestOracle],
  ["Jest: no body is named in the last run", JEST, 1, jestRun([jestBlock(TO_BE, [IN_BODY])]) + jestRun([jestBlock("no database", [])]), jestOracle],
]) {
  test(`F-001 an earlier failing summary does not count, ${what}`, () => {
    assert.equal(classify("validate", cmd, exit, text, oracle).class, "unresolved");
  });
}

const mixedRuns = [
  ["pytest", PYTEST, "1 failed, 1 passed in 0.01s\n", "5 passed in 0.02s\n"],
  ["PHPUnit", PHPUNIT, lines("FAILURES!", "Tests: 2, Assertions: 2, Failures: 1."), "OK (5 tests, 5 assertions)\n"],
  ["Jest", JEST, jestRun([jestBlock(TO_BE, [IN_BODY])], "1 failed, 1 passed, 2 total"), jestPass(undefined, 5), jestOracle],
];

for (const [runner, cmd, mixed, , oracle] of mixedRuns) {
  test(`F-001 ${runner}: a mixed run on its own is counted once, also when it is reported twice`, () => {
    assert.deepEqual(classify("validate", cmd, 1, mixed, oracle), { class: "confirmed", executed: 2 });
    assert.deepEqual(classify("validate", cmd, 1, mixed + mixed, oracle), { class: "confirmed", executed: 2 });
  });
}

const twoRuns = [
  ["pytest: two failing runs of other sizes", PYTEST, "3 failed in 0.02s\n", "1 failed in 0.01s\n"],
  ["pytest: a failing run and a pass", PYTEST, "1 failed in 0.02s\n", "1 passed in 0.01s\n"],
  ["PHPUnit: a failing run and a pass", PHPUNIT, "Tests: 1, Assertions: 1, Failures: 1.\n", "OK (1 test, 1 assertion)\n"],
  ["PHPUnit: no test and a pass", PHPUNIT, "No tests executed!\n", "OK (1 test, 1 assertion)\n"],
  ["Jest: a failing run and a pass", JEST, jestRun([jestBlock(TO_BE, [IN_BODY])]), jestPass(), jestOracle],
  ...mixedRuns.map(([runner, cmd, mixed, other, oracle]) => [`${runner}: a mixed run and another one`, cmd, other, mixed, oracle]),
];

for (const [what, cmd, one, two, oracle] of twoRuns) {
  test(`F-001 runs that differ count no test, in every phase and order, ${what}`, () => {
    for (const phase of ["validate", "fix"]) for (const exit of [0, 1]) for (const text of [one + two, two + one]) {
      const result = classify(phase, cmd, exit, text, oracle);
      assert.deepEqual([result.class, result.executed], ["unresolved", 0], `${phase}, exit ${exit}: ${text}`);
    }
  });
}

for (const [what, cmd, exit, text, oracle] of [
  ["pytest: the last run only collected", PYTEST, 1, lines("1 failed, 1 passed in 0.02s", "2 tests collected in 0.01s")],
  ["pytest: the last run collected nothing", PYTEST, 5, lines("1 failed, 1 passed in 0.02s", "=== no tests collected (2 deselected) in 0.02s ===")],
  ["pytest: the last run passed and the command failed", PYTEST, 1, lines("1 failed in 0.02s", "1 passed in 0.01s")],
  ["Jest: a test's name holds a count", JEST, 1, jestRun([jestBlock("no database", [], "only 1 passed, 2 failed")]), jestOracle],
  ["Jest: a hook failed beside a test that passed", JEST, 1,
    jestRun([jestBlock("no database", [`Object.<anonymous> (${JEST_FILE}:1:26)`])], "1 failed, 1 passed, 2 total"),
    { file: JEST_FILE, source: `beforeEach(() => { ${THROWS} });\n${PASSING_BODY}` }],
]) {
  test(`F-001 a run without a failing body is not confirmed, ${what}`, () => {
    assert.equal(classify("validate", cmd, exit, text, oracle).class, "unresolved");
  });
}

for (const [what, cmd, text] of [
  ["pytest", PYTEST, "1 passed, 1 error in 0.02s\n"],
  ["PHPUnit", PHPUNIT, lines("ERRORS!", "Tests: 2, Assertions: 1, Errors: 1.")],
  ["PHPUnit's class without a test", PHPUNIT, lines("WARNINGS!", "Tests: 1, Assertions: 0, Warnings: 1.")],
]) {
  test(`F-001 ${what}: an error or a warning with exit 0 is not a passed test after a fix`, () => {
    assert.equal(classify("fix", cmd, 0, text).class, "unresolved");
  });
}

const jestJson = (status) => JSON.stringify({
  numFailedTests: Number(status === "failed"), numPassedTests: Number(status === "passed"), numRuntimeErrorTestSuites: 0, numTotalTests: 1,
  success: status === "passed", testResults: [{ name: `/app/${JEST_FILE}`, assertionResults: [{ title: "one", fullName: "one", status,
    failureMessages: status === "failed" ? [`Error: ${TO_BE}\n    at Object.toBe (/app/${JEST_FILE}:1:31)`] : [] }] }],
});

test("F-001 Jest's JSON report is no evidence, in every phase, whole or cut off, alone or beside Jest's text", () => {
  for (const [status, exit, own] of [["failed", 1, jestRun([jestBlock(TO_BE, [IN_BODY])])], ["passed", 0, jestPass()]]) {
    const report = jestJson(status);
    for (const json of [report, JSON.stringify(JSON.parse(report), null, 2), report.slice(0, -1)])
      for (const text of [json, lines(json, own), own + json])
        for (const phase of ["validate", "fix"]) for (const cmd of ["npx jest --json bug.test.js", "npm test -- bug.test.js"]) {
          const result = classify(phase, cmd, exit, text, jestOracle);
          assert.deepEqual([result.class, result.executed], ["unresolved", 0], `${phase}, ${cmd}: ${text}`);
        }
  }
});

const NESTED = `tests/${JEST_FILE}`;
const SIBLING = `packages/api/${NESTED}`;
const nestedOracle = { file: NESTED, source: FAILING_BODY };
const nestedFailure = (name, frame) => lines(`FAIL ${name}`, ...jestBlock(TO_BE, [frame]), ...jestClosing("1 failed, 1 total"));
const nestedJest = `npx jest ${NESTED}`;

for (const [what, name, oracle] of [
  ["a file in a folder", NESTED, nestedOracle],
  ["a slow file", `${NESTED} (5.322 s)`, nestedOracle],
  ["a slow file without a folder", `./${JEST_FILE} (12.1 s)`, jestOracle],
]) {
  test(`F-001 Jest: a run that names ${what} counts`, () => {
    assert.deepEqual(classify("fix", nestedJest, 0, jestPass(name), oracle), { class: "passed", executed: 1 });
    assert.deepEqual(classify("validate", nestedJest, 1, nestedFailure(name, `Object.toBe (${oracle.file}:1:31)`), oracle), { class: "confirmed", executed: 1 });
  });
}

test("F-001 Jest: a run printed in colors counts", () => {
  const text = "\x1b[0m\x1b[7m\x1b[1m\x1b[32m PASS \x1b[39m\x1b[22m\x1b[27m\x1b[0m \x1b[2m./\x1b[22m\x1b[1mbug.test.js\x1b[22m\n"
    + "\x1b[1mTest Suites: \x1b[22m\x1b[1m\x1b[32m1 passed\x1b[39m\x1b[22m, 1 total\n\x1b[1mTests:       \x1b[22m\x1b[1m\x1b[32m1 passed\x1b[39m\x1b[22m, 1 total\n";
  assert.deepEqual(classify("fix", JEST, 0, text, jestOracle), { class: "passed", executed: 1 });
});

const passedSuites = (names, suites, tests = "1 passed, 1 total") => lines(...names.map((name) => `PASS ${name}`), `Test Suites: ${suites}`, `Tests:       ${tests}`);
for (const [what, exit, text, cmd = nestedJest] of [
  ["a sibling of the same name passed", 0, jestPass(SIBLING)],
  ["a sibling's hook failed where the file has its body", 1, nestedFailure(SIBLING, `Object.<anonymous> (${NESTED}:1:31)`)],
  ["a sibling's hook failed in the sibling", 1, nestedFailure(SIBLING, `Object.<anonymous> (${SIBLING}:1:31)`)],
  ["the file passed beside a sibling", 0, passedSuites([SIBLING, NESTED], "2 passed, 2 total", "2 passed, 2 total")],
  ["a sibling passed beside the file, which was skipped", 0, passedSuites([SIBLING], "1 skipped, 1 passed, 1 of 2 total", "1 skipped, 1 passed, 2 total")],
  ["a second suite is only in the closing lines", 0, passedSuites([NESTED], "2 passed, 2 total")],
  ["ten more suites are only in the closing lines", 0, passedSuites([NESTED], "11 passed, 11 total")],
  ["a sibling is only in the line of its file", 0, passedSuites([SIBLING, NESTED], "1 passed, 1 total")],
  ["no line names a file", 0, passedSuites([], "1 passed, 1 total")],
  ["no line counts the suites", 0, lines(`PASS ${NESTED}`, "Tests:       1 passed, 1 total")],
  ["the line has a project's display name", 0, jestPass(`api ${NESTED}`)],
  ["the file's line and the closing lines differ", 0, passedSuites([NESTED], "1 failed, 1 total")],
  ["another reporter prints another runner's words", 0, "  1 passing (5ms)\n"],
  ["a test logs another runner's closing line", 0, "1 passed in 0.02s\n"],
  ["a second run did not end", 0, `${jestPass(NESTED)}FAIL ${NESTED}\n`],
  ["a wrapper prefixed every line", 0, jestPass(SIBLING).replace(/^/gm, "api:test: "), "npx turbo run test"],
]) {
  test(`F-001 Jest: no test counts when ${what}`, () => {
    for (const phase of ["validate", "fix"]) {
      const result = classify(phase, cmd, exit, text, nestedOracle);
      assert.deepEqual([result.class, result.executed], ["unresolved", 0], phase);
    }
  });
}

test("F-001 Jest: a pass counts only for a known file", () => {
  const result = classify("fix", JEST, 0, jestPass());
  assert.deepEqual([result.class, result.executed], ["unresolved", 0]);
});

test("F-001 Jest: two runs with the same passes differ when a suite failed in one of them", () => {
  const loadError = lines(`FAIL ${SIBLING}`, "  ● Test suite failed to run", "", "    SyntaxError: Unexpected token", "")
    + passedSuites([NESTED], "1 failed, 1 passed, 2 total");
  const lateHook = lines(`FAIL ${NESTED}`, "  ● Test suite failed to run", "", "    no database", "",
    "Test Suites: 1 failed, 1 total", "Tests:       1 passed, 1 total");
  for (const other of [loadError, lateHook]) for (const text of [jestPass(NESTED) + other, other + jestPass(NESTED)]) {
    const result = classify("fix", nestedJest, 0, text, nestedOracle);
    assert.deepEqual([result.class, result.executed], ["unresolved", 0], text);
  }
});

test("F-001 another runner keeps its count when its output quotes a row of Jest", () => {
  const text = lines("parsed Tests: 1 passed, 1 total", " Test Files  1 passed (1)", "      Tests  3 passed (3)");
  assert.deepEqual(classify("fix", "npx vitest run bug.test.ts", 0, text), { class: "passed", executed: 3 });
});

test("F-001 Vitest's JSON report through a script keeps the count that checkResult gives", () => {
  const text = JSON.stringify({ numTotalTests: 2, numPassedTests: 1, numFailedTests: 1, success: false, testResults: [] });
  const cmd = "npm --silent test -- bug.test.ts --reporter=json";
  assert.equal(check(cmd, 1, text).executed_count, 2);
  assert.deepEqual(classify("validate", cmd, 1, text), { class: "confirmed", executed: 2 });
});

test("F-001 Vitest's JSON report keeps its count", () => {
  const text = JSON.stringify({ numTotalTests: 2, numPassedTests: 1, numFailedTests: 1, success: false, testResults: [] });
  assert.deepEqual(classify("validate", "npx vitest run bug.test.ts --reporter=json", 1, text), { class: "confirmed", executed: 2 });
});

for (const [what, source] of [
  ["the table, with a long comment before the body's list",
    `test.each([fixture(() => { ${THROWS} })])/*${" the rows ".repeat(30)}*/("one", () => { expect(1).toBe(2); });\n`],
  ["a table whose tests are registered elsewhere", `const each = test.each([fixture(() => { ${THROWS} })]);\neach("one", () => {});\n`],
  ["the name", `test(fixture(() => { ${THROWS} }), () => { expect(1).toBe(2); });\n`],
  ["a call that returns the body", `test("one", fixture(() => { ${THROWS} }));\n`],
  ["a call on the function", `test("one", function () { expect(1).toBe(1); }.call(null, fixture(() => { ${THROWS} })));\n`],
  ["an operator after the function", `test("one", function () { expect(1).toBe(1); } && fixture(() => { ${THROWS} }));\n`],
  ["an operator before the function", `test("one", fixture(() => { ${THROWS} }) && (() => { expect(1).toBe(1); }));\n`],
  ["the body's default parameter", `test("one", (a = fixture(() => { ${THROWS} })) => { expect(1).toBe(1); });\n`],
  ["the argument after the body", `test("one", () => { expect(1).toBe(1); }, fixture(() => { ${THROWS} }));\n`],
]) {
  test(`F-001 Jest: a setup callback in ${what} is not the test's body`, () => {
    assert.equal(jestCase(source, ["new Error"], "no database").class, "unresolved");
  });
}

test("F-001 Jest: a stack that a hook's message quotes is no evidence", () => {
  const block = ["  ● one", "", "    the last run failed:", `        at ${IN_BODY}`, "", "      at open (db.js:1:1)", ""];
  assert.equal(classify("validate", JEST, 1, jestRun([block]), jestOracle).class, "unresolved");
});

for (const [runner, cmd, text] of singleFailures) {
  test(`F-002 ${runner}: a check that a plan names gets no count from a run with only failures`, () => {
    const row = check(cmd, 1, text);
    assert.equal(row.executed_count, null);
    assert.equal(row.acceptance_valid, false);
  });
}

test("F-002 PHPUnit: a check that is red on the base is refused when another test fails now", () => {
  const log = (name) => {
    const file = path.join(env.root, `${name}.log`);
    fs.writeFileSync(file, lines("There was 1 failure:", "", `1) Tests\\BugTest::${name}`, "Failed asserting that false is true.", "", "FAILURES!", "Tests: 3, Assertions: 3, Failures: 1."));
    return file;
  };
  const cmd = "vendor/bin/phpunit";
  const signatures = failureSignatures(log("testOld"));
  const planned = { ac: null, cmd, check_kind: "regression_check", delta_of: cmd, baseline_sigs: signatures.sigs ?? signatures };
  const row = applyDelta(planned, checkResult(planned, { exit: 1, timed_out: false, log: log("testNew") }, { revision: "x", cwd: env.root }));
  assert.equal(checkPassed(row), false);
});

const docker = installFakeDocker(env.root);
const containerRun = async (source, { stdout = "", stderr = "", status = 1, phase = "validate", cmd = JEST, deployed = source }) => {
  const run = "i-00000000-0000-0000-0000-000000000001";
  const deployment_id = "a".repeat(32);
  const sha256 = evidenceDigest(Buffer.from(source));
  const dir = path.join(env.stateDir, "orbstack", run, deployment_id);
  const model = { services: { web: { image: "node" } } };
  write(path.join(dir, "deployment.json"), {
    deployment_id, project: "specwf-test", status: "ready", environment_sha256: "e".repeat(64), overlay: { [JEST_FILE]: sha256 },
  });
  write(path.join(dir, "compose.json"), model);
  write(path.join(dir, "source", JEST_FILE), deployed);
  docker.setControl({ model, exec: [
    { when: "web sha256sum", stdout: `${sha256}  ${JEST_FILE}\n` },
    { when: "web sh -c", status, stdout, stderr },
  ] });
  const { receipt } = await deploymentStore(env.stateDir).runRepro(run, {
    deployment_id, task: "T-1", id: "R-1", oracle: { path: JEST_FILE, sha256 }, service: "web", cmd, phase, attempt: 1,
  });
  return { class: receipt.repro.class, executed: receipt.repro.executed };
};

test("F-001 the container's reproduction run hands over the test's path and its text", async () => {
  assert.deepEqual(await containerRun(FAILING_BODY, { stderr: jestRun([jestBlock(TO_BE, [IN_BODY])]) }), { class: "confirmed", executed: 1 });
  const hook = `beforeAll(() => { expect(0).toBe(1); });\n${PASSING_BODY}`;
  assert.equal((await containerRun(hook, { stderr: jestRun([jestBlock(TO_BE, [frameAt(hook, "toBe(1)", "Object.toBe")])]) })).class, "unresolved");
});

test("F-001 the container's reproduction run uses no text that is not the approved test", async () => {
  assert.equal((await containerRun(FAILING_BODY, { stderr: jestRun([jestBlock(TO_BE, [IN_BODY])]), deployed: `${FAILING_BODY}\n` })).class, "unresolved");
});

test("F-001 the container's run: Jest's JSON report on stdout takes the credit from its text on stderr", async () => {
  assert.deepEqual(await containerRun(PASSING_BODY, {
    phase: "fix", status: 0, cmd: `npx jest --json ${JEST_FILE}`, stdout: lines(jestJson("passed")), stderr: jestPass(),
  }), { class: "unresolved", executed: 0 });
  assert.deepEqual(await containerRun(PASSING_BODY, { phase: "fix", status: 0, stderr: jestPass() }), { class: "passed", executed: 1 });
});
