import { test, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { installFakeDocker, write } from "./helpers/realign.mjs";

const env = setupTestEnv("rt-printed-counts-");
const testPath = process.env.PATH;
after(() => { process.env.PATH = testPath; env.cleanup(); });

const { checkResult, reportedTestFailure } = await import("../bin/check-delta.mjs");
const { deploymentStore } = await import("../server/orbstack.mjs");

const RUN = "i-00000000-0000-0000-0000-000000000001";
const DEPLOYMENT = "a".repeat(32);
const EXPECTED = "AC-6: ok";
const model = { services: { web: { image: "node" } } };
const docker = installFakeDocker(env.root);
const deployment = path.join(env.stateDir, "orbstack", RUN, DEPLOYMENT);
write(path.join(deployment, "deployment.json"), { deployment_id: DEPLOYMENT, project: "specwf-test", status: "ready", environment_sha256: "e".repeat(64) });
write(path.join(deployment, "compose.json"), model);
write(path.join(deployment, "source", "package.json"), {});

const lines = (...rows) => `${rows.join("\n")}\n`;
const passingRunWith = (...rows) => lines("TAP version 13", "ok 1 - works", "1..1", ...rows, "# tests 1", "# pass 1", "# fail 0");

const onHost = (output) => {
  const { acceptance_valid, acceptance_reason } = checkResult({ ac: "AC-6", cmd: "npm test", check_kind: "behavioral_test" }, { exit: 0 }, { output });
  return { accepted: acceptance_valid, reason: acceptance_reason };
};
const inContainer = async (output) => {
  docker.setControl({ model, exec: [{ when: "web npm test", status: 0, stdout: `${output}${EXPECTED}\n` }] });
  const { outcome, reason } = await deploymentStore(env.stateDir).check(RUN, {
    deployment_id: DEPLOYMENT, claim: "AC-6", service: "web", argv: ["npm", "test"], expected: EXPECTED, observation: "the run passes",
  });
  return { accepted: outcome === "verified", reason };
};

const assertAccepted = async (output) => {
  assert.deepEqual(onHost(output), { accepted: true, reason: undefined });
  assert.deepEqual(await inContainer(output), { accepted: true, reason: undefined });
};
const assertRefusedForTheFailure = async (output) => {
  assert.deepEqual(onHost(output), { accepted: false, reason: "runner reported a test failure despite the command exiting zero" });
  assert.deepEqual(await inContainer(output), { accepted: false, reason: "runner reported a test failure" });
};

for (const line of [
  "ok   the sweep ran 26 failures",
  "ok   each of the 3 failures is logged once",
  "osa.takedown_sync_run marked=0 hidden=0 restored=1 failed=1",
  "osa.emails_run claimed=1 failures=1",
]) {
  test(`P-6.1 a passing run that prints "${line}" is accepted`, () => assertAccepted(passingRunWith(line)));
}

test("P-6.2 the run without an added line is accepted", () => assertAccepted(passingRunWith()));

for (const rows of [
  ["passed=200 failed=5"],
  ["failed=5 passed=200"],
  ["503 assertions, 2 failures"],
  ["Tests: 2 failed, 3 passed, 5 total"],
  ["3 failures"],
  ["  1 failed"],
  ["1 failed, 2 skipped in 0.02s"],
  ["12 examples, 2 failures"],
  ["# fail 1"],
  ["FAILED (failures=1)"],
  ["Tests: 1, Assertions: 1, Failures: 1."],
  ["Failed: 1"],
  ["web | 1 failed in 0.02s"],
  ["api_1  |   1 failing"],
  ["[1] 3 failures"],
  [" Test Files  1 failed (1)", "      Tests  1 failed (1)"],
  [" Test Files  1 failed (1)", "      Tests  3 failed | 1 skipped (4)"],
]) {
  test(`P-6.2 a run that exits 0 and reports "${rows.map((row) => row.trim()).join(" / ")}" is refused`, () => assertRefusedForTheFailure(passingRunWith(...rows)));
}

test("P-6.2 a JSON report with a failed test is refused with exit 0", async () => {
  await assertRefusedForTheFailure(lines(JSON.stringify({ numTotalTests: 2, numPassedTests: 1, numFailedTests: 1, success: false })));
});

const failureLines = (rows) => rows.filter((row) => reportedTestFailure(`${row}\n`));

test("P-6.1 every passing result mark leaves its line out", () => {
  assert.deepEqual(failureLines(["✔ 2 tests with 1 failed", "✓ 2 tests with 1 failed", "√ 2 tests with 1 failed", "ok 2 tests with 1 failed", "ok 7 - 2 tests with 1 failed"]), []);
});

test("P-6.1 a zero count is no failure in any place", () => {
  assert.deepEqual(failureLines([
    "passed=200 failed=0", "failed: 0 passed: 200", "passed: 200 failed: 0", "Tests: 0 failed: 5 passed", "0 failures",
    "web | 0 failed, 3 passed in 0.02s", "      Tests  4 passed (4)",
  ]), []);
});

test("P-6.1 a count inside a sentence is no failure, also behind a prefix", () => {
  const sentences = ["the sweep ran 26 failures", "1 failed request in 0.02s", "the import had 1 failed request in 0.02s", "the log says Tests: 1, Assertions: 1, Failures: 1."];
  assert.deepEqual(failureLines([...sentences, ...sentences.map((row) => `web | ${row}`)]), []);
});

test("P-6.1 a word that is only a part of a field name labels no count", () => {
  assert.deepEqual(failureLines([
    "mail.delivery.passed=7 mail.delivery.failed=1", "mail-delivery-passed=7 mail-delivery-failed=1",
    "delivery mail.passed=7 failed=1", "tests=7 mail.failed=1", "delivery sent=7 tests.mail=1 failed=1", "tests=7 sent=1 failed-logins=0",
  ]), []);
});

test("P-6.1 Failed: with a number inside a sentence or on the next line is no failure", () => {
  assert.deepEqual(failureLines(["Delivery metrics: Claimed: 7, Failed: 1", "web | the import said Failed: 1", "Failed:\n1 address was rejected"]), []);
});

test("P-6.2 Failed: on a line of its own is a failure, also behind a prefix or with a share", () => {
  const rows = ["     Failed: 1", "web | Failed: 1", "2026-12-26T10:00:00Z Failed: 1", "Failed: 1 (10%)", "Failed: 1 of 10"];
  assert.deepEqual(failureLines(rows), rows);
});

test("P-6.2 a count of failed subtests is a failure when no other count is", () => {
  const rows = ["1 subtests failed in 0.02s", "2 passed, 3 subtests passed, 1 subtests failed in 0.02s"];
  assert.deepEqual(failureLines([...rows, "2 passed, 3 subtests passed in 0.02s", "200 subtests failed=0 passed=200"]), rows);
});

test("P-6.2 a time stamp does not hide a count, a Vitest row or PHPUnit's closing line", () => {
  const rows = ["3 failures", "      Tests  1 failed (1)", "Tests: 1, Assertions: 1, Failures: 1."]
    .flatMap((row) => ["2026-12-26T10:00:00Z", "2026-12-26 10:00:00,123", "[10:00:00]", "10:00:00.5"].map((stamp) => `${stamp} ${row}`));
  assert.deepEqual(failureLines(rows), rows);
});

test("P-6.2 the failed line of other runners' summaries is a failure", () => {
  const rows = [
    "=================== 1 failed, 1 error in 65.32s (0:01:05) ===================",
    "test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s",
    "Failed!  - Failed:     1, Passed:     4, Skipped:     0, Total:     5",
    "  failed: 1",
    "3 scenarios (1 failed, 2 passed)",
    "0 features passed, 1 failed, 0 skipped",
    "Tests run: 5, Failures: 1, Errors: 0, Skipped: 0",
    "Executed 5 tests, with 1 failure (0 unexpected) in 0.010 (0.012) seconds",
    "50 unit tests passed, 2 failed",
    "ok=5 failed=1",
    "✖ 2 failed",
    "  1/2 failed (3s)",
  ];
  assert.deepEqual(failureLines(rows), rows);
});

test("P-6.2 a count on a line that ends in a carriage return is read", () => {
  assert.equal(reportedTestFailure("1 passed\r\n  1 failed\r\n"), true);
});

test("P-6.2 a line that holds only counts is read whatever its nouns and other counters are", () => {
  const rows = [
    "2 failing tests", "3 test(s) failed", "Retries: 1, Failed: 1", "failed=1, retries=2",
    "Tests failed: 1", "2 skipped, and 1 failed", "web | Summary: 10 tests, 2 tests failed", "Failed: 2 tests, Skipped: 1 tests",
  ];
  assert.deepEqual(failureLines(rows), rows);
});

test("P-6.2 a count that can be read as a failure stays one", () => {
  const rows = ["passed 3 failed 1", "tests=2 failed, 3 passed", "Passed: 3, Failed: 2 skipped", "failed=5 | passed=200", "Tests  1 skipped | 3 failed (4)"];
  assert.deepEqual(failureLines(rows), rows);
});

test("P-6.1 a number that belongs to a label is no number of the word behind it", () => {
  assert.deepEqual(failureLines([
    "delivery claimed=1 checks=degraded failed=1", "delivery claimed=1 checks degraded failed=1", "delivery retried 1 checks=degraded failed=1",
    "tests=3 failed=0 skipped=1", "200 tests passed without failures", "passed=3 failed=true",
  ]), []);
});

test("P-6.1 a number before a label is no failure of that label", () => {
  assert.deepEqual(failureLines(["passed 3 failed 0", "Tests  3 passed | 2 expected fail (5)", "tests=3 failed=true"]), []);
});

test("P-6.1 a JSON list on one line is not read as text", () => {
  assert.deepEqual(failureLines([JSON.stringify([{ title: "accepts failed=5 passed=200 counters" }])]), []);
});

test("P-6.2 shares, expected failures and a row name do not hide a failure count", () => {
  const rows = ["Failed: 1 (10%), Passed: 9 (90%)", "✖  1 of 2 failed (50%)  00:02  3  2  1", "Tests  1 failed | 2 expected fail (3)", "Tests: 1 assertions failing; 1 assertions flaky (3)"];
  assert.deepEqual(failureLines(rows), rows);
});

test("P-6.2 a wrapper's prefix does not hide a Vitest row or a count", () => {
  const wrappers = [
    "api:test: ", "@scope/api:test:unit: ", "//:test: ", "packages/api test: ", ". test: ", "@scope/api: ", "[@scope/api]: ",
    "#11 0.532 ", "build\tRun tests\t2025-12-27T15:00:00.1234567Z ",
  ];
  const rows = [" Test Files  1 failed (1)", "      Tests  1 failed (1)", "      Tests  3 failed | 1 skipped (4)", "  3 failing", '{"msg":"Tests  1 failed (1)"}'];
  const wrapped = [...wrappers.flatMap((prefix) => rows.map((row) => prefix + row)), "api:   3 failing", "api test:   3 failing"];
  assert.deepEqual(failureLines(wrapped), wrapped);
  const passing = ["      Tests  1 passed (1)", "  0 failing", "Total: 5 Failed: 0", '{"msg":"previous run: failed=2 passed=3"}', "the sweep ran 26 failures"];
  assert.deepEqual(failureLines(wrappers.flatMap((prefix) => passing.map((row) => prefix + row))), []);
});

test("P-6.2 a failure line that a runner prints in a form of its own is a failure", () => {
  const rows = [
    "***Test Failed*** 2 failures and 1 skipped test.",
    "1 success / 1 failure / 0 errors / 0 pending : 0.1 seconds",
    "2 successes / 2 failures / 1 error / 1 pending : 0.000123 seconds",
    "There was 1 failure:",
    "There were 2 failures:",
    "  Failed Tests: There was 1 failure",
    "1..3 # 1 failed",
    "Finished in 0.1s: 1 failed",
    "Tests: 5, Assertions: 5, Failures: 1, PHPUnit Deprecations: 1.",
    "Tests: 1, Assertions: 1, Failures: 1. Time: 00:01",
    "Time: 00:01, Tests: 1, Assertions: 1, Failures: 1.",
    "!!!!!!!!!!!!!!!!!!!! stopping after 1 failures !!!!!!!!!!!!!!!!!!!!",
    "!!!!!!!!!! xdist.dsession.Interrupted: stopping after 2 failures !!!!!!!!!!",
    "FAILED (expected failures=1, unexpected successes=1)",
    "0 rules passed, 1 failed, 0 skipped",
    "  Snapshots  1 failed",
    "Type Errors  1 failed",
    "::notice title=🎭 Playwright Run Summary::  1 failed%0A    [chromium] › a.spec.ts:3:5 › adds ─────",
    '*** 1 failure is detected in the test module "suite"',
    '*** 2 failures detected in test suite "Master Test Suite"',
    'Completed "main": 2 passes, 1 failure, 0 exceptions in 1ms.',
    "Test Summary: 2 successful, 1 failure, 0 skipped",
    "Overall Summary: 3 test cases | 0 errors | 1 failures | 0 flaky | 0 skipped | 0 orphans |",
    "Tasks: 2 completed, 1 failed",
  ];
  const printed = [...rows, ...rows.map((row) => `web | ${row}`)];
  assert.deepEqual(failureLines(printed), printed);
});

test("P-6.2 the prefix of a log wrapper hides no failure and makes none", () => {
  const wrappers = {
    "ts %F %T": "2025-12-27 09:00:00 ", "ts %.s": "1766826000.123456 ", "ts -s %.s": "0.123456 ",
    "GNU Parallel --tag with two arguments": "packages/api unit\t", "Nix post-build hook": "example-1.0 (post)> ",
    "NixOS test with the kernel console": "machine # [   12.345678] tests[123]: ",
    "syslog": "Dec  7 09:00:00 host name[123]: ", "syslog without a pid": "Dec 27 09:00:00 host tests: ", "logger -s": "<13>Dec 27 09:00:00 user: ",
    "journalctl short-iso": "2025-12-27T09:00:00+01:00 host sh[123]: ", "journalctl short-precise": "Dec 27 09:00:00.123456 host sh[123]: ",
    "journalctl short-full": "Sat 2025-12-27 09:00:00 CET host sh[123]: ", "journalctl short-monotonic": "[ 1234.567890] host sh[123]: ",
    "docker build's failure excerpt": "12.34 ", "kubectl logs --prefix --timestamps": "[pod/web-0/app] 2025-12-27T09:00:00.123456789Z ",
    "stern": "web-6c9f7d8b5-x7k2p app ", "stern with a bare pod": "tests runner ", "foreman": "09:00:00 web.1  | ",
    "Lerna, Nx and Turborepo without a scope": "api: ", "Bun --filter": "api test: ", "pnpm -r in a terminal": "│ ", "Yarn 3 workspaces foreach": "➤ YN0000: [@scope/api]: ",
    "Buildkite's raw log": "\x1b_bk;t=1766826000000\x07", "a GitHub Actions notice": "2025-12-27T09:00:00.1234567Z ##[notice]",
    "GitLab with timestamps": "2025-12-27T09:00:00.123456Z 00O ", "GitLab with timestamps, a continued line": "2025-12-27T09:00:00.123456Z 00O+",
    "Heroku": "2025-12-27T09:00:00.123456+00:00 app[web.1]: ", "Fly": "2025-12-27T09:00:00Z app[17811953c92e89] ams [info]",
    "Cloud Build": 'Step #1 - "test": ', "Lage": "api test :  ", "PM2": "0|api  | 2025-12-27T09:00:00: ", "act": "[CI/test]   | ",
    "aws logs tail": "2025-12-27T09:00:00.123000+00:00 test/test/0123456789abcdef0123456789abcdef ",
    "ts around docker compose": "Dec 27 09:00:00 web-1  | ", "docker compose around ts": "web-1  | Dec 27 09:00:00 ", "GitHub Actions around ts": "2025-12-27T09:00:00.1234567Z Dec 27 09:00:00 ",
  };
  const summaries = [
    "=================== 1 failed in 0.02s ===================", "  1 failing", "Tests:       1 failed, 2 passed, 3 total", "There was 1 failure:",
    "1 failed in 0.02s", "12 examples, 2 failures", "     Failed: 1",
  ];
  const passing = [
    "osa.takedown_sync_run marked=0 hidden=0 restored=1 failed=1", "osa.emails_run claimed=1 failures=1", "the sweep ran 26 failures",
    "0 failed, 3 passed in 0.02s", "Total: 5 Failed: 0",
  ];
  const behind = (rows) => Object.entries(wrappers).flatMap(([name, prefix]) => rows.map((row) => ({ name, printed: prefix + row })));
  const isFailure = ({ printed }) => reportedTestFailure(`${printed}\n`);
  assert.deepEqual(behind(summaries).filter((line) => !isFailure(line)), []);
  assert.deepEqual(behind(passing).filter(isFailure), []);
});

test("P-6.2 a real summary stays a failure behind a prefix that no tool has", () => {
  const prefixes = ["zorb~ ", "<<kiln>> ", "quux/7 :: ", "job alpha beta ", "{lane: 7} ", '"lane" ', "lane=7 ", "lane seven, ", "~~~>"];
  const summaries = [
    "=================== 1 failed in 0.02s ===================", "  1 failing", "There was 1 failure:", "***Test Failed*** 1 failure.",
    "12 examples, 2 failures", "Tests:       1 failed, 2 passed, 3 total", "     FAIL  t.mts 1 failed of 2 14ms", "2 passed and 1 failed.",
    "  Ran 3 tests with 1 failures, 0 errors, 0 skipped in 0.012 seconds.", "5 tests completed with 1 failed, 0 skipped, and 0 todo.",
  ];
  const printed = prefixes.flatMap((prefix) => summaries.map((row) => prefix + row));
  assert.deepEqual(failureLines(printed), printed);
});
