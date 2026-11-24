#!/usr/bin/env node
// muse-companion.mjs — shared runtime for the Muse review plugin.
// Wraps headless `muse exec` for code reviews and delegated tasks.
// A successful run's stdout is always Muse's final answer, verbatim.

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { idleHeartbeat, parseIdleSeconds } from "../../../_shared/idle-heartbeat.mjs";
import { sandboxedSpawn } from "../../../_shared/read-only-sandbox.mjs";
import { rexLaneContext, runInRex, laneFiles, RexUnavailable, shq as rexShq, REX_TURN_END } from "../../../_shared/rex-lane.mjs";
import { ensureMuseLaneServer } from "../../../_shared/lane-mcp.mjs";

const MUSE_BIN = process.env.MUSE_BIN || "muse";
// Reviews run on the owner's chosen model unless a caller passes --model. MUSE_COMPANION_MODEL overrides; set it to "" for the CLI's own default.
const DEFAULT_MODEL = process.env.MUSE_COMPANION_MODEL ?? "muse-wonder-1.0";
const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
const SCOPES = ["auto", "working-tree", "branch"];
const DEFAULT_TIMEOUT_SEC = 1800;
let IDLE_TIMEOUT_SEC = 0; // --idle-timeout-sec (0 = off)
const STATE_DIR =
  process.env.MUSE_PLUGIN_STATE_DIR ||
  path.join(os.homedir(), ".local", "state", "muse-zcode-plugin");
const STATE_FILE = path.join(STATE_DIR, "state.json");

function usage() {
  return [
    "Usage: muse-companion.mjs <subcommand> [args...]",
    "",
    "Subcommands:",
    "  review [--wait|--background] [--base <ref>] [--scope auto|working-tree|branch]",
    "         [--model <id>] [--effort <level>] [--timeout-sec <n>] [--idle-timeout-sec <n>]",
    "      Review local git state (working tree or vs a base ref). No focus text.",
    "  adversarial-review [--wait|--background] [--base <ref>] [--scope ...] [focus ...]",
    "      Same target selection as review, with adversarial framing and focus text.",
    "  task [--read-only] [--resume-last|--fresh] [--model <id>] [--effort <level>]",
    "       [--timeout-sec <n>] [--idle-timeout-sec <n>] <prompt text>",
    "      Forward a delegated prompt to a fresh headless Muse run.",
    "",
    "Accepted no-ops (execution is controlled ZCode-side): --wait, --background.",
    "Effort levels: " + EFFORTS.join("|") + ".",
  ].join("\n");
}

function die(message, showUsage = false) {
  process.stderr.write(`muse-companion: ${message}\n`);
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
  lines.push("- READ-ONLY review. Do not modify, create, move, or delete any file. Do not stage, commit, stash, reset, or rebase anything.");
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
// muse session in a Rex block; anything that stops that before the block starts falls back to the headless run.
async function runMuseLane(opts) {
  if (opts.readOnly) ensureMuseLaneServer(MUSE_BIN);
  const ctx = rexLaneContext();
  if (ctx) {
    try {
      return await runMuseRex(ctx, opts);
    } catch (e) {
      if (!(e instanceof RexUnavailable)) throw e;
      process.stderr.write(`muse-companion: rex: ${e.message} — running headless\n`);
    }
  }
  return runMuse(opts);
}

// A per-lane hooks file (muse -c managed_hooks_path): Stop and friends append their payload to the lane's event log.
// Nothing under ~/.config/muse is touched.
export function museHookConfig(events, turnEndScript = REX_TURN_END, node = process.execPath) {
  const group = [{ hooks: [{ type: "command", command: `${rexShq(node)} ${rexShq(turnEndScript)} ${rexShq(events)}`, timeout: 10 }] }];
  return { hooks: { Stop: group, StopFailure: group, Interrupt: group } };
}

// The answer in the hook events: the first Stop with a message, or a failed/interrupted turn.
export function pickMuseEvents(events) {
  const stop = events.find((p) => p?.hook_event_name === "Stop" && typeof p.last_assistant_message === "string");
  if (stop) return { finalMessage: stop.last_assistant_message, sessionId: stop.session_id ?? null };
  const bad = events.find((p) => p?.hook_event_name === "StopFailure" || p?.hook_event_name === "Interrupt");
  if (bad) return { finalMessage: null, failed: bad.hook_event_name, sessionId: bad.session_id ?? null };
  return null;
}

async function runMuseRex(ctx, { prompt, model, effort, readOnly, sessionId, resume, timeoutSec }) {
  const files = laneFiles(ctx.meta);
  const cwd = process.cwd();
  fs.mkdirSync(files.work, { recursive: true });
  const hooksFile = path.join(files.work, "muse-hooks.json");
  fs.writeFileSync(hooksFile, JSON.stringify(museHookConfig(files.events), null, 2) + "\n");
  // same settings as the headless run; nothing may wait on a person, and the lane's folder is trusted for this run only
  const args = resume && sessionId ? ["resume", sessionId] : [];
  args.push("--approval-mode", "never", "--disable-request-user-input", "--trust-workspace", "-c", `managed_hooks_path=${JSON.stringify(hooksFile)}`);
  if (readOnly) args.push("--disable-write", ...(process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec") && process.env.COMPANION_NO_SANDBOX !== "1" ? ["--disable-sandbox"] : []));
  const useModel = model || DEFAULT_MODEL;
  if (useModel) args.push("--model", useModel);
  if (effort) args.push("--reasoning-effort", effort);
  args.push("--", prompt);
  const [bin, argv] = sandboxedSpawn(MUSE_BIN, args, { readOnly, cwd, label: "muse-companion", stateDirs: [".local/share/muse", ".config/muse", ".local/state/muse-zcode-plugin", ".cache"] });
  const r = await runInRex(ctx, {
    cli: "muse", cmd: bin, args: argv, env: process.env, cwd, timeoutSec, idleTimeoutSec: IDLE_TIMEOUT_SEC,
    pick: (events) => pickMuseEvents(events), fallback: null,
    keepAlive: readOnly || Boolean(process.env.SPEC_RALPH_CHILD_PIDFILE),
    resumeHint: `cd ${rexShq(cwd)} && muse resume ${resume && sessionId ? sessionId : "--last"}`,
    cliSessionId: resume ? sessionId : null,
  });
  // the TUI names its own session: keep it so --resume-last follows this run
  if (r.answer?.sessionId) { try { writeState({ lastSessionId: r.answer.sessionId }); } catch {} }
  if (r.answer?.finalMessage != null) return { code: 0, signal: null, stdout: r.answer.finalMessage, stderr: "", timedOut: false };
  if (r.timedOut) return { code: null, signal: "SIGTERM", stdout: "", stderr: "", timedOut: true };
  const why = r.answer?.failed ? `the muse turn ended with ${r.answer.failed}` : r.failure ?? "the rex session failed";
  return { code: r.exit?.code || 1, signal: r.exit?.signal ?? null, stdout: "", stderr: `${why}\n`, timedOut: false };
}

function runMuse({ prompt, model, effort, readOnly, sessionId, timeoutSec }) {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-companion-"));
    const promptFile = path.join(dir, "prompt.txt");
    fs.writeFileSync(promptFile, prompt);
    const args = [
      "exec",
      "--prompt-file", promptFile,
      "--approval-mode", "never",
      "--user-input-auto-resolve",
    ];
    // --disable-write blocks only muse's non-shell writes. Read-only shell comes from the OS sandbox
    // below, so muse's own shell sandbox is turned off (a nested sandbox_apply fails).
    if (readOnly) args.push("--disable-write", ...(process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec") && process.env.COMPANION_NO_SANDBOX !== "1" ? ["--disable-sandbox"] : []));
    const useModel = model || DEFAULT_MODEL;
    if (useModel) args.push("--model", useModel);
    if (effort) args.push("--reasoning-effort", effort);
    if (sessionId) args.push("--session-id", sessionId);
    // OS-level read-only: --disable-write measured letting touch, redirects and python writes through.
    const [bin, argv] = sandboxedSpawn(MUSE_BIN, args, { readOnly, cwd: process.cwd(), label: "muse-companion", stateDirs: [".local/share/muse", ".config/muse", ".local/state/muse-zcode-plugin", ".cache"] });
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
    const idle = idleHeartbeat(IDLE_TIMEOUT_SEC, "muse-companion", stop);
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

async function finish(result, timeoutSec) {
  if (result.timedOut) {
    process.stderr.write(`muse-companion: muse run timed out after ${timeoutSec}s — partial output follows\n`);
    process.stdout.write(result.stdout);
    process.exit(1);
  }
  if (result.code !== 0) {
    const tail = result.stderr.trim().split("\n").slice(-10).join("\n");
    process.stderr.write(`muse-companion: muse exec exited with code ${result.code}\n${tail}\n`);
    process.exit(result.code || 1);
  }
  process.stdout.write(result.stdout);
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
      `muse-companion: review scope=${target.kind}${target.base ? ` base=${target.base}` : ""} model=${opts.model || DEFAULT_MODEL || "default"} effort=${opts.effort || "default"} timeout=${opts.timeoutSec}s\n`
    );
    const result = await runMuseLane({
      prompt,
      model: opts.model,
      effort: opts.effort,
      readOnly: true,
      sessionId: null,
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
      if (!sessionId) die("no previous muse-companion session to resume");
    } else {
      sessionId = crypto.randomUUID();
    }
    writeState({
      lastSessionId: sessionId,
      lastRun: { subcommand: "task", at: new Date().toISOString(), cwd },
    });
    process.stderr.write(
      `muse-companion: task session=${sessionId}${opts.resumeLast ? " (resumed)" : ""} ${opts.readOnly ? "read-only" : "write-capable"} model=${opts.model || DEFAULT_MODEL || "default"} effort=${opts.effort || "default"} timeout=${opts.timeoutSec}s\n`
    );
    const result = await runMuseLane({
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

main().catch((err) => die(err && err.message ? err.message : String(err)));
