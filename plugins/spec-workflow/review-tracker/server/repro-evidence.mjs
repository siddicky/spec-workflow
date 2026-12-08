import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { checkResult, nonRunReason, infrastructureFailure, reportedTestFailure, nodeFailedEntries, isNodeRun } from "../bin/check-delta.mjs";

export const reproClaim = (task, id) => `repro:${task}/${id}`;
export const RECEIPT_TOP_KEYS = ["evidence_id", "claim", "source", "environment_sha256", "outcome", "repro"];
export const RECEIPT_REPRO_KEYS = ["task", "id", "oracle_path", "oracle_sha256", "phase", "attempt", "class", "executed"];

export const evidenceDigest = (bytes) => createHash("sha256").update(bytes).digest("hex");

// The machine-readable Node report of a reproduction run. A Node run is classified only from it (classifyRun, reproVerdict),
// never from its console text. Every place that runs a reproduction asks Node for it the same way: NODE_OPTIONS is extended
// (appended to; the attester's command is never rewritten) so the Node test runner also writes TAP to a private file. On the
// host that is lane-iter's nodeReportEnv; in a container, nodeReportContainerScript below, run by the deployment store.
//   - The reporter is Node's own TAP reporter over the event stream, with two changes: a test's stdout and stderr are dropped
//     (a test cannot print an entry into the report), and a file-level entry (the one Node adds for a test file's process:
//     a parse error, a throw at import, a non-zero process.exitCode, a file that registered no test) is typed 'file'. Under
//     process isolation Node relays every real test of a file from the file's process, with `entryFile` set; the file-level
//     entry lacks it. Without process isolation (`--test-isolation=none`) a file cannot be told from a test, so every
//     top-level entry is typed 'file' and the run is never credited.
//   - Node pairs each --test-reporter with a --test-reporter-destination, NODE_OPTIONS first. With no reporter in the command,
//     the default (spec) reporter stays on stdout; with one reporter and no destination in the command, it gets stdout as
//     Node would have given it. Anything else Node refuses, and the run, with no report, is never credited.
//   - Only the first runner owns the file: the preload takes NODE_OPTIONS back to what it was inside a test runner and its
//     test files, so a test that starts another runner does not inherit it, and a reporter that is not first writes nothing
//     (the file then reads as no report).
const NODE_REPORTER_SOURCE = (lock) => `import fs from "node:fs";
import { tap } from "node:test/reporters";
const args = [...process.execArgv, ...String(process.env.NODE_OPTIONS ?? "").split(/\\s+/)];
const runner = args.includes("--test");
const shared = args.some((a, i) => /^--(?:experimental-)?test-isolation=none$/.test(a) || (/^--(?:experimental-)?test-isolation$/.test(a) && args[i + 1] === "none"));
let owner = false;
try { fs.closeSync(fs.openSync(${JSON.stringify(lock)}, "wx")); owner = true; } catch {}
async function* marked(source) {
  for await (const event of source) {
    if (event.type === "test:stdout" || event.type === "test:stderr") continue;
    if ((event.type === "test:pass" || event.type === "test:fail") && runner && event.data?.nesting === 0 && (shared || !event.data.entryFile))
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
// How many --test-reporter and --test-reporter-destination flags the command itself passes.
function reporterFlags(cmd) {
  const words = String(cmd ?? "").match(/[^\s"';&|()]+|"[^"]*"|'[^']*'/g) ?? [];
  let reporters = 0, destinations = 0;
  for (const raw of words) {
    const w = raw.replace(/^['"]|['"]$/g, "");
    if (/^--test-reporter-destination(?:=|$)/.test(w)) destinations++;
    else if (/^--test-reporter(?:=|$)/.test(w)) reporters++;
  }
  return { reporters, destinations };
}
// The files and NODE_OPTIONS flags that ask Node for the report in directory `dir` (absolute, private to this run). `url` turns
// a path into a file URL and `join` joins paths, both for the system the command runs on. -> { report, files: [{ path, source }], flags }
export function nodeReportFlags(dir, cmd, url, join) {
  const report = join(dir, "report.tap");
  const reporter = join(dir, "reporter.mjs");
  const preload = join(dir, "preload.mjs");
  const q = (v) => JSON.stringify(v); // NODE_OPTIONS reads a double-quoted value as one argument
  const { reporters, destinations } = reporterFlags(cmd);
  const flags = [`--import ${q(url(preload))}`, `--test-reporter=${q(url(reporter))}`, `--test-reporter-destination=${q(report)}`];
  if (reporters === 0 && destinations === 0) flags.push("--test-reporter=spec", "--test-reporter-destination=stdout");
  else if (reporters === 1 && destinations === 0) flags.push("--test-reporter-destination=stdout");
  return { report, flags: flags.join(" "), files: [
    { path: reporter, source: NODE_REPORTER_SOURCE(join(dir, "owner")) },
    { path: preload, source: NODE_PRELOAD_SOURCE },
  ] };
}
const shQuote = (v) => "'" + String(v).replaceAll("'", "'\\''") + "'";
// A POSIX sh script that runs `cmd` as `sh -c cmd` would, inside a container, with the report requested into `dir` (a fresh
// absolute POSIX path in the container). Its exit status is the command's. The caller reads `report` afterwards with its own
// exec, never from the command's output, and removes `dir`. The preload's restore value is computed in the container, whose
// NODE_OPTIONS the host cannot see: "" when it is unset, "=<value>" when it is set. -> { script, report, dir }
export function nodeReportContainerScript(cmd, dir) {
  const plan = nodeReportFlags(dir, cmd, (p) => "file://" + encodeURI(p), (a, b) => a.replace(/\/+$/, "") + "/" + b);
  const lines = ["umask 077", `mkdir -p -- ${shQuote(dir)} || exit 126`];
  for (const file of plan.files) lines.push(`printf '%s' ${shQuote(file.source)} > ${shQuote(file.path)} || exit 126`);
  lines.push(
    'SR_NODE_REPORT_RESTORE="${NODE_OPTIONS+=$NODE_OPTIONS}"',
    'NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }"' + shQuote(plan.flags),
    "export SR_NODE_REPORT_RESTORE NODE_OPTIONS",
    `exec sh -c ${shQuote(cmd)}`,
  );
  return { script: lines.join("\n") + "\n", report: plan.report, dir };
}

// `report` is the machine-readable TAP the harness asked Node for (nodeReportFlags). A Node run is classified from it
// alone: its console text can be imitated by a test's own output or by a wrapper's, so it never credits a run. A Node run
// without that report (not asked for, Node too old, the file missing or empty) is unresolved.
export function classifyRun({ phase, cmd, exit, timedOut, killed, text, report }) {
  text = String(text ?? "");
  const node = Boolean(report) || isNodeRun(cmd, text);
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
  const reason = timedOut || killed ? "execution timed out or was terminated"
    : !Number.isInteger(exit) || exit === 126 || exit === 127 || exit > 128 ? "test command did not execute normally"
    : node && !entries ? "no machine-readable Node test report"
    : nonRunReason(text) || (infrastructureFailure(text) || missingModule ? "infrastructure failure" : null) || (!(executed > 0) ? "no executed tests reported" : null);
  if (reason) return { class: "unresolved", reason, executed: executed ?? 0 };
  const validate = phase === "validate";
  if (exit === 0 && !failed) return { class: validate ? "refuted" : "passed", executed };
  if (exit !== 0 && failed) return { class: validate ? "confirmed" : "failed", executed };
  return { class: "unresolved", reason: "test report does not agree with exit status", executed };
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
