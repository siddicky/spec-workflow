import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { checkResult, nonRunReason, infrastructureFailure, reportedTestFailure, nodeFailedEntries } from "../bin/check-delta.mjs";

export const reproClaim = (task, id) => `repro:${task}/${id}`;
export const RECEIPT_TOP_KEYS = ["evidence_id", "claim", "source", "environment_sha256", "outcome", "repro"];
export const RECEIPT_REPRO_KEYS = ["task", "id", "oracle_path", "oracle_sha256", "phase", "attempt", "class", "executed"];

export const evidenceDigest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function classifyRun({ phase, cmd, exit, timedOut, killed, text }) {
  const { executed_count: count, runner_adapter: adapter } = checkResult(
    { cmd, check_kind: "behavioral_test", require_ran: true }, { exit }, { output: text });
  const nodeCounts = adapter === "node-tap" ? [...text.matchAll(/^(?:#|ℹ) (?:pass|fail) (\d+)\s*$/gm)] : [];
  const counted = nodeCounts.length ? Math.min(count, nodeCounts.reduce((sum, row) => sum + Number(row[1]), 0)) : count;
  // A failed file wrapper (a parse error, a throw at import, a non-zero process.exitCode) is no executed test body.
  const nodeFailed = nodeFailedEntries(text);
  const executed = nodeFailed && Number.isInteger(counted) ? Math.max(0, counted - nodeFailed.wrappers) : counted;
  const missingModule = /^(?:# )?(?:Error(?: \[ERR_MODULE_NOT_FOUND\])?: Cannot find (?:module|package)|\s*code: ['"](?:ERR_)?MODULE_NOT_FOUND['"])/m.test(text);
  const reason = timedOut || killed ? "execution timed out or was terminated"
    : !Number.isInteger(exit) || exit === 126 || exit === 127 || exit > 128 ? "test command did not execute normally"
    : nonRunReason(text) || (infrastructureFailure(text) || missingModule ? "infrastructure failure" : null) || (!(executed > 0) ? "no executed tests reported" : null);
  if (reason) return { class: "unresolved", reason, executed: executed ?? 0 };
  // a Node report fails only through a real test body that failed, never through a file wrapper alone
  const failed = reportedTestFailure(text) && (!nodeFailed || nodeFailed.bodies > 0);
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
