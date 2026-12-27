// Failure signatures and the delta verdict, shared by lane-iter (a lane's checks), wave-merge (the merge's
// Verification and local checks) and the server (record_wave_merge). One matcher, so a failure is never "pre-existing"
// in one place and "new" in another.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { gitReportedPath, harnessFacts, judgeOracleRow, oracleDigest } from "../server/reference-oracle.mjs";

// Failure signature of a check log (after OMC's feedback baseline): the lines that look like a failure,
// with colour codes, durations, timestamps, hex ids, tmp paths and line:col numbers masked, and sorted. The list is
// a multiset, never deduplicated: two identical failures are two signatures, so a candidate that repeats a baseline
// failure once more has one new signature. A later failure whose signatures are all in the baseline's (counting
// multiplicity) is the same pre-existing failure, not a new one. Without failure-looking lines the last 20 lines
// stand in, and such a list is not a recognized failure.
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
  // Pest adds "(40 assertions)" and risky/incomplete/deprecated/notices/todos counts to the same line.
  [/\b\d+\s+(?:failed|failures?|passed|passing|skipped|errors?|errored|deselected|xfailed|xpassed|warnings?|ignored|measured|filtered out|pending|todos?|total|tests?|cases?|suites?|snapshots?|assertions?|risky|incomplete|deprecated|deprecations?|notices?)\b/gi, (m) => m.replace(/^\d+/, "<n>")],
  // PHPUnit puts the label first ("Tests: 15, Assertions: 47, Failures: 1.").
  [/\b(Tests|Assertions|Errors|Failures|Warnings|Skipped|Incomplete|Risky|Deprecations|PHPUnit Deprecations|Notices):\s*\d+/g, "$1: <n>"],
  // A category that appears or disappears (the first skipped, risky or deprecated test) changes the line too: drop the
  // optional ones once masked. Failed, passed and error counts stay, as do the per-test failure lines.
  [/,?\s*<n>\s+(?:skipped|risky|incomplete|deprecated|deprecations?|notices?|todos?|warnings?|deselected|xfailed|xpassed|pending|ignored|measured|filtered out)\b/gi, ""],
  [/,\s*(?:Skipped|Incomplete|Risky|Warnings|Deprecations|PHPUnit Deprecations|Notices): <n>/g, ""],
  // vitest's total after the counts ("Tests  22 failed | 2379 passed (2401)") grows with every added test.
  [/\b((?:passed|failed|skipped|todo)\s*)\(\d+\)/gi, "$1(<n>)"],
  // Per-run trace and span ids in structured log lines (Encore, OpenTelemetry).
  [/"(trace_id|span_id|parent_span_id|request_id|correlation_id|traceId|spanId)":"[^"]*"/g, '"$1":"<id>"'],
  [/:\d+(?::\d+)?\b/g, ":<n>"],
];
const FAILURE_LINE = /fail|error|assert|exception|traceback|panic|expected|✗|×|✕|\bE\s{2,}/i;
const TS_COMPILER_RE = /^(.*?)\(\d+,\d+\): (?:error|warning) (TS\d+): (.*)$/;
const MAX_LOG_READ_BYTES = 8 * 1024 * 1024;
const SIGNATURE_CAP = 200;

const stripAnsi = (s) => (s.includes("\x1b") ? s.replace(ANSI, "") : s);
function startsWithBrace(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) continue;
    return c === 0x7b;
  }
  return false;
}
const normClean = (clean) => VOLATILE.reduce((acc, [re, sub]) => acc.replace(re, sub), clean).trim();
const norm = (l) => normClean(stripAnsi(l));

export function failureSignatures(logFile) {
  return failureSignatureList(logFile).sigs;
}
// -> {sigs, capped, recognized}: the first 200 signatures, `capped` when the uncapped list has 200 or more (a capped
// list may hide a new failure past the cut, so it never earns delta credit), and `recognized` when a signature comes
// from a structured entry or a failure-looking line rather than the last-20-lines fallback.
export function failureSignatureList(logFile) {
  return capList(signaturesOf(logFile));
}
const capList = ({ sigs, recognized }) => ({ sigs: sigs.slice(0, SIGNATURE_CAP), capped: sigs.length >= SIGNATURE_CAP, recognized });
function signaturesOf(logFile) {
  let text = "";
  try {
    if (fs.statSync(logFile).size > MAX_LOG_READ_BYTES) return { sigs: [], recognized: false };
    text = fs.readFileSync(logFile, "utf8");
  } catch {
    return { sigs: [], recognized: false };
  }
  return signaturesOfText(text);
}
function signaturesOfText(text) {
  const structured = [];
  let report = null;
  if (startsWithBrace(text)) {
    try {
      report = JSON.parse(text);
      for (const suite of report.testResults ?? []) for (const test of suite.assertionResults ?? []) if (test.status === "failed") structured.push(`test:${test.fullName ?? test.title}:${norm((test.failureMessages ?? []).join(" "))}`);
    } catch {}
  }
  // Plain failure lines count next to structured ones: a run that prints one compiler diagnostic and new test
  // failures must not hide the failures. Lines a structured entry already covers (compiler lines, JSON events and a
  // whole-text JSON report) are not counted twice.
  // only a recognised whole-text report (jest/vitest testResults) stands in for its own lines
  const wholeReport = Array.isArray(report?.testResults);
  const rawLines = text.split("\n");
  const failing = [];
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    if (!raw) continue;
    const clean = stripAnsi(raw);
    let covered = false;
    const compiler = TS_COMPILER_RE.exec(clean);
    if (compiler) {
      structured.push(`compiler:${compiler[1]}:${compiler[2]}:${normClean(compiler[3])}`);
      covered = true;
    } else if (startsWithBrace(clean)) {
      try {
        const event = JSON.parse(clean);
        if (event?.reason === "compiler-message") {
          covered = true;
          if (event.message?.level === "error") structured.push(`compiler:${event.message.spans?.find((s) => s.is_primary)?.file_name ?? "unknown"}:${event.message.code?.code ?? "error"}:${norm(event.message.message)}`);
        }
      } catch {}
    }
    if (!wholeReport && !covered && FAILURE_LINE.test(clean)) {
      const n = normClean(clean);
      if (n && FAILURE_LINE.test(n)) failing.push(n);
    }
  }
  if (structured.length) return { sigs: [...structured, ...failing].sort(), recognized: true };
  if (failing.length) return { sigs: failing.sort(), recognized: true };
  const fallback = [];
  for (let i = rawLines.length - 1; i >= 0 && fallback.length < 20; i--) {
    const n = norm(rawLines[i]);
    if (n) fallback.push(n);
  }
  return { sigs: fallback.sort(), recognized: false };
}

// A check generated from a baselined Verification command carries `delta_of` (that command's index in the plan's
// Verification list) and, when the runner is handed it, `baseline_sigs` (the failure signatures the command had on
// the run's base). Such a check passes when it exits 0 OR it fails with no signature beyond the baseline's: fixing the
// new failures is the whole job, the old ones stay red. A timeout or a log with no failure signature is never judged
// by delta (a partial log proves nothing). Ordinary checks (no delta_of, no baseline_sigs) are returned unchanged.
//
// The incompleteness rule is enforced here, in the exported wrapper, never in the core: the cap and truncation facts
// are read once from both sides, the core decides the row with whatever early returns it needs, and a row that is a
// delta check and is not credited (checkPassed false) gets `delta_incomplete: true` and `delta_reason` naming the cap
// or the cut. No branch of the core can skip it.
export function applyDelta(check, row) {
  const obsBox = { obs: undefined };
  const result = applyDeltaCore(check, row, obsBox);
  const isDelta = Array.isArray(check.baseline_sigs) || (check.delta_of !== undefined && check.delta_of !== null);
  if (!isDelta || checkPassed(result)) return result;
  const incomplete = incompleteness(baselineFactsOf(check), candidateFactsOf(row, obsBox.obs));
  return incomplete ? { ...result, delta_incomplete: true, delta_reason: incomplete } : result;
}
// A baseline of 200 signatures can only be a capped list.
function baselineFactsOf(check) {
  const sigs = Array.isArray(check.baseline_sigs) ? check.baseline_sigs : null;
  return { capped: check.baseline_capped === true || (sigs?.length ?? 0) >= SIGNATURE_CAP, truncated: check.baseline_complete === false };
}
// The candidate's facts, read with the same logObservation the core judges by; a run without a log has none.
function candidateFactsOf(row, cachedObs = undefined) {
  const obs = cachedObs !== undefined ? cachedObs : row.log ? logObservation(row.log, { exit: row.exit }) : null;
  return { capped: obs?.capped ?? false, truncated: obs?.truncated ?? false };
}
// Every return of applyDeltaCore (the table test has a case per return):
//   A1 no baseline_sigs (ordinary check, or a delta check whose baseline is unavailable)
//   A2 exit 0, not timed out
//   A3 timed out, or no failure signature in the log
//   A4 judgeDelta refused
//   A5 judged: delta_ok and new_sigs
function applyDeltaCore(check, row, obsBox = null) {
  const { baseline_sigs: baseline, ...rest } = check;
  if (!Array.isArray(baseline)) return { ...rest, ...row };
  const base = { ...rest, ...row, baseline_count: baseline.length };
  if (row.exit === 0 && !row.timed_out) return base;
  const traversalCut = row.environment?.dependencies?.traversal_complete === false;
  // A baseline row of an older tracker carries its full fingerprint and no kind; a newer one carries the fingerprint
  // without dependency files and kind "toolchain". Compare like with like.
  const environment = check.baseline_environment ? (check.baseline_environment_kind === "toolchain" ? row.environment?.toolchain_fingerprint : row.environment?.fingerprint) ?? null : null;
  const rawObs = row.log ? logObservation(row.log, { exit: row.exit, environment }) : null;
  if (obsBox) obsBox.obs = rawObs;
  const obs = rawObs && traversalCut ? { ...rawObs, truncated: true } : rawObs;
  if (row.timed_out || !obs?.sigs.length) return base;
  const judged = judgeDelta(
    { sigs: baseline, ...baselineFactsOf(check), environment: check.baseline_environment || null, comparator: check.baseline_comparator },
    obs,
  );
  if (judged.refused) return { ...base, delta_incomplete: true };
  return { ...base, delta_ok: judged.ok && !oracleUnpassed(row), new_sigs: judged.new_sigs };
}

// ---- the comparator: one observation format, one classification, one delta rule, a policy per stage
// Bumped whenever the signature matcher or the delta rule changes meaning: a baseline recorded under another version is
// never compared with a candidate under this one.
export const COMPARATOR_VERSION = 1;

const DIFF_MARKER = /(?:output|diagnostics?)[^\n]{0,200}?(?:truncated|omitted)|maxBuffer/i;
// One record per run of a Verification command, host or container. `output` is the whole text (stdout and stderr) the
// run printed; `stderr` is stderr alone, used for the infrastructure check of an exit-0 run. Pure: text in, record out.
//   -> {exit, killed, sigs, capped, truncated, recognized, infrastructure_failure, non_run, environment, comparator}
export function observationOf({ exit, killed = false, timed_out = false, output = "", stderr = null, environment = null } = {}) {
  const text = String(output ?? "");
  const oversize = Buffer.byteLength(text) > 8 * 1024 * 1024;
  const list = oversize ? { sigs: [], capped: false, recognized: false } : capList(signaturesOfText(text));
  const infrastructure_failure = exit === 0 ? (stderr == null ? false : infrastructureFailure(String(stderr))) : infrastructureFailure(text);
  return {
    exit, killed: !!(killed || timed_out), sigs: list.sigs, capped: list.capped, truncated: oversize || DIFF_MARKER.test(text),
    recognized: list.recognized, infrastructure_failure, non_run: nonRunReason(text), environment, comparator: COMPARATOR_VERSION,
  };
}

// The observation of a host run from its log: the same observationOf the container's run goes through, with a cut
// dependency traversal (`traversalCut`) counted as incomplete evidence. -> null when the log cannot be read.
export function logObservation(logFile, { exit, timed_out = false, environment = null, traversalCut = false } = {}) {
  let text;
  try {
    if (fs.statSync(logFile).size > 8 * 1024 * 1024) return { ...observationOf({ exit, timed_out, environment }), sigs: [], recognized: false, truncated: true };
    text = fs.readFileSync(logFile, "utf8");
  } catch { return null; }
  const obs = observationOf({ exit, timed_out, output: text, environment });
  return traversalCut ? { ...obs, truncated: true } : obs;
}

// -> "execution-error" | "not-executed" | "passed" | "recognized-failure", checked in this order. Truncation alone never
// makes a log an execution error: a capped or cut list stays a recognized failure and judgeDelta refuses it credit.
export function classifyObservation(obs) {
  if (obs.killed || obs.timed_out || obs.exit === 126 || obs.exit === 127 || obs.infrastructure_failure) return "execution-error";
  if (obs.non_run) return "not-executed";
  if (obs.exit === 0) return "passed";
  if (obs.recognized) return "recognized-failure";
  return "execution-error";
}

// The delta rule, for host and container alike. `baseline` is {sigs, capped, truncated, environment, comparator} plus,
// when the caller found its stored digest no longer matches its content, `changed: true`.
//   -> {ok: true, new_sigs: []} | {ok: false, new_sigs: [...]} | {ok: false, refused: <named reason>}
// The one incompleteness rule every verdict reports, whatever branch decided it: a capped list on either side may hide a
// failure past the cut, a truncated one (a log that says it was cut) proves nothing. -> the named reason, or null.
function incompleteness(baseline, obs) {
  if (baseline?.capped || obs?.capped) return "signature list capped";
  if (baseline?.truncated || obs?.truncated) return "evidence incomplete";
  return null;
}

// The wrapper reads the facts (a baseline of 200 signatures can only be capped), the core decides, and a result that is
// not ok names the incompleteness beside whatever refusal or count the core returned.
export function judgeDelta(baseline, obs) {
  const b = withBaselineCap(baseline);
  const incomplete = incompleteness(b, obs);
  const judged = judgeDeltaCore(b, obs);
  return incomplete && !judged.ok && judged.refused !== incomplete ? { ...judged, incomplete } : judged;
}
const withBaselineCap = (baseline) => (baseline ? { ...baseline, capped: baseline.capped === true || (baseline.sigs?.length ?? 0) >= SIGNATURE_CAP } : baseline);
// Every return of judgeDeltaCore (the table test has a case per return):
//   J1 no baseline  J2 baseline changed  J3 signature list capped  J4 evidence incomplete  J5 comparator changed
//   J6 environment changed  J7 not a recognized failure  J8 the multiset delta
function judgeDeltaCore(baseline, obs) {
  if (!baseline) return { ok: false, refused: "no baseline" };
  if (baseline.changed === true) return { ok: false, refused: "baseline changed" };
  if (baseline.capped || obs.capped) return { ok: false, refused: "signature list capped" };
  if (baseline.truncated || obs.truncated) return { ok: false, refused: "evidence incomplete" };
  // A baseline written before the comparator was versioned has no comparator; its caller decides how to judge it.
  if (baseline.comparator !== undefined && baseline.comparator !== obs.comparator) return { ok: false, refused: "comparator changed" };
  if ((baseline.environment ?? null) !== (obs.environment ?? null)) return { ok: false, refused: "environment changed" };
  if (classifyObservation(obs) !== "recognized-failure") return { ok: false, refused: "not a recognized failure" };
  const new_sigs = signatureDelta(baseline.sigs ?? [], obs.sigs ?? []);
  return { ok: new_sigs.length === 0, new_sigs };
}

// Preflight: what a probe on the base says about one Verification command.
export function preflightDisposition(obs) {
  const cls = classifyObservation(obs);
  if (cls === "passed") return "ready";
  if (cls === "recognized-failure") return "baseline-captured";
  return "blocked";
}

const classReason = (cls, obs) => (cls === "not-executed" && typeof obs.non_run === "string" ? `${cls}: ${obs.non_run}` : obs.exit === 126 || obs.exit === 127 ? `${cls}: exit ${obs.exit}` : cls);
// Integration and completion. `strategy` is "baseline-delta" (an obligation active at creation) or "absolute" (one
// that was deferred). -> {verdict: "verified"|"failed"|"blocked", reason, observation_class, new_sigs?, refused?}
// Every verdict but `verified` names a capped or truncated list on either side in its reason, whatever branch decided it.
export function gateVerdict(strategy, baseline, obs) {
  const b = withBaselineCap(baseline);
  const incomplete = incompleteness(b, obs);
  const result = gateVerdictCore(strategy, b, obs);
  if (!incomplete || result.verdict === "verified") return result;
  return { ...result, incomplete, reason: result.reason.includes(incomplete) ? result.reason : `${result.reason} (${incomplete})` };
}
// Every return of gateVerdictCore (the table test has a case per return):
//   G1 passed  G2 not a recognized failure (blocked)  G3 judgeDelta refused  G4 pre-existing only  G5 new failures
//   G6 absolute: every signature is new
function gateVerdictCore(strategy, baseline, obs) {
  const observation_class = classifyObservation(obs);
  if (observation_class === "passed") return { verdict: "verified", reason: "passed", observation_class };
  if (observation_class !== "recognized-failure") return { verdict: "blocked", reason: classReason(observation_class, obs), observation_class };
  if (strategy === "baseline-delta") {
    const judged = judgeDelta(baseline, obs);
    if (judged.refused) return { verdict: "failed", reason: judged.refused, refused: judged.refused, observation_class };
    if (judged.ok) return { verdict: "verified", reason: "pre-existing failures only", new_sigs: [], observation_class };
    return { verdict: "failed", reason: `new failures: ${judged.new_sigs.length}`, new_sigs: judged.new_sigs, observation_class };
  }
  // A capped list holds only the first SIGNATURE_CAP failures: the count is a floor, and gateVerdict's reason says so.
  const new_sigs = [...(obs.sigs ?? [])];
  return { verdict: "failed", reason: `new failures: ${new_sigs.length}`, new_sigs, observation_class };
}

// ---- non-run: did the check run a test, or could it not run?
// A check that "fails" because it could not run proves nothing, and one that exits 0 without having run a test
// passes nothing: in one build "the check fails on base" only ever meant "the test file does not exist yet". The
// non-run cases are listed here, by what the runner printed; exit codes and timeouts are judged by the caller.
//   no test files   the runner found no file to run (wrong path, wrong glob, the file was never written)
//   zero tests      the runner ran and collected or executed no test
//   missing script  the package script, make target or task the check calls does not exist
//   runner missing  the runner, the interpreter's module or the script file itself was not found
// An import or collection ERROR is not in the list on purpose (pytest "collected 0 items / 1 error", rspec
// "0 examples, 0 failures, 1 error occurred outside of examples"): that is a missing module, a failing run.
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
// A line that names or reports one test (a TAP result, a node:test subtest or spec mark, a mocha or jest mark, a
// PASS:/FAIL: scenario line): its text is the test's title, which may quote any runner phrase. Never read as a runner message.
const TEST_TITLE_LINE = /^\s*(?:(?:not )?ok \d+ - |# Subtest: |[✔✖✓✕×] |(?:PASS|FAIL): )/;
export const outsideTestTitles = (text) => String(text ?? "").split("\n").filter((l) => !TEST_TITLE_LINE.test(l)).join("\n");
// The runner's own count says at least one test ran (node:test, TAP, pytest, mocha, jest, go, the tracker's "N passed, M failed").
const RAN_COUNT = [
  /^(?:#|ℹ) (?:tests|pass|fail) [1-9]/m,
  /^1\.\.[1-9]/m,
  /\b[1-9]\d* (?:passed|failed|passing|failing)\b/,
  /^Tests:.*\b[1-9]\d* (?:passed|failed)\b/m,
  GO_RAN,
];
export const ranTests = (text) => RAN_COUNT.some((re) => re.test(String(text ?? "")));
// The no-test-files and zero-tests cases: a phrase of theirs next to a count of tests that ran is a test's own output
// (a fixture, a title), not the runner's verdict.
const NO_TESTS_CASES = new Set(NON_RUN.slice(0, NON_RUN.findIndex(([why]) => why === "missing package script")).map(([why]) => why));
// The first non-run case the log shows, as a short reason, or null when none does. Pure (text in, reason out).
export function nonRunReason(logText) {
  const full = String(logText ?? "").replace(ANSI, "");
  const text = outsideTestTitles(full);
  const ran = ranTests(full);
  for (const [why, re, unless] of NON_RUN) {
    if (ran && NO_TESTS_CASES.has(why)) continue;
    const m = text.match(re);
    if (m && !(unless && unless.test(text))) return `${why} ("${m[0].trim().split("\n")[0].slice(0, 120)}")`;
  }
  // mocha prints "0 passing" both when nothing ran and when every test failed; only the former is a non-run
  if (/\b0 passing\b/.test(text) && !/\b\d+ failing\b/.test(text)) return 'zero tests ran ("0 passing")';
  return null;
}

const RUNNER_OR_SCRIPT_MISSING = NON_RUN.slice(NON_RUN.findIndex(([why]) => why === "missing package script"));
/** The missing-script or missing-runner case the log shows, in nonRunReason's format, or null. Unlike nonRunReason it is
 *  not shadowed by an earlier no-tests phrase in the same log. Pure (text in, reason out). */
export function runnerOrScriptMissingReason(logText) {
  const text = outsideTestTitles(String(logText ?? "").replace(ANSI, ""));
  for (const [why, re, unless] of RUNNER_OR_SCRIPT_MISSING) {
    const m = text.match(re);
    if (m && !(unless && unless.test(text))) return `${why} ("${m[0].trim().split("\n")[0].slice(0, 120)}")`;
  }
  return null;
}

/** Every non-run case the log shows, by category (nonRunReason's reason without its quote), whatever test counts it also
 *  prints: a missing test file next to a count of tests that ran is still a missing test file. Pure (text in, list out). */
export function nonRunCategories(logText) {
  const text = outsideTestTitles(String(logText ?? "").replace(ANSI, ""));
  return [...new Set(NON_RUN.filter(([, re, unless]) => re.test(text) && !(unless && unless.test(text))).map(([why]) => why))];
}

// A check that exits 0 without having run a test (jest --passWithNoTests, a runner configured to skip the tests)
// passes nothing. Returns the non-run reason for such a row, else null.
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


export function signatureDelta(baseline, current) {
  const remaining = new Map();
  for (const sig of baseline) remaining.set(sig, (remaining.get(sig) ?? 0) + 1);
  return current.filter((sig) => { const n = remaining.get(sig) ?? 0; if (n) { remaining.set(sig, n - 1); return false; } return true; });
}

export function failureEvidence(log, preReadText = undefined) {
  let text = preReadText;
  if (text === undefined) {
    try { const stat = fs.statSync(log); if (stat.size > MAX_LOG_READ_BYTES) return { complete: false, truncated: true, sigs: [] }; text = fs.readFileSync(log, "utf8"); }
    catch { return { complete: false, truncated: false, sigs: [] }; }
  } else if (Buffer.byteLength(text) > MAX_LOG_READ_BYTES) {
    return { complete: false, truncated: true, sigs: [] };
  }
  let failingCount = 0;
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    if (FAILURE_LINE.test(stripAnsi(raw))) failingCount++;
  }
  let structuredFailures = 0;
  if (startsWithBrace(text)) {
    try { const report = JSON.parse(text); structuredFailures = Math.max(report.numFailedTests ?? 0, (report.testResults ?? []).reduce((n, suite) => n + (suite.assertionResults ?? []).filter((t) => t.status === "failed").length, 0)); } catch {}
  }
  const all = signaturesOfText(text).sigs;
  const truncated = structuredFailures > 200 || failingCount > 200 || all.length > 200 || DIFF_MARKER.test(text);
  return { complete: !truncated && failingCount > 0, truncated, infrastructure_failure: infrastructureFailure(text), sigs: all.slice(0, 200) };
}

// Git absence, read from what Git itself printed and never from the exit status alone: a pipeline or `|| true` can hide
// git's exit, and a run can report test failures beside it. Git words its repository-absence warnings and fatal errors as
// `warning: Not a git repository` and `fatal: not a git repository`, so the match ignores case. A shell that cannot find
// the git binary says so in its own words; exit 127 counts only when the command named git.
//   -> true when the run needed git and git had no repository, history or binary
const GIT_REPOSITORY_ABSENT = /^\s*(?:warning|fatal|error): not a git repository\b/im;
const GIT_BINARY_ABSENT = /^(?:\S+:\s+)*(?:line \d+:\s+)?['"]?git['"]?: (?:command )?not found|^(?:\S+:\s+)*['"]git['"]: No such file or directory|exec: "git": executable file not found/im;
const GIT_FATAL = /^\s*fatal: \S/im;
const NAMES_GIT = /(?:^|[\s/;&|(`$])git(?:\s|$)/;
export function gitAbsent({ exit = null, text = "", argv = [] } = {}) {
  const said = String(text ?? "");
  if (GIT_REPOSITORY_ABSENT.test(said) || GIT_BINARY_ABSENT.test(said)) return true;
  const command = (Array.isArray(argv) ? argv : [argv]).join(" ");
  if (!NAMES_GIT.test(command)) return false;
  return GIT_FATAL.test(said) || exit === 127;
}
export const GIT_ABSENT_REASON = "needs repository history: read the tracker-supplied changed-file list";

export function infrastructureFailure(text) {
  // a test's title quoting an infrastructure message is not one
  text = outsideTestTitles(String(text ?? "").replace(ANSI, ""));
  return /cannot connect to (?:the )?docker|docker daemon.*(?:not running|unavailable)|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network is unreachable|no space left on device|missing script:|command not found|ERR_PNPM_NO_SCRIPT|Could not open input file:/i.test(text)
    || RUNTIME_CANNOT_START.test(text);
}

// The command's runtime refused to start it before any test ran: the wrong language version on this machine, an interpreter
// that is missing or of another architecture (a host PHP 7.4 running a PHPUnit that needs 8.4, artist-studio 4K build).
export const RUNTIME_CANNOT_START = /This version of \S+ requires (?:PHP|Python|Node(?:\.js)?|Ruby|Java) [<>=~^]|Composer detected issues in your platform|Your Composer dependencies require a PHP version|requires (?:PHP|Python|Node(?:\.js)?|Ruby) (?:version )?[<>=~^]=?\s*\d[^\n]*(?:you are running|current version|found|is installed)|The engine "node" is incompatible|bad interpreter: |exec format error/i;

const TOOLCHAIN_CACHE_MAX = 64;
const toolchainCache = new Map();
// What a receipt reads that can change between two calls: the worktree's dependency files (by name, and the tracked
// ones from `git ls-files`), their install receipts, the tools on PATH and the setup commands. A repeat call with
// the same inputs returns the earlier receipt; a call after any of them changed (a check that ran `npm ci`, a
// `git add` of a lockfile) reads everything again. File inputs are compared by size, mtime, ctime and inode, all to
// the nanosecond; the tracked list by the stat of the index file it was listed from. Without a readable index
// (or with GIT_DIR, GIT_INDEX_FILE or GIT_WORK_TREE set) nothing is remembered.
// (the loop header below is pinned verbatim by test/no-rust-dependency.test.mjs)
function rootFingerprintNames() {
  const names = [];
  for (const name of ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "Cargo.lock", "go.sum", "uv.lock", "poetry.lock", "requirements.txt", ".tool-versions", ".node-version", "package.json"]) {
    names.push(name);
  }
  return names;
}
const ROOT_FINGERPRINT_NAMES = rootFingerprintNames();
// (the metadata probe line below is pinned verbatim by test/no-rust-dependency.test.mjs)
const RECEIPT_TOOLS = (() => {
  const tools = [["node", ["--version"]], ["npm", ["--version"]], ["python3", ["--version"]], ["go", ["version"]], ["rustc", ["--version"]]];
  return tools;
})();
const toolIdentities = (pathEnv) => RECEIPT_TOOLS.map(([tool]) => {
  for (const dir of String(pathEnv ?? "").split(path.delimiter)) {
    try { const file = fs.realpathSync(path.join(dir, tool)); const stat = fs.statSync(file); return [tool, file, stat.size, stat.mtimeMs]; } catch {}
  }
  return [tool, null];
});
const RECEIPT_MEMO_MAX = 64;
const receiptMemo = new Map();
const trackedMemo = new Map();
const indexPathMemo = new Map();
export const receiptStats = { computed: 0, reused: 0, listed: 0 };
const statSig = (file) => {
  try {
    const st = fs.statSync(file, { bigint: true });
    return `${st.size}:${st.mtimeNs}:${st.ctimeNs}:${st.ino}:${st.dev}`;
  } catch { return "-"; }
};
function indexSignature(cwd) {
  if (process.env.GIT_DIR || process.env.GIT_INDEX_FILE || process.env.GIT_WORK_TREE) return null;
  let file = indexPathMemo.get(cwd);
  if (file === undefined) {
    const r = spawnSync("git", ["rev-parse", "--git-path", "index"], { cwd, encoding: "utf8", timeout: 5000 });
    file = r.status === 0 && r.stdout.trim() ? path.resolve(cwd, r.stdout.trim()) : null;
    if (indexPathMemo.size >= RECEIPT_MEMO_MAX) indexPathMemo.delete(indexPathMemo.keys().next().value);
    indexPathMemo.set(cwd, file);
  }
  if (!file) return null;
  const sig = statSig(file);
  return sig === "-" ? null : sig;
}
function trackedFiles(cwd) {
  const index = indexSignature(cwd);
  const known = index && trackedMemo.get(cwd);
  if (known && known.index === index) return known.tracked;
  receiptStats.listed++;
  const tracked = spawnSync("git", ["ls-files", "-z"], { cwd, encoding: "utf8", timeout: 5000, maxBuffer: 2 * 1024 * 1024 });
  if (index && tracked.status === 0) {
    if (trackedMemo.size >= RECEIPT_MEMO_MAX) trackedMemo.delete(trackedMemo.keys().next().value);
    trackedMemo.set(cwd, { index, tracked });
  }
  return tracked;
}
export function environmentReceipt(cwd, pathEnv = process.env.PATH, setupCommands = []) {
  const tracked = trackedFiles(cwd);
  const dependencyFiles = (tracked.status === 0 ? tracked.stdout.split("\0") : []).filter((f) => /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|go\.sum|uv\.lock|poetry\.lock|requirements\.txt)$/.test(f));
  let memoKey = null;
  if (tracked.status === 0) {
    const watched = [...ROOT_FINGERPRINT_NAMES, ...dependencyFiles.slice(0, 512).flatMap((f) => (path.basename(f) === "package.json" ? [f, path.join(path.dirname(f), "node_modules/.package-lock.json")] : [f]))];
    memoKey = JSON.stringify([cwd, pathEnv, setupCommands, toolIdentities(pathEnv), dependencyFiles.length, watched.map((f) => [f, statSig(path.join(cwd, f))])]);
    const known = receiptMemo.get(memoKey);
    if (known) {
      receiptStats.reused++;
      return structuredClone(known);
    }
  }
  const value = computeEnvironmentReceipt(cwd, pathEnv, setupCommands, tracked, dependencyFiles);
  if (memoKey) {
    if (receiptMemo.size >= RECEIPT_MEMO_MAX) receiptMemo.delete(receiptMemo.keys().next().value);
    receiptMemo.set(memoKey, structuredClone(value));
  }
  return value;
}
function computeEnvironmentReceipt(cwd, pathEnv, setupCommands, tracked, dependencyFiles) {
  receiptStats.computed++;
  const fingerprints = {};
  for (const name of ROOT_FINGERPRINT_NAMES) {
    try { fingerprints[name] = crypto.createHash("sha256").update(fs.readFileSync(path.join(cwd, name))).digest("hex"); } catch {}
  }
  // Include tracked dependency manifests in nested projects and the installation receipts beside them.
  for (const file of dependencyFiles.slice(0, 512)) {
    try { fingerprints[file] = crypto.createHash("sha256").update(fs.readFileSync(path.join(cwd, file))).digest("hex"); } catch { fingerprints[file] = null; }
    if (path.basename(file) === "package.json") {
      const installed = path.join(path.dirname(file), "node_modules/.package-lock.json");
      try { fingerprints[installed] = crypto.createHash("sha256").update(fs.readFileSync(path.join(cwd, installed))).digest("hex"); } catch { fingerprints[installed] = null; }
    }
  }
  fingerprints.traversal_complete = tracked.status === 0 && dependencyFiles.length <= 512;
  const tools = RECEIPT_TOOLS;
  const identities = toolIdentities(pathEnv);
  const key = JSON.stringify([pathEnv, identities]);
  let toolchain = toolchainCache.get(key);
  if (!toolchain) {
    toolchain = {};
    for (let i = 0; i < tools.length; i++) {
      const [tool, args] = tools[i];
      if (identities[i][1] === null) { toolchain[tool] = null; continue; }
      const r = spawnSync(tool, args, { cwd, env: { ...process.env, PATH: pathEnv }, encoding: "utf8", timeout: 5000 });
      toolchain[tool] = r.status === 0 ? r.stdout.trim() : null;
    }
    if (toolchainCache.size >= TOOLCHAIN_CACHE_MAX) toolchainCache.delete(toolchainCache.keys().next().value);
    toolchainCache.set(key, toolchain);
  }
  const value = { toolchain, executables: identities, dependencies: fingerprints, path_env: pathEnv, setup_commands: setupCommands };
  // The fingerprint delta compares (spec D21): toolchain versions, executables, PATH and setup commands, never tracked
  // dependency files (lockfiles, manifests and the install receipts beside them), which are source. The toolchain
  // version files stay in it.
  const versionFiles = Object.fromEntries([".tool-versions", ".node-version"].filter((n) => Object.hasOwn(fingerprints, n)).map((n) => [n, fingerprints[n]]));
  const toolchainValue = { toolchain, executables: identities, version_files: versionFiles, path_env: pathEnv, setup_commands: setupCommands };
  return { ...value, fingerprint: crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex"), toolchain_fingerprint: crypto.createHash("sha256").update(JSON.stringify(toolchainValue)).digest("hex") };
}

// A test runner named as a word of a command (wrappers such as env, npx --no-install or pnpm dlx included), except in a
// command segment whose program only inspects files or text (test -f vitest.config.ts, grep -q 'go test' README.md).
const RUNNER_WORD = /(?:^|[\s(\/])(?:pytest|vitest|jest|mocha|playwright|phpunit|rspec)(?=\s|$|[;&|)])|\bpython3?\s+-m\s+(?:pytest|unittest)\b|\b(?:cargo|go|dotnet|bun|deno|npm|pnpm|yarn)\s+(?:run\s+)?test\b|\bnode\s+--test\b/;
export const INSPECT_ONLY = new Set(["test", "[", "[[", "grep", "egrep", "fgrep", "rg", "cat", "ls", "find", "echo", "printf", "head", "tail", "wc", "sed", "awk", "jq", "stat", "diff", "cmp", "file", "cd", "true", "false", "!"]);

// ---- the shell parser
// The one place a command line is read. Everything that asks what a command passes to its program (which simple commands it
// holds, what each program is, which words are operands) reads the result of `shellCommands`, which is the syntax tree of a
// real shell parser (the vendored `sh-syntax`, a WebAssembly build of the mvdan/sh parser behind shfmt), not a hand-written
// lexer. In the tree a redirection and its target, an assignment, another simple command of the row (after `&&`, `||`, `;`,
// `|`, a newline, in a subshell or a control structure) and the content of a substitution are nodes of their own, so none of
// them can be mistaken for an operand of a `node --test` command, however the command spells them.
// The package's synchronous entry is loaded once, here, when this module loads: `checkResult` stays synchronous and reads no
// file to parse. It is looked up beside this file first (server/node_modules, where the tracker keeps its dependencies).
const shellSyntaxModule = (() => {
  for (const from of [new URL("../server/package.json", import.meta.url), import.meta.url]) {
    try { return createRequire(from)("sh-syntax/sync"); } catch {}
  }
  return null; // not installed: every command is then unparsed (see shellCommands)
})();
const getShellSyntax = () => shellSyntaxModule;
// The text of a word after quote removal, and whether it holds an unquoted expansion (`$x`, `$(..)`, backticks, `$((..))`,
// `<(..)`, an extended glob): the shell may split such a word into several or expand it to anything, so what it names is unknown.
function shellWord(word, raw) {
  // `tail`: the literal text after the word's last expansion. When it holds a "/", the word's basename is spelled in the command
  // (`"$ROOT/test/a.test.mjs"`) although the directory is only known when the command runs.
  let value = "", split = false, expanded = false, tail = "";
  const literal = (text) => { value += text; tail += text; };
  const opaque = (text) => { value += text; tail = ""; expanded = true; };
  for (const part of word.parts) {
    if (part.type === "Lit") literal(part.value.replace(/\\(\n|[\s\S])/g, (m, c) => (c === "\n" ? "" : c)));
    else if (part.type === "SglQuoted") literal(part.value);
    else if (part.type === "DblQuoted") {
      for (const inner of part.parts) {
        if (inner.type === "Lit") literal(inner.value.replace(/\\([$`"\\\n])/g, (m, c) => (c === "\n" ? "" : c)));
        else opaque(raw(inner)); // one word, but this part of its text is only known when the command runs
      }
    } else { opaque(raw(part)); split = true; }
  }
  return { value, split, expanded, basename: !expanded ? null : !split && tail.includes("/") ? tail.slice(tail.lastIndexOf("/") + 1) : "" };
}
// The simple commands of a command line, in the order the parser meets them (those inside a substitution, a subshell or a
// control structure included), as [{ raw, operands }]. `raw` is the command's own text; `operands` are its argument words after
// quote removal, as { value, split }: no redirection, no redirection target, no assignment, no comment, no here-document body.
// A command line the parser cannot read (a syntax error, a construct of another shell, a nesting too deep, or the package
// missing) comes back as one command holding the whole text, with `unparsed` set on the list: what it passes to its program is
// then unknown, and a caller that decides whether a test ran must take the answer that can only refuse (see nodeTestFileNames).
function shellInputOverBudget(src) {
  if (Buffer.byteLength(src) > 16_384) return true;
  // Count structural tokens before the synchronous parser. Literal tokens also use this budget.
  return (src.match(/[({`]/g)?.length ?? 0) > 512;
}

function shellCommands(cmd) {
  const src = String(cmd ?? "");
  try {
    if (shellInputOverBudget(src)) return Object.assign([], { unparsed: true, limited: true });
    const shellSyntax = getShellSyntax();
    if (!shellSyntax) throw new Error("no shell parser");
    const bytes = Buffer.from(src, "utf8"); // the parser's offsets count bytes
    const raw = (node) => bytes.subarray(node.start, node.end).toString("utf8");
    const commands = [];
    shellSyntax.walk(shellSyntax.parse(src), (node) => {
      if (node?.type === "BinaryCmd" && [shellSyntax.BinCmdOperator.Pipe, shellSyntax.BinCmdOperator.PipeAll].includes(node.op)) {
        commands.pipeline = true;
      }
      if (node?.type === "CallExpr" && node.args?.length) commands.push({ raw: raw(node), operands: node.args.map((word) => shellWord(word, raw)) });
      return true;
    });
    return commands;
  } catch {
    return Object.assign([{ raw: src, operands: src.split(/\s+/).filter(Boolean).map((value) => ({ value, split: true })) }], { unparsed: true });
  }
}
// The first simple command of a command line as the shell parser reads it: the first CallExpr of the top-level statement
// list in parse order, never one inside a substitution (`$(..)`, backticks, `<(..)`, `${..}`, `$((..))`). Its words are its
// args (assignments, redirections and their targets, comments, `!` and here-document bodies are not args), each as
// { value, literal } (value after quote removal): `literal` when the word is one unquoted, unescaped literal with no glob character (`*?[{`), so its
// value is exactly the text the program receives. Returns null when the parser cannot read the line (see shellCommands).
const SUBSTITUTION_NODES = new Set(["CmdSubst", "ProcSubst", "ParamExp", "ArithmExp"]);
export function firstSimpleCommand(cmd) {
  const src = String(cmd ?? "");
  if (shellInputOverBudget(src)) return null;
  const shellSyntax = getShellSyntax();
  if (!shellSyntax) return null;
  let tree;
  try { tree = shellSyntax.parse(src); } catch { return null; }
  let first = null;
  shellSyntax.walk(tree, (node) => {
    if (first || SUBSTITUTION_NODES.has(node?.type)) return false;
    if (node?.type === "CallExpr") { first = node; return false; }
    return true;
  });
  if (!first) return { words: [] };
  const bytes = Buffer.from(src, "utf8"); // the parser's offsets count bytes
  const raw = (node) => bytes.subarray(node.start, node.end).toString("utf8");
  return {
    words: (first.args ?? []).map((word) => {
      const parts = word.parts ?? [];
      const lit = parts.map((part) => (part.type === "Lit" ? part.value : "")).join("");
      const literal = parts.length > 0 && parts.every((part) => part.type === "Lit") && !/[\\*?[{]/.test(lit);
      return { value: shellWord(word, raw).value, literal }; // value after quote removal; a literal word's value is its text
    }),
  };
}
export function hasShellPipeline(cmd) {
  if (!cmd.includes("|")) return false;
  const commands = shellCommands(cmd);
  return commands.pipeline === true || commands.unparsed === true;
}

// The program a simple command runs: its first operand that is no VAR=value assignment.
const programWord = (command) => command.operands.find((w) => !/^\w+=/.test(w.value))?.value ?? "";
// The command string of a shell argv run with -c: the first operand after its options, where -o/+o/-O/+O (alone or ending a
// cluster such as -euo) and --rcfile/--init-file each take the next word as their argument.
const SHELL_LONG_OPTIONS_WITH_ARGUMENT = new Set(["--rcfile", "--init-file"]);
function shellCScript(argv) {
  let command = false;
  for (let i = 1; i < argv.length; i++) {
    const word = argv[i];
    if (word === "--" || word === "-") return command ? argv[i + 1] : undefined;
    if (word.startsWith("--")) {
      if (SHELL_LONG_OPTIONS_WITH_ARGUMENT.has(word)) i++;
      continue;
    }
    if (!/^[-+][A-Za-z]+$/.test(word)) return command ? word : undefined;
    if (word.startsWith("-") && word.includes("c")) command = true;
    i += word.slice(1).replace(/[^oO]/g, "").length;
  }
  return undefined;
}
const REPO_ROOT = ".";
const UNKNOWN_FOLDER = null;
const MAX_FOLDER_STEPS = 1 << 19;
const EXPANSION = "\0";
const SCRIPT_TEXT = /[\s"'`;&|()<>]|\\[abefnrtv]/;
const PASSES_ON_ITS_ARGUMENTS = new Set(["command", "builtin", "env"]);
const PRINTS_ITS_ARGUMENTS = new Set(["echo", "printf"]);
const READS_INPUT_AS_DATA = new Set(["node", "cat", "grep", "head", "tail", "wc", "jq", "diff", "cmp"]);
const MOVES_SHELL = new Set(["pushd", "popd", "chdir", "eval", ".", "source", "command", "builtin"]);
const TEST_RUNNER = /^(?:(?:npx(?: --no-install| --yes| -y)?|bunx|(?:pnpm|yarn) exec|(?:uv|poetry|pipenv|pdm) run) )?(?:(?:python[\d.]* -m )?(?:pytest|py\.test)|vitest|jest|node(?: --test)?)(?= |$)/;
const TEST_RUNNER_MAX_WORDS = 5;
const RUNNER_FLAG_WITHOUT_VALUE = /^(?:-[qsvx]+|--(?:run|quiet|verbose)?)$/;
const LOOPS = new Set(["WhileClause", "ForClause", "RepeatClause"]);
const PARTS_WITH_UNKNOWN_FOLDER = new Set(["CmdSubst", "ProcSubst", "ParamExp"]);
const scriptPieces = (text) => text.replace(/\\\n?/g, "").split(/[\s"'`;&|()<>=]+/).filter(Boolean);
const SELECTOR_START = /:(?=:|\d+(?::\d+)?$)/g;
const selectorStarts = (text) => Array.from(text.matchAll(SELECTOR_START), ({ index }) => index);
const WORKSPACE_ROOT = "$SPEC_RALPH_WS";
const WORKSPACE_ROOT_USE = /\$SPEC_RALPH_WS\b|\$\{SPEC_RALPH_WS\}/g;
const REPO_EXIT = /SPEC_RALPH_WS|(?<!\.)\.\.(?![\w.])/;
const PLAIN_PATH = /^(?!-)(?![^]*[^/\s.]\.\.\/)(?:\$SPEC_RALPH_WS(?![^/]))?[^$:,=*?[{~"'`\\;&|()<>]*(?::\d+(?::\d+)?|::[^$/]*)?$/;
const OPTION_NAME = /^[\w-]+=/;
const OPTION_WITHOUT_VALUE = /^--[\w-]*$/;
const withoutQuoting = (text) => text.replace(/\\\n?|["']/g, "");
const withoutEndSlash = (folder) => folder.replace(/(?<=.)\/$/, "");
const isOutside = (folder) => folder === ".." || folder.startsWith("../");
const foldersHolding = (file) => {
  const folders = [REPO_ROOT];
  for (let end = file.indexOf("/"); end !== -1; end = file.indexOf("/", end + 1)) folders.push(file.slice(0, end));
  return folders;
};
const pathReadings = (text) => [text, ...selectorStarts(text).map((end) => text.slice(0, end))];
// `printf` and `$'..'` turn an escape such as \n into whitespace, so the text is also read with those escapes as spaces.
function scriptNames(text, name) {
  const wanted = scriptPieces(name);
  return [text, text.replace(/\\[abefnrtv]/g, " ")].some((reading) => {
    const pieces = scriptPieces(reading);
    const isPiece = (piece, wantedPiece) => piece === wantedPiece || piece.endsWith(`/${wantedPiece}`);
    return pieces.some((_, start) => wanted.every((wantedPiece, i) => {
      const piece = pieces[start + i] ?? "";
      const readings = i === wanted.length - 1 ? pathReadings(piece) : [piece];
      return readings.some((reading) => isPiece(reading, wantedPiece));
    }));
  });
}

// Whether the command line `cmd`, run at the repo root, names `file` (a repo-relative path) from any folder the shell can be
// in at that point. Where that folder cannot be worked out, or the line cannot be read, a path with the file's name counts.
// Text the line can run as a script counts by the file's name wherever it stands.
// A path may carry a test selector: `::` and anything after it, or `:line` or `:line:column` at its end.
// An operand of a known test runner that is such a path is never read as a script.
// A command that runs the file without naming it (a glob, a directory, a package script) is not found.
//
// `workspace` is for a build of several repos: { folder, repo }, both relative to the workspace root. The line then starts in
// `folder`, `file` is a path of `repo`, folders are followed up to the workspace root, and `$SPEC_RALPH_WS` is that root.
// A line that starts in another repo names the file only when its text, read without quoting, holds `SPEC_RALPH_WS` or a `..`
// path part. Any word with the file's name then counts, unless every part that can leave the repo is a plain path that leads
// neither to the file nor to a folder that holds it.
export function commandRunsFile(cmd, file, workspace) {
  const src = String(cmd ?? "");
  const readings = workspace ? [src, withoutQuoting(src)] : [src];
  const place = workspace ? {
    folder: path.posix.normalize(workspace.folder),
    repo: path.posix.normalize(workspace.repo),
    rootIsKnown: readings.at(-1).split("SPEC_RALPH_WS").length === src.split(WORKSPACE_ROOT_USE).length,
  } : null;
  const inRepo = path.posix.normalize(String(file ?? ""));
  const wanted = place ? path.posix.join(place.repo, inRepo) : inRepo;
  const name = lastSegment(wanted);
  if (place && isOutside(path.posix.relative(place.folder, place.repo)) && !readings.some((text) => REPO_EXIT.test(text))) return false;
  const nameStands = () => readings.some((text) => scriptNames(text, name));
  const syntax = getShellSyntax();
  if (!syntax || shellInputOverBudget(src)) return nameStands();
  try {
    const { named, mayReachFile } = treeNamesFile(syntax, src, wanted, name, place);
    return named || (mayReachFile && nameStands());
  } catch {
    return nameStands();
  }
}

function treeNamesFile(syntax, src, wanted, name, place) {
  const { AndStmt, OrStmt, Pipe, PipeAll } = syntax.BinCmdOperator;
  const { RdrIn, DplIn, DplOut, Hdoc, DashHdoc, WordHdoc } = syntax.RedirOperator;
  const readsInput = new Set([RdrIn, DplIn, Hdoc, DashHdoc, WordHdoc]);
  const bytes = Buffer.from(src, "utf8"); // the parser's offsets count bytes
  const raw = (node) => bytes.subarray(node.start, node.end).toString("utf8");
  const tree = syntax.parse(src);
  const functionNames = new Set();
  syntax.walk(tree, (node) => {
    if (node.type === "FuncDecl") for (const lit of [node.name, ...node.names]) functionNames.add(lit?.value);
    return true;
  });

  let named = false;
  let folderSteps = 0;
  let moves = 0;
  let functionsMove = false;
  const storedPaths = new Set();
  const unknown = new Set([UNKNOWN_FOLDER]);

  const withinBudget = (count) => (folderSteps += count) <= MAX_FOLDER_STEPS;
  const isName = (text) => lastSegment(text) === name;
  const startsOutsideRepo = Boolean(place) && place.folder !== place.repo;
  const holders = foldersHolding(wanted);
  const holderNames = holders.slice(1).map(lastSegment);
  const namingPaths = new Set(), otherPaths = new Set();
  let mayReachFile = startsOutsideRepo && !place.rootIsKnown;
  const isFromRoot = (value) => Boolean(place?.rootIsKnown) && (value === WORKSPACE_ROOT || value.startsWith(`${WORKSPACE_ROOT}/`));
  const resolvePath = (folder, value) => {
    if (isFromRoot(value)) return withoutEndSlash(path.posix.join(REPO_ROOT, value.slice(WORKSPACE_ROOT.length)));
    return folder === UNKNOWN_FOLDER ? UNKNOWN_FOLDER : withoutEndSlash(path.posix.join(folder, value));
  };
  const isWanted = (resolved) => resolved === wanted || resolved === UNKNOWN_FOLDER || (Boolean(place) && isOutside(resolved));
  const isNamedFrom = (value, folders) => isName(value) && ((folders.has(UNKNOWN_FOLDER) && !isFromRoot(value)) || !withinBudget(folders.size)
    || [...folders].some((folder) => isWanted(resolvePath(folder, value))));
  const leadsFrom = (folder, value) => {
    const resolved = value.startsWith("/") ? UNKNOWN_FOLDER : resolvePath(folder, value);
    if (resolved === UNKNOWN_FOLDER) {
      const target = withoutEndSlash(path.posix.normalize(value));
      if (target.startsWith("/")) return holders.some((holder) => holder !== REPO_ROOT && target.endsWith(`/${holder}`));
      return REPO_EXIT.test(value) || (target !== REPO_ROOT && holders.some((holder) => `/${holder}`.endsWith(`/${target}`)));
    }
    if (resolved === folder) return false;
    otherPaths.add(resolved);
    return isOutside(resolved) || holders.includes(resolved);
  };
  const isOutsideRepo = (folder) => folder !== UNKNOWN_FOLDER && isOutside(path.posix.relative(place.repo, folder));
  const checkReach = (text, folders, literal = true) => {
    const value = text.replace(OPTION_WITHOUT_VALUE, "").replace(OPTION_NAME, "");
    if (!place || mayReachFile || value === "") return;
    const exits = REPO_EXIT.test(value);
    if (!(startsOutsideRepo || exits || [...folders].some(isOutsideRepo))) return;
    const isPlain = literal && PLAIN_PATH.test(value);
    const mayHoldFile = !literal || value.includes("$") || holderNames.some((holder) => value.includes(holder));
    mayReachFile = !withinBudget(folders.size) || [...folders].some((folder) => (isPlain ? leadsFrom(folder, value)
      : exits || (mayHoldFile && (folder === UNKNOWN_FOLDER || holders.includes(folder)))));
    if (isPlain && /\s/.test(value)) for (const piece of value.split(/\s+/)) checkReach(piece, folders);
  };
  const moveTo = (folders) => {
    moves++;
    for (const value of storedPaths) named ||= isNamedFrom(value, folders);
    return folders;
  };
  const unionFolders = (...sets) => {
    if (sets.every((set) => set === sets[0])) return sets[0];
    if (!withinBudget(sets.reduce((count, set) => count + set.size, 0))) return moveTo(unknown);
    return new Set(sets.flatMap((set) => [...set]));
  };
  const unmoved = (folders) => ({ succeeded: folders, failed: folders });
  const after = ({ succeeded, failed }) => unionFolders(succeeded, failed);

  const markedText = (word) => shellWord(word, (part) => (place?.rootIsKnown && raw(part).replace(WORKSPACE_ROOT_USE, "") === ""
    ? WORKSPACE_ROOT : EXPANSION)).value;
  const literalText = (text) => text.replaceAll(EXPANSION, "");
  const withOptionValue = (text) => [text, text.replace(OPTION_NAME, "")];
  const maskQuoted = (word) => word.parts.map((part) => (part.type === "Lit"
    ? part.value.replace(/\\(\n|[\s\S])/g, (_, c) => (c === "\n" ? "" : "_"))
    : "_".repeat(markedText({ parts: [part] }).length))).join("");
  const expandsPathname = (word, end) => {
    const unquoted = maskQuoted(word).slice(0, end);
    const startsWithTilde = word.parts[0]?.type === "Lit" && unquoted.startsWith("~");
    return startsWithTilde || /[*?]|\[.*\]/s.test(unquoted) || (unquoted.includes("{") && syntax.splitBraces(word).changed);
  };
  const hasAnsiEscape = (word) => word.parts.some((part) => part.type === "SglQuoted" && part.dollar && part.value.includes("\\"));
  const isLiteral = (word, end) => !markedText(word).slice(0, end).includes(EXPANSION) && !expandsPathname(word, end) && !hasAnsiEscape(word);

  const checkPath = (text, folders, expands = text.includes(EXPANSION)) => {
    const value = literalText(text);
    if (isName(value)) namingPaths.add(value);
    named ||= expands || value.startsWith("/") ? isName(value) : isNamedFrom(value, folders);
  };
  const checkScript = (text) => {
    named ||= scriptNames(text, name);
    if (scriptPieces(text).some((piece) => /^(?:cd|pushd|popd)$/.test(piece))) moveTo(unknown);
  };
  const checkData = (word, folders) => {
    for (const piece of scriptPieces(markedText(word))) for (const value of pathReadings(piece)) checkPath(value, folders);
  };
  const isSelectedPath = (word, text) => selectorStarts(text).some((end) => {
    const selected = text.slice(0, end);
    return isLiteral(word, end) && (isName(selected) || /[^/]\.\w+$/.test(selected));
  });
  const checkWord = (word, folders, { isPath = true, isPrinted = false, isTestOperand = false, isFollowed = false }) => {
    const text = markedText(word);
    const isScript = SCRIPT_TEXT.test(text) && !(isTestOperand && isSelectedPath(word, text));
    if (!isPrinted && isScript) checkScript(literalText(text));
    if (!isFollowed && (isPath || !(isPrinted || isLiteral(word)))) checkReach(text, folders, isLiteral(word));
    if (!isPath) return;
    for (const end of [text.length, ...selectorStarts(text)]) {
      const reading = text.slice(0, end);
      if (isLiteral(word, end)) for (const value of withOptionValue(reading)) checkPath(value, folders);
      else for (const value of [...withOptionValue(reading), ...reading.split(/[{},]/)]) checkPath(value, folders, true);
    }
  };
  const storePath = (word) => {
    if (!word) return;
    for (const value of withOptionValue(literalText(markedText(word))).flatMap(pathReadings).filter(isName)) {
      storedPaths.add(value);
      named ||= functionsMove;
    }
  };

  const describeCommand = (args) => {
    const words = args.map((word) => ({ value: literalText(markedText(word)), literal: isLiteral(word) }));
    const at = words.findIndex(({ value }) => !PASSES_ON_ITS_ARGUMENTS.has(value) && !/^(?!PATH=)\w+=/.test(value));
    const certain = at !== -1 && words.slice(0, at + 1).every(({ value, literal }) => literal && !functionNames.has(value));
    return { words, at, certain };
  };
  const testOperandCheck = ({ words, at, certain }) => {
    const start = words.slice(at, at + TEST_RUNNER_MAX_WORDS).map(({ value }) => value).join(" ");
    const runner = certain ? TEST_RUNNER.exec(start)?.[0].split(" ") : null;
    if (!runner) return () => false;
    const first = at + runner.length;
    const firstUnknown = words.findIndex(({ literal }) => !literal);
    const takesOneFile = runner.at(-1) === "node";
    return (i) => {
      if (i < first || (firstUnknown !== -1 && firstUnknown < i) || words[i].value.startsWith("-")) return false;
      if (i === first) return true;
      const previous = words[i - 1].value;
      return !takesOneFile && (!previous.startsWith("-") || RUNNER_FLAG_WITHOUT_VALUE.test(previous));
    };
  };
  const readsData = (cmd, outputIsUsed) => {
    if (outputIsUsed || cmd?.type !== "CallExpr" || !cmd.args.length) return false;
    const { words, at, certain } = describeCommand(cmd.args);
    return certain && at === 0 && READS_INPUT_AS_DATA.has(words[0].value);
  };
  const writesFile = ({ op, word }) => {
    if (readsInput.has(op)) return false;
    const target = markedText(word);
    return !(/^\/dev\/(?:null|stdout|stderr|tty)$/.test(target) || (op === DplOut && /^\d*-?$/.test(target)));
  };

  const foldersAfter = (node, from, { inThisShell = false, outputIsUsed = false, ...wordUse } = {}) => {
    let folders = from;
    syntax.walk(node, (child) => {
      if (child.type === "Stmt") {
        const result = runStatement(child, inThisShell ? folders : unknown, { outputIsUsed });
        if (inThisShell) folders = unionFolders(folders, after(result));
        return false;
      }
      if (PARTS_WITH_UNKNOWN_FOLDER.has(child.type) && child !== node) {
        foldersAfter(child, unknown, { outputIsUsed: true });
        return false;
      }
      if (child.type === "Assign") [child.value, ...(child.array?.elems ?? []).map((elem) => elem.value)].forEach(storePath);
      if (child.type === "WordIter") child.items.forEach(storePath);
      if (child.type === "Word") checkWord(child, folders, wordUse);
      return true;
    });
    return folders;
  };

  const checkRedirect = (redirect, from, inputIsData) => {
    const input = redirect.hdoc ?? (redirect.op === WordHdoc ? redirect.word : null);
    if (!input) {
      foldersAfter(redirect, from);
      return;
    }
    checkReach(redirect.hdoc ? raw(input) : markedText(input), from, Boolean(redirect.hdoc) || isLiteral(input));
    if (inputIsData) checkData(input, from);
    else checkScript(redirect.hdoc ? raw(input) : literalText(markedText(input)));
    foldersAfter(input, unknown, { isPath: false, isPrinted: true });
  };

  const followCd = (from, target) => {
    if (!withinBudget(from.size)) return unmoved(unknown);
    const succeeded = new Set(), failed = new Set();
    for (const folder of from) {
      const next = resolvePath(folder, target);
      const known = next !== UNKNOWN_FOLDER && !isOutside(next);
      succeeded.add(known ? next : UNKNOWN_FOLDER);
      failed.add(known ? folder : UNKNOWN_FOLDER);
    }
    return { succeeded, failed };
  };
  const canFollowCd = ([program, ...operands], atTopOfLine) => atTopOfLine && program.literal && program.value === "cd"
    && operands.length === 1 && operands[0].literal && !/^[-/]/.test(operands[0].value);
  const moveShell = ([program, ...operands], from, atTopOfLine) => {
    if (!program.literal || MOVES_SHELL.has(program.value)) return unmoved(unknown);
    if (program.value === "exit" && atTopOfLine) return unmoved(new Set());
    if (program.value !== "cd") return null;
    return canFollowCd([program, ...operands], atTopOfLine) ? followCd(from, operands[0].value) : unmoved(unknown);
  };

  const runSimpleCommand = ({ assigns, args }, from, { atTopOfLine, outputIsUsed }) => {
    for (const assign of assigns ?? []) foldersAfter(assign, from);
    if (!args?.length) return unmoved(from);
    const command = describeCommand(args);
    const { words, at, certain } = command;
    const isTestOperand = testOperandCheck(command);
    const program = words[at]?.value;
    const storesOutput = program === "printf" && words[at + 1]?.value.startsWith("-v");
    const prints = certain && !outputIsUsed && !storesOutput && PRINTS_ITS_ARGUMENTS.has(program);
    if (program === "eval") checkScript(words.slice(at + 1).map(({ value }) => value).join(" "));
    const isFollowed = canFollowCd(words, atTopOfLine);
    args.forEach((word, i) => {
      if (/^\w+=/.test(words[i].value)) storePath(word);
      const isPath = i > 0 || words[0].value.includes("/");
      foldersAfter(word, from, { isPath, isPrinted: prints && i > at, isTestOperand: isTestOperand(i), isFollowed });
    });
    const moved = moveShell(words, from, atTopOfLine);
    if (moved) moveTo(moved.succeeded);
    return moved ?? unmoved(from);
  };

  const runStatement = (stmt, from, { atTopOfLine = false, outputIsUsed = false }) => {
    if (from.size === 0) return unmoved(from);
    const { cmd } = stmt;
    atTopOfLine &&= !(stmt.background || stmt.coprocess || stmt.disown || stmt.negated);
    outputIsUsed ||= stmt.coprocess || cmd?.type === "CoprocClause" || stmt.redirs.some(writesFile);
    const inputIsData = readsData(cmd, outputIsUsed);
    for (const redirect of stmt.redirs) checkRedirect(redirect, from, inputIsData);
    if (!cmd) return unmoved(from);
    if (cmd.type === "CallExpr") return runSimpleCommand(cmd, from, { atTopOfLine, outputIsUsed });
    if (cmd.type === "BinaryCmd" && (cmd.op === AndStmt || cmd.op === OrStmt)) {
      const left = runStatement(cmd.x, from, { atTopOfLine, outputIsUsed });
      const right = runStatement(cmd.y, cmd.op === AndStmt ? left.succeeded : left.failed, { atTopOfLine, outputIsUsed });
      return cmd.op === AndStmt
        ? { succeeded: right.succeeded, failed: unionFolders(left.failed, right.failed) }
        : { succeeded: unionFolders(left.succeeded, right.succeeded), failed: right.failed };
    }
    if (cmd.type === "BinaryCmd" && (cmd.op === Pipe || cmd.op === PipeAll)) {
      const left = unionFolders(from, after(runStatement(cmd.x, from, { outputIsUsed: true })));
      return unmoved(unionFolders(left, after(runStatement(cmd.y, left, { outputIsUsed }))));
    }
    if (cmd.type === "Subshell") {
      foldersAfter(cmd, unknown, { outputIsUsed });
      return unmoved(from);
    }
    if (cmd.type === "FuncDecl") {
      const movesBefore = moves;
      if (!from.has(UNKNOWN_FOLDER)) foldersAfter(cmd, unknown, { outputIsUsed: true });
      functionsMove ||= moves > movesBefore;
      return unmoved(foldersAfter(cmd, from, { inThisShell: true, outputIsUsed: true }));
    }
    const once = foldersAfter(cmd, from, { inThisShell: true, outputIsUsed });
    const loopsBack = LOOPS.has(cmd.type) && [...once].some((folder) => !from.has(folder));
    return unmoved(loopsBack ? foldersAfter(cmd, once, { inThisShell: true, outputIsUsed }) : once);
  };

  let folders = new Set([place?.folder ?? REPO_ROOT]);
  for (const stmt of tree.stmts) folders = after(runStatement(stmt, folders, { atTopOfLine: true }));
  mayReachFile ||= Boolean(place) && (!withinBudget(otherPaths.size * namingPaths.size)
    || [...otherPaths].some((folder) => [...namingPaths].some((value) => isWanted(resolvePath(folder, value)))));
  return { named, mayReachFile };
}
// A receipt is static when every simple command its argv runs only inspects files or text: the program run directly, or each
// command of an `sh|bash|zsh|dash -c` script (substitution contents included), is in INSPECT_ONLY and no command names a
// test runner. A script the parser cannot read, a non-array or empty argv and a shell without a `-c` script are not static.
export function staticReceipt(argv) {
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((word) => typeof word === "string")) return false;
  const program = path.basename(argv[0]);
  if (!/^(?:ba|da|z)?sh$/.test(program)) return INSPECT_ONLY.has(program) && !RUNNER_WORD.test(argv.join(" "));
  const script = shellCScript(argv);
  if (typeof script !== "string" || RUNNER_WORD.test(script)) return false;
  const commands = shellCommands(script);
  if (commands.unparsed || commands.limited) return false;
  return commands.every((command) => {
    if (RUNNER_WORD.test(command.raw)) return false;
    const word = command.operands.find((w) => !/^\w+=/.test(w.value));
    if (!word) return true;
    return !word.expanded && INSPECT_ONLY.has(path.basename(word.value));
  });
}
// Lint, format and type-check tools: they report findings, never run tests.
export const STATIC_TOOLS = new Set(["pint", "phpstan", "psalm", "phpcs", "phpcbf", "php-cs-fixer", "rector", "eslint", "prettier",
  "tsc", "vue-tsc", "stylelint", "biome", "oxlint", "ruff", "black", "isort", "flake8", "mypy", "pyright", "pylint", "rubocop",
  "gofmt", "golangci-lint", "staticcheck", "shellcheck", "hadolint", "markdownlint", "yamllint", "actionlint"]);
// Words that only hand their arguments on to the program that does the work.
const PASS_THROUGH = new Set(["php", "node", "npx", "bunx", "python", "python3", "ruby", "bundle", "exec", "env", "uv", "poetry", "run"]);
// A wrapper script the parser cannot read (its path is a variable) runs `operands`: true when they name a static tool
// (past any pass-through word and option) and no test runner. RUNNER_WORD is tested on the whole command before this.
const wrapsStaticTool = (operands) => {
  const tool = operands.find(({ value }) => !value.startsWith("-") && !/^\w+=/.test(value) && !PASS_THROUGH.has(path.basename(value)));
  return Boolean(tool && !tool.expanded && STATIC_TOOLS.has(path.basename(tool.value)));
};
// Infer a test check without running a wrapper or trusting its exit status.
function mayRunTests(cmd, depth = 0) {
  if (depth >= 8) return true;
  const commands = shellCommands(cmd);
  if (commands.limited) return true;
  return commands.some((command) => {
    const program = path.basename(programWord(command));
    if (INSPECT_ONLY.has(program)) return false;
    const testScript = /(?:^|[-_.])tests?(?:[-_.]|$)/i;
    if (RUNNER_WORD.test(command.raw) || /^(?:g?make|just)$/.test(program) ||
        (program.endsWith(".sh") && testScript.test(program))) return true;
    if (!/^(?:ba|da|z|k)?sh$/.test(program)) return false;
    const flag = command.operands.findIndex(({ value }) => /^-[A-Za-z]*c[A-Za-z]*$/.test(value));
    if (flag === -1) {
      const at = command.operands.findIndex(({ value }, i) => i > 0 && !value.startsWith("-"));
      const script = at === -1 ? undefined : command.operands[at];
      if (!script) return true;
      if (script.expanded) return !wrapsStaticTool(command.operands.slice(at + 1));
      return testScript.test(path.basename(script.value));
    }
    const script = command.operands[flag + 1];
    return !script || script.expanded || mayRunTests(script.value, depth + 1);
  });
}
// `go test` without -json: "--- PASS/FAIL" lines with -v, else one "ok <pkg> <time>" / "FAIL <pkg>" line per package.
function goPlainCounts(text, cmd = "", strict = false, requireBodyCount = false) {
  // -list, -run '^$' and friends print an ok footer without running a test
  if (/\s-(?:test\.)?list\b|\s-(?:test\.)?run[= ]['"]?\^\$/.test(cmd)) return null;
  const pkgs = [...text.matchAll(/^(ok|FAIL)\s+\S+\s+(?:\d+(?:\.\d+)?s|\(cached\))(.*)$/gm)];
  // a package reported as (cached) replays an earlier result: no test ran on this invocation
  const verbose = [...text.matchAll(/^\s*--- (PASS|FAIL|SKIP): /gm)];
  if (verbose.length) {
    // the "--- PASS" lines of a package come before its "ok"/"FAIL" line: a cached package's results are replayed, not run
    let executed = 0, pending = 0;
    for (const m of text.matchAll(/^(?:\s*--- (PASS|FAIL|SKIP): |(?:ok|FAIL)\s+\S+\s+(?:\d+(?:\.\d+)?s|\(cached\))(.*)$)/gm)) {
      if (m[1]) { if (m[1] !== "SKIP") pending++; continue; }
      if (!(strict && /\(cached\)/.test(m[0]))) executed += pending;
      pending = 0;
    }
    return { executed: executed + pending, selected: verbose.length };
  }
  if (!pkgs.length) return null;
  // a merge row needs a test count the runner printed: a package footer alone says a package passed, not that a test ran
  if (requireBodyCount) return null;
  const ran = pkgs.filter((m) => !(strict && /\(cached\)/.test(m[0])) && !/no tests to run/.test(m[2])).length;
  return { executed: ran, selected: null };
}

// node --test reports a file in which --test-name-pattern matched no test as one passing entry named after the file
// ("✔ a.test.mjs (3ms)", TAP "ok 1 - a.test.mjs"): it counts in "tests"/"pass" but no test body ran.
// A top-level entry is a file entry when its basename (the part after the last "/") equals the basename of a file argument of
// a `node --test` command in the row: a title that merely looks like a path is a test, and a path with a space is still a file.
// Basenames are compared, not paths, because the path node prints and the one the command spells can differ in ways that
// cannot all be enumerated: the shell expands "~/x" before node sees it, "./x" versus an absolute path, symlinks. Matching
// on the basename errs toward treating an entry as a file entry, which can only refuse a run, never accept one that ran
// nothing. The command's file arguments are the non-flag arguments of its `node --test` segment.
const NODE_VALUE_FLAGS = new Set(["--test-name-pattern", "--test-skip-pattern", "--test-reporter", "--test-reporter-destination", "--test-concurrency", "--test-timeout", "--test-shard", "--test-isolation", "--import", "--require", "-r", "--env-file", "--experimental-test-coverage-include", "--test-coverage-include", "--test-coverage-exclude"]);
// The operands (after the program word) of every simple command of the row that is a `node --test` run (a chain runs several),
// as the lexer gives them: no redirection, no redirection target, no comment, each word whole.
function nodeTestInvocations(cmd) {
  const runs = [], commands = shellCommands(cmd);
  // an unparsed command line: what it passes to node is unknown, so the one "run" is marked and names nothing
  if (commands.unparsed) return /(?:^|[\s\/;&|(])node\s[^\n]*--test\b/.test(String(cmd ?? "")) ? Object.assign([[]], { unparsed: true }) : runs;
  for (const { operands } of commands) {
    // `node` followed by `--test` among a command's words is a run, whatever program stands before it (`env A=1 node --test`,
    // `c8 node --test`, any wrapper): an unknown wrapper must not hide a run, since that could credit a file that ran no
    // test. The one exception is a program that only prints or inspects its arguments (`echo node --test x`): it runs nothing.
    if (INSPECT_ONLY.has(operands[0]?.value)) continue;
    const at = operands.findIndex((w, i) => /(?:^|\/)node$/.test(w.value) && operands.slice(i + 1).some((x) => x.value === "--test"));
    if (at >= 0) runs.push(operands.slice(at + 1));
  }
  return runs;
}
// What a `node --test` command names, as { names, discovery }, or null when the command is no `node --test` run at all (the
// caller then falls back to the shape of the title). `names` holds the basenames of every operand that is not a flag, a flag's
// value or a glob (PD-6): with or without a test-file extension, a file, or a directory spelled with or without a trailing
// slash. Only an operand is a name: the lexer has already removed every redirection with its whole target word (`> result`,
// `0< result`, `0<$(printf a b)`, `2>err.log`), so a test whose title equals a word of one keeps its count. `discovery` says node finds files itself: an operand without a test-file extension
// (it may be a directory), a glob, or no operand at all (a bare `node --test`); a top-level entry with a test-file extension
// is then a file entry too. This classifier never consults the disk or the working directory: the command may have changed
// directory before the runner (`cd sub && node --test tests/`), so no path can be resolved or looked up reliably.
function nodeTestFileNames(cmd) {
  const runs = nodeTestInvocations(cmd);
  if (!runs.length) return null;
  const names = new Set();
  // An unparsed `node --test` command (a syntax error, another shell's syntax): its operands are unknown, so no entry can be
  // told from a file entry. `refuse` makes every top-level entry a file entry: the run is refused, never credited for a test
  // that may not have run. Discovery alone would not do: an extensionless file that registered no test would still count.
  if (runs.unparsed) return { names, discovery: true, refuse: true };
  let discovery = false;
  for (const args of runs) {
    let named = false, flagsDone = false;
    for (let i = 0; i < args.length; i++) {
      const w = args[i].value;
      if (!flagsDone && w === "--") { flagsDone = true; continue; }
      if (!flagsDone && w.startsWith("-")) { if (NODE_VALUE_FLAGS.has(w)) i++; continue; } // a flag and its value name nothing, substituted or not
      named = true;
      // an operand with an expansion (`$F`, `"$F"`, `$(..)`) names something only the running shell knows, so no entry can be
      // told from a file entry: refuse, as for an unparsed command. Discovery would still count an extensionless file.
      // The exception: a quoted word whose expansion ends before its last "/" spells its basename, and a basename is all a name is.
      if (args[i].expanded) {
        const base = args[i].basename;
        if (!base || /[*?[\]{}]/.test(base)) return { names, discovery: true, refuse: true };
        if (!FILE_SHAPE.test(base)) discovery = true;
        names.add(base);
        continue;
      }
      if (/[*?[\]{}]/.test(w)) { discovery = true; continue; } // a glob node expands itself: not a name
      if (!FILE_SHAPE.test(w)) discovery = true;
      const name = lastSegment(w.replace(/\/+$/, "") || w);
      if (name) names.add(name);
    }
    if (!named) discovery = true;
  }
  return { names, discovery };
}
// Whether any simple command of the row is a `node --test` run: only then is a file-named TAP entry a file entry.
const isNodeTestRun = (cmd) => nodeTestInvocations(cmd).length > 0;
const lastSegment = (p) => p.slice(p.lastIndexOf("/") + 1);
// When the command names no file, node discovers them: a top-level entry that ends in a test-file extension is a file entry,
// whatever characters precede it (a discovered path may contain spaces). A real test titled so is refused, which fails safe.
const FILE_SHAPE = /\.[cm]?[jt]sx?$/;
// Node's own report: the TAP header with the top-level "# tests"/"# pass" summary, or the spec reporter's "ℹ tests"/"ℹ pass"
// summary. It tells a Node test run whatever command produced it (`npm test`, `npm run x`, `npx ...` wrap `node --test`).
const isNodeReport = (text) => /^(?:#|ℹ) tests \d+\s*$/m.test(text) && /^(?:#|ℹ) pass \d+\s*$/m.test(text) && (/^TAP version \d+/m.test(text) || /^ℹ tests \d+\s*$/m.test(text));
// Whether a reproduction run that wrote no harness report must still be refused as a Node run. Whether a run is a Node test
// run is decided only by the harness's own evidence, never by its console text, which the code under test and any wrapper
// write and can fake or hide:
//   - the side report Node's test runner writes whenever it runs, wrappers (`npm test`, `sh -c`, make) included, since they
//     pass the environment on. The callers (classifyRun, reproVerdict) check it first: a run with a report is a Node run and
//     is classified from the report alone, whatever its console says.
//   - the command the attester recorded, read here: a `node --test` command, one that names a node binary and a `--test`
//     flag anywhere (inside a quoted `sh -c` script or a wrapper's argument too), or one that runs a test-file-shaped script
//     with node directly (`node x.test.mjs`: such a run loads the harness's reporter only late, see nodeRunsTestFile).
//     Such a run without a report is refused.
// A run whose command names none of these and that wrote no report is no Node run and takes the ordinary path (a wrapper
// that strips the environment so that Node writes no report is a known refuse-credit gap). Console text is never read here.
const NODE_CMD_BINARY = /(?:^|[\s'"/=(;&|])node(?:js)?(?:\.exe)?(?=$|[\s'";&|)])/;
const NODE_CMD_TEST_FLAG = /(?:^|[\s'"])--test(?=$|[\s'"=;&|)-])/;
const NODE_CMD_TEST_FILE = /[._-](?:test|spec)\.[cm]?[jt]sx?$/;
// Whether some simple command runs node with a test-file-shaped script (`node x.test.mjs`): the first operand after the node
// binary that is no flag (nor a flag's value). A test file named only as an argument of another script that node runs
// (`node runner.mjs a.test.mjs`, `node node_modules/.bin/jest a.test.js`) is not node's script, so it is no such run.
function nodeRunsTestFile(cmd) {
  const commands = shellCommands(cmd);
  if (commands.unparsed) return false;
  for (const { operands } of commands) {
    if (INSPECT_ONLY.has(operands[0]?.value)) continue;
    const at = operands.findIndex((w) => /(?:^|\/)node(?:js)?(?:\.exe)?$/.test(w.value));
    if (at < 0) continue;
    for (let i = at + 1; i < operands.length; i++) {
      const w = operands[i].value;
      if (w === "--") { i++; if (i < operands.length && NODE_CMD_TEST_FILE.test(operands[i].value)) return true; break; }
      if (w.startsWith("-")) { if (NODE_VALUE_FLAGS.has(w)) i++; continue; }
      if (NODE_CMD_TEST_FILE.test(w)) return true;
      break;
    }
  }
  return false;
}
// Node's refusal to start its test runner because the --test-reporter and --test-reporter-destination flags do not pair up:
// a reporter set inside a wrapper (an `npm test` script's own `--test-reporter=dot`) is invisible to the harness, so the
// flags it appends to NODE_OPTIONS for its report no longer pair and Node runs no test at all. Read only to refuse credit:
// a run that prints it is never credited, so output that imitates it only costs that run its own credit.
const NODE_REPORTER_REFUSAL = /--test-reporter\b[\s\S]{0,4000}?must match the number of specified '--test-reporter-destination'/;
export const nodeReporterRefusal = (text) => NODE_REPORTER_REFUSAL.test(String(text ?? "").replace(ANSI, ""))
  ? "Node refused the harness's report flags (a reporter set inside the command has no destination), so no test ran" : null;
export const isNodeRun = (cmd) => {
  const c = String(cmd ?? "");
  return isNodeTestRun(c) || (NODE_CMD_BINARY.test(c) && NODE_CMD_TEST_FLAG.test(c)) || nodeRunsTestFile(c);
};
// The entries of the machine-readable Node report (the TAP side file the harness's reporter writes, see lane-iter's
// nodeReportEnv), as { wrappers, bodies, executed }, or null when the text is no such report (missing, empty, not TAP).
//   - wrappers: failed file-level entries (a parse error, a throw at import, a non-zero process.exitCode). The harness's
//     reporter types a file-level entry 'file'. Node's own TAP marks a failed one with an `exitCode:` key in its block but
//     types it 'test'; a text with such an entry is Node's console TAP, not the harness's report, and gives null.
//   - bodies: failed real test bodies, at any nesting: failureType 'testCodeFailure', no `exitCode:` key, no SKIP/TODO.
//   - executed: real test bodies that ran: those failed bodies plus every passing test entry that is no suite, no file
//     entry and no SKIP/TODO.
// Every key is read only at the entry's own block indentation, never from a nested value (an assertion's `expected:`). A
// test's own stdout never reaches the file (the reporter drops it), and the TAP reporter escapes a title, so no line of a
// title or of a test's output can open an entry. Counter comment lines ("# pass N") are never read.
export function nodeFailedEntries(report) {
  const lines = String(report ?? "").split(/\r?\n/);
  if (!/^TAP version \d+\s*$/.test(lines[0])) return null;
  let wrappers = 0, bodies = 0, executed = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^((?: {4})*)(not ok|ok) \d+ - (.*)$/);
    if (!m) continue;
    const pad = `${m[1]}  `;
    const keys = new Map();
    // An entry's block runs to its own "..." terminator, and the scan resumes after it: a block's content (a multi-line
    // error message, an assertion's values) is indented deeper and cannot spell that terminator, so nothing a test puts in
    // a block is ever read as an entry. A nested entry comes before its parent's line, never inside its block.
    if (lines[i + 1] === `${pad}---`) {
      let j = i + 2;
      for (; j < lines.length && lines[j] !== `${pad}...`; j++) {
        const k = lines[j].startsWith(pad) && lines[j].slice(pad.length).match(/^([A-Za-z_]\w*):(?: (.*))?$/);
        if (k && !keys.has(k[1])) keys.set(k[1], (k[2] ?? "").trim());
      }
      i = j;
    }
    const failed = m[2] === "not ok";
    // The harness's reporter types every entry that carries a file process's exitCode 'file'; Node's stock TAP reporter
    // (`--test-reporter=tap` on the console) leaves it 'test'. Such text is the console, not the harness's report.
    if (keys.has("exitCode") && keys.get("type") !== "'file'") return null;
    if (keys.get("type") === "'file'") { if (failed) wrappers++; continue; }
    // a directive follows an unescaped "#": the reporter writes a title's own "#" as "\#"
    if (keys.get("type") === "'suite'" || / # (?:SKIP|TODO)\b/i.test(m[3].replace(/\\./g, ""))) continue;
    if (!failed) executed++;
    else if (keys.get("failureType") === "'testCodeFailure'") { executed++; bodies++; }
  }
  return { wrappers, bodies, executed };
}
// Node TAP prints no plan line before a real top-level test. For a file in which no test ran it prints the file's own plan
// first: an unindented "1..0", then (optionally) the "# Subtest: <file>" line, then the unindented "ok N - <file>" entry.
// That structure, not the entry's name or the command that ran it, marks a file entry. A file that registers no test at all
// (no name pattern involved) is reported without the "1..0" line and is indistinguishable from a test titled like the file, so
// the name-based signals below remain an additional check: a title that is an absolute path, or (for a `node --test` row) one
// that matches a file argument or has a test-file extension.
const TAP_ENTRY = /^(?:not )?ok \d+ - /;
const isAbsolutePath = (p) => /^(?:\/|[A-Za-z]:[\\/])/.test(p);
function structuralFileEntryLines(lines) {
  const marked = new Set();
  lines.forEach((line, i) => {
    if (!TAP_ENTRY.test(line)) return;
    let j = i - 1;
    if (j >= 0 && /^# Subtest:/.test(lines[j])) j--;
    if (j >= 0 && /^1\.\.0\s*$/.test(lines[j])) marked.add(i);
  });
  return marked;
}
// A strict row (a merge reproduction) applies the rule to any command; an ordinary row to any row whose output is Node's
// report, whatever command (`npm test`, `npx`, a wrapper script) produced it, and to a `node --test` command.
function nodeFileEntries(text, cmd = "", strict = false) {
  const report = isNodeReport(text);
  if (!strict && !report && !isNodeTestRun(cmd)) return 0;
  const target = nodeTestFileNames(cmd);
  const lines = text.split("\n");
  const structural = report ? structuralFileEntryLines(lines) : new Set();
  let count = 0;
  // the TAP reporter escapes "\" and "#" in a title ("\\", "\#"); the spec reporter prints it as is. Unescape in one
  // left-to-right pass before any comparison with a file name.
  lines.forEach((line, i) => {
    // the structural mark (an entry right after an unindented "1..0") decides first, for "ok" and "not ok" alike
    if (structural.has(i)) { count++; return; }
    const m = line.match(/^(?:✔|(ok \d+ -)) (.+?)(?: \([\d.]+m?s\))?\s*$/);
    if (!m) return;
    const title = m[1] ? m[2].replace(/\\([\\#])/g, "$1") : m[2];
    const byName = target ? target.refuse || target.names.has(lastSegment(title)) || (target.discovery && FILE_SHAPE.test(title)) : FILE_SHAPE.test(title);
    count += byName || (report && m[1] && isAbsolutePath(title)) ? 1 : 0;
  });
  return count;
}

const PASSING_RESULT_LINE = /^\s*(?:[✔✓√]|ok(?!\S))/;
const JSON_STRING = /"(?:[^"\\]|\\.)*(?:"|\\?$)/g;
const JSON_TEXT = /"\s*:|^\s*\[\s*"|^\s*"(?:[^"\\]|\\.)*",?\s*$/;
const JSON_ESCAPE = /\\(?:u([\da-f]{4})|(.))/gi;
const ESCAPED_CONTROL = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
const TIME_STAMP = String.raw`(?:\d{4}-\d\d-\d\d[T ])?\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z|[+-]\d\d:?\d\d)?`;
const LINE_PREFIX = new RegExp(String.raw`^\s*(?:(?:\[[^\]]*\]:?|(?!\S*[:=]\d+\s*\|)[^\s|]+[ \t]*\||${TIME_STAMP})[ \t]+)*`);
const OUTCOME = String.raw`(?:fail|failed|failing|failures?|errors?|ok|passed|passing|succeeded|success|successes|skipped|pending|todo|ignored|flaky|deselected|xfailed|xpassed|warnings?|incomplete|risky|retries|retried|reruns?)`;
const TESTS = String.raw`(?:passed|passing|tests?|subtests?|assertions?|examples?|specs?|scenarios?|steps?|checks?|total)`;

const FAILED_COUNT = String.raw`[1-9]\d* (?:failed|failing|failures?)\b`;
const LABELLED_ZERO = String.raw`(?:(?<==\s*)${FAILED_COUNT}\s*=\s*0(?![\d.])|(?<=:\s*)${FAILED_COUNT}\s*:\s*0(?![\d.])(?![ \t]+[\w-]+(?![\w-])(?!\s*:)))`;
const FAILURE_COUNT = new RegExp(String.raw`(?<![\w.-])(?!${LABELLED_ZERO})(?:${FAILED_COUNT}|Failed:\s*[1-9]\d*\b)`, "g");

const TEST_WORD = String.raw`(?!fail)(?:${OUTCOME}|${TESTS}|pass|passes|runs?|ran|cases?|suites?|modules?|executed|completed|finished|successful)`;
const RUNNER_ROW = new RegExp([
  String.raw`^\W*FAIL(?:ED)?\b(?!:)`,
  String.raw`[=!*]{2}`,
  String.raw`There (?:was|were) \d`,
  String.raw`\d of \d`,
  String.raw`(?<![\w.-]|\d:)\d+\s+${TEST_WORD}(?![\w/-]|\.\w|\s*=)`,
  String.raw`(?<![\w.-])(?:\w+_)?${TEST_WORD}(?:_\w+)?\s*[:=]\s*\d`,
].join("|"), "i");
const RECORDS_HANDLED = String.raw`(?:archived|claimed|deleted|delivered|expired|hidden|imported|marked|notified|published|queued|restored|sent|synced|uploaded)`;
const APPLICATION_NOUN = String.raw`(?:address(?:es)?|deliver(?:y|ies)|emails?|endpoints?|logins?|messages?|notifications?|requests?)(?![\w-])`;
const SENTENCE_WORD = String.raw`(?!(?:test|spec|suite|run|check|example|scenario|case|build|job)[a-z]* )[a-z]+ `;
const APPLICATION_COUNT = new RegExp([
  String.raw`${FAILED_COUNT}[ -]${APPLICATION_NOUN}`,
  String.raw`Failed: \d+ ${APPLICATION_NOUN} (?:was|were) [a-z]+`,
  String.raw`(?<=\bthe (?:${SENTENCE_WORD})+(?:logged|printed|ran|recorded|reported|said|says) )(?:${FAILED_COUNT}|Failed: \d+)`,
  String.raw`(?<=\bfound )${FAILED_COUNT} in the log\b`,
  String.raw`(?<=\b${RECORDS_HANDLED} \d+ [a-z]+, )\d+ failed to [a-z]+`,
  String.raw`(?<=(?:(?<![\w.-])${RECORDS_HANDLED}|[a-z][\w-]*\.[\w.-]+)=)${FAILED_COUNT}=\d`,
  String.raw`(?<=(?:^|\s)[a-z]+\.(?!test|spec)(?:[a-z]+_)+run: (?:\d+ ${RECORDS_HANDLED}, )*)${FAILED_COUNT}(?=(?:, \d+ ${RECORDS_HANDLED})*\s*$)`,
  String.raw`(?<= metrics: (?:${RECORDS_HANDLED}: \d+, )+)Failed: \d+(?=\s*$)`,
].join("|"), "iy");
const OTHER_FIELDS_NUMBER = new RegExp([
  String.raw`(?<=[:=]\s*)${FAILED_COUNT}(?:-\w+)*\s*=\s*(?:0(?![\d.])|(?:true|false)\b)`,
  String.raw`(?<=^[a-z]+ )${FAILED_COUNT} 0\s*$`,
].join("|"), "y");

const RUNNER_SUMMARY = new RegExp(String.raw`(?<!\p{L} |\p{L} \p{L}+[:,] )(?:${[
  String.raw`(?:#|ℹ) fail +[1-9]\d*\s*$`,
  String.raw`(?:^FAILED \(.*|FAILED \([^(]*)(?<!\w\.)(?:failures|errors)=[1-9]\d*(?![\d.]*%)`,
  String.raw`(?:Time: [\d:.]+(?:, Memory: [\d.]+ \w+)?,?\s+)?Tests: \d+, Assertions: \d+(?:, [A-Z][A-Za-z ]*: \d+)*, Failures: [1-9]\d*\b`,
].join("|")})`, "u");
const PHPUNIT_COUNTS = /Tests:\s*\d+,\s*Assertions:\s*\d+/;

const RUNNER_WORDS = new RegExp([
  String.raw`::(?:notice|warning|error)\b[^:]*::|%0A.*|\|[^|\s]+\|(?= \S+ +\()`,
  String.raw`\d+%(?= completed)`,
  String.raw`(?<!\S)\S*[\p{L}\p{N}][.:/\\]+[\p{L}\p{N}]\S*`,
  String.raw`\.\.\d+(?= #)`,
  String.raw`(?<![\p{L}\p{N}_.\-])(?:${[
    String.raw`there (?:was|were)`,
    String.raw`some tests did not pass`,
    String.raw`testing \S+: test complete`,
    String.raw`expecto|for \S+(?= [-–])`,
    String.raw`(?:is|are) (?:detected|expected)|(?:detected )?in (?:the )?test (?:module|suite|case|program)`,
    String.raw`occurred outside of examples`,
    String.raw`stopping after`,
    String.raw`(?:un)?expected`,
    String.raw`filtered out`,
    String.raw`memory: [\d.]+ \w+`,
    String.raw`ran|run|executed|completed?|finished|done|exited|not|out|fail|failed|failures?(?=!)|ℹ|tests?|files|total|errors?|results?|summary|time|duration|ms|seconds|phpunit`,
  ].join("|")})(?![\p{L}\p{N}_\-])`,
].join("|"), "giu");
const ROW_LABEL = new RegExp(String.raw`^[^\p{L}\p{N}]*(?!(?:${OUTCOME}|failures?)\b)\p{Lu}[\p{L}\p{N}_.\-]*(?: \p{Lu}[\p{L}\p{N}_.\-]*)*(?::|\t| {2})(?=\s*\S)`, "u");

const FAILURE_WORD = /^(?:fail|failed|failing|failures?)(?:\(s\))?$/i;
const OUTCOME_WORD = new RegExp(String.raw`^${OUTCOME}(?:\(s\))?$`, "i");
const TESTS_WORD = new RegExp(String.raw`^${TESTS}(?:\(s\))?$`, "i");
const FEATURES_OR_RULES_WORD = /^(?:features?|rules?)$/i;
const TEST_CASES = /^tests? cases?$/i;
const EXPECTED_FAILURE = /^expected (?:fail|failures?)$/i;

const NAME = String.raw`[\p{L}_][\p{L}\p{N}_]*(?:[.\-][\p{L}\p{N}_]+)*(?:\(s\))?`;
const NUMBER = String.raw`(?<![\p{L}\p{N}_.\-])\d+(?![\p{L}\p{N}_%]|[.\-:][\p{L}\p{N}_])`;
const OUT_OF = String.raw`(?:/\d+|\s+of\s+\d+)?`;
const TIME_UNIT = String.raw`(?:[mnuµμ]?s|m|h|secs?|seconds?|mins?|minutes?|hours?)(?![\p{L}\p{N}_-])`;
const KIND_OF_TESTS = String.raw`(?:(?:unit|integration|functional|acceptance|regression|smoke|e2e|end-to-end)[ \t]+(?=(?:tests?|specs?|scenarios?|checks?)(?![\p{L}\p{N}_])))?`;
const LABEL_WORD = String.raw`(?:${TESTS}|${OUTCOME}|suites?|cases?|run)(?:\(s\))?(?![\p{L}\p{N}_.\-])`;
const TEST_LABEL = String.raw`${KIND_OF_TESTS}(?:Test[ \t]+Files|expected[ \t]+(?:fail|failures?)|${LABEL_WORD}(?:[ \t]+${LABEL_WORD}){0,2})`;
const IS_TEST_LABEL = new RegExp(`^${TEST_LABEL}$`, "iu");
const COUNT_LINE_PART = new RegExp([
  String.raw`(?<![\p{L}\p{N}_.\-])(?:(?:\d+(?:\.\d+)?\s?${TIME_UNIT}\s?)+|\d+(?::\d\d)+(?:\.\d+)?)`,
  String.raw`(?:in|after|took)(?=\s+(?:\d+(?:\.\d+)?\s?${TIME_UNIT}|\d+:\d\d))`,
  String.raw`\(\s*\d+(?:\.\d+)?\s?%\s*\)`,
  String.raw`(?<field>${NAME})\s*=\s*(?<fieldNumber>${NUMBER})`,
  String.raw`(?<label>${TEST_LABEL}|${NAME})\s*:\s*(?<labelNumber>${NUMBER})${OUT_OF}`,
  String.raw`(?<number>${NUMBER})${OUT_OF}`,
  String.raw`(?<text>${NAME}(?:\s*=\s*\S+)?)`,
].join("|"), "giu");
const WORDS_BEHIND = new RegExp(String.raw`(?<first>\s+${KIND_OF_TESTS}(?<firstWord>${NAME}))(?<second>[ \t]+(?<secondWord>${NAME}))?`, "iuy");
const NUMBER_BEHIND = /\s*(?<separator>[:=])(?!=)\s*(?<number>\d+(?!\.?\d)(?:\s+(?<unit>\p{L}+)(?!\p{L}|\s*[:=]))?)?/uy;

const ROW_NAME = /^[^\p{L}\p{N}]*(?:(?:Test Files|Test Suites|Tests|Suites|Snapshots|Type Errors|FAIL|FAILED):?|(?:Test|Tasks|Test results?|Results?|(?:Test |Overall )?Summary|Totals?|Finished|Failed|Error):)(?=\s)/u;
const CLOSING_REMARK = /\((?!\s*\d)[^()]*\)\s*$/;
const CONNECTING_WORDS = /(?<!\p{L})(?:and|with|in|of)(?!\p{L})/gu;
const NAMES_BEFORE_NUMBERS = new RegExp(String.raw`^(?:${NAME}\s+${NUMBER}(?:\s*[,;|]\s*|\s+|$)){2,}$`, "iu");

const execAt = (pattern, line, at) => {
  pattern.lastIndex = at;
  return pattern.exec(line)?.groups;
};

function unitBehind(line, at) {
  const behind = execAt(WORDS_BEHIND, line, at);
  if (!behind) return null;
  const { first, firstWord, second, secondWord } = behind;
  const firstEnd = at + first.length;
  const single = { owner: [firstWord], end: firstEnd, next: execAt(NUMBER_BEHIND, line, firstEnd) };
  if (!secondWord) return single;
  const pairEnd = firstEnd + second.length;
  const testsWithOutcome = ((TESTS_WORD.test(firstWord) || FEATURES_OR_RULES_WORD.test(firstWord)) && OUTCOME_WORD.test(secondWord)) || (OUTCOME_WORD.test(firstWord) && TESTS_WORD.test(secondWord));
  const words = `${firstWord} ${secondWord}`;
  const isPair = (testsWithOutcome || TEST_CASES.test(words) || EXPECTED_FAILURE.test(words)) && !execAt(NUMBER_BEHIND, line, pairEnd)?.number;
  return isPair ? { ...single, owner: [firstWord, secondWord], end: pairEnd } : single;
}

const labelsNextNumber = ({ next }) => Boolean(next) && (next.separator === "=" || (Boolean(next.number) && !OUTCOME_WORD.test(next.unit ?? "")));

function ownsLabelledNumber(unit, label, isField) {
  if (!unit || !OUTCOME_WORD.test(unit.owner[0]) || OUTCOME_WORD.test(label)) return false;
  if (isField) return TESTS_WORD.test(label) && !unit.next;
  return !labelsNextNumber(unit);
}

function namesWhatIsCounted(unit, line) {
  return Boolean(unit) && !unit.next && !unit.owner.some((word) => FAILURE_WORD.test(word)) && (TESTS_WORD.test(unit.owner[0]) || /^\s*(?:$|[,;|(])/.test(line.slice(unit.end)));
}

const isWithoutWords = (text) => !/[\p{L}\p{N}]/u.test(text.replace(CLOSING_REMARK, "").replace(CONNECTING_WORDS, ""));

function readCounts(line) {
  const counts = [];
  let text = "", at = 0;
  for (let part; (COUNT_LINE_PART.lastIndex = at, part = COUNT_LINE_PART.exec(line)); ) {
    const { field, fieldNumber, label, labelNumber, number, text: words } = part.groups;
    text += line.slice(at, part.index) + (words ?? "");
    at = part.index + part[0].length;
    const unit = unitBehind(line, at);
    if (field ?? label) {
      let owner = field ? [field] : label.split(/[ \t]+/);
      const labelEndsSentence = owner.length > 1 && /[\p{L}\p{N}_]\s$/u.test(line.slice(Math.max(0, part.index - 2), part.index));
      if (labelEndsSentence) text += owner.splice(0, owner.length - 1).join(" ");
      if (ownsLabelledNumber(unit, owner.at(-1), Boolean(field))) {
        if (label && !IS_TEST_LABEL.test(label)) text += label;
        owner = unit.owner;
        at = unit.end;
      } else if (label && OUTCOME_WORD.test(owner.at(-1)) && namesWhatIsCounted(unit, line)) at = unit.end;
      counts.push({ owner, isField: Boolean(field), positive: Number(fieldNumber ?? labelNumber) > 0 });
    } else if (number) {
      const owned = unit && !labelsNextNumber(unit);
      counts.push({ owner: owned ? unit.owner : [], isField: false, positive: Number(number) > 0 });
      if (owned) at = unit.end;
    }
  }
  text += line.slice(at);
  return { counts, text, onlyCounts: isWithoutWords(text) };
}

const countsFailures = ({ owner, positive }) => positive && owner.some((word) => FAILURE_WORD.test(word)) && !EXPECTED_FAILURE.test(owner.join(" "));

const withLabelledNumbers = (line) => (NAMES_BEFORE_NUMBERS.test(line) ? line.replace(/\s+(?=\d)/g, ": ") : line);

function isFailureSummary({ counts, onlyCounts }) {
  if (!onlyCounts || !counts.some(countsFailures)) return false;
  return counts.some(({ isField }) => !isField) || counts.filter(({ owner }) => OUTCOME_WORD.test(owner.at(-1))).length > 1;
}

function isFailureLine(withoutPrefix) {
  const line = withLabelledNumbers(withoutPrefix);
  const hasPhpunitCounts = PHPUNIT_COUNTS.test(line);
  const { counts, onlyCounts } = readCounts(line);
  if (isFailureSummary({ counts, onlyCounts })) return true;
  if (!onlyCounts && !hasPhpunitCounts && ROW_NAME.test(line) && isFailureSummary(readCounts(withLabelledNumbers(line.replace(ROW_NAME, "").trim())))) return true;
  const failures = counts.filter(countsFailures);
  if (!failures.length) return false;
  const isPhpunitQuotation = hasPhpunitCounts && failures.every(({ owner }) => owner[0] === "Failures");
  return !isPhpunitQuotation && counts.some(({ owner }) => owner.some((word) => TESTS_WORD.test(word)));
}

const matchesAt = (pattern, line, at) => {
  pattern.lastIndex = at;
  return pattern.test(line);
};

const isClosed = (string) => /^".*"$/.test(string);
const jsonStrings = (line) => (JSON_TEXT.test(line) ? line.match(JSON_STRING) ?? [] : []).filter(isClosed);
const withoutJsonStrings = (line) => (JSON_TEXT.test(line) ? line.replace(JSON_STRING, (string) => (isClosed(string) ? '""' : string)) : line);
const decoded = (string) => stripAnsi(string.slice(1, -1).replace(JSON_ESCAPE, (_, code, char) => (code ? String.fromCharCode(parseInt(code, 16)) : ESCAPED_CONTROL[char] ?? char)));
const readableLines = (text) => text.split(/\r\n?|\n/).filter((line) => !PASSING_RESULT_LINE.test(line));

function isWholeFailureSummary(outputLine) {
  const line = outputLine.replace(LINE_PREFIX, "").replace(JSON_STRING, '""');
  return [line, line.replace(ROW_NAME, "").trim(), line.replace(ROW_LABEL, "").trim()].some((row) => {
    const { counts, text } = readCounts(withLabelledNumbers(row));
    if (!isWithoutWords(text.replace(RUNNER_WORDS, ""))) return false;
    return RUNNER_SUMMARY.test(row) || isFailureSummary({ counts, onlyCounts: true }) || (counts.some(countsFailures) && counts.some(({ owner }) => owner.some((word) => TESTS_WORD.test(word) || word === "run")));
  });
}

const stringReportsFailure = (string) => readableLines(decoded(string)).some((line) => /fail/i.test(line) && (isWholeFailureSummary(line) || jsonStrings(line).some(stringReportsFailure)));

function hasRunnersFailureCount(line) {
  const counts = [...line.matchAll(FAILURE_COUNT)].filter(({ index }) => !matchesAt(OTHER_FIELDS_NUMBER, line, index));
  return counts.some(({ index }) => !matchesAt(APPLICATION_COUNT, line, index)) || (counts.length > 0 && RUNNER_ROW.test(line));
}

function reportsFailureCount(outputLine) {
  if (!/fail/i.test(outputLine)) return false;
  if (jsonStrings(outputLine).some(stringReportsFailure)) return true;
  const line = withoutJsonStrings(outputLine);
  if (hasRunnersFailureCount(line) || RUNNER_SUMMARY.test(line)) return true;
  const withoutPrefix = line.replace(LINE_PREFIX, "");
  return !/^[{"]/.test(withoutPrefix) && isFailureLine(withoutPrefix);
}

/**
 * Whether a runner's output reports a failed test, also when a shell wrapper exits zero.
 *
 * A passing result line ("✔ title", "ok 1 - title", "ok title") is never read. In any other line "N failed", "N failing",
 * "N failures" and "Failed: N" are a failure wherever they stand and whatever stands around them, so an unknown runner or
 * wrapper hides nothing. Only a shape that no runner prints makes such a count a script's own text (APPLICATION_COUNT):
 * "1 failed request", "the sweep ran 26 failures", "emails_run claimed=1 failures=1". A line that also has a runner's own
 * marks (RUNNER_ROW), such as a number of passed tests, is never a script's text.
 *
 * JSON reports are judged by their own fields. A string on a line of JSON is decoded and read apart from that line, line by
 * line: it is a failure when one of its lines is a runner's summary from start to end, as in {"log":"1 failed in 0.02s\n"}.
 * With other text around the counts it is a title or a message: {"msg":"previous run: failed=2 passed=3"}.
 *
 * Beyond that a line is a failure when it is a known runner's summary, holds nothing but counts, or also gives a number of
 * tests, assertions or the like: "passed=200 failed=5". There a count is "label=N", "label: N" or "N unit", and every
 * number has one owner. A label owns its number ("passed=205 failed=0" has no failure), unless an outcome stands directly
 * behind it: "Tests: 2 failed: 0 skipped" has two failures. A name is read whole: "mail.delivery.failed=1" is a script's
 * own field. A line of only "label=N" counts is a summary when two labels are outcomes: "ok=5 failed=1".
 */
export function reportedTestFailure(output) {
  const lines = readableLines(stripAnsi(String(output ?? "")));
  const text = lines.join("\n");
  if (lines.some(reportsFailureCount)) return true;
  if (!text.includes("{")) return false;
  if (startsWithBrace(text)) {
    try {
      const report = JSON.parse(text);
      if (report?.numFailedTests > 0 || report?.stats?.unexpected > 0 || report?.summary?.failed > 0 || (report?.Action === "fail" && report?.Package)) return true;
    } catch {}
  }
  for (const line of text.split("\n")) {
    if (!startsWithBrace(line)) continue;
    try {
      const report = JSON.parse(line);
      if (report?.numFailedTests > 0 || report?.stats?.unexpected > 0 || report?.summary?.failed > 0 || (report?.Action === "fail" && report?.Package)) return true;
    } catch {}
  }
  return false;
}

// One or more Vitest runs' summaries: each " Test Files  ... (N)" row followed by its "      Tests  ... (N)" row.
// Returns { executed, selected } summed over the runs, or null when the text has no such summary.
export function vitestSummary(text) {
  const runs = [...String(text ?? "").matchAll(/^[ \t]*Test Files[ \t]+[^\n]*\(\d+\)[ \t]*\r?\n[ \t]*Tests[ \t]+([^\n]*?)\((\d+)\)[ \t]*$/gm)];
  if (!runs.length) return null;
  let executed = 0, selected = 0;
  for (const [, counts, total] of runs) {
    for (const [, n, what] of counts.matchAll(/(\d+)\s+(passed|failed|skipped|todo|expected fail|fail)\b/g)) if (what === "passed" || what === "failed") executed += Number(n);
    selected += Number(total);
  }
  return { executed, selected };
}

export function checkResult(check, row, { revision = null, cwd = null, environment = null, output, oracle_start, oracle_end } = {}) {
  let text = "";
  try { text = stripAnsi(String(output ?? fs.readFileSync(row.log, "utf8"))); } catch {}
  const parseLimited = shellInputOverBudget(String(check.cmd ?? ""));
  let cachedNonRun = undefined;
  const getNonRun = () => (cachedNonRun !== undefined ? cachedNonRun : (cachedNonRun = nonRunReason(text)));
  const kind = check.check_kind ?? (mayRunTests(check.cmd ?? "") || isNodeReport(text) || getNonRun() !== null ? "behavioral_test" : "static_assertion");
  const kindValid = ["behavioral_test", "regression_check", "static_assertion", "manual_evidence"].includes(kind);
  const testKind = ["behavioral_test", "regression_check"].includes(kind);
  // Behavioral checks and reproductions need bodies executed on this invocation.
  const strict = testKind || check.require_ran === true;
  let selected = null, executed = null, adapter = null;
  // JSON runner reports are preferable to prose when a command emits them.
  if (startsWithBrace(text)) {
    try {
      const report = JSON.parse(text);
      if (Number.isInteger(report.numTotalTests)) { adapter = "jest-vitest-json"; selected = report.numTotalTests; executed = (report.numPassedTests ?? 0) + (report.numFailedTests ?? 0); }
      else if (report.stats && Number.isInteger(report.stats.expected)) { adapter = "playwright-json"; executed = report.stats.expected + (report.stats.unexpected ?? 0) + (report.stats.flaky ?? 0); selected = executed + (report.stats.skipped ?? 0); }
    } catch {}
  }
  if (executed === null) {
    // only a line that starts with "{" can parse to an event object: the guard skips throwing JSON.parse on every other line
    const events = !text.includes("{") ? [] : text.trim().split("\n").flatMap((line) => { if (!startsWithBrace(line)) return []; try { const event = JSON.parse(line); return event && typeof event === "object" && !Array.isArray(event) ? [event] : []; } catch { return []; } });
    // go test -json replays a cached package's events: its output says "(cached)"
    const cachedPkgs = new Set(!strict ? [] : events.filter((e) => e.Action === "output" && /\(cached\)/.test(e.Output ?? "")).map((e) => e.Package));
    const goTests = events.filter((e) => e.Test && ["pass", "fail"].includes(e.Action) && !cachedPkgs.has(e.Package));
    if (goTests.length) { adapter = "go-json"; executed = new Set(goTests.map((e) => `${e.Package}:${e.Test}`)).size; }
    const pytest = events.find((e) => e.summary && Number.isInteger(e.summary.collected));
    if (pytest) { adapter = "pytest-json"; selected = pytest.summary.collected; executed = (pytest.summary.passed ?? 0) + (pytest.summary.failed ?? 0); }
    const goPlain = goPlainCounts(text, check.cmd ?? "", strict, check.require_ran === true);
    if (goPlain) { adapter = "go"; executed = goPlain.executed; selected = goPlain.selected; }
    const dotnet = [...text.matchAll(/(?:Passed|Failed)!\s+-\s+Failed:\s*(\d+),\s*Passed:\s*(\d+),\s*Skipped:\s*(\d+),\s*Total:\s*(\d+)/g)];
    if (dotnet.length) { adapter = "dotnet"; executed = dotnet.reduce((n, m) => n + Number(m[1]) + Number(m[2]), 0); selected = dotnet.reduce((n, m) => n + Number(m[4]), 0); }
    // Microsoft.Testing.Platform: "Test run summary: Passed!" then total/failed/succeeded/skipped lines
    const mtp = [...text.matchAll(/Test run summary:[^\n]*\n\s*total:\s*(\d+)\s*\n\s*failed:\s*(\d+)\s*\n\s*succeeded:\s*(\d+)\s*\n\s*skipped:\s*(\d+)/g)];
    if (mtp.length && !dotnet.length) { adapter = "dotnet-mtp"; executed = mtp.reduce((n, m) => n + Number(m[2]) + Number(m[3]), 0); selected = mtp.reduce((n, m) => n + Number(m[1]), 0); }
    const tapPass = text.match(/^(?:#|ℹ) pass (\d+)\s*$/m), tapFail = text.match(/^(?:#|ℹ) fail (\d+)\s*$/m);
    if (tapPass && tapFail) {
      // a file in which the name pattern matched no test is reported as one passing entry named after the file: no test ran
      const files = nodeFileEntries(text, check.cmd, check.require_ran === true);
      adapter = "node-tap"; executed = Math.max(0, Number(tapPass[1]) + Number(tapFail[1]) - files); selected = Math.max(0, Number(text.match(/^(?:#|ℹ) tests (\d+)\s*$/m)?.[1] ?? executed + files) - files);
    }
  }
  if (executed === null) {
    // Vitest's summary: read the anchored "Tests" row only (passed + failed run; skipped/todo did not). The "Test Files"
    // row above it counts files, and a file whose tests were all skipped is still "passed" there, so the generic
    // "N passed" patterns below would credit files as tests (AC-14 gate A1: 18 run, 19 credited; 522 run, 546 credited).
    const vitest = vitestSummary(text);
    if (vitest) { adapter = "vitest"; executed = vitest.executed; selected = vitest.selected; }
  }
  if (executed === null) {
    const sum = (re) => [...text.matchAll(re)].reduce((n, m) => n + Number(m[1]), 0);
    // what a runner counts but did not run on this invocation: a skipped unittest, a pending RSpec example, a skipped dotnet test
    const notRun = {
      "node-tap": () => nodeFileEntries(text, check.cmd, check.require_ran === true),
      ...(!strict ? {} : {
      unittest: () => sum(/^(?:OK|FAILED) \([^)]*\bskipped=(\d+)/gm),
      rspec: () => sum(/\d+ examples?, \d+ failures?(?:, \d+ errors? occurred outside of examples)?, (\d+) pending/g),
      dotnet: () => sum(/^\s*Skipped:\s*(\d+)/gm),
      }),
    };
    const patterns = [
      ["node-tap", /^(?:#|ℹ) tests (\d+)\s*$/gm], ["unittest", /Ran (\d+) tests?/g],
      ["cargo", /test result:.*?(\d+) passed; (\d+) failed/g], ["pytest", /(?:^|[=, ])(\d+) passed(?:[, ]|$)/gm],
      ["vitest-jest", /Tests:\s+(?:(\d+) failed,?\s*)?(\d+) passed/g],
      ["vitest", /Tests\s+(?:(\d+) failed\s*\|\s*)?(\d+) passed/g], ["playwright", /(?:^|\n)\s*(\d+) passed\s*\(/g], ["phpunit", /OK \((\d+) tests?/g], ["mocha", /(\d+) passing/g], ["rspec", /(\d+) examples?, (\d+) failures?/g], ["dotnet", /Total tests:\s*(\d+)/g],
      // a hand-rolled assertion script (PHP, shell) that ends "N assertions, 0 failures": N executed, lowest priority.
      // A non-zero failure count never matches here; reportedTestFailure catches it.
      ["assertions", /^\s*(\d+) assertions?, 0 failures\s*$/gm],
    ];
    for (const [name, pattern] of patterns) {
      const matches = [...text.matchAll(pattern)];
      if (matches.length) { adapter = name; executed = Math.max(0, matches.reduce((sum, m) => sum + Number(m[1] ?? 0) + (["cargo", "vitest-jest", "vitest"].includes(name) ? Number(m[2] ?? 0) : 0), 0) - (notRun[name]?.() ?? 0)); break; }
    }
  }
  const oracleFacts = check.oracle ? harnessFacts(text, check.oracle.ac) : null;
  const oracleReported = Boolean(oracleFacts?.holds && Number.isInteger(oracleFacts.cases));
  if (oracleReported) { adapter = "reference-oracle"; selected = executed = oracleFacts.cases; }
  if (selected !== null && (!Number.isInteger(selected) || selected < 0)) selected = null;
  if (executed !== null && (!Number.isInteger(executed) || executed < 0)) executed = null;
  // Node's own report with no executed test, once file entries are subtracted, is a non-run (PD-7). The report text alone decides
  // it, once, before any branch on the row's kind: a static_assertion or manual_evidence tag, an `npm test` or other wrapper
  // around `node --test`, a relayed or printed report (`cat node.tap`, `printf`, `| cat`) or a direct run all give the one
  // reason below, and nothing read from the command can change it.
  const nodeZero = executed === 0 && isNodeReport(text);
  const nonRun = oracleReported ? null : nodeZero ? "zero executed tests"
    : testKind ? executed > 0 ? null : passedWithoutRunning(row, text) ?? (executed === 0 ? "zero executed tests" : null) : null;
  const infra = row.timed_out || [126, 127].includes(row.exit) || (row.exit !== 0 && infrastructureFailure(text));
  const maskedFailure = (testKind || Boolean(check.oracle)) && row.exit === 0 && reportedTestFailure(text);
  const noGit = gitAbsent({ exit: row.exit, text, argv: [String(check.cmd ?? "")] });
  const execution = infra ? "infrastructure_failure" : nonRun ? "did_not_run" : executed > 0 || !testKind || oracleReported ? "ran" : "unknown";
  const result = { ...row, ...(noGit ? { git_absent: true } : {}), check_contract_version: 1, check_kind: kind, execution_status: execution, selected_count: selected, executed_count: executed, runner_adapter: adapter, expected_ids: check.expected_ids ?? (check.ac ? [check.ac] : []), evidence_revision: revision, cwd, environment, behavior: check.behavior ?? "unspecified", ...(nonRun ? { non_run: nonRun } : {}) };
  const manualValid = kind !== "manual_evidence" || (check.manual_evidence?.revision === revision && typeof check.manual_evidence?.evidence === "string" && check.manual_evidence.evidence.trim());
  result.acceptance_valid = Boolean(!parseLimited && kindValid && manualValid && !infra && !nonRun && !maskedFailure && (!testKind || executed > 0));
  if (noGit) result.acceptance_valid = false;
  if (!result.acceptance_valid)
    result.acceptance_reason = noGit ? `blocked: ${GIT_ABSENT_REASON}`
      : parseLimited ? "command exceeds the shell parser input limit"
      : !kindValid ? `unknown check_kind ${kind}`
      : !manualValid && !nonRun ? "manual_evidence missing or recorded for another revision"
      : infra ? (row.timed_out ? "timed out" : [126, 127].includes(row.exit) ? `command not runnable (exit ${row.exit})` : "infrastructure failure in the output")
      : maskedFailure ? "runner reported a test failure despite the command exiting zero"
      : nonRun ? `exits without running a test: ${nonRun}`
      : `a behavioral test check whose output no runner adapter recognised, so the number of executed tests is unknown: emit a runner summary (pytest, jest/vitest, go test, cargo, dotnet, node --test, ...) or tag the check [static_assertion] in the plan if it does not run tests`;
  if (check.property?.pins?.length) propertyResult(check, row, text, result);
  else delete result.property_binding;
  delete result.oracle_start;
  delete result.oracle_end;
  if (check.oracle) oracleResult(check, row, oracleFacts, oracle_start, oracle_end, cwd, result);
  return result;
}

// ---- property pins
// A check whose AC has property pins carries `property` {pins: [ids], files: [{path, sha256}]} (the server attaches it
// from the plan's "## Property files"). Before such a check runs, the runner hashes the bound files in the check's
// working directory (propertyBinding): a missing or differing file means success is no longer what the plan approved,
// so the check is not run and its row is not accepted. After it runs, each pin's outcome is read from its own whole
// line in the log (propertyOutcomes): `P-3.1: holds`, `P-3.1: VIOLATED`, `P-3.1: NOT CHECKED (...)`. The exit code
// alone never credits a pin.
export function propertyBinding(cwd, property) {
  const problems = [];
  for (const f of property?.files ?? []) {
    if (!f?.sha256) continue;
    let buf;
    try {
      // a symlink is not the approved file even when its target has the same bytes: the check would depend on a file
      // outside the gated revision
      const abs = path.join(cwd, f.path);
      if (fs.lstatSync(abs).isSymbolicLink() || fs.realpathSync(abs) !== path.join(fs.realpathSync(cwd), f.path)) {
        problems.push(`bound property file ${f.path} is a symlink or under a symlinked directory, not the approved file`);
        continue;
      }
      buf = fs.readFileSync(path.join(cwd, f.path));
    } catch {
      problems.push(`bound property file ${f.path} is missing`);
      continue;
    }
    const d = crypto.createHash("sha256").update(buf).digest("hex");
    if (d !== f.sha256) problems.push(`bound property file ${f.path} differs from the approved plan (sha256 ${d.slice(0, 12)}, plan ${f.sha256.slice(0, 12)})`);
  }
  return { ok: !problems.length, problems };
}

// The row of a property check that was not run because its bound files do not match the plan. The reason goes in the
// log too, so the executor's failing-check tail names the file.
export function propertyBindingRow(log, binding) {
  try {
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, `not run: the files that define this check's success do not match the approved plan\n${binding.problems.map((p) => `- ${p}`).join("\n")}\n`);
  } catch {}
  return { exit: 1, timed_out: false, log, property_binding: binding };
}

const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function propertyOutcomes(text, pins) {
  const out = {};
  for (const id of pins ?? []) {
    const re = new RegExp(`^${escRe(id)}: (holds|VIOLATED|NOT CHECKED(?: [^\\r]*)?)$`);
    const seen = String(text ?? "").split("\n").map((l) => re.exec(l.replace(/\r$/, ""))?.[1]).filter(Boolean).map((m) => m.split(" ")[0]);
    out[id] = seen.includes("VIOLATED") ? "VIOLATED" : seen.length && seen.every((x) => x === "holds") ? "holds" : "NOT CHECKED";
  }
  return out;
}

// checkResult's property part: the outcome of every pin, and the binding the runner measured. A property check that
// exits 0 without every pin holding is not accepted (a runner that exits 0 on NOT CHECKED proves nothing).
function propertyResult(check, row, text, result) {
  const binding = row.property_binding ?? { ok: true, problems: [] };
  delete result.property_binding;
  const outcomes = binding.ok ? propertyOutcomes(text, check.property.pins) : Object.fromEntries((check.property.pins ?? []).map((id) => [id, "NOT CHECKED"]));
  result.property = { outcomes, binding };
  if (!result.acceptance_valid) return;
  if (!binding.ok) {
    result.acceptance_valid = false;
    result.acceptance_reason = binding.problems.join("; ");
    return;
  }
  const open = Object.entries(outcomes).filter(([, o]) => o !== "holds").map(([id, o]) => `${id}: ${o}`);
  if (row.exit === 0 && open.length) {
    result.acceptance_valid = false;
    result.acceptance_reason = `the property check exited 0 but not every pin printed its holds line (${open.join(", ")})`;
  }
}

const COUNTEREXAMPLE_MAX_BYTES = 1048576;
const sha256Hex = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

class OracleGitError extends Error {}

function oracleGit(cwd, args, { encoding = "utf8", env = process.env } = {}) {
  const r = spawnSync("git", ["--no-optional-locks", "--literal-pathspecs", ...args], { cwd, encoding, env, maxBuffer: 256 * 1024 * 1024 });
  if (r.error || r.status !== 0) {
    const firstLine = String(r.stderr ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? r.error?.message ?? `exit ${r.status}`;
    throw new OracleGitError(firstLine);
  }
  return r.stdout;
}

const isPlainFileAt = (cwd, rel) => {
  const abs = path.join(cwd, rel);
  return !fs.lstatSync(abs).isSymbolicLink() && fs.realpathSync(abs) === path.join(fs.realpathSync(cwd), rel);
};

const symlinkedAncestor = (cwd, rel) => {
  const parts = rel.split("/").filter(Boolean);
  for (let i = 1; i < parts.length; i++) {
    try {
      if (fs.lstatSync(path.join(cwd, ...parts.slice(0, i))).isSymbolicLink()) return parts.slice(0, i).join("/");
    } catch {
      return null;
    }
  }
  return null;
};

const REGULAR_FILE_MODES = new Set(["100644", "100755"]);

/**
 * The file a clean checkout of `rev` writes at `file` (relative to `cwd`, the worktree root): `{ name, oid, sha256 }`
 * with `sha256` over its bytes after git's checkout conversion under `rev`'s own attributes, or null when `rev` has no
 * regular file there. Throws `OracleGitError` when git fails.
 */
export function checkoutFile(cwd, rev, file) {
  if (file.endsWith("/")) return null;
  const entries = oracleGit(cwd, ["ls-tree", "-z", "--full-name", rev, "--", file]).split("\0").filter(Boolean);
  const entry = entries.length === 1 ? entries[0].match(/^(\d+) (\w+) ([0-9a-f]+)\t(.*)$/s) : null;
  if (!entry || entry[2] !== "blob" || !REGULAR_FILE_MODES.has(entry[1])) return null;
  const [, , , oid, name] = entry;
  const bytes = oracleGit(cwd, ["cat-file", "--filters", `--path=${name}`, oid], { encoding: "buffer", env: { ...process.env, GIT_ATTR_SOURCE: rev } });
  return { name, oid, sha256: sha256Hex(bytes) };
}

/**
 * Hashes the bytes on disk of an oracle check's reference files in `cwd` and counts its git-tracked corpus files, at the
 * checked-out head. A reference file whose bytes are not the ones a clean checkout of the head writes there (git's
 * checkout conversion applied, the bytes the merge freezes) is a problem, even when git's clean filter maps them to the
 * committed blob.
 * Returns `{ files: [{ path, sha256 }], corpus_files, head, problem, unreadable }`; `problem` (or null) names the first
 * reason the inputs are not the committed ones of `head`, and `unreadable` is true when that reason is a reference file
 * that could not be hashed or a git failure, as opposed to inputs that differ from the head.
 */
export function oracleSnapshot(check, cwd) {
  const { ac, files = [], corpus } = check.oracle;
  const say = (text) => `reference oracle ${ac}: ${text}`;
  const snapshot = { files: [], corpus_files: null, head: null, problem: null, unreadable: false };
  const unreadable = (text) => {
    if (snapshot.problem !== null) return;
    snapshot.problem = say(text);
    snapshot.unreadable = true;
  };
  const corpusPathspec = corpus ? [corpus] : [];
  for (const file of files) {
    try {
      if (!isPlainFileAt(cwd, file)) {
        unreadable(`reference file ${file} is a symlink`);
        continue;
      }
      snapshot.files.push({ path: file, sha256: sha256Hex(fs.readFileSync(path.join(cwd, file))) });
    } catch {
      const link = symlinkedAncestor(cwd, file);
      unreadable(link === null ? `reference file ${file} is missing` : `reference file ${link} is a symlink`);
    }
  }
  try {
    snapshot.head = oracleGit(cwd, ["rev-parse", "HEAD"]).trim();
    snapshot.corpus_files = corpus ? oracleGit(cwd, ["ls-files", "-z", "--", corpus]).split("\0").filter(Boolean).length : 0;
    if (oracleGit(cwd, ["status", "--porcelain", "--untracked-files=no"]).trim()) snapshot.problem ??= say("tracked files differ from the checked-out head");
    const differs = say("reference or corpus file differs from the checked-out head");
    if (oracleGit(cwd, ["status", "--porcelain", "--ignored=matching", "--untracked-files=all", "--", ...files, ...corpusPathspec]).trim())
      snapshot.problem ??= differs;
    for (const hashed of snapshot.files)
      if (checkoutFile(cwd, snapshot.head, hashed.path)?.sha256 !== hashed.sha256) snapshot.problem ??= differs;
  } catch (e) {
    if (!(e instanceof OracleGitError)) throw e;
    unreadable(`git failed: ${e.message}`);
  }
  return snapshot;
}

function counterexampleFiles(cwd, corpus, paths) {
  const corpusDir = path.posix.normalize(corpus).replace(/\/?$/, "/");
  return paths.map((p) => {
    const none = { path: p, sha256: null, text: null };
    const rel = gitReportedPath(p);
    if (!cwd || rel === null || !rel.startsWith(corpusDir)) return none;
    try {
      if (!isPlainFileAt(cwd, rel)) return none;
      const stat = fs.statSync(path.join(cwd, rel));
      if (!stat.isFile() || stat.size > COUNTEREXAMPLE_MAX_BYTES) return none;
      const buf = fs.readFileSync(path.join(cwd, rel));
      return { path: rel, sha256: sha256Hex(buf), text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf) };
    } catch {
      return none;
    }
  });
}

function oracleFileProblem(ac, start, end) {
  if (!start) return `reference oracle ${ac}: no pre-run snapshot`;
  if (start.problem) return start.problem;
  if (end.head && end.head !== start.head) return `reference oracle ${ac}: head moved during the check`;
  if (oracleDigest(start.files) !== oracleDigest(end.files)) return end.unreadable ? end.problem : null;
  return end.problem;
}

function oracleResult(check, row, facts, start, launchEnd, cwd, result) {
  const o = check.oracle;
  const end = launchEnd ?? (cwd ? oracleSnapshot(check, cwd) : { files: [], corpus_files: null, head: null, problem: `reference oracle ${o.ac}: no working directory` });
  const verdict = judgeOracleRow({
    ac: o.ac, exit: row.exit, facts, minCases: o.min_cases, frozenFiles: o.frozen_files ?? null,
    startFiles: start?.files ?? [], endFiles: end.files, approvedPaths: o.approved_paths ?? [], corpusFiles: start?.corpus_files ?? null,
    fileProblem: oracleFileProblem(o.ac, start, end),
  });
  result.oracle = {
    ac: o.ac,
    cases: facts.cases,
    seed: facts.seed,
    corpus_replayed: facts.corpus,
    corpus_files: start?.corpus_files ?? null,
    oracle_digest: start && start.files.length === (o.files ?? []).length ? oracleDigest(start.files) : null,
    frozen_digest: o.frozen_digest ?? null,
    approved_paths: o.approved_paths ?? [],
    counterexamples: facts.counterexamples,
    counterexample_files: counterexampleFiles(cwd, o.corpus, facts.counterexamples),
    head: start?.head ?? null,
    pass: verdict.pass,
  };
  if (!verdict.pass && verdict.reason !== null) {
    result.acceptance_valid = false;
    result.acceptance_reason = verdict.reason;
  }
}

/**
 * Runs `launch()` between two oracle snapshots when `check` carries `oracle`: one immediately before it and one as soon as
 * it returns, before anything else runs. The row gets them as `oracle_start` and `oracle_end`, for `checkResult`.
 */
export async function withOracleSnapshots(check, cwd, launch) {
  if (!check?.oracle) return launch();
  const oracle_start = oracleSnapshot(check, cwd);
  const row = await launch();
  return { ...row, oracle_start, oracle_end: oracleSnapshot(check, cwd) };
}

function oracleUnpassed(row) {
  return Boolean(row.oracle) && row.oracle.pass !== true;
}

export function checkPassed(row) {
  return row.acceptance_valid !== false && !row.non_run && !oracleUnpassed(row) && (row.exit === 0 || row.delta_ok === true);
}
