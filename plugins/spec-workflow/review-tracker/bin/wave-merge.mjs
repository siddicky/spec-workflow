#!/usr/bin/env node
// wave-merge — merge one wave's done lane branches into the integration branch, in manifest order,
// then run the verification, merge and lane-local checks on the merged head. Deterministic, no
// model calls. A conflicting lane is recorded and aborted; the merge continues with the next lane.
//
// A workspace run (several repos) passes a manifest with "repos": [{alias, repo, worktree, branch, lanes}] and no
// --repo/--worktree/--branch: every repo's _merge worktree is prepared, the Verification baseline runs, every repo's
// lanes merge, and only then do the checks run, each in the repo its command names (a leading SR_REPO=<alias>), with
// SPEC_RALPH_WS set to --workspace-root (the _merge worktrees laid out like the workspace) so a check can reach a
// sibling repo at its merged head. result.json then carries repos {alias: {base_sha, head_sha}}; every merged,
// already, conflict and error row names its repo.
//
// Exit: 0 ran to completion (the verdict is in result.json), 75 another live instance holds
// <out-dir>/merge.pid, 1 infrastructure failure (result.json carries "error"), 128+n on signal n.
import fs from "node:fs";
import path from "node:path";
import {
  AS_SPEC_RALPH, InfraError, assertWorktree, branchExists, checkList, git, headSha, mergeInProgress, readJson,
  required, runCheck, runMain, seconds,
} from "./lane-iter.mjs";
import { applyDelta, failureSignatures } from "./check-delta.mjs";

const FLAGS = ["repo", "worktree", "branch", "manifest", "out-dir", "path-env", "check-timeout-sec", "workspace-root"];
const SR_REPO_RE = /^SR_REPO=([A-Za-z0-9][A-Za-z0-9._-]*)\s+/;

// The failure-signature matcher and the delta verdict live in check-delta.mjs (lane-iter shares them).
export { failureSignatures };

function readManifest(file) {
  const m = readJson(file, "manifest");
  if (!m || !Array.isArray(m.lanes) || !m.lanes.every((l) => l && typeof l.id === "string" && typeof l.branch === "string" && l.branch))
    throw new InfraError(`manifest ${file}: want "lanes": [{"id","task_id","branch"}]`);
  const checks = m.checks ?? {};
  if (m.repos !== undefined) {
    if (!Array.isArray(m.repos) || !m.repos.length || !m.repos.every((r) => r && typeof r.alias === "string" && r.alias && [r.repo, r.worktree, r.branch].every((x) => typeof x === "string" && x) && Array.isArray(r.lanes)))
      throw new InfraError(`manifest ${file}: want "repos": [{"alias","repo","worktree","branch","lanes":[...]}]`);
    for (const r of m.repos)
      if (!r.lanes.every((l) => l && typeof l.id === "string" && typeof l.branch === "string" && l.branch)) throw new InfraError(`manifest ${file}: repos.${r.alias}.lanes: want [{"id","task_id","branch"}]`);
  }
  return {
    wave: m.wave,
    lanes: m.lanes,
    repos: m.repos ?? null,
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

function mergeLane(wt, wave, lane, outcome, alias = null) {
  const entry = { lane: lane.id, branch: lane.branch, ...(alias ? { repo: alias } : {}) };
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

// One worktree on the integration branch, clean: made if missing (its parent directories too), checked, reset.
function prepare(repo, wt, branch) {
  git(repo, ["worktree", "prune"]);
  if (!fs.existsSync(wt)) {
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    git(repo, ["worktree", "add", wt, branch]);
  }
  assertWorktree(wt, branch);
  resetWorktree(wt);
}

async function workspaceMerge(flags, outDir, partial, manifest) {
  required(flags, ["manifest", "path-env", "workspace-root"]);
  const pathEnv = flags["path-env"];
  const wsRoot = path.resolve(flags["workspace-root"]);
  const timeoutSec = seconds(flags, "check-timeout-sec", 600);
  const repos = manifest.repos.map((r) => ({ ...r, repo: path.resolve(r.repo), worktree: path.resolve(r.worktree) }));
  const byAlias = new Map(repos.map((r) => [r.alias, r]));
  for (const r of repos) prepare(r.repo, r.worktree, r.branch);
  const bases = Object.fromEntries(repos.map((r) => [r.alias, headSha(r.worktree)]));
  partial.repos = Object.fromEntries(repos.map((r) => [r.alias, { base_sha: bases[r.alias] }]));
  // a check runs in the repo its command names; one without SR_REPO in the workspace root
  const cwdOf = (cmd) => {
    const a = String(cmd).match(SR_REPO_RE)?.[1];
    if (a && !byAlias.has(a)) throw new InfraError(`check \`${cmd}\` names repo ${a}, which is not in the manifest`);
    return a ? byAlias.get(a).worktree : wsRoot;
  };
  const extraEnv = { SPEC_RALPH_WS: wsRoot };
  let baseline = null;
  if (manifest.baseline) {
    baseline = [];
    for (const [k, c] of manifest.verification.entries()) {
      const log = path.join(outDir, `baseline-${k + 1}.log`);
      const r = await runCheck(c.cmd, { cwd: cwdOf(c.cmd), pathEnv, extraEnv, timeoutSec, log });
      baseline.push({ cmd: c.cmd, exit: r.exit, timed_out: r.timed_out, log, sigs: r.exit === 0 ? [] : failureSignatures(log) });
    }
    for (const r of repos) resetWorktree(r.worktree);
  }
  const outcome = { merged: [], already: [], conflicts: [], errors: [] };
  for (const r of repos) for (const lane of r.lanes) mergeLane(r.worktree, manifest.wave, lane, outcome, r.alias);
  const heads = Object.fromEntries(repos.map((r) => [r.alias, headSha(r.worktree)]));
  for (const r of repos) partial.repos[r.alias].head_sha = heads[r.alias];
  const ran = new Map();
  const runAll = async (list, prefix) => {
    const results = [];
    for (const [k, c] of list.entries()) {
      if (!ran.has(c.cmd)) ran.set(c.cmd, await runCheck(c.cmd, { cwd: cwdOf(c.cmd), pathEnv, extraEnv, timeoutSec, log: path.join(outDir, `${prefix}-${k + 1}.log`) }));
      results.push(applyDelta(c, ran.get(c.cmd)));
    }
    return results;
  };
  const verification = (await runAll(manifest.verification, "vcheck")).map((c) => (c.exit === 0 ? c : { ...c, sigs: failureSignatures(c.log) }));
  const merge_checks = await runAll(manifest.merge, "mcheck");
  const local_checks = await runAll(manifest.local, "lcheck");
  return {
    wave: manifest.wave,
    base_sha: null,
    head_sha: null,
    repos: Object.fromEntries(repos.map((r) => [r.alias, { base_sha: bases[r.alias], head_sha: heads[r.alias] }])),
    ...(baseline && { baseline }),
    ...outcome,
    verification,
    merge_checks,
    local_checks,
    all_checks_passed: [...verification, ...merge_checks, ...local_checks].every((c) => c.exit === 0 || c.delta_ok === true),
  };
}

async function waveMerge(flags, outDir, partial) {
  if (flags.manifest) {
    const m = readManifest(path.resolve(flags.manifest));
    if (m.repos) {
      partial.wave = m.wave;
      return workspaceMerge(flags, outDir, partial, m);
    }
  }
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
      results.push(applyDelta(c, ran.get(c.cmd)));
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
    all_checks_passed: [...verification, ...merge_checks, ...local_checks].every((c) => c.exit === 0 || c.delta_ok === true),
  };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname))
  runMain({ name: "wave-merge", pidfile: "merge.pid", flagNames: FLAGS, body: waveMerge });
