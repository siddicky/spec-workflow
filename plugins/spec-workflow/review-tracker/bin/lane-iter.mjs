#!/usr/bin/env node
// lane-iter — one execute->check iteration of one spec-ralph lane. Deterministic, no model calls:
// prepare the lane worktree, run the optional QA setup, run the executor companion in the worktree,
// commit what it wrote, run the lane's checks on that commit, write <out-dir>/result.json.
//
// A check row that exits 0 without having run a test gets non_run (the reason).
// Reproductions (--repros-file): the failing tests a reviewer attached to a PARTIAL / NOT-FIXED verdict. Before the executor
// runs, each proposed one is written into the worktree and run; it is kept (verified) only when it exits non-zero because a
// test failed, else removed (rejected, with the reason). A verified one is a check of the iteration like the plan's own.
// Companion timeouts use exit 124; the supervisor allows 10s for their cleanup/reporting.
//
// Exit: 0 ran to completion (the verdict is in result.json), 75 another live instance holds
// <out-dir>/lane.pid, 1 infrastructure failure (result.json carries "error"), 128+n on signal n.
//
// Also exports the runner plumbing (pidfiles, process groups, checks) that wave-merge.mjs reuses.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
// the one test-path matcher, shared with the server (jev-integrity's isTestPath)
import { TEST_PATH_RE, TEST_PROGRAM_RE, TEST_SUBCOMMAND_RE, testPathMatcher } from "../server/test-paths.mjs";
import { failedOnReview, nodeReportFlags, whyNotFixed } from "../server/repro-evidence.mjs";
import { NotPlaced, commitWithTest, pathIn, quoted, refuseCommitsWith, storedBytes, takeOut, takingTheirPath, whilePlaced } from "../server/temporary-tests.mjs";
import { bodyProof } from "../server/body-proof.mjs";
import { vitestReportFlags } from "../server/vitest-reporter.mjs";
import { gitReportedPath } from "../server/reference-oracle.mjs";
import { parseEffectsLine, scanEffectSurface } from "../server/effect-surface.mjs";
import { addsACase, changesCode, declaresACase, hasNewAssertion } from "../server/test-lifecycle.mjs";
import { twinRunner } from "../server/test-reports.mjs";
import { ASSIGNMENT_FILE, moveLane } from "../server/lane-retry.mjs";
import { launchIdentity, recordOf, recordedRow, setupRow } from "../server/check-identity.mjs";
import { checkResult, checkPassed, commandRunsFile, environmentReceipt, failureEvidence, applyDelta, nonRunReason, infrastructureFailure, RUNTIME_CANNOT_START, nodeFailedEntries, isNodeRun, nodeReporterRefusal, gitAbsent, GIT_ABSENT_REASON, hasShellPipeline, INSPECT_ONLY, STATIC_TOOLS, propertyBinding, propertyBindingRow, withOracleSnapshots } from "./check-delta.mjs";
import { PROC_TAG_ENV, newProcTag, readTagFile, tagFileFor, groupAlive, stopTree } from "../companions/_shared/process-tree.mjs";

const shellSyntax = createRequire(new URL("../server/package.json", import.meta.url))("sh-syntax/sync");

export const EXIT_BUSY = 75;
const KILL_GRACE_MS = 5000;
const MAX_TIMER_MS = 2 ** 31 - 1;
export const AS_SPEC_RALPH = ["-c", "user.name=spec-ralph", "-c", "user.email=spec-ralph@localhost", "-c", "commit.gpgsign=false"];
// :(glob) so `**/` also matches at the top level; a plain `**/__pycache__/**` misses ./__pycache__.
const ADD_EXCLUDES = [
  ":(exclude,glob)**/__pycache__/**",
  ":(exclude,glob)**/.pytest_cache/**",
  ":(exclude,glob)**/.venv/**",
  ":(exclude,glob)**/node_modules/**",
  ":(exclude).coverage",
];
// Assembled from words: the runner source must never spell the push/PR commands (grep gate).
const CLAUDE_DENIED_TOOLS = [["git", "push"], ["gh", "pr"], ["gh", "repo"]]
  .map((words) => `Bash(${words.join(" ")}:*)`)
  .concat("Bash(*--no-verify*)")
  .join(",");
const FLAGS = [
  "repo", "worktree", "branch", "base", "conflict-branch", "executor", "executor-lane", "prompt-file",
  "checks-file", "out-dir", "iter", "path-env", "hooks-dir", "check-timeout-sec", "executor-timeout-sec",
  "setup-file", "setup-timeout-sec", "qa-dir", "port", "qa-mcp-config", "baseline", "diff-base",
  "executor-model", "executor-effort", "executor-advisor-model", "test-paths",
  // the reproductions a reviewer proposed or the harness verified earlier (see "reproductions" below)
  "repros-file",
  // rerun_lane_checks: run setup and the plan checks again on the unchanged head --expect-head, with no executor, baseline
  // or reproductions (an infrastructure failure such as an OOM-killed test database spoiled the iteration's checks)
  "checks-only", "expect-head",
  // property pins: the model files the delivering task's worktree must start with ({"files": [{"src", "dest"}]})
  "place-file",
  // the recipe's secret files of the lane's repo ({"files": [repo-relative path]}): copied from --repo into a fresh worktree before setup
  "secret-files-file",
  // a workspace run: the merged workspace (the _merge worktrees laid out like the workspace), as $SPEC_RALPH_WS
  "workspace-root",
  // the run's base commit: every check sees the paths changed from it to the revision it runs on ($SPEC_RALPH_CHANGED_FILES)
  "changed-from",
  // the reference oracle counterexamples kept for the task ({"counterexamples": [{ac, path, sha256, text, seed}]})
  "counterexamples-file",
  // the wrong answers the lane's checks must reject ({"dir", "twins": [{pin, ac, wrong_answer, cmd, files}]}), run by twin-run.mjs
  // on the committed head once every check passed; their rows are result.json's "twins"
  "twins-file",
  // the small changes of the task's code that the lane's checks must notice ({"base", "claims_file", "confirmed", "test_lifecycle"}), run by
  // mutation-run.mjs on the committed head once every check passed and every twin was rejected; result.json's "mutation"
  "mutation-file",
  // the task's agreed review rule ({"rule", "command", "fails_with", "passes_with", "failed_before"?}): its check has to print
  // passes_with after the executor, and to fail with fails_with before it unless a recorded try already saw that (failed_before)
  "review-rule-file",
  // "1": the build has the test lifecycle on, so each check row names its run, its stage and the files it ran on, and no commit holds a
  // reviewer's stored test
  "test-lifecycle",
  // the commit that the lane's branch was at when its last recorded try ended, or that it starts from
  "try-base",
  // the effects the task's step declares ("none" or a comma-separated list): result.json's effect_surface then names the undeclared ones
  "declared-effects",
  // what a try needs to leave the lane's worktree behind: the path of a new one, the last recorded head of the lane's branch,
  // the ref that keeps what the branch drops, and "1" when the lane's last try was interrupted
  "next-worktree", "recorded-head", "dropped-ref", "after-interrupt", "assignment",
];

export class InfraError extends Error {}
class BusyError extends Error {}
class RefusedLaunch extends InfraError {}
// the output folder can be the one of the current assignment, so not even the refusal is written there
class SupersededLaunch extends RefusedLaunch {}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- flags and files

export function parseFlags(argv, names) {
  const flags = {};
  const problems = [];
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].startsWith("--") ? argv[i].slice(2) : "";
    if (!names.includes(name)) problems.push(`unknown argument ${argv[i]}`);
    else if (i + 1 >= argv.length) problems.push(`${argv[i]} needs a value`);
    else flags[name] = argv[++i];
  }
  return { flags, problems };
}

export function required(flags, names) {
  const missing = names.filter((n) => !flags[n]);
  if (missing.length) throw new InfraError(`missing ${missing.map((n) => `--${n}`).join(", ")}`);
}

export function seconds(flags, name, fallback) {
  if (flags[name] === undefined) return fallback;
  const v = Number(flags[name]);
  if (!Number.isFinite(v) || v <= 0) throw new InfraError(`--${name} needs a positive number of seconds`);
  return v;
}

export function readJson(file, what) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new InfraError(`${what} ${file}: ${e.message}`);
  }
}

export function checkList(list, where) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || !list.every((c) => c && typeof c.cmd === "string" && c.cmd))
    throw new InfraError(`${where}: want a JSON array of objects with a non-empty "cmd"`);
  return list;
}

export function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

// ---- secret files (PD-10)

// Copy each secret file (repo-relative, canonical) from the operator's checkout `from` into the worktree `to`, where the
// setup commands and tools of a build read it. -> {missing: [path]}: a file the checkout lacks (or one that is no regular
// file inside the checkout) is named by path only; its content is never read into a message. A file the worktree already
// tracks is left as it is, and a link at the destination is replaced, never written through.
export function copySecretFiles(from, to, files) {
  const missing = [];
  const fromReal = fs.realpathSync(from);
  const toReal = fs.realpathSync(to);
  const inside = (root, p) => p === root || p.startsWith(root + path.sep);
  for (const rel of files ?? []) {
    let real;
    try {
      real = fs.realpathSync(path.join(from, rel));
      if (!inside(fromReal, real) || !fs.statSync(real).isFile()) throw new Error("not a regular file of the checkout");
    } catch {
      missing.push(rel);
      continue;
    }
    const dest = path.join(to, rel);
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (!inside(toReal, fs.realpathSync(path.dirname(dest)))) throw new Error("leaves the worktree");
      if (git(to, ["ls-files", "--error-unmatch", "--", rel], null).status === 0) continue;
      fs.rmSync(dest, { force: true });
      fs.copyFileSync(real, dest);
      fs.chmodSync(dest, fs.statSync(real).mode & 0o777);
    } catch {
      missing.push(rel);
    }
  }
  return { missing };
}

function readSecretFiles(file) {
  if (!file) return [];
  const list = readJson(path.resolve(file), "secret files file").files;
  if (!Array.isArray(list) || !list.every((f) => typeof f === "string" && f))
    throw new InfraError(`secret files file ${file}: want {"files": [repo-relative paths]}`);
  return list;
}

// The setup commands of a worktree read the secret files, so they are there before the first one runs.
export function placeSecretFiles(repo, wt, files) {
  const { missing } = copySecretFiles(repo, wt, files);
  if (missing.length) throw new InfraError(`secret file ${missing.join(", ")} could not be copied from the checkout ${repo} (missing there); environment setup was not run`);
}

// ---- git

export function git(cwd, args, ok = [0], options = {}) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
  if (r.error) throw new InfraError(`git ${args.join(" ")}: ${r.error.message}`);
  const res = { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  if (ok && !ok.includes(r.status))
    throw new InfraError(`git ${args.join(" ")} exited ${r.status ?? r.signal}: ${res.err || res.out}`);
  return res;
}

export const gitOk = (cwd, args) => git(cwd, args, null).status === 0;
export const headSha = (wt) => git(wt, ["rev-parse", "HEAD"]).out;
export const mergeInProgress = (wt) => gitOk(wt, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
export const branchExists = (cwd, branch) => gitOk(cwd, ["rev-parse", "-q", "--verify", `refs/heads/${branch}`]);

// A path that exists but is not this branch's worktree (a stray dir, another checkout) must never be
// reset, cleaned or committed to: git would act on whatever repository encloses it.
export function assertWorktree(wt, branch) {
  const top = git(wt, ["rev-parse", "--show-toplevel"], null);
  if (top.status !== 0 || top.out !== fs.realpathSync(wt)) throw new InfraError(`${wt} is not a git worktree root`);
  const head = git(wt, ["symbolic-ref", "-q", "--short", "HEAD"], null).out;
  if (head !== branch) throw new InfraError(`${wt} has ${head || "a detached HEAD"} checked out, expected ${branch}`);
}

// ---- process records: "<pid> <pgid> <lstart>"; lstart tells a live process from a later one reusing its pid

function ps(pid, field) {
  const r = spawnSync("ps", ["-o", `${field}=`, "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  return r.status === 0 ? r.stdout.trim() : "";
}

export const processRecord = (pid) => `${pid} ${ps(pid, "pgid")} ${ps(pid, "lstart")}`;

export function readRecord(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const m = /^(\d+) (\d+) (\S.*)$/.exec(text.trim());
  return m ? { pid: Number(m[1]), pgid: Number(m[2]), lstart: m[3] } : null;
}

export function isLive(rec) {
  if (!rec) return false;
  try {
    process.kill(rec.pid, 0);
  } catch (e) {
    if (e.code !== "EPERM") return false;
  }
  return ps(rec.pid, "lstart") === rec.lstart;
}

// O_EXCL create; a holder that is not live (dead, or its pid since reused) is stale and taken over.
// Returns the release function, which only removes the file while it still holds our record, and whose `replacedStale` says
// that it took over the record of a holder that has ended.
export async function takePidfile(file) {
  const mine = processRecord(process.pid);
  let replacedStale = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const fd = fs.openSync(file, "wx");
      fs.writeSync(fd, `${mine}\n`);
      fs.closeSync(fd);
      const release = () => {
        try {
          if (fs.readFileSync(file, "utf8").trim() === mine) fs.rmSync(file, { force: true });
        } catch {}
      };
      release.replacedStale = replacedStale;
      return release;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    let holder = readRecord(file);
    // an empty file is a holder caught between its O_EXCL create and its write
    if (!holder && fs.existsSync(file)) {
      await sleep(200);
      holder = readRecord(file);
    }
    if (isLive(holder)) throw new BusyError(`${file} is held by live pid ${holder.pid} (started ${holder.lstart})`);
    replacedStale ||= fs.existsSync(file);
    fs.rmSync(file, { force: true });
  }
  throw new BusyError(`${file}: lost the race to take it`);
}

// ---- process groups

const active = new Map(); // pgid -> { pid, pgid, tag } for detached children started by this process
let stopping = false;

// TERM the group, any setsid/setpgid descendants, and any tagged orphans; KILL survivors after grace.
export async function stopGroup(pgid, { pid = null, tag = null, graceMs = KILL_GRACE_MS } = {}) {
  await stopTree({ pid, pgid, tag, graceMs });
}

// The recorded process, or what is left of its group after it exited: a group outlives its leader while any member
// lives, and its id cannot be handed to a new group while it does, so a live group whose leader pid is gone is ours.
function pidGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e.code === "ESRCH";
  }
}

export async function stopRecorded(file) {
  const rec = readRecord(file);
  const tag = readTagFile(file);
  const live = isLive(rec);
  const ownGroup = live || Boolean(rec && pidGone(rec.pid) && groupAlive(rec.pgid));
  if (!live && !ownGroup && !tag) return;
  await stopTree({
    pid: live ? rec.pid : null,
    pgid: ownGroup ? rec.pgid : null,
    tag,
    graceMs: KILL_GRACE_MS,
  });
}

// Runs cmd as the leader of its own process group (detached), so a timeout, a signal, or a normal exit
// takes down everything it started (including descendants that moved into their own process group).
// Resolves { exit, timed_out, duration_ms }: exit 124 on timeout, 128+n if killed by signal n.
export function runGroup(cmd, args, { cwd, env, stdout, stderr = stdout, timeoutSec }) {
  const outFd = fs.openSync(stdout, "w");
  const errFd = stderr === stdout ? outFd : fs.openSync(stderr, "w");
  const tag = newProcTag();
  const childEnv = { ...(env ?? process.env), [PROC_TAG_ENV]: tag };
  // tagged processes are no older than this run, so the orphan scan reads only younger processes' environments
  const startedAt = Date.now();
  const started = performance.now();
  let child;
  try {
    child = spawn(cmd, args, { cwd, env: childEnv, detached: true, stdio: ["ignore", outFd, errFd] });
  } finally {
    fs.closeSync(outFd);
    if (errFd !== outFd) fs.closeSync(errFd);
  }
  const pgid = child.pid;
  const entry = pgid ? { pid: child.pid, pgid, tag } : null;
  if (entry) active.set(pgid, entry);
  return new Promise((resolve, reject) => {
    let timedOut = false;
    let stopPromise = null;
    const timer = setTimeout(() => {
      timedOut = true;
      stopPromise = stopTree({ pid: child.pid, pgid, tag, graceMs: KILL_GRACE_MS, startedAt });
    }, Math.min(timeoutSec * 1000, MAX_TIMER_MS));
    const settle = () => {
      clearTimeout(timer);
      if (pgid) active.delete(pgid);
    };
    // once a signal handler owns shutdown, never let the run resume past this await
    child.on("error", (e) => {
      settle();
      if (!stopping) reject(new InfraError(`${cmd}: ${e.message}`));
    });
    child.on("exit", async (code, signal) => {
      const duration_ms = Math.round(performance.now() - started);
      settle();
      try {
        if (stopPromise) {
          await stopPromise;
        } else if (!stopping && pgid) {
          // Reap any leftover group members or setsid/tagged orphans even when the leader exited normally.
          await stopTree({ pid: null, pgid, tag, graceMs: KILL_GRACE_MS, startedAt });
        }
      } catch {}
      if (!stopping)
        resolve({ exit: timedOut ? 124 : code ?? 128 + os.constants.signals[signal], timed_out: timedOut, duration_ms });
    });
  });
}

export const haltIfStopping = () => (stopping ? new Promise(() => {}) : undefined);

// A workspace check's text leads with `SR_REPO=<alias> ` (impl.mjs SR_REPO_RE). Callers keep that text: they read the alias
// from it and the check ids hash it. The shell is handed the command without it and gets the alias in its environment, so
// `SR_REPO=x ! cmd` and `SR_REPO=x ! (a && b)` (not valid sh: the `!` is read as a program name) keep their meaning.
const LEADING_REPO_RE = /^SR_REPO=([A-Za-z0-9][A-Za-z0-9._-]*)\s+/;

// The machine-readable Node report of a host reproduction run (see nodeReportFlags in server/repro-evidence.mjs).
// nodeReportEnv(env, cmd) returns { env, dir, collect }: env is `env` with NODE_OPTIONS extended (appended to; the attester's command
// is never rewritten) so the Node test runner also writes TAP to a private temp file, and collect() returns that file's text
// (null when it is missing or empty: not a Node run, Node too old, a reporter error) and removes the temp directory.
// With `keepIn` (a path that does not exist yet) the report is written there and kept; the other options are nodeReportFlags's.
// With `named`, collectLines(), called before collect(), returns the text of the report that names each test.
export function nodeReportEnv(env, cmd, { keepIn = null, ...reportOptions } = {}) {
  if (keepIn) fs.mkdirSync(keepIn);
  const dir = keepIn ?? fs.mkdtempSync(path.join(os.tmpdir(), "sr-node-report-"));
  const original = env.NODE_OPTIONS;
  const plan = nodeReportFlags(dir, cmd, (p) => pathToFileURL(p).href, path.join, original, reportOptions);
  for (const file of plan.files) fs.writeFileSync(file.path, file.source, { mode: 0o600 });
  const out = { ...env, NODE_OPTIONS: [original, plan.flags].filter(Boolean).join(" "), SR_NODE_REPORT_RESTORE: original === undefined ? "" : `=${original}` };
  const textOf = (file) => {
    try { return fs.readFileSync(file, "utf8") || null; } catch { return null; }
  };
  const collect = () => {
    const text = textOf(plan.report);
    if (!keepIn) fs.rmSync(dir, { recursive: true, force: true });
    return text;
  };
  return { env: out, dir, collect, collectLines: () => textOf(plan.lines) };
}

const NEEDS_NO_QUOTING = /^[\w./+@%:,=-]+$/;

// The tracker's own Vitest report of a host reproduction run (vitestReportFlags): { cmd, collect }. cmd is the command with the
// reporter added, or as it was when it takes none; collect() returns the report's text (null when there is none) and removes the
// temp directory.
function askForVitestReport(cmd) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sr-vitest-report-"));
  const plan = NEEDS_NO_QUOTING.test(dir) ? vitestReportFlags(cmd, dir) : null;
  for (const file of plan?.files ?? []) fs.writeFileSync(file.path, file.source, { mode: 0o600 });
  const collect = () => {
    let text = null;
    try { text = plan && fs.readFileSync(plan.report, "utf8"); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
    return text;
  };
  return { cmd: plan?.cmd ?? cmd, collect };
}

// A check is `sh -c <cmd>` (so a leading `!` inverts natively) with PATH overridden. The run carries what `identify` (`launchIdentity`) gives.
export async function runCheck(cmd, { cwd, pathEnv, extraEnv = {}, timeoutSec, log, pipefail = false, nodeReport = false, vitestReport = false, reportPath, identify }) {
  const repo = String(cmd).match(LEADING_REPO_RE);
  if (repo) {
    cmd = String(cmd).slice(repo[0].length);
    extraEnv = { ...extraEnv, SR_REPO: repo[1] };
  }
  if (vitestReport) {
    const asked = askForVitestReport(cmd);
    try {
      const run = await runCheck(asked.cmd, { cwd, pathEnv, extraEnv, timeoutSec, log, pipefail, nodeReport, identify });
      return { ...run, vitestReport: asked.collect() };
    } catch (e) { asked.collect(); throw e; }
  }
  if (nodeReport) {
    // a reproduction, a twin or a small change: also ask Node for its machine-readable report, returned as `report` (null when there is none)
    const report = nodeReportEnv({ ...process.env, ...extraEnv }, cmd, nodeReport === true ? {} : nodeReport);
    try {
      const run = await runCheck(cmd, { cwd, pathEnv, extraEnv: report.env, timeoutSec, log, pipefail, reportPath: report.dir, identify });
      return { ...run, ...(nodeReport.named && { testLines: report.collectLines() }), report: report.collect() };
    } catch (e) { report.collect(); throw e; }
  }
  const env = { ...process.env, ...extraEnv, PATH: pathEnv };
  // Bash in POSIX mode preserves ordinary sh syntax while retaining the pipeline's failing status.
  const shell = pipefail ? "/bin/bash" : "/bin/sh";
  if (pipefail && !fs.existsSync(shell)) {
    fs.writeFileSync(log, "behavioral pipeline requires Bash with pipefail\n");
    return { exit: 127, timed_out: false, log };
  }
  const flags = pipefail ? ["--posix", "-o", "pipefail", "-c"] : ["-c"];
  const identity = identify?.({ cwd, env, shell: [shell, ...flags], reportPath });
  const r = await runGroup(shell, [...flags, cmd], { cwd, env, stdout: log, timeoutSec });
  return { exit: r.exit, timed_out: r.timed_out, duration_ms: r.duration_ms, log, ...identity };
}

// SIGTERM/SIGINT/SIGHUP: stop every group we started (TERM, KILL after the grace period), release
// the pidfile, exit 128+n.
export function stopOnSignals(release, extraStop) {
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(sig, async () => {
      if (stopping) return;
      stopping = true;
      try {
        await Promise.all([...[...active.values()].map((e) => stopGroup(e.pgid, e)), extraStop()]);
      } finally {
        release();
        process.exit(128 + os.constants.signals[sig]);
      }
    });
  }
}

// Shared main: take the out-dir pidfile, run body, write result.json atomically, map to exit codes.
export async function runMain({ name, pidfile, flagNames, body, onStop = async () => {}, screen = () => {}, admit = async () => {} }) {
  const { flags, problems } = parseFlags(process.argv.slice(2), flagNames);
  if (!flags["out-dir"]) {
    process.stderr.write(`${name}: --out-dir is required${problems.length ? ` (${problems.join("; ")})` : ""}\n`);
    process.exit(1);
  }
  const outDir = path.resolve(flags["out-dir"]);
  const resultFile = path.join(outDir, "result.json");
  const startedAt = new Date().toISOString();
  const timing = () => ({ started_at: startedAt, finished_at: new Date().toISOString() });
  const partial = {};
  let release = () => {};
  let code = 1;
  try {
    fs.mkdirSync(outDir, { recursive: true });
    screen(flags, outDir);
    release = await takePidfile(path.join(outDir, pidfile));
    stopOnSignals(release, () => onStop(outDir));
    const admitted = await admit(flags, outDir, release, partial);
    fs.rmSync(resultFile, { force: true }); // never let a reader take an earlier run's verdict for this one
    if (problems.length) throw new InfraError(problems.join("; "));
    writeJsonAtomic(resultFile, { ...await body(flags, outDir, partial, admitted), ...timing() });
    code = 0;
  } catch (e) {
    if (e instanceof BusyError) {
      process.stderr.write(`${name}: ${e.message}\n`);
      process.exit(EXIT_BUSY);
    }
    process.stderr.write(`${name}: ${e instanceof InfraError ? e.message : e.stack}\n`);
    try {
      if (!(e instanceof SupersededLaunch || (e instanceof RefusedLaunch && fs.existsSync(resultFile)))) writeJsonAtomic(resultFile, { ...partial, error: e.message, ...timing() });
    } catch {}
  } finally {
    release();
  }
  process.exit(code);
}

// ---- check inputs and test-file facts (deterministic; shared with impl.mjs)

// The words of a check command that could name a file: shell operators split segments, a leading
// `!`, VAR=value assignments and flags are dropped (a --flag=value keeps its value), quotes are
// stripped, and a pytest node id `path::name` keeps its path. Each token says whether it is the
// program of its segment.
// Words are split on whitespace outside quotes, so `"tests/my feature.test.mjs"` stays one path.
function shellWords(seg) {
  const words = [];
  let cur = "", quote = null, any = false;
  for (const ch of seg) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      any = true;
    } else if (/\s/.test(ch)) {
      if (cur || any) words.push(cur);
      cur = "";
      any = false;
    } else cur += ch;
  }
  if (cur || any) words.push(cur);
  return words;
}

export function checkTokens(cmd) {
  const out = [];
  for (const seg of String(cmd).split(/&&|\|\||[;|]/)) {
    let first = true;
    for (let tok of shellWords(seg.trim().replace(/^!\s*/, ""))) {
      if (!tok) continue;
      if (first && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) continue;
      if (tok.startsWith("-")) {
        const eq = tok.indexOf("=");
        if (eq < 0) continue;
        tok = tok.slice(eq + 1);
        if (!tok) continue;
        out.push({ token: tok.split("::")[0], program: false });
        continue;
      }
      out.push({ token: tok.split("::")[0], program: first });
      first = false;
    }
  }
  return out;
}

// Test files by path convention (server/test-paths.mjs), plus the plan's "## Test paths" globs (--test-paths).
export { TEST_PATH_RE };

const normRel = (p) => p.replace(/^\.\//, "").replace(/\/+$/, "");

// Files the checks read, as they exist at baseSha: the program when it is a repo path, plus every
// argument that names a repo file or directory there.
export function checkInputs(wt, baseSha, checks) {
  const candidates = [];
  for (const c of checks) {
    for (const { token, program } of checkTokens(c.cmd)) {
      if (token.startsWith("/") || token.startsWith("~") || token.includes("$") || token.includes("*")) continue;
      const rel = normRel(token);
      if (!rel || rel === ".." || rel.startsWith("../")) continue;
      candidates.push({ rel, program, ac: c.ac ?? null, cmd: c.cmd });
    }
  }
  const present = existAtRevision(wt, baseSha, [...new Set(candidates.map((x) => x.rel))]);
  return candidates.filter((x) => present.get(x.rel)).map(({ rel, program, ac, cmd }) => ({ path: rel, program, ac, cmd }));
}

// Which of `rels` exist as objects at `rev` (what `git cat-file -e <rev>:<rel>` answers, one spawn per path), asked in a
// single `cat-file --batch-check`. A gitlink (listed as "submodule", where -e asks whether its commit is present), a path
// git could not read back from a line of its own (a line break, a leading or trailing blank) and any answer that does
// not line up with the question are asked one spawn at a time.
export function existAtRevision(wt, rev, rels) {
  const out = new Map();
  const single = (rel) => gitOk(wt, ["cat-file", "-e", `${rev}:${rel}`]);
  const batched = rels.filter((rel) => !/[\r\n\0]|^\s|\s$/.test(rel));
  if (batched.length) {
    const r = spawnSync("git", ["-C", wt, "cat-file", "--batch-check"], { input: batched.map((rel) => `${rev}:${rel}\n`).join(""), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (r.error) throw new InfraError(`git cat-file --batch-check: ${r.error.message}`);
    const lines = r.stdout.split("\n");
    lines.pop();
    if (r.status === 0 && lines.length === batched.length && /^\S/.test(rev)) {
      for (const [i, rel] of batched.entries()) {
        const line = lines[i];
        if (/^[0-9a-f]{40,64} (?:blob|tree|commit|tag) \d+$/.test(line)) out.set(rel, true);
        else if (line === `${rev}:${rel} missing`) out.set(rel, false);
      }
    }
  }
  for (const rel of rels) if (!out.has(rel)) out.set(rel, single(rel));
  return out;
}

// The test files a check command names that do not exist in the worktree yet (paths as written, `./` dropped, in
// command order). A [new] check names files its step creates; runners such as vitest and `encore test` run the files
// that exist and exit 0 for the rest, so such a check passes on the base without testing anything.
// A token counts only when it is not a segment's program, matches the test-path matcher as written and is a plain
// relative path: no `$`, `*`, `~`, `...`, `..` or absolute path. It counts as present when it exists relative to wt or
// relative to wt/<D> for any other non-program token D that is an existing directory (`--prefix app`, `cd app && ...`,
// `-C dir`). The matcher never sees D/token: with a `tests/` directory named, any word (`run`, `-k smoke`) would match.
// Every doubt answers "present": a false report would leave a lane that can never pass, a missed one is what the
// harness did before. Not reported: files named by a
// segment that only inspects files (`! test -f old.test.ts`), and everything when the command moves into a directory
// the harness cannot resolve (`cd $WS/app && ...`).
export function missingNamedTests(wt, cmd, testGlobs = []) {
  const isTest = testPathMatcher(testGlobs);
  const exists = (rel) => fs.existsSync(path.join(wt, rel));
  const isDir = (rel) => {
    try {
      return fs.statSync(path.join(wt, rel)).isDirectory();
    } catch {
      return false;
    }
  };
  const named = [];
  const dirs = [];
  let segmentProgram = "";
  for (const { token, program } of checkTokens(cmd)) {
    if (program) {
      segmentProgram = path.basename(token);
      continue;
    }
    if (token.includes("*")) continue;
    if (token.startsWith("/") || /[$~]/.test(token)) {
      // a directory outside the worktree or from a variable (`cd $WS/app`) may be where the command runs: judge nothing
      if (!/\.[^/.]+$/.test(path.basename(token.replace(/\/+$/, "")))) return [];
      continue;
    }
    const rel = normRel(token);
    if (!rel || rel === ".." || rel.startsWith("../") || rel.includes("...")) continue;
    if (isDir(rel)) dirs.push(rel);
    if (!INSPECT_ONLY.has(segmentProgram)) named.push(rel);
  }
  // Package names need not match directory names. Resolve exact names from manifests first, then use
  // directory names for selectors without a manifest match (including Nx project names).
  const selectors = [];
  for (const m of String(cmd).matchAll(/(?:^|\s)(?:--filter|-F|--workspace|-w)(?:=|\s+)["']?([^\s"']+)/g)) selectors.push(m[1]);
  for (const m of String(cmd).matchAll(/\bnx\s+(?:run\s+)?([^\s:]+):/g)) selectors.push(m[1]);
  let selectedDirs = null;
  let listedFiles = [];
  const resolveSelected = () => {
    if (selectedDirs !== null) return selectedDirs;
    const r = spawnSync("git", ["-C", wt, "ls-files", "-co", "--exclude-standard", "-z"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    listedFiles = r.status === 0 ? r.stdout.split("\0").filter(Boolean) : [];
    const packages = new Map();
    for (const file of new Set(listedFiles.filter((name) => path.basename(name) === "package.json"))) {
      let name;
      try {
        name = JSON.parse(fs.readFileSync(path.join(wt, file), "utf8"))?.name;
      } catch {
        continue;
      }
      if (typeof name !== "string") continue;
      const roots = packages.get(name) ?? [];
      roots.push(path.dirname(file));
      packages.set(name, roots);
    }
    selectedDirs = selectors.map((selector) => {
      if (packages.has(selector)) return packages.get(selector);
      if (!selector.startsWith("@") && !path.isAbsolute(selector) && !selector.split("/").includes("..") && selector.includes("/") && isDir(normRel(selector))) return [normRel(selector)];
      const name = selector.replace(/\.\.\.$/, "").replace(/[{}^!]/g, "");
      if (name.includes("/") || name.startsWith("@")) return [];
      const roots = new Set();
      for (const file of listedFiles) {
        const dirs = file.split("/").slice(0, -1);
        for (const [index, dir] of dirs.entries()) {
          if (dir === name) roots.add(dirs.slice(0, index + 1).join("/"));
        }
      }
      return [...roots];
    });
    return selectedDirs;
  };
  // The listed files by their last path segment, in listing order: a file ends with `/${rel}` or equals it only when its
  // last segment is the last segment of rel, so a lookup scans that bucket instead of the whole listing.
  let byLastSegment = null;
  const sharingLastSegment = (rel) => {
    if (byLastSegment === null) {
      byLastSegment = new Map();
      for (const file of listedFiles) {
        const last = file.slice(file.lastIndexOf("/") + 1);
        const bucket = byLastSegment.get(last);
        if (bucket) bucket.push(file);
        else byLastSegment.set(last, [file]);
      }
    }
    return byLastSegment.get(rel.slice(rel.lastIndexOf("/") + 1)) ?? [];
  };
  const inSelected = (rel) => resolveSelected().some((roots) => roots.length
    ? roots.some((root) => exists(path.join(root, rel)))
    // Unresolved selectors may refer to a project outside the known package layout.
    : sharingLastSegment(rel).some((file) => (file === rel || file.endsWith(`/${rel}`)) && exists(file)));
  // A wrapper script may run the runner from a subdirectory of its own (`scripts/run.sh src/a.test.ts` that cds into
  // app/): when the command names no directory, a token that is absent at the root but is the tail of exactly one
  // file in the repo counts as present. A command that names its directory (`cd app && ...`) is judged there only.
  const uniqueTail = (rel) => {
    if (dirs.length) return false;
    if (selectedDirs === null) resolveSelected();
    const hits = sharingLastSegment(rel).filter((file) => file.endsWith(`/${rel}`) && exists(file));
    return hits.length === 1;
  };
  const missing = [];
  for (const rel of named) {
    if (missing.includes(rel) || !isTest(rel)) continue;
    if (selectors.length ? inSelected(rel) : exists(rel) || dirs.some((d) => exists(`${d}/${rel}`)) || uniqueTail(rel)) continue;
    missing.push(rel);
  }
  return missing;
}

const wordText = ({ parts }) => parts.map((part) => {
  if (part.type === "Lit") return part.value.replace(/\\([^])/g, "$1");
  if (part.type === "DblQuoted") return wordText(part);
  return part.type === "SglQuoted" ? part.value : "";
}).join("");

// The options of test runners and of what starts them that take no value. Any other option takes the next word.
const OPTION_WITHOUT_VALUE = new RegExp(`^(?:-[ilqsvxy]+|--(?:no-[\\w-]+|${[
  "test|test-only|test-force-exit|test-update-snapshots|enable-source-maps|expose-gc|trace-(?:warnings|uncaught|deprecation)|throw-deprecation",
  "experimental-(?:strip-types|transform-types|test-coverage|test-module-mocks|test-snapshots|vm-modules|sqlite)",
  "run|globals|coverage|silent|passWithNoTests|typecheck|runInBand|ci|verbose|quiet|colors|json|detectOpenHandles|forceExit|findRelatedTests|runTestsByPath",
  "lf|ff|nf|last-failed|failed-first|exitfirst|showlocals|strict|strict-markers|strict-config|disable-warnings|stepwise",
  "testdox|stop-on-failure|stop-on-error|headed|forbid-only|yes|offline|recursive|if-present|release",
].join("|")})?)$`);
const MOVES_SHELL = new Set(["cd", "pushd", "popd"]);
const STARTS_ANOTHER = new Set(["env", "command"]);

/** `cmd` with `_` for each word that is no file operand of its test runner, or of its programs when it names no known runner. Empty when no shell can read it. */
function withRunnerOperands(cmd) {
  const calls = [];
  const changes = [];
  const replace = ({ start, end }, by = "_") => changes.push({ start, end, by });
  try {
    shellSyntax.walk(shellSyntax.parse(cmd), (node) => {
      if (node?.type === "CallExpr" && node.args?.length) calls.push(node.args.map((word) => ({ start: word.start, end: word.end, text: wordText(word) })));
      if (node?.type === "Assign") replace(node, "_=");
      if (node?.type === "Redirect" && !node.hdoc) replace(node, ">_");
      if (node?.type === "TestClause") replace(node, "true");
      return true;
    });
  } catch {
    return "";
  }
  const programOf = (words) => path.basename(words.find(({ text }) => !STARTS_ANOTHER.has(text) && !/^\w+=/.test(text))?.text ?? "");
  const others = calls.filter((words) => !MOVES_SHELL.has(programOf(words)));
  const programs = others.filter((words) => !INSPECT_ONLY.has(programOf(words)));
  const runners = programs.filter((words) => [TEST_PROGRAM_RE, TEST_SUBCOMMAND_RE].some((names) => names.test(words.map(({ text }) => text).join(" "))));
  const counted = runners.length ? runners : programs.filter((words) => !words.some(({ text }) => STATIC_TOOLS.has(path.basename(text))));
  for (const words of others) {
    if (!counted.includes(words)) {
      for (const word of words) replace(word);
      continue;
    }
    const isShell = /^(?:ba|da|z)?sh$/.test(programOf(words));
    for (const [i, { text, ...word }] of words.entries()) {
      const before = words[i - 1]?.text ?? "";
      if (isShell && /^-[a-z]*c$/.test(before)) replace(word, `'${withRunnerOperands(text).replaceAll("'", "'\\''")}'`);
      else if (text.startsWith("-") ? /[=/]/.test(text) : /^\w+=/.test(text)) replace(word);
      // a value without a dot and a slash names no file: `-m pytest`, `--filter app`
      else if (/^-[^=]*$/.test(before) && !OPTION_WITHOUT_VALUE.test(before) && /[./]/.test(text)) replace(word);
    }
  }
  const bytes = Buffer.from(cmd);
  let text = "";
  let at = 0;
  for (const { start, end, by } of changes.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (start < at) continue;
    text += bytes.subarray(at, start) + by;
    at = end;
  }
  return text + bytes.subarray(at);
}

/** The test files of `commit` that `cmd` gives its test runner as a file: those an [extends] check can extend. */
export function namedTestsAt(wt, cmd, testGlobs, commit) {
  const isTest = testPathMatcher(testGlobs);
  const tracked = git(wt, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", `${commit}`], null).out.split("\0");
  const operands = withRunnerOperands(cmd);
  return tracked.filter((file) => isTest(file) && commandRunsFile(operands, file));
}

// The missing test files of a [new] or [extends] test check that exited 0 (else []): exit 0 with files absent means the runner
// skipped them, so the pass says nothing about the change.
const NEW_TEST_KINDS = new Set(["behavioral_test", "regression_check"]);
export function newCheckMissingTests(wt, check, row, testGlobs = []) {
  if (!["new", "extends"].includes(row.behavior) || !NEW_TEST_KINDS.has(row.check_kind) || row.exit !== 0 || row.timed_out) return [];
  const missing = missingNamedTests(wt, check.cmd, testGlobs);
  if (row.behavior === "new") return missing;
  const operands = checkTokens(withRunnerOperands(check.cmd)).map(({ token }) => normRel(token));
  return missing.filter((file) => operands.includes(file));
}

// Resolve the effective diff base for fromSha..toSha: when fromSha is not an ancestor of toSha
// (e.g. a returned task's fresh lane branched from an earlier wave's task.last_branch while
// --diff-base is the new wave's integration head), use their unique merge-base so earlier waves'
// merged files are not misreported as deleted or reverted by this lane. Fails closed on
// unrelated histories, unreadable commits, or ambiguous criss-cross merges (>1 best merge-base).
const HEX_SHA_RE = /^[0-9a-f]{7,64}$/i;
export function resolveDiffBase(wt, fromSha, toSha) {
  if (!fromSha || !toSha) return fromSha;
  for (const [label, sha] of [["base", fromSha], ["head", toSha]]) {
    if (typeof sha !== "string" || !HEX_SHA_RE.test(sha))
      throw new InfraError(`invalid ${label} commit OID: ${sha}`);
    const t = git(wt, ["cat-file", "-t", sha], null);
    if (t.status !== 0 || t.out.trim() !== "commit") {
      const got = t.status === 0 ? `git ${t.out.trim()}, not a commit` : (t.err || "not a valid commit");
      throw new InfraError(`invalid ${label} ${sha}: ${got}`);
    }
    const rev = git(wt, ["rev-parse", "-q", "--verify", `${sha}^{commit}`], null);
    if (rev.status !== 0 || !rev.out.trim().toLowerCase().startsWith(sha.toLowerCase()))
      throw new InfraError(`invalid ${label} ${sha}: resolved to a ref name rather than a commit OID`);
  }
  if (fromSha === toSha) return fromSha;
  if (gitOk(wt, ["merge-base", "--is-ancestor", fromSha, toSha])) return fromSha;
  const r = git(wt, ["merge-base", "--all", fromSha, toSha], null);
  const bases = r.status === 0 ? r.out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  if (bases.length === 1) return bases[0];
  if (bases.length > 1)
    throw new InfraError(`ambiguous merge-base between ${fromSha} and ${toSha} (${bases.length} best ancestors); reconcile branches before continuing`);
  throw new InfraError(`could not resolve merge-base between ${fromSha} and ${toSha}${r.err ? `: ${r.err}` : " (unrelated histories)"}`);
}

export function changedFiles(wt, fromSha, toSha) {
  if (!fromSha || !toSha || fromSha === toSha) return [];
  // -z: paths come raw (no C-quoting of non-ASCII, tabs or newlines), as NUL-separated status/path pairs;
  // --ignore-submodules=none ensures primary-repo diff.ignoreSubmodules config cannot hide protected gitlink edits.
  const parts = git(wt, ["diff", "--ignore-submodules=none", "--name-status", "--no-renames", "-z", `${fromSha}..${toSha}`]).out.split("\0");
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) out.push({ status: parts[i][0], path: parts[i + 1] });
  return out;
}

// The dependency files the changed-file evidence names (the same names environmentReceipt fingerprints).
const DEPENDENCY_FILE = /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|go\.sum|uv\.lock|poetry\.lock|requirements\.txt)$/;
export const dependencyChangesOf = (paths) => [...new Set(paths.filter((p) => DEPENDENCY_FILE.test(p)))].sort();
// The changed-file evidence of a revision pair: each changed path once, sorted, one per line.
export const changedPathList = (wt, fromSha, toSha) => [...new Set(changedFiles(wt, fromSha, toSha).map((f) => f.path))].sort();
export const changedFilesText = (paths) => paths.map((p) => `${p}\n`).join("");
export function writeChangedFiles(file, paths) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, changedFilesText(paths));
  return file;
}

const TEST_MODIFIER = "skip|only|todo|each|for|concurrent|sequential|serial|fails|failing|fixme|skipIf|runIf|todoIf|if";
const JS_TEST = new RegExp(`^\\s*(?:(?:await|return|void)\\s+)?(?:(?:t|ctx|context|Deno)\\.)?(?:test|it|xtest|xit|fit)(?:\\.(?:${TEST_MODIFIER}))*\\s*[(\`<]`);
const TEST_DECLARATIONS = [
  [/\.[cm]?[jt]sx?$/, [JS_TEST]],
  [/\.py$/, [/^\s*(?:async\s+)?def\s+test\w*\s*\(/]],
  [/\.php$/, [/^\s*(?:(?:final|public|protected|private|static)\s+)*function\s+test\w*\s*\(/i, /^\s*#\[(?:[\w\\]*\\)?Test\b/, /^\s*(?:\/\*)?\*+\s*@test\b/, JS_TEST]],
  [/\.go$/, [/^func\s+(?:\(\s*\w*\s*\*?\w+\s*\)\s+)?(?:Test(?!Main\b)|Fuzz|Example)(?![a-z])\w*\s*\(/]],
  [/\.rs$/, [/^\s*#\[(?:\w+::)*(?:test|rstest|test_case)\b/]],
];
const HOLDS_NO_TESTS = /\.(?:json|jsonl|md|txt|csv|tsv|snap|xml|ya?ml|toml|lock|html|css|svg|png|jpe?g|gif|webp|pdf)$/i;
// Rust keeps unit tests beside the code, so its declarations count in every file
const mayDeclareTests = (file, isTest) => isTest(file) || file.endsWith(".rs");

function declaredTests(wt, from, to, file) {
  const declarations = TEST_DECLARATIONS.find(([name]) => name.test(file))?.[1];
  if (!declarations) return HOLDS_NO_TESTS.test(file) ? { added: 0, removed: 0 } : { added: null, removed: null };
  const patch = git(wt, ["--literal-pathspecs", "diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--unified=0", `${from}..${to}`, "--", file]).out;
  const lines = patch.split("\n");
  const changed = lines.slice(Math.max(0, lines.findIndex((line) => line.startsWith("@@"))));
  const count = (sign) => changed.filter((line) => line[0] === sign && declarations.some((declares) => declares.test(line.slice(1)))).length;
  return { added: count("+"), removed: count("-") };
}

/** What `from..to` added and removed: test files, the lines of tests and of code, and tests (null when a file's language is not read). */
function testChange(wt, from, to, changed, isTest) {
  const none = () => ({ added: 0, removed: 0 });
  const change = { test_files: { added: 0, deleted: 0 }, test_lines: none(), code_lines: none(), tests: none() };
  if (!changed.length) return change;
  const add = (total, { added, removed }) => {
    total.added = added === null || total.added === null ? null : total.added + added;
    total.removed = removed === null || total.removed === null ? null : total.removed + removed;
  };
  for (const { path: file, status } of changed) {
    if (!isTest(file)) continue;
    if (status === "A") change.test_files.added++;
    if (status === "D") change.test_files.deleted++;
  }
  const rows = git(wt, ["diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "--numstat", "-z", `${from}..${to}`]).out.split("\0").filter(Boolean);
  for (const row of rows) {
    const [added, removed, ...rest] = row.split("\t");
    const file = rest.join("\t");
    if (added === "-") continue;
    add(isTest(file) ? change.test_lines : change.code_lines, { added: Number(added), removed: Number(removed) });
    if (mayDeclareTests(file, isTest)) add(change.tests, declaredTests(wt, from, to, file));
  }
  return change;
}

function testChangeOrNull(...args) {
  try {
    return testChange(...args);
  } catch {
    return null;
  }
}

function effectSurfaceOrReason(scan) {
  try {
    return scanEffectSurface(scan);
  } catch (e) {
    return { not_measured: e.message };
  }
}

/**
 * What `diffBase..headSha` changed. The effect surface is measured only when `declaredEffects` is given: the effects the step
 * declares, or null when it declares none. The server leaves it out and measures the surface itself.
 */
export function diffFacts(wt, diffBase, headSha, checks, testGlobs = [], declaredEffects = undefined) {
  const effectiveBase = resolveDiffBase(wt, diffBase, headSha);
  const changed = changedFiles(wt, effectiveBase, headSha);
  const inputs = checkInputs(wt, effectiveBase, checks);
  const touches = (file, input) => file === input || file.startsWith(`${input}/`);
  const check_inputs_modified = [];
  for (const inp of inputs)
    for (const f of changed)
      if (touches(f.path, inp.path) && f.status !== "A")
        check_inputs_modified.push({ path: f.path, status: f.status, ac: inp.ac, cmd: inp.cmd, is_program: inp.program && f.path === inp.path });
  const isTest = testPathMatcher(testGlobs);
  const tests = changed.filter((f) => isTest(f.path));
  return {
    diff_base: effectiveBase,
    changed_files: changed,
    check_inputs_modified,
    test_files_changed: {
      modified: tests.filter((f) => f.status === "M").map((f) => f.path),
      deleted: tests.filter((f) => f.status === "D").map((f) => f.path),
      added: tests.filter((f) => f.status === "A").map((f) => f.path),
    },
    test_change: testChangeOrNull(wt, effectiveBase, headSha, changed, isTest),
    ...(declaredEffects !== undefined && { effect_surface: effectSurfaceOrReason({ repo: wt, base: effectiveBase, head: headSha, testGlobs, declaredEffects }) }),
  };
}

function baselineSection(baseChecks, testLifecycle) {
  const extending = baseChecks.filter((c) => c.extends_files);
  const passing = baseChecks.filter((c) => c.exit === 0 && !c.git_absent);
  const vacuous = passing.filter((c) => c.vacuous);
  const real = passing.filter((c) => !c.vacuous && !c.extends_files);
  const lines = ["", "## Baseline (measured by the harness before you started)"];
  if (!passing.length) lines.push("Every acceptance check fails on the starting code, so each one can prove your change.");
  if (real.length) {
    lines.push(`These acceptance checks ALREADY PASS on the starting code, so they cannot prove your change. ${testLifecycle
      ? "When your change alters what the product does for a user or a caller, add a case that fails without it and passes with it"
      : "Add or extend a test that fails without your change and passes with it"}:`);
    for (const c of real) lines.push(`- ${c.ac ?? "check"}: \`${c.cmd}\``);
  }
  if (vacuous.length) {
    // exit 0 only because the runner skipped files that do not exist yet: not a pass the change has to preserve
    lines.push("These acceptance checks passed on the starting code only because the test files they name do not exist yet, so the runner skipped them. Each one will fail until every named file exists, so create them:");
    for (const c of vacuous) lines.push(`- ${c.ac ?? "check"}: \`${c.cmd}\` (missing: ${c.missing_tests.join(", ")})`);
  }
  if (extending.length) {
    lines.push("These acceptance checks extend a test file that is there already, so a pass on the starting code is expected. Add your cases to that file: a check is accepted only when this step adds a test case there, or adds or changes an assertion:");
    for (const c of extending) lines.push(`- ${c.ac ?? "check"}: \`${c.cmd}\` (extend: ${c.extends_files.join(", ")})`);
  }
  return `${lines.join("\n")}\n`;
}

// ---- reproductions (the finding-to-test handoff)
// The server hands over every reproduction of the task in --repros-file: {"repros": [{id, file, cmd, behaviour, status
// ("proposed" | "verified" | "rejected"), reviewed_sha, content_file, content_sha256, last_run, reject_reason, name ("T-n/R-n"),
// file_sha256 (the digests of the test's own bytes and of its recorded edits), other_sha256 (those of other reviewers' tests
// at the same path), unread_edit (an edit whose digest is not known any more)}]}.
//   proposed  written into the worktree and run on the lane's current commit. Kept only when the run exits non-zero because
//             a test failed (reproVerdict); anything else removes the file again and the reason goes back in result.json.
//             A file that is there already with the test's own bytes is run as it is and never removed; other bytes reject it.
//   verified  (an earlier iteration, maybe another lane) put back from content_file when the worktree lacks it, never
//             overwritten when it is there (the executor may have fixed an import), and run now, so the prompt can say what
//             it does today. A file that is neither the test nor a recorded edit of it (holdsTest) is left alone and not run.
//   rejected  shown to the executor as a finding in prose, nothing more.
// After the executor each kept file is a check of the iteration (a row with `repro`), and the file's sha256 at the end is
// compared with the one at the start: an edit or a deletion is reported for the server to put to the attester.

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const ANSI_STRIP = /\x1b\[[0-9;]*[A-Za-z]/g;
const logText = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
const outputTail = (file) => {
  const text = logText(file).replace(ANSI_STRIP, "").trimEnd();
  const tail = text.split("\n").slice(-25).join("\n");
  return tail.length > 1500 ? `...${tail.slice(-1500)}` : tail;
};

// Where the reproductions are judged: "container" (a run whose tracker reruns them in the approved service, so the host may
// lack their runtime: they are never run here) or "host" (the default, and every older repros file).
export function reproJudge(file) {
  if (!file) return "host";
  const j = readJson(file, "repros file");
  return !Array.isArray(j) && j?.judge === "container" ? "container" : "host";
}

export function readRepros(file) {
  if (!file) return [];
  const j = readJson(file, "repros file");
  const list = Array.isArray(j) ? j : j?.repros;
  if (!Array.isArray(list) || !list.every((r) => r && typeof r.id === "string" && typeof r.file === "string" && typeof r.cmd === "string" && typeof r.status === "string"))
    throw new InfraError(`repros file ${file}: want {"repros": [{"id","file","cmd","status",...}]}`);
  return list;
}

// Where a reproduction file is written, or why it may not be: a plain path under the worktree (also once the symlinks
// of its directories are followed) that git would not ignore.
function reproTarget(wt, rel) {
  const { abs, problem } = pathIn(wt, rel);
  if (problem) return { problem };
  if (gitOk(wt, ["check-ignore", "-q", "--", rel])) return { problem: `FILE ${rel} is ignored by git, so it could not be committed with the lane's work` };
  return { abs };
}

// Writes a file that must not exist yet; returns the directories it had to create (deepest first) for removeNew.
function writeNew(wt, abs, content) {
  const created = [];
  for (let d = path.dirname(abs); d !== wt && !fs.existsSync(d); d = path.dirname(d)) created.push(d);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, { flag: "wx" });
  return created;
}
function removeNew(abs, created) {
  fs.rmSync(abs, { force: true });
  for (const d of created) {
    try {
      fs.rmdirSync(d);
    } catch {
      break;
    }
  }
}

function headHasOtherBytes(wt, rel) {
  const head = git(wt, ["rev-parse", "-q", "--verify", `HEAD:${rel}`], null);
  return head.status === 0 && head.out !== git(wt, ["hash-object", "--no-filters", "--", rel]).out;
}

const readContent = (r) => {
  try {
    const buf = fs.readFileSync(r.content_file);
    if (r.content_sha256 && sha256(buf) !== r.content_sha256) return { problem: `the saved content of ${r.id} does not match its recorded hash` };
    return { buf };
  } catch (e) {
    return { problem: `the saved content of ${r.id} is unreadable (${e.code ?? e.message})` };
  }
};

/** Whether bytes with this digest are the reviewer's test: its stored content or what a recorded edit made of it. */
export const holdsTest = (test, digest) => typeof digest === "string" && (test.file_sha256 ?? [test.content_sha256]).includes(digest);

/** The source to judge a run of the test by: the stored one, or for a recorded edit the bytes that ran. */
export const sourceThatRan = (test, { digest, text }) => (digest === test.content_sha256 ? test.source : text);

/** The result fields of a check whose reviewer's test was not run, because its path holds other bytes. */
export function otherFileResult({ id, name = id, file, unread_edit }) {
  const lostEdit = unread_edit ? ": the bytes of a recorded edit of it are not known any more, so only the reviewer's own are accepted; disposition_repro retires the test" : "";
  return { exit: 1, timed_out: false, log: null, execution_status: "did_not_run", acceptance_valid: false, acceptance_reason: `${file} does not hold the test ${name}${lostEdit}` };
}

/** The digest and the text of a file, or null when it cannot be read. */
export function readTestFile(file) {
  try {
    const bytes = fs.readFileSync(file);
    return { digest: sha256(bytes), text: bytes.toString("utf8") };
  } catch {
    return null;
  }
}

const realPath = (file) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
};

/**
 * Why a run on the host does not prove that the body of a reviewer's test ran (bodyProof), or null when it does.
 * `run` is runCheck's result with both reports asked for (REPRO_REPORTS), `root` the checkout it ran in, `test` the reviewer's
 * test: its id, its file relative to that checkout and its stored source.
 */
export function unprovenBody(run, { cmd, root, test, phase }) {
  if (typeof test.file !== "string" || typeof test.source !== "string") return `the stored source of ${test.id} is not known, so nothing shows that the test's body ran`;
  return bodyProof({ cmd: String(cmd ?? "").replace(LEADING_REPO_RE, ""), text: logText(run.log), source: test.source, file: realPath(path.join(root, test.file)),
    report: run.report, vitestReport: run.vitestReport, phase });
}
export const REPRO_REPORTS = { nodeReport: true, vitestReport: true };

/**
 * The row of a check that has to pass a reviewer's test, refused for `reason`: no test of it is counted. A run that did not come
 * about keeps its own reason and count, and one that ran no test (`non_run`) its own reason.
 */
export function refuseUnproven(row, reason) {
  if (!reason) return row;
  const didNotRun = row.git_absent || row.property?.binding.ok === false || ["infrastructure_failure", "did_not_run"].includes(row.execution_status);
  if (didNotRun) return { ...row, acceptance_valid: false, acceptance_reason: row.acceptance_reason ?? reason };
  return { ...row, executed_count: 0, acceptance_valid: false, acceptance_reason: (row.non_run && row.acceptance_reason) || reason };
}

// Did a test FAIL, or could the command not run one? A run that exits non-zero is a failing test unless: it timed out, the
// shell could not start it (126/127) or a signal ended it, the runner printed one of the non-run cases (no test files, zero
// tests, missing script or runner: check-delta's nonRunReason, which checkResult only applies to a run that exited 0), the
// output shows an infrastructure failure, the command names a test file that does not exist, or it printed no failure line
// at all (a silent exit 1 cannot be told from a crash), or it does not prove that the body of `test` ran (unprovenBody).
export function reproVerdict(run, log, wt, cmd, testGlobs, test) {
  if (run.timed_out) return { ok: false, reason: "the command timed out, so it demonstrates nothing" };
  if (gitAbsent({ exit: run.exit, text: logText(log), argv: [String(cmd ?? "")] })) return { ok: false, reason: `the command could not run: ${GIT_ABSENT_REASON}` };
  if (run.exit === 0) return { ok: false, reason: "it passes on this commit, so it does not demonstrate the defect" };
  if (run.exit === 126 || run.exit === 127) return { ok: false, reason: `the command could not run (exit ${run.exit})` };
  if (run.exit > 128) return { ok: false, reason: `the command was killed by a signal (exit ${run.exit})` };
  const text = logText(log).replace(ANSI_STRIP, "");
  const nonRun = nonRunReason(text);
  if (nonRun) return { ok: false, reason: `the command ran no test: ${nonRun}` };
  if (infrastructureFailure(text)) return { ok: false, reason: "the command could not run: its output shows an infrastructure failure, not a failing test" };
  // a Node run is judged from its machine-readable report only (run.report, see nodeReportEnv), never from its console text:
  // a run with a report is a Node run whatever its console says; one without is a Node run only when its recorded command
  // names a node test runner (isNodeRun reads the command, never the console, which the code under test and wrappers write),
  // and then nothing is verified. A report whose only failures are file wrappers (a
  // parse error, a throw at import, process.exitCode) ran no failing test. The named files are checked first, for every run:
  // a failing body from a fallback command (`node --test missing.test.mjs || node --test other.test.mjs`) is not the
  // reproduction's own failure.
  const missing = missingNamedTests(wt, cmd, testGlobs);
  if (missing.length) return { ok: false, reason: `the command names test file(s) that do not exist, so the runner may have skipped them: ${missing.join(", ")}` };
  const refused = nodeReporterRefusal(text);
  if (refused) return { ok: false, reason: `the command could not run: ${refused}` };
  const unproven = unprovenBody(run, { cmd, root: wt, test, phase: "validate" });
  if (unproven) return { ok: false, reason: unproven };
  if (run.report || isNodeRun(cmd)) {
    const nodeFailed = nodeFailedEntries(run.report);
    if (!nodeFailed) return { ok: false, reason: `the command exited ${run.exit} without a machine-readable Node test report, so a failing test body cannot be confirmed` };
    if (nodeFailed.bodies === 0) return { ok: false, reason: `the command exited ${run.exit} without a failing test body` };
    return { ok: true };
  }
  const evidence = failureEvidence(log);
  if (!evidence.complete && !evidence.truncated) return { ok: false, reason: `the command exited ${run.exit} without printing any failure, so a failing test cannot be told from a crash` };
  return { ok: true };
}

// The start of an iteration: verify the proposed reproductions, put back the verified ones and run them.
async function startRepros({ repros, wt, outDir, baseSha, pathEnv, extraEnv, timeoutSec, testGlobs, judge = "host", identify }) {
  const kept = []; // verified now or earlier: checks of this iteration
  const outcomes = []; // one per reproduction handled, for result.json
  const rejected = []; // shown to the executor as prose
  const runIt = async (r, log, outcome) => {
    const run = await runCheck(r.cmd, { cwd: wt, pathEnv, extraEnv, timeoutSec, log, ...REPRO_REPORTS, identify: identify("reviewer test") });
    if (run.run) outcome.start_run = { cmd: r.cmd, ...recordOf(run) };
    await haltIfStopping();
    return run;
  };
  for (const r of repros) {
    if (r.status === "rejected") {
      rejected.push({ id: r.id, behaviour: r.behaviour ?? "", reason: r.reject_reason ?? "rejected earlier" });
      continue;
    }
    const log = path.join(outDir, `repro-${r.id}.log`);
    const base = { id: r.id, file: r.file, cmd: r.cmd, behaviour: r.behaviour ?? "", reviewed_sha: r.reviewed_sha ?? null, content_sha256: r.content_sha256 ?? null, was: r.status };
    const reject = (reason) => {
      rejected.push({ id: r.id, behaviour: base.behaviour, reason });
      outcomes.push({ ...base, outcome: "rejected", reason, base_sha: baseSha });
    };
    const target = reproTarget(wt, r.file);
    if (target.problem) {
      reject(target.problem);
      continue;
    }
    const exists = () => fs.existsSync(target.abs);
    if (r.status === "proposed") {
      const there = readTestFile(target.abs);
      const ownFileIsThere = there !== null && there.digest === r.content_sha256 && !headHasOtherBytes(wt, r.file);
      if (!ownFileIsThere && (exists() || gitOk(wt, ["cat-file", "-e", `HEAD:${r.file}`]))) {
        reject(`${r.file} already exists on ${baseSha.slice(0, 10)}: a reproduction must be a new file`);
        continue;
      }
      const content = readContent(r);
      if (content.problem) {
        reject(content.problem);
        continue;
      }
      let created = null;
      try {
        if (!ownFileIsThere) created = writeNew(wt, target.abs, content.buf);
      } catch (e) {
        reject(`the file could not be written: ${e.code ?? e.message}`);
        continue;
      }
      const run = await runIt(r, log, base);
      const source = content.buf.toString("utf8");
      const verdict = reproVerdict(run, log, wt, r.cmd, testGlobs, { id: r.id, file: r.file, source });
      if (!verdict.ok) {
        if (created) removeNew(target.abs, created);
        reject(verdict.reason);
        continue;
      }
      const start = sha256(content.buf);
      const out = { ...base, outcome: "verified", base_sha: baseSha, same_commit: r.reviewed_sha === baseSha, exit: run.exit, start_sha256: start };
      outcomes.push(out);
      kept.push({ ...r, ...base, now: { state: "fails", exit: run.exit, tail: outputTail(log) }, verified: out, start_sha256: start, abs: target.abs, source });
      continue;
    }
    // verified earlier: put it back when this worktree lacks it (a fresh lane that did not start from the lane that wrote it)
    let restored = false;
    const content = readContent(r);
    if (!exists()) {
      if (content.problem) {
        reject(`could not put the verified reproduction back: ${content.problem}`);
        continue;
      }
      try {
        writeNew(wt, target.abs, content.buf);
      } catch (e) {
        reject(`could not put the verified reproduction back: ${e.code ?? e.message}`);
        continue;
      }
      restored = true;
    }
    const file = readTestFile(target.abs);
    if (!file) throw new InfraError(`cannot read the reproduction file ${r.file}`);
    const start = file.digest;
    const source = content.buf?.toString("utf8");
    let now;
    if (judge === "container") now = { state: "container", note: "the tracker runs it in the approved environment's container after you finish" };
    else if (!holdsTest(r, start)) now = { state: "not run", reason: otherFileResult(r).acceptance_reason };
    else {
      const test = { id: r.id, file: r.file, source: sourceThatRan({ ...r, source }, file) };
      const run = await runIt(r, log, base);
      if (run.exit === 0 && !run.timed_out && !gitAbsent({ exit: 0, text: logText(log), argv: [String(r.cmd ?? "")] })) {
        const unproven = unprovenBody(run, { cmd: r.cmd, root: wt, test, phase: "fix" });
        now = unproven ? { state: "not credited", exit: 0, reason: unproven } : { state: "passes", exit: 0 };
      } else {
        const verdict = reproVerdict(run, log, wt, r.cmd, testGlobs, test);
        now = verdict.ok ? { state: "fails", exit: run.exit, tail: outputTail(log) } : { state: "could not run", exit: run.exit, reason: verdict.reason };
      }
    }
    outcomes.push({ ...base, outcome: "carried", base_sha: baseSha, restored, start_sha256: start, now: now.state });
    kept.push({ ...r, ...base, now, restored, start_sha256: start, abs: target.abs, source });
  }
  return { kept, outcomes, rejected };
}

// The "Reproductions" part of the executor's prompt (appended to the effective prompt, like the Baseline section).
function reproSection({ kept, rejected }, baseSha) {
  const lines = [];
  if (kept.length) {
    lines.push("", "## Reproductions of defects a reviewer demonstrated",
      "Each fails now (one marked otherwise already passes and must stay passing); make them pass without changing what they assert.",
      "They run with your other checks after you finish, and every one must pass. Fix the code, not the test: the only change you may make to a reproduction is to a defect in the test itself (a wrong import or path), and it must keep asserting the same behaviour. The harness records any edit or deletion of these files and the reviewer is asked about it.");
    for (const k of kept) {
      lines.push("", `- ${k.id}: ${k.behaviour || "(no description)"}`, `  file: \`${k.file}\``, `  cmd: \`${k.cmd}\``);
      if (k.verified)
        lines.push(`  now: fails on ${baseSha.slice(0, 10)} (verified at the start of this iteration, exit ${k.now.exit}${k.verified.same_commit ? ", the commit the reviewer examined" : `; the reviewer examined ${String(k.reviewed_sha).slice(0, 10)}, which this lane did not start from`})`);
      else if (k.now.state === "fails") lines.push(`  now: fails (exit ${k.now.exit})${k.restored ? "; the harness put the file back, it was missing" : ""}`);
      else if (k.now.state === "passes") lines.push(`  now: passes${k.restored ? "; the harness put the file back, it was missing" : ""}`);
      else if (k.now.state === "container") lines.push(`  now: judged in the container (${k.now.note}); run its command there, not on this machine${k.restored ? "; the harness put the file back, it was missing" : ""}`);
      else lines.push(`  now: ${k.now.state} (${k.now.reason})`);
      if (k.now.tail) lines.push("  output:", "```", k.now.tail, "```");
    }
  }
  if (rejected.length) {
    lines.push("", "## Defects a reviewer described that could not be kept as a check",
      "The harness could not turn these into a failing test. Treat each as a finding to fix:");
    for (const x of rejected.slice(-5)) lines.push(`- ${x.id}: ${x.behaviour || "(no description)"}: not kept (${x.reason})`);
  }
  return lines.length ? `${lines.join("\n")}\n` : "";
}

// ---- property pins: placing the approved model files
// The plan's "## Property files" may live only in .claude/specs/<slug>.model/ (untracked, so absent from a worktree). The
// delivering task's iteration starts with them: each listed file the worktree lacks is copied in from the model directory
// (with its mode, so the runner stays executable), never over a file that is there. Placed after the baseline, like the
// reproductions, so the baseline measures the code as the lane found it. A source that cannot be read, or a destination
// that is not a plain path in the worktree, is reported in result.json (placed[]) and the binding check names the file.
export function readPlaceFile(file) {
  if (!file) return [];
  const j = readJson(file, "place file");
  const list = Array.isArray(j) ? j : j?.files;
  if (!Array.isArray(list) || !list.every((f) => f && typeof f.src === "string" && f.src && typeof f.dest === "string" && f.dest))
    throw new InfraError(`place file ${file}: want {"files": [{"src","dest"}]}`);
  return list;
}
export function readCounterexamples(file) {
  if (!file) return [];
  const list = readJson(file, "counterexamples file")?.counterexamples;
  if (!Array.isArray(list) || !list.every((c) => c && typeof c.path === "string" && c.path && typeof c.text === "string" && typeof c.sha256 === "string"))
    throw new InfraError(`counterexamples file ${file}: want {"counterexamples": [{"ac","path","sha256","text","seed"}]}`);
  const byPath = new Map();
  for (const c of list) {
    const key = gitReportedPath(c.path) ?? c.path;
    if (!byPath.has(key)) byPath.set(key, { ...c, path: key });
  }
  return [...byPath.values()];
}

export function restoreCounterexamples(list, wt) {
  const out = [];
  for (const c of list) {
    const rel = gitReportedPath(c.path) ?? c.path;
    const refuse = (reason) => out.push({ path: rel, outcome: "refused", reason });
    const bytes = Buffer.from(c.text, "utf8");
    if (sha256(bytes) !== c.sha256) {
      refuse(`${rel}: the kept text does not hash to the recorded sha256; it was not written`);
      continue;
    }
    const target = reproTarget(wt, rel);
    if (target.problem) {
      refuse(target.problem);
      continue;
    }
    let existing;
    try {
      existing = fs.lstatSync(target.abs, { throwIfNoEntry: false });
    } catch (e) {
      refuse(`${rel} could not be inspected: ${e.message}`);
      continue;
    }
    if (existing?.isSymbolicLink()) {
      refuse(`${rel} is a symlink in the worktree; it was left alone`);
      continue;
    }
    if (existing && !existing.isFile()) {
      refuse(`${rel} is not a regular file in the worktree; it was left alone`);
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(target.abs), { recursive: true });
      fs.writeFileSync(target.abs, bytes);
    } catch (e) {
      refuse(`${rel} could not be written: ${e.message}`);
      continue;
    }
    out.push({ path: rel, outcome: "restored" });
  }
  return out;
}

function committedRegularFileSha(wt, commit, rel) {
  const entry = spawnSync("git", ["-C", wt, "ls-tree", "-z", commit, "--", rel], { encoding: "utf8" });
  const match = entry.status === 0 ? /^(100644|100755) blob ([0-9a-f]+)\t([^\0]*)\0$/.exec(entry.stdout) : null;
  if (!match || match[3] !== rel) return null;
  const blob = spawnSync("git", ["-C", wt, "cat-file", "blob", match[2]], { maxBuffer: 64 * 1024 * 1024 });
  return blob.status === 0 ? sha256(blob.stdout) : null;
}

export function droppedCounterexamples(list, wt, commit) {
  const out = [];
  for (const c of list) {
    const rel = gitReportedPath(c.path) ?? c.path;
    if (committedRegularFileSha(wt, commit, rel) === c.sha256) continue;
    out.push({ exit: "counterexample-dropped", path: rel, reason: `reference oracle ${c.ac}: counterexample ${rel} not committed unchanged` });
  }
  return out;
}

export function placeModelFiles(list, wt) {
  const out = [];
  for (const f of list) {
    const target = reproTarget(wt, f.dest);
    if (target.problem) {
      out.push({ dest: f.dest, outcome: "refused", reason: target.problem });
      continue;
    }
    // lstat, not existsSync: a symlink at the destination (dangling or not) is never written through
    const there = fs.lstatSync(target.abs, { throwIfNoEntry: false });
    if (there?.isSymbolicLink()) {
      out.push({ dest: f.dest, outcome: "refused", reason: `${f.dest} is a symlink in the worktree; it was left alone` });
      continue;
    }
    if (there) {
      out.push({ dest: f.dest, outcome: "present" });
      continue;
    }
    let buf, mode;
    try {
      buf = fs.readFileSync(f.src);
      mode = fs.statSync(f.src).mode & 0o777;
    } catch (e) {
      out.push({ dest: f.dest, outcome: "missing", reason: `source ${f.src} unreadable (${e.code ?? e.message})` });
      continue;
    }
    writeNew(wt, target.abs, buf);
    fs.chmodSync(target.abs, mode);
    out.push({ dest: f.dest, outcome: "placed" });
  }
  return out;
}
function placedSection(placed) {
  const files = placed.filter((p) => p.outcome === "placed" || p.outcome === "present").map((p) => `- ${p.dest}`);
  if (!files.length) return "";
  return ["", "## Property model files", "",
    "The approved plan's model files for this step's property pin are in your worktree (copied in by the harness where they were missing):", ...files, "",
    "The bound ones define what success means and are checked against their digests in the plan before the check runs: do not change them. A changed or deleted bound file fails the check without running it. If the step cannot be done with them as approved, say so in your final message and stop.", ""].join("\n");
}

// Run one check, or refuse to when its AC's bound property files differ from the plan (propertyBinding).
export async function runCheckRow(c, { cwd, log, ...opts }) {
  const pipefail = NEW_TEST_KINDS.has(c.check_kind) && hasShellPipeline(c.cmd);
  if (c.property?.files?.length) {
    const binding = propertyBinding(cwd, c.property);
    if (!binding.ok) return propertyBindingRow(log, binding);
    return { ...(await withOracleSnapshots(c, cwd, () => runCheck(c.cmd, { cwd, log, ...opts, pipefail }))), property_binding: binding };
  }
  return withOracleSnapshots(c, cwd, () => runCheck(c.cmd, { cwd, log, ...opts, pipefail }));
}

// After the executor and the commit: each kept reproduction runs as a check, and its file is compared with the start.
// A reproduction judged in the container gets no host row (only a deletion is reported: it needs no runtime). A host run
// that could not start (exit 126/127, or its runtime refused: RUNTIME_CANNOT_START) is `blocked`, not a failed check: no
// test ran, and the executor cannot change a reproduction's command.
export function reproCannotStart(run, text) {
  if (run.timed_out) return null;
  if (run.exit === 126 || run.exit === 127) return `the command could not start (exit ${run.exit})`;
  const line = run.exit !== 0 ? text.split("\n").find((l) => RUNTIME_CANNOT_START.test(l)) : null;
  if (line) return `the command's runtime refused to start it ("${line.trim().slice(0, 160)}")`;
  return null;
}

async function finishRepros({ kept, outcomes, wt, headSha: head, pathEnv, extraEnv, timeoutSec, outDir, setup, judge = "host", identify }) {
  const rows = [];
  for (const k of kept) {
    const o = outcomes.find((x) => x.id === k.id && x.outcome !== "rejected");
    const file = readTestFile(k.abs);
    const final = file?.digest ?? null;
    Object.assign(o, { final_sha256: final, changed: final !== null && final !== k.start_sha256, deleted: final === null });
    const check = { ac: `repro ${k.id}`, cmd: k.cmd, repro: k.id, check_kind: "static_assertion" };
    if (final === null) {
      // a deleted reproduction is a check that ran no test: non_run is the path the plan's own checks take for that
      const reason = `the reproduction file ${k.file} was deleted`;
      rows.push({ ...check, exit: 1, timed_out: false, log: null, non_run: reason, execution_status: "did_not_run", acceptance_valid: false, acceptance_reason: `exits without running a test: ${reason}` });
      continue;
    }
    if (judge === "container") continue;
    const editedNow = holdsTest(k, k.start_sha256) && !(k.other_sha256 ?? []).includes(final);
    if (!holdsTest(k, final) && !editedNow) {
      rows.push({ ...check, ...otherFileResult(k) });
      continue;
    }
    const log = path.join(outDir, `repro-check-${k.id}.log`);
    const { report, vitestReport, ...run } = await runCheck(k.cmd, { cwd: wt, pathEnv, extraEnv, timeoutSec, log, ...REPRO_REPORTS, identify: identify("reviewer test") });
    let row = applyDelta(check, checkResult(check, recordedRow(run), { revision: head, cwd: wt, environment: environmentReceipt(wt, pathEnv, setup) }));
    const blocked = reproCannotStart(run, logText(log).replace(ANSI_STRIP, ""));
    if (blocked) {
      rows.push({ ...row, blocked, execution_status: "did_not_run", acceptance_valid: false, acceptance_reason: `not run: ${blocked}` });
      continue;
    }
    // static_assertion keeps a runner whose output no adapter reads from being refused for its summary; a pass that ran
    // no test is still caught here, by what the runner printed
    const nonRun = row.exit === 0 && !row.timed_out ? nonRunReason(logText(log).replace(ANSI_STRIP, "")) : null;
    if (nonRun) row = { ...row, non_run: nonRun, acceptance_valid: false, acceptance_reason: `exits without running a test: ${nonRun}` };
    rows.push(refuseUnproven(row, unprovenBody({ ...run, report, vitestReport }, { cmd: k.cmd, root: wt, test: { ...k, source: sourceThatRan(k, file) }, phase: "fix" })));
  }
  return rows;
}

// ---- stored tests (a build with the test lifecycle on)
// A reviewer's test lies in the run folder. It is in a checkout only while it runs, by itself (whilePlaced), so no commit holds it.

const STORED_REPORTS = { ...REPRO_REPORTS, nodeReport: { named: true } };

function pathsNotTracked(dir, ...options) {
  const { status, err, paths } = gitPathList(dir, ["ls-files", "-z", "--others", "--exclude-standard", ...options]);
  if (status !== 0) throw new InfraError(`git ls-files --others in ${dir} exited ${status}: ${err}`);
  return paths.map((p) => p.toString("latin1"));
}

const fileIn = (dir, name) => Buffer.concat([Buffer.from(`${dir}/`), Buffer.from(name, "latin1")]);

/** The mode of a file, folder or symbolic link, with the bytes of a file and the target of a link. */
function contentOf(file) {
  const info = fs.lstatSync(file);
  return { mode: info.mode, ...(info.isFile() && { bytes: fs.readFileSync(file) }), ...(info.isSymbolicLink() && { target: fs.readlinkSync(file, { encoding: "buffer" }) }) };
}

/**
 * The files and folders of the checkout `dir` that git neither tracks nor ignores, each with its content.
 * @returns {Map<string, {mode: number, bytes?: Buffer, target?: Buffer}>} by the path with one character per byte
 */
export const untrackedIn = (dir) => new Map([...pathsNotTracked(dir, "--directory"), ...pathsNotTracked(dir)].map((name) => [name, contentOf(fileIn(dir, name))]));

/** Brings back `content` at the path `name` of `dir`, unless it is still there. A changed mode is seen first: it can make a file unreadable. */
function putBack(dir, name, content) {
  const file = fileIn(dir, name);
  const { mode, bytes, target } = content;
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.mode === mode && isDeepStrictEqual(contentOf(file), content)) return;
  if (bytes || target) {
    fs.rmSync(file, { recursive: true, force: true });
    fs.mkdirSync(fileIn(dir, path.posix.dirname(name)), { recursive: true });
  }
  if (target) {
    fs.symlinkSync(target, file);
    return;
  }
  if (bytes) fs.writeFileSync(file, bytes);
  else fs.mkdirSync(file, { recursive: true });
  fs.chmodSync(file, mode);
}

function removeEmptyFolders(folder) {
  for (const entry of fs.readdirSync(folder, { encoding: "buffer", withFileTypes: true })) {
    if (entry.isDirectory()) removeEmptyFolders(Buffer.concat([folder, Buffer.from("/"), entry.name]));
  }
  if (!fs.readdirSync(folder).length) fs.rmdirSync(folder);
}

/** Brings the checkout `dir` back to `commit`. Of what git neither tracks nor ignores, only `untracked` stays, with the content it had. */
function backToCommit(dir, commit, untracked) {
  git(dir, ["read-tree", "--reset", "-u", commit]);
  const leftBehind = (...options) => pathsNotTracked(dir, ...options).filter((p) => !untracked.has(p)).map((p) => fileIn(dir, p));
  for (const file of leftBehind()) fs.rmSync(file, { recursive: true });
  for (const [name, content] of untracked) if (content) putBack(dir, name, content);
  for (const folder of leftBehind("--directory")) removeEmptyFolders(folder);
}

/**
 * Runs a stored test by itself in the checkout `dir` and returns what `judge(run, evidence)` says of the run, or `{notPlaced: why}`. Before
 * that the checkout goes back to the commit `tracked`, whatever a command changed or left there; null leaves it as it is. `untracked` is
 * what `untrackedIn` found there before the first check, and stays as it was then.
 */
async function runStoredTest(test, { dir, tracked, untracked = new Map(), log, stage, identify, pathEnv, extraEnv, timeoutSec }, judge) {
  if (tracked) backToCommit(dir, tracked, untracked);
  try {
    return await whilePlaced(dir, test, async () => {
      const run = await runCheck(test.cmd, { cwd: dir, pathEnv, extraEnv, timeoutSec, log, ...STORED_REPORTS, identify: identify(stage) });
      await haltIfStopping();
      const { testLines, vitestReport } = run;
      return judge(run, { text: logText(log), testLines, vitestReport, file: realPath(path.join(dir, test.file)) });
    });
  } catch (e) {
    if (e instanceof NotPlaced) return { notPlaced: e.message };
    throw e;
  }
}

const judgedTest = (test) => ({ id: test.id, file: test.file, source: storedBytes(test).toString("utf8") });
const recordAt = (commit, cmd, { exit, ...run }) => ({ commit, cmd, exit, ...recordOf(run) });

/** The run on the reviewed commit, where the test has to fail: `failed_tests`, or `not_kept` with the reason; `passes` when it demonstrates nothing. */
async function runOnReviewedCommit(test, commit, testGlobs, options) {
  const judged = await runStoredTest(test, { ...options, tracked: commit, stage: "reviewer test" }, (run, evidence) => {
    const { ok, reason } = reproVerdict(run, options.log, options.dir, test.cmd, testGlobs, judgedTest(test));
    return { run: recordAt(commit, test.cmd, run), passes: run.exit === 0 && !run.timed_out, tail: outputTail(options.log), ...(ok ? failedOnReview(evidence) : { not_kept: reason }) };
  });
  return judged.notPlaced ? { not_kept: judged.notPlaced } : judged;
}

/**
 * The row of a run of a stored test on `commit`, on a lane and at a merge: accepted only when every test that failed on the reviewed
 * commit has passed. `check` names the row; `options` are those of the run, with `environment`, the receipt of the checkout. `tracked` is
 * the commit of this checkout when `commit` names those of several repos, or null to run on files that are not committed yet. `untracked`, what `untrackedIn`
 * found in the checkout before the first check, stays as it was then; without it, whatever git neither tracks nor ignores is removed.
 */
export async function storedTestRow(check, test, commit, { environment, stage = "reviewer test", tracked = commit, ...options }) {
  const { dir, log } = options;
  const own = { ...check, cmd: test.cmd, commit, check_kind: "static_assertion" };
  const refuse = (row, reason) => ({ ...row, acceptance_valid: false, acceptance_reason: reason });
  const row = await runStoredTest(test, { ...options, tracked, stage }, (run, evidence) => {
    const { report, vitestReport, testLines, ...ran } = run;
    const result = applyDelta(own, checkResult(own, recordedRow(ran), { revision: commit, cwd: dir, environment }));
    const text = evidence.text.replace(ANSI_STRIP, "");
    const blocked = reproCannotStart(run, text);
    if (blocked) return refuse({ ...result, blocked, execution_status: "did_not_run" }, `not run: ${blocked}`);
    if (run.exit !== 0 || run.timed_out) return result;
    const nonRun = nonRunReason(text);
    if (nonRun) return refuse({ ...result, non_run: nonRun }, `exits without running a test: ${nonRun}`);
    const unproven = unprovenBody(run, { cmd: test.cmd, root: dir, test: judgedTest(test), phase: "fix" });
    return refuseUnproven(result, unproven ?? whyNotFixed(evidence, test.failed_tests));
  });
  return row.notPlaced ? refuse({ ...own, exit: 1, timed_out: false, log: null, execution_status: "did_not_run" }, `not run: ${row.notPlaced}`) : row;
}

const stateOn = (row, log) => {
  if (checkPassed(row)) return { state: "passes", exit: row.exit };
  if (row.execution_status === "did_not_run" || row.exit === 0) return { state: "not credited", exit: row.exit, reason: row.acceptance_reason };
  return { state: "fails", exit: row.exit, tail: outputTail(log) };
};

/**
 * Before the executor: each proposed test runs on the commit that its reviewer examined, where it has to fail, and each kept one on the
 * commit that the lane starts from. `treeAt(commit, use)` calls `use(tree)` with a checkout of that commit. `untracked` is what
 * `untrackedIn` found in the lane's worktree before the first check.
 */
async function startStoredTests({ tests, wt, untracked, outDir, baseSha, judge, testGlobs, treeAt, holdsAMerge, optionsFor }) {
  const kept = [];
  const outcomes = [];
  const rejected = [];
  const reviews = new Map();
  const proposed = tests.filter(({ status }) => status === "proposed");
  const isFree = new Set(takingTheirPath(wt, baseSha, proposed));
  const logOf = (test, at) => path.join(outDir, `repro-${test.id}${at}.log`);
  for (const commit of new Set([...isFree].map(({ reviewed_sha }) => reviewed_sha))) {
    await treeAt(commit, async (tree) => {
      for (const test of [...isFree].filter(({ reviewed_sha }) => reviewed_sha === commit)) {
        await tree.ready();
        reviews.set(test, await runOnReviewedCommit(test, commit, testGlobs, { ...optionsFor(commit), dir: tree.dir, untracked: tree.untracked ?? untrackedIn(tree.dir), log: logOf(test, "") }));
      }
    });
  }
  for (const test of tests) {
    const { id, file, cmd, behaviour, reviewed_sha, content_sha256, status } = test;
    if (status === "rejected") {
      if (!test.refuted) rejected.push({ id, behaviour, reason: test.reject_reason });
      continue;
    }
    const outcome = { id, file, cmd, behaviour, reviewed_sha, content_sha256, was: status, base_sha: baseSha };
    outcomes.push(outcome);
    const review = status === "proposed" ? reviews.get(test) ?? { not_kept: `${file} already exists on ${baseSha.slice(0, 10)}: a reproduction must be a new file` } : null;
    if (review?.run) Object.assign(outcome, { start_run: review.run, reviewed_run: review.run });
    if (review?.not_kept) {
      Object.assign(outcome, { outcome: "rejected", reason: review.not_kept, ...(review.passes && { refuted: true }) });
      if (!review.passes) rejected.push({ id, behaviour, reason: review.not_kept });
      continue;
    }
    const own = { ...test, ...(review && { failed_tests: review.failed_tests, tail: review.tail }) };
    Object.assign(outcome, { outcome: review ? "verified" : "carried", ...(review && { failed_tests: review.failed_tests, same_commit: true, base_sha: reviewed_sha, exit: review.run.exit }) });
    if (judge === "container") own.now = { state: "container" };
    else if (holdsAMerge) own.now = { state: "not run", reason: "the worktree holds a merge that is not finished" };
    else if (review && reviewed_sha === baseSha) own.now = { state: "fails", exit: review.run.exit, tail: review.tail };
    else {
      const log = logOf(test, "-base");
      const row = await storedTestRow({ ac: `repro ${id}`, repro: id }, own, baseSha, { ...optionsFor(baseSha), dir: wt, untracked, log });
      own.now = stateOn(row, log);
      own.base_run = { ...recordAt(baseSha, cmd, row), passed: checkPassed(row) };
      outcome.base_run = own.base_run;
    }
    outcome.now = own.now.state;
    kept.push(own);
  }
  return { kept, outcomes, rejected };
}

/** The stored tests in the executor's prompt: where each can be read, and the one command that runs it in the lane's worktree. */
function storedTestSection({ kept, rejected }, baseSha) {
  const lines = [];
  if (kept.length) {
    lines.push("", "## Stored tests of a reviewer (the harness runs each after you finish, and each must pass)",
      "Each shows a defect: fix the code, not the test. The files are not in your worktree, and no commit may hold them. The harness puts one in place only to run it, and git refuses a commit with a file at its path. That path is taken: whatever you leave there is removed, so a test you want to keep needs another path. A test passes only when every case of it that failed on the commit the reviewer examined has passed.");
    for (const { name, behaviour, content_file, file, reviewed_sha, now, tracker } of kept) {
      const here = baseSha.slice(0, 10);
      const states = {
        fails: `fails (exit ${now.exit})`,
        passes: "passes already, and has to keep passing",
        container: "the tracker runs it in the approved environment's container after you finish; this machine may lack what it needs",
      };
      lines.push("", `- ${name}: ${behaviour}`,
        `  stored file, to read: \`${content_file}\``,
        `  its path while it runs: \`${file}\``,
        `  run it here: \`node ${quoted(TEMPORARY_RUN)} ${quoted(tracker)} ${name} --here\` (puts it in place, runs it and takes it out again)`,
        `  it failed on ${String(reviewed_sha).slice(0, 10)}, the commit the reviewer examined`,
        `  on ${here}, where you start: ${states[now.state] ?? `${now.state} (${now.reason})`}`);
      if (now.tail) lines.push("  output:", "```", now.tail, "```");
    }
  }
  return `${lines.join("\n")}${lines.length ? "\n" : ""}${reproSection({ kept: [], rejected }, baseSha)}`;
}

/**
 * Moves the lane's branch back to `start`, because a commit since then holds a stored test: only an executor that switched the git hooks
 * off can make one. The worktree of a conflict lane is removed, so that its merge starts again.
 */
function moveBranchBack({ repo, wt, branch, start, conflictBranch }) {
  if (conflictBranch && fs.existsSync(wt)) fs.rmSync(wt, { recursive: true });
  git(repo, ["update-ref", `refs/heads/${branch}`, start]);
  if (fs.existsSync(wt)) git(wt, ["reset", "--hard"]);
}

// ---- lane iteration

/** In the output folder of a try: per stored test the names that failed on the reviewed commit, which the tracker has only after the first try. */
export const FAILED_ON_REVIEW = "failed-on-review.json";
const TEMPORARY_RUN = fileURLToPath(new URL("temporary-run.mjs", import.meta.url));
const TWIN_PIN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
function readTwinsFile(file) {
  if (!file) return null;
  const j = readJson(path.resolve(file), "twins file");
  const isTwin = (t) => TWIN_PIN.test(t?.pin) && typeof t.cmd === "string" && t.cmd && Array.isArray(t.files) && t.files.every((f) => typeof f === "string" && f);
  if (typeof j?.dir !== "string" || !j.dir || !Array.isArray(j.twins) || !j.twins.every(isTwin))
    throw new InfraError(`twins file ${file}: want {"dir", "twins": [{"pin","ac","cmd","files"}]}`);
  return { dir: path.resolve(j.dir), twins: j.twins };
}

function readMutationFile(file) {
  if (!file) return null;
  const j = readJson(path.resolve(file), "mutation file");
  if (typeof j?.base !== "string" || !j.base || !["string", "undefined"].includes(typeof j.claims_file) || !Array.isArray(j.confirmed ?? []))
    throw new InfraError(`mutation file ${file}: want {"base", "claims_file", "confirmed": []}`);
  return { base: j.base, claimsFile: j.claims_file, confirmed: j.confirmed ?? [], testLifecycle: j.test_lifecycle === true };
}

function readSetup(file) {
  if (!file) return [];
  const cmds = readJson(path.resolve(file), "setup file");
  if (!Array.isArray(cmds) || !cmds.every((c) => typeof c === "string" && c))
    throw new InfraError(`setup file ${file}: want a JSON array of command strings`);
  return cmds;
}

// TOML bare keys only: codex takes `-c a.b.c=value` and splits the key on dots.
const TOML_KEY = /^[A-Za-z0-9_-]+$/;

function readMcpServers(file) {
  const servers = readJson(file, "QA MCP config").mcpServers;
  if (!servers || typeof servers !== "object") throw new InfraError(`QA MCP config ${file}: no "mcpServers" object`);
  for (const [name, s] of Object.entries(servers)) {
    if (!TOML_KEY.test(name) || typeof s?.command !== "string")
      throw new InfraError(`QA MCP config ${file}: server "${name}" needs a bare-key name and a "command" string`);
    if (s.env && !Object.keys(s.env).every((k) => TOML_KEY.test(k)))
      throw new InfraError(`QA MCP config ${file}: server "${name}" has an env key codex cannot take`);
  }
  return servers;
}

// A lane's hooks are its own copy: whatever a lane does to the directory core.hooksPath names (a hooks-managing test suite
// removed it) must not reach the directory every other lane on the machine runs.
function stageHooks(src, dest) {
  const hook = path.join(dest, "pre-push");
  try {
    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(dest, { recursive: true });
    for (const name of fs.readdirSync(src)) {
      if (fs.statSync(path.join(src, name)).isFile()) fs.copyFileSync(path.join(src, name), path.join(dest, name));
    }
    fs.chmodSync(hook, 0o755);
  } catch (e) {
    throw new InfraError(`hooks dir ${src} has no readable pre-push hook: ${e.message}`);
  }
  return dest;
}

// Companion argv; the prompt (the file's content) travels as the single last element.
// model/effort: the run's executor_model / executor_effort; omitted, the companion's own defaults.
// advisorModel: claude only (the run's executor_advisor_model); without it the companion turns the advisor off.
function companionArgs({ executor, lane, timeoutSec, hooksDir, mcpConfig, prompt, model, effort, advisorModel }) {
  const tuning = [...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : [])];
  if (lane === "claude") {
    const mcp = mcpConfig ? ["--mcp-config", mcpConfig, "--strict-mcp-config"] : [];
    return [executor, "task", "--full-access", ...tuning, ...(advisorModel ? ["--advisor-model", advisorModel] : []), ...mcp, "--timeout-sec", String(timeoutSec),
      "--disallowed-tools", CLAUDE_DENIED_TOOLS, prompt];
  }
  if (lane === "agy") {
    const mcp = mcpConfig ? ["--mcp-config", mcpConfig] : [];
    return [executor, "task", "--full-access", ...tuning, ...mcp, "--timeout-sec", String(timeoutSec), prompt];
  }
  if (lane === "muse") {
    if (mcpConfig) throw new InfraError("muse executor does not support --qa-mcp-config; remove explicit qa_mcp_servers or use another executor");
    if (advisorModel) throw new InfraError("muse executor does not support --executor-advisor-model; remove executor_advisor_model or use claude");
    return [executor, "task", "--full-access", "--fresh", ...tuning, "--timeout-sec", String(timeoutSec), prompt];
  }
  if (lane !== "codex") throw new InfraError(`--executor-lane must be claude, codex, agy or muse (got ${lane})`);
  // codex: -c values are TOML, and JSON string/array literals are valid TOML values. Its shell tools
  // get a filtered env, so the no-push hook is pinned there explicitly.
  const set = (key, value) => ["-c", `${key}=${JSON.stringify(value)}`];
  const env = (k, v) => set(`shell_environment_policy.set.${k}`, v);
  const mcp = Object.entries(mcpConfig ? readMcpServers(mcpConfig) : {}).flatMap(([name, s]) => [
    ...set(`mcp_servers.${name}.command`, s.command),
    ...(s.args ? set(`mcp_servers.${name}.args`, s.args) : []),
    ...Object.entries(s.env ?? {}).flatMap(([k, v]) => set(`mcp_servers.${name}.env.${k}`, v)),
  ]);
  return [executor, "task", "--full-access", ...tuning, "--timeout-sec", String(timeoutSec),
    ...env("GIT_CONFIG_COUNT", "1"), ...env("GIT_CONFIG_KEY_0", "core.hooksPath"), ...env("GIT_CONFIG_VALUE_0", hooksDir),
    ...mcp, prompt];
}

const LAUNCHED = "launched";
const LAUNCHED_AGAIN = "launched-again";
const REASSIGNED = "reassigned";

/** Why this try needs a new worktree, and where; null when it runs in the lane's own. */
function worktreeMove(flags, second) {
  if (!flags["next-worktree"]) return null;
  const tip = () => git(flags.repo, ["rev-parse", "-q", "--verify", `refs/heads/${flags.branch}`], null).out;
  const reason = second ? "second launch"
    : flags["after-interrupt"] ? "after an interrupted try"
    : tip() && tip() !== flags["recorded-head"] ? "the branch left its recorded head"
    : null;
  const again = second ? "-again" : "";
  return reason && { reason, tree: path.resolve(`${flags["next-worktree"]}${again}`), droppedRef: `${flags["dropped-ref"]}${again}` };
}

const movedTo = (move, recordedHead) => ({ worktree: move.tree, moved: { reason: move.reason, recorded_head: recordedHead } });

// lstat: a link to nothing takes the path as well
function refuseTakenPath(move) {
  if (!move || !fs.lstatSync(move.tree, { throwIfNoEntry: false })) return;
  throw new RefusedLaunch(`${move.tree}, the new worktree of this try, exists already: call reset_lane, then assign the lane again`);
}

// the id that assign_lane_iteration wrote last, beside the lane's output folders
function latestAssignment(outDir) {
  try {
    return fs.readFileSync(path.join(path.dirname(outDir), ASSIGNMENT_FILE), "utf8");
  } catch {
    return null;
  }
}

function refuseSuperseded(flags, outDir) {
  if (!flags["checks-only"] && flags.assignment && flags.assignment !== latestAssignment(outDir))
    throw new SupersededLaunch("the lane was assigned again after this command was written: launch the command that the latest assignment returned, or call reset_lane, then assign the lane again");
}

// Refuses a launch that must change no tree and no ref, and marks the output folder as launched.
function admitLaunch(flags, outDir, { replacedStale }, partial) {
  if (flags["checks-only"]) return { second: false };
  refuseSuperseded(flags, outDir);
  const has = (name) => fs.existsSync(path.join(outDir, name));
  let earlier = null;
  try {
    earlier = JSON.parse(fs.readFileSync(path.join(outDir, "result.json"), "utf8"));
  } catch {}
  if (earlier && !earlier.error)
    throw new RefusedLaunch(`an earlier launch has finished: record_lane_iteration records ${path.join(outDir, "result.json")}; reset_lane is refused while that result can be recorded`);
  if (has(REASSIGNED) && !flags["after-interrupt"])
    throw new RefusedLaunch("this command is older than the lane's last interrupted try: launch the command that the latest assignment returned, or call reset_lane, then assign the lane again");
  // every runner, older ones too, leaves `hooks` and `executor.out`; a builder can remove `hooks`, and SIGTERM removes lane.pid
  const second = replacedStale || [LAUNCHED, "hooks", "executor.out"].some(has);
  if (second && has(LAUNCHED_AGAIN)) throw new RefusedLaunch("this command was launched twice already: call reset_lane, then assign the lane again");
  if (second && !flags["next-worktree"])
    throw new RefusedLaunch("this command was launched before and offers no new worktree: call reset_lane, then assign the lane again");
  const move = worktreeMove(flags, second);
  if (move) Object.assign(partial, movedTo(move, flags["recorded-head"]));
  refuseTakenPath(move);
  fs.writeFileSync(path.join(outDir, LAUNCHED), "");
  if (second) fs.writeFileSync(path.join(outDir, LAUNCHED_AGAIN), "");
  return { second };
}

// Steps 2-3. Returns whether the worktree was created by this invocation.
function prepareWorktree({ repo, wt, branch, base, conflictBranch, force = false }) {
  git(repo, ["worktree", "prune"]);
  let fresh = false;
  if (!fs.existsSync(wt)) {
    const add = ["worktree", "add", ...(force ? ["--force"] : [])];
    git(repo, branchExists(repo, branch) ? [...add, wt, branch] : [...add, "-b", branch, wt, base]);
    fresh = true;
  }
  assertWorktree(wt, branch);
  if (fresh && conflictBranch) {
    // exit 1 with MERGE_HEAD set is the expected conflict, left for the executor to resolve
    const r = git(wt, [...AS_SPEC_RALPH, "merge", "--no-commit", "--no-ff", conflictBranch], [0, 1]);
    if (r.status === 1 && !mergeInProgress(wt))
      throw new InfraError(`git merge ${conflictBranch} failed: ${r.err || r.out}`);
  }
  // a conflict lane's merge (just started, or still in progress from an earlier iteration) must survive
  if (!(fresh && conflictBranch) && !mergeInProgress(wt)) {
    git(wt, ["reset", "--hard"]);
    git(wt, ["clean", "-fd"]);
  }
  return fresh;
}

// ---- conflict lanes: setup waits until the executor has resolved the merge
//
// A conflict lane's worktree holds a merge with conflict markers. The recipe's setup commands (code generators, type
// builds) cannot parse such a tree, so while it has markers the setup, the agreed-rule baseline and the baseline checks
// are skipped before the executor, and the setup runs after it once the markers are gone. A marker file in the
// worktree's own git directory says the setup is still owed, so a later iteration of the same worktree runs it too.

const MARKER_SCAN_MAX_BYTES = 8 * 1024 * 1024;
const OPEN_MARKER = /^<{7}(?: |$)/m;
const CLOSE_MARKER = /^>{7}(?: |$)/m;

// The worktree's file saying its setup is still owed (a per-worktree git path, never committed).
export function setupOwedFile(wt) {
  return path.resolve(wt, git(wt, ["rev-parse", "--git-path", "spec-ralph-setup-owed"]).out);
}

// Whether a file holds a conflict hunk: an opening and a closing marker line. A missing, binary or very large file has none.
export function hasConflictMarkers(file) {
  let st;
  try {
    st = fs.lstatSync(file);
  } catch {
    return false;
  }
  if (!st.isFile() || st.size > MARKER_SCAN_MAX_BYTES) return false;
  const buf = fs.readFileSync(file);
  if (buf.includes(0)) return false;
  const text = buf.toString("utf8");
  return OPEN_MARKER.test(text) && CLOSE_MARKER.test(text);
}

// The paths git still lists as unmerged (sorted, distinct).
export function unmergedPaths(wt) {
  const out = git(wt, ["diff", "--name-only", "-z", "--diff-filter=U"]).out;
  return [...new Set(out.split("\0").filter(Boolean))].sort();
}

/**
 * The files of a conflict lane that still hold conflict markers: among the unmerged paths and the files that differ
 * from `since` (committed or not), so markers an earlier iteration committed are found too.
 * @returns {{unmerged: string[], markers: string[]}}
 */
export function conflictState(wt, since) {
  const unmerged = unmergedPaths(wt);
  const changed = git(wt, ["diff", "--name-only", "-z", "--no-renames", since], [0]).out.split("\0").filter(Boolean);
  const markers = [...new Set([...unmerged, ...changed])].filter((f) => hasConflictMarkers(path.join(wt, f))).sort();
  return { unmerged, markers };
}

const conflictFiles = ({ unmerged, markers }) => [...new Set([...unmerged, ...markers])].sort();

function conflictSection(conflict) {
  const lines = ["", "## Merge conflict state (measured by the harness before you started)"];
  if (conflict.files.length) {
    lines.push("These files still hold conflict markers or unmerged changes:");
    for (const f of conflict.files) lines.push(`- \`${f}\``);
  } else if (conflict.setup_failed_before_executor) {
    lines.push("No file holds conflict markers, but the dependency setup failed on this tree before you started:");
    for (const r of conflict.setup_failed_before_executor) lines.push(`- \`${r.cmd}\` ${r.timed_out ? "timed out" : `exited ${r.exit}`} (log ${r.log})`);
    lines.push("Fix what makes it fail.");
  } else {
    lines.push("No file holds conflict markers now, but the dependency setup has not succeeded on the resolved tree yet. Fix what made it fail (the previous attempt names the command and its log).");
  }
  lines.push(
    conflict.setup_failed_before_executor
      ? "The harness skipped the agreed-rule baseline and the baseline checks before you started. Install what you need yourself."
      : "The code does not parse while markers remain, so the harness skipped the dependency setup, the agreed-rule baseline and the baseline checks before you started. Install what you need yourself.",
    "When you finish, the harness looks for markers again. If none remain it stages and commits the resolution, runs the setup, then the checks. If any remain, the iteration fails and names the files.",
  );
  return lines.join("\n") + "\n";
}

const NODE_MODULES = Buffer.from("node_modules");
const SLASH = 0x2f;

/**
 * The nearest enclosing node_modules directory of a repo-relative path, compared byte for byte on `/` segments: the
 * prefix up to and including the last directory segment named exactly `node_modules`, with its trailing `/`.
 * @param {Buffer|string} f raw path bytes as git prints them with -z (a string is taken as UTF-8)
 * @returns {Buffer|null} null when no directory segment is named node_modules
 */
export function nearestNodeModulesDir(f) {
  const p = Buffer.isBuffer(f) ? f : Buffer.from(f);
  let end = p.lastIndexOf(SLASH);
  while (end > 0) {
    const start = p.lastIndexOf(SLASH, end - 1) + 1;
    if (p.subarray(start, end).equals(NODE_MODULES)) return p.subarray(0, end + 1);
    end = start - 1;
  }
  return null;
}

function gitPathList(wt, args) {
  const r = spawnSync("git", ["-C", wt, ...args], { maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw new InfraError(`git ${args.join(" ")}: ${r.error.message}`);
  if (r.status !== 0) return { status: r.status, err: r.stderr.toString().trim(), paths: [] };
  const paths = [];
  for (let at = 0; at < r.stdout.length; ) {
    const nul = r.stdout.indexOf(0, at);
    const stop = nul === -1 ? r.stdout.length : nul;
    if (stop > at) paths.push(r.stdout.subarray(at, stop));
    at = stop + 1;
  }
  return { status: 0, err: "", paths };
}

function gitWithPathspecFile(wt, args, pathspecs, { env, ok = [0] } = {}) {
  const r = spawnSync("git", ["-C", wt, ...args, "--pathspec-from-file=-", "--pathspec-file-nul"], {
    input: Buffer.concat(pathspecs.flatMap((p) => [Buffer.isBuffer(p) ? p : Buffer.from(p), Buffer.alloc(1)])),
    env: env ? { ...process.env, ...env } : process.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) throw new InfraError(`git ${args.join(" ")}: ${r.error.message}`);
  const res = { status: r.status, out: r.stdout.toString().trim(), err: r.stderr.toString().trim() };
  if (!ok.includes(r.status)) throw new InfraError(`git ${args.join(" ")} exited ${r.status ?? r.signal}: ${res.err || res.out}`);
  return res;
}

const pathKey = (p) => p.toString("hex");

// The index entries that can sit under a node_modules directory. Both callers only ask for the nearest node_modules
// directory of a path, and a path has one exactly when the glob matches it, so entries elsewhere are never listed.
function listIndexNodeModules(wt) {
  return gitPathList(wt, ["ls-files", "-z", "--cached", "--", ":(glob)**/node_modules/**"]);
}

/**
 * The node_modules directories the repo vendors: the distinct nearest node_modules directories of the files HEAD
 * tracks. Read from HEAD, not the index, so a file the executor staged does not make its own directory count.
 * @returns {Buffer[]} raw repo-relative prefixes ending in `node_modules/`, empty when there is no HEAD commit
 */
export function vendoredNodeModulesDirs(wt) {
  const dirs = new Map();
  for (const f of gitPathList(wt, ["ls-tree", "-r", "-z", "--name-only", "HEAD"]).paths) {
    const dir = nearestNodeModulesDir(f);
    if (dir) dirs.set(pathKey(dir), dir);
  }
  return [...dirs.values()].sort(Buffer.compare);
}

/**
 * Unstage every index entry under a node_modules directory that is not vendored (see vendoredNodeModulesDirs), whoever
 * staged it. The worktree is left as it is.
 * @returns {Buffer[]} the raw paths unstaged
 */
export function unstageUnvendoredNodeModules(wt, vendored = vendoredNodeModulesDirs(wt), list = () => listIndexNodeModules(wt)) {
  const listed = list();
  if (listed.status !== 0) throw new InfraError(`git ls-files -z --cached exited ${listed.status}: ${listed.err}`);
  const keep = new Set(vendored.map(pathKey));
  const drop = new Map();
  for (const f of listed.paths) {
    const dir = nearestNodeModulesDir(f);
    if (dir && !keep.has(pathKey(dir))) drop.set(pathKey(f), f);
  }
  if (drop.size === 0) return [];
  gitWithPathspecFile(wt, ["reset", "-q"], [...drop.values()], { env: { GIT_LITERAL_PATHSPECS: "1" } });
  return [...drop.values()];
}

/**
 * The directories that still have an index entry or a worktree path; git rejects a pathspec that matches neither.
 * @returns {Buffer[]}
 */
function presentInIndexOrWorktree(wt, dirs, list = () => listIndexNodeModules(wt)) {
  if (dirs.length === 0) return [];
  const listed = list();
  if (listed.status !== 0) throw new InfraError(`git ls-files -z --cached exited ${listed.status}: ${listed.err}`);
  const indexed = new Set();
  for (const f of listed.paths) {
    const dir = nearestNodeModulesDir(f);
    if (dir) indexed.add(pathKey(dir));
  }
  const root = Buffer.from(wt + path.sep);
  return dirs.filter((dir) => indexed.has(pathKey(dir)) || fs.existsSync(Buffer.concat([root, dir])));
}

const IGNORED_PATHS_NOTICE = "The following paths are ignored by one of your .gitignore files:";

// Step 5. A merge in progress is always concluded, even when its tree equals HEAD.
export function commitWork(wt, branch, iter, secrets = []) {
  if (git(wt, ["status", "--porcelain"]).out === "" && !mergeInProgress(wt)) return false;
  // a secret file is never staged by the harness, even when a lane's change stopped git ignoring it (one git still ignores
  // is never staged anyway, and naming it in an exclusion makes `git add` refuse)
  const unignored = secrets.filter((f) => !gitOk(wt, ["check-ignore", "-q", "--", f]));
  const secretExcludes = unignored.map((f) => `:(exclude,literal)${f}`);
  git(wt, ["add", "-A", "--", ".", ...ADD_EXCLUDES, ...secretExcludes]);
  const vendored = vendoredNodeModulesDirs(wt);
  // one index listing serves both reads unless the vendored add below changes the index in between
  let indexed = null;
  const list = () => (indexed ??= listIndexNodeModules(wt));
  const stageable = presentInIndexOrWorktree(wt, vendored, list);
  if (stageable.length > 0) {
    indexed = null;
    // git stages the rest of a vendored directory .gitignore also covers, then exits 1 naming the ignored paths
    const r = gitWithPathspecFile(wt, ["add", "-A"],
      [...stageable.map((dir) => Buffer.concat([Buffer.from(":(literal)"), dir])), ...secretExcludes], { ok: [0, 1] });
    if (r.status === 1 && !r.err.startsWith(IGNORED_PATHS_NOTICE)) throw new InfraError(`git add -A exited 1: ${r.err || r.out}`);
  }
  unstageUnvendoredNodeModules(wt, vendored, list);
  if (!mergeInProgress(wt) && gitOk(wt, ["diff", "--cached", "--quiet"])) return false; // only excluded caches changed
  git(wt, [...AS_SPEC_RALPH, "commit", "--no-verify", "-m", `spec-ralph ${branch} iter ${iter}`]);
  return true;
}

export function agreedBaselineFailed(row, output, observation) {
  return Number.isInteger(row.exit) && row.exit > 0 && row.exit < 126 &&
    row.acceptance_valid === true && !infrastructureFailure(output) &&
    output.split(/\r?\n/).includes(observation);
}

async function laneTry(flags, outDir, partial, launch) {
  const result = await laneIter(flags, outDir, partial, launch);
  return { ...result, worktree: partial.worktree, ...(partial.moved && { moved: partial.moved }) };
}

async function laneIter(flags, outDir, partial, { second }) {
  const override = process.env.SPEC_RALPH_EXECUTOR_CMD;
  required(flags, ["repo", "worktree", "branch", "base", "prompt-file", "checks-file", "iter", "path-env", "hooks-dir",
    ...(override ? [] : ["executor", "executor-lane"])]);
  if (!/^[1-9]\d*$/.test(flags.iter)) throw new InfraError("--iter needs a positive integer");
  const iter = (partial.iter = Number(flags.iter));
  const lane = flags["executor-lane"];
  if (!override && lane !== "claude" && lane !== "codex" && lane !== "agy" && lane !== "muse") throw new InfraError("--executor-lane must be claude, codex, agy or muse");
  if (!override && lane === "muse") {
    if (flags["qa-mcp-config"]) throw new InfraError("muse executor does not support --qa-mcp-config; remove explicit qa_mcp_servers or use another executor");
    if (flags["executor-advisor-model"]) throw new InfraError("muse executor does not support --executor-advisor-model; remove executor_advisor_model or use claude");
  }
  if (flags.port !== undefined && !/^\d+$/.test(flags.port)) throw new InfraError("--port needs a port number");
  const checkTimeout = seconds(flags, "check-timeout-sec", 600);
  const execTimeout = seconds(flags, "executor-timeout-sec", 1800);
  const setupTimeout = seconds(flags, "setup-timeout-sec", 900);
  const abs = (k) => flags[k] && path.resolve(flags[k]);
  const [repo, lanePath, promptFile, hooksDir, executor, qaDir, mcpConfig] =
    ["repo", "worktree", "prompt-file", "hooks-dir", "executor", "qa-dir", "qa-mcp-config"].map(abs);
  let wt = lanePath;
  partial.worktree ??= lanePath;
  if (flags["next-worktree"]) required(flags, ["recorded-head", "dropped-ref"]);
  const { branch, base, "conflict-branch": conflictBranch, "path-env": pathEnv } = flags;
  const checks = checkList(readJson(abs("checks-file"), "checks file"), `checks file ${abs("checks-file")}`);
  let testGlobs = [];
  if (flags["test-paths"] !== undefined) {
    try {
      testGlobs = JSON.parse(flags["test-paths"]);
    } catch (e) {
      throw new InfraError(`--test-paths: ${e.message}`);
    }
    if (!Array.isArray(testGlobs) || !testGlobs.every((g) => typeof g === "string" && g)) throw new InfraError("--test-paths needs a JSON array of glob strings");
  }
  const { declared: declaredEffects, problems: effectProblems } = flags["declared-effects"] === undefined ? { declared: null, problems: [] } : parseEffectsLine(flags["declared-effects"]);
  if (effectProblems.length) throw new InfraError(`--declared-effects: ${effectProblems.join("; ")}`);
  const setup = readSetup(flags["setup-file"]);
  const secretFiles = readSecretFiles(flags["secret-files-file"]);
  const twinPlan = readTwinsFile(flags["twins-file"]);
  const mutationPlan = readMutationFile(flags["mutation-file"]);
  if (!override && !fs.existsSync(executor)) throw new InfraError(`executor ${executor} does not exist`);
  let prompt;
  try {
    prompt = fs.readFileSync(promptFile, "utf8");
  } catch (e) {
    throw new InfraError(`prompt file: ${e.message}`);
  }
  partial.qa_dir = qaDir ?? null;
  if (qaDir) fs.mkdirSync(qaDir, { recursive: true });
  const qaEnv = {
    ...(qaDir && { SPEC_RALPH_QA_DIR: qaDir }),
    ...(flags.port !== undefined && { SPEC_RALPH_PORT: flags.port, PORT: flags.port }),
    ...(flags["workspace-root"] && { SPEC_RALPH_WS: path.resolve(flags["workspace-root"]) }),
  };
  const checkEnv = { ...qaEnv, PYTHONDONTWRITEBYTECODE: "1" };
  const childPidfile = path.join(outDir, "child.pid");

  // a writer orphaned by a killed earlier run must not keep editing the worktree we are about to reset, nor commit while its hooks are staged anew
  await stopRecorded(childPidfile);
  fs.rmSync(childPidfile, { force: true });
  fs.rmSync(tagFileFor(childPidfile), { force: true });
  const laneHooks = stageHooks(hooksDir, path.join(outDir, "hooks"));

  const move = flags["checks-only"] ? null : worktreeMove(flags, second);
  // the branch can have come back to its recorded head since the admission
  partial.worktree = lanePath;
  delete partial.moved;
  if (move) {
    Object.assign(partial, movedTo(move, flags["recorded-head"]));
    refuseTakenPath(move);
    wt = move.tree;
    moveLane({ git, repo, branch, recordedHead: flags["recorded-head"], droppedRef: move.droppedRef, worktreesDir: path.dirname(move.tree) });
  }

  const testLifecycle = flags["test-lifecycle"] === "1";
  const reproList = readRepros(abs("repros-file"));
  const judge = reproJudge(abs("repros-file"));
  const storedTests = testLifecycle ? reproList.filter(({ status }) => status !== "rejected") : [];
  if (storedTests.length && branchExists(repo, branch) && commitWithTest(repo, flags["try-base"], branch, storedTests))
    moveBranchBack({ repo, wt, branch, start: flags["try-base"], conflictBranch });

  const fresh = prepareWorktree({ repo, wt, branch, base, conflictBranch, force: Boolean(move) });
  takeOut(wt, storedTests);
  const base_sha = (partial.base_sha = headSha(wt));
  const changedFrom = flags["changed-from"] || flags["diff-base"] || base_sha;
  const changedEnv = (revision, name) => ({ ...checkEnv, SPEC_RALPH_CHANGED_FILES: writeChangedFiles(path.join(outDir, name), changedPathList(wt, changedFrom, revision)) });

  const identify = (stage) => (testLifecycle ? launchIdentity(stage, setup) : undefined);
  const runRow = async (stage, c, options) =>
    recordedRow(await runCheckRow(c, { cwd: wt, pathEnv, timeoutSec: checkTimeout, ...options, identify: identify(stage) }));
  const runSetupCmd = async (cmd, log) =>
    ({ cmd, ...setupRow(await runCheck(cmd, { cwd: wt, pathEnv, extraEnv: checkEnv, timeoutSec: setupTimeout, log }), testLifecycle) });
  const factsAt = (revision) => {
    const { test_change, ...facts } = diffFacts(wt, diffBase, revision, checks, testGlobs, declaredEffects);
    return { ...facts, ...(testLifecycle && { test_change }) };
  };

  const runLaneCheck = async (check, { extraEnv, log }) => {
    if (check.behavior !== "extends" || !twinRunner(check.cmd)) return { run: await runRow("lane", check, { extraEnv, log }) };
    const { runWithReport } = await import("./twin-run.mjs");
    const kind = path.basename(log, ".log");
    for (const left of [`${kind}-node-report`, `${kind}.xml`]) fs.rmSync(path.join(outDir, left), { recursive: true, force: true });
    const { tests, fileFailures, ...run } = await runWithReport(check, { cwd: wt, logs: outDir, kind, pathEnv, extraEnv, timeoutSec: checkTimeout, identify: identify("lane") });
    return { run: recordedRow(run), tests };
  };
  /** The tests that the report of `check` names on `base`, kept beside the lane's tries. Null when that run says nothing about them. */
  const testsOnBase = async (check, base, row) => {
    const kept = path.join(path.dirname(outDir), `tests-on-base-${sha256(JSON.stringify([base, check.cmd]))}.json`);
    if (fs.existsSync(kept)) return readJson(kept, "tests on the base");
    const { runWithReport, withThrowawayWorktree } = await import("./twin-run.mjs");
    const runDir = fs.mkdtempSync(path.join(outDir, "base-run-"));
    const extraEnv = { ...changedEnv(base, "changed-files-base-run.txt"), SPEC_RALPH_QA_DIR: runDir };
    const treeOptions = { repo, worktree: wt, suffix: "base", holds: "code of the base", headSha: base, setup, secretFiles, pathEnv, extraEnv, setupTimeoutSec: setupTimeout, runDir, onStep: () => {} };
    try {
      const run = await withThrowawayWorktree(treeOptions, async (tree) => {
        await tree.ready();
        return runWithReport(check, { cwd: tree.dir, logs: runDir, kind: "check", pathEnv, extraEnv, timeoutSec: checkTimeout, identify: identify("base") });
      });
      row.base_run = { cmd: check.cmd, ...recordOf(run) };
      const tests = run.fileFailures ? null : run.tests;
      if (tests) fs.writeFileSync(kept, JSON.stringify(tests));
      return tests;
    } catch (e) {
      process.stderr.write(`no report of ${check.cmd} on the base ${base}: ${e.message}\n`);
      return null;
    }
  };
  const judgeExtension = async (check, row, after, to) => {
    if (row.behavior !== "extends" || !checkPassed(row)) return;
    const from = resolveDiffBase(wt, flags["diff-base"] || base_sha, to);
    const files = namedTestsAt(wt, check.cmd, testGlobs, from);
    const changed = changedPathList(wt, from, to).filter((file) => files.includes(file))
      .map((file) => [...[from, to].map((revision) => git(wt, ["show", `${revision}:${file}`], null).out), file]);
    if (changed.some((texts) => declaresACase(...texts) || hasNewAssertion(...texts))) return;
    const withNewCode = changed.filter((texts) => changesCode(...texts));
    const before = after && withNewCode.length ? await testsOnBase(check, from, row) : null;
    if (withNewCode.some(([, , file]) => addsACase(before, after, file))) return;
    Object.assign(row, { acceptance_valid: false, acceptance_reason: `the check extends ${files.join(", ")}, and this step added or changed no test in it` });
  };
  const twinRows = async (allPassed, runOptions) => {
    if (!twinPlan || !allPassed) return {};
    const { runTwins } = await import("./twin-run.mjs");
    return { twins: await runTwins({ ...runOptions, ...twinPlan, testLifecycle }) };
  };
  const mutationResult = async (allNoticed, runOptions) => {
    if (!mutationPlan || !allNoticed) return {};
    const { readClaims, runMutations } = await import("./mutation-run.mjs");
    const { claimsFile, ...plan } = mutationPlan;
    const { claims, problem } = readClaims(claimsFile);
    const mutation = await runMutations({ ...runOptions, ...plan, claims, conflict: Boolean(conflictBranch), startedFrom: base });
    return { mutation: { ...mutation, ...(problem && { claims_problem: problem }) } };
  };
  const wrongCodeRows = async (allPassed, revision, extraEnv) => {
    const runOptions = { repo, worktree: wt, headSha: revision, checks, setup, secretFiles, pathEnv, extraEnv, testGlobs,
      outDir, checkTimeoutSec: checkTimeout, setupTimeoutSec: setupTimeout };
    const twins = await twinRows(allPassed, runOptions);
    const allRejected = (twins.twins ?? []).every(({ outcome }) => outcome === "rejected");
    return { ...twins, ...await mutationResult(allPassed && allRejected, runOptions) };
  };

  if (flags["checks-only"]) {
    // rerun_lane_checks: nothing but setup and the plan checks, on the head the spoiled iteration left
    if (fresh) throw new InfraError("checks-only needs the lane's existing worktree");
    if (conflictBranch) throw new InfraError("checks-only does not run on a conflict lane");
    if (base_sha !== flags["expect-head"]) throw new InfraError(`checks-only: the worktree head ${base_sha} is not the expected head ${flags["expect-head"]}`);
    placeSecretFiles(repo, wt, secretFiles);
    const setupRows = (partial.setup = []);
    for (const [k, cmd] of setup.entries()) {
      const log = path.join(outDir, `setup-${k + 1}.log`);
      setupRows.push(await runSetupCmd(cmd, log));
    }
    if (setupRows.some((r) => r.exit !== 0 || r.timed_out)) throw new InfraError("environment setup failed; checks were not run");
    const environment = environmentReceipt(wt, pathEnv, setup);
    const headCheckEnv = changedEnv(base_sha, "changed-files.txt");
    const rows = [];
    for (const [k, c] of checks.entries()) {
      const log = path.join(outDir, `check-${k + 1}.log`);
      const { run: checkRun, tests } = await runLaneCheck(c, { extraEnv: headCheckEnv, log });
      const row = applyDelta(c, checkResult(c, checkRun, { revision: base_sha, cwd: wt, environment, oracle_start: checkRun.oracle_start, oracle_end: checkRun.oracle_end }));
      const missing = !row.non_run ? newCheckMissingTests(wt, c, row, testGlobs) : [];
      if (missing.length) {
        const reason = `named test file(s) missing after the iteration: ${missing.join(", ")}`;
        rows.push({ ...row, non_run: reason, missing_tests: missing, acceptance_valid: false, acceptance_reason: `exits without running a test: ${reason}` });
        continue;
      }
      const rule = abs("review-rule-file") ? readJson(abs("review-rule-file"), "agreed review rule") : null;
      if (rule?.command === c.cmd && !fs.readFileSync(log, "utf8").split(/\r?\n/).includes(rule.passes_with)) {
        row.acceptance_valid = false;
        row.acceptance_reason = "agreed passing observation absent";
      }
      await judgeExtension(c, row, tests, base_sha);
      rows.push(row);
    }
    const all_passed = rows.every(checkPassed);
    return { iter, checks_only: true, head_sha: base_sha, setup: setupRows, checks: rows, all_passed, ...await wrongCodeRows(all_passed, base_sha, headCheckEnv) };
  }

  // a conflict lane whose tree still holds markers, or whose setup is still owed, runs its setup after the executor
  const scanBase = flags["diff-base"] || base_sha;
  const owedFile = conflictBranch ? setupOwedFile(wt) : null;
  const preState = conflictBranch ? conflictState(wt, scanBase) : null;
  const deferSetup = Boolean(conflictBranch) && (conflictFiles(preState).length > 0 || fs.existsSync(owedFile));
  const runSetup = async (phase) => {
    const rows = [];
    for (const [k, cmd] of setup.entries()) {
      const log = path.join(outDir, `setup${phase}-${k + 1}.log`);
      rows.push(await runSetupCmd(cmd, log));
    }
    return rows;
  };
  const setupFailed = (rows) => rows.some((r) => r.exit !== 0 || r.timed_out);

  let setupResults = (partial.setup = []);
  let conflict = null;
  if (deferSetup) {
    if (fresh || iter === 1) placeSecretFiles(repo, wt, secretFiles);
    // owed until a setup succeeds on the resolved tree
    if (setup.length) fs.writeFileSync(owedFile, `${new Date().toISOString()} iter ${iter}\n`);
    conflict = partial.conflict = {
      branch: conflictBranch,
      files: conflictFiles(preState),
      skipped_before_executor: ["setup", "review_baseline", "base_checks"],
    };
    prompt += conflictSection(conflict);
  } else if (fresh || iter === 1) {
    placeSecretFiles(repo, wt, secretFiles);
    setupResults = partial.setup = await runSetup("");
    if (owedFile && !setupFailed(setupResults)) fs.rmSync(owedFile, { force: true });
    if (conflictBranch && setupFailed(setupResults)) {
      // a conflict lane whose inherited resolution does not build (no markers left): the executor is the one to fix it, so
      // the setup becomes owed and runs after the executor, as for a tree with markers
      fs.writeFileSync(owedFile, `${new Date().toISOString()} iter ${iter}\n`);
      conflict = partial.conflict = {
        branch: conflictBranch,
        files: [],
        skipped_before_executor: ["review_baseline", "base_checks"],
        setup_failed_before_executor: setupResults.filter((r) => r.exit !== 0 || r.timed_out).map((r) => ({ cmd: r.cmd, exit: r.exit, timed_out: r.timed_out, log: r.log })),
      };
      prompt += conflictSection(conflict);
      setupResults = partial.setup = [];
    }
  }

  if (setupFailed(setupResults)) throw new InfraError("environment setup failed; baseline and executor were not run");
  const untrackedAtStart = storedTests.length ? untrackedIn(wt) : new Map();
  const environment = conflict ? null : environmentReceipt(wt, pathEnv, setup);
  const baseCheckEnv = changedEnv(base_sha, "changed-files-base.txt");
  const reviewRule = abs("review-rule-file") ? readJson(abs("review-rule-file"), "agreed review rule") : null;
  // (a conflict lane's pre-executor tree does not parse: its agreed-rule baseline is skipped; the passing observation is still required)
  if (reviewRule && !conflict) {
    const check = checks.find((entry) => entry.cmd === reviewRule.command);
    if (!check) throw new InfraError("agreed review check is absent from the assignment");
    if (reviewRule.failed_before !== true) {
      const log = path.join(outDir, "agreed-baseline.log");
      const checkRun = await runRow("base", check, { extraEnv: baseCheckEnv, log });
      const row = checkResult(check, checkRun, { revision: headSha(wt), cwd: wt, environment, oracle_start: checkRun.oracle_start, oracle_end: checkRun.oracle_end });
      partial.review_baseline = { cmd: check.cmd, ...row };
      if (!agreedBaselineFailed(row, fs.readFileSync(log, "utf8"), reviewRule.fails_with)) {
        throw new InfraError("agreed check did not fail on the pre-executor head with the agreed observation");
      }
    }
  }
  // Baseline: the lane's checks on the code as it was before the executor touched it. A check that
  // already passes here cannot prove the change; the executor is told so in its prompt.
  let base_checks = null;
  if (flags.baseline === "1" && !conflict) {
    base_checks = [];
    for (const [k, c] of checks.entries()) {
      const log = path.join(outDir, `base-check-${k + 1}.log`);
      const r = await runRow("base", c, { extraEnv: baseCheckEnv, log });
      const row = { ...applyDelta(c, checkResult(c, r, { revision: base_sha, cwd: wt, environment, oracle_start: r.oracle_start, oracle_end: r.oracle_end })), failure_evidence: failureEvidence(log), setup_succeeded: true };
      if (row.behavior === "extends") row.extends_files = namedTestsAt(wt, c.cmd, testGlobs, base_sha);
      // a [new] test check that exits 0 while files it names are absent passed because the runner skipped them
      const missing = row.extends_files ? [] : newCheckMissingTests(wt, c, row, testGlobs);
      if (missing.length) {
        row.vacuous = `${missing.length} named test file(s) absent at base, so the runner skipped them: ${missing.join(", ")}`;
        row.missing_tests = missing;
      }
      base_checks.push(row);
    }
    partial.base_checks = base_checks;
    prompt += baselineSection(base_checks, testLifecycle);
  }
  // Reproductions of earlier reviews: verified on this commit (proposed ones), put back (verified ones) and shown to the
  // executor, before it runs. After the baseline, so that measures the code without them.
  // property pins: the delivering task starts with the approved model files (after the baseline, as above)
  const placeList = readPlaceFile(abs("place-file"));
  if (placeList.length) {
    partial.placed = placeModelFiles(placeList, wt);
    for (const { dest, outcome } of partial.placed) {
      const name = Buffer.from(dest).toString("latin1");
      untrackedAtStart.set(name, outcome === "placed" ? contentOf(fileIn(wt, name)) : untrackedAtStart.get(name));
    }
    prompt += placedSection(partial.placed);
  }
  const storedOptions = (extraEnv) => ({ environment: environmentReceipt(wt, pathEnv, setup), pathEnv, extraEnv, timeoutSec: checkTimeout, identify });
  const holdsAMerge = mergeInProgress(wt);
  const treeAt = async (commit, use) => {
    if (commit === base_sha && !holdsAMerge) return use({ dir: wt, untracked: untrackedAtStart, ready: () => {} });
    const { withThrowawayWorktree } = await import("./twin-run.mjs");
    const runDir = fs.mkdtempSync(path.join(outDir, "reviewed-run-"));
    return withThrowawayWorktree({ repo, worktree: wt, suffix: "reviewed", holds: "commit a reviewer examined", headSha: commit, setup, secretFiles, pathEnv, extraEnv: checkEnv, setupTimeoutSec: setupTimeout, runDir, onStep: () => {} }, use);
  };
  const startTests = () => (testLifecycle
    ? startStoredTests({ tests: reproList, wt, untracked: untrackedAtStart, outDir, baseSha: base_sha, judge, testGlobs, treeAt, holdsAMerge,
      optionsFor: (commit) => storedOptions(changedEnv(commit, `changed-files-${commit}.txt`)) })
    : startRepros({ repros: reproList, wt, outDir, baseSha: base_sha, pathEnv, extraEnv: baseCheckEnv, timeoutSec: checkTimeout, testGlobs, judge, identify }));
  const repro = reproList.length ? await startTests() : null;
  if (repro) partial.repros = repro.outcomes;
  const reproText = !repro ? "" : testLifecycle ? storedTestSection(repro, base_sha) : reproSection(repro, base_sha);
  const keptTests = testLifecycle ? takingTheirPath(wt, base_sha, repro?.kept ?? []) : [];
  refuseCommitsWith(laneHooks, { worktree: wt, from: base_sha, tests: keptTests });
  if (keptTests.length) writeJsonAtomic(path.join(outDir, FAILED_ON_REVIEW), Object.fromEntries(keptTests.map(({ id, failed_tests }) => [id, failed_tests ?? null])));
  prompt += reproText;
  const counterexamples = readCounterexamples(abs("counterexamples-file"));
  if (counterexamples.length) partial.counterexamples_restored = restoreCounterexamples(counterexamples, wt);
  // the executor reads the prompt plus the harness's Baseline and Reproductions sections; without either the file is used as given
  let effectivePrompt = promptFile;
  if (base_checks || reproText || placeList.length || conflict) {
    effectivePrompt = path.join(outDir, "prompt.effective.md");
    fs.writeFileSync(effectivePrompt, prompt);
  }

  const env = {
    ...process.env,
    ...qaEnv,
    PATH: pathEnv,
    PYTHONDONTWRITEBYTECODE: "1",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.hooksPath",
    GIT_CONFIG_VALUE_0: laneHooks,
    SPEC_RALPH_CHILD_PIDFILE: childPidfile,
    // inside Rex the tracker wrote this iteration's lane metadata: the executor runs as a live session in a Rex block
    ...(fs.existsSync(path.join(outDir, "lane.meta.json")) ? { SPEC_LANE_META: path.join(outDir, "lane.meta.json") } : {}),
  };
  if (override)
    Object.assign(env, {
      SPEC_RALPH_PROMPT_FILE: effectivePrompt,
      SPEC_RALPH_ITER: String(iter),
      ...(mcpConfig && { SPEC_RALPH_QA_MCP_CONFIG: mcpConfig }),
    });
  const [cmd, args] = override
    ? ["/bin/sh", ["-c", override]]
    : [process.execPath, companionArgs({ executor, lane, timeoutSec: execTimeout, hooksDir: laneHooks, mcpConfig, prompt,
        model: flags["executor-model"], effort: flags["executor-effort"], advisorModel: flags["executor-advisor-model"] })];
  const executorStartedAt = new Date().toISOString();
  const run = await runGroup(cmd, args, {
    cwd: wt,
    env,
    stdout: path.join(outDir, "executor.out"),
    stderr: path.join(outDir, "executor.err"),
    // The companion owns its timeout and cleanup; leave time for it to report exit 124.
    timeoutSec: override ? execTimeout : execTimeout + 10,
  });
  const executorFinishedAt = new Date().toISOString();
  // the companion waits for the CLI it spawned; one still live here (companion crashed or was killed
  // on timeout) must stop before we commit, or it keeps writing into the next iteration
  await stopRecorded(childPidfile);
  await haltIfStopping();

  const executorTimedOut = run.timed_out || run.exit === 124;
  const museExecutorFailed = lane === "muse" && (!Number.isInteger(run.exit) || run.exit !== 0 || executorTimedOut);
  const diffBase = flags["diff-base"] || base_sha;
  const executorFields = {
    iter,
    executor_started_at: executorStartedAt,
    executor_finished_at: executorFinishedAt,
    executor_exit: run.exit,
    executor_timed_out: executorTimedOut,
  };
  const held = commitWithTest(repo, base_sha, branch, keptTests);
  if (held) {
    const facts = factsAt(base_sha);
    moveBranchBack({ repo, wt, branch, start: base_sha, conflictBranch });
    const reason = `commit ${held.commit} held ${held.test.file}, the path of the stored test ${held.test.name}, and no commit may hold it. The branch was moved back to ${base_sha}, where this try started, so what the try wrote is lost`;
    return {
      ...executorFields, base_sha, head_sha: base_sha, setup: setupResults, repros: repro.outcomes,
      checks: [{ ac: "stored test", cmd: "git commit", exit: 1, timed_out: false, log: null, acceptance_valid: false, acceptance_reason: reason }], all_passed: false,
      ...facts, qa_dir: qaDir ?? null,
    };
  }
  for (const { id } of takeOut(wt, keptTests)) repro.outcomes.find((outcome) => outcome.id === id).lane_wrote = true;
  if (conflict) {
    // checked before commitWork: its `git add -A` and commit would conclude the merge with the markers in it
    const post = conflictState(wt, scanBase);
    if (post.markers.length) {
      // the merge (and the executor's edits) stay in progress for the next iteration; nothing is committed
      conflict.unresolved = post.markers;
      conflict.failure = `conflict markers remain in ${post.markers.join(", ")}; setup and checks were not run`;
      const head_sha = headSha(wt);
      return {
        ...executorFields, committed: false, base_sha, head_sha, setup: [], conflict, checks: [], all_passed: false,
        ...factsAt(head_sha), qa_dir: qaDir ?? null,
      };
    }
    // resolved: the setup runs now, on the tree the checks will use (unmerged entries are staged by commitWork)
    if (fs.existsSync(owedFile)) {
      setupResults = partial.setup = await runSetup("-post");
      conflict.setup_after_executor = true;
      if (!setupFailed(setupResults)) fs.rmSync(owedFile, { force: true });
    }
  }

  takeOut(wt, keptTests);
  const committed = commitWork(wt, branch, iter, secretFiles);
  const head_sha = headSha(wt);
  if (conflict && setupFailed(setupResults)) {
    // the resolution is kept (committed), the setup stays owed and runs after the next iteration's executor
    const bad = setupResults.find((r) => r.exit !== 0 || r.timed_out);
    conflict.failure = `environment setup failed after the conflict was resolved: \`${bad.cmd}\` ${bad.timed_out ? "timed out" : `exited ${bad.exit}`} (log ${bad.log}); checks were not run`;
    return {
      ...executorFields, committed, base_sha, head_sha, setup: setupResults, conflict, checks: [], all_passed: false,
      ...factsAt(head_sha), qa_dir: qaDir ?? null,
    };
  }
  const untracked = storedTests.length ? untrackedIn(wt) : new Map();
  const facts = factsAt(head_sha);
  const headCheckEnv = changedEnv(head_sha, "changed-files.txt");
  const results = [];
  for (const [k, c] of checks.entries()) {
    const log = path.join(outDir, `check-${k + 1}.log`);
    const { run: checkRun, tests } = await runLaneCheck(c, { extraEnv: headCheckEnv, log });
    const row = applyDelta(c, checkResult(c, checkRun, { revision: head_sha, cwd: wt, environment: environmentReceipt(wt, pathEnv, setup), oracle_start: checkRun.oracle_start, oracle_end: checkRun.oracle_end }));
    // (a check that passes without running a test already carries non_run from checkResult: the server does not take it as a pass)
    // a [new] test check that exits 0 while a file it names is still absent ran nothing for that file
    const missing = !row.non_run ? newCheckMissingTests(wt, c, row, testGlobs) : [];
    if (missing.length) {
      const reason = `named test file(s) missing after the iteration: ${missing.join(", ")}`;
      results.push({ ...row, non_run: reason, missing_tests: missing, acceptance_valid: false, acceptance_reason: `exits without running a test: ${reason}` });
      continue;
    }
    if (reviewRule?.command === c.cmd && !fs.readFileSync(log, "utf8").split(/\r?\n/).includes(reviewRule.passes_with)) {
      row.acceptance_valid = false;
      row.acceptance_reason = "agreed passing observation absent";
    }
    await judgeExtension(c, row, tests, head_sha);
    results.push(row);
  }
  // each kept reproduction is a check of this iteration (and its file is compared with how the iteration started)
  if (testLifecycle && judge === "host") {
    for (const test of repro?.kept ?? []) {
      const { lane_wrote } = repro.outcomes.find(({ id }) => id === test.id);
      const row = await storedTestRow({ ac: `repro ${test.id}`, repro: test.id, ...(test.base_run && { base_run: test.base_run }) }, test, head_sha,
        { ...storedOptions(headCheckEnv), dir: wt, untracked, log: path.join(outDir, `repro-check-${test.id}.log`) });
      results.push({ ...row, ...(lane_wrote && { note: `the lane had written a file at ${test.file}; it was removed, and the stored test ran` }) });
    }
  }
  if (!testLifecycle && repro?.kept.length) results.push(...await finishRepros({ kept: repro.kept, outcomes: repro.outcomes, wt, headSha: head_sha, pathEnv, extraEnv: headCheckEnv, timeoutSec: checkTimeout, outDir, setup, judge, identify }));
  const counterexampleFailures = droppedCounterexamples(counterexamples, wt, head_sha);
  // a check generated from a baselined Verification command (delta_of + baseline_sigs) also passes when only baseline failures remain
  // a reproduction that could not start on this machine is blocked, not failed: the tracker holds it as an open risk
  const all_passed = results.filter((row) => !(row.repro && row.blocked)).every(checkPassed) && !counterexampleFailures.length && !museExecutorFailed;
  return {
    iter,
    executor_started_at: executorStartedAt,
    executor_finished_at: executorFinishedAt,
    executor_exit: run.exit,
    executor_timed_out: executorTimedOut,
    committed,
    base_sha,
    head_sha,
    setup: setupResults,
    ...(base_checks && { base_checks }),
    ...(reviewRule && partial.review_baseline && { review_baseline: partial.review_baseline }),
    ...(conflict && { conflict }),
    ...(repro && { repros: repro.outcomes }),
    ...(partial.placed && { placed: partial.placed }),
    ...(partial.counterexamples_restored && { counterexamples_restored: partial.counterexamples_restored }),
    ...(counterexamples.length && { counterexample_failures: counterexampleFailures }),
    checks: results,
    all_passed,
    ...await wrongCodeRows(all_passed, head_sha, headCheckEnv),
    ...facts,
    qa_dir: qaDir ?? null,
  };
}

function isMain() {
  try {
    return fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMain())
  runMain({
    name: "lane-iter",
    pidfile: "lane.pid",
    flagNames: FLAGS,
    body: laneTry,
    screen: refuseSuperseded,
    admit: admitLaunch,
    onStop: (outDir) => stopRecorded(path.join(outDir, "child.pid")),
  });
