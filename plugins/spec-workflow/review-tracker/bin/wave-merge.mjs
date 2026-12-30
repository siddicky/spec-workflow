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
// already, conflict and error row names its repo, and every check row the repo it ran in.
//
// Attribution (workspace runs; --attribute 0 turns it off): a Verification command that fails with a failure the
// run's base did not have is traced to the repo whose change brought it. One repo changed in this wave: that repo.
// Several: the command is run again with one changed repo at a time put back on its wave base (the others at
// their merged heads); a repo without whose change the failure is gone introduced it (two repos are both named
// when the failure takes both changes together). The row then carries attribution {changed, introduced_by, method:
// "single-change" | "bisect" | "inconclusive"}. Inconclusive: putting back any one repo leaves the failure (two
// changes each bring it alone, or it was there before this wave), a rerun timed out, or a branch was left out of
// the merge.
//
// result.json also carries assumption_checks (the manifest's top-level assumption_checks, run after the local checks and
// left out of all_checks_passed) and, when the manifest names changed_since, changed_paths: every path changed from it to
// the merged head, sorted (a workspace run: <alias>:<path> over each repo's changed_since[alias]..head).
//
// Exit: 0 ran to completion (the verdict is in result.json), 75 another live instance holds
// <out-dir>/merge.pid, 1 infrastructure failure (result.json carries "error"), 128+n on signal n.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import {
  AS_SPEC_RALPH, InfraError, storedTestRow, assertWorktree, branchExists, changedPathList, checkList, dependencyChangesOf, git, headSha, holdsTest, mergeInProgress,
  otherFileResult, placeSecretFiles, readJson, readTestFile, refuseUnproven, REPRO_REPORTS, required, runCheck, runCheckRow, runMain, seconds, sourceThatRan, unprovenBody, untrackedIn, writeChangedFiles,
} from "./lane-iter.mjs";
import { checkResult, checkPassed, environmentReceipt, failureEvidence, signatureDelta, applyDelta, failureSignatures, gitAbsent, withOracleSnapshots, checkoutFile, COMPARATOR_VERSION } from "./check-delta.mjs";
import { oracleDigest } from "../server/reference-oracle.mjs";
import { launchIdentity, recordOf, recordedRow, setupRow } from "../server/check-identity.mjs";

const FLAGS = ["repo", "worktree", "branch", "manifest", "out-dir", "path-env", "check-timeout-sec", "check-concurrency", "workspace-root", "attribute"];
const DEFAULT_CHECK_CONCURRENCY = 4;
const SR_REPO_RE = /^SR_REPO=([A-Za-z0-9][A-Za-z0-9._-]*)\s+/;

// The failure-signature matcher and the delta verdict live in check-delta.mjs (lane-iter shares them).
export { failureSignatures };

const withoutSources = ({ repros, ...row }) => (repros ? { ...row, repros: repros.map(({ source, ...entry }) => entry) } : row);

// The merge list without its container_only rows (a reproduction a container-judged run decides in the approved service), run
// on the host, then put back in manifest order: each container_only row unrun, as `host_skipped`, for the tracker to credit
// from its container receipt. The host may not have the recipe's runtime at all.
export async function runMergeList(list, run) {
  const host = (list ?? []).filter((c) => !c.container_only);
  const done = await run(host);
  let i = 0;
  return (list ?? []).map((c) => c.container_only
    ? { ...withoutSources(c), exit: 0, timed_out: false, log: null, host_skipped: "judged in the container", execution_status: "did_not_run" }
    : done[i++]);
}

// The key a command's run is shared under: a check with bound property files is compared with them before it runs.
const runKey = (c) => (c.property?.files?.length ? `${c.cmd}\0${JSON.stringify(c.property.files)}` : c.cmd);

// How many Verification commands run at once: --check-concurrency, else SPEC_RALPH_CHECK_CONCURRENCY, else 4. 1 is the
// sequential path (one command at a time, in manifest order).
function checkConcurrency(flags) {
  const raw = flags["check-concurrency"] ?? process.env.SPEC_RALPH_CHECK_CONCURRENCY;
  if (raw === undefined || raw === "") return DEFAULT_CHECK_CONCURRENCY;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new InfraError(`--check-concurrency needs a whole number of at least 1 (got ${JSON.stringify(raw)})`);
  return n;
}

// fn(item, index) over `items` with at most `limit` in flight; results land at their item's index, so the order is the
// list's whatever finishes first. With limit 1 the next item starts only once the last has finished (today's loop). The
// first throw stops new items from starting and is rethrown once every item already running has settled: the caller's
// process exits on a throw, and a check still running then would be left behind. `keyOf(item, index)` names a resource
// an item holds while it runs (null: none): two items with the same key never run at once, and a worker that finds only
// items whose key is busy waits for a running item to finish, then takes the first one it can, in list order.
export async function runPooled(items, limit, fn, keyOf = () => null) {
  const results = new Array(items.length);
  const pending = items.map((_, i) => i);
  const busy = new Set();
  const waiters = [];
  let failure = null;
  const take = () => {
    const j = pending.findIndex((i) => { const k = keyOf(items[i], i); return k == null || !busy.has(k); });
    return j < 0 ? -1 : pending.splice(j, 1)[0];
  };
  const worker = async () => {
    while (!failure && pending.length) {
      const i = take();
      if (i < 0) { await new Promise((resolve) => waiters.push(resolve)); continue; }
      const k = keyOf(items[i], i);
      if (k != null) busy.add(k);
      try { results[i] = await fn(items[i], i); } catch (error) { failure ??= { error }; } finally {
        if (k != null) busy.delete(k);
        for (const wake of waiters.splice(0)) wake();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw failure.error;
  return results;
}

// Verification commands that run in the same Encore app share its local test databases (`encore test` recreates them per
// run), so two at once terminate each other's connections. They hold the app's directory as their key and run one at a
// time; commands anywhere else keep the pool, and so does a lone static check (tsc, eslint, prettier, biome) that cannot
// start the app's tests. Any other command in the app's directory is serialized: `npm test` or a script may run Encore.
const STATIC_ONLY_RE = /^\s*(?:npx\s+)?(?:tsc|eslint|prettier|biome)\b[^;&|`$()<>\n]*$/;
export const encoreAppKey = (dir, cmd, cache = null) => {
  if (!dir) return null;
  if (cmd !== undefined && STATIC_ONLY_RE.test(String(cmd))) return null;
  const resolved = path.resolve(dir);
  if (cache) {
    if (!cache.has(resolved)) cache.set(resolved, fs.existsSync(path.join(resolved, "encore.app")));
    return cache.get(resolved) ? resolved : null;
  }
  return fs.existsSync(path.join(resolved, "encore.app")) ? resolved : null;
};

// One check list: each entry's command runs once however many entries name it (`ran`: key -> the run's promise, shared by
// every list of the merge), and `settle` turns its row into the entry's result. The promise goes into `ran` before anything
// is awaited, so an entry that names a command already running waits for that run instead of starting a second one. The
// run's log is the first entry's: <prefix>-<its position>.log. An entry that `refuse` answers with a result neither starts a run
// nor takes one.
const runChecks = (list, prefix, limit, ran, outDir, { launch, settle, keyOf, refuse = () => null }) => runPooled(list, limit, async (c, k) => {
  const key = runKey(c);
  const refused = c.repros && refuse(c, await ran.get(key));
  if (refused) return refused;
  if (!ran.has(key)) ran.set(key, launch(c, path.join(outDir, `${prefix}-${k + 1}.log`)));
  return settle(c, await ran.get(key));
}, keyOf);

// A shared launch snapshots the reference files when any entry of its command carries `oracle`, whichever entry launches it.
const withCommandOracle = (manifest, c) => (c.oracle || !manifest.oracleByCommand.has(c.cmd) ? c : { ...c, oracle: manifest.oracleByCommand.get(c.cmd) });

const readTestFiles = (tests, cwd) => new Map(tests.map(({ file }) => [file, readTestFile(path.join(cwd, String(file)))]));

const identifyIn = (manifest, stage) => (manifest.testLifecycle ? launchIdentity(stage, manifest.setup.map(({ cmd }) => cmd)) : undefined);

// A run on the merged head. When any entry of its command names reviewers' tests, their files are read before it starts
// (`testFiles`), and the reports that prove such a test are asked for (REPRO_REPORTS).
async function runMerged(manifest, c, options) {
  const tests = manifest.reproTests.get(c.cmd) ?? [];
  const testFiles = readTestFiles(tests, options.cwd);
  const run = await runCheckRow(withCommandOracle(manifest, c), { ...options, ...(tests.length ? REPRO_REPORTS : {}), identify: identifyIn(manifest, "merge") });
  return { ...recordedRow(run), testFiles };
}

// The result of an entry when the file of one of its reviewers' tests is not that test, also when another entry ran the command.
function refuseOtherFile(c, run, cwd) {
  const files = run?.testFiles ?? readTestFiles(c.repros, cwd);
  const other = c.repros.find((test) => !holdsTest(test, files.get(test.file)?.digest));
  return other ? { ...withoutSources(c), ...otherFileResult(other) } : null;
}

// The result of an entry on the merged head. One that names reviewers' tests (`repros`) is accepted only when its run proves
// the body of each of them.
function settleMerged(c, { report, vitestReport, testFiles, ...row }, { cwd, revision, environment }) {
  const result = applyDelta(c, checkResult(c, row, { revision, cwd, environment, oracle_start: row.oracle_start, oracle_end: row.oracle_end }));
  if (!c.repros) return result;
  const reasons = c.repros.map((test) => [test.id, unprovenBody({ ...row, report, vitestReport }, { cmd: c.cmd, root: cwd, test: { ...test, source: sourceThatRan(test, testFiles.get(test.file)) }, phase: "merge" })]);
  const [id, reason] = reasons.find(([, unproven]) => unproven) ?? [];
  return withoutSources(refuseUnproven(result, reason && `${id}: ${reason}`));
}

function referenceFileList(value, what) {
  if (value === undefined) return null;
  if (!Array.isArray(value) || !value.every((r) => r && typeof r.ac === "string" && r.ac && Array.isArray(r.files) && r.files.every((f) => typeof f === "string" && f)))
    throw new InfraError(`${what}: want [{"ac","files":[repo-relative paths]}]`);
  return value;
}

// {"AC-n": {files: [{path, sha256}], digest}} of each oracle's reference files as a clean checkout of `rev` writes them
// (checkoutFile), whatever setup, Verification or a check left in the working copy. A path that is not a regular file in
// `rev` has sha256 null and nulls the digest.
export function referenceDigests(wt, rev, referenceFiles) {
  const committedSha256 = (file) => {
    try {
      return checkoutFile(wt, rev, file)?.sha256 ?? null;
    } catch (e) {
      throw new InfraError(`reference digests: git failed for ${rev}:${file}: ${e.message}`);
    }
  };
  return Object.fromEntries(referenceFiles.map(({ ac, files }) => {
    const hashed = files.map((file) => ({ path: file, sha256: committedSha256(file) }));
    return [ac, { files: hashed, digest: hashed.every((f) => f.sha256) ? oracleDigest(hashed) : null }];
  }));
}

function secretList(value, what) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((f) => typeof f === "string" && f)) throw new InfraError(`${what}: want a list of repo-relative paths`);
  return value;
}

function assumptionCheckList(list, where) {
  const rows = checkList(list, where);
  if (!rows.every((c) => typeof c.assumption === "string" && c.assumption)) throw new InfraError(`${where}: every row needs a non-empty "assumption"`);
  return rows;
}

function changedSinceOf(m, file) {
  const since = m.changed_since;
  if (since === undefined) return null;
  const isSha = (v) => typeof v === "string" && v.length > 0;
  if (m.repos === undefined) {
    if (!isSha(since)) throw new InfraError(`manifest ${file} changed_since: want a commit`);
    return since;
  }
  if (!since || typeof since !== "object" || Array.isArray(since) || !m.repos.every((r) => isSha(since[r.alias])))
    throw new InfraError(`manifest ${file} changed_since: want {"<alias>": commit} for every repo`);
  return since;
}

function testsByCommand(rows) {
  const tests = new Map();
  for (const { cmd, repros } of rows) tests.set(cmd, [...(tests.get(cmd) ?? []), ...repros]);
  return tests;
}

function readManifest(file) {
  const m = readJson(file, "manifest");
  if (!m || !Array.isArray(m.lanes) || !m.lanes.every((l) => l && typeof l.id === "string" && typeof l.branch === "string" && l.branch))
    throw new InfraError(`manifest ${file}: want "lanes": [{"id","task_id","branch"}]`);
  const checks = m.checks ?? {};
  if (m.setup !== undefined && (!Array.isArray(m.setup) || !m.setup.every((c) => c && typeof c.cmd === "string" && c.cmd))) throw new InfraError("manifest setup must be [{cmd}]");
  if (m.repos !== undefined) {
    if (!Array.isArray(m.repos) || !m.repos.length || !m.repos.every((r) => r && typeof r.alias === "string" && r.alias && [r.repo, r.worktree, r.branch].every((x) => typeof x === "string" && x) && Array.isArray(r.lanes)))
      throw new InfraError(`manifest ${file}: want "repos": [{"alias","repo","worktree","branch","lanes":[...]}]`);
    for (const r of m.repos) secretList(r.secret_files, `manifest ${file} repos.${r.alias}.secret_files`);
    for (const r of m.repos)
      if (!r.lanes.every((l) => l && typeof l.id === "string" && typeof l.branch === "string" && l.branch)) throw new InfraError(`manifest ${file}: repos.${r.alias}.lanes: want [{"id","task_id","branch"}]`);
  }
  const verification = checkList(checks.verification, `manifest ${file} checks.verification`);
  const activated = checkList(checks.activated_verification, `manifest ${file} checks.activated_verification`);
  const merge = checkList(checks.merge, `manifest ${file} checks.merge`);
  const local = checkList(checks.local, `manifest ${file} checks.local`);
  const assumptionChecks = assumptionCheckList(m.assumption_checks, `manifest ${file} assumption_checks`);
  return {
    wave: m.wave,
    lanes: m.lanes,
    repos: m.repos ?? null,
    verification,
    activated,
    storedTests: checkList(checks.stored_tests, `manifest ${file} checks.stored_tests`),
    // {cmd: failure signatures on the run's base}, for the Verification commands that failed there
    attributionBaseline: m.attribution_baseline && typeof m.attribution_baseline === "object" ? m.attribution_baseline : {},
    merge,
    local,
    assumptionChecks,
    oracleByCommand: new Map([...verification, ...activated, ...merge, ...local, ...assumptionChecks].filter((c) => c.oracle).map((c) => [c.cmd, c.oracle])),
    reproTests: testsByCommand(merge.filter((c) => c.repros && !c.container_only)),
    referenceFiles: referenceFileList(m.reference_files, `manifest ${file} reference_files`),
    changedSince: changedSinceOf(m, file),
    baseline: m.baseline === true,
    testLifecycle: m.test_lifecycle === true,
    setup: m.setup ?? [],
    // the recipe's secret files (PD-10), repo-relative: top level for one repo, per entry of repos[] for a workspace
    secretFiles: secretList(m.secret_files, `manifest ${file} secret_files`),
    // the run's base commit (per entry of repos[] for a workspace): checks see the paths changed from it
    changedFrom: typeof m.changed_from === "string" && m.changed_from ? m.changed_from : null,
  };
}

// The changed-file evidence one check sees: {env: {SPEC_RALPH_CHANGED_FILES}, paths}.
function changedEvidence(file, wt, fromSha, toSha) {
  const paths = changedPathList(wt, fromSha, toSha);
  return { env: { SPEC_RALPH_CHANGED_FILES: writeChangedFiles(file, paths) }, paths };
}
const withDependencyChanges = (row, paths) => ({ ...row, dependency_changes: dependencyChangesOf(paths) });

function environmentFor(manifest, cwd, pathEnv, alias = null) {
  const setup = manifest.setup.filter((entry) => !alias || entry.cmd.match(SR_REPO_RE)?.[1] === alias).map((entry) => entry.cmd.replace(SR_REPO_RE, ""));
  return environmentReceipt(cwd, pathEnv, setup);
}

function makeEnvCache(manifest, pathEnv) {
  const cache = new Map();
  return (cwd, alias = null) => {
    const key = `${cwd}\0${alias ?? ""}`;
    if (!cache.has(key)) cache.set(key, environmentFor(manifest, cwd, pathEnv, alias));
    return cache.get(key);
  };
}

function baselineIntegrity(log) {
  return { comparator: COMPARATOR_VERSION, digest: crypto.createHash("sha256").update(fs.readFileSync(log)).digest("hex") };
}

// The activated obligations on the merged head. One whose producing lane did not land here (it conflicted or failed to
// merge) is left out: it stays deferred. One whose named path is still missing is not run: its row is blocked naming it.
async function runActivated(list, { outcome, outDir, cwdOf, run }) {
  const landed = new Set([...outcome.merged, ...outcome.already].map((m) => m.lane));
  const rows = [];
  for (const [k, c] of list.entries()) {
    if ((c.lanes ?? []).some((id) => !landed.has(id))) continue;
    const cwd = cwdOf(c.cmd);
    const missing = (c.named_paths ?? []).find((p) => !fs.existsSync(path.join(cwd, p)));
    if (missing) {
      const reason = `${missing} missing after ${(c.waiting_on ?? []).join(", ") || "its producer"} landed`;
      const log = path.join(outDir, `acheck-${k + 1}.log`);
      fs.writeFileSync(log, `${reason}\n`);
      rows.push({ ...c, exit: null, timed_out: false, not_run: true, blocked: reason, acceptance_valid: false, acceptance_reason: reason, log });
      continue;
    }
    const row = await run(c, k);
    if (row.exit === 0) rows.push(row);
    else {
      const ev = failureEvidence(row.log);
      rows.push({ ...row, sigs: ev.sigs, failure_evidence: ev });
    }
  }
  return rows;
}

// The reviewers' stored tests of the lanes that landed here, or did in an earlier merge (`carried`), each put in place, run by itself and
// taken out again once every other list has run. `untrackedOf` gives what a checkout had beside the commit before the first check. A container_only row stays unrun, as in runMergeList.
async function runStoredTests(manifest, { outcome, outDir, pathEnv, timeoutSec, cwdOf, envOf, untrackedOf, revision }) {
  const landed = new Set([...outcome.merged, ...outcome.already].map(({ lane }) => lane));
  const due = manifest.storedTests.filter(({ carried, lane }) => carried || landed.has(lane));
  return runMergeList(due, async (list) => {
    const rows = [];
    for (const [k, { test, carried, ...check }] of list.entries()) {
      const alias = check.cmd.match(SR_REPO_RE)?.[1];
      const dir = cwdOf(check.cmd);
      const commit = alias ? revision[alias] : revision;
      const row = await storedTestRow(check, test, revision, { tracked: commit, untracked: untrackedOf(dir), environment: environmentFor(manifest, dir, pathEnv, alias), stage: "merge", dir, log: path.join(outDir, `tcheck-${k + 1}.log`),
        pathEnv, extraEnv: envOf(check.cmd), timeoutSec, identify: (stage) => identifyIn(manifest, stage) });
      rows.push({ ...row, commit });
    }
    return rows;
  });
}

// Back to a clean HEAD: a run killed mid-merge (or a lane that just conflicted) leaves MERGE_HEAD and
// a half-merged tree behind.
function resetWorktree(wt) {
  if (mergeInProgress(wt)) git(wt, ["merge", "--abort"], null);
  git(wt, ["reset", "--hard"]);
  git(wt, ["clean", "-fd"]);
  if (mergeInProgress(wt)) throw new InfraError(`cannot clear the merge in progress in ${wt}`);
}

// ---- setup-owned output
// resetWorktree keeps ignored files (git clean has no -x), and the merge worktree is reused: the baseline's setup, the
// merge's setup and the next wave's setup all run on one tree. A setup command that is not idempotent (mkdir, macOS
// `cp -n`) fails on the output of the one before. So each setup starts with the files the previous setup wrote removed:
// exactly those. The ignored files of the tree are listed one by one before and after a setup (about 0.5 s for the 40,000
// files of a node_modules); what is new afterwards is the setup's, whoever else's ignored files are around, and a new file
// in a directory that was already there counts as well as a new directory. The list is kept in the worktree's git dir,
// where a later merge finds it. Before the setup starts, the listing from before it is kept there instead, so a merge
// killed mid-setup leaves what it wrote to be found the same way.
const OWNED_FILE = "spec-ralph-setup-owned.json";

// The ignored, untracked files of a worktree, one path each (not the directories git collapses them to).
function ignoredFiles(wt) {
  const r = spawnSync("git", ["-C", wt, "ls-files", "--others", "--ignored", "--exclude-standard", "-z"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new InfraError(`git ls-files in ${wt}: ${r.error?.message ?? (r.stderr.trim() || `exited ${r.status}`)}`);
  return new Set(r.stdout.split("\0").filter(Boolean));
}

function ownedStateFile(wt) {
  const rel = git(wt, ["rev-parse", "--git-path", OWNED_FILE]).out;
  return path.isAbsolute(rel) ? rel : path.join(wt, rel);
}

function readOwnedState(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, "utf8"));
    return s && typeof s === "object" ? s : {};
  } catch { return {}; }
}

// Remove what the previous setup wrote here. Returns the removed paths (for tests and logs).
// For top-level directories that are wholly owned (every existing entry inside them is in `owned`), remove the directory
// in one recursive `fs.rmSync` call instead of unlinking tens of thousands of files one by one.
function removeSetupOutput(wt) {
  const file = ownedStateFile(wt);
  const state = readOwnedState(file);
  const listed = (v) => (Array.isArray(v) ? v.filter((p) => typeof p === "string" && p && !path.isAbsolute(p) && !p.split("/").includes("..")) : []);
  // a setup that never finished recording: its output is what the tree has now that it did not have before
  const owned = state.owned !== undefined ? listed(state.owned) : state.before !== undefined ? (() => { const b = new Set(listed(state.before)); return [...ignoredFiles(wt)].filter((p) => !b.has(p)); })() : [];
  if (owned.length) {
    const ownedFiles = new Set(owned);
    const ownedChildren = new Map();
    const topDirs = new Map(); // topDir -> count of owned files inside it
    for (const rel of owned) {
      const slash = rel.indexOf("/");
      if (slash > 0) {
        const top = rel.slice(0, slash);
        topDirs.set(top, (topDirs.get(top) ?? 0) + 1);
      }
      const parts = rel.split("/");
      for (let i = 0; i < parts.length; i++) {
        const parent = i === 0 ? "" : parts.slice(0, i).join("/");
        let set = ownedChildren.get(parent);
        if (!set) { set = new Set(); ownedChildren.set(parent, set); }
        set.add(parts[i]);
      }
    }
    const isWhollyOwned = (relDir) => {
      const expected = ownedChildren.get(relDir);
      if (!expected) return false;
      let entries;
      try { entries = fs.readdirSync(path.join(wt, relDir), { withFileTypes: true }); } catch { return false; }
      for (const ent of entries) {
        if (!expected.has(ent.name)) return false;
        const childRel = `${relDir}/${ent.name}`;
        if (ent.isDirectory() && !ent.isSymbolicLink()) {
          if (!isWhollyOwned(childRel)) return false;
        } else if (!ownedFiles.has(childRel)) {
          return false;
        }
      }
      return true;
    };
    const removedTops = new Set();
    for (const [top, count] of topDirs) {
      if (count >= 1 && isWhollyOwned(top)) {
        fs.rmSync(path.join(wt, top), { recursive: true, force: true });
        removedTops.add(top);
      }
    }
    const dirs = new Set();
    for (const rel of owned) {
      const slash = rel.indexOf("/");
      if (slash > 0 && removedTops.has(rel.slice(0, slash))) continue;
      fs.rmSync(path.join(wt, rel), { force: true });
      for (let d = path.dirname(rel); d !== "." && d !== "/"; d = path.dirname(d)) dirs.add(d);
    }
    // a directory the setup created is left empty: remove it too (rmdir only takes an empty one; deepest first)
    for (const d of [...dirs].sort((a, b) => b.length - a.length)) {
      try { fs.rmdirSync(path.join(wt, d)); } catch {}
    }
  }
  fs.rmSync(file, { force: true });
  return owned;
}

// Run `body` (a setup) on worktrees: each starts clean of the last setup's output, `prepare` runs once that is done (secret
// files go in then, so they are not counted as the setup's), and what `body` leaves behind is recorded, whether it passes or not.
// When `worktrees` is empty (no setup commands target any worktree), short-circuit with zero `git ls-files` or JSON writes.
async function trackingSetupOutput(worktrees, prepare, body) {
  if (!worktrees.length) {
    prepare();
    return await body();
  }
  for (const wt of worktrees) removeSetupOutput(wt);
  prepare();
  const states = worktrees.map((wt) => ({ wt, file: ownedStateFile(wt), before: ignoredFiles(wt) }));
  for (const s of states) fs.writeFileSync(s.file, JSON.stringify({ before: [...s.before] }));
  try { return await body(); }
  finally {
    for (const s of states) fs.writeFileSync(s.file, JSON.stringify({ owned: [...ignoredFiles(s.wt)].filter((p) => !s.before.has(p)) }));
  }
}

function mergeLane(wt, wave, lane, outcome, alias = null) {
  const entry = { lane: lane.id, branch: lane.branch, ...(alias ? { repo: alias } : {}) };
  if (!branchExists(wt, lane.branch)) return outcome.errors.push({ ...entry, error: "branch does not exist" });
  const ref = lane.sha ?? lane.branch;
  const ancestor = git(wt, ["merge-base", "--is-ancestor", ref, "HEAD"], null);
  if (ancestor.status === 0) return outcome.already.push(entry);
  if (ancestor.status !== 1) return outcome.errors.push({ ...entry, error: ancestor.err || `git merge-base exited ${ancestor.status}` });
  const task = lane.task_id === undefined ? "" : ` (${lane.task_id})`;
  const r = git(wt, [...AS_SPEC_RALPH, "merge", "--no-ff", "--no-verify", "-m", `spec-ralph wave ${wave}: merge ${lane.id}${task}`, ref], null);
  if (r.status === 0) return outcome.merged.push({ ...entry, sha: headSha(wt) });
  const files = git(wt, ["diff", "--name-only", "--diff-filter=U", "-z"]).out.split("\0").filter(Boolean);
  resetWorktree(wt);
  if (files.length) outcome.conflicts.push({ ...entry, files });
  else outcome.errors.push({ ...entry, error: (r.err || r.out).slice(-2000) || `git merge exited ${r.status}` });
}

// The revision a verification baseline is measured on: the run's base when the manifest names one (it must be
// an ancestor of the integration head), else the integration head itself.
function baselineRevision(wt, changedFrom, head) {
  if (!changedFrom) return head;
  const rev = git(wt, ["rev-parse", "--verify", `${changedFrom}^{commit}`], null);
  if (rev.status !== 0) throw new InfraError(`the run base ${changedFrom} is not a commit in ${wt}`);
  const sha = rev.out.trim();
  if (git(wt, ["merge-base", "--is-ancestor", sha, head], null).status !== 0) throw new InfraError(`the run base ${sha} is not an ancestor of the integration head ${head}`);
  return sha;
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
  const concurrency = checkConcurrency(flags);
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
  const aliasOf = (cmd) => String(cmd).match(SR_REPO_RE)?.[1] ?? null;
  // each repo's checks see that repo's paths; a check run in the workspace root sees every repo's, under its directory there
  const evidenceAt = (revisions, name) => {
    const own = Object.fromEntries(repos.map((r) => [r.alias,
      changedEvidence(path.join(outDir, "changed-files", name, `${r.alias}.txt`), r.worktree, r.changed_from || bases[r.alias], revisions[r.alias])]));
    const rel = (r) => path.relative(wsRoot, r.worktree).split(path.sep).join("/");
    const all = repos.flatMap((r) => own[r.alias].paths.map((p) => (rel(r) ? `${rel(r)}/${p}` : p))).sort();
    const root = { env: { SPEC_RALPH_CHANGED_FILES: writeChangedFiles(path.join(outDir, "changed-files", name, "workspace.txt"), all) }, paths: all };
    return (cmd) => own[aliasOf(cmd)] ?? root;
  };
  // Only track setup output on worktrees that actually have setup commands (or all worktrees if any root-level setup exists).
  const setupWorktrees = !manifest.setup.length
    ? []
    : manifest.setup.some((entry) => !aliasOf(entry.cmd))
      ? repos.map((r) => r.worktree)
      : [...new Set(manifest.setup.map((entry) => cwdOf(entry.cmd)))];
  // Setup runs before the baseline (on the bases) and again after the merge (see waveMerge).
  const runSetup = async (prefix) => {
    const results = [];
    // the secret files are in every worktree before a setup command runs there (a merge may have dropped one that git stopped ignoring)
    await trackingSetupOutput(setupWorktrees, () => { for (const r of repos) placeSecretFiles(r.repo, r.worktree, r.secret_files ?? []); }, async () => {
      for (const entry of manifest.setup) {
        const r = await runCheck(entry.cmd, { cwd: cwdOf(entry.cmd), pathEnv, extraEnv, timeoutSec: 900, log: path.join(outDir, `${prefix}-${results.length + 1}.log`) });
        results.push({ ...entry, ...setupRow(r, manifest.testLifecycle) });
        if (r.exit !== 0 || r.timed_out) throw new InfraError("environment setup failed; baseline and verification were not run");
      }
    });
    return results;
  };
  // Measured on each repo's run base (changed_from), not its integration head (see waveMerge).
  let baseline = null;
  let baseRevs = null;
  if (manifest.baseline) {
    baseRevs = Object.fromEntries(repos.map((r) => [r.alias, baselineRevision(r.worktree, r.changed_from, bases[r.alias])]));
    const moved = repos.filter((r) => baseRevs[r.alias] !== bases[r.alias]);
    try {
      for (const r of moved) git(r.worktree, ["checkout", "-f", "--detach", baseRevs[r.alias]]);
      const setupResults = (partial.baseline_setup = await runSetup("setup-base"));
      const evidence = evidenceAt(baseRevs, "base");
      const baseEnvOf = makeEnvCache(manifest, pathEnv);
      const baseEncoreCache = new Map();
      const baseRan = new Map();
      const baseLogCache = new Map();
      const baseMeta = (log) => {
        if (!baseLogCache.has(log)) baseLogCache.set(log, { ev: failureEvidence(log), integrity: baselineIntegrity(log) });
        return baseLogCache.get(log);
      };
      baseline = await runChecks(manifest.verification, "baseline", concurrency, baseRan, outDir, {
        launch: async (c, log) => recordedRow(await withOracleSnapshots(withCommandOracle(manifest, c), cwdOf(c.cmd),
          () => runCheck(c.cmd, { cwd: cwdOf(c.cmd), pathEnv, extraEnv: { ...extraEnv, ...evidence(c.cmd).env }, timeoutSec, log, identify: identifyIn(manifest, "baseline") }))),
        settle: (c, r) => {
          const cwd = cwdOf(c.cmd);
          const { ev, integrity } = baseMeta(r.log);
          return { ...c, ...checkResult(c, r, { revision: baseRevs, cwd, environment: baseEnvOf(cwd, aliasOf(c.cmd)), oracle_start: r.oracle_start, oracle_end: r.oracle_end }), sigs: r.exit === 0 ? [] : ev.sigs, failure_evidence: ev, setup_succeeded: true, setup: setupResults, ...integrity };
        },
        keyOf: (c) => encoreAppKey(cwdOf(c.cmd), c.cmd, baseEncoreCache),
      });
    } finally {
      for (const r of repos) resetWorktree(r.worktree);
      for (const r of moved) git(r.worktree, ["checkout", "-f", r.branch]);
    }
    for (const r of repos) if (headSha(r.worktree) !== bases[r.alias]) throw new InfraError(`the baseline left ${r.worktree} off its integration head ${bases[r.alias]}`);
  }
  const outcome = { merged: [], already: [], conflicts: [], errors: [] };
  for (const r of repos) for (const lane of r.lanes) mergeLane(r.worktree, manifest.wave, lane, outcome, r.alias);
  const heads = Object.fromEntries(repos.map((r) => [r.alias, headSha(r.worktree)]));
  for (const r of repos) partial.repos[r.alias].head_sha = heads[r.alias];
  try { partial.setup = await runSetup("setup"); }
  catch (e) {
    // see waveMerge: restore every repo's pre-merge head so a retried baseline does not measure merged code
    for (const r of repos) { git(r.worktree, ["reset", "--hard", bases[r.alias]]); git(r.worktree, ["clean", "-fd"]); partial.repos[r.alias].head_sha = bases[r.alias]; }
    throw new InfraError(`environment setup failed after the merge (${e.message}); the integration branches were restored to their pre-merge heads and verification was not run`);
  }
  const untracked = new Map(manifest.storedTests.length ? repos.map((r) => [r.worktree, untrackedIn(r.worktree)]) : []);
  const merged = evidenceAt(heads, "merged");
  const ran = new Map();
  const postEnvOf = makeEnvCache(manifest, pathEnv);
  const postEncoreCache = new Map();
  // Only the Verification list runs `concurrency` at a time; merge, local and activated checks keep their order, one at a time.
  const runAll = (list, prefix, limit = 1) => runChecks(list, prefix, limit, ran, outDir, {
    // a property check (bound model files to compare first) is its own entry: the same command without them is not it
    launch: (c, log) => runMerged(manifest, c, { cwd: cwdOf(c.cmd), pathEnv, extraEnv: { ...extraEnv, ...merged(c.cmd).env }, timeoutSec, log }),
    refuse: (c, run) => {
      const refused = refuseOtherFile(c, run, cwdOf(c.cmd));
      return refused && { ...refused, repo: aliasOf(c.cmd) };
    },
    settle: (c, run) => {
      const cwd = cwdOf(c.cmd);
      const alias = aliasOf(c.cmd);
      return { ...settleMerged(c, run, { cwd, revision: heads, environment: postEnvOf(cwd, alias) }), repo: alias };
    },
    keyOf: (c) => encoreAppKey(cwdOf(c.cmd), c.cmd, postEncoreCache),
  });
  const verification = (await runAll(manifest.verification, "vcheck", concurrency))
    .map((c) => {
      if (c.exit === 0) return withDependencyChanges(c, merged(c.cmd).paths);
      const ev = failureEvidence(c.log);
      return withDependencyChanges({ ...c, sigs: ev.sigs, failure_evidence: ev }, merged(c.cmd).paths);
    });
  const merge_checks = await runMergeList(manifest.merge, (list) => runAll(list, "mcheck"));
  const local_checks = await runAll(manifest.local, "lcheck");
  const assumption_checks = await runAll(manifest.assumptionChecks, "xcheck");
  const activated_verification = await runActivated(manifest.activated, {
    outcome, outDir, cwdOf,
    run: async (c, k) => withDependencyChanges({ ...c, ...(await runAll([c], `acheck-${k + 1}`))[0] }, merged(c.cmd).paths),
  });
  const stored_tests = (await runStoredTests(manifest, { outcome, outDir, pathEnv, timeoutSec, cwdOf, envOf: (cmd) => ({ ...extraEnv, ...merged(cmd).env }), untrackedOf: (dir) => untracked.get(dir), revision: heads }))
    .map((row) => ({ ...row, repo: aliasOf(row.cmd) }));
  if (flags.attribute !== "0") {
    const changed = repos.filter((r) => heads[r.alias] !== bases[r.alias]).map((r) => r.alias);
    const partialMerge = outcome.conflicts.length + outcome.errors.length > 0;
    const toBisect = [];
    for (const [k, c] of verification.entries()) {
      if (c.exit === 0 || c.timed_out || c.git_absent || !changed.length) continue;
      const baselineRow = baseline?.find((b) => b.cmd === c.cmd) ?? manifest.attributionBaseline[c.cmd];
      const known = Array.isArray(baselineRow) ? baselineRow : baselineRow?.failure_evidence?.complete && baselineRow.environment?.fingerprint === c.environment?.fingerprint ? baselineRow.sigs : [];
      const fresh = signatureDelta(known ?? [], c.sigs ?? []);
      // every failure line was already there on the run's base: nobody's change
      if ((c.sigs ?? []).length && !fresh.length) continue;
      const attribution = { changed, introduced_by: [], method: "inconclusive" };
      if (partialMerge) {
        attribution.reason = "a branch was left out of this merge";
        verification[k] = { ...c, attribution };
      } else if (changed.length === 1) {
        Object.assign(attribution, { introduced_by: changed, method: "single-change" });
        verification[k] = { ...c, attribution };
      } else {
        attribution.reruns = [];
        toBisect.push({ k, c, known, fresh, attribution });
      }
    }
    if (toBisect.length) {
      // Invert loops: check out each changed repo's wave base ONCE and rerun all failing checks against it.
      for (const alias of changed) {
        const r = byAlias.get(alias);
        try {
          git(r.worktree, ["checkout", "-f", "--detach", bases[alias]]);
          const withoutAlias = evidenceAt({ ...heads, [alias]: bases[alias] }, `attr-${alias}`);
          for (const { k, c, known, fresh, attribution } of toBisect) {
            const log = path.join(outDir, `attr-${k + 1}-${alias}.log`);
            const row = await runCheck(c.cmd, { cwd: cwdOf(c.cmd), pathEnv, extraEnv: { ...extraEnv, ...withoutAlias(c.cmd).env }, timeoutSec, log, identify: identifyIn(manifest, "merge") });
            let said = "";
            let oversize = false;
            try {
              const stat = fs.statSync(log);
              if (stat.size > 8 * 1024 * 1024) oversize = true;
              else said = fs.readFileSync(log, "utf8");
            } catch {}
            const evidence = oversize ? { complete: false, truncated: true, sigs: [] } : failureEvidence(log, said);
            const left = row.exit === 0 ? [] : evidence.sigs;
            // gone without this repo's change: it passes, or none of the new failure lines is left
            const remainingFresh = signatureDelta(known ?? [], left);
            const gone = !row.timed_out && !gitAbsent({ exit: row.exit, text: said, argv: [String(c.cmd)] }) && (row.exit === 0 || (evidence.complete && !evidence.infrastructure_failure && fresh.length > 0 && !fresh.some((x) => remainingFresh.includes(x))));
            attribution.reruns.push({ without: alias, exit: row.exit, timed_out: row.timed_out, log, gone, ...(row.run && { cmd: c.cmd, ...recordOf(row) }) });
            if (gone) attribution.introduced_by.push(alias);
          }
        } finally {
          git(r.worktree, ["checkout", "-f", r.branch]);
          if (headSha(r.worktree) !== heads[alias]) throw new InfraError(`attribution left ${r.worktree} off its merged head ${heads[alias]}`);
        }
      }
      for (const { k, c, attribution } of toBisect) {
        if (attribution.introduced_by.length) attribution.method = "bisect";
        else attribution.reason = attribution.reruns.some((x) => x.timed_out) ? "a rerun timed out" : "the failure stays whichever single repo is put back on its wave base";
        verification[k] = { ...c, attribution };
      }
    }
  }
  return {
    wave: manifest.wave,
    base_sha: null,
    head_sha: null,
    repos: Object.fromEntries(repos.map((r) => [r.alias, { base_sha: bases[r.alias], head_sha: heads[r.alias], ...(baseline && { baseline_sha: baseRevs[r.alias] }) }])),
    check_contract_version: 1,
    setup: partial.setup,
    ...(partial.baseline_setup && { baseline_setup: partial.baseline_setup }),
    ...(baseline && { baseline }),
    ...outcome,
    verification,
    merge_checks: [...merge_checks, ...stored_tests],
    local_checks,
    activated_verification,
    assumption_checks,
    ...(manifest.changedSince && {
      changed_paths: repos.flatMap((r) => changedPathList(r.worktree, manifest.changedSince[r.alias], heads[r.alias]).map((p) => `${r.alias}:${p}`)).sort(),
    }),
    all_checks_passed: [...verification, ...merge_checks, ...local_checks, ...activated_verification, ...stored_tests].every(checkPassed),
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
  const concurrency = checkConcurrency(flags);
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
  // Setup runs on the tree its checks run on: before the baseline (on the base) and again after the merge, so a
  // wave that changes a lockfile is verified against its own install, and setup output the baseline reset removed
  // (untracked files) is back.
  const runSetup = async (prefix) => {
    const results = [];
    await trackingSetupOutput(manifest.setup.length ? [wt] : [], () => placeSecretFiles(repo, wt, manifest.secretFiles), async () => {
      for (const entry of manifest.setup) {
        const r = await runCheck(entry.cmd, { cwd: wt, pathEnv, timeoutSec: 900, log: path.join(outDir, `${prefix}-${results.length + 1}.log`) });
        results.push({ ...entry, ...setupRow(r, manifest.testLifecycle) });
        if (r.exit !== 0 || r.timed_out) throw new InfraError("environment setup failed; baseline and verification were not run");
      }
    });
    return results;
  };
  // Verification baseline (first wave only): the repo-wide checks on the code before any lane lands.
  // It is measured on the run's base revision (changed_from), never on the integration head: a retried first wave
  // whose earlier attempt merged lanes but was never recorded finds the branch already past the base.
  let baseline = null;
  let baselineSha = null;
  if (manifest.baseline) {
    const baselineRev = (baselineSha = baselineRevision(wt, manifest.changedFrom, base_sha));
    if (baselineRev !== base_sha) git(wt, ["checkout", "-f", "--detach", baselineRev]);
    try {
      const setupResults = (partial.baseline_setup = await runSetup("setup-base"));
      const { env: baseEnv } = changedEvidence(path.join(outDir, "changed-files", "base.txt"), wt, manifest.changedFrom || baselineRev, baselineRev);
      const baseEnvOf = makeEnvCache(manifest, pathEnv);
      const baseEncoreCache = new Map();
      const baseRan = new Map();
      const baseLogCache = new Map();
      const baseMeta = (log) => {
        if (!baseLogCache.has(log)) baseLogCache.set(log, { ev: failureEvidence(log), integrity: baselineIntegrity(log) });
        return baseLogCache.get(log);
      };
      baseline = await runChecks(manifest.verification, "baseline", concurrency, baseRan, outDir, {
        launch: async (c, log) => recordedRow(await withOracleSnapshots(withCommandOracle(manifest, c), wt,
          () => runCheck(c.cmd, { cwd: wt, pathEnv, extraEnv: baseEnv, timeoutSec, log, identify: identifyIn(manifest, "baseline") }))),
        settle: (c, r) => {
          const { ev, integrity } = baseMeta(r.log);
          return { ...c, ...checkResult(c, r, { revision: baselineRev, cwd: wt, environment: baseEnvOf(wt), oracle_start: r.oracle_start, oracle_end: r.oracle_end }), sigs: r.exit === 0 ? [] : ev.sigs, failure_evidence: ev, setup_succeeded: true, setup: setupResults, ...integrity };
        },
        keyOf: (c) => encoreAppKey(wt, c.cmd, baseEncoreCache),
      });
    } finally {
      resetWorktree(wt);
      if (baselineRev !== base_sha) git(wt, ["checkout", "-f", branch]);
    }
    if (headSha(wt) !== base_sha) throw new InfraError(`the baseline left ${wt} off its integration head ${base_sha}`);
  }
  const outcome = { merged: [], already: [], conflicts: [], errors: [] };
  for (const lane of manifest.lanes) mergeLane(wt, manifest.wave, lane, outcome);
  const head_sha = (partial.head_sha = headSha(wt));
  try { partial.setup = await runSetup("setup"); }
  catch (e) {
    // The recorder rejects this result, so the next attempt re-runs the baseline: it must measure the pre-merge
    // head again, not a merged one whose new failures would read as pre-existing.
    git(wt, ["reset", "--hard", base_sha]); git(wt, ["clean", "-fd"]);
    partial.head_sha = base_sha;
    throw new InfraError(`environment setup failed after the merge (${e.message}); the integration branch was restored to ${base_sha} and verification was not run`);
  }

  const untracked = manifest.storedTests.length ? untrackedIn(wt) : new Map();
  const merged = changedEvidence(path.join(outDir, "changed-files", "merged.txt"), wt, manifest.changedFrom || base_sha, head_sha);
  const ran = new Map(); // key -> the run's promise: a command shared by several entries runs once
  const postEnvOf = makeEnvCache(manifest, pathEnv);
  const postEncoreCache = new Map();
  // Only the Verification list runs `concurrency` at a time; merge, local and activated checks keep their order, one at a time.
  const runAll = (list, prefix, limit = 1) => runChecks(list, prefix, limit, ran, outDir, {
    launch: (c, log) => runMerged(manifest, c, { cwd: wt, pathEnv, extraEnv: merged.env, timeoutSec, log }),
    refuse: (c, run) => refuseOtherFile(c, run, wt),
    settle: (c, run) => settleMerged(c, run, { cwd: wt, revision: head_sha, environment: postEnvOf(wt) }),
    keyOf: (c) => encoreAppKey(wt, c.cmd, postEncoreCache),
  });
  const verification = (await runAll(manifest.verification, "vcheck", concurrency))
    .map((c) => {
      if (c.exit === 0) return withDependencyChanges(c, merged.paths);
      const ev = failureEvidence(c.log);
      return withDependencyChanges({ ...c, sigs: ev.sigs, failure_evidence: ev }, merged.paths);
    });
  const merge_checks = await runMergeList(manifest.merge, (list) => runAll(list, "mcheck"));
  const local_checks = await runAll(manifest.local, "lcheck");
  const assumption_checks = await runAll(manifest.assumptionChecks, "xcheck");
  const activated_verification = await runActivated(manifest.activated, {
    outcome, outDir, cwdOf: () => wt,
    run: async (c, k) => withDependencyChanges({ ...c, ...(await runAll([c], `acheck-${k + 1}`))[0] }, merged.paths),
  });
  const stored_tests = await runStoredTests(manifest, { outcome, outDir, pathEnv, timeoutSec, cwdOf: () => wt, envOf: () => merged.env, untrackedOf: () => untracked, revision: head_sha });
  return {
    wave: manifest.wave,
    base_sha,
    head_sha,
    ...(baseline && { baseline_sha: baselineSha }),
    check_contract_version: 1,
    setup: partial.setup,
    ...(partial.baseline_setup && { baseline_setup: partial.baseline_setup }),
    ...(baseline && { baseline }),
    ...outcome,
    verification,
    merge_checks: [...merge_checks, ...stored_tests],
    local_checks,
    activated_verification,
    assumption_checks,
    ...(manifest.changedSince && { changed_paths: changedPathList(wt, manifest.changedSince, head_sha) }),
    ...(manifest.referenceFiles && { reference_digests: referenceDigests(wt, head_sha, manifest.referenceFiles) }),
    all_checks_passed: [...verification, ...merge_checks, ...local_checks, ...activated_verification, ...stored_tests].every(checkPassed),
  };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname))
  runMain({ name: "wave-merge", pidfile: "merge.pid", flagNames: FLAGS, body: waveMerge });
