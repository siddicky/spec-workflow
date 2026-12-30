#!/usr/bin/env node
// muse-companion.mjs — shared runtime for the Muse review plugin.
// Wraps headless `muse exec` for code reviews and delegated tasks.
// A successful run's stdout is always Muse's final answer, verbatim.

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseIdleSeconds } from "../../../_shared/idle-heartbeat.mjs";
import { checkApprovedSettings, loadCompanionDefaults, resolveReviewTarget, repoKey, sessionState, superviseChild, TIMEOUT_EXIT } from "../../../_shared/companion-core.mjs";
import { sandboxedSpawn } from "../../../_shared/read-only-sandbox.mjs";
import { rexLaneContext, runInRex, laneFiles, RexUnavailable, shq as rexShq, REX_TURN_END } from "../../../_shared/rex-lane.mjs";
import { ensureMuseLaneServer } from "../../../_shared/lane-mcp.mjs";
import { READ_ONLY_RULE } from "../../../_shared/read-only-rule.mjs";

const MUSE_BIN = process.env.MUSE_BIN || "muse";
// Model defaults and allowed effort levels come from server/models.json (+ settings.json / MUSE_COMPANION_MODEL).
const { defaultModel: DEFAULT_MODEL, efforts: EFFORTS } = loadCompanionDefaults("muse");
const SCOPES = ["auto", "working-tree", "branch"];
const DEFAULT_TIMEOUT_SEC = 1800;
let IDLE_TIMEOUT_SEC = 0; // --idle-timeout-sec (0 = off)
const STATE_DIR =
  process.env.MUSE_PLUGIN_STATE_DIR ||
  path.join(os.homedir(), ".local", "state", "muse-zcode-plugin");
const sessions = sessionState(STATE_DIR);
const fullAccessSessions = sessionState(path.join(STATE_DIR, "full-access"));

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
    "  task [--read-only|--full-access] [--resume-last|--fresh] [--model <id>] [--effort <level>]",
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
    fullAccess: false,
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
        if (a.startsWith("--") || a === "-c") die(`unknown flag ${a}`, true);
        opts.positional.push(a);
    }
  }
  return opts;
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
  return `${lines.join("\n")}\n\n${READ_ONLY_RULE}`;
}

// Inside Rex (the tracker set SPEC_LANE_META and a live Rex session is confirmed) ordinary and read-only lanes
// run as live interactive muse sessions in a Rex block; anything that stops that before the block starts falls back
// to the headless run. Full-access executor tasks always run headlessly without Rex placement or trust prompts.
async function runMuseLane(opts) {
  if (opts.fullAccess) {
    return runMuse(opts);
  }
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
    trustHandled: true,
  });
  // the TUI names its own session: keep it so --resume-last follows this run
  if (r.answer?.sessionId) { try { sessions.write(repoKey(), r.answer.sessionId, { subcommand: "task", at: new Date().toISOString(), cwd }); } catch {} }
  if (r.answer?.finalMessage != null) return { code: 0, signal: null, stdout: r.answer.finalMessage, stderr: "", timedOut: false };
  if (r.timedOut) return { code: null, signal: "SIGTERM", stdout: "", stderr: "", timedOut: true };
  const why = r.answer?.failed ? `the muse turn ended with ${r.answer.failed}` : r.failure ?? "the rex session failed";
  return { code: r.exit?.code || 1, signal: r.exit?.signal ?? null, stdout: "", stderr: `${why}\n`, timedOut: false };
}

function runMuse({ prompt, model, effort, readOnly, fullAccess = false, sessionId, timeoutSec }) {
  if (readOnly && fullAccess) {
    return Promise.reject(new Error("--read-only and --full-access are mutually exclusive"));
  }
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
    if (fullAccess) {
      args.push("--disable-sandbox");
    } else if (readOnly) {
      // --disable-write blocks only muse's non-shell writes. Read-only shell comes from the OS sandbox
      // below, so muse's own shell sandbox is turned off (a nested sandbox_apply fails).
      args.push("--disable-write", ...(process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec") && process.env.COMPANION_NO_SANDBOX !== "1" ? ["--disable-sandbox"] : []));
    }
    const useModel = model || DEFAULT_MODEL;
    if (useModel) args.push("--model", useModel);
    if (effort) args.push("--reasoning-effort", effort);
    if (sessionId) args.push("--session-id", sessionId);
    // OS-level read-only: --disable-write measured letting touch, redirects and python writes through.
    const [bin, argv] = sandboxedSpawn(MUSE_BIN, args, { readOnly, cwd: process.cwd(), label: "muse-companion", stateDirs: [".local/share/muse", ".config/muse", ".local/state/muse-zcode-plugin", ".cache"] });
    // detached: the CLI leads its own process group, so a timeout or a cancel stops the whole tree (tool shells too)
    const child = spawn(bin, argv, { cwd: process.cwd(), env: process.env, detached: true });
    superviseChild(child, {
      timeoutSec, idleSec: IDLE_TIMEOUT_SEC, label: "muse-companion",
      onClose: () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} },
    }).then(resolve, reject);
  });
}

async function finish(result, timeoutSec) {
  if (result.timedOut) {
    process.stderr.write(`muse-companion: muse run timed out after ${timeoutSec}s — partial output follows\n`);
    process.stdout.write(result.stdout);
    process.exit(TIMEOUT_EXIT);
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
    if (opts.readOnly && opts.fullAccess)
      die("--read-only and --full-access are mutually exclusive");
    if (opts.fullAccess && opts.resumeLast)
      die("--full-access and --resume-last are mutually exclusive");
    if (opts.resumeLast && opts.fresh)
      die("--resume-last and --fresh are mutually exclusive");
    const text = opts.positional.join(" ").trim();
    if (!text && !opts.resumeLast) die("task needs prompt text", true);
    checkApprovedSettings(opts.model || DEFAULT_MODEL, opts.effort, die);
    const repo = repoKey();
    let sessionId;
    if (opts.resumeLast) {
      sessionId = sessions.read(repo);
      if (!sessionId) die("no previous muse-companion session to resume");
    } else {
      sessionId = crypto.randomUUID();
    }
    if (opts.fullAccess) {
      fullAccessSessions.write(repo, sessionId, { subcommand: "task", fullAccess: true, at: new Date().toISOString(), cwd });
    } else {
      sessions.write(repo, sessionId, { subcommand: "task", at: new Date().toISOString(), cwd });
    }
    const accessLabel = opts.readOnly ? "read-only" : opts.fullAccess ? "full-access" : "write-capable";
    process.stderr.write(
      `muse-companion: task session=${sessionId}${opts.resumeLast ? " (resumed)" : ""} ${accessLabel} model=${opts.model || DEFAULT_MODEL || "default"} effort=${opts.effort || "default"} timeout=${opts.timeoutSec}s\n`
    );
    const basePrompt = text || "Continue from the previous session's state.";
    const prompt = opts.readOnly ? `${basePrompt}\n\n${READ_ONLY_RULE}` : basePrompt;
    const result = await runMuseLane({
      prompt,
      model: opts.model,
      effort: opts.effort,
      readOnly: opts.readOnly,
      fullAccess: opts.fullAccess,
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
