// A Node report that shows zero executed tests is refused with one reason, whatever the row's check_kind and whatever command
// produced the report (PD-7): `node --test` directly, `npm test`, or another wrapper. The logs are what the installed node
// prints, under the spec reporter and the TAP reporter; every row must give the same four values.
import assert from "node:assert/strict";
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
test("a command that only prints a canned zero-test Node report gets the approved reason for every kind", () => {
  const canned = "TAP version 13\n1..0\n# tests 0\n# suites 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 20\n";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "node-zero-print-"));
  try {
    const log = path.join(dir, "check.log");
    fs.writeFileSync(log, canned);
    for (const cmd of ["printf 'TAP version 13\\n1..0\\n'", "cat report.tap", "echo done"]) {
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
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
