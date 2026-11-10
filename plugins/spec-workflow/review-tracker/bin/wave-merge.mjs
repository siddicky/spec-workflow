#!/usr/bin/env node
// wave-merge — merge one wave's done lane branches into the integration branch, in manifest order,
// then run the verification, merge and lane-local checks on the merged head. Deterministic, no
// model calls. A conflicting lane is recorded and aborted; the merge continues with the next lane.
//
// Exit: 0 ran to completion (the verdict is in result.json), 75 another live instance holds
// <out-dir>/merge.pid, 1 infrastructure failure (result.json carries "error"), 128+n on signal n.
import fs from "node:fs";
import path from "node:path";
import {
  AS_SPEC_RALPH, InfraError, assertWorktree, branchExists, checkList, git, headSha, mergeInProgress, readJson,
  required, runCheck, runMain, seconds,
} from "./lane-iter.mjs";

const FLAGS = ["repo", "worktree", "branch", "manifest", "out-dir", "path-env", "check-timeout-sec"];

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

function readManifest(file) {
  const m = readJson(file, "manifest");
  if (!m || !Array.isArray(m.lanes) || !m.lanes.every((l) => l && typeof l.id === "string" && typeof l.branch === "string" && l.branch))
    throw new InfraError(`manifest ${file}: want "lanes": [{"id","task_id","branch"}]`);
  const checks = m.checks ?? {};
  return {
    wave: m.wave,
    lanes: m.lanes,
    verification: checkList(checks.verification, `manifest ${file} checks.verification`),
    merge: checkList(checks.merge, `manifest ${file} checks.merge`),
    local: checkList(checks.local, `manifest ${file} checks.local`),
    baseline: m.baseline === true,
  };
}

// Back to a clean HEAD: a run killed mid-merge (or a lane that just conflicted) leaves MERGE_HEAD and
// a half-merged tree behind.
function resetWorktree(wt) {
  if (mergeInProgress(wt)) git(wt, ["merge", "--abort"], null);
  git(wt, ["reset", "--hard"]);
  git(wt, ["clean", "-fd"]);
  if (mergeInProgress(wt)) throw new InfraError(`cannot clear the merge in progress in ${wt}`);
}

function mergeLane(wt, wave, lane, outcome) {
  const entry = { lane: lane.id, branch: lane.branch };
  if (!branchExists(wt, lane.branch)) return outcome.errors.push({ ...entry, error: "branch does not exist" });
  const ancestor = git(wt, ["merge-base", "--is-ancestor", lane.branch, "HEAD"], null);
  if (ancestor.status === 0) return outcome.already.push(entry);
  if (ancestor.status !== 1) return outcome.errors.push({ ...entry, error: ancestor.err || `git merge-base exited ${ancestor.status}` });
  const task = lane.task_id === undefined ? "" : ` (${lane.task_id})`;
  const r = git(wt, [...AS_SPEC_RALPH, "merge", "--no-ff", "--no-verify", "-m", `spec-ralph wave ${wave}: merge ${lane.id}${task}`, lane.branch], null);
  if (r.status === 0) return outcome.merged.push({ ...entry, sha: headSha(wt) });
  const files = git(wt, ["diff", "--name-only", "--diff-filter=U"]).out.split("\n").filter(Boolean);
  resetWorktree(wt);
  if (files.length) outcome.conflicts.push({ ...entry, files });
  else outcome.errors.push({ ...entry, error: (r.err || r.out).slice(-2000) || `git merge exited ${r.status}` });
}

async function waveMerge(flags, outDir, partial) {
  required(flags, ["repo", "worktree", "branch", "manifest", "path-env"]);
  const [repo, wt, manifestFile] = ["repo", "worktree", "manifest"].map((k) => path.resolve(flags[k]));
  const { branch, "path-env": pathEnv } = flags;
  const timeoutSec = seconds(flags, "check-timeout-sec", 600);
  const manifest = readManifest(manifestFile);
  partial.wave = manifest.wave;

  git(repo, ["worktree", "prune"]);
  if (!fs.existsSync(wt)) git(repo, ["worktree", "add", wt, branch]);
  assertWorktree(wt, branch);
  resetWorktree(wt);

  const base_sha = (partial.base_sha = headSha(wt));
  // Verification baseline (first wave only): the repo-wide checks on the code before any lane lands.
  let baseline = null;
  if (manifest.baseline) {
    baseline = [];
    for (const [k, c] of manifest.verification.entries()) {
      const log = path.join(outDir, `baseline-${k + 1}.log`);
      const r = await runCheck(c.cmd, { cwd: wt, pathEnv, timeoutSec, log });
      baseline.push({ cmd: c.cmd, exit: r.exit, timed_out: r.timed_out, log, sigs: r.exit === 0 ? [] : failureSignatures(log) });
    }
    resetWorktree(wt);
  }
  const outcome = { merged: [], already: [], conflicts: [], errors: [] };
  for (const lane of manifest.lanes) mergeLane(wt, manifest.wave, lane, outcome);
  const head_sha = (partial.head_sha = headSha(wt));

  const ran = new Map(); // cmd -> result: a command shared by several entries runs once
  const runAll = async (list, prefix) => {
    const results = [];
    for (const [k, c] of list.entries()) {
      if (!ran.has(c.cmd))
        ran.set(c.cmd, await runCheck(c.cmd, { cwd: wt, pathEnv, timeoutSec, log: path.join(outDir, `${prefix}-${k + 1}.log`) }));
      results.push({ ...c, ...ran.get(c.cmd) });
    }
    return results;
  };
  const verification = (await runAll(manifest.verification, "vcheck")).map((c) => (c.exit === 0 ? c : { ...c, sigs: failureSignatures(c.log) }));
  const merge_checks = await runAll(manifest.merge, "mcheck");
  const local_checks = await runAll(manifest.local, "lcheck");
  return {
    wave: manifest.wave,
    base_sha,
    head_sha,
    ...(baseline && { baseline }),
    ...outcome,
    verification,
    merge_checks,
    local_checks,
    all_checks_passed: [...verification, ...merge_checks, ...local_checks].every((c) => c.exit === 0),
  };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname))
  runMain({ name: "wave-merge", pidfile: "merge.pid", flagNames: FLAGS, body: waveMerge });
