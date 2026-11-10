// Failure signatures and the delta verdict, shared by lane-iter (a lane's checks), wave-merge (the merge's
// Verification and local checks) and the server (record_wave_merge). One matcher, so a failure is never "pre-existing"
// in one place and "new" in another.
import fs from "node:fs";

// Failure signature of a check log (after OMC's feedback baseline): the lines that look like a failure,
// with colour codes, durations, timestamps, hex ids, tmp paths and line:col numbers masked, deduplicated
// and sorted. A later failure whose signatures are all in the baseline's is the same pre-existing
// failure, not a new one. Without failure-looking lines the last 20 lines stand in.
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const VOLATILE = [
  [/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, "<ts>"],
  [/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|seconds|m)\b/gi, "<dur>"],
  // A UUID before the hex rule: its 4-digit middle groups are too short for <hex>, so a per-run id in a
  // log line (a test's fresh user id) would otherwise make every run's signature unique.
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>"],
  [/\b[0-9a-f]{8,}\b/gi, "<hex>"],
  [/(?:\/private)?\/(?:tmp|var\/folders)\/[^\s:'"]+/g, "<tmp>"],
  // Runner summary counts ("3 failed, 120 passed", "Tests: 1 failed, 4 total", cargo's "3 passed; 1
  // failed"): adding or fixing an unrelated test changes them, which would re-charge a pre-existing
  // failure as new. Only counts next to a runner word are masked, never other numbers ("expected 3
  // got 4" stays distinct), and each failing test still shows up as its own line.
  [/\b\d+\s+(?:failed|failures?|passed|passing|skipped|errors?|errored|deselected|xfailed|xpassed|warnings?|ignored|measured|filtered out|pending|todo|total|tests?|suites?|snapshots?)\b/gi, (m) => m.replace(/^\d+/, "<n>")],
  // vitest's total after the counts ("Tests  22 failed | 2379 passed (2401)") grows with every added test.
  [/\b((?:passed|failed|skipped|todo)\s*)\(\d+\)/gi, "$1(<n>)"],
  // Per-run trace and span ids in structured log lines (Encore, OpenTelemetry).
  [/"(trace_id|span_id|parent_span_id|request_id|correlation_id|traceId|spanId)":"[^"]*"/g, '"$1":"<id>"'],
  [/:\d+(?::\d+)?\b/g, ":<n>"],
];
const FAILURE_LINE = /fail|error|assert|exception|traceback|panic|expected|✗|×|✕|\bE\s{2,}/i;
export function failureSignatures(logFile) {
  let text = "";
  try {
    text = fs.readFileSync(logFile, "utf8");
  } catch {
    return [];
  }
  const norm = (l) => VOLATILE.reduce((acc, [re, sub]) => acc.replace(re, sub), l.replace(ANSI, "")).trim();
  const lines = text.split("\n").map(norm).filter(Boolean);
  const failing = lines.filter((l) => FAILURE_LINE.test(l));
  return [...new Set(failing.length ? failing : lines.slice(-20))].sort().slice(0, 200);
}

// A check generated from a baselined Verification command carries `delta_of` (that command's index in the plan's
// Verification list) and, when the runner is handed it, `baseline_sigs` (the failure signatures the command had on
// the run's base). Such a check passes when it exits 0 OR it fails with no signature beyond the baseline's: fixing the
// new failures is the whole job, the old ones stay red. A timeout or a log with no failure signature is never judged
// by delta (a partial log proves nothing). Ordinary checks (no baseline_sigs) are returned unchanged.
export function applyDelta(check, row) {
  const { baseline_sigs: baseline, ...rest } = check;
  if (!Array.isArray(baseline)) return { ...rest, ...row };
  const base = { ...rest, ...row, baseline_count: baseline.length };
  if (row.exit === 0 || row.timed_out || !row.log) return base;
  const sigs = failureSignatures(row.log);
  if (!sigs.length) return base;
  const known = new Set(baseline);
  const new_sigs = sigs.filter((x) => !known.has(x));
  return { ...base, delta_ok: new_sigs.length === 0, new_sigs };
}

// ---- red validity: did the check fail on a failing test, or because it could not run?
// In a task's red phase the tests exist and the implementation does not, so every check must fail. A failure is
// evidence only when the check ran the tests and a test failed (an assertion, or a compile/import error of the
// module under test, which does not exist yet). A check that could not run "fails" too, and proves nothing: in one
// build "the check fails on base" only ever meant "the test file does not exist yet". The non-run cases are listed
// here, by what the runner printed; exit codes and timeouts are judged in redValidity().
//   no test files   the runner found no file to run (wrong path, wrong glob, the file was never written)
//   zero tests      the runner ran and collected or executed no test
//   missing script  the package script, make target or task the check calls does not exist
//   runner missing  the runner, the interpreter's module or the script file itself was not found
// An import or collection ERROR is not in the list on purpose (pytest "collected 0 items / 1 error", rspec
// "0 examples, 0 failures, 1 error occurred outside of examples"): that is the missing module, a valid red.
// A third element is a pattern that cancels the case: runners that walk several packages print "no test files"
// for one package next to the real results of another (go test ./..., dotnet test), and that is a run.
const GO_RAN = /^(?:ok|FAIL|--- (?:FAIL|PASS))\b/m;
const NON_RUN = [
  // no test files
  ["no test files found", /no test files? found/i], // vitest, mocha
  ["no tests found", /\bno tests? (?:were )?found\b/i], // jest, playwright, bun, gradle
  ["no test files matched the filter", /did not match any test files/i], // bun
  ["no test files", /\[no test files\]|\bno Go files in |\bmatched no packages\b/, GO_RAN], // go
  ["test file or directory not found", /\bfile or directory not found: /i], // pytest (exit 4)
  ["the named test does not exist", /^ERROR: not found: /m], // pytest node id
  ["no test modules found", /no test modules found/i], // deno
  ["test file not found", /^Could not find '.+'\s*$/m], // node --test
  ["test file not found", /Test file ".*" not found|Cannot open file ".*"/], // phpunit
  ["spec file not found", /cannot load such file -- \S*_spec\.rb/], // rspec
  ["no test target", /\bno test target named\b/], // cargo
  ["no test is available", /\bNo test is available\b|No test matches the given testcase filter/i, /\b(?:Passed|Failed)!|Total tests: [1-9]/], // dotnet
  ["test file not found", /\bcan't open file '.*'/], // python <file>
  // zero tests
  ["no tests ran", /\bno tests ran\b/i], // pytest (exit 5)
  ["zero tests collected", /\bcollected 0 items(?!\s*\/\s*\d+\s+errors?)/], // pytest; "0 items / 1 error" is an import error
  ["every test was deselected", /\bdeselected \/ 0 selected\b/], // pytest -k / -m
  ["zero tests ran", /\bRan 0 tests\b|\bNO TESTS RAN\b/], // unittest
  ["no tests to run", /\bno tests to run\b/i, GO_RAN], // go, maven
  ["no tests were executed", /\bNo tests (?:were )?executed\b/i], // phpunit, surefire
  ["the test file contains no test", /no test suite found in file|must contain at least one test/i], // vitest, jest
  ["zero tests ran", /^(?:#|ℹ) tests 0\s*$/m], // node --test
  ["zero tests ran", /^1\.\.0\b/m], // TAP plan
  ["zero examples ran", /\b0 examples, 0 failures(?!, \d+ errors?)/], // rspec
  // missing script
  ["missing package script", /\bmissing script: /i], // npm, pnpm
  ["missing package script", /ERR_PNPM_NO_SCRIPT|ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL/], // pnpm
  ["missing package script", /^error Command ".*" not found/m], // yarn 1
  ["missing package script", /couldn't find a script named/i], // yarn berry
  ["missing package script", /\bscript not found\b/i], // bun
  ["missing make target", /\*\*\* No rule to make target\b/], // make
  ["missing recipe", /\bdoes not contain recipe\b/], // just
  ["missing task", /^Task not found: |Task '.*' not found in /m], // deno, gradle
  ["missing command", /^error: no such (?:sub)?command\b/m], // cargo
  ["missing command", /Command ".*" is not defined/], // composer
  // runner missing
  ["runner or script not found", /^(?:\/(?:usr\/)?bin\/)?(?:sh|bash|zsh|dash|ksh)(?:: line \d+|: \d+)?: .*(?:No such file or directory|[Cc]an(?:'t|not) open\b.*|command not found|: not found|[Pp]ermission denied)\s*$/m], // sh -c
  ["runner or script not found", /^zsh: (?:no such file or directory|command not found|permission denied): /m],
  ["runner not found", /^env: .+: No such file or directory\s*$/m], // env <program>
  ["runner not found", /^\S+: command not found\s*$/m],
  ["runner not found", /^bundler: command not found: /m],
  ["runner not found", /could not determine executable to run/i], // npx
  ["runner not found", /^\S*python[\d.]*: No module named \S+\s*$/m], // python -m <runner>
  ["runner not found", /Failed to spawn: |^Command not found: /m], // uv, poetry
  ["runner not found", /executable file not found in \$PATH/],
  ["script file not found", /Cannot find module '[^']+'[\s\S]{0,600}?requireStack: \[\]/], // node <file>: the entry file itself
];
// The first non-run case the log shows, as a short reason, or null when none does. Pure (text in, reason out).
export function nonRunReason(logText) {
  const text = String(logText ?? "").replace(ANSI, "");
  for (const [why, re, unless] of NON_RUN) {
    const m = text.match(re);
    if (m && !(unless && unless.test(text))) return `${why} ("${m[0].trim().split("\n")[0].slice(0, 120)}")`;
  }
  // mocha prints "0 passing" both when nothing ran and when every test failed; only the former is a non-run
  if (/\b0 passing\b/.test(text) && !/\b\d+ failing\b/.test(text)) return 'zero tests ran ("0 passing")';
  return null;
}

// The red verdict for one finished check row ({exit, timed_out, log}): red_valid is true only for a non-zero exit
// that is not a timeout, not "could not execute" (126), not "not found" (127), not a kill by signal, and whose log
// shows none of the non-run cases. red_reason says which, in words a prompt can carry.
export function redValidity(row, logText) {
  const no = (red_reason) => ({ red_valid: false, red_reason });
  if (row.timed_out) return no("timed out: a check that did not finish is not a failing test");
  if (row.exit === 0) return no("passes (exit 0): nothing fails without the implementation");
  if (row.exit === 126) return no("could not run: exit 126 (the check's program is not executable)");
  if (row.exit === 127) return no("could not run: exit 127 (the check's program or script was not found)");
  if (typeof row.exit !== "number" || row.exit > 128) return no(`could not run to the end: exit ${row.exit} (killed by a signal)`);
  let text = logText;
  if (text === undefined) {
    try {
      text = fs.readFileSync(row.log, "utf8");
    } catch {
      text = "";
    }
  }
  const nr = nonRunReason(text);
  if (nr) return no(`could not run: ${nr}`);
  return { red_valid: true, red_reason: `fails on a test failure (exit ${row.exit})` };
}

// The other side of the same question, for a green iteration after a red phase: a check that exits 0 without
// having run a test (jest --passWithNoTests, a runner configured to skip the red tests) passes nothing. Returns
// the non-run reason for such a row, else null.
export function passedWithoutRunning(row, logText) {
  if (row.exit !== 0 || row.timed_out) return null;
  let text = logText;
  if (text === undefined) {
    try {
      text = fs.readFileSync(row.log, "utf8");
    } catch {
      text = "";
    }
  }
  return nonRunReason(text);
}
