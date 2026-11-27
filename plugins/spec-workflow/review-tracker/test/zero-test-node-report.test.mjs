// Zero executed tests in Node's own report are refused whatever the check_kind, and an extensionless file argument of
// `node --test` is a file (verification-integrity plan, step 1: PD-6, PD-7; pins P-6.x, P-7.x, P-8.x).
// Every test that needs runner output spawns the installed `node` on a fixture in a temp directory, under the spec
// reporter and under the TAP reporter, and calls checkResult on the log it printed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

const REPORTERS = ["spec", "tap"];
const REFUSED = "exits without running a test";

const esmTest = (title) => `import { test } from "node:test";\ntest(${JSON.stringify(title)}, () => {});\n`;
// an extensionless file is loaded as CommonJS on every Node version
const cjsTest = (title) => `const { test } = require("node:test");\ntest(${JSON.stringify(title)}, () => {});\n`;
const NO_TEST = "// This file registers no tests.\n";

// Writes `fixtures` ({relative path: text}) into a fresh temp directory, runs `node --test --test-reporter=<reporter>
// <flags and arguments>` there (node options go before the arguments) with NODE_TEST_CONTEXT removed, and returns the
// log file of what it printed with the exit status.
function nodeRun(t, { fixtures, args, reporter }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zero-test-node-report-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(fixtures)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--test", `--test-reporter=${reporter}`, ...args], { cwd: dir, encoding: "utf8", env });
  assert.equal(run.status, 0, `${reporter}: ${run.stdout}${run.stderr}`);
  const log = path.join(dir, "check.log");
  fs.writeFileSync(log, run.stdout);
  return { log, exit: run.status };
}

const verdict = (r) => ({ executed: r.executed_count, status: r.execution_status, accepted: r.acceptance_valid });
const ZERO_REFUSED = { executed: 0, status: "did_not_run", accepted: false };

// a.test.mjs holds one real test; the name pattern matches none, so node reports the file as one passing entry
const NOMATCH_CMD = "node --test --test-name-pattern=nomatch a.test.mjs";
const nomatchRun = (t, reporter) => nodeRun(t, { fixtures: { "a.test.mjs": esmTest("real") }, args: ["--test-name-pattern=nomatch", "a.test.mjs"], reporter });

test("P-6.1 a static_assertion row whose log is a zero-test Node spec report is refused", (t) => {
  const { log, exit } = nomatchRun(t, "spec");
  const result = checkResult({ cmd: NOMATCH_CMD, check_kind: "static_assertion" }, { exit, log });
  assert.deepEqual(verdict(result), ZERO_REFUSED);
  assert.match(result.acceptance_reason, new RegExp(REFUSED));
});

test("P-6.2 a static_assertion row whose log is a zero-test Node TAP report is refused", (t) => {
  const { log, exit } = nomatchRun(t, "tap");
  const result = checkResult({ cmd: NOMATCH_CMD, check_kind: "static_assertion" }, { exit, log });
  assert.deepEqual(verdict(result), ZERO_REFUSED);
  assert.match(result.acceptance_reason, new RegExp(REFUSED));
});

test("P-6.3 a behavioral_test row with the same command and log is refused, and agrees with the static_assertion and untagged results", (t) => {
  for (const reporter of REPORTERS) {
    const { log, exit } = nomatchRun(t, reporter);
    const tagged = checkResult({ cmd: NOMATCH_CMD, check_kind: "behavioral_test" }, { exit, log });
    assert.deepEqual(verdict(tagged), ZERO_REFUSED, reporter);
    assert.match(tagged.acceptance_reason, new RegExp(REFUSED), reporter);
    for (const other of [{ cmd: NOMATCH_CMD, check_kind: "static_assertion" }, { cmd: NOMATCH_CMD }]) {
      const result = checkResult(other, { exit, log });
      assert.deepEqual(verdict(result), verdict(tagged), `${reporter} ${other.check_kind ?? "untagged"}`);
      assert.match(result.acceptance_reason, new RegExp(REFUSED), `${reporter} ${other.check_kind ?? "untagged"}`);
    }
  }
});

test("P-6.4 an npm test row tagged static_assertion whose log is a zero-test Node report is refused", (t) => {
  for (const reporter of REPORTERS) {
    const { log, exit } = nomatchRun(t, reporter);
    const result = checkResult({ cmd: "npm test", check_kind: "static_assertion" }, { exit, log });
    assert.equal(result.executed_count, 0, reporter);
    assert.equal(result.acceptance_valid, false, reporter);
  }
});

// `unit` is a relative file with no test-file extension that registers no test
const unitFixtures = { unit: NO_TEST };
const UNIT_CMD = "node --test unit";

test("P-7.1 a require_ran behavioral_test row for node --test on an extensionless file that registers no test is refused", (t) => {
  for (const reporter of REPORTERS) {
    const { log, exit } = nodeRun(t, { fixtures: unitFixtures, args: ["unit"], reporter });
    const result = checkResult({ cmd: UNIT_CMD, check_kind: "behavioral_test", require_ran: true }, { exit, log });
    assert.equal(result.executed_count, 0, reporter);
    assert.equal(result.acceptance_valid, false, reporter);
  }
});

test("P-7.2 an ordinary row, tagged behavioral_test and untagged, for the same command and log is refused", (t) => {
  for (const reporter of REPORTERS) {
    const { log, exit } = nodeRun(t, { fixtures: unitFixtures, args: ["unit"], reporter });
    for (const check of [{ cmd: UNIT_CMD, check_kind: "behavioral_test" }, { cmd: UNIT_CMD }]) {
      const result = checkResult(check, { exit, log });
      assert.equal(result.executed_count, 0, `${reporter} ${check.check_kind ?? "untagged"}`);
      assert.equal(result.acceptance_valid, false, `${reporter} ${check.check_kind ?? "untagged"}`);
    }
  }
});

test("P-7.3 node --test on an extensionless file that holds one real test titled adds is accepted", (t) => {
  for (const reporter of REPORTERS) {
    const { log, exit } = nodeRun(t, { fixtures: { unit: cjsTest("adds") }, args: ["unit"], reporter });
    const result = checkResult({ cmd: UNIT_CMD, check_kind: "behavioral_test" }, { exit, log });
    assert.equal(result.executed_count, 1, reporter);
    assert.equal(result.acceptance_valid, true, reporter);
  }
});

test("P-8.1 a static_assertion row that is not a Node test run is accepted and ran", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zero-test-node-report-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "file"), "foo\nbar\nfoo\n");
  const run = spawnSync("grep", ["-c", "foo", "file"], { cwd: dir, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const log = path.join(dir, "check.log");
  fs.writeFileSync(log, run.stdout);
  assert.equal(run.stdout.trim(), "2");
  const result = checkResult({ cmd: "grep -c foo file", check_kind: "static_assertion" }, { exit: run.status, log });
  assert.equal(result.acceptance_valid, true);
  assert.equal(result.execution_status, "ran");
});

test("P-8.2 a row with property pins whose log holds the pin's holds line credits the pin and is accepted", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zero-test-node-report-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, "check.log");
  fs.writeFileSync(log, "checking the property\nP-3.1: holds\n");
  const check = { cmd: "node property/check.mjs", check_kind: "static_assertion", property: { pins: ["P-3.1"], files: [] } };
  const result = checkResult(check, { exit: 0, log });
  assert.equal(result.acceptance_valid, true);
  assert.deepEqual(result.property, { outcomes: { "P-3.1": "holds" }, binding: { ok: true, problems: [] } });
  assert.equal("property_binding" in result, false);
});

test("P-8.3 node --test on a file argument counts a real test, whatever its title looks like", (t) => {
  for (const reporter of REPORTERS) {
    for (const title of ["real", "looks/like/a/path.txt"]) {
      const { log, exit } = nodeRun(t, { fixtures: { "a.test.mjs": esmTest(title) }, args: ["a.test.mjs"], reporter });
      const result = checkResult({ cmd: "node --test a.test.mjs", check_kind: "behavioral_test" }, { exit, log });
      assert.equal(result.executed_count, 1, `${reporter} ${title}`);
      assert.equal(result.acceptance_valid, true, `${reporter} ${title}`);
    }
  }
});

// tests/ holds one file with one real test
const dirFixtures = { "tests/b.test.mjs": esmTest("real") };

test("P-8.4 node --test on a directory is accepted when a test ran and refused when the name pattern matched none", (t) => {
  for (const reporter of REPORTERS) {
    const ran = nodeRun(t, { fixtures: dirFixtures, args: ["tests/"], reporter });
    const accepted = checkResult({ cmd: "node --test tests/", check_kind: "behavioral_test" }, ran);
    assert.equal(accepted.executed_count, 1, reporter);
    assert.equal(accepted.acceptance_valid, true, reporter);

    const none = nodeRun(t, { fixtures: dirFixtures, args: ["--test-name-pattern=nomatch", "tests/"], reporter });
    const refused = checkResult({ cmd: "node --test --test-name-pattern=nomatch tests/", check_kind: "behavioral_test" }, none);
    assert.equal(refused.executed_count, 0, reporter);
    assert.equal(refused.acceptance_valid, false, reporter);
  }
});

test("P-8.5 node --test on a glob node expands itself gives the same two results as a directory", (t) => {
  for (const reporter of REPORTERS) {
    const ran = nodeRun(t, { fixtures: dirFixtures, args: ["tests/*.test.mjs"], reporter });
    const accepted = checkResult({ cmd: 'node --test "tests/*.test.mjs"', check_kind: "behavioral_test" }, ran);
    assert.equal(accepted.executed_count, 1, reporter);
    assert.equal(accepted.acceptance_valid, true, reporter);

    const none = nodeRun(t, { fixtures: dirFixtures, args: ["--test-name-pattern=nomatch", "tests/*.test.mjs"], reporter });
    const refused = checkResult({ cmd: 'node --test --test-name-pattern=nomatch "tests/*.test.mjs"', check_kind: "behavioral_test" }, none);
    assert.equal(refused.executed_count, 0, reporter);
    assert.equal(refused.acceptance_valid, false, reporter);
  }
});
