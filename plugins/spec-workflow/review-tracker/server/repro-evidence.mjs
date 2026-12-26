import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { checkResult, nonRunReason, infrastructureFailure, reportedTestFailure, nodeFailedEntries, isNodeRun, nodeReporterRefusal, runnerOrScriptMissingReason, nonRunCategories } from "../bin/check-delta.mjs";

export const reproClaim = (task, id) => `repro:${task}/${id}`;
export const RECEIPT_TOP_KEYS = ["evidence_id", "claim", "source", "environment_sha256", "outcome", "repro"];
export const RECEIPT_REPRO_KEYS = ["task", "id", "oracle_path", "oracle_sha256", "phase", "attempt", "class", "executed"];

export const evidenceDigest = (bytes) => createHash("sha256").update(bytes).digest("hex");

// The machine-readable Node report of a reproduction run. A Node run is classified only from it (classifyRun, reproVerdict),
// never from its console text. Every place that runs a reproduction asks Node for it the same way: NODE_OPTIONS is extended
// (appended to; the attester's command is never rewritten) so the Node test runner also writes TAP to a private file. On the
// host that is lane-iter's nodeReportEnv; in a container, nodeReportContainerScript below, run by the deployment store.
//   - The reporter is Node's own TAP reporter over the event stream, with two changes: a test's stdout and stderr are dropped
//     (a test cannot print an entry into the report), and a file-level entry (the one Node adds for a test file: a parse
//     error, a throw at import, a non-zero process.exitCode, a file that registered no test) is typed 'file'. Which top-level
//     entry is a file is read from Node's own failure metadata, the same way under every isolation mode: a test body's
//     failure is always Node's ERR_TEST_FAILURE with a failureType and no exitCode; a file failure is either that error
//     with the file process's exitCode (process isolation) or the file's raw error (`--test-isolation=none`). That raw error
//     is the file's own thrown value, so it can imitate a body's metadata; Node places a file entry at line 1, column 1, so
//     an entry there that Node did not relay from a file's process (no `entryFile`) is a file entry too (a real test
//     registered at 1:1 under `--test-isolation=none` is then not credited, never wrongly credited). A passing
//     top-level entry is a file entry by the same location rule: Node places the entry of a file that registered no test
//     at 1:1, and a test is located at its own call. `entryFile` alone cannot decide it: Node 22 never sets it, and no
//     Node sets it without process isolation. A test registered at 1:1 that Node did not relay from a file's process
//     is then not credited, never wrongly credited.
//   - Node pairs the n-th --test-reporter with the n-th --test-reporter-destination, NODE_OPTIONS first, then the command's.
//     The flags appended to NODE_OPTIONS keep every pair well-formed: one stdout destination for each reporter already in
//     NODE_OPTIONS that has none, then exactly one pair for this report, then one stdout destination for each reporter in
//     the command that has none, and the default (spec, stdout) only when no reporter or destination is given anywhere.
//     A reporter Node cannot see from here (one set inside a wrapper script) can still make Node refuse the run; the run,
//     with no report, is then never credited.
const TAP_OUTPUT = `export default async function* (source) {
  if (!owner) { for await (const _ of source); return; }
  yield* tap(marked(source));
}
`;
/**
 * Whether the failure of a test says that code did not load (a syntax error, a missing import), so no assertion judged a value.
 * Both report readers decide it here. The Node reporter runs this function from its source text, so it may use nothing outside itself.
 * An assertion's own message is not searched for load phrases; an error it quotes on a line of its own is.
 * @param {{type?: string, code?: string, message?: string, text?: string}} failure `text`: what the runner printed for the failure
 */
export function isLoadFailure({ type = "", code = "", message = "", text = "" }) {
  const loadCodes = new Set(["MODULE_NOT_FOUND", "ERR_MODULE_NOT_FOUND", "ERR_PACKAGE_PATH_NOT_EXPORTED", "ERR_PACKAGE_IMPORT_NOT_DEFINED",
    "ERR_INVALID_PACKAGE_CONFIG", "ERR_INVALID_PACKAGE_TARGET", "ERR_INVALID_MODULE_SPECIFIER", "ERR_UNSUPPORTED_DIR_IMPORT",
    "ERR_UNSUPPORTED_ESM_URL_SCHEME", "ERR_UNSUPPORTED_RESOLVE_REQUEST", "ERR_UNKNOWN_BUILTIN_MODULE", "ERR_UNKNOWN_FILE_EXTENSION",
    "ERR_UNKNOWN_MODULE_FORMAT", "ERR_IMPORT_ATTRIBUTE_MISSING", "ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE", "ERR_IMPORT_ATTRIBUTE_UNSUPPORTED",
    "ERR_REQUIRE_ESM", "ERR_REQUIRE_ASYNC_MODULE", "ERR_REQUIRE_CYCLE_MODULE", "ERR_INVALID_TYPESCRIPT_SYNTAX", "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX",
    "ERR_DLOPEN_FAILED"]);
  const loadType = /(?:^|[.\\])(?:SyntaxError|IndentationError|TabError|ParseError|CompileError|ImportError|ModuleNotFoundError)$/;
  const loadPhrase = new RegExp(["Cannot find (?:module|package)\\b", "Failed to resolve (?:import|entry)\\b", "Could not resolve [\"']", "Failed to load url\\b",
    "Failed to parse source\\b", "Transform failed\\b", "Parse failure\\b", "\\[PARSE_ERROR\\]", "Failed to fetch dynamically imported module",
    "error loading dynamically imported module", "Importing a module script failed", "does not provide an export named", "is not exported by [\"']",
    "Unknown file extension", "is not defined by \"exports\"", "Missing \"[^\"]*\" specifier in", "No module named\\b", "cannot import name\\b",
    "(?:Class|Interface|Trait|Enum) \"[^\"]*\" not found", "Failed opening required", "syntax error, unexpected"].join("|"));
  const isAssertion = (name) => /(?:^|[.\\])(?:AssertionError|AssertionFailedError|ExpectationFailedException)$/.test(name);
  const errorHead = /^(?:E\s+|Caused by: )?([\w.\\$]*(?:Error|Exception))(?: \[(\w+)\])?(?::|\s*$)/;
  if (loadType.test(type) || loadCodes.has(code)) return true;
  let asserting = isAssertion(type) || /^assert\s/.test(message);
  for (const line of [message, text].join("\n").split(/\r?\n/)) {
    const [, name, shownCode] = errorHead.exec(line) ?? [];
    if (name) {
      if (loadType.test(name) || loadCodes.has(shownCode)) return true;
      asserting = isAssertion(name);
    }
    if (!asserting && (loadPhrase.test(line) || loadCodes.has(/\bcode: ["'](\w+)["']/.exec(line)?.[1]))) return true;
  }
  return false;
}
const TEST_LINES_OUTPUT = `import path from "node:path";
${isLoadFailure}
function isLoadError(thrown) {
  const errors = new Set([thrown]);
  for (const error of errors) {
    if (!(error instanceof Error)) {
      if (isLoadFailure({ message: typeof error === "string" ? error : String(Object(error).message ?? "") })) return true;
      continue;
    }
    if (isLoadFailure({ type: String(error.name), code: String(error.code), message: String(error.message) })) return true;
    if (error.cause !== undefined) errors.add(error.cause);
    if (error.actual instanceof Error) errors.add(error.actual);
    if (Array.isArray(error.errors)) for (const each of error.errors) errors.add(each);
  }
  return false;
}
function resultOf({ type, data }) {
  if (data.skip !== undefined || data.todo !== undefined) return "skipped";
  if (type === "test:pass") return "passed";
  const error = data.details?.error;
  return error?.failureType === "testCodeFailure" && !isLoadError(error.cause) ? "failed" : "error";
}
const mayBeRunner = runner || args.some((arg) => /^--(?:experimental-)?(?:default-)?config-file(?:=|$)/.test(arg));
const realPath = (file) => { try { return fs.realpathSync(file); } catch { return file; } };
const isOneFile = (pattern) => !/[*?!{}()[\\]\\\\]/.test(pattern) && Boolean(fs.statSync(pattern, { throwIfNoEntry: false })?.isFile());
const [, main, ...others] = process.argv;
const mainFile = main && (!mayBeRunner || (others.length === 0 && isOneFile(main))) ? realPath(main) : null;
const reportsWholeGroup = ({ counts }, group) => group.filter(({ result }) => result === "suite").length === counts?.suites && group.length === counts.tests + counts.suites;
const announcesFile = ({ type, data }) => type === "test:enqueue" && data.nesting === 0 && fileLocation(data) && path.resolve(data.name) === data.file;
export default async function* (source) {
  if (!owner) { for await (const _ of source); return; }
  let fileFailures = 0;
  let group = [];
  const started = [];
  const closeGroup = (entryFile = null) => {
    const lines = group.map((entry) => JSON.stringify({ ...entry, entry_file: entry.entry_file ?? entryFile }) + "\\n").join("");
    group = [];
    return lines;
  };
  const testFiles = new Set();
  for await (const event of marked(source)) {
    if (announcesFile(event)) testFiles.add(realPath(event.data.file));
    if (event.type === "test:summary" && event.data.file) yield closeGroup(reportsWholeGroup(event.data, group) ? realPath(event.data.file) : null);
    if (!["test:start", "test:pass", "test:fail"].includes(event.type)) continue;
    const { file = "", entryFile = null, line = 0, column = 0, name: title, nesting, details } = event.data;
    const place = { file, line, column, title };
    if (event.type === "test:start") { started.splice(nesting, Infinity, place); continue; }
    if (details?.type === "file") { if (event.type === "test:fail") fileFailures++; yield closeGroup(); continue; }
    const suites = JSON.stringify(started[nesting]) === JSON.stringify(place) ? started.slice(0, nesting) : null;
    group.push({ ...place, entry_file: entryFile, suites, result: details?.type === "suite" ? "suite" : resultOf(event) });
  }
  yield closeGroup() + JSON.stringify({ end: true, file_failures: fileFailures, main_file: mainFile, test_files: [...testFiles] }) + "\\n";
}
`;
const NODE_REPORTER_SOURCE = (lock, output) => `import fs from "node:fs";
import { tap } from "node:test/reporters";
const args = [...process.execArgv, ...String(process.env.NODE_OPTIONS ?? "").split(/\\s+/)];
const runner = args.includes("--test");
const bodyFailure = (error) => error?.code === "ERR_TEST_FAILURE" && Boolean(error.failureType) && !Object.hasOwn(error, "exitCode");
const fileLocation = (data) => !data.entryFile && data.line === 1 && data.column === 1;
const fileEntry = (event) => event.type === "test:fail" ? !bodyFailure(event.data.details?.error) || fileLocation(event.data) : runner && fileLocation(event.data);
let owner = false;
try { fs.closeSync(fs.openSync(${JSON.stringify(lock)}, "wx")); owner = true; } catch {}
async function* marked(source) {
  for await (const event of source) {
    if (event.type === "test:stdout" || event.type === "test:stderr") continue;
    if ((event.type === "test:pass" || event.type === "test:fail") && event.data?.nesting === 0 && fileEntry(event))
      yield { ...event, data: { ...event.data, details: { ...event.data.details, type: "file" } } };
    else yield event;
  }
}
${output}`;
const NODE_PRELOAD_SOURCE = `const restore = process.env.SR_NODE_REPORT_RESTORE;
if (restore !== undefined && (process.execArgv.includes("--test") || process.env.NODE_TEST_CONTEXT !== undefined)) {
  if (restore === "") delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = restore.slice(1);
  delete process.env.SR_NODE_REPORT_RESTORE;
}
`;
// How many --test-reporter and --test-reporter-destination flags a command line or a NODE_OPTIONS value passes.
export function reporterFlags(text) {
  const words = String(text ?? "").match(/[^\s"';&|()]+|"[^"]*"|'[^']*'/g) ?? [];
  let reporters = 0, destinations = 0;
  for (const raw of words) {
    const w = raw.replace(/^['"]|['"]$/g, "");
    if (/^--test-reporter-destination(?:=|$)/.test(w)) destinations++;
    else if (/^--test-reporter(?:=|$)/.test(w)) reporters++;
  }
  return { reporters, destinations };
}
const STDOUT = "--test-reporter-destination=stdout";
const DEFAULT_PAIR = ["--test-reporter=spec", STDOUT];
// The flags appended after NODE_OPTIONS `inherited` (counts from reporterFlags) for a command `cmd` (counts too), around
// this report's own pair `own`: see the pairing rule above.
export function reporterBlock(own, inherited, cmd) {
  const fill = (c) => Array(Math.max(0, c.reporters - c.destinations)).fill(STDOUT);
  const none = inherited.reporters + inherited.destinations + cmd.reporters + cmd.destinations === 0;
  return [...fill(inherited), ...own, ...fill(cmd), ...(none ? DEFAULT_PAIR : [])];
}
// The files and NODE_OPTIONS flags that ask Node for the report in directory `dir` (absolute, private to this run). `url` turns
// a path into a file URL and `join` joins paths, both for the system the command runs on. `inherited` is the NODE_OPTIONS the
// command will inherit (undefined when unset). -> { report, files: [{ path, source }], own, flags }; `flags` is the whole
// value to append to `inherited`, `own` only the preload and this report's reporter pair. With `testLines` the report is one
// JSON line per test instead of TAP, and a closing line (read it with readTestLines).
export function nodeReportFlags(dir, cmd, url, join, inherited, { testLines = false } = {}) {
  const report = join(dir, testLines ? "tests.jsonl" : "report.tap");
  const reporter = join(dir, "reporter.mjs");
  const preload = join(dir, "preload.mjs");
  const q = (v) => JSON.stringify(v); // NODE_OPTIONS reads a double-quoted value as one argument
  const own = [`--import ${q(url(preload))}`, `--test-reporter=${q(url(reporter))}`, `--test-reporter-destination=${q(report)}`];
  const flags = reporterBlock(own, reporterFlags(inherited), reporterFlags(cmd));
  return { report, own, flags: flags.join(" "), files: [
    { path: reporter, source: NODE_REPORTER_SOURCE(join(dir, "owner"), testLines ? TEST_LINES_OUTPUT : TAP_OUTPUT) },
    { path: preload, source: NODE_PRELOAD_SOURCE },
  ] };
}
const placeOf = ({ file, line, column }) => `${file}:${line}:${column}`;
function testLineName({ entry_file, suites, title, ...test }) {
  const from = !entry_file || entry_file === test.file ? [] : [entry_file];
  return `${placeOf(test)} ${[...from, ...(suites ?? []).map((suite) => `${suite.title} (${placeOf(suite)})`), title].join(" > ")}`;
}
// Node names the file that ran a test (`entryFile`) from version 24 on, and only when each test file has its own process. Node 22
// announces those files, reports the results of each together and, from 22.12 on, closes them with a `test:summary` that names the
// file. A file whose process ends early has no summary, so its results stand before those of the next file: a summary speaks for the
// results before it only when it counts as many. A runner that shares one process does none of this, so the file is known only when
// the command names just one. A config file can start a runner without `--test`.
function entryFileOf({ entry_file }, { main_file, test_files = [] }) {
  return entry_file ?? main_file ?? (test_files.length === 1 ? test_files[0] : null);
}
const isLocated = ({ file, line, column }) => Boolean(file && line && column);
/**
 * The tests of a `testLines` report, named by file, line, column, the path of the suites and tests around them, and title. The path
 * starts with the test file when another file registered the test. `unclear_suite`: the report does not say which suite the test is
 * in, because the suites are unknown or one of them occurs more than once. `unknown_entry`: it does not say which test file ran the
 * test. `unidentified`: it does not say where the test or a suite around it was registered. `error` is a failure that is no
 * failing test body (a failed hook, a subtest's failure in its parent), or a body that threw a syntax error or could not load a
 * module. Null when the report is missing or was cut off before its closing line.
 * @returns {{tests: {name: string, result: "passed" | "failed" | "skipped" | "error", unclear_suite?: true, unknown_entry?: true, unidentified?: true}[], file_failures: number} | null}
 */
export function readTestLines(text) {
  const lines = String(text ?? "").split("\n");
  if (lines.pop() !== "") return null;
  try {
    const reported = lines.map((line) => JSON.parse(line));
    const end = reported.pop();
    if (end?.end !== true) return null;
    const entries = reported.map((entry) => ({ ...entry, entry_file: entryFileOf(entry, end) }));
    const timesReported = new Map();
    for (const entry of entries) timesReported.set(testLineName(entry), (timesReported.get(testLineName(entry)) ?? 0) + 1);
    const isUnclear = ({ entry_file, suites }) => !suites
      || suites.some((suite, depth) => timesReported.get(testLineName({ ...suite, entry_file, suites: suites.slice(0, depth) })) !== 1);
    const tests = entries.filter(({ result }) => result !== "suite")
      .map((entry) => ({ name: testLineName(entry), result: entry.result, ...(isUnclear(entry) ? { unclear_suite: true } : {}),
        ...(entry.entry_file ? {} : { unknown_entry: true }), ...([entry, ...(entry.suites ?? [])].every(isLocated) ? {} : { unidentified: true }) }));
    return { tests, file_failures: end.file_failures };
  } catch {
    return null;
  }
}
const shQuote = (v) => "'" + String(v).replaceAll("'", "'\\''") + "'";
// A POSIX sh script that runs `cmd` as `sh -c cmd` would, inside a container, with the report requested into `dir` (a fresh
// absolute POSIX path in the container). Its exit status is the command's. The caller reads `report` afterwards with its own
// exec, never from the command's output, and removes `dir`. The container's NODE_OPTIONS is not visible from the host, so
// the script counts its reporters and destinations at run time and builds the same block reporterBlock does; the preload's
// restore value is computed there too: "" when it is unset, "=<value>" when it is set. -> { script, report, dir }
export function nodeReportContainerScript(cmd, dir) {
  const plan = nodeReportFlags(dir, cmd, (p) => "file://" + encodeURI(p), (a, b) => a.replace(/\/+$/, "") + "/" + b);
  const c = reporterFlags(cmd);
  const cmdFill = Array(Math.max(0, c.reporters - c.destinations)).fill(STDOUT).join(" ");
  const lines = ["umask 077", `mkdir -p -- ${shQuote(dir)} || exit 126`];
  for (const file of plan.files) lines.push(`printf '%s' ${shQuote(file.source)} > ${shQuote(file.path)} || exit 126`);
  lines.push(
    "sr_r=0 sr_d=0",
    "set -f",
    'for sr_w in ${NODE_OPTIONS-}; do',
    '  case $sr_w in --test-reporter-destination|--test-reporter-destination=*) sr_d=$((sr_d + 1)) ;; --test-reporter|--test-reporter=*) sr_r=$((sr_r + 1)) ;; esac',
    "done",
    "set +f",
    'sr_block=""',
    `while [ "$sr_d" -lt "$sr_r" ]; do sr_block="$sr_block ${STDOUT}"; sr_d=$((sr_d + 1)); done`,
    `sr_block="$sr_block "${shQuote(plan.own.join(" "))}`,
  );
  if (cmdFill) lines.push(`sr_block="$sr_block ${cmdFill}"`);
  if (c.reporters + c.destinations === 0) lines.push(`if [ "$sr_r" -eq 0 ] && [ "$sr_d" -eq 0 ]; then sr_block="$sr_block ${DEFAULT_PAIR.join(" ")}"; fi`);
  lines.push(
    'SR_NODE_REPORT_RESTORE="${NODE_OPTIONS+=$NODE_OPTIONS}"',
    'NODE_OPTIONS="${NODE_OPTIONS:-}${sr_block}"',
    'NODE_OPTIONS="${NODE_OPTIONS# }"',
    "export SR_NODE_REPORT_RESTORE NODE_OPTIONS",
    `exec sh -c ${shQuote(cmd)}`,
  );
  return { script: lines.join("\n") + "\n", report: plan.report, dir };
}

const TERMINAL_CONTROL = /\x1b(?:\[[0-?]*[ -\/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])|\x9b[0-?]*[ -\/]*[@-~]|[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g;
const normalizedOutput = (text) => String(text ?? "").replace(/\r\n?/g, "\n").replace(TERMINAL_CONTROL, "");
// A line that names one test in Node's spec reporter (pass, fail, skip, todo marks), TAP (points, subtests) or another
// runner's mark: the test's title, which a test author controls. Runner diagnostics are read from every other line.
const TEST_TITLE_LINE = /^\s*(?:(?:not )?ok \d+ - |# Subtest: |[✔✖✓✕×﹣⚠▶] |(?:PASS|FAIL): )/;
const runnerDiagnostics = (text) => normalizedOutput(text).split("\n").filter((line) => !TEST_TITLE_LINE.test(line)).join("\n");
const ZERO_TESTS_NON_RUN = new Set([
  "no tests ran", "zero tests collected", "every test was deselected", "zero tests ran", "no tests to run",
  "no tests were executed", "the test file contains no test", "zero examples ran",
]);
const UNEXPLAINED_ERROR_LINE = /\b\w*(?:Error|Exception)\b|\bTraceback\b|\bE[A-Z]{3,}(?:_[A-Z]+)*\b/;
const UNEXPLAINED_ERROR_WORD = /\b(?:error|fatal|panic)\b/i;
const hasUnexplainedErrorLine = (diagnostics) => diagnostics.split("\n").some((line) => UNEXPLAINED_ERROR_LINE.test(line) || UNEXPLAINED_ERROR_WORD.test(line));
const NODE_PROCESS_WARNING_LINE = /^\(node:\d+\) \w*Warning: |^\(Use `node --trace-warnings /;
const NODE_REPORTER_REFUSAL_LINE = /^node:internal\/\S+$|^\s*throw new ERR_INVALID_ARG_VALUE\($|^\s*\^\s*$|^TypeError \[ERR_INVALID_ARG_VALUE\]: The argument '--test-reporter' must match the number of specified '--test-reporter-destination'\.|^\s+at (?:\S+ \()?node:internal\/\S+\)?(?: \{)?$|^\s+code: 'ERR_INVALID_ARG_VALUE'$|^\}$|^Node\.js v[\d.]+$/;
const hasUnexplainedStderrLine = (stderr, refusal) => normalizedOutput(stderr).split("\n").some((line) => line.trim() !== ""
  && !NODE_PROCESS_WARNING_LINE.test(line) && !(refusal && NODE_REPORTER_REFUSAL_LINE.test(line)));
const OS_INFRA_RE = /\b(?:EACCES|EPERM|ENOMEM|ENOSPC|EMFILE|ENFILE|EROFS|ETIMEDOUT|ECONNRESET|EHOSTUNREACH)\b|permission denied|out of memory|cannot allocate memory/i;
const MISSING_MODULE_RE = /\bCannot find (?:module|package)\b|\b(?:ERR_)?MODULE_NOT_FOUND\b/;
const COLLECTION_ERROR_RE = /^ERROR collecting\b|^E\s+(?:ImportError|ModuleNotFoundError)\b|cannot open shared object file|\bcollected \d+ items? \/ \d+ errors?\b|\b\d+ errors? in [\d.]+s\b/m;

const NODE_RUNNER_DIAGNOSTIC = /\b(?:testTimeoutFailure|hookFailed)\b|failureType:|^\s*# cancelled [1-9]/im;
const NODE_TAP_SUMMARY = ["tests", "suites", "pass", "fail", "cancelled", "skipped", "todo", "duration_ms"];
const NODE_TAP_SUMMARY_LINE = /^# (\w+) \d+(?:\.\d+)?\s*$/;
const NODE_TAP_SUMMARY_REQUIRED = ["tests", "pass", "fail", "cancelled"];

// The summary lines after the final plan, in Node's order and nothing else. A Node that prints "# suites" prints the whole
// block through "# duration_ms"; a stream that stops inside it was cut off. A summary without "# suites" must still reach
// "# cancelled", the count that says whether any test was stopped.
function isCompleteNodeTapSummary(after) {
  const keys = after.map((line) => line.match(NODE_TAP_SUMMARY_LINE)?.[1]);
  if (keys.some((key) => !NODE_TAP_SUMMARY.includes(key))) return false;
  if (keys.some((key, i) => i > 0 && NODE_TAP_SUMMARY.indexOf(key) <= NODE_TAP_SUMMARY.indexOf(keys[i - 1]))) return false;
  if (keys.includes("suites")) return keys.length === NODE_TAP_SUMMARY.length;
  return NODE_TAP_SUMMARY_REQUIRED.every((key) => keys.includes(key));
}

// Node's TAP reporter closes a run with its final top-level plan, after every top-level point, followed by the summary
// block. A "1..0" a file prints before its own entry, or a stream cut off before the end of that block, is not that close.
function isCompleteNodeTap(report) {
  const lines = normalizedOutput(report).split("\n");
  if (!/^TAP version \d+\s*$/.test(lines[0])) return false;
  const planAt = lines.findLastIndex((line) => /^1\.\.\d+\s*$/.test(line));
  if (planAt < 0) return false;
  const points = lines.filter((line) => /^(?:not )?ok \d+ - /.test(line)).length;
  const subtests = lines.filter((line) => /^# Subtest: /.test(line)).length;
  const after = lines.slice(planAt + 1);
  while (after.length && after.at(-1).trim() === "") after.pop();
  return Number(lines[planAt].match(/^1\.\.(\d+)/)[1]) === points
    && points >= subtests
    && isCompleteNodeTapSummary(after);
}

// Console lines Node's own reporters print for a run that executed nothing: blank lines, spec-reporter "ℹ" counts and TAP
// structure. Anything else beside a nonzero exit is unexplained output, so the run is not deterministic test shape.
const NODE_SUMMARY_CONSOLE_LINE = /^\s*$|^ℹ |^TAP version \d+\s*$|^1\.\.\d+\s*$|^# \w+ \d+(?:\.\d+)?\s*$/;
const onlyNodeSummaryOutput = (diagnostics) => diagnostics.split("\n").every((line) => NODE_SUMMARY_CONSOLE_LINE.test(line));

const hasNodeRunnerFailure = (report) => /(?:^|\n)\s*not ok \d+ - /.test(normalizedOutput(report))
  || NODE_RUNNER_DIAGNOSTIC.test(runnerDiagnostics(report));

const isCleanCompleteEmptyNodeTap = (report) => isCompleteNodeTap(report) && !hasNodeRunnerFailure(report);

function unresolvedKind({ resultReason, exit, timedOut, killed, text: rawText, stderr, report, reportReadError, node, entries }) {
  const text = runnerDiagnostics(rawText);
  const nr = nonRunReason(text);
  const nrCategory = nr ? nr.replace(/\s*\("[\s\S]*$/, "") : null;
  const cleanTap = isCleanCompleteEmptyNodeTap(report);
  const infra = timedOut || killed || reportReadError === true || Boolean(entries?.wrappers > 0)
    || !Number.isInteger(exit) || exit === 126 || exit === 127 || exit > 128
    || infrastructureFailure(text) || OS_INFRA_RE.test(text) || MISSING_MODULE_RE.test(text) || COLLECTION_ERROR_RE.test(text)
    || Boolean(runnerOrScriptMissingReason(text))
    || nonRunCategories(text).some((category) => !ZERO_TESTS_NON_RUN.has(category))
    || (Boolean(node && entries) && !cleanTap)
    || (Boolean(nr) && !ZERO_TESTS_NON_RUN.has(nrCategory));
  if (infra) return "infra";
  const refusal = Boolean(nodeReporterRefusal(text));
  if (typeof stderr === "string" ? hasUnexplainedStderrLine(stderr, refusal) : !refusal && hasUnexplainedErrorLine(text)) return "infra";
  if (refusal) return "test_shape";
  const testShape = (Boolean(nr) && ZERO_TESTS_NON_RUN.has(nrCategory) && !node)
    || Boolean(node && entries && entries.wrappers === 0 && entries.executed === 0 && cleanTap
      && (exit === 0 || onlyNodeSummaryOutput(text)))
    || (resultReason === "test report does not agree with exit status"
      && ((node && entries && entries.wrappers === 0 && cleanTap && onlyNodeSummaryOutput(text)) || (!node && exit === 0)));
  return testShape ? "test_shape" : "infra";
}

const PYTEST_COUNT = String.raw`\d+ [a-z]+(?: [a-z]+)*`;
const PYTEST_OUTCOME = String.raw`\d+ (?:failed|passed|skipped|deselected|xfailed|xpassed|warnings?|errors?|rerun)`;
const CLOSING_LINE = new RegExp([
  String.raw`(?:=+ )?(?:(?:no|\d+(?:/\d+)?) tests? (?:ran|collected)[^\n]*|(?=[^\n]*\b${PYTEST_OUTCOME}(?:,| in ))${PYTEST_COUNT}(?:, ${PYTEST_COUNT})*) in \d+(?:\.\d+)?s(?: \([\d:, a-z]+\))?(?: =+)?`,
  String.raw`Tests: \d+, Assertions: \d+[^\n]*`,
  String.raw`OK \(\d+ tests?[^\n]*`,
  String.raw`No tests executed!`,
  String.raw`Tests:[ \t]+[^\n]*\d+ total`,
  String.raw`No (?:tests|failed test) found[^\n]*`,
].map((line) => `^${line}[ \\t]*$`).join("|"), "gm");
const JSON_OBJECT = /(?:^\{|\{(?=\s*"num))(?:[^\n]*\}[ \t]*$|[ \t]*\n[\s\S]*?^\}[ \t]*$)/gm;
const NAMES_JEST = /(?:^|[\s/:;&|("'])jest(?:\.js)?(?=$|[\s@;&|)"'])/;
const JEST_BLOCK = /^ {2}● (?=\S)/m;
const JEST_BLOCK_OF_NO_TEST = /^(?:Console|Test suite failed to run|Cannot log after tests are done[^\n]*)[ \t]*\n/;
const STACK_FRAME = /^\s+at \S.*(?:\)|:\d+)\s*$/;
const FRAME_PLACE = /^\s+at (?:.* \()?(?:async )?(.+):(\d+):(\d+)\)?\s*$/;

const NON_CODE = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|(?<=(?:^|[(,=:[!&|?{;>+*%~^-]|\b(?:return|typeof|case|void|await|yield))\s*)\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*/g;
const HOOK_OR_TEST_CALL = /(?<![\w$.])(beforeAll|beforeEach|before|afterEach|afterAll|test|it)((?:\s*\.\s*\w+)*)\s*(?=\()/g;
const RUNNING_MODIFIERS = /^(?:\s*\.\s*(?:only|each|concurrent))*$/;

const FUNCTION_HEAD = /^\s*(?:async\b\s*)?(?:function\b\s*\*?\s*[\w$]*\s*|[\w$]+\s*(?==>))?/;
const BLOCK_AHEAD = /^(?:\s*:[^=(){}]*)?\s*(?=\{)/;
const ARROW = /^(?:\s*:[^=(){}]*)?\s*=>\s*/;

function closingBracket(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if ("([{".includes(code[i])) depth++;
    else if (")]}".includes(code[i]) && --depth === 0) return i;
  }
  return -1;
}

// The second argument of the call's last argument list: `test.each(table)(name, body)` has two lists.
function secondArgument(code, open) {
  const close = closingBracket(code, open);
  if (close < 0) return null;
  const nextList = code.slice(close + 1).match(/^\s*\(/);
  if (nextList) return secondArgument(code, close + nextList[0].length);
  const commas = [];
  for (let i = open + 1; i < close; i++) {
    if ("([{".includes(code[i])) i = closingBracket(code, i);
    else if (code[i] === ",") commas.push(i);
  }
  return commas.length ? { start: commas[0] + 1, end: commas[1] ?? close } : null;
}

// Where the test's body stands. Null unless a function written there is the whole second argument: any code around it runs
// while the test is registered and can register a hook.
function bodySpan(code, open) {
  const argument = secondArgument(code, open);
  if (!argument) return null;
  const { start, end } = argument;
  const [head] = code.slice(start, end).match(FUNCTION_HEAD);
  let at = start + head.length;
  if (code[at] === "(") at = closingBracket(code, at) + 1;
  const beforeBody = code.slice(at, end).match(/\bfunction\b/.test(head) ? BLOCK_AHEAD : ARROW);
  if (!beforeBody) return null;
  at += beforeBody[0].length;
  if (code[at] !== "{") return { start: at, end };
  const close = closingBracket(code, at);
  return code.slice(close + 1, end).trim() === "" ? { start: at, end: close } : null;
}

function inTestBody(source, line, column) {
  const code = source.replace(NON_CODE, (text) => text.replace(/[^\n]/g, " "));
  const rows = code.split("\n");
  if (line < 1 || column < 1 || column > (rows[line - 1]?.length ?? 0)) return false;
  const position = rows.slice(0, line - 1).reduce((sum, row) => sum + row.length + 1, 0) + column - 1;
  const call = [...code.matchAll(HOOK_OR_TEST_CALL)].findLast((match) => match.index < position);
  if (!call || !["test", "it"].includes(call[1]) || !RUNNING_MODIFIERS.test(call[2])) return false;
  const body = bodySpan(code, call.index + call[0].length);
  return body !== null && position >= body.start && position < body.end;
}

// A failure can hold several stacks (an error and its cause, or one that its message quotes): each must lead to a test's body.
function failedInTestBody(failure, paths, source) {
  const outermost = [];
  let inStack = false;
  for (const row of failure.split("\n")) {
    if (!STACK_FRAME.test(row)) { inStack = false; continue; }
    if (!inStack) outermost.push(null);
    inStack = true;
    const [, place, line, column] = row.match(FRAME_PLACE) ?? [];
    if (paths.includes(place)) outermost[outermost.length - 1] = [Number(line), Number(column)];
  }
  return outermost.length > 0 && outermost.every((frame) => frame && inTestBody(source, ...frame));
}

const labelledCount = (line, label) => Number(line.match(new RegExp(String.raw`(\d+) ${label}(?=,| in )`))?.[1] ?? 0);

function phpunitCounts(line) {
  const { Tests, Assertions, Failures = 0, ...others } = Object.fromEntries(
    [...line.matchAll(/([A-Z][A-Za-z ]*): (\d+)/g)].map(([, label, count]) => [label, Number(count)]));
  const notPassed = Object.entries(others).reduce((sum, [label, count]) => sum + (/(?:Deprecations|Notices)$/.test(label) ? 0 : count), Failures);
  return { passed: Math.max(0, Tests - notPassed), failed: Failures, red: Failures > 0 || others.Errors > 0 };
}

// Jest also reports a failed test when a hook threw and its body never started, so `failures` ([test, text] pairs) count
// only with a stack that leads to a body, and once for each test.
function jestCounts({ passed, reported, red, failures, paths, source }) {
  const bodies = typeof source !== "string" ? [] : failures.filter(([, text]) => failedInTestBody(text, paths, source)).map(([test]) => test);
  return { passed, failed: Math.min(new Set(bodies).size, reported), red };
}

function jestReportCounts(report, file, source) {
  const results = Array.isArray(report.testResults) ? report.testResults : [];
  const ownNames = results.map((result) => result?.name).filter((name) => typeof name === "string" && file && name.endsWith(`/${file}`));
  const failures = results.flatMap((result) => result?.assertionResults ?? [])
    .flatMap((test) => test?.status === "failed" ? (test.failureMessages ?? []).map((message) => [test.fullName ?? test.title, String(message)]) : []);
  const reported = Number(report.numFailedTests) || 0;
  return jestCounts({ passed: Number(report.numPassedTests) || 0, reported, red: reported > 0 || report.success === false,
    failures, paths: [file, ...(ownNames.length === 1 ? ownNames : [])].filter(Boolean), source });
}

// Vitest writes the same report under Jest's names, but never `numRuntimeErrorTestSuites`. A report that cannot be read is
// given as an empty one, a run without a test.
function jestReports(text, cmd) {
  const reportsIn = (part) => part.match(/"numTotalTests"\s*:/g)?.length ?? 0;
  let unread = reportsIn(text);
  if (!unread || !(NAMES_JEST.test(cmd) || text.includes('"numRuntimeErrorTestSuites"'))) return [];
  const reports = [...text.matchAll(JSON_OBJECT)].flatMap(([json]) => {
    try {
      const report = JSON.parse(json);
      if (!Number.isInteger(report.numTotalTests)) return [];
      unread -= reportsIn(json);
      return [report];
    } catch { return []; }
  });
  return unread > 0 ? [...reports, {}] : reports;
}

// `before` is the output between the previous closing line and this one: Jest prints a run's failures there.
function closingLineCounts(line, before, file, source) {
  if (/^Tests: \d+, Assertions: /.test(line)) return phpunitCounts(line);
  if (line.startsWith("OK (")) return { passed: Number(line.match(/\d+/)[0]), failed: 0, red: false };
  const passed = labelledCount(line, "passed"), reported = labelledCount(line, "failed");
  if (!line.startsWith("Tests:")) return { passed, failed: reported, red: reported + labelledCount(line, "errors?") > 0 };
  const failures = before.split(JEST_BLOCK).slice(1)
    .filter((block) => !JEST_BLOCK_OF_NO_TEST.test(block)).map((block) => [block.split("\n")[0].trim(), block]);
  return jestCounts({ passed, reported, red: reported > 0, failures, paths: file ? [file] : [], source });
}

// What a pytest, PHPUnit or Jest output says of its run: the tests that passed, the ones whose body failed, and whether it
// reports any failure or error. Each closing line and each of Jest's JSON reports is judged alone, and all must say the
// same; else no test is counted. Null when the output holds none of them.
function reportedCounts(output, cmd, file, source) {
  const text = normalizedOutput(output);
  const closings = [...text.matchAll(CLOSING_LINE)];
  const runs = [
    ...closings.map(({ 0: line, index }, i) => {
      const previous = closings[i - 1];
      return closingLineCounts(line, text.slice(previous ? previous.index + previous[0].length : 0, index), file, source);
    }),
    ...jestReports(text, String(cmd ?? "")).map((report) => jestReportCounts(report, file, source)),
  ];
  if (!runs.length) return null;
  return runs.every((run) => isDeepStrictEqual(run, runs[0])) ? runs[0] : { passed: 0, failed: 0, red: true };
}

// `report` is the machine-readable TAP the harness asked Node for (nodeReportFlags). A Node run is classified from it
// alone: its console text can be imitated by a test's own output or by a wrapper's, so it never credits a run. A Node run
// without that report (not asked for, Node too old, the file missing or empty) is unresolved.
// With `monotonicGate`, every unresolved result also carries `unresolved_kind`: "infra" | "test_shape" (infra first, fail closed).
// `stderr` is the run's stderr alone (`text` stays the combined output): with `monotonicGate`, any stderr line other than a
// Node process warning or Node's own reporter refusal makes the kind "infra". Without `stderr`, error lines in `text` do.
// `file` and `source` are the path and the text of the reviewer's test: a failure that Jest reports counts only with both.
// A pytest, PHPUnit or Jest output is counted by reportedCounts alone; checkResult counts the other runners.
export function classifyRun({ phase, cmd, exit, timedOut, killed, text, stderr, report, reportReadError = false, monotonicGate = false, file, source }) {
  text = String(text ?? "");
  // Node-or-not from the harness's evidence only (the report, else the recorded command), never from the console text
  const node = Boolean(report) || isNodeRun(cmd);
  const entries = node ? nodeFailedEntries(report) : null;
  let executed, failed;
  if (node) {
    executed = entries?.executed ?? 0;
    failed = (entries?.bodies ?? 0) > 0;
  } else {
    const run = reportedCounts(text, cmd, file, source);
    executed = run ? run.passed + run.failed
      : checkResult({ cmd, check_kind: "behavioral_test", require_ran: true }, { exit }, { output: text }).executed_count;
    failed = run && exit !== 0 ? run.failed > 0 : Boolean(run?.red) || reportedTestFailure(text);
  }
  const missingModule = /^(?:# )?(?:Error(?: \[ERR_MODULE_NOT_FOUND\])?: Cannot find (?:module|package)|\s*code: ['"](?:ERR_)?MODULE_NOT_FOUND['"])/m.test(text);
  const refusal = nodeReporterRefusal(text);
  const unresolved = (reason, count) => monotonicGate !== true ? { class: "unresolved", reason, executed: count }
    : { class: "unresolved", reason, executed: count, unresolved_kind: unresolvedKind({ resultReason: reason, exit, timedOut, killed, text, stderr, report, reportReadError, node, entries }) };
  const reason = timedOut || killed ? "execution timed out or was terminated"
    : !Number.isInteger(exit) || exit === 126 || exit === 127 || exit > 128 ? "test command did not execute normally"
    : refusal ? refusal
    : node && !entries ? "no machine-readable Node test report"
    : nonRunReason(text) || (infrastructureFailure(text) || missingModule ? "infrastructure failure" : null) || (!(executed > 0) ? "no executed tests reported" : null);
  if (reason) return unresolved(reason, executed ?? 0);
  const validate = phase === "validate";
  if (exit === 0 && !failed) return { class: validate ? "refuted" : "passed", executed };
  if (exit !== 0 && failed) return { class: validate ? "confirmed" : "failed", executed };
  return unresolved("test report does not agree with exit status", executed);
}

// Runner options whose next word is a value (a project or working directory, a config, a name filter), not a file the
// command runs: `uv run --project harness pytest harness/tests/test_x.py` names one file, not two. Their `--opt=value`
// form is one word and never looks like a path. A bare directory positional still counts (it makes the runner run more).
const VALUE_OPTIONS = new Set([
  // uv, npm, pnpm, yarn, bun, cargo, go
  "--project", "--directory", "--with", "--python", "--group", "--extra", "--package", "--env-file",
  "--prefix", "-w", "--workspace", "-C", "--dir", "--filter", "--cwd", "--manifest-path", "-run",
  // vitest and jest (also behind `encore test` and `npm test --`), pytest
  "-t", "--testNamePattern", "--reporter", "--outputFile", "--config", "-c", "--root", "-r",
  "-k", "-m", "-p", "-o", "--rootdir", "--confcutdir", "--basetemp",
]);

export function cmdProblem(cmd, file, { isTest, exists }) {
  const tokens = cmd.match(/[^\s"';&|]+|"[^"]*"|'[^']*'/g) ?? [];
  const words = tokens.map((token) => token.replace(/^['"]|['"]$/g, "").replace(/^\.\//, ""));
  // drop each option value (the word after a VALUE_OPTIONS flag) unless it is the oracle itself
  const paths = words.filter((word, i) => i === 0 || !VALUE_OPTIONS.has(words[i - 1]) || word === file || word.startsWith("-"));
  if (!paths.includes(file)) return "reproduction command does not explicitly name its oracle file";
  if (paths.some((token) => token !== file && (isTest(token) || exists(token))))
    return "reproduction command names another test or repository file";
  return null;
}

export function creditProblem({ record, receiptBytes, expect }) {
  if (!record || !Buffer.isBuffer(receiptBytes)) return "missing tracker receipt";
  if (evidenceDigest(receiptBytes) !== record.receipt_sha256) return "receipt hash mismatch";
  let receipt;
  try { receipt = JSON.parse(receiptBytes.toString("utf8")); }
  catch { return "invalid receipt JSON"; }
  const oracle = receipt?.repro;
  const hasKeys = (value, keys) => Boolean(value && typeof value === "object" && keys.every((key) => Object.hasOwn(value, key)));
  if (!hasKeys(receipt, RECEIPT_TOP_KEYS) || !hasKeys(oracle, RECEIPT_REPRO_KEYS)
    || typeof oracle.oracle_path !== "string" || !Number.isInteger(oracle.executed) || oracle.executed < 0)
    return "missing reproduction receipt fields";
  for (const [name, actual, expected] of [
    ["evidence id", receipt.evidence_id, record.evidence_id],
    ["claim", receipt.claim, reproClaim(oracle.task, oracle.id)],
    ["expected claim", receipt.claim, expect.claim],
    ["oracle path", oracle.oracle_path, expect.oracle_path],
    ["oracle digest", oracle.oracle_sha256, expect.oracle_sha256],
    ["head", receipt.source?.heads, expect.heads],
    ["attempt", oracle.attempt, expect.attempt],
    ["phase", oracle.phase, expect.phase],
    ["environment", receipt.environment_sha256, expect.environment_sha256],
    ["class", oracle.class, record.class],
  ]) if (expected === undefined || !isDeepStrictEqual(actual, expected)) return `receipt ${name} mismatch`;
  if (expect.pass && (receipt.outcome !== "verified" || oracle.class !== "passed" || oracle.executed < 1))
    return receipt.reason || "reproduction did not pass with an executed test";
  return null;
}
