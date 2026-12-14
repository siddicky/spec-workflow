import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { checkResult, nonRunReason, infrastructureFailure, reportedTestFailure, nodeFailedEntries, isNodeRun, nodeReporterRefusal, outsideTestTitles, runnerOrScriptMissingReason, nonRunCategories } from "../bin/check-delta.mjs";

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
const NODE_REPORTER_SOURCE = (lock) => `import fs from "node:fs";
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
export default async function* (source) {
  if (!owner) { for await (const _ of source); return; }
  yield* tap(marked(source));
}
`;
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
// value to append to `inherited`, `own` only the preload and this report's reporter pair.
export function nodeReportFlags(dir, cmd, url, join, inherited) {
  const report = join(dir, "report.tap");
  const reporter = join(dir, "reporter.mjs");
  const preload = join(dir, "preload.mjs");
  const q = (v) => JSON.stringify(v); // NODE_OPTIONS reads a double-quoted value as one argument
  const own = [`--import ${q(url(preload))}`, `--test-reporter=${q(url(reporter))}`, `--test-reporter-destination=${q(report)}`];
  const flags = reporterBlock(own, reporterFlags(inherited), reporterFlags(cmd));
  return { report, own, flags: flags.join(" "), files: [
    { path: reporter, source: NODE_REPORTER_SOURCE(join(dir, "owner")) },
    { path: preload, source: NODE_PRELOAD_SOURCE },
  ] };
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

const TERMINAL_CONTROL = /\x1b(?:\[[0-?]*[ -\/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])|\x9b[0-?]*[ -\/]*[@-~]|\r(?!\n)|[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g;
const normalizedOutput = (text) => String(text ?? "").replace(/\r\n/g, "\n").replace(TERMINAL_CONTROL, "");
const ZERO_TESTS_NON_RUN = new Set([
  "no tests ran", "zero tests collected", "every test was deselected", "zero tests ran", "no tests to run",
  "no tests were executed", "the test file contains no test", "zero examples ran",
]);
const OS_INFRA_RE = /\b(?:EACCES|EPERM|ENOMEM|ENOSPC|EMFILE|ENFILE|EROFS|ETIMEDOUT|ECONNRESET|EHOSTUNREACH)\b|permission denied|out of memory|cannot allocate memory/i;
const MISSING_MODULE_RE = /\bCannot find (?:module|package)\b|\b(?:ERR_)?MODULE_NOT_FOUND\b/;

const NODE_RUNNER_DIAGNOSTIC = /\b(?:testTimeoutFailure|hookFailed)\b|failureType:|^\s*# cancelled [1-9]/im;

// Node's TAP reporter closes a run with its final top-level plan, after every top-level point, followed by the "# tests N"
// summary. A "1..0" a file prints before its own entry, or a stream cut off before the summary, is not that close.
function isCompleteNodeTap(report) {
  const lines = normalizedOutput(report).split("\n");
  if (!/^TAP version \d+\s*$/.test(lines[0])) return false;
  const planAt = lines.findLastIndex((line) => /^1\.\.\d+\s*$/.test(line));
  if (planAt < 0) return false;
  const points = lines.filter((line) => /^(?:not )?ok \d+ - /.test(line)).length;
  const subtests = lines.filter((line) => /^# Subtest: /.test(line)).length;
  const after = lines.slice(planAt + 1);
  return Number(lines[planAt].match(/^1\.\.(\d+)/)[1]) === points
    && points >= subtests
    && !after.some((line) => /^(?:(?:not )?ok \d+ - |# Subtest: |1\.\.\d+)/.test(line))
    && after.some((line) => /^# tests \d+\s*$/.test(line));
}

const hasNodeRunnerFailure = (report) => /(?:^|\n)\s*not ok \d+ - /.test(normalizedOutput(report))
  || NODE_RUNNER_DIAGNOSTIC.test(outsideTestTitles(normalizedOutput(report)));

const isCleanCompleteEmptyNodeTap = (report) => isCompleteNodeTap(report) && !hasNodeRunnerFailure(report);

function unresolvedKind({ resultReason, exit, timedOut, killed, text: rawText, report, reportReadError, node, entries, missingModule, refusal }) {
  const text = normalizedOutput(rawText);
  const visible = outsideTestTitles(text);
  const nr = nonRunReason(text);
  const nrCategory = nr ? nr.replace(/\s*\("[\s\S]*$/, "") : null;
  const cleanTap = isCleanCompleteEmptyNodeTap(report);
  const infra = timedOut || killed || reportReadError === true || Boolean(entries?.wrappers > 0)
    || !Number.isInteger(exit) || exit === 126 || exit === 127 || exit > 128
    || infrastructureFailure(text) || OS_INFRA_RE.test(visible)
    || missingModule || MISSING_MODULE_RE.test(visible) || Boolean(runnerOrScriptMissingReason(text))
    || nonRunCategories(text).some((category) => !ZERO_TESTS_NON_RUN.has(category))
    || (Boolean(node && entries) && !cleanTap)
    || (Boolean(nr) && !ZERO_TESTS_NON_RUN.has(nrCategory));
  if (infra) return "infra";
  const testShape = Boolean(refusal)
    || (Boolean(nr) && ZERO_TESTS_NON_RUN.has(nrCategory) && !node)
    || Boolean(node && exit === 0 && entries && entries.wrappers === 0 && entries.executed === 0 && cleanTap)
    || (resultReason === "test report does not agree with exit status"
      && ((node && entries && entries.wrappers === 0 && cleanTap) || (!node && exit === 0)));
  return testShape ? "test_shape" : "infra";
}

// `report` is the machine-readable TAP the harness asked Node for (nodeReportFlags). A Node run is classified from it
// alone: its console text can be imitated by a test's own output or by a wrapper's, so it never credits a run. A Node run
// without that report (not asked for, Node too old, the file missing or empty) is unresolved.
// With `monotonicGate`, every unresolved result also carries `unresolved_kind`: "infra" | "test_shape" (infra first, fail closed).
export function classifyRun({ phase, cmd, exit, timedOut, killed, text, report, reportReadError = false, monotonicGate = false }) {
  text = String(text ?? "");
  // Node-or-not from the harness's evidence only (the report, else the recorded command), never from the console text
  const node = Boolean(report) || isNodeRun(cmd);
  const entries = node ? nodeFailedEntries(report) : null;
  let executed, failed;
  if (node) {
    executed = entries?.executed ?? 0;
    failed = (entries?.bodies ?? 0) > 0;
  } else {
    executed = checkResult({ cmd, check_kind: "behavioral_test", require_ran: true }, { exit }, { output: text }).executed_count;
    failed = reportedTestFailure(text);
  }
  const missingModule = /^(?:# )?(?:Error(?: \[ERR_MODULE_NOT_FOUND\])?: Cannot find (?:module|package)|\s*code: ['"](?:ERR_)?MODULE_NOT_FOUND['"])/m.test(text);
  const refusal = nodeReporterRefusal(text);
  const unresolved = (reason, count) => monotonicGate !== true ? { class: "unresolved", reason, executed: count }
    : { class: "unresolved", reason, executed: count, unresolved_kind: unresolvedKind({ resultReason: reason, exit, timedOut, killed, text, report, reportReadError, node, entries, missingModule, refusal }) };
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

export function cmdProblem(cmd, file, { isTest, exists }) {
  const tokens = cmd.match(/[^\s"';&|]+|"[^"]*"|'[^']*'/g) ?? [];
  const paths = tokens.map((token) => token.replace(/^['"]|['"]$/g, "").replace(/^\.\//, ""));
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
