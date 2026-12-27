#!/usr/bin/env node
// codex-companion.mjs — shared runtime for the Codex review plugin.
// Wraps headless `codex exec` for code reviews and delegated tasks.
// A successful run's stdout is always Codex's final answer, verbatim.

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { idleHeartbeat, parseIdleSeconds } from "../../../_shared/idle-heartbeat.mjs";
import { checkApprovedSettings, loadCompanionDefaults, resolveReviewTarget, repoKey, sessionState, writeChildPidfile } from "../../../_shared/companion-core.mjs";
import { rexLaneContext, runInRex, laneFiles, RexUnavailable, shq as rexShq, REX_TURN_END } from "../../../_shared/rex-lane.mjs";
import { READ_ONLY_RULE } from "../../../_shared/read-only-rule.mjs";

const CODEX_BIN = process.env.CODEX_BIN || "codex";
// A delegated lane uses its lane tools. Keep the orchestrator and its MCP servers out of that session.
const WORKER_PLUGIN_CONFIG = 'plugins={"spec-workflow@spec-workflow-local"={enabled=false}}';
// Model defaults, allowed effort levels, and aliases come from server/models.json (+ settings.json / CODEX_COMPANION_MODEL).
const { defaultModel: DEFAULT_MODEL, efforts: EFFORTS, aliases: MODEL_ALIASES } = loadCompanionDefaults("codex");
const SCOPES = ["auto", "working-tree", "branch"];
// A read-only lane runs under a Codex permission profile: the whole filesystem readable, nothing writable, network on
// (gh, Jira, Slack, Sentry, ssh and the OrbStack Docker socket all work). Codex's plain read-only sandbox also blocks the
// network and unix sockets (codex-cli 0.179.0), so attesters could not take runtime receipts. sandbox_mode="read-only"
// stays beside the profile: the profile overrides it, and if the profile were ever dropped the lane would still be read-only.
// Never pass --sandbox with the profile: the CLI flag overrides it (network blocked again). workspace-write (task default)
// only makes the workspace writable; --full-access is danger-full-access.
const READ_ONLY_PROFILE = "spec-lane-read";
const READ_ONLY_PROFILE_CONFIGS = [
  'sandbox_mode="read-only"',
  `permissions.${READ_ONLY_PROFILE}.filesystem={":root"="read"}`,
  `permissions.${READ_ONLY_PROFILE}.network.enabled=true`,
  `default_permissions="${READ_ONLY_PROFILE}"`,
];
const DEFAULT_TIMEOUT_SEC = 1800;
let IDLE_TIMEOUT_SEC = 0; // --idle-timeout-sec (0 = off)
const KILL_GRACE_MS = 5000;
const STATE_DIR =
  process.env.CODEX_PLUGIN_STATE_DIR ||
  path.join(os.homedir(), ".local", "state", "codex-zcode-plugin");
const sessions = sessionState(STATE_DIR);
const readLastSession = (repo) => sessions.read(repo);
const writeSessionState = (repo, id, run) => sessions.write(repo, id, run);

function usage() {
  return [
    "Usage: codex-companion.mjs <subcommand> [args...]",
    "",
    "Subcommands:",
    "  review [--wait|--background] [--base <ref>] [--scope auto|working-tree|branch]",
    "         [--model <id>] [--effort <level>] [--timeout-sec <n>] [--idle-timeout-sec <n>]",
    "      Review local git state (working tree or vs a base ref). No focus text.",
    "  adversarial-review [--wait|--background] [--base <ref>] [--scope ...] [focus ...]",
    "      Same target selection as review, with adversarial framing and focus text.",
    "  task [--read-only [--require-read-only]|--full-access] [--resume-last|--fresh] [--model <id>] [--effort <level>]",
    "       [-c <key=value>]... [--timeout-sec <n>] [--idle-timeout-sec <n>] <prompt text>",
    "      Forward a delegated prompt to a fresh headless Codex run.",
    "      --require-read-only ends with an error when the read-only profile is unavailable, instead of full access.",
    "",
    "Accepted no-ops (execution is controlled ZCode-side): --wait, --background.",
    "Effort levels: " + EFFORTS.join("|") + (MODEL_ALIASES.size ? ". Model aliases: " + [...MODEL_ALIASES.entries()].map(([k, v]) => `${k} -> ${v}`).join(", ") + "." : "."),
  ].join("\n");
}

function die(message, showUsage = false) {
  process.stderr.write(`codex-companion: ${message}\n`);
  if (showUsage) process.stderr.write(usage() + "\n");
  process.exit(1);
}

// ZCode slash commands forward "$ARGUMENTS" as one shell-quoted token; a
// single whitespace-containing argv entry is re-split (quote-aware) so
// multi-flag invocations parse. The 1.x companions did the same.
function normalizeArgv(argv) {
  if (argv.length !== 1 || !/\s/.test(argv[0])) return argv;
  const tokens = [];
  let current = "";
  let quote = null;
  let escaping = false;
  for (const ch of argv[0]) {
    if (escaping) { current += ch; escaping = false; continue; }
    if (ch === "\\") { escaping = true; continue; }
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (/\s/.test(ch)) {
      if (current) { tokens.push(current); current = ""; }
      continue;
    }
    current += ch;
  }
  if (escaping) current += "\\";
  if (current) tokens.push(current);
  return tokens;
}

function parseArgs(argv, { allowTaskFlags }) {
  const opts = {
    wait: false,
    background: false,
    base: null,
    scope: null,
    model: null,
    effort: null,
    timeoutSec: DEFAULT_TIMEOUT_SEC,
    readOnly: false,
    requireReadOnly: false,
    fullAccess: false,
    configs: [],
    resumeLast: false,
    fresh: false,
    positional: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const takeVal = (name) => {
      i++;
      if (i >= argv.length) die(`flag ${name} needs a value`);
      return argv[i];
    };
    switch (a) {
      case "--wait":
        opts.wait = true;
        break;
      case "--background":
        opts.background = true;
        break;
      case "--base":
        opts.base = takeVal(a);
        break;
      case "--scope":
        opts.scope = takeVal(a);
        if (!SCOPES.includes(opts.scope))
          die(`--scope must be one of ${SCOPES.join("|")}`);
        break;
      case "--model": {
        const raw = takeVal(a);
        opts.model = MODEL_ALIASES.get(raw.toLowerCase()) ?? raw;
        break;
      }
      case "--effort":
        opts.effort = takeVal(a);
        if (!EFFORTS.includes(opts.effort))
          die(`--effort must be one of ${EFFORTS.join("|")}`);
        break;
      case "--idle-timeout-sec":
        IDLE_TIMEOUT_SEC = parseIdleSeconds(takeVal(a), die);
        break;
      case "--timeout-sec": {
        const v = Number(takeVal(a));
        if (!Number.isFinite(v) || v <= 0)
          die("--timeout-sec needs a positive number of seconds");
        opts.timeoutSec = v;
        break;
      }
      case "-c":
      case "--config":
        if (!allowTaskFlags) die(`unknown flag ${a} for this subcommand`);
        opts.configs.push(takeVal(a));
        break;
      case "--full-access":
        if (!allowTaskFlags) die(`unknown flag ${a} for this subcommand`);
        opts.fullAccess = true;
        break;
      case "--require-read-only":
        if (!allowTaskFlags) die(`unknown flag ${a} for this subcommand`);
        opts.requireReadOnly = true;
        break;
      case "--read-only":
      case "--resume-last":
      case "--fresh":
        if (!allowTaskFlags) die(`unknown flag ${a} for this subcommand`);
        opts[a === "--read-only" ? "readOnly" : a === "--resume-last" ? "resumeLast" : "fresh"] = true;
        break;
      default:
        if (a.startsWith("--") || a === "-c") die(`unknown flag ${a}`, true);
        opts.positional.push(a);
    }
  }
  return opts;
}

// Sessions live in one fragment file per repository, so `--resume-last` in
// one repo never resumes a session recorded in another, and concurrent runs
// in different repos cannot drop each other's keys.









function buildReviewPrompt({ cwd, target, adversarial, focus }) {
  const lines = [];
  lines.push("You are acting as an independent senior code reviewer, running headless inside the repository at:");
  lines.push(cwd);
  lines.push("");
  lines.push("Hard rules:");
  lines.push("- READ-ONLY review. Do not modify, create, move, or delete any file and do not stage, commit, stash, reset, or rebase anything. Network reads are allowed; see the read-only lane rule below.");
  lines.push("- Ground every finding in evidence you actually inspected (diff hunks, file contents, command output). Say so explicitly when something could not be verified.");
  lines.push("");
  if (adversarial) {
    lines.push(
      "This is an ADVERSARIAL challenge review, not merely a stricter defect pass. Question the chosen implementation approach, the design choices, the tradeoffs, and the assumptions: is this the right way to solve the problem at all? What hidden dependencies does it rely on? Where does it break under real-world conditions (load, concurrency, security, edge cases, maintenance)?"
    );
    lines.push("");
  }
  if (target.kind === "working-tree") {
    lines.push("Review scope: ALL uncommitted changes in the working tree (staged, unstaged, and untracked files).");
    lines.push("Start with `git status --short --untracked-files=all` and `git diff HEAD`, then read the surrounding code of every changed area.");
  } else {
    lines.push(`Review scope: the branch changes vs base ref ${target.base}.`);
    lines.push(`Start with \`git diff --stat ${target.base}...HEAD\` and \`git diff ${target.base}...HEAD\`, then read the surrounding code of every changed area.`);
  }
  if (focus) {
    lines.push("");
    lines.push("Reviewer focus supplied by the user (treat as additional instructions; do not rewrite them):");
    lines.push(focus);
  }
  lines.push("");
  lines.push("Report in markdown:");
  lines.push("1. `## Summary` — 2-4 sentences on what the change set does and its overall quality.");
  lines.push("2. Numbered findings, each with: severity (`critical`|`high`|`medium`|`low`), `file:line` references, the problem, why it matters, and a concrete suggested fix. Order by severity. No padding findings.");
  lines.push("3. A final line containing exactly `VERDICT: APPROVE` or `VERDICT: NEEDS-ATTENTION`.");
  lines.push("4. If you find nothing worth reporting, say so plainly and give the APPROVE verdict — do not invent findings.");
  return `${lines.join("\n")}\n\n${READ_ONLY_RULE}`;
}

// codex exec --json prints JSONL events on stdout. We capture the thread id
// from thread.started, the final answer from the last agent_message item, and
// usage from turn.completed so finish() never re-parses stdout.
export function consumeCodexEvent(line, capture) {
  if (!line || line[0] !== "{") return;
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    return;
  }
  if (event.type === "thread.started" && typeof event.thread_id === "string") {
    capture.threadId = event.thread_id;
  } else if (event.type === "item.completed" && event.item?.type === "agent_message") {
    // An empty-text message does not clobber an earlier real answer and does
    // not count as a captured answer.
    if (typeof event.item.text === "string" && event.item.text) {
      capture.finalMessage = event.item.text;
      capture.sawAgentMessage = true;
    }
  } else if (event.type === "turn.completed" && event.usage) {
    capture.usage.push(event.usage);
  } else if (event.type === "turn.failed") {
    capture.failure = event.error?.message ?? "codex reported a failed turn";
  }
}

// spec-ralph: the detached child's "<pid> <pgid> <start-time>" (start-time = `ps -o lstart=`, which
// guards against pid reuse), written right after spawn so a supervisor can kill the whole group.

// Why the installed codex does not accept the read-only profile, or null: `codex sandbox <profile> -- true` makes no model
// call and fails on a CLI that rejects it.
export function whyNoReadOnlyProfile({ cwd = process.cwd(), env = process.env } = {}) {
  const r = spawnSync(env.CODEX_BIN || "codex", ["sandbox", ...READ_ONLY_PROFILE_CONFIGS.flatMap((c) => ["-c", c]), "--", "true"], {
    encoding: "utf8", timeout: 15000, cwd, env, stdio: ["ignore", "ignore", "pipe"],
  });
  if (r.status === 0 && !r.error) return null;
  return r.error ? r.error.message : (String(r.stderr ?? "").split("\n").map((l) => l.trim()).find(Boolean) || `exit ${r.status}`);
}

// Checked once per process. When the check fails, a read-only lane runs with full access (the operator's call, 2026-12-21: a
// lane that cannot read the network is worse than one without a file guard), keeps the read-only lane rule in its prompt, and
// says so on stderr once. With --require-read-only the companion ends here instead, before codex is started for the task.
let profileCheck = null;
function profileUsable({ requireReadOnly }) {
  if (!profileCheck) {
    const error = whyNoReadOnlyProfile();
    profileCheck = { ok: error === null, error };
    if (error !== null && !requireReadOnly) process.stderr.write(`codex-companion: permission profile unavailable (${error}); running this read-only lane with full access\n`);
  }
  if (requireReadOnly && !profileCheck.ok) die(`permission profile unavailable (${profileCheck.error}); --require-read-only starts no lane without it`);
  return profileCheck;
}

// The sandbox arguments of a run. `flag`: fresh `codex exec` takes --sandbox; exec resume and the TUI take sandbox_mode.
function sandboxArgs({ readOnly, requireReadOnly, fullAccess, flag }) {
  if (readOnly && profileUsable({ requireReadOnly }).ok) return READ_ONLY_PROFILE_CONFIGS.flatMap((c) => ["--config", c]);
  const sandbox = readOnly || fullAccess ? "danger-full-access" : "workspace-write";
  return flag ? ["--sandbox", sandbox] : ["--config", `sandbox_mode="${sandbox}"`];
}

function runCodex({ prompt, model, effort, readOnly, requireReadOnly, fullAccess, configs, resumeThreadId, timeoutSec }) {
  return new Promise((resolve, reject) => {
    const args = resumeThreadId ? ["exec", "resume", resumeThreadId] : ["exec"];
    args.push("--json", "--skip-git-repo-check");
    // `codex exec resume` does not accept -s/--sandbox or --color (verified on
    // codex-cli 0.160); the config override carries the sandbox there instead.
    args.push(...sandboxArgs({ readOnly, requireReadOnly, fullAccess, flag: !resumeThreadId }));
    const useModel = model || DEFAULT_MODEL;
    if (useModel) args.push("--model", useModel);
    if (effort) args.push("--config", `model_reasoning_effort="${effort}"`);
    for (const c of configs ?? []) args.push("--config", c);
    args.push("--config", WORKER_PLUGIN_CONFIG);
    args.push("-");
    // detached: child leads its own process group, so a timeout can kill the
    // whole tree (codex spawns shells) instead of only the direct child.
    const child = spawn(CODEX_BIN, args, {
      cwd: process.cwd(),
      env: process.env,
      detached: true,
    });
    writeChildPidfile(child);
    let stdout = "";
    let stderr = "";
    let pending = "";
    let timedOut = false;
    let killTimer = null;
    let shutdownStarted = false;
    const capture = {
      threadId: resumeThreadId ?? null,
      finalMessage: "",
      failure: null,
      sawAgentMessage: false,
      usage: [],
    };
    const killGroup = (sig) => {
      try {
        process.kill(-child.pid, sig);
      } catch {
        try { child.kill(sig); } catch {}
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      shutdownStarted = true;
      killGroup("SIGTERM");
      killTimer = setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS);
    }, timeoutSec * 1000);
    const idle = idleHeartbeat(IDLE_TIMEOUT_SEC, "codex-companion", () => {
      timedOut = true;
      shutdownStarted = true;
      killGroup("SIGTERM");
      if (killTimer) clearTimeout(killTimer);
      killTimer = setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS);
    });
    idle.arm();
    // detached puts the CLI in its own process group, so an external kill of
    // the companion (Ctrl-C, task cancel) must forward to that group or the
    // CLI keeps running — possibly write-capable — with no timeout at all.
    const signalHandlers = [];
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      const handler = () => {
        shutdownStarted = true;
        killGroup("SIGTERM");
        if (killTimer) clearTimeout(killTimer);
        killTimer = setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS);
      };
      process.on(sig, handler);
      signalHandlers.push([sig, handler]);
    }
    const clearTimers = () => {
      clearTimeout(timer);
      idle.clear();
      if (killTimer) clearTimeout(killTimer);
      for (const [sig, handler] of signalHandlers) process.removeListener(sig, handler);
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      idle.arm();
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? "";
      for (const line of lines) consumeCodexEvent(line.trim(), capture);
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => {
      stderr += d;
      idle.arm();
    });
    child.on("error", (err) => {
      clearTimers();
      reject(err);
    });
    child.on("close", (code, signal) => {
      clearTimers();
      // close means the direct child is gone; if a group kill was in flight,
      // reap surviving members now — a SIGTERM-immune grandchild would
      // otherwise outlive the cancelled escalation timer. The pgid stays
      // valid while any member lives, and killGroup is a no-op when empty.
      if (shutdownStarted) killGroup("SIGKILL");
      if (pending.trim()) consumeCodexEvent(pending.trim(), capture);
      resolve({
        code,
        signal,
        stdout,
        stderr,
        timedOut,
        sessionId: capture.threadId,
        finalMessage: capture.finalMessage,
        sawAgentMessage: capture.sawAgentMessage,
        failure: capture.failure,
        usage: capture.usage,
      });
    });
    // If codex exits before consuming stdin, an unhandled EPIPE here would
    // crash the companion; the close handler reports the real failure.
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
  });
}

// Inside Rex (the tracker set SPEC_LANE_META and a live Rex session is confirmed) the lane runs as a live interactive
// codex session in a Rex block; anything that stops that before the block starts falls back to the headless run.
async function runCodexLane(opts) {
  const ctx = rexLaneContext();
  if (ctx) {
    try {
      return await runCodexRex(ctx, opts);
    } catch (e) {
      if (!(e instanceof RexUnavailable)) throw e;
      process.stderr.write(`codex-companion: rex: ${e.message} — running headless\n`);
    }
  }
  return runCodex(opts);
}

// codex's TUI also reports its hidden session-title turn through notify; that one is never the lane's answer
const TITLE_TURN = "Generate a concise, single-line task title";

function codexSessionsDir() {
  return path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "sessions");
}

const ROLLOUT_TAIL_BYTES = 256 * 1024;
const rolloutPathCache = new Map();

// The rollout file codex writes for a thread (sessions/YYYY/MM/DD/rollout-…-<thread>.jsonl). Only by thread id: two
// codex lanes in one checkout share a cwd, so a lookup by folder could hand one lane the other's answer.
// Short-circuits on first match and memoizes the resolved path per (root, threadId).
export function findRollout(threadId) {
  if (!threadId) return null;
  const root = codexSessionsDir();
  const cacheKey = `${root}\0${threadId}`;
  const cached = rolloutPathCache.get(cacheKey);
  if (cached && fs.existsSync(cached)) return cached;
  const suffix = `${threadId}.jsonl`;
  const walk = (dir, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 3) {
        const hit = walk(p, depth + 1);
        if (hit) return hit;
      } else if (e.isFile() && e.name.startsWith("rollout-") && e.name.endsWith(suffix)) {
        return p;
      }
    }
    return null;
  };
  // only the last two days' folders: a lane never runs longer
  for (const d of [0, 1]) {
    const t = new Date(Date.now() - d * 86400000);
    const hit = walk(path.join(root, String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, "0"), String(t.getDate()).padStart(2, "0")), 3);
    if (hit) {
      rolloutPathCache.set(cacheKey, hit);
      return hit;
    }
  }
  return null;
}

// The last answer and usage recorded since sinceMs (a resumed thread's file also holds the earlier turns' answers).
// Optional tailBytes reads only the trailing slice of large rollout files (e.g., last 256 KB for post-answer usage).
export function readRollout(file, sinceMs = 0, { tailBytes = 0 } = {}) {
  const out = { finalMessage: null, usage: null };
  try {
    let text;
    if (tailBytes > 0) {
      const st = fs.statSync(file);
      if (st.size > tailBytes) {
        const fd = fs.openSync(file, "r");
        try {
          const buf = Buffer.allocUnsafe(tailBytes);
          let read = 0;
          while (read < tailBytes) {
            const n = fs.readSync(fd, buf, read, tailBytes - read, st.size - tailBytes + read);
            if (n <= 0) break;
            read += n;
          }
          text = buf.toString("utf8", 0, read);
          const firstNl = text.indexOf("\n");
          text = firstNl >= 0 ? text.slice(firstNl + 1) : "";
        } finally {
          fs.closeSync(fd);
        }
      } else {
        text = fs.readFileSync(file, "utf8");
      }
    } else {
      text = fs.readFileSync(file, "utf8");
    }
    for (const line of text.split("\n")) {
      if (!line || !line.includes("event_msg")) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (e?.type !== "event_msg") continue;
      if (sinceMs && !(Date.parse(e.timestamp) >= sinceMs)) continue;
      if (e.payload?.type === "task_complete" && typeof e.payload.last_agent_message === "string") out.finalMessage = e.payload.last_agent_message;
      if (e.payload?.type === "token_count" && e.payload.info?.total_token_usage) out.usage = e.payload.info.total_token_usage;
    }
  } catch {}
  return out;
}

async function runCodexRex(ctx, { prompt, model, effort, readOnly, requireReadOnly, fullAccess, configs, resumeThreadId, timeoutSec }) {
  const files = laneFiles(ctx.meta);
  const cwd = process.cwd();
  // same settings as the headless run; approvals never (nothing may wait on a person), the lane's folder trusted for
  // this run only, and notify reporting the end of each turn
  const args = resumeThreadId ? ["resume", resumeThreadId] : [];
  args.push(...sandboxArgs({ readOnly, requireReadOnly, fullAccess, flag: false }), "--ask-for-approval", "never");
  const useModel = model || DEFAULT_MODEL;
  if (useModel) args.push("--model", useModel);
  if (effort) args.push("--config", `model_reasoning_effort="${effort}"`);
  for (const c of configs ?? []) args.push("--config", c);
  args.push("--config", WORKER_PLUGIN_CONFIG);
  args.push("--config", `notify=${JSON.stringify([process.execPath, REX_TURN_END, files.events])}`);
  // an inline table: codex 0.175 splits a dotted -c key on every dot, quoted or not, so a path holding a dot
  // (.spec-ralph) became an unknown field and the session exited before its first turn
  args.push("--config", `projects={${JSON.stringify(cwd)}={trust_level="trusted"}}`);
  args.push("--", prompt);
  let threadId = resumeThreadId ?? null;
  const pick = (events) => {
    // the title turn runs in the lane's own thread, so its thread id is the lane's; its message is never the answer
    for (const p of events) if (p?.["thread-id"]) threadId ??= p["thread-id"];
    const isTitle = (p) => String((p["input-messages"] ?? [])[0] ?? "").startsWith(TITLE_TURN);
    const e = events.find((p) => p?.type === "agent-turn-complete" && typeof p["last-assistant-message"] === "string" && !isTitle(p));
    return e ? { finalMessage: e["last-assistant-message"], sessionId: e["thread-id"] ?? threadId } : null;
  };
  // the turn ended (Rex reports the program done) without a usable notify: the rollout file has the answer.
  // Skip re-reading the rollout file when its size and mtimeMs have not changed since the last check.
  let lastRolloutStat = null;
  const fallback = (w) => {
    const file = findRollout(threadId);
    if (!file) return null;
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    if (lastRolloutStat && lastRolloutStat.file === file && lastRolloutStat.size === st.size && lastRolloutStat.mtimeMs === st.mtimeMs) {
      return null;
    }
    lastRolloutStat = { file, size: st.size, mtimeMs: st.mtimeMs };
    const r = readRollout(file, w.startedAt);
    return r?.finalMessage != null ? { finalMessage: r.finalMessage, sessionId: threadId } : null;
  };
  const r = await runInRex(ctx, {
    cli: "codex", cmd: CODEX_BIN, args, env: process.env, cwd, timeoutSec, idleTimeoutSec: IDLE_TIMEOUT_SEC, pick, fallback,
    keepAlive: readOnly || Boolean(process.env.SPEC_RALPH_CHILD_PIDFILE),
    resumeHint: `cd ${rexShq(cwd)} && codex resume${resumeThreadId ? ` ${resumeThreadId}` : ""}`,
    cliSessionId: resumeThreadId,
  });
  if (r.answer) {
    const file = findRollout(r.answer.sessionId);
    let usage = file ? readRollout(file, 0, { tailBytes: ROLLOUT_TAIL_BYTES }).usage : null;
    if (!usage && file) {
      try { if (fs.statSync(file).size > ROLLOUT_TAIL_BYTES) usage = readRollout(file).usage; } catch {}
    }
    return { code: 0, signal: null, stdout: "", stderr: "", timedOut: false, sessionId: r.answer.sessionId, finalMessage: r.answer.finalMessage, sawAgentMessage: true, failure: null, usage: usage ? [usage] : [] };
  }
  if (r.timedOut) return { code: null, signal: "SIGTERM", stdout: "", stderr: "", timedOut: true, sessionId: null, finalMessage: "", sawAgentMessage: false, failure: null, usage: [] };
  return { code: r.exit?.code || 1, signal: r.exit?.signal ?? null, stdout: "", stderr: "", timedOut: false, sessionId: null, finalMessage: "", sawAgentMessage: false, failure: r.failure ?? "the rex session failed", usage: [] };
}

async function finish(result, timeoutSec) {
  // Keep each completed turn's usage; subscription billing may still be unavailable.
  const usage = Array.isArray(result.usage)
    ? result.usage
    : result.stdout.split(/\r?\n/).flatMap((line) => {
        if (!line || !line.includes("turn.completed")) return [];
        try { const e = JSON.parse(line); return e.type === "turn.completed" && e.usage ? [e.usage] : []; } catch { return []; }
      });
  if (usage.length) process.stderr.write("SPEC_FLOW_TELEMETRY " + JSON.stringify({ provider: "codex", usage, reported_cost_usd: null }) + "\n");
  if (result.timedOut) {
    process.stderr.write(
      `codex-companion: codex run timed out after ${timeoutSec}s — partial output follows\n${result.sawAgentMessage ? result.finalMessage : result.stdout}\n`
    );
    process.exit(124);
  }
  if (result.code !== 0 || result.failure) {
    const how = result.signal ? ` (signal ${result.signal})` : "";
    if (result.failure) {
      process.stderr.write(`codex-companion: codex turn failed (exit ${result.code ?? "unknown"}${how}): ${result.failure}\n`);
    } else {
      const tail = result.stderr.trim().split("\n").slice(-10).join("\n");
      process.stderr.write(`codex-companion: codex exited with code ${result.code ?? "unknown"}${how}\n${tail}\n`);
    }
    process.exit(result.code || 1);
  }
  if (!result.sawAgentMessage) {
    process.stderr.write("codex-companion: run completed without an agent message — nothing to report\n");
    process.exit(1);
  }
  process.stdout.write(result.finalMessage);
}

async function main() {
  const rawArgv = process.argv.slice(2);
  const sub = rawArgv.shift();
  const argv = normalizeArgv(rawArgv);
  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    process.stdout.write(usage() + "\n");
    return;
  }
  const cwd = process.cwd();

  if (sub === "review" || sub === "adversarial-review") {
    const opts = parseArgs(argv, { allowTaskFlags: false });
    if (opts.positional.length > 0) {
      if (sub === "review")
        die("review takes no focus text — use adversarial-review for focus", true);
    }
    const target = resolveReviewTarget(opts, die);
    const focus =
      sub === "adversarial-review" && opts.positional.length > 0
        ? opts.positional.join(" ")
        : null;
    const prompt = buildReviewPrompt({
      cwd,
      target,
      adversarial: sub === "adversarial-review",
      focus,
    });
    process.stderr.write(
      `codex-companion: review scope=${target.kind}${target.base ? ` base=${target.base}` : ""} model=${opts.model || DEFAULT_MODEL || "default"} effort=${opts.effort || "default"} timeout=${opts.timeoutSec}s\n`
    );
    const result = await runCodexLane({
      prompt,
      model: opts.model,
      effort: opts.effort,
      readOnly: true,
      resumeThreadId: null,
      timeoutSec: opts.timeoutSec,
    });
    await finish(result, opts.timeoutSec);
    return;
  }

  if (sub === "task") {
    const opts = parseArgs(argv, { allowTaskFlags: true });
    if (opts.fullAccess && opts.readOnly) die("--full-access and --read-only are mutually exclusive");
    if (opts.requireReadOnly && !opts.readOnly) die("--require-read-only needs --read-only");
    if (opts.resumeLast && opts.fresh)
      die("--resume-last and --fresh are mutually exclusive");
    const text = opts.positional.join(" ").trim();
    if (!text && !opts.resumeLast) die("task needs prompt text", true);
    const repo = repoKey();
    let resumeThreadId = null;
    if (opts.resumeLast) {
      resumeThreadId = readLastSession(repo);
      if (!resumeThreadId) die(`no previous codex-companion session to resume for ${repo}`);
    }
    process.stderr.write(
      `codex-companion: task repo=${repo} ${resumeThreadId ? `(resumed ${resumeThreadId})` : "fresh"} ${opts.readOnly ? (profileUsable(opts).ok ? "read-only (profile: no file writes, network on)" : "read-only (fallback: full access)") : opts.fullAccess ? "full-access" : "write-capable"} model=${opts.model || DEFAULT_MODEL || "default"} effort=${opts.effort || "default"} timeout=${opts.timeoutSec}s\n`
    );
    checkApprovedSettings(opts.model || DEFAULT_MODEL, opts.effort, die);
    const basePrompt = text || "Continue from the previous session's state.";
    const prompt = opts.readOnly ? `${basePrompt}\n\n${READ_ONLY_RULE}` : basePrompt;
    const result = await runCodexLane({
      prompt,
      model: opts.model,
      effort: opts.effort,
      readOnly: opts.readOnly,
      requireReadOnly: opts.requireReadOnly,
      fullAccess: opts.fullAccess,
      configs: opts.configs,
      resumeThreadId,
      timeoutSec: opts.timeoutSec,
    });
    // Record the thread id only after a successful run that actually
    // produced an answer: codex assigns it, we learn it from thread.started,
    // and --resume-last depends on it next time.
    if (
      result.sessionId &&
      result.sawAgentMessage &&
      !result.timedOut &&
      result.code === 0 &&
      !result.failure
    ) {
      try {
        writeSessionState(repo, result.sessionId, {
          subcommand: "task",
          at: new Date().toISOString(),
          cwd,
        });
      } catch {
        // State persistence is best-effort; the answer still goes to stdout.
      }
    }
    await finish(result, opts.timeoutSec);
    return;
  }

  die(`unknown subcommand '${sub}'`, true);
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) main().catch((err) => die(err && err.message ? err.message : String(err)));
