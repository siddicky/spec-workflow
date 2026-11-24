#!/usr/bin/env node
// grok-companion.mjs — shared runtime for the Grok review plugin.
// Wraps headless `grok --single` for code reviews and delegated tasks.
// A successful run's stdout is always Grok's final answer, verbatim.

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { idleHeartbeat, parseIdleSeconds } from "../../../_shared/idle-heartbeat.mjs";
import { sandboxedSpawn } from "../../../_shared/read-only-sandbox.mjs";
import { rexLaneContext, runInRex, laneFiles, RexUnavailable, shq as rexShq, REX_TURN_END } from "../../../_shared/rex-lane.mjs";
import { ensureGrokLaneServer } from "../../../_shared/lane-mcp.mjs";

const GROK_BIN = process.env.GROK_BIN || "grok";
// Reviews run on the owner's chosen model unless a caller passes --model. GROK_COMPANION_MODEL overrides; set it to "" to use grok's default.
const DEFAULT_MODEL = process.env.GROK_COMPANION_MODEL ?? "grok-4.7-build-fast";
const EFFORTS = ["xhigh", "high", "medium", "low"];
const SCOPES = ["auto", "working-tree", "branch"];
// Deny rules are the read-only mechanism: grok enforces them on built-in
// write tools AND on shell redirects / commands that attempt file mutation.
// (Verified live on grok 1.0.46; deny names are validated strictly, so only
// real built-in tool names may appear here.)
const READ_ONLY_DENY_RULES = ["Write", "Edit"];
const DEFAULT_TIMEOUT_SEC = 1800;
let IDLE_TIMEOUT_SEC = 0; // --idle-timeout-sec (0 = off)
const STATE_DIR =
  process.env.GROK_PLUGIN_STATE_DIR ||
  path.join(os.homedir(), ".local", "state", "grok-zcode-plugin");
const STATE_FILE = path.join(STATE_DIR, "state.json");

function usage() {
  return [
    "Usage: grok-companion.mjs <subcommand> [args...]",
    "",
    "Subcommands:",
    "  review [--wait|--background] [--base <ref>] [--scope auto|working-tree|branch]",
    "         [--model <id>] [--effort xhigh|high|medium|low] [--timeout-sec <n>] [--idle-timeout-sec <n>]",
    "      Review local git state (working tree or vs a base ref). No focus text.",
    "  adversarial-review [--wait|--background] [--base <ref>] [--scope ...] [focus ...]",
    "      Same target selection as review, with adversarial framing and focus text.",
    "  task [--read-only] [--resume-last|--fresh] [--model <id>] [--effort <level>]",
    "       [--timeout-sec <n>] [--idle-timeout-sec <n>] <prompt text>",
    "      Forward a delegated prompt to a fresh headless Grok run.",
    "",
    "Accepted no-ops (execution is controlled ZCode-side): --wait, --background.",
    "Effort levels: " + EFFORTS.join("|") + ". Default model: " + (DEFAULT_MODEL || "grok's own"),
  ].join("\n");
}

function die(message, showUsage = false) {
  process.stderr.write(`grok-companion: ${message}\n`);
  if (showUsage) process.stderr.write(usage() + "\n");
  process.exit(1);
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

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch {
    return {};
  }
}

function writeState(patch) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const next = { ...readState(), ...patch };
  fs.writeFileSync(STATE_FILE, JSON.stringify(next, null, 2));
  return next;
}

function git(args) {
  const r = spawnSync("git", args, { cwd: process.cwd(), encoding: "utf8" });
  return {
    ok: r.status === 0,
    stdout: (r.stdout || "").trim(),
    stderr: (r.stderr || "").trim(),
  };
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

function resolveReviewTarget(opts) {
  const inside = git(["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok || inside.stdout !== "true")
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
    return { kind: "branch", base };
  }
  // auto
  if (dirty) return { kind: "working-tree" };
  const base = opts.base || defaultBase();
  if (!base)
    die("nothing to review: working tree is clean and no base ref was found (pass --base <ref>)");
  const shortstat = git(["diff", "--shortstat", `${base}...HEAD`]);
  if (!shortstat.ok || !shortstat.stdout)
    die(`nothing to review: working tree is clean and HEAD has no differences vs ${base}`);
  return { kind: "branch", base };
}

function buildReviewPrompt({ cwd, target, adversarial, focus }) {
  const lines = [];
  lines.push("You are acting as an independent senior code reviewer, running headless inside the repository at:");
  lines.push(cwd);
  lines.push("");
  lines.push("Hard rules:");
  lines.push("- READ-ONLY review. Do not modify, create, move, or delete any file. Do not stage, commit, stash, reset, or rebase anything. Write-denial rules are enforced by the runtime; treat any denied write as a signal to stay read-only, not to find a workaround.");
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

// Inside Rex (the tracker set SPEC_LANE_META and a live Rex session is confirmed) the lane runs as a live interactive
// grok session in a Rex block; anything that stops that before the block starts falls back to the headless run.
async function runGrokLane(opts) {
  if (opts.readOnly) ensureGrokLaneServer(GROK_BIN);
  const ctx = rexLaneContext();
  if (ctx) {
    try {
      return await runGrokRex(ctx, opts);
    } catch (e) {
      if (!(e instanceof RexUnavailable)) throw e;
      process.stderr.write(`grok-companion: rex: ${e.message} — running headless\n`);
    }
  }
  return runGrok(opts);
}

// grok loads hooks only from fixed places, so one file in ~/.grok/hooks reports each turn end; it acts only when
// SPEC_LANE_TURN_END is set (the lane's env), so ordinary grok sessions are untouched.
export function grokHookConfig(turnEndScript = REX_TURN_END, node = process.execPath) {
  const cmd = `if [ -n "\${SPEC_LANE_TURN_END-}" ]; then ${rexShq(node)} ${rexShq(turnEndScript)} "$SPEC_LANE_TURN_END"; else { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi`;
  const group = [{ hooks: [{ type: "command", command: cmd, timeout: 10 }] }];
  return { hooks: { Stop: group, StopFailure: group, StopCancelled: group } };
}

function ensureGrokHook() {
  const dir = path.join(process.env.GROK_HOME || path.join(os.homedir(), ".grok"), "hooks");
  const file = path.join(dir, "spec-workflow-lane.json");
  const text = JSON.stringify(grokHookConfig(), null, 2) + "\n";
  try {
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${file}.tmp-${process.pid}`, text);
    fs.renameSync(`${file}.tmp-${process.pid}`, file);
  } catch (e) {
    throw new RexUnavailable(`could not install the grok turn-end hook (${e.message})`);
  }
}

// The answer in the hook events of one session: the first Stop with a message, or a failed turn.
export function pickGrokEvents(events, sessionId) {
  const mine = events.filter((p) => !sessionId || !(p?.session_id ?? p?.sessionId) || (p.session_id ?? p.sessionId) === sessionId);
  const stop = mine.find((p) => p?.hook_event_name === "Stop" && typeof p.last_assistant_message === "string");
  if (stop) return { finalMessage: stop.last_assistant_message, stopReason: "end_turn", sessionId: stop.session_id ?? sessionId };
  const bad = mine.find((p) => p?.hook_event_name === "StopFailure" || p?.hook_event_name === "StopCancelled");
  if (bad) return { finalMessage: "", stopReason: bad.hook_event_name === "StopFailure" ? "error" : "cancelled", sessionId };
  return null;
}

async function runGrokRex(ctx, { prompt, model, effort, readOnly, sessionId, resume, timeoutSec }) {
  ensureGrokHook();
  const files = laneFiles(ctx.meta);
  const cwd = process.cwd();
  // nothing may wait on a person: tool calls are pre-approved; read-only still has the deny rules and the OS sandbox
  const args = ["--always-approve"];
  if (readOnly) for (const rule of READ_ONLY_DENY_RULES) args.push("--deny", rule);
  const useModel = model || DEFAULT_MODEL;
  if (useModel) args.push("--model", useModel);
  if (effort) args.push("--effort", effort);
  const sid = sessionId || crypto.randomUUID();
  args.push(resume ? "--resume" : "--session-id", sid);
  args.push("--", prompt);
  const [bin, argv] = sandboxedSpawn(GROK_BIN, args, { readOnly, cwd, label: "grok-companion", stateDirs: [".grok", ".local/state/grok-zcode-plugin", ".cache"] });
  const r = await runInRex(ctx, {
    cli: "grok", cmd: bin, args: argv, env: { ...process.env, SPEC_LANE_TURN_END: files.events }, cwd, timeoutSec,
    idleTimeoutSec: IDLE_TIMEOUT_SEC, pick: (events) => pickGrokEvents(events, sid), fallback: null,
    keepAlive: readOnly || Boolean(process.env.SPEC_RALPH_CHILD_PIDFILE),
    resumeHint: `cd ${rexShq(cwd)} && grok --resume ${sid}`,
    cliSessionId: sid,
  });
  const out = (stdout, code, extra = {}) => ({ code, signal: null, stdout, stderr: "", timedOut: false, ...extra });
  if (r.answer) return out(JSON.stringify({ text: r.answer.finalMessage, stopReason: r.answer.stopReason, sessionId: sid }), 0);
  if (r.timedOut) return out("", null, { signal: "SIGTERM", timedOut: true });
  return out("", r.exit?.code || 1, { signal: r.exit?.signal ?? null, stderr: `${r.failure ?? "the rex session failed"}\n` });
}

function runGrok({ prompt, model, effort, readOnly, sessionId, resume, timeoutSec }) {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grok-companion-"));
    const promptFile = path.join(dir, "prompt.txt");
    fs.writeFileSync(promptFile, prompt);
    // json, not plain: it carries stopReason, so a turn grok cancelled (e.g. a refused permission
    // prompt in a headless run, which still exits 0) is told apart from a finished answer.
    const args = [
      "--output-format", "json",
      "--prompt-file", promptFile,
    ];
    if (readOnly) {
      for (const rule of READ_ONLY_DENY_RULES) args.push("--deny", rule);
    }
    const useModel = model || DEFAULT_MODEL;
    if (useModel) args.push("--model", useModel);
    if (effort) args.push("--effort", effort);
    // --session-id names a NEW conversation and must not already exist;
    // resuming an existing session goes through --resume.
    if (sessionId) args.push(resume ? "--resume" : "--session-id", sessionId);
    // OS-level read-only: grok's deny rules let `git commit` and interpreter writes through.
    const [bin, argv] = sandboxedSpawn(GROK_BIN, args, { readOnly, cwd: process.cwd(), label: "grok-companion", stateDirs: [".grok", ".local/state/grok-zcode-plugin", ".cache"] });
    const child = spawn(bin, argv, { cwd: process.cwd(), env: process.env });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    // SIGTERM, then SIGKILL and release the pipes: a grandchild (a tool shell) that inherited them
    // would otherwise hold 'close' open until it exits on its own
    const stop = () => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => {
        try { child.kill("SIGKILL"); } catch {}
        child.stdout.destroy();
        child.stderr.destroy();
      }, 2000).unref();
    };
    const timer = setTimeout(stop, timeoutSec * 1000);
    const idle = idleHeartbeat(IDLE_TIMEOUT_SEC, "grok-companion", stop);
    idle.arm();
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
      clearTimeout(timer);
      idle.clear();
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      reject(err);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      idle.clear();
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      resolve({ code, signal, stdout, stderr, timedOut });
    });
  });
}

// Parse `--output-format json`. Returns { text, stopReason, model } or null when stdout is not
// the single JSON object grok prints (it prints nothing when the prompt never answered).
export function parseGrokJson(stdout) {
  const s = String(stdout ?? "").trim();
  if (!s) return null;
  try {
    const o = JSON.parse(s);
    if (!o || typeof o !== "object") return null;
    const model = o.modelUsage && typeof o.modelUsage === "object" ? Object.keys(o.modelUsage)[0] ?? null : null;
    return { text: typeof o.text === "string" ? o.text : "", stopReason: o.stopReason ?? o.stop_reason ?? null, model };
  } catch {
    return null;
  }
}

// Exit code and messages for a finished grok run (pure, so it is testable without grok).
export function judgeRun(result, timeoutSec) {
  const notes = [];
  const permission = result.stderr.split("\n").filter((l) => /permission required:/i.test(l));
  for (const l of permission) notes.push(`grok-companion: ${l.trim()}`);
  const parsed = parseGrokJson(result.stdout);
  const text = parsed ? parsed.text : result.stdout;
  if (parsed?.model) notes.push(`grok-companion: model=${parsed.model}`);
  if (result.timedOut) return { code: 1, text, notes: [...notes, `grok-companion: grok run timed out after ${timeoutSec}s — partial output follows`] };
  if (result.code !== 0) {
    const tail = result.stderr.trim().split("\n").slice(-10).join("\n");
    return { code: result.code || 1, text, notes: [...notes, `grok-companion: grok exited with code ${result.code}\n${tail}`] };
  }
  if (!parsed) return { code: 3, text: result.stdout, notes: [...notes, "grok-companion: grok exited 0 without a JSON result (the prompt was never answered)"] };
  if (parsed.stopReason !== "end_turn")
    return {
      code: 3,
      text,
      notes: [...notes, `grok-companion: grok's turn ended with stopReason=${parsed.stopReason ?? "none"}, not end_turn — the answer is incomplete${permission.length ? " (a tool call needed approval a headless run cannot give)" : ""}`],
    };
  if (!text.trim()) return { code: 3, text, notes: [...notes, "grok-companion: grok finished with an empty answer"] };
  return { code: 0, text, notes };
}

async function finish(result, timeoutSec) {
  const j = judgeRun(result, timeoutSec);
  for (const n of j.notes) process.stderr.write(n + "\n");
  process.stdout.write(j.text);
  if (j.code !== 0) process.exit(j.code);
}

async function main() {
  const argv = process.argv.slice(2);
  const sub = argv.shift();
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
      `grok-companion: review scope=${target.kind}${target.base ? ` base=${target.base}` : ""} model=${opts.model || DEFAULT_MODEL || "default"} effort=${opts.effort || "default"} timeout=${opts.timeoutSec}s\n`
    );
    const result = await runGrokLane({
      prompt,
      model: opts.model,
      effort: opts.effort,
      readOnly: true,
      sessionId: null,
      resume: false,
      timeoutSec: opts.timeoutSec,
    });
    await finish(result, opts.timeoutSec);
    return;
  }

  if (sub === "task") {
    const opts = parseArgs(argv, { allowTaskFlags: true });
    if (opts.resumeLast && opts.fresh)
      die("--resume-last and --fresh are mutually exclusive");
    const text = opts.positional.join(" ").trim();
    if (!text && !opts.resumeLast) die("task needs prompt text", true);
    const state = readState();
    let sessionId;
    if (opts.resumeLast) {
      sessionId = state.lastSessionId;
      if (!sessionId) die("no previous grok-companion session to resume");
    } else {
      sessionId = crypto.randomUUID();
    }
    writeState({
      lastSessionId: sessionId,
      lastRun: { subcommand: "task", at: new Date().toISOString(), cwd },
    });
    process.stderr.write(
      `grok-companion: task session=${sessionId}${opts.resumeLast ? " (resumed)" : ""} ${opts.readOnly ? "read-only" : "write-capable"} model=${opts.model || DEFAULT_MODEL || "default"} effort=${opts.effort || "default"} timeout=${opts.timeoutSec}s\n`
    );
    const result = await runGrokLane({
      prompt: text || "Continue from the previous session's state.",
      model: opts.model,
      effort: opts.effort,
      readOnly: opts.readOnly,
      sessionId,
      resume: opts.resumeLast,
      timeoutSec: opts.timeoutSec,
    });
    await finish(result, opts.timeoutSec);
    return;
  }

  die(`unknown subcommand '${sub}'`, true);
}

// Run only as a script, so the judging helpers can be imported by tests.
const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname);
if (isMain) main().catch((err) => die(err && err.message ? err.message : String(err)));
