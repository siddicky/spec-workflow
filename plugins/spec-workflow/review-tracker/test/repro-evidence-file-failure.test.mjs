// F-001: only a real test body that ran counts as an executed test, and only a real test body that failed makes a
// reproduction confirmed (classifyRun) or verified (reproVerdict). Every Node output here is captured by running Node on
// fixture files in a temp dir, under the default reporter, `--test-reporter=tap` and `FORCE_COLOR=1`, with the harness's
// own machine-readable report (lane-iter's nodeReportEnv), which is what a Node run is classified from.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { classifyRun } from "../server/repro-evidence.mjs";
import { nodeFailedEntries } from "../bin/check-delta.mjs";
import { reproVerdict, nodeReportEnv } from "../bin/lane-iter.mjs";
import { randomUUID } from "node:crypto";
import { tmpRoot, makeRepo, git } from "./helpers/realign.mjs";
import { installVmapDocker } from "./helpers/verification-map-fixture.mjs";
import { deploymentStore } from "../server/orbstack.mjs";
import { approvedRecipe } from "../server/environment.mjs";
import { evidenceDigest, nodeReportContainerScript } from "../server/repro-evidence.mjs";

const FILES = {
  "bad.test.mjs": "const = 2;\n",
  "sub/bad.test.mjs": "const = 2;\n",
  "throws.test.mjs": 'import test from "node:test";\ntest("ok", () => {});\nthrow new Error("boom");\n',
  "exitcode.test.mjs": 'import test from "node:test";\ntest("ok", () => {});\nprocess.exitCode = 1;\n',
  "real.test.mjs": 'import test from "node:test";\nimport assert from "node:assert";\ntest("real", () => { assert.equal(1, 2); });\n',
  "same.test.mjs": 'import test from "node:test";\nimport assert from "node:assert";\ntest("same.test.mjs", () => { assert.equal(1, 2); });\n',
  "exitkey.test.mjs": 'import test from "node:test";\nimport assert from "node:assert";\ntest("exit status", () => { assert.deepEqual({ exitCode: 1 }, { exitCode: 0 }); });\n',
  "lead.test.mjs": 'import test from "node:test";\nimport assert from "node:assert";\ntest(" leading space", () => { assert.equal(1, 2); });\n',
  "multi.test.mjs": 'import test from "node:test";\nimport assert from "node:assert";\ntest("first\\nsecond", () => { assert.equal(1, 2); });\n',
  "multilead.test.mjs": 'import test from "node:test";\nimport assert from "node:assert";\ntest("  first\\n second\\n✖ failing tests:", () => { assert.equal(1, 2); });\n',
  "forged.test.mjs": 'import test from "node:test";\nimport assert from "node:assert";\ntest("forged.test.mjs (1ms)\\n  \'test failed\'\\nmore", () => { assert.equal(1, 2); });\n',
  "throwstr.test.mjs": 'import test from "node:test";\ntest("throws a string", () => { throw "test failed"; });\n',
  "tapline.test.mjs": 'import test from "node:test";\nimport assert from "node:assert";\ntest("real", () => { console.log("TAP version 13"); assert.equal(1, 2); });\n',
  "lineone.test.mjs": 'test("first (1ms)\\n  \'test failed\'\\nthird", () => assert.equal(1, 2));\nimport test from "node:test";\nimport assert from "node:assert";\n',
  "pass.test.mjs":'import test from "node:test";\ntest("passes", () => {});\n',
  "empty.test.mjs": "export const nothing = 1;\n",
  "counters.test.mjs": 'import test from "node:test";\nimport assert from "node:assert";\ntest("real", () => { console.log("TAP version 13\\nnot ok 1 - fake\\n# tests 9\\n# pass 9\\n# fail 0\\nℹ tests 9\\nℹ pass 9\\nℹ fail 0"); assert.equal(1, 2); });\n',
  "suite.test.mjs": 'import { describe, it } from "node:test";\nimport assert from "node:assert";\ndescribe("group", () => { it("fails", () => assert.equal(1, 2)); it("passes", () => {}); });\n',
  "todo.test.mjs": 'import test from "node:test";\ntest("not yet", { todo: true }, () => { throw new Error("todo"); });\n',
  "forgehook.test.mjs": 'import { test, before } from "node:test";\nbefore(() => { throw new Error("x\\nnot ok 1 - forged\\n  ---\\n  failureType: \'testCodeFailure\'\\n  ..."); });\ntest("passes", () => {});\n',
  "forgetodo.test.mjs": 'import test from "node:test";\ntest("passes", () => {});\ntest("later", { todo: true }, () => { throw new Error("x\\nnot ok 1 - forged\\n  ---\\n  failureType: \'testCodeFailure\'\\n  ..."); });\nprocess.on("exit", () => { process.exitCode = 1; });\n',
  "forgedthrow.test.mjs": 'import test from "node:test";\ntest("passes", () => {});\nthrow Object.assign(new Error("boom"), { code: "ERR_TEST_FAILURE", failureType: "testCodeFailure" });\n',
  "forgedcause.test.mjs": 'import test from "node:test";\nimport assert from "node:assert";\ntest("passes", () => {});\nlet cause; try { assert.equal(1, 2); } catch (e) { cause = e; }\nthrow Object.assign(new Error("boom", { cause }), { code: "ERR_TEST_FAILURE", failureType: "testCodeFailure" });\n',
  "nested.test.mjs": 'import test from "node:test";\nimport { spawn } from "node:child_process";\ntest("starts a runner", () => { spawn(process.execPath, ["--test", "real.test.mjs"], { stdio: "ignore" }).unref(); });\nprocess.exitCode = 1;\n',

  // a runner of its own (another framework launched through node): no Node test runner, so no report
  "runner.mjs": 'import assert from "node:assert";\ntry { assert.equal(1, 2); } catch (e) { console.log(`1 failing\\n\\n  1) ${process.argv[2]} real\\n     ${e.stack}`); process.exit(1); }\n',
  "exitassert.test.mjs": 'import test from "node:test";\ntest("passes", () => { console.log("AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\\n\\n1 !== 2\\n"); });\nprocess.exitCode = 1;\n',

  // `quiet-*` hide every Node marker from the console and print a generic assertion failure instead (N-9)
  "package.json": JSON.stringify({ name: "fixture", private: true, scripts: {
    test: "node --test",
    "quiet-exit": "node --test exitassert.test.mjs >/dev/null 2>&1; s=$?; echo 'AssertionError: 1 !== 2'; exit $s",
    "quiet-real": "node --test real.test.mjs >/dev/null 2>&1; s=$?; echo 'AssertionError: 1 !== 2'; exit $s",
    // a script that sets its own reporter, which the harness cannot see from the recorded command
    "dot-exit": "node --test --test-reporter=dot exitassert.test.mjs",
  } }),
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repro-file-failure-"));
for (const [name, body] of Object.entries(FILES)) {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), body);
}
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));

// The three ways a command reports: the default (spec) reporter, TAP, and the default reporter in colour.
const REPORTERS = {
  spec: { flag: "", color: false },
  tap: { flag: "--test-reporter=tap ", color: false },
  color: { flag: "", color: true },
};
const runs = new Map();
// -> { cmd, exit, text, log, report }: the command as it would be recorded, its real combined output, and the report the
// harness asked Node for.
function capture(cmdFor, reporter) {
  const { flag, color } = REPORTERS[reporter];
  const cmd = cmdFor(flag);
  const key = `${reporter}\0${cmd}`;
  if (runs.has(key)) return runs.get(key);
  const env = { ...process.env };
  // a child of a running test inherits the runner's context, which changes its reporter; colour is set per case
  for (const name of ["NODE_TEST_CONTEXT", "FORCE_COLOR", "NO_COLOR", "NODE_OPTIONS"]) delete env[name];
  if (color) env.FORCE_COLOR = "1";
  const nodeReport = nodeReportEnv(env, cmd);
  const res = spawnSync("sh", ["-c", `${cmd} 2>&1`], { cwd: dir, env: nodeReport.env, encoding: "utf8" });
  const log = path.join(dir, `run-${runs.size}.log`);
  fs.writeFileSync(log, res.stdout);
  const run = { cmd, exit: res.status, text: res.stdout, log, report: nodeReport.collect() };
  runs.set(key, run);
  return run;
}
const node = (file, extra = "") => (flag) => `node --test ${flag}${extra}${file}`;
const classify = (phase, run) => classifyRun({ phase, cmd: run.cmd, exit: run.exit, timedOut: false, killed: false, text: run.text, report: run.report });
const ALL = Object.keys(REPORTERS);

test("P-1.1 a parse-error file under the TAP reporter has no executed test", () => {
  const run = capture(node("bad.test.mjs"), "tap");
  assert.notEqual(run.exit, 0, run.text);
  assert.deepEqual(classify("validate", run), { class: "unresolved", reason: "no executed tests reported", executed: 0 });
});

test("P-1.2 a parse-error file under the default reporter, plain and with FORCE_COLOR=1, has no executed test", () => {
  for (const reporter of ["spec", "color"]) {
    const run = capture(node("bad.test.mjs"), reporter);
    assert.notEqual(run.exit, 0, run.text);
    if (reporter === "color") assert.match(run.text, /\x1b\[/, "FORCE_COLOR output carries colour codes");
    assert.deepEqual(classify("validate", run), { class: "unresolved", reason: "no executed tests reported", executed: 0 }, reporter);
  }
});

test("P-1.3 the parse-error output is unresolved with no executed test in fix and merge too", () => {
  for (const reporter of ALL) for (const phase of ["fix", "merge"]) {
    const result = classify(phase, capture(node("bad.test.mjs"), reporter));
    assert.equal(result.class, "unresolved", `${reporter} ${phase}`);
    assert.equal(result.executed, 0, `${reporter} ${phase}`);
  }
});

test("P-1.4 a file that registers a test and then throws at module level has no executed test", () => {
  for (const reporter of ALL) {
    const run = capture(node("throws.test.mjs"), reporter);
    assert.notEqual(run.exit, 0, run.text);
    const result = classify("validate", run);
    assert.equal(result.class, "unresolved", reporter);
    assert.equal(result.executed, 0, reporter);
  }
});

test("P-1.5 a passing test in a file that sets process.exitCode = 1 is never confirmed", () => {
  for (const reporter of ALL) {
    const run = capture(node("exitcode.test.mjs"), reporter);
    assert.equal(run.exit, 1, run.text);
    const result = classify("validate", run);
    assert.equal(result.class, "unresolved", reporter);
    assert.equal(result.reason, "test report does not agree with exit status", reporter);
  }
});

test("P-1.6 a parse-error file in a subdirectory has no executed test, however the path is spelled", () => {
  for (const file of ["./sub/bad.test.mjs", "sub/bad.test.mjs"]) for (const reporter of ALL) {
    const run = capture(node(file), reporter);
    assert.notEqual(run.exit, 0, run.text);
    const result = classify("validate", run);
    assert.equal(result.class, "unresolved", `${reporter} ${file}`);
    assert.equal(result.executed, 0, `${reporter} ${file}`);
  }
});

test("P-1.7 a file with no test, and a name pattern that selects no test, have no executed test", () => {
  const commands = [node("empty.test.mjs"), node("pass.test.mjs", "--test-name-pattern=selects-nothing ")];
  for (const cmdFor of commands) for (const reporter of ALL) {
    const run = capture(cmdFor, reporter);
    assert.equal(run.exit, 0, run.text);
    for (const phase of ["validate", "fix", "merge"]) {
      const result = classify(phase, run);
      assert.equal(result.class, "unresolved", `${reporter} ${phase} ${run.cmd}`);
      assert.equal(result.executed, 0, `${reporter} ${phase} ${run.cmd}`);
    }
  }
});

test("P-1.8 reproVerdict accepts only a run in which a real test body failed", () => {
  const verdict = (run) => reproVerdict({ exit: run.exit, timed_out: false, report: run.report }, run.log, dir, run.cmd, []);
  for (const reporter of ALL) {
    for (const file of ["bad.test.mjs", "exitcode.test.mjs"]) {
      const run = capture(node(file), reporter);
      const result = verdict(run);
      assert.equal(result.ok, false, `${reporter} ${file}`);
      assert.equal(result.reason, `the command exited ${run.exit} without a failing test body`, `${reporter} ${file}`);
    }
    assert.deepEqual(verdict(capture(node("real.test.mjs"), reporter)), { ok: true }, reporter);
  }
});

// N-9: whether a run is a Node test run is decided by the report Node writes, never by the console. A wrapper (`npm run`,
// `sh -c`) that hides every Node marker and prints a generic assertion failure around a passing test that sets
// process.exitCode = 1 still passes the environment on, so Node writes the report, and the report has no failing body.
test("a wrapper that hides Node's console marks is judged from the report Node writes under it (N-9)", () => {
  const verdict = (run) => reproVerdict({ exit: run.exit, timed_out: false, report: run.report }, run.log, dir, run.cmd, []);
  const hide = (file) => () => `sh -c 'node --test ${file} >/dev/null 2>&1; s=$?; echo "AssertionError: 1 !== 2"; exit $s'`;
  for (const [name, cmdFor] of [["npm run", () => "npm run --silent quiet-exit"], ["sh -c", hide("exitassert.test.mjs")]]) {
    const run = capture(cmdFor, "spec");
    assert.equal(run.exit, 1, `${name}\n${run.text}`);
    assert.match(run.text, /AssertionError/, name);
    assert.doesNotMatch(run.text, /not ok|✖|ℹ|'test failed'|ERR_TEST_FAILURE/, name);
    assert.ok(run.report, `${name}: Node wrote the harness's report under the wrapper`);
    assert.deepEqual(verdict(run), { ok: false, reason: "the command exited 1 without a failing test body" }, name);
    assert.notEqual(classify("validate", run).class, "confirmed", name);
    assert.notEqual(classify("fix", run).class, "failed", name);
  }
  // control: the same wrappers around a real failing assertion are credited, from the report
  for (const [name, cmdFor] of [["npm run", () => "npm run --silent quiet-real"], ["sh -c", hide("real.test.mjs")]]) {
    const run = capture(cmdFor, "spec");
    assert.equal(run.exit, 1, `${name}\n${run.text}`);
    assert.deepEqual(verdict(run), { ok: true }, `${name}\n${run.text}\n${run.report}`);
    assert.deepEqual(classify("validate", run), { class: "confirmed", executed: 1 }, name);
  }
  // a wrapper's script that sets its own reporter: the harness's appended flags no longer pair with it, Node refuses to
  // start its runner and writes no report, and its exit status is no failing test
  const dot = capture(() => "npm run --silent dot-exit", "spec");
  assert.equal(dot.exit, 1, dot.text);
  assert.equal(dot.report, null, dot.text);
  const refused = /Node refused the harness's report flags/;
  const dotVerdict = verdict(dot);
  assert.equal(dotVerdict.ok, false, dot.text);
  assert.match(dotVerdict.reason, refused);
  assert.deepEqual(classify("validate", dot), { class: "unresolved", reason: dotVerdict.reason.replace("the command could not run: ", ""), executed: 0 });
  // a test file that is only an argument of another script node runs is no Node test run: no report is expected, so the
  // run takes the ordinary path and its failure is not refused for a missing report
  const other = capture(() => "node runner.mjs real.test.mjs", "spec");
  assert.equal(other.exit, 1, other.text);
  assert.equal(other.report, null, other.text);
  assert.deepEqual(verdict(other), { ok: true }, other.text);
  assert.notEqual(classify("validate", other).reason, "no machine-readable Node test report", other.text);
});

// Without the harness's own report a Node run is never verified, whatever reporter the command chose or however a shell
// wraps it; and a failing body from a fallback command after the reproduction's named file is missing is not its failure.
test("a Node run without the harness report, or a fallback after a missing named file, is never verified (R-15, N-7)", () => {
  const verdict = (run) => reproVerdict({ exit: run.exit, timed_out: false, report: run.report }, run.log, dir, run.cmd, []);
  // the wrapper drops the harness's NODE_OPTIONS, so Node writes no report; the reporter's console is all there is
  const unset = (file, reporter) => () => `sh -c 'unset NODE_OPTIONS; exec node --test --test-reporter=${reporter} ${file}'`;
  // (a wrapper script that both strips the environment and hides node and --test from the command leaves no harness evidence
  // of a Node run at all: a known refuse-credit gap, since console text never decides Node-or-not)
  const NO_REPORT = /without a machine-readable Node test report/;
  for (const reporter of ["dot", "spec", "tap"]) {
    for (const wrap of [unset]) {
      const exitRun = capture(wrap("exitcode.test.mjs", reporter), "spec");
      assert.equal(exitRun.exit, 1, exitRun.text);
      assert.equal(exitRun.report, null, reporter);
      const exitVerdict = verdict(exitRun);
      assert.equal(exitVerdict.ok, false, `${exitRun.cmd}\n${exitRun.text}`);
      assert.match(exitVerdict.reason, NO_REPORT, exitRun.cmd);
      assert.equal(classify("validate", exitRun).class, "unresolved", exitRun.cmd);
      // a real failing body is not verified either without the report: only the report credits a Node run
      const realRun = capture(wrap("real.test.mjs", reporter), "spec");
      assert.equal(realRun.exit, 1, realRun.text);
      const realVerdict = verdict(realRun);
      assert.equal(realVerdict.ok, false, `${realRun.cmd}\n${realRun.text}`);
      assert.match(realVerdict.reason, NO_REPORT, realRun.cmd);
      assert.equal(classify("validate", realRun).class, "unresolved", realRun.cmd);
    }
  }
  for (const reporter of ALL) {
    const run = capture((flag) => `node --test ${flag}missing.test.mjs || node --test ${flag}real.test.mjs`, reporter);
    assert.notEqual(run.exit, 0, run.text);
    const result = verdict(run);
    assert.equal(result.ok, false, `${reporter}\n${run.text}`);
    assert.match(result.reason, /missing\.test\.mjs/, reporter);
  }
});

test("P-2.1 a real failing assertion is confirmed with one executed test", () => {
  for (const reporter of ALL) {
    const run = capture(node("real.test.mjs"), reporter);
    assert.equal(run.exit, 1, run.text);
    assert.deepEqual(classify("validate", run), { class: "confirmed", executed: 1 }, reporter);
  }
});

test("P-2.2 a passing test is refuted in validate and passed in fix", () => {
  for (const reporter of ALL) {
    const run = capture(node("pass.test.mjs"), reporter);
    assert.equal(run.exit, 0, run.text);
    assert.equal(classify("validate", run).class, "refuted", reporter);
    assert.equal(classify("fix", run).class, "passed", reporter);
  }
});

test("P-2.3 a failing test titled like its file, and one run through npm test, are confirmed", () => {
  const commands = [node("same.test.mjs"), (flag) => `npm test -- ${flag}real.test.mjs`];
  for (const cmdFor of commands) for (const reporter of ALL) {
    const run = capture(cmdFor, reporter);
    assert.notEqual(run.exit, 0, run.text);
    assert.deepEqual(classify("validate", run), { class: "confirmed", executed: 1 }, `${reporter} ${run.cmd}\n${run.text}`);
  }
});

test("P-2.4 nodeFailedEntries counts file wrappers and real bodies from the harness-requested TAP report, never console text", () => {
  const failedOf = (run) => { const { wrappers, bodies } = nodeFailedEntries(run.report); return { wrappers, bodies }; };
  // the parse-error file and the passing-test-with-process.exitCode = 1 file: one failed wrapper, no failed body, read from
  // the report; the console (default-reporter) text of the same run, plain or in colour, is no report at all
  for (const file of ["bad.test.mjs", "exitcode.test.mjs"]) for (const reporter of ["spec", "color"]) {
    const run = capture(node(file), reporter);
    assert.match(run.text.replace(/\x1b\[[0-9;]*m/g, ""), /^✖ failing tests:/m, `${file} ${reporter}`);
    assert.deepEqual(failedOf(run), { wrappers: 1, bodies: 0 }, `${file} ${reporter}`);
    assert.equal(nodeFailedEntries(run.text), null, `${file} ${reporter}`);
  }
  for (const reporter of ALL) {
    assert.deepEqual(failedOf(capture(node("bad.test.mjs"), reporter)), { wrappers: 1, bodies: 0 }, reporter);
    assert.deepEqual(failedOf(capture(node("exitcode.test.mjs"), reporter)), { wrappers: 1, bodies: 0 }, reporter);
    assert.deepEqual(failedOf(capture(node("real.test.mjs"), reporter)), { wrappers: 0, bodies: 1 }, reporter);
    assert.deepEqual(failedOf(capture(node("same.test.mjs"), reporter)), { wrappers: 0, bodies: 1 }, reporter);
  }
  // a real body whose assertion values hold an exitCode key is still a body: only the entry's own metadata marks a wrapper
  for (const reporter of ALL) {
    const run = capture(node("exitkey.test.mjs"), reporter);
    if (reporter === "tap") assert.match(run.text, /^ {4,}exitCode: /m, "the nested value is in the TAP block");
    assert.deepEqual(failedOf(run), { wrappers: 0, bodies: 1 }, reporter);
    assert.deepEqual(classify("validate", run), { class: "confirmed", executed: 1 }, reporter);
  }
  // Node's stock TAP printed on the console (`--test-reporter=tap`) is no harness report either
  for (const file of ["bad.test.mjs", "exitcode.test.mjs"]) {
    const run = capture(node(file), "tap");
    assert.match(run.text, /^TAP version 13$/m, file);
    assert.equal(nodeFailedEntries(run.text), null, file);
  }
  assert.equal(nodeFailedEntries("FAILED (failures=1)\n"), null);
});

// One rule for every reporter: whether a failure is a real body or a file wrapper never depends on the shape of a title or
// on text printed after the report. Each case runs under the default reporter, TAP and FORCE_COLOR=1, and every reporter
// must give the same classification and verdict.
test("P-2.5 the same fixtures classify identically under the default reporter, TAP and colour", () => {
  const cleanup = (file) => (flag) => `( node --test ${flag}${file}; r=$?; echo "✖ cleanup incomplete"; exit $r )`;
  const located = (file) => (flag) =>
    `( node --test ${flag}${file}; r=$?; printf "\\n\\ntest at cleanup.mjs:10:3\\n✖ cleanup (3ms)\\n  cache is still locked\\n"; exit $r )`;
  const CASES = [
    { name: "leading-space title (R-1)", cmdFor: node("lead.test.mjs"), expect: { class: "confirmed", executed: 1 }, ok: true },
    { name: "wrapper output after the report (R-2)", cmdFor: cleanup("exitcode.test.mjs"),
      expect: { class: "unresolved", reason: "test report does not agree with exit status", executed: 1 }, ok: false },
    { name: "wrapper output after a parse error", cmdFor: cleanup("bad.test.mjs"),
      expect: { class: "unresolved", reason: "no executed tests reported", executed: 0 }, ok: false },
    { name: "wrapper output after a real failure", cmdFor: cleanup("real.test.mjs"), expect: { class: "confirmed", executed: 1 }, ok: true },
    { name: "multiline title (R-3)", cmdFor: node("multi.test.mjs"), expect: { class: "confirmed", executed: 1 }, ok: true },
    { name: "multiline title with leading spaces and a header line", cmdFor: node("multilead.test.mjs"), expect: { class: "confirmed", executed: 1 }, ok: true },
    { name: "title that spells a wrapper's diagnostic", cmdFor: node("forged.test.mjs"), expect: { class: "confirmed", executed: 1 }, ok: true },
    { name: "a body that throws the string 'test failed'", cmdFor: node("throwstr.test.mjs"), expect: { class: "confirmed", executed: 1 }, ok: true },
    { name: "title equal to its file name", cmdFor: node("same.test.mjs"), expect: { class: "confirmed", executed: 1 }, ok: true },
    { name: "a test that prints a TAP header to stdout (R-5)", cmdFor: node("tapline.test.mjs"), expect: { class: "confirmed", executed: 1 }, ok: true },
    { name: "a line-one test whose title spells a wrapper frame (R-4)", cmdFor: node("lineone.test.mjs"), expect: { class: "confirmed", executed: 1 }, ok: true },
    { name: "a located cleanup message after the report (R-6)", cmdFor: located("exitcode.test.mjs"),
      expect: { class: "unresolved", reason: "test report does not agree with exit status", executed: 1 }, ok: false },
  ];
  for (const { name, cmdFor, expect, ok } of CASES) {
    const seen = {};
    for (const reporter of ALL) {
      const run = capture(cmdFor, reporter);
      assert.notEqual(run.exit, 0, `${name} ${reporter}\n${run.text}`);
      seen[reporter] = {
        classified: classify("validate", run),
        verified: reproVerdict({ exit: run.exit, timed_out: false, report: run.report }, run.log, dir, run.cmd, []).ok,
      };
    }
    for (const reporter of ALL) assert.deepEqual(seen[reporter], { classified: expect, verified: ok }, `${name} ${reporter}`);
  }
});

// The report is the only evidence for a Node run: a run without it is never credited, and nothing a test prints, nor a
// second runner it starts, nor a reporter flag of the command itself, changes what the report says.
test("P-2.6 a Node run is classified from the harness's report only", () => {
  const real = capture(node("real.test.mjs"), "spec");
  assert.ok(real.report, "the harness's report was written");
  assert.deepEqual(classifyRun({ phase: "validate", cmd: real.cmd, exit: real.exit, text: real.text }),
    { class: "unresolved", reason: "no machine-readable Node test report", executed: 0 });
  assert.equal(reproVerdict({ exit: real.exit, timed_out: false }, real.log, dir, real.cmd, []).ok, false);
  // a wrapped command is a Node run by the report Node writes under it, never by its console output
  const npm = capture((flag) => `npm test -- ${flag}real.test.mjs`, "spec");
  assert.ok(npm.report, "npm test passes the environment on, so Node writes the harness's report");
  assert.equal(classify("validate", npm).class, "confirmed");

  const cases = [
    // counters and TAP lines printed by the test never reach the report
    { name: "printed counters", cmdFor: node("counters.test.mjs"), expect: { class: "confirmed", executed: 1 }, ok: true },
    // a failing it() inside describe() is a body at any nesting; the passing one beside it ran too
    { name: "describe", cmdFor: node("suite.test.mjs"), expect: { class: "confirmed", executed: 2 }, ok: true },
    // a TODO test's failure is no failing body (and no executed test), whatever the command exits
    { name: "todo", cmdFor: () => "( node --test todo.test.mjs; exit 1 )",
      expect: { class: "unresolved", reason: "no executed tests reported", executed: 0 }, ok: false },
    // a failure message that spells a failed entry stays inside its own entry's block: a hook's error, a TODO test's error
    { name: "forged entry in a hook error", cmdFor: node("forgehook.test.mjs"),
      expect: { class: "unresolved", reason: "no executed tests reported", executed: 0 }, ok: false },
    { name: "forged entry in a TODO error", cmdFor: () => "( node --test forgetodo.test.mjs; exit 1 )",
      expect: { class: "unresolved", reason: "test report does not agree with exit status", executed: 1 }, ok: false },
    // the command's own reporter, either spelling, keeps its output and the harness still gets its report
    { name: "reporter flag with a space", cmdFor: () => "node --test --test-reporter tap real.test.mjs", expect: { class: "confirmed", executed: 1 }, ok: true },
    { name: "dot reporter", cmdFor: () => "node --test --test-reporter=dot exitcode.test.mjs",
      expect: { class: "unresolved", reason: "test report does not agree with exit status", executed: 1 }, ok: false },
    // without process isolation a file cannot be told from a test: never credited
    { name: "isolation none", cmdFor: () => "node --test --test-isolation=none bad.test.mjs",
      expect: { class: "unresolved", reason: "no executed tests reported", executed: 0 }, ok: false },
  ];
  for (const { name, cmdFor, expect, ok } of cases) {
    const run = capture(cmdFor, "spec");
    assert.notEqual(run.exit, 0, `${name}\n${run.text}`);
    assert.deepEqual({
      classified: classify("validate", run),
      verified: reproVerdict({ exit: run.exit, timed_out: false, report: run.report }, run.log, dir, run.cmd, []).ok,
    }, { classified: expect, verified: ok }, `${name}\n${run.text}\n${run.report}`);
  }
  // a runner the test starts itself (the outer file run directly, so no runner context strips the options) inherits the
  // harness's options and finishes after the outer run, but its failing body never becomes the outer run's: the outer run's
  // one test passed
  const nested = capture(() => "node nested.test.mjs; r=$?; sleep 2; exit $r", "spec");
  assert.equal(nested.exit, 1, nested.text);
  assert.doesNotMatch(String(nested.report), /not ok/, String(nested.report));
  assert.equal(classify("validate", nested).class, "unresolved");
  assert.equal(reproVerdict({ exit: nested.exit, timed_out: false, report: nested.report }, nested.log, dir, nested.cmd, []).ok, false);
});

// The container path (the deployment store's runRepro, behind a fake docker that really runs the command) asks Node for the
// same report: a real failing assertion is confirmed there, and a parse error or a passing test with process.exitCode = 1
// is not, whichever reporter the command uses.
test("P-2.7 a reproduction run in the container is classified from the report Node writes there", async (t) => {
  const oraclePath = "tests/repro.test.mjs";
  const root = tmpRoot("f001-container-");
  const stateDir = path.join(root, "state");
  const dock = installVmapDocker(root, {});
  const repo = makeRepo(root, "repo", { stateDir, files: { [oraclePath]: FILES["pass.test.mjs"] } });
  const head = git(repo, "rev-parse", "HEAD");
  const target = { key: "lane:fixture", repos: [{ alias: "repo", dir: repo, rel: ".", head }], heads: { ".": head } };
  const approved = approvedRecipe(stateDir, repo);
  const store = deploymentStore(stateDir);
  const run = `i-${randomUUID()}`;
  t.after(async () => { await store.cleanup(run); dock.restore(); fs.rmSync(root, { recursive: true, force: true }); });
  const classOf = async (source, reporterFlag) => {
    const overlay = [{ path: oraclePath, bytes: Buffer.from(source) }];
    const started = await store.start(run, target, { approved: { ...approved.recipe, environment_sha256: approved.sha256 }, overlay });
    try {
      const { receipt } = await store.runRepro(run, { deployment_id: started.deployment_id, requested_heads: target.heads,
        environment_sha256: approved.sha256, cmd: ["env -u NODE_TEST_CONTEXT node --test", reporterFlag, oraclePath].filter(Boolean).join(" "),
        service: "web", task: "T-1", id: "R-1", phase: "validate", attempt: { lane: "L-1", iter: 1, attempt_id: randomUUID() },
        oracle: { path: oraclePath, sha256: evidenceDigest(overlay[0].bytes) } });
      return { class: receipt.repro.class, executed: receipt.repro.executed, ...(receipt.reason ? { reason: receipt.reason } : {}) };
    } finally { await store.stop(run, started.deployment_id); }
  };
  for (const reporterFlag of ["", "--test-reporter=tap"]) {
    assert.deepEqual(await classOf(FILES["real.test.mjs"], reporterFlag), { class: "confirmed", executed: 1 }, reporterFlag);
    assert.deepEqual(await classOf(FILES["bad.test.mjs"], reporterFlag), { class: "unresolved", reason: "no executed tests reported", executed: 0 }, reporterFlag);
    assert.deepEqual(await classOf(FILES["exitcode.test.mjs"], reporterFlag),
      { class: "unresolved", reason: "test report does not agree with exit status", executed: 1 }, reporterFlag);
  }
  // the report is read and its directory removed by the store's own execs, never from the command's output
  const execs = dock.calls().filter((call) => call.argv?.[0] === "cat" || call.argv?.[0] === "rm");
  assert.ok(execs.some((call) => call.argv[0] === "cat" && /^\/tmp\/sr-node-report-[0-9a-f-]+\/report\.tap$/.test(call.argv[2])));
  assert.ok(execs.some((call) => call.argv[0] === "rm" && /^\/tmp\/sr-node-report-[0-9a-f-]+$/.test(call.argv[3])));
});

// The harness's report request works under every Node configuration a command can inherit or pass: a reporter already
// selected in NODE_OPTIONS or in the command (with or without a destination), and Node without process isolation. On the
// host (nodeReportEnv) and through the container script (nodeReportContainerScript, run here by sh as the container runs
// it), a real failing assertion is confirmed and verified, and a file failure (also one whose thrown error imitates a test
// body's failure metadata) is neither.
test("P-2.8 the report request works with inherited reporters and with --test-isolation=none", () => {
  const configure = (nodeOptions) => {
    const env = { ...process.env };
    for (const name of ["NODE_TEST_CONTEXT", "FORCE_COLOR", "NO_COLOR", "NODE_OPTIONS"]) delete env[name];
    if (nodeOptions) env.NODE_OPTIONS = nodeOptions;
    return env;
  };
  const host = (nodeOptions, cmd) => {
    const asked = nodeReportEnv(configure(nodeOptions), cmd);
    const res = spawnSync("sh", ["-c", `${cmd} 2>&1`], { cwd: dir, env: asked.env, encoding: "utf8" });
    return { exit: res.status, text: res.stdout, report: asked.collect() };
  };
  const container = (nodeOptions, cmd) => {
    const reportDir = fs.mkdtempSync(path.join(os.tmpdir(), "repro-container-script-"));
    try {
      const asked = nodeReportContainerScript(`${cmd} 2>&1`, path.join(reportDir, "report"));
      const res = spawnSync("sh", ["-c", asked.script], { cwd: dir, env: configure(nodeOptions), encoding: "utf8" });
      let report = null;
      try { report = fs.readFileSync(asked.report, "utf8") || null; } catch {}
      return { exit: res.status, text: res.stdout, report };
    } finally { fs.rmSync(reportDir, { recursive: true, force: true }); }
  };
  const outcome = (run, cmd) => {
    const log = path.join(dir, `p28-${randomUUID()}.log`);
    fs.writeFileSync(log, run.text);
    const { class: cls, executed } = classifyRun({ phase: "validate", cmd, exit: run.exit, text: run.text, report: run.report });
    return { class: cls, executed, verified: reproVerdict({ exit: run.exit, timed_out: false, report: run.report }, log, dir, cmd, []).ok };
  };
  const configs = [
    [undefined, ""],
    ["--test-reporter=tap", ""],
    ["--test-reporter=tap --test-reporter=dot", ""],
    ["--test-reporter=tap --test-reporter-destination=stderr", ""],
    [undefined, "--test-reporter=tap "],
    ["--test-reporter=dot", "--test-reporter=tap "],
    [undefined, "--test-reporter=tap --test-reporter-destination=stderr "],
    ["--test-isolation=none", ""],
    [undefined, "--test-isolation=none "],
    ["--test-reporter=tap", "--test-isolation=none "],
  ];
  for (const [nodeOptions, flags] of configs) for (const [how, runOf] of [["host", host], ["container", container]]) {
    const at = `${how} NODE_OPTIONS=${nodeOptions ?? "(unset)"} flags=${flags}`;
    const real = node("real.test.mjs", flags)("");
    assert.deepEqual(outcome(runOf(nodeOptions, real), real), { class: "confirmed", executed: 1, verified: true }, at);
    // a file that throws its own error dressed as a test body's failure is a file failure too
    for (const file of ["bad.test.mjs", "throws.test.mjs", "exitcode.test.mjs", "forgedthrow.test.mjs", "forgedcause.test.mjs"]) {
      const cmd = node(file, flags)("");
      const got = outcome(runOf(nodeOptions, cmd), cmd);
      assert.notEqual(got.class, "confirmed", `${at} ${file}`);
      assert.equal(got.verified, false, `${at} ${file}`);
    }
  }
});
