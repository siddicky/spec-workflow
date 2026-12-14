// What the companions (claude, codex, grok, muse, agy) share: the review target (git scope, base-ref validation),
// per-repo session state, and running the CLI as a supervised child (its own process group, killed as a group on
// timeout, idle or an external signal; SPEC_RALPH_CHILD_PIDFILE written for the build supervisor). A timed-out run
// exits 124 (TIMEOUT_EXIT). Each companion keeps its own argv, read-only flags and answer parsing.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { idleHeartbeat } from "./idle-heartbeat.mjs";
import { PROC_TAG_ENV, writeTagFile, stopTree } from "./process-tree.mjs";
import { companionProviderConfig } from "../../server/model-config.mjs";

export function loadCompanionDefaults(provider, env = process.env) {
  return companionProviderConfig(provider, env);
}

export const TIMEOUT_EXIT = 124;
export const KILL_GRACE_MS = 5000;

export function git(args) {
  const r = spawnSync("git", args, { cwd: process.cwd(), encoding: "utf8" });
  return {
    ok: r.status === 0,
    stdout: (r.stdout || "").trim(),
    stderr: [r.stderr, r.error?.message].filter(Boolean).join(" ").trim(),
  };
}

export function repoKey() {
  const r = git(["rev-parse", "--show-toplevel"]);
  return r.ok && r.stdout ? r.stdout : process.cwd();
}

function workingTreeStatus(die) {
  const s = git(["status", "--porcelain", "--untracked-files=all"]);
  if (!s.ok) die(`git status failed: ${s.stderr}`);
  return s.stdout;
}

export function defaultBase() {
  const head = git(["rev-parse", "--verify", "--quiet", "HEAD"]);
  for (const cand of ["origin/main", "origin/master", "main", "master"]) {
    const v = git(["rev-parse", "--verify", "--quiet", `${cand}`]);
    if (v.ok && v.stdout && !(head.ok && head.stdout === v.stdout)) return cand;
  }
  return null;
}

export function validateBase(base, die) {
  // `^{commit}` rejects non-commit objects (tag/blob shas resolve otherwise).
  if (!git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]).ok) die(`base ref not found: ${base}`);
  const shortstat = git(["diff", "--shortstat", `${base}...HEAD`]);
  if (!shortstat.ok) die(`git diff failed vs ${base}: ${shortstat.stderr}`);
  if (!shortstat.stdout) die(`nothing to review: HEAD has no differences vs ${base}`);
}

export function resolveReviewTarget(opts, die) {
  const inside = git(["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok) die(inside.stderr ? `git failed: ${inside.stderr}` : "not a git repository — review scopes require git");
  if (inside.stdout !== "true") die("not a git repository — review scopes require git");
  const scope = opts.scope || "auto";
  if (scope === "branch") {
    const base = opts.base || defaultBase();
    if (!base) die("no base ref for branch review — pass --base <ref>");
    validateBase(base, die);
    return { kind: "branch", base };
  }
  if (scope === "working-tree") {
    const dirty = workingTreeStatus(die).length > 0;
    if (!dirty) die("working tree is clean — nothing to review");
    return { kind: "working-tree" };
  }
  // auto: an explicit --base means the branch diff even when the working tree is dirty
  if (opts.base) {
    validateBase(opts.base, die);
    return { kind: "branch", base: opts.base };
  }
  const dirty = workingTreeStatus(die).length > 0;
  if (dirty) return { kind: "working-tree" };
  const base = defaultBase();
  if (!base) die("nothing to review: working tree is clean and no base ref was found (pass --base <ref>)");
  const shortstat = git(["diff", "--shortstat", `${base}...HEAD`]);
  if (!shortstat.ok) die(`git diff failed vs ${base}: ${shortstat.stderr}`);
  if (!shortstat.stdout) die(`nothing to review: working tree is clean and HEAD has no differences vs ${base}`);
  return { kind: "branch", base };
}

// The last session per repo (--resume-last), one file per repo, written atomically.
export function sessionState(stateDir) {
  const fileFor = (repo) => path.join(stateDir, "sessions", `${crypto.createHash("sha256").update(repo).digest("hex").slice(0, 16)}.json`);
  return {
    read(repo) {
      try {
        return JSON.parse(fs.readFileSync(fileFor(repo), "utf8")).lastSessionId ?? null;
      } catch {
        return null;
      }
    },
    write(repo, sessionId, run) {
      const file = fileFor(repo);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
      fs.writeFileSync(tmp, JSON.stringify({ repo, lastSessionId: sessionId, lastRun: run }, null, 2));
      fs.renameSync(tmp, file);
    },
  };
}

// "<pid> <pgid> <lstart>" for the build supervisor (bin/lane-iter.mjs), when it asked for one.
export function writeChildPidfile(child) {
  const file = process.env.SPEC_RALPH_CHILD_PIDFILE;
  if (!file || !child.pid) return;
  try {
    const ps = spawnSync("ps", ["-o", "lstart=", "-p", String(child.pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
    fs.writeFileSync(file, `${child.pid} ${child.pid} ${(ps.stdout || "").trim()}\n`);
    if (process.env[PROC_TAG_ENV]) writeTagFile(file, process.env[PROC_TAG_ENV]);
  } catch {
    // best-effort: the supervisor falls back to the companion's own group
  }
}

// Supervise a child spawned with `detached: true` (it leads its own process group). Timeout, idle timeout, an
// external SIGINT/SIGTERM/SIGHUP, or normal exit all reap the whole group, escaped setsid/setpgid descendants,
// and tagged orphans. Resolves {code, signal, stdout, stderr, timedOut}.
export function superviseChild(child, { timeoutSec, idleSec = 0, label, onStdout, onClose, graceMs = KILL_GRACE_MS }) {
  return new Promise((resolve, reject) => {
    writeChildPidfile(child);
    const tag = process.env[PROC_TAG_ENV] || null;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let stopPromise = null;
    let pipeReapTimer = null;
    const stop = (isTimeout) => {
      if (isTimeout) timedOut = true;
      if (!stopPromise) {
        stopPromise = stopTree({ pid: child.pid, pgid: child.pid, tag, graceMs }).finally(() => {
          // a grandchild that inherited the pipes would otherwise hold 'close' open
          child.stdout?.destroy();
          child.stderr?.destroy();
        });
      }
    };
    const timer = setTimeout(() => stop(true), timeoutSec * 1000);
    const idle = idleHeartbeat(idleSec, label, () => stop(true));
    idle.arm();
    const handlers = ["SIGINT", "SIGTERM", "SIGHUP"].map((sig) => {
      const h = () => stop(false);
      process.on(sig, h);
      return [sig, h];
    });
    const clear = () => {
      clearTimeout(timer);
      idle.clear();
      if (pipeReapTimer) clearTimeout(pipeReapTimer);
      for (const [sig, h] of handlers) process.removeListener(sig, h);
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      stdout += d;
      idle.arm();
      onStdout?.(d);
    });
    child.stderr.on("data", (d) => {
      stderr += d;
      idle.arm();
    });
    child.on("error", (err) => {
      clear();
      onClose?.();
      reject(err);
    });
    // If the direct child exits normally while a descendant still holds stdout/stderr open, reap it so 'close' fires.
    child.on("exit", () => {
      if (!stopPromise && !pipeReapTimer) {
        pipeReapTimer = setTimeout(() => stop(false), 500);
      }
    });
    child.on("close", async (code, signal) => {
      clear();
      try {
        if (stopPromise) await stopPromise;
        else if (child.pid) await stopTree({ pid: null, pgid: child.pid, tag, graceMs });
      } catch {}
      onClose?.();
      resolve({ code, signal, stdout, stderr, timedOut });
    });
  });
}

export function checkApprovedSettings(model, effort, die) {
  const approvedModel = process.env.SPEC_APPROVED_MODEL;
  const approvedEffort = process.env.SPEC_APPROVED_EFFORT;
  if (approvedModel !== undefined && model !== approvedModel)
    die(`model mismatch: approved ${approvedModel}, resolved ${model}`);
  if (approvedEffort !== undefined && effort !== approvedEffort)
    die(`effort mismatch: approved ${approvedEffort}, resolved ${effort ?? "default"}`);
}
