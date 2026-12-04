// A Node report that shows zero executed tests is refused with one reason, whatever the row's check_kind and whatever command
// produced the report (PD-7): `node --test` directly, `npm test`, or another wrapper. The logs are what the installed node
// prints, under the spec reporter and the TAP reporter; every row must give the same four values.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";
import { NO_TEST, REPORTERS, esmTest, nodeReportLog } from "./helpers/node-report.mjs";

const REASON = "exits without running a test: zero executed tests";
const KINDS = ["behavioral_test", "regression_check", "static_assertion", "manual_evidence", undefined]; // undefined: untagged

// where the zero comes from: the file reported as one passing entry (a name pattern that matched no test), and a file that
// registers no test at all. The second is told from a test titled like the file only by the command that names it, so it is
// run directly; a wrapper that does not name the file cannot tell them apart.
const WRAPPED = [
  "npm test", "npm run test", "npm run unit", "pnpm test", "yarn test", "npx --no-install node --test", "make test", "./scripts/run-tests.sh",
  "bash -c 'node --test a.test.mjs'", "cd pkg && npm test", "CI=1 npm test", "npm test 2>&1 | tee check.out",
];
const SOURCES = [
  { name: "a name pattern that matches no test", fixtures: { "a.test.mjs": esmTest("real") }, args: ["--test-name-pattern=nomatch", "a.test.mjs"],
    commands: ["node --test --test-name-pattern=nomatch a.test.mjs", ...WRAPPED] },
  { name: "a file that registers no test", fixtures: { unit: NO_TEST }, args: ["unit"], commands: ["node --test unit"] },
];

test("a zero-test Node report gets the same four values for every kind, run directly or wrapped, under both reporters", (t) => {
  let rows = 0;
  for (const source of SOURCES) {
    for (const reporter of REPORTERS) {
      const { log, exit } = nodeReportLog(t, { fixtures: source.fixtures, args: source.args, reporter });
      for (const cmd of source.commands) {
        for (const kind of KINDS) {
          const result = checkResult({ cmd, ...(kind ? { check_kind: kind } : {}) }, { exit, log });
          const at = `${source.name}, ${reporter}, ${JSON.stringify(cmd)}, ${kind ?? "untagged"}`;
          assert.equal(result.executed_count, 0, at);
          assert.equal(result.execution_status, "did_not_run", at);
          assert.equal(result.acceptance_valid, false, at);
          assert.equal(result.acceptance_reason, REASON, at);
          rows++;
        }
      }
    }
  }
  assert.equal(rows, (1 + WRAPPED.length + 1) * REPORTERS.length * KINDS.length);
});

test("a wrapped Node run that executed a test is accepted for every kind that is judged by its test count", (t) => {
  for (const reporter of REPORTERS) {
    const { log, exit } = nodeReportLog(t, { fixtures: { "a.test.mjs": esmTest("real") }, args: ["a.test.mjs"], reporter });
    for (const cmd of ["node --test a.test.mjs", ...WRAPPED]) {
      for (const kind of ["behavioral_test", "regression_check", "static_assertion", undefined]) {
        const result = checkResult({ cmd, ...(kind ? { check_kind: kind } : {}) }, { exit, log });
        const at = `${reporter}, ${JSON.stringify(cmd)}, ${kind ?? "untagged"}`;
        assert.equal(result.executed_count, 1, at);
        assert.equal(result.execution_status, "ran", at);
        assert.equal(result.acceptance_valid, true, at);
      }
    }
  }
});

// The reason depends on the report text alone (PD-7): a command that only prints a report (`cat`, `printf`, `echo`), one that
// relays it (`| cat`, `| tee`) and the run itself give the same four values for every kind. Nothing is read from the command.
// The logs are what the installed node prints for a name pattern that matches no test and for a file that registers no test.
test("a zero-test Node report printed or relayed by the command gets the same four values as the run, for every kind, under both reporters", (t) => {
  const PRINTING = [
    "cat node.tap", "cat node.tap node.out", "cat < node.tap", "printf '%s' \"$(cat node.tap)\"", "printf 'TAP version 13\\n1..0\\n'", "echo done", "echo 'ℹ tests 0'",
    "grep -h . node.tap", "head -n 50 node.tap", "tail -n 50 node.tap", "sed -n p node.tap", "cat node.tap | cat", "cat node.tap; echo done",
  ];
  const RELAYED = [
    "node --test --test-name-pattern=nomatch a.test.mjs | cat", "node --test --test-name-pattern=nomatch a.test.mjs 2>&1 | tee check.out",
    "node --test --test-name-pattern=nomatch a.test.mjs | grep -v zzz", "cd pkg && node --test --test-name-pattern=nomatch a.test.mjs | cat",
  ];
  let rows = 0;
  for (const reporter of REPORTERS) {
    const { log, exit } = nodeReportLog(t, { fixtures: { "a.test.mjs": esmTest("real") }, args: ["--test-name-pattern=nomatch", "a.test.mjs"], reporter });
    for (const cmd of [...PRINTING, ...RELAYED]) {
      for (const kind of KINDS) {
        const result = checkResult({ cmd, ...(kind ? { check_kind: kind } : {}) }, { exit, log });
        const at = `${reporter}, ${JSON.stringify(cmd)}, ${kind ?? "untagged"}`;
        assert.equal(result.execution_status, "did_not_run", at);
        assert.equal(result.acceptance_valid, false, at);
        assert.equal(result.acceptance_reason, REASON, at);
        assert.equal(result.non_run, "zero executed tests", at);
        rows++;
      }
    }
  }
  assert.equal(rows, (PRINTING.length + RELAYED.length) * REPORTERS.length * KINDS.length);
});

// A report with real tests in it is no zero-test report whatever prints it: the printing commands stay accepted.
test("a Node report with a test that ran, printed or relayed by the command, is accepted for every kind judged by its test count", (t) => {
  for (const reporter of REPORTERS) {
    const { log, exit } = nodeReportLog(t, { fixtures: { "a.test.mjs": esmTest("real") }, args: ["a.test.mjs"], reporter });
    for (const cmd of ["cat node.tap", "printf '%s' \"$(cat node.tap)\"", "echo done", "node --test a.test.mjs | cat"]) {
      for (const kind of ["behavioral_test", "regression_check", "static_assertion", undefined]) {
        const result = checkResult({ cmd, ...(kind ? { check_kind: kind } : {}) }, { exit, log });
        const at = `${reporter}, ${JSON.stringify(cmd)}, ${kind ?? "untagged"}`;
        assert.equal(result.executed_count, 1, at);
        assert.equal(result.acceptance_valid, true, at);
      }
    }
  }
});

// A canned report (a reproduction's printf of Node's summary) is Node's report as well: the same reason for every kind.
// Both shapes Node prints count: the full summary and the minimal TAP plan with only tests/pass/fail.
test("a command that only prints a canned zero-test Node report gets the approved reason for every kind", () => {
  const SHAPES = [
    "TAP version 13\n1..0\n# tests 0\n# suites 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 20\n",
    "TAP version 13\n1..0\n# tests 0\n# pass 0\n# fail 0\n",
  ];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "node-zero-print-"));
  try {
    const log = path.join(dir, "check.log");
    for (const canned of SHAPES) {
      fs.writeFileSync(log, canned);
      for (const cmd of ["printf 'TAP version 13\\n1..0\\n'", "cat report.tap", "echo done", "node --test", "npm test"]) {
        const reasons = KINDS.map((kind) => {
          const result = checkResult({ cmd, ...(kind ? { check_kind: kind } : {}) }, { exit: 0, log });
          const at = `${JSON.stringify(cmd)}, ${kind ?? "untagged"}`;
          assert.equal(result.executed_count, 0, at);
          assert.equal(result.execution_status, "did_not_run", at);
          assert.equal(result.acceptance_valid, false, at);
          return result.acceptance_reason;
        });
        assert.deepEqual(new Set(reasons).size, 1, `${cmd}: ${JSON.stringify(reasons)}`);
        assert.equal(reasons[0], REASON, cmd);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A file entry that FAILED after an empty plan (a file that did not load) also counts as zero tests,
// whether or not the row demands a ran test (folded from node-tap-failed-file-entry.test.mjs).
test("a failed Node TAP file entry after an empty plan counts as zero tests", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "node-zero-print-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, "result.log");
  fs.writeFileSync(log, [
    "TAP version 13",
    "1..0",
    "# Subtest: unit",
    "not ok 1 - unit",
    "1..1",
    "# tests 1",
    "# pass 0",
    "# fail 1",
    "",
  ].join("\n"));

  for (const require_ran of [false, true]) {
    const result = checkResult({ cmd: "npm run unit", require_ran }, { exit: 1, log });
    assert.equal(result.executed_count, 0, `require_ran=${require_ran}`);
    assert.equal(result.acceptance_valid, false, `require_ran=${require_ran}`);
  }
});

// An extensionless file argument is still a file: a wrapper that runs it and prints its file-only
// zero-test report is refused (folded from npm-extensionless-zero-test.test.mjs).
test("an npm-script row rejects a file-only Node TAP report for an extensionless file", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "node-zero-print-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const fixture = path.join(dir, "unit");
  fs.writeFileSync(fixture, "// This file registers no tests.\n");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", fixture], {
    encoding: "utf8",
    env,
  });
  assert.equal(run.status, 0, run.stderr);

  const log = path.join(dir, "check.log");
  fs.writeFileSync(log, run.stdout);
  const result = checkResult({ cmd: "npm run unit" }, { exit: run.status, log });
  assert.deepEqual(
    { executed: result.executed_count, accepted: result.acceptance_valid },
    { executed: 0, accepted: false },
  );
});

// A file-only report whose single entry looks passing is still a zero-run for an untagged wrapper
// row: the wrapper does not name the file, so the entry cannot be credited (folded from
// npm-untagged-zero-test.test.mjs).
for (const cmd of ["npm t", "npm run unit"]) {
  test(`${cmd} rejects a file-only Node report without an explicit check kind`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "node-zero-print-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const log = path.join(dir, "result.log");
    fs.writeFileSync(log, [
      "TAP version 13",
      "ok 1 - tests/a.test.mjs",
      "1..1",
      "# tests 1",
      "# pass 1",
      "# fail 0",
      "",
    ].join("\n"));

    const result = checkResult({ cmd }, { exit: 0, log });
    assert.equal(result.executed_count, 0);
    assert.equal(result.acceptance_valid, false);
  });
}
