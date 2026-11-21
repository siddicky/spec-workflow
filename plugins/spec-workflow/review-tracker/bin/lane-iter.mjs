#!/usr/bin/env node
// lane-iter — one execute->check iteration of one spec-ralph lane. Deterministic, no model calls:
// prepare the lane worktree, run the optional QA setup, run the executor companion in the worktree,
// commit what it wrote, run the lane's checks on that commit, write <out-dir>/result.json.
//
// --phase red (a task's tests-first iteration; default green): every check row also gets red_valid / red_reason
// (did it fail on a failing test, or could it not run), result.json gets pins_found (which changed test file
// holds each --pins id) and, with --test-runner, the runner over the changed test files runs as one more check.
// --red-base and --red-sha with --red-files (a green iteration after a red phase): result.json gets red_tests_changed (the red
// test files with a contributed red line removed or changed since that commit), red_preexisting_changed (lines that
// were in those files before the red phase and were removed or changed: reported, never failed) and disputes
// (RED-DISPUTE lines of the executor),
// and a check row that exits 0 without having run a test gets non_run (the reason).
// Executors may save [{pin, reason}] to $SPEC_RALPH_DISPUTES_FILE before timing out.
// Companion timeouts use exit 124; the supervisor allows 10s for their cleanup/reporting.
//
// Exit: 0 ran to completion (the verdict is in result.json), 75 another live instance holds
// <out-dir>/lane.pid, 1 infrastructure failure (result.json carries "error"), 128+n on signal n.
//
// Also exports the runner plumbing (pidfiles, process groups, checks) that wave-merge.mjs reuses.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
// the one test-path matcher, shared with the server (jev-integrity's isTestPath)
import { TEST_PATH_RE, testPathMatcher } from "../server/test-paths.mjs";
import { checkResult, checkPassed, environmentReceipt, failureEvidence, applyDelta, redValidity, passedWithoutRunning, INSPECT_ONLY } from "./check-delta.mjs";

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
  "executor-model", "executor-effort", "executor-advisor-model", "test-paths", "phase", "pins", "test-runner", "red-sha", "red-files", "red-base",
  // a workspace run: the merged workspace (the _merge worktrees laid out like the workspace), as $SPEC_RALPH_WS
  "workspace-root",
];

export class InfraError extends Error {}
class BusyError extends Error {}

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

// ---- git

export function git(cwd, args, ok = [0]) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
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
// Returns the release function, which only removes the file while it still holds our record.
export async function takePidfile(file) {
  const mine = processRecord(process.pid);
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const fd = fs.openSync(file, "wx");
      fs.writeSync(fd, `${mine}\n`);
      fs.closeSync(fd);
      return () => {
        try {
          if (fs.readFileSync(file, "utf8").trim() === mine) fs.rmSync(file, { force: true });
        } catch {}
      };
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
    fs.rmSync(file, { force: true });
  }
  throw new BusyError(`${file}: lost the race to take it`);
}

// ---- process groups

const active = new Set(); // pgids of the detached children started by this process
let stopping = false;

function groupAlive(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

function signalGroup(pgid, sig) {
  try {
    process.kill(-pgid, sig);
  } catch {}
}

// TERM the group, KILL whatever is left of it after the grace period.
export async function stopGroup(pgid) {
  signalGroup(pgid, "SIGTERM");
  for (const end = Date.now() + KILL_GRACE_MS; groupAlive(pgid) && Date.now() < end; ) await sleep(100);
  if (groupAlive(pgid)) signalGroup(pgid, "SIGKILL");
}

export async function stopRecorded(file) {
  const rec = readRecord(file);
  if (isLive(rec)) await stopGroup(rec.pgid);
}

// Runs cmd as the leader of its own process group (detached), so a timeout or a signal takes down
// everything it started. Resolves { exit, timed_out }: exit 124 on timeout, 128+n if killed by signal n.
export function runGroup(cmd, args, { cwd, env, stdout, stderr = stdout, timeoutSec }) {
  const outFd = fs.openSync(stdout, "w");
  const errFd = stderr === stdout ? outFd : fs.openSync(stderr, "w");
  let child;
  try {
    child = spawn(cmd, args, { cwd, env, detached: true, stdio: ["ignore", outFd, errFd] });
  } finally {
    fs.closeSync(outFd);
    if (errFd !== outFd) fs.closeSync(errFd);
  }
  const pgid = child.pid;
  if (pgid) active.add(pgid);
  return new Promise((resolve, reject) => {
    let timedOut = false;
    let killTimer = null;
    const timer = setTimeout(() => {
      timedOut = true;
      signalGroup(pgid, "SIGTERM");
      killTimer = setTimeout(() => signalGroup(pgid, "SIGKILL"), KILL_GRACE_MS);
    }, Math.min(timeoutSec * 1000, MAX_TIMER_MS));
    const settle = () => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      active.delete(pgid);
    };
    // once a signal handler owns shutdown, never let the run resume past this await
    child.on("error", (e) => {
      settle();
      if (!stopping) reject(new InfraError(`${cmd}: ${e.message}`));
    });
    child.on("exit", (code, signal) => {
      settle();
      if (timedOut && groupAlive(pgid)) signalGroup(pgid, "SIGKILL"); // members that ignored TERM
      if (!stopping)
        resolve({ exit: timedOut ? 124 : code ?? 128 + os.constants.signals[signal], timed_out: timedOut });
    });
  });
}

export const haltIfStopping = () => (stopping ? new Promise(() => {}) : undefined);

// A check is `sh -c <cmd>` (so a leading `!` inverts natively) with PATH overridden.
export async function runCheck(cmd, { cwd, pathEnv, extraEnv = {}, timeoutSec, log }) {
  const env = { ...process.env, ...extraEnv, PATH: pathEnv };
  const r = await runGroup("/bin/sh", ["-c", cmd], { cwd, env, stdout: log, timeoutSec });
  return { exit: r.exit, timed_out: r.timed_out, log };
}

// SIGTERM/SIGINT/SIGHUP: stop every group we started (TERM, KILL after the grace period), release
// the pidfile, exit 128+n.
function stopOnSignals(release, extraStop) {
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(sig, async () => {
      if (stopping) return;
      stopping = true;
      try {
        await Promise.all([...[...active].map(stopGroup), extraStop()]);
      } finally {
        release();
        process.exit(128 + os.constants.signals[sig]);
      }
    });
  }
}

// Shared main: take the out-dir pidfile, run body, write result.json atomically, map to exit codes.
export async function runMain({ name, pidfile, flagNames, body, onStop = async () => {} }) {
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
    release = await takePidfile(path.join(outDir, pidfile));
    stopOnSignals(release, () => onStop(outDir));
    fs.rmSync(resultFile, { force: true }); // never let a reader take an earlier run's verdict for this one
    if (problems.length) throw new InfraError(problems.join("; "));
    writeJsonAtomic(resultFile, { ...await body(flags, outDir, partial), ...timing() });
    code = 0;
  } catch (e) {
    if (e instanceof BusyError) {
      process.stderr.write(`${name}: ${e.message}\n`);
      process.exit(EXIT_BUSY);
    }
    process.stderr.write(`${name}: ${e instanceof InfraError ? e.message : e.stack}\n`);
    try {
      writeJsonAtomic(resultFile, { ...partial, error: e.message, ...timing() });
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
export function checkTokens(cmd) {
  const out = [];
  for (const seg of String(cmd).split(/&&|\|\||[;|]/)) {
    let first = true;
    for (let tok of seg.trim().replace(/^!\s*/, "").split(/\s+/)) {
      if (!tok) continue;
      tok = tok.replace(/^["']|["']$/g, "");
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
  const inputs = [];
  for (const c of checks) {
    for (const { token, program } of checkTokens(c.cmd)) {
      if (token.startsWith("/") || token.startsWith("~") || token.includes("$") || token.includes("*")) continue;
      const rel = normRel(token);
      if (!rel || rel === ".." || rel.startsWith("../")) continue;
      if (!gitOk(wt, ["cat-file", "-e", `${baseSha}:${rel}`])) continue;
      inputs.push({ path: rel, program, ac: c.ac ?? null, cmd: c.cmd });
    }
  }
  return inputs;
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
  // A workspace selector (`pnpm --filter web`, `npm -w web`, `nx run web:test`) runs in a package directory the
  // command does not spell out: a file anywhere in the worktree whose path ends with the token counts as present.
  let files = null;
  const anywhere = (rel) => {
    if (files === null) {
      const r = spawnSync("git", ["-C", wt, "ls-files", "-co", "--exclude-standard", "-z"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
      files = r.status === 0 ? r.stdout.split("\0").filter(Boolean) : [];
    }
    return files.some((f) => f === rel || f.endsWith(`/${rel}`));
  };
  const missing = [];
  for (const rel of named) {
    if (missing.includes(rel) || !isTest(rel)) continue;
    if (exists(rel) || dirs.some((d) => exists(`${d}/${rel}`)) || anywhere(rel)) continue;
    missing.push(rel);
  }
  return missing;
}

// The missing test files of a [new] test check that exited 0 (else []): exit 0 with files absent means the runner
// skipped them, so the pass says nothing about the change.
const NEW_TEST_KINDS = new Set(["behavioral_test", "regression_check"]);
export function newCheckMissingTests(wt, check, row, testGlobs = []) {
  if (row.behavior !== "new" || !NEW_TEST_KINDS.has(row.check_kind) || row.exit !== 0 || row.timed_out) return [];
  return missingNamedTests(wt, check.cmd, testGlobs);
}

export function changedFiles(wt, fromSha, toSha) {
  if (!fromSha || !toSha || fromSha === toSha) return [];
  return git(wt, ["diff", "--name-status", "--no-renames", `${fromSha}..${toSha}`]).out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [status, ...rest] = l.split("\t");
      return { status: status[0], path: rest.join("\t") };
    });
}

export function diffFacts(wt, diffBase, headSha, checks, testGlobs = []) {
  const changed = changedFiles(wt, diffBase, headSha);
  const inputs = checkInputs(wt, diffBase, checks);
  const touches = (file, input) => file === input || file.startsWith(`${input}/`);
  const check_inputs_modified = [];
  for (const inp of inputs)
    for (const f of changed)
      if (touches(f.path, inp.path) && f.status !== "A")
        check_inputs_modified.push({ path: f.path, status: f.status, ac: inp.ac, cmd: inp.cmd, is_program: inp.program && f.path === inp.path });
  const isTest = testPathMatcher(testGlobs);
  const tests = changed.filter((f) => isTest(f.path));
  return {
    diff_base: diffBase,
    changed_files: changed,
    check_inputs_modified,
    test_files_changed: {
      modified: tests.filter((f) => f.status === "M").map((f) => f.path),
      deleted: tests.filter((f) => f.status === "D").map((f) => f.path),
      added: tests.filter((f) => f.status === "A").map((f) => f.path),
    },
  };
}

// ---- red phase facts (deterministic; the server decides from them)

const shq = (v) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(v) ? v : `'${String(v).replace(/'/g, `'\\''`)}'`);

// A pin id as a whole token: P-3.1 is not found in P-3.10, P-3.1.2 or XP-3.1.
const pinRe = (id) => new RegExp(`(?<![\\w.-])${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-]|\\.\\d)`);

// Which of the given test files (as they are in the worktree) contain each pin id.
export function pinMatches(wt, files, pins) {
  const out = Object.fromEntries(pins.map((p) => [p, []]));
  for (const f of files) {
    let text;
    try {
      text = fs.readFileSync(path.join(wt, f), "utf8");
    } catch {
      continue;
    }
    for (const [i, line] of text.split("\n").entries())
      for (const p of pins) if (pinRe(p).test(line)) out[p].push({ file: f, line: i + 1 });
  }
  return out;
}

// Keep the existing file-list contract; locations are separate reviewer evidence.
export function pinsFound(wt, files, pins) {
  return Object.fromEntries(Object.entries(pinMatches(wt, files, pins)).map(([p, matches]) => [p, [...new Set(matches.map((m) => m.file))]]));
}

// The check a test-runner template gives for a set of test files ({files} -> the quoted paths).
export const runnerCheck = (template, files) => ({ ac: null, cmd: template.split("{files}").join(files.map(shq).join(" ")), red_runner: true });

// Parse a zero-context diff into line positions. Positions refer to the old or new
// side, never line text: duplicate assertions must not share provenance.
function diffLines(wt, from, to, file, side) {
  const lines = git(wt, ["diff", "--no-ext-diff", "--no-textconv", "-U0", "--no-renames", `${from}..${to}`, "--", file]).out.split("\n");
  const out = [];
  let old = 0, next = 0, inHunk = false;
  for (const line of lines) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h) { old = Number(h[1]); next = Number(h[2]); inHunk = true; continue; }
    if (!inHunk) continue;
    if (line.startsWith("-")) { if (side === "old") out.push({ line: old, text: line.slice(1) }); old++; }
    else if (line.startsWith("+")) { if (side === "new") out.push({ line: next, text: line.slice(1) }); next++; }
    else if (line.startsWith(" ")) { old++; next++; }
  }
  return out;
}

// Lines removed or rewritten in the red test files since the red commit, split by provenance. `frozen`: nonblank
// lines the cumulative red phase contributed (redBase..redSha); without provenance (legacy direct runner callers),
// conservatively every nonblank line of the file. `preexisting`: nonblank lines that were already in the file before
// the red phase (only with redBase). Those may be edited (a plan step can require it), but a red test can be weakened
// through them (a shared helper, fixture or setup block it calls), so they are reported for the attester, not failed.
export function redLineChanges(wt, redSha, files, headSha, redBase = null) {
  const frozen = [];
  const preexisting = [];
  if (redBase && !gitOk(wt, ["merge-base", "--is-ancestor", redBase, redSha]))
    throw new InfraError("--red-base must be an ancestor of --red-sha");
  const entry = (f, lines) => ({ path: f, status: "M", removed_count: lines.length, removed: lines.slice(0, 40).map((l) => l.slice(0, 300)) });
  for (const f of files) {
    if (!gitOk(wt, ["cat-file", "-e", `${headSha}:${f}`])) {
      frozen.push({ path: f, status: "D", removed_count: null, removed: [] });
      continue;
    }
    const protectedLines = redBase ? new Set(diffLines(wt, redBase, redSha, f, "new").filter((x) => x.text.trim()).map((x) => x.line)) : null;
    const removed = diffLines(wt, redSha, headSha, f, "old").filter((x) => x.text.trim());
    const red = removed.filter((x) => !protectedLines || protectedLines.has(x.line)).map((x) => x.text);
    const old = protectedLines ? removed.filter((x) => !protectedLines.has(x.line)).map((x) => x.text) : [];
    if (red.length) frozen.push(entry(f, red));
    if (old.length) preexisting.push(entry(f, old));
  }
  return { frozen, preexisting };
}

// The frozen part alone: what fails a green iteration (red-test-changed).
export function redTestsChanged(wt, redSha, files, headSha, redBase = null) {
  return redLineChanges(wt, redSha, files, headSha, redBase).frozen;
}

// RED-DISPUTE lines of the executor's final message: `RED-DISPUTE <pin>: <reason>` (list markers, quotes and
// backticks around it are tolerated; the last line for a pin wins).
export function redDisputes(text) {
  const out = new Map();
  for (const line of String(text ?? "").split("\n")) {
    const m = line.match(/^[\s>*`_~-]*RED-DISPUTE\s+[`*_]*([A-Za-z]+-\d[\w.]*)[`*_]*\s*:\s*(.+?)[`*_\s]*$/);
    if (m) out.set(m[1].toUpperCase().replace(/\.+$/, ""), m[2].trim().slice(0, 600));
  }
  return [...out].map(([pin, reason]) => ({ pin, reason }));
}

// A bounded, per-iteration sidecar survives a missing final message. Invalid entries
// are diagnostics, never permission to bypass a freeze. Final-message reasons win.
export function collectDisputes(file, finalMessage, pins) {
  const errors = [];
  const found = new Map();
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 65536) throw new Error("expected a regular file of at most 65536 bytes");
    const rows = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(rows) || rows.length > 64) throw new Error("expected an array of at most 64 disputes");
    for (const row of rows) {
      if (!row || typeof row.pin !== "string" || !pins.includes(row.pin) || typeof row.reason !== "string" || !row.reason.trim() || row.reason.length > 600) {
        errors.push("ignored sidecar entry: expected a known pin and a nonempty reason of at most 600 characters");
        continue;
      }
      found.set(row.pin, { pin: row.pin, reason: row.reason.trim(), source: "sidecar" });
    }
  } catch (err) {
    if (err.code !== "ENOENT") errors.push(`disputes.json: ${err.message}`);
  }
  for (const d of redDisputes(finalMessage)) found.set(d.pin, { ...d, source: "final_message" });
  return { disputes: [...found.values()], dispute_errors: errors };
}

function jsonFlag(flags, name, what) {
  if (flags[name] === undefined) return null;
  let v;
  try {
    v = JSON.parse(flags[name]);
  } catch (e) {
    throw new InfraError(`--${name}: ${e.message}`);
  }
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && x)) throw new InfraError(`--${name} needs a JSON array of ${what}`);
  return v;
}

function baselineSection(baseChecks) {
  const passing = baseChecks.filter((c) => c.exit === 0);
  const vacuous = passing.filter((c) => c.vacuous);
  const real = passing.filter((c) => !c.vacuous);
  const lines = ["", "## Baseline (measured by the harness before you started)"];
  if (!passing.length) lines.push("Every acceptance check fails on the starting code, so each one can prove your change.");
  if (real.length) {
    lines.push("These acceptance checks ALREADY PASS on the starting code, so they cannot prove your change. Add or extend a test that fails without your change and passes with it:");
    for (const c of real) lines.push(`- ${c.ac ?? "check"}: \`${c.cmd}\``);
  }
  if (vacuous.length) {
    // exit 0 only because the runner skipped files that do not exist yet: not a pass the change has to preserve
    lines.push("These acceptance checks passed on the starting code only because the test files they name do not exist yet, so the runner skipped them. Each one will fail until every named file exists, so create them:");
    for (const c of vacuous) lines.push(`- ${c.ac ?? "check"}: \`${c.cmd}\` (missing: ${c.missing_tests.join(", ")})`);
  }
  return `${lines.join("\n")}\n`;
}

// ---- lane iteration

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

// Companion argv; the prompt (the file's content) travels as the single last element.
// model/effort: the run's executor_model / executor_effort; omitted, the companion's own defaults.
// advisorModel: claude only (the run's executor_advisor_model); without it the companion turns the advisor off.
function companionArgs({ executor, lane, timeoutSec, hooksDir, mcpConfig, prompt, model, effort, advisorModel, disputesFile }) {
  const tuning = [...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : [])];
  if (lane === "claude") {
    const mcp = mcpConfig ? ["--mcp-config", mcpConfig, "--strict-mcp-config"] : [];
    return [executor, "task", "--full-access", ...tuning, ...(advisorModel ? ["--advisor-model", advisorModel] : []), ...mcp, "--timeout-sec", String(timeoutSec),
      "--disallowed-tools", CLAUDE_DENIED_TOOLS, prompt];
  }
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
    ...env("SPEC_RALPH_DISPUTES_FILE", disputesFile),
    ...env("GIT_CONFIG_COUNT", "1"), ...env("GIT_CONFIG_KEY_0", "core.hooksPath"), ...env("GIT_CONFIG_VALUE_0", hooksDir),
    ...mcp, prompt];
}

// Steps 2-3. Returns whether the worktree was created by this invocation.
function prepareWorktree({ repo, wt, branch, base, conflictBranch }) {
  git(repo, ["worktree", "prune"]);
  let fresh = false;
  if (!fs.existsSync(wt)) {
    git(repo, branchExists(repo, branch) ? ["worktree", "add", wt, branch] : ["worktree", "add", "-b", branch, wt, base]);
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

// Step 5. A merge in progress is always concluded, even when its tree equals HEAD.
function commitWork(wt, branch, iter) {
  if (git(wt, ["status", "--porcelain"]).out === "" && !mergeInProgress(wt)) return false;
  git(wt, ["add", "-A", "--", ".", ...ADD_EXCLUDES]);
  if (!mergeInProgress(wt) && gitOk(wt, ["diff", "--cached", "--quiet"])) return false; // only excluded caches changed
  git(wt, [...AS_SPEC_RALPH, "commit", "--no-verify", "-m", `spec-ralph ${branch} iter ${iter}`]);
  return true;
}

async function laneIter(flags, outDir, partial) {
  const override = process.env.SPEC_RALPH_EXECUTOR_CMD;
  required(flags, ["repo", "worktree", "branch", "base", "prompt-file", "checks-file", "iter", "path-env", "hooks-dir",
    ...(override ? [] : ["executor", "executor-lane"])]);
  if (!/^[1-9]\d*$/.test(flags.iter)) throw new InfraError("--iter needs a positive integer");
  const iter = (partial.iter = Number(flags.iter));
  const lane = flags["executor-lane"];
  if (!override && lane !== "claude" && lane !== "codex") throw new InfraError("--executor-lane must be claude or codex");
  if (flags.port !== undefined && !/^\d+$/.test(flags.port)) throw new InfraError("--port needs a port number");
  const checkTimeout = seconds(flags, "check-timeout-sec", 600);
  const execTimeout = seconds(flags, "executor-timeout-sec", 1800);
  const setupTimeout = seconds(flags, "setup-timeout-sec", 900);
  const abs = (k) => flags[k] && path.resolve(flags[k]);
  const [repo, wt, promptFile, hooksDir, executor, qaDir, mcpConfig] =
    ["repo", "worktree", "prompt-file", "hooks-dir", "executor", "qa-dir", "qa-mcp-config"].map(abs);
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
  const phase = flags.phase ?? "green";
  if (phase !== "red" && phase !== "green") throw new InfraError("--phase must be red or green");
  const pins = jsonFlag(flags, "pins", "pin ids") ?? [];
  const testRunner = flags["test-runner"];
  if (testRunner !== undefined && !testRunner.includes("{files}")) throw new InfraError("--test-runner needs a command containing {files}");
  const redSha = flags["red-sha"];
  const redFiles = jsonFlag(flags, "red-files", "test file paths") ?? [];
  if (phase === "red" && redSha) throw new InfraError("--red-sha belongs to a green iteration, not to --phase red");
  const setup = readSetup(flags["setup-file"]);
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

  // a writer orphaned by a killed earlier run must not keep editing the worktree we are about to reset
  await stopRecorded(childPidfile);
  fs.rmSync(childPidfile, { force: true });

  const fresh = prepareWorktree({ repo, wt, branch, base, conflictBranch });
  const base_sha = (partial.base_sha = headSha(wt));

  const setupResults = (partial.setup = []);
  if (fresh || iter === 1) {
    for (const [k, cmd] of setup.entries()) {
      const log = path.join(outDir, `setup-${k + 1}.log`);
      setupResults.push({ cmd, ...(await runCheck(cmd, { cwd: wt, pathEnv, extraEnv: checkEnv, timeoutSec: setupTimeout, log })) });
    }
  }

  if (setupResults.some((r) => r.exit !== 0 || r.timed_out)) throw new InfraError("environment setup failed; baseline and executor were not run");
  const environment = environmentReceipt(wt, pathEnv, setup);
  // Baseline: the lane's checks on the code as it was before the executor touched it. A check that
  // already passes here cannot prove the change; the executor is told so in its prompt.
  let base_checks = null;
  if (flags.baseline === "1") {
    base_checks = [];
    for (const [k, c] of checks.entries()) {
      const log = path.join(outDir, `base-check-${k + 1}.log`);
      const r = await runCheck(c.cmd, { cwd: wt, pathEnv, extraEnv: checkEnv, timeoutSec: checkTimeout, log });
      const row = { ...applyDelta(c, checkResult(c, r, { revision: base_sha, cwd: wt, environment })), failure_evidence: failureEvidence(log), setup_succeeded: true };
      // a [new] test check that exits 0 while files it names are absent passed because the runner skipped them
      const missing = newCheckMissingTests(wt, c, row, testGlobs);
      if (missing.length) {
        row.vacuous = `${missing.length} named test file(s) absent at base, so the runner skipped them: ${missing.join(", ")}`;
        row.missing_tests = missing;
      }
      base_checks.push(row);
    }
    partial.base_checks = base_checks;
    prompt += baselineSection(base_checks);
  }
  // the executor reads the prompt plus the harness's Baseline section; without one the file is used as given
  let effectivePrompt = promptFile;
  if (base_checks) {
    effectivePrompt = path.join(outDir, "prompt.effective.md");
    fs.writeFileSync(effectivePrompt, prompt);
  }

  const disputesFile = path.join(outDir, "disputes.json");
  fs.rmSync(disputesFile, { force: true }); // re-dispatch must not reuse an earlier executor's dispute
  const env = {
    ...process.env,
    ...qaEnv,
    SPEC_RALPH_DISPUTES_FILE: disputesFile,
    PATH: pathEnv,
    PYTHONDONTWRITEBYTECODE: "1",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.hooksPath",
    GIT_CONFIG_VALUE_0: hooksDir,
    SPEC_RALPH_CHILD_PIDFILE: childPidfile,
  };
  if (override)
    Object.assign(env, {
      SPEC_RALPH_PROMPT_FILE: effectivePrompt,
      SPEC_RALPH_ITER: String(iter),
      ...(mcpConfig && { SPEC_RALPH_QA_MCP_CONFIG: mcpConfig }),
    });
  const [cmd, args] = override
    ? ["/bin/sh", ["-c", override]]
    : [process.execPath, companionArgs({ executor, lane, timeoutSec: execTimeout, hooksDir, mcpConfig, prompt,
        model: flags["executor-model"], effort: flags["executor-effort"], advisorModel: flags["executor-advisor-model"], disputesFile })];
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

  const committed = commitWork(wt, branch, iter);
  const head_sha = headSha(wt);
  const diffBase = flags["diff-base"] || base_sha;
  const facts = diffFacts(wt, diffBase, head_sha, checks, testGlobs);
  // Red phase: the test files this lane wrote are what a test-runner check runs and where the pin ids must be.
  const redTestFiles = [...facts.test_files_changed.added, ...facts.test_files_changed.modified];
  const toRun = phase === "red" && testRunner && redTestFiles.length ? [...checks, runnerCheck(testRunner, redTestFiles)] : checks;
  const results = [];
  for (const [k, c] of toRun.entries()) {
    const log = path.join(outDir, `check-${k + 1}.log`);
    const row = applyDelta(c, checkResult(c, await runCheck(c.cmd, { cwd: wt, pathEnv, extraEnv: checkEnv, timeoutSec: checkTimeout, log }), { revision: head_sha, cwd: wt, environment: environmentReceipt(wt, pathEnv, setup) }));
    // red: a failing check counts only when it ran the tests and one failed (check-delta.mjs lists the non-run cases);
    // green after red: a check that passes without running a test is marked, the server does not take it as a pass
    const nonRun = phase === "green" ? row.non_run ?? (redSha && !c.check_kind ? passedWithoutRunning(row) : null) : null;
    // green: a [new] test check that exits 0 while a file it names is still absent ran nothing for that file
    const missing = phase === "green" && !nonRun ? newCheckMissingTests(wt, c, row, testGlobs) : [];
    if (missing.length) {
      const reason = `named test file(s) missing after the iteration: ${missing.join(", ")}`;
      results.push({ ...row, non_run: reason, missing_tests: missing, acceptance_valid: false, acceptance_reason: `exits without running a test: ${reason}` });
      continue;
    }
    results.push(phase === "red" ? { ...row, ...redValidity(row) } : nonRun ? { ...row, non_run: nonRun } : row);
  }
  let redFacts = {};
  if (phase === "red") redFacts = { pins_found: pinsFound(wt, redTestFiles, pins), pin_matches: pinMatches(wt, redTestFiles, pins) };
  else if (redSha) {
    if (!gitOk(wt, ["cat-file", "-e", `${redSha}^{commit}`])) throw new InfraError(`--red-sha ${redSha} is not a commit in ${wt}`);
    let finalMessage = "";
    try {
      finalMessage = fs.readFileSync(path.join(outDir, "executor.out"), "utf8");
    } catch {}
    const changes = redLineChanges(wt, redSha, redFiles, head_sha, flags["red-base"]);
    redFacts = { red_sha: redSha, red_tests_changed: changes.frozen, red_preexisting_changed: changes.preexisting, ...collectDisputes(disputesFile, finalMessage, pins) };
  }
  return {
    iter,
    phase,
    executor_started_at: executorStartedAt,
    executor_finished_at: executorFinishedAt,
    executor_exit: run.exit,
    executor_timed_out: run.timed_out || run.exit === 124,
    committed,
    base_sha,
    head_sha,
    setup: setupResults,
    ...(base_checks && { base_checks }),
    checks: results,
    // a check generated from a baselined Verification command (delta_of + baseline_sigs) also passes when only baseline failures remain
    all_passed: results.every(checkPassed),
    ...facts,
    ...redFacts,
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
    body: laneIter,
    onStop: (outDir) => stopRecorded(path.join(outDir, "child.pid")),
  });
