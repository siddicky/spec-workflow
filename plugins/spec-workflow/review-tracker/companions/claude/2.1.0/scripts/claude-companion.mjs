#!/usr/bin/env node
// claude-companion.mjs — shared runtime for the Claude review plugin.
// Wraps headless `claude -p` for code reviews and delegated tasks.
// A successful run's stdout is always Claude's final answer, verbatim.

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { idleHeartbeat, parseIdleSeconds } from "../../../_shared/idle-heartbeat.mjs";
import { rexLaneContext, runInRex, laneFiles, RexUnavailable, shq as rexShq, REX_TURN_END } from "../../../_shared/rex-lane.mjs";

const CLAUDE_BIN = process.env.CLAUDE_BIN || "claude";
// Reviews run on the owner's chosen model unless a caller passes --model. CLAUDE_COMPANION_MODEL overrides; set it to "" for the CLI's own default.
const DEFAULT_MODEL = process.env.CLAUDE_COMPANION_MODEL ?? "claude-sonnet-5-5";
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const SCOPES = ["auto", "working-tree", "branch"];
// Read-only runs use plan mode plus tool denial: plan mode blocks edits by
// permission, and --disallowed-tools belt-and-braces denies the edit tools
// even if a permission config would otherwise allow them.
const READ_ONLY_DISALLOWED_TOOLS = ["Edit", "Write", "NotebookEdit"];
const DEFAULT_TIMEOUT_SEC = 1800;
let IDLE_TIMEOUT_SEC = 0; // --idle-timeout-sec (0 = off)
const KILL_GRACE_MS = 5000;
const STATE_DIR =
  process.env.CLAUDE_PLUGIN_STATE_DIR ||
  path.join(os.homedir(), ".local", "state", "claude-zcode-plugin");

function usage() {
  return [
    "Usage: claude-companion.mjs <subcommand> [args...]",
    "",
    "Subcommands:",
    "  review [--wait|--background] [--base <ref>] [--scope auto|working-tree|branch]",
    "         [--model <id>] [--effort low|medium|high|xhigh|max] [--timeout-sec <n>] [--idle-timeout-sec <n>]",
    "      Review local git state (working tree or vs a base ref). No focus text.",
    "  adversarial-review [--wait|--background] [--base <ref>] [--scope ...] [focus ...]",
    "      Same target selection as review, with adversarial framing and focus text.",
    "  task [--read-only|--full-access] [--resume-last|--fresh] [--model <id>] [--effort <level>] [--advisor-model <id>]",
    "       [--disallowed-tools <csv>] [--mcp-config <file>] [--strict-mcp-config] [--timeout-sec <n>] [--idle-timeout-sec <n>] <prompt text>",
    "      Forward a delegated prompt to a fresh headless Claude run.",
    "",
    "Accepted no-ops (execution is controlled ZCode-side): --wait, --background.",
    "Effort levels: " + EFFORTS.join("|") + ". Model aliases: sonnet, opus, haiku.",
  ].join("\n");
}

function die(message, showUsage = false) {
  process.stderr.write(`claude-companion: ${message}\n`);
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
    advisorModel: "",
    timeoutSec: DEFAULT_TIMEOUT_SEC,
    readOnly: false,
    fullAccess: false,
    disallowedTools: null,
    allowedTools: null,
    mcpConfig: null,
    strictMcp: false,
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
      case "--model":
        opts.model = takeVal(a);
        break;
      case "--advisor-model":
        opts.advisorModel = takeVal(a);
        break;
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
      case "--disallowed-tools":
        if (!allowTaskFlags) die(`unknown flag ${a} for this subcommand`);
        opts.disallowedTools = takeVal(a);
        break;
      case "--mcp-config":
        if (!allowTaskFlags) die(`unknown flag ${a} for this subcommand`);
        opts.mcpConfig = takeVal(a);
        break;
      case "--allowed-tools":
        if (!allowTaskFlags) die(`unknown flag ${a} for this subcommand`);
        opts.allowedTools = takeVal(a);
        break;
      case "--strict-mcp-config":
        if (!allowTaskFlags) die(`unknown flag ${a} for this subcommand`);
        opts.strictMcp = true;
        break;
      case "--full-access":
        if (!allowTaskFlags) die(`unknown flag ${a} for this subcommand`);
        opts.fullAccess = true;
        break;
      case "--read-only":
      case "--resume-last":
      case "--fresh":
        if (!allowTaskFlags) die(`unknown flag ${a} for this subcommand`);
        opts[a === "--read-only" ? "readOnly" : a === "--resume-last" ? "resumeLast" : "fresh"] = true;
        break;
      default:
        if (a.startsWith("--")) die(`unknown flag ${a}`, true);
        opts.positional.push(a);
    }
  }
  return opts;
}

// Sessions live in one fragment file per repository, so `--resume-last` in
// one repo never resumes a session recorded in another, and concurrent runs
// in different repos cannot drop each other's keys.
function stateFileFor(repo) {
  const slug = crypto.createHash("sha256").update(repo).digest("hex").slice(0, 16);
  return path.join(STATE_DIR, "sessions", `${slug}.json`);
}

function readLastSession(repo) {
  try {
    return JSON.parse(fs.readFileSync(stateFileFor(repo), "utf8")).lastSessionId ?? null;
  } catch {
    return null;
  }
}

function writeSessionState(repo, sessionId, run) {
  const file = stateFileFor(repo);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ repo, lastSessionId: sessionId, lastRun: run }, null, 2));
  fs.renameSync(tmp, file);
}

function git(args) {
  const r = spawnSync("git", args, { cwd: process.cwd(), encoding: "utf8" });
  return {
    ok: r.status === 0,
    stdout: (r.stdout || "").trim(),
    stderr: [r.stderr, r.error?.message].filter(Boolean).join(" ").trim(),
  };
}

function repoKey() {
  const r = git(["rev-parse", "--show-toplevel"]);
  return r.ok && r.stdout ? r.stdout : process.cwd();
}

function workingTreeStatus() {
  const s = git(["status", "--porcelain", "--untracked-files=all"]);
  if (!s.ok) die(`git status failed: ${s.stderr}`);
  return s.stdout;
}

function defaultBase() {
  for (const cand of ["origin/main", "origin/master", "main", "master"]) {
    const v = git(["rev-parse", "--verify", "--quiet", `${cand}`]);
    const head = git(["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (v.ok && v.stdout && !(head.ok && head.stdout === v.stdout)) return cand;
  }
  return null;
}

function validateBase(base) {
  // `^{commit}` rejects non-commit objects (tag/blob shas resolve otherwise).
  if (!git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]).ok)
    die(`base ref not found: ${base}`);
  const shortstat = git(["diff", "--shortstat", `${base}...HEAD`]);
  if (!shortstat.ok) die(`git diff failed vs ${base}: ${shortstat.stderr}`);
  if (!shortstat.stdout)
    die(`nothing to review: HEAD has no differences vs ${base}`);
}

function resolveReviewTarget(opts) {
  const inside = git(["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok)
    die(inside.stderr ? `git failed: ${inside.stderr}` : "not a git repository — review scopes require git");
  if (inside.stdout !== "true")
    die("not a git repository — review scopes require git");
  const scope = opts.scope || "auto";
  const status = workingTreeStatus();
  const dirty = status.length > 0;

  if (scope === "working-tree") {
    if (!dirty) die("working tree is clean — nothing to review");
    return { kind: "working-tree" };
  }
  if (scope === "branch") {
    const base = opts.base || defaultBase();
    if (!base)
      die("no base ref for branch review — pass --base <ref>");
    validateBase(base);
    return { kind: "branch", base };
  }
  // auto: an explicit --base means the user wants the branch diff even when
  // the working tree is dirty (1.x honored --base the same way).
  if (opts.base) {
    validateBase(opts.base);
    return { kind: "branch", base: opts.base };
  }
  if (dirty) return { kind: "working-tree" };
  const base = defaultBase();
  if (!base)
    die("nothing to review: working tree is clean and no base ref was found (pass --base <ref>)");
  const shortstat = git(["diff", "--shortstat", `${base}...HEAD`]);
  if (!shortstat.ok) die(`git diff failed vs ${base}: ${shortstat.stderr}`);
  if (!shortstat.stdout)
    die(`nothing to review: working tree is clean and HEAD has no differences vs ${base}`);
  return { kind: "branch", base };
}

function buildReviewPrompt({ cwd, target, adversarial, focus }) {
  const lines = [];
  lines.push("You are acting as an independent senior code reviewer, running headless inside the repository at:");
  lines.push(cwd);
  lines.push("");
  lines.push("Hard rules:");
  lines.push("- READ-ONLY review. Do not modify, create, move, or delete any file. Do not stage, commit, stash, reset, or rebase anything. Write tools are denied by the runtime; treat any denied write as a signal to stay read-only, not to find a workaround. Do not run shell commands that modify the repository.");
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
  return lines.join("\n");
}

// spec-ralph: the detached child's "<pid> <pgid> <start-time>" (start-time = `ps -o lstart=`, which
// guards against pid reuse), written right after spawn so a supervisor can kill the whole group.
function writeChildPidfile(child) {
  const file = process.env.SPEC_RALPH_CHILD_PIDFILE;
  if (!file || !child.pid) return;
  try {
    const ps = spawnSync("ps", ["-o", "lstart=", "-p", String(child.pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
    fs.writeFileSync(file, `${child.pid} ${child.pid} ${(ps.stdout || "").trim()}\n`);
  } catch {
    // best-effort: the supervisor falls back to the companion's own group
  }
}

function runClaude({ prompt, model, effort, advisorModel = "", readOnly, fullAccess, disallowedTools, allowedTools, mcpConfig, strictMcp, resumeSessionId, timeoutSec }) {
  return new Promise((resolve, reject) => {
    const args = ["-p", "--output-format", "json"];
    // No lane inherits the caller's advisorModel: it adds a server-side `advisor` tool that --disallowed-tools
    // cannot remove, and one call to it took ~25 min of a 30 min lane (clauth run, 2026-11-07). An empty value turns
    // it off. A write-capable task may opt in with --advisor-model (spec-ralph's executor_advisor_model); a
    // read-only review never gets it.
    args.push("--settings", JSON.stringify({ advisorModel: readOnly ? "" : advisorModel || "" }));
    if (resumeSessionId) args.push("--resume", resumeSessionId);
    const useModel = model || DEFAULT_MODEL;
    if (useModel) args.push("--model", useModel);
    if (effort) args.push("--effort", effort);
    if (readOnly) {
      args.push("--permission-mode", "plan");
      args.push("--disallowed-tools", [...READ_ONLY_DISALLOWED_TOOLS, ...(disallowedTools ? [disallowedTools] : [])].join(","));
      // A review lane must not inherit the caller's session tooling: the caller's MCP servers are dropped,
      // unless the caller passes its own --mcp-config.
      if (!mcpConfig) strictMcp = true;
    } else {
      args.push("--permission-mode", fullAccess ? "bypassPermissions" : "acceptEdits");
      if (disallowedTools) args.push("--disallowed-tools", disallowedTools);
    }
    // MCP tools need an allow rule under plan mode (the lane's hand-in tool and its allowlisted integrations)
    if (allowedTools) args.push("--allowed-tools", allowedTools);
    // --mcp-config is variadic in the claude CLI; the prompt travels on stdin so nothing follows it.
    if (mcpConfig) args.push("--mcp-config", mcpConfig);
    if (strictMcp) args.push("--strict-mcp-config");
    // detached: child leads its own process group, so a timeout can kill the
    // whole tree (claude spawns shells) instead of only the direct child.
    const child = spawn(CLAUDE_BIN, args, {
      cwd: process.cwd(),
      env: process.env,
      detached: true,
    });
    writeChildPidfile(child);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let killTimer = null;
    let shutdownStarted = false;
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
    const idle = idleHeartbeat(IDLE_TIMEOUT_SEC, "claude-companion", () => {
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
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      stdout += d;
      idle.arm();
    });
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
      // -p --output-format json prints one JSON object containing the final
      // answer (`result`) and the session id needed for --resume continuation.
      let parsedOk = false;
      let finalMessage = null;
      let sessionId = null;
      try {
        const parsed = JSON.parse(stdout);
        parsedOk = true;
        if (typeof parsed.result === "string") finalMessage = parsed.result;
        if (typeof parsed.session_id === "string") sessionId = parsed.session_id;
      } catch {
        // Non-JSON stdout (older CLI, warnings): fall back to raw text.
      }
      resolve({ code, signal, stdout, stderr, timedOut, sessionId, finalMessage, parsedOk });
    });
    // If claude exits before consuming stdin, an unhandled EPIPE here would
    // crash the companion; the close handler reports the real failure.
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
  });
}

// Inside Rex (the tracker set SPEC_LANE_META and a live Rex session is confirmed) the lane runs as a live interactive
// claude session in a Rex block; anything that stops that before the block starts falls back to the headless run.
async function runClaudeLane(opts) {
  const ctx = rexLaneContext();
  if (ctx) {
    try {
      return await runClaudeRex(ctx, opts);
    } catch (e) {
      if (!(e instanceof RexUnavailable)) throw e;
      process.stderr.write(`claude-companion: rex: ${e.message} — running headless\n`);
    }
  }
  return runClaude(opts);
}

// Token usage of a session, summed from its transcript (one entry per assistant message id).
function transcriptUsage(file) {
  const total = {};
  const seen = new Set();
  try {
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      const u = e?.type === "assistant" ? e.message?.usage : null;
      if (!u || seen.has(e.message.id)) continue;
      seen.add(e.message.id);
      for (const [k, v] of Object.entries(u)) if (typeof v === "number") total[k] = (total[k] ?? 0) + v;
    }
  } catch {}
  return Object.keys(total).length ? total : null;
}

// The program a Rex lane session starts. A session running under a clauth profile (CLAUDE_CONFIG_DIR inside
// ~/.clauth/profiles/<profile>/) starts its lanes the way that profile starts by hand: `clauth start <profile> …`
// (iwc -> clauth start iwc, personal -> clauth start personal). SPEC_LANE_CLAUTH_PROFILE names another profile, or "0"
// turns this off; an explicit CLAUDE_BIN, or no clauth on PATH (CLAUTH_BIN overrides), starts claude directly.
export function claudeLauncher(env = process.env) {
  if (env.CLAUDE_BIN) return { cmd: env.CLAUDE_BIN, pre: [], resume: "claude", profile: null };
  const forced = env.SPEC_LANE_CLAUTH_PROFILE;
  const profile = forced === "0" ? null : forced || (env.CLAUDE_CONFIG_DIR ?? "").match(/\/\.clauth\/profiles\/([^/]+)(?:\/|$)/)?.[1] || null;
  if (profile) {
    const bin = env.CLAUTH_BIN || (spawnSync("/bin/sh", ["-c", "command -v clauth"], { encoding: "utf8", env }).stdout || "").trim();
    if (bin) return { cmd: bin, pre: ["start", profile], resume: `clauth start ${profile}`, profile };
  }
  return { cmd: CLAUDE_BIN, pre: [], resume: "claude", profile: null };
}

// The orchestrating Claude Code session's own markers, which a lane inherits through the background task that
// launched it. A live lane is a session of its own: with CLAUDE_CODE_CHILD_SESSION it saves no transcript (no usage, no
// resume), and the parent's session id, messaging socket and effort would leak into it. SPEC_LANE_CLAUDE_KEEP_ENV=1 keeps them.
const PARENT_SESSION_ENV = ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_CHILD_NOTES_DIR", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_EXECPATH", "CLAUDE_CODE_SESSION_ATTENDED", "CLAUDE_PID", "CLAUDE_EFFORT"];
export function laneSessionEnv(env = process.env) {
  if (env.SPEC_LANE_CLAUDE_KEEP_ENV === "1") return env;
  const out = { ...env };
  for (const k of PARENT_SESSION_ENV) delete out[k];
  return out;
}

// Extra flags every live Claude lane starts with, as `clauth start` adds CLAUTH_START_FLAGS by hand. Default
// --dangerously-skip-permissions: a lane session never stops on a permission prompt. It replaces plan mode on read-only
// lanes; their edit tools stay denied (--disallowed-tools), but a Bash command could still write.
// SPEC_LANE_CLAUDE_FLAGS overrides (space-separated; "" for none, which keeps plan mode on read-only lanes).
export function laneSessionFlags(env = process.env) {
  const v = env.SPEC_LANE_CLAUDE_FLAGS ?? "--dangerously-skip-permissions";
  return v.split(/\s+/).filter(Boolean);
}

async function runClaudeRex(ctx, { prompt, model, effort, advisorModel = "", readOnly, fullAccess, disallowedTools, allowedTools, mcpConfig, strictMcp, resumeSessionId, timeoutSec }) {
  const files = laneFiles(ctx.meta);
  const sessionId = resumeSessionId ? null : crypto.randomUUID();
  const hook = `${rexShq(process.execPath)} ${rexShq(REX_TURN_END)} ${rexShq(files.events)}`;
  // same flags as the headless run, plus the Stop hook that reports the end of the turn. Nothing may wait on a person:
  // AskUserQuestion is denied everywhere, ExitPlanMode on read-only runs (plan mode would otherwise ask to leave it).
  const args = ["--settings", JSON.stringify({ advisorModel: readOnly ? "" : advisorModel || "", hooks: { Stop: [{ hooks: [{ type: "command", command: hook }] }] } })];
  args.push(...(resumeSessionId ? ["--resume", resumeSessionId] : ["--session-id", sessionId]));
  const useModel = model || DEFAULT_MODEL;
  if (useModel) args.push("--model", useModel);
  if (effort) args.push("--effort", effort);
  const extra = laneSessionFlags();
  const skipPerms = extra.includes("--dangerously-skip-permissions");
  args.push(...extra);
  if (readOnly) {
    if (!skipPerms) args.push("--permission-mode", "plan");
    args.push("--disallowed-tools", [...READ_ONLY_DISALLOWED_TOOLS, "ExitPlanMode", "AskUserQuestion", ...(disallowedTools ? [disallowedTools] : [])].join(","));
    if (!mcpConfig) strictMcp = true;
  } else {
    if (!skipPerms) args.push("--permission-mode", fullAccess ? "bypassPermissions" : "acceptEdits");
    args.push("--disallowed-tools", ["AskUserQuestion", ...(disallowedTools ? [disallowedTools] : [])].join(","));
  }
  if (allowedTools) args.push("--allowed-tools", allowedTools);
  if (mcpConfig) args.push("--mcp-config", mcpConfig);
  if (strictMcp) args.push("--strict-mcp-config");
  // --disallowed-tools and --mcp-config are variadic: "--" ends the options before the prompt
  args.push("--", prompt);
  const pick = (events) => {
    const e = events.find((p) => p?.hook_event_name === "Stop" && typeof p.last_assistant_message === "string" && (!sessionId || !p.session_id || p.session_id === sessionId));
    return e ? { finalMessage: e.last_assistant_message, sessionId: e.session_id ?? sessionId, transcript: e.transcript_path ?? null } : null;
  };
  const launcher = claudeLauncher();
  if (launcher.profile) process.stderr.write(`claude-companion: rex: starting the session with clauth start ${launcher.profile}\n`);
  const r = await runInRex(ctx, {
    cli: "claude", cmd: launcher.cmd, args: [...launcher.pre, ...args], env: laneSessionEnv(), cwd: process.cwd(), timeoutSec, idleTimeoutSec: IDLE_TIMEOUT_SEC, pick,
    // a write-capable session no supervisor stops (no SPEC_RALPH_CHILD_PIDFILE) is stopped after its answer
    keepAlive: readOnly || Boolean(process.env.SPEC_RALPH_CHILD_PIDFILE),
    resumeHint: `cd ${rexShq(process.cwd())} && ${launcher.resume} --resume ${resumeSessionId ?? sessionId}`,
    cliSessionId: resumeSessionId ?? sessionId,
  });
  if (r.answer) {
    const usage = r.answer.transcript ? transcriptUsage(r.answer.transcript) : null;
    const stdout = JSON.stringify({ result: r.answer.finalMessage, session_id: r.answer.sessionId, ...(usage ? { usage } : {}) });
    return { code: 0, signal: null, stdout, stderr: "", timedOut: false, sessionId: r.answer.sessionId, finalMessage: r.answer.finalMessage, parsedOk: true };
  }
  if (r.timedOut) return { code: null, signal: "SIGTERM", stdout: "", stderr: "", timedOut: true, sessionId: null, finalMessage: "", parsedOk: true };
  return { code: r.exit?.code || 1, signal: r.exit?.signal ?? null, stdout: "", stderr: r.failure ?? "the rex session failed", timedOut: false, sessionId: null, finalMessage: null, parsedOk: false };
}

async function finish(result, timeoutSec) {
  // Preserve provider-reported usage before reducing the CLI response to its final message.
  try {
    const raw = JSON.parse(result.stdout);
    if (raw.usage || raw.modelUsage) process.stderr.write("SPEC_FLOW_TELEMETRY " + JSON.stringify({ provider: "claude", usage: raw.usage ?? null, model_usage: raw.modelUsage ?? null, reported_cost_usd: raw.total_cost_usd ?? null }) + "\n");
  } catch {}
  if (result.timedOut) {
    process.stderr.write(
      `claude-companion: claude run timed out after ${timeoutSec}s — partial output follows\n${result.parsedOk ? (result.finalMessage ?? "") : result.stdout}\n`
    );
    process.exit(124);
  }
  if (result.code !== 0) {
    const how = result.signal ? ` (signal ${result.signal})` : "";
    const tail = result.stderr.trim().split("\n").slice(-10).join("\n");
    // The CLI reports most failures (auth, quota, bad model) as a JSON result with is_error on stdout, not on stderr.
    let detail = "";
    try { const p = JSON.parse(result.stdout); detail = [Array.isArray(p.errors) ? p.errors.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("\n") : "", p.subtype && p.subtype !== "success" ? `subtype=${p.subtype}` : ""].filter(Boolean).join("\n"); } catch {}
    const said = [(result.parsedOk ? result.finalMessage ?? "" : result.stdout).trim(), detail].filter(Boolean).join("\n").split("\n").slice(-10).join("\n");
    process.stderr.write(`claude-companion: claude exited with code ${result.code ?? "unknown"}${how}\n${[tail, said].filter(Boolean).join("\n")}\n`);
    process.exit(result.code || 1);
  }
  process.stdout.write(result.parsedOk ? (result.finalMessage ?? "") : result.stdout);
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
    const target = resolveReviewTarget(opts);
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
      `claude-companion: review scope=${target.kind}${target.base ? ` base=${target.base}` : ""} model=${opts.model || DEFAULT_MODEL || "default"} effort=${opts.effort || "default"} timeout=${opts.timeoutSec}s\n`
    );
    const result = await runClaudeLane({
      prompt,
      model: opts.model,
      effort: opts.effort,
      readOnly: true,
      resumeSessionId: null,
      timeoutSec: opts.timeoutSec,
    });
    await finish(result, opts.timeoutSec);
    return;
  }

  if (sub === "task") {
    const opts = parseArgs(argv, { allowTaskFlags: true });
    if (opts.resumeLast && opts.fresh)
      die("--resume-last and --fresh are mutually exclusive");
    if (opts.fullAccess && opts.readOnly) die("--full-access and --read-only are mutually exclusive");
    const text = opts.positional.join(" ").trim();
    if (!text && !opts.resumeLast) die("task needs prompt text", true);
    const repo = repoKey();
    let resumeSessionId = null;
    if (opts.resumeLast) {
      resumeSessionId = readLastSession(repo);
      if (!resumeSessionId) die(`no previous claude-companion session to resume for ${repo}`);
    }
    process.stderr.write(
      `claude-companion: task repo=${repo} ${resumeSessionId ? `(resumed ${resumeSessionId})` : "fresh"} ${opts.readOnly ? "read-only" : opts.fullAccess ? "full-access" : "write-capable"} model=${opts.model || DEFAULT_MODEL || "default"} effort=${opts.effort || "default"} advisor=${(!opts.readOnly && opts.advisorModel) || "off"} timeout=${opts.timeoutSec}s\n`
    );
    const result = await runClaudeLane({
      prompt: text || "Continue from the previous session's state.",
      model: opts.model,
      effort: opts.effort,
      advisorModel: opts.advisorModel,
      readOnly: opts.readOnly,
      fullAccess: opts.fullAccess,
      disallowedTools: opts.disallowedTools,
      allowedTools: opts.allowedTools,
      mcpConfig: opts.mcpConfig,
      strictMcp: opts.strictMcp,
      resumeSessionId,
      timeoutSec: opts.timeoutSec,
    });
    // Record the session id only after a successful run: claude assigns it,
    // we learn it from the result payload, and --resume-last depends on it.
    if (result.sessionId && !result.timedOut && result.code === 0) {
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

main().catch((err) => die(err && err.message ? err.message : String(err)));
