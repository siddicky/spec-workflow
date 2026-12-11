#!/usr/bin/env node
// agy-companion.mjs — shared runtime for the Antigravity CLI (agy) lane companion.
// Wraps headless `agy --input-format stream-json --output-format stream-json` for code reviews and delegated tasks.
// A successful run's stdout is always agy's final answer, verbatim.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseIdleSeconds } from "../../../_shared/idle-heartbeat.mjs";
import { checkApprovedSettings, resolveReviewTarget, repoKey, sessionState, superviseChild, TIMEOUT_EXIT } from "../../../_shared/companion-core.mjs";
import { sandboxedSpawn } from "../../../_shared/read-only-sandbox.mjs";
import { rexLaneContext, runInRex, laneFiles, RexUnavailable, shq as rexShq, REX_TURN_END } from "../../../_shared/rex-lane.mjs";
import { ensureAgyLaneServer } from "../../../_shared/lane-mcp.mjs";

const AGY_BIN = process.env.AGY_BIN || "agy";
// Reviews and builds run on the owner's chosen model unless a caller passes --model.
// AGY_COMPANION_MODEL overrides; set it to "" to use agy's own default.
const DEFAULT_MODEL = process.env.AGY_COMPANION_MODEL ?? "gemini-4-neon-medium";
const EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"];
const SCOPES = ["auto", "working-tree", "branch"];
// Deny rules apply in every mode, including always-proceed, blocking built-in write/edit tools.
// OS-level read-only (sandbox-exec on macOS) backs this up for shell commands.
const READ_ONLY_DENY_RULES = [
  "write_file",
  "edit_file",
  "notebook_edit",
  "multi_replace_file_content",
  "replace_file_content",
  "write_to_file",
  "sed_file",
];
const DEFAULT_TIMEOUT_SEC = 1800;
let IDLE_TIMEOUT_SEC = 0; // --idle-timeout-sec (0 = off)
const STATE_DIR =
  process.env.AGY_PLUGIN_STATE_DIR ||
  path.join(os.homedir(), ".local", "state", "agy-zcode-plugin");
const sessions = sessionState(STATE_DIR);

function usage() {
  return [
    "Usage: agy-companion.mjs <subcommand> [args...]",
    "",
    "Subcommands:",
    "  review [--wait|--background] [--base <ref>] [--scope auto|working-tree|branch]",
    "         [--model <id>] [--effort none|low|medium|high|xhigh|max] [--timeout-sec <n>] [--idle-timeout-sec <n>]",
    "      Review local git state (working tree or vs a base ref). No focus text.",
    "  adversarial-review [--wait|--background] [--base <ref>] [--scope ...] [focus ...]",
    "      Same target selection as review, with adversarial framing and focus text.",
    "  task [--read-only|--full-access] [--resume-last|--fresh] [--model <id>] [--effort <level>]",
    "       [--mcp-config <file>] [--timeout-sec <n>] [--idle-timeout-sec <n>] <prompt text>",
    "      Forward a delegated prompt to a fresh headless agy run.",
    "",
    "Accepted no-ops (execution is controlled orchestrator-side): --wait, --background.",
    "Effort levels: " + EFFORTS.join("|") + ". Default model: " + (DEFAULT_MODEL || "agy's own"),
  ].join("\n");
}

function die(message, showUsage = false) {
  process.stderr.write(`agy-companion: ${message}\n`);
  if (showUsage) process.stderr.write(usage() + "\n");
  process.exit(1);
}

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
    fullAccess: false,
    mcpConfig: null,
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
      case "--mcp-config":
        if (!allowTaskFlags) die(`unknown flag ${a} for this subcommand`);
        opts.mcpConfig = takeVal(a);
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

export function readOnlySettings(cwd) {
  return {
    toolPermission: "always-proceed",
    trustedWorkspaces: [cwd],
    permissions: { deny: READ_ONLY_DENY_RULES },
  };
}

// Stage a worktree-local .agents/mcp_config.json when --mcp-config is passed for an executor lane.
// Returns a cleanup callback; skips with a warning if the worktree already has one so repo files are never clobbered.
function stageWorktreeMcp(cwd, mcpConfig) {
  if (!mcpConfig) return () => {};
  const agentsDir = path.join(cwd, ".agents");
  const target = path.join(agentsDir, "mcp_config.json");
  if (fs.existsSync(target)) {
    process.stderr.write(`agy-companion: ${target} already exists; skipping QA MCP staging\n`);
    return () => {};
  }
  const createdDir = !fs.existsSync(agentsDir);
  try {
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.copyFileSync(mcpConfig, target);
  } catch (e) {
    process.stderr.write(`agy-companion: could not stage QA MCP config (${e.message})\n`);
    return () => {};
  }
  return () => {
    try { fs.rmSync(target, { force: true }); } catch {}
    if (createdDir) {
      try { fs.rmdirSync(agentsDir); } catch {}
    }
  };
}

// agy loads global hooks from ~/.gemini/config/hooks.json. We merge a single named hook ("spec-workflow-lane")
// that acts only when SPEC_LANE_TURN_END is set in the lane's env, leaving ordinary agy sessions untouched.
export function agyHookConfig(turnEndScript = REX_TURN_END, node = process.execPath) {
  const cmd = `if [ -n "\${SPEC_LANE_TURN_END-}" ]; then ${rexShq(node)} ${rexShq(turnEndScript)} "$SPEC_LANE_TURN_END"; else { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi; printf '{}\\n'`;
  return {
    Stop: [{ type: "command", command: cmd, timeout: 10 }],
  };
}

function ensureAgyHook() {
  const dir = process.env.AGY_CONFIG_DIR || path.join(os.homedir(), ".gemini", "config");
  const file = path.join(dir, "hooks.json");
  const desired = agyHookConfig();
  try {
    let existing = {};
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (raw && typeof raw === "object" && !Array.isArray(raw)) existing = raw;
    }
    if (JSON.stringify(existing["spec-workflow-lane"]) === JSON.stringify(desired)) return;
    const next = { ...existing, "spec-workflow-lane": desired };
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
    fs.renameSync(tmp, file);
  } catch (e) {
    throw new RexUnavailable(`could not install the agy turn-end hook (${e.message})`);
  }
}

// Read the final assistant message from an agy transcript.jsonl file (written by the Stop hook payload).
function transcriptLastMessage(transcriptPath) {
  if (!transcriptPath) return null;
  try {
    const lines = fs.readFileSync(transcriptPath, "utf8").split("\n").filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      let row;
      try { row = JSON.parse(lines[i]); } catch { continue; }
      const text =
        (typeof row?.response === "string" && row.response) ||
        (typeof row?.text === "string" && row.text) ||
        (typeof row?.content === "string" && row.content) ||
        null;
      if (text && (row?.role === "assistant" || row?.type === "agent_response" || row?.step_type === "agent_response")) {
        return text;
      }
    }
  } catch {}
  return null;
}

export function pickAgyEvents(events) {
  const stop = events.find((p) => p?.hookEventName === "Stop");
  if (!stop) return null;
  const reason = stop.terminationReason ?? "";
  if (reason && reason !== "NO_TOOL_CALL" && reason !== "INJECTED_RESPONSE") {
    return {
      finalMessage: "",
      status: reason === "USER_CANCELED" ? "CANCELED" : "ERROR",
      error: stop.error || `terminated with ${reason}`,
      conversationId: stop.conversationId ?? null,
    };
  }
  const msg =
    (typeof stop.lastAssistantMessage === "string" && stop.lastAssistantMessage) ||
    transcriptLastMessage(stop.transcriptPath) ||
    "";
  return {
    finalMessage: msg,
    status: "SUCCESS",
    error: null,
    conversationId: stop.conversationId ?? null,
  };
}

async function runAgyLane(opts) {
  if (opts.readOnly) ensureAgyLaneServer(AGY_BIN);
  const ctx = rexLaneContext();
  if (ctx) {
    try {
      return await runAgyRex(ctx, opts);
    } catch (e) {
      if (!(e instanceof RexUnavailable)) throw e;
      process.stderr.write(`agy-companion: rex: ${e.message} — running headless\n`);
    }
  }
  return runAgy(opts);
}

async function runAgyRex(ctx, { prompt, model, effort, readOnly, fullAccess, mcpConfig, resumeSessionId, timeoutSec }) {
  ensureAgyHook();
  const files = laneFiles(ctx.meta);
  const cwd = process.cwd();
  const cleanupMcp = readOnly ? () => {} : stageWorktreeMcp(cwd, mcpConfig);
  const args = [];
  const useModel = model || DEFAULT_MODEL;
  if (useModel) args.push("--model", useModel);
  if (effort) args.push("--effort", effort);
  if (resumeSessionId) args.push("--conversation", resumeSessionId);
  if (readOnly) {
    args.push("--settings", JSON.stringify(readOnlySettings(cwd)));
  } else if (fullAccess) {
    args.push("--dangerously-skip-permissions");
    args.push("--settings", JSON.stringify({ trustedWorkspaces: [cwd] }));
  } else {
    args.push("--mode", "accept-edits");
    args.push("--settings", JSON.stringify({ trustedWorkspaces: [cwd] }));
  }
  args.push("--prompt-interactive", prompt);
  const [bin, argv] = sandboxedSpawn(AGY_BIN, args, {
    readOnly,
    cwd,
    label: "agy-companion",
    stateDirs: [".gemini", ".local/state/agy-zcode-plugin", ".cache"],
  });
  try {
    const r = await runInRex(ctx, {
      cli: "agy",
      cmd: bin,
      args: argv,
      env: { ...process.env, SPEC_LANE_TURN_END: files.events },
      cwd,
      timeoutSec,
      idleTimeoutSec: IDLE_TIMEOUT_SEC,
      pick: (events) => pickAgyEvents(events),
      fallback: null,
      keepAlive: readOnly || Boolean(process.env.SPEC_RALPH_CHILD_PIDFILE),
      resumeHint: resumeSessionId ? `cd ${rexShq(cwd)} && agy --conversation ${resumeSessionId}` : `cd ${rexShq(cwd)} && agy`,
      cliSessionId: resumeSessionId ?? null,
    });
    if (r.answer) {
      const envelope = {
        event: "result",
        result: {
          conversation_id: r.answer.conversationId ?? resumeSessionId ?? "",
          status: r.answer.status ?? "SUCCESS",
          response: r.answer.finalMessage ?? "",
          ...(r.answer.error ? { error: r.answer.error } : {}),
        },
      };
      return { code: 0, signal: null, stdout: JSON.stringify(envelope) + "\n", stderr: "", timedOut: false };
    }
    if (r.timedOut) return { code: null, signal: "SIGTERM", stdout: "", stderr: "", timedOut: true };
    return { code: r.exit?.code || 1, signal: r.exit?.signal ?? null, stdout: "", stderr: `${r.failure ?? "the rex session failed"}\n`, timedOut: false };
  } finally {
    cleanupMcp();
  }
}

function runAgy({ prompt, model, effort, readOnly, fullAccess, mcpConfig, resumeSessionId, timeoutSec }) {
  return new Promise((resolve, reject) => {
    const cwd = process.cwd();
    const cleanupMcp = readOnly ? () => {} : stageWorktreeMcp(cwd, mcpConfig);
    const args = [
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--disable-slash-commands",
    ];
    const useModel = model || DEFAULT_MODEL;
    if (useModel) args.push("--model", useModel);
    if (effort) args.push("--effort", effort);
    if (resumeSessionId) args.push("--conversation", resumeSessionId);
    if (readOnly) {
      args.push("--settings", JSON.stringify(readOnlySettings(cwd)));
    } else if (fullAccess) {
      args.push("--dangerously-skip-permissions");
      args.push("--settings", JSON.stringify({ trustedWorkspaces: [cwd] }));
    } else {
      args.push("--mode", "accept-edits");
      args.push("--settings", JSON.stringify({ trustedWorkspaces: [cwd] }));
    }
    const [bin, argv] = sandboxedSpawn(AGY_BIN, args, {
      readOnly,
      cwd,
      label: "agy-companion",
      stateDirs: [".gemini", ".local/state/agy-zcode-plugin", ".cache"],
    });
    const child = spawn(bin, argv, { cwd, env: process.env, detached: true });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ event: "user", message: { content: prompt } }) + "\n");
    superviseChild(child, {
      timeoutSec,
      idleSec: IDLE_TIMEOUT_SEC,
      label: "agy-companion",
      onClose: cleanupMcp,
    }).then(resolve, reject);
  });
}

// Parse `--output-format stream-json` NDJSON output (or a single `--output-format json` envelope).
// Returns { conversationId, status, response, error, usage, model } or null when no valid payload is present.
export function parseAgyStream(stdout) {
  const s = String(stdout ?? "").trim();
  if (!s) return null;
  let conversationId = null;
  let model = null;
  let resultEvent = null;
  const deltas = [];
  for (const rawLine of s.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (!obj || typeof obj !== "object") continue;
    if (obj.event === "init") {
      if (typeof obj.conversation_id === "string" && obj.conversation_id) conversationId = obj.conversation_id;
      if (typeof obj.init?.model === "string" && obj.init.model) model = obj.init.model;
    } else if (obj.event === "step_update") {
      const su = obj.step_update;
      if (typeof su?.conversation_id === "string" && su.conversation_id) conversationId = su.conversation_id;
      if (su?.step_type === "agent_response" && typeof su.text_delta === "string") deltas.push(su.text_delta);
    } else if (obj.event === "result" && obj.result && typeof obj.result === "object") {
      resultEvent = obj.result;
    } else if (!obj.event && typeof obj.status === "string" && ("response" in obj || "error" in obj)) {
      // Single JSON envelope (`--output-format json`)
      resultEvent = obj;
    }
  }
  if (!resultEvent) return null;
  const finalId = (typeof resultEvent.conversation_id === "string" && resultEvent.conversation_id) || conversationId;
  const response = typeof resultEvent.response === "string" ? resultEvent.response : deltas.join("");
  return {
    conversationId: finalId || null,
    status: typeof resultEvent.status === "string" ? resultEvent.status : null,
    response,
    error: typeof resultEvent.error === "string" ? resultEvent.error : null,
    usage: resultEvent.usage && typeof resultEvent.usage === "object" ? resultEvent.usage : null,
    model,
  };
}

// Pure outcome classifier (testable without spawning agy).
export function judgeRun(result, timeoutSec) {
  const notes = [];
  const parsed = parseAgyStream(result.stdout);
  if (parsed?.usage) {
    notes.push("SPEC_FLOW_TELEMETRY " + JSON.stringify({ provider: "agy", usage: parsed.usage }));
  }
  if (parsed?.model) notes.push(`agy-companion: model=${parsed.model}`);
  const text = parsed ? parsed.response : "";
  if (result.timedOut) {
    return {
      code: TIMEOUT_EXIT,
      text,
      conversationId: parsed?.conversationId ?? null,
      notes: [...notes, `agy-companion: agy run timed out after ${timeoutSec}s — partial output follows`],
    };
  }
  if (result.code !== 0) {
    const how = result.signal ? ` (signal ${result.signal})` : "";
    const tail = (result.stderr || "").trim().split("\n").slice(-10).join("\n");
    const errDetail = parsed?.error || "";
    const detail = [tail, errDetail].filter(Boolean).join("\n");
    return {
      code: result.code || 1,
      text,
      conversationId: parsed?.conversationId ?? null,
      notes: [...notes, `agy-companion: agy exited with code ${result.code ?? "unknown"}${how}${detail ? `\n${detail}` : ""}`],
    };
  }
  if (!parsed) {
    return {
      code: 1,
      text: "",
      conversationId: null,
      notes: [...notes, "agy-companion: agy exited 0 without a stream-json result event"],
    };
  }
  if (parsed.status !== "SUCCESS") {
    return {
      code: 1,
      text,
      conversationId: parsed.conversationId,
      notes: [...notes, `agy-companion: agy finished with status=${parsed.status ?? "unknown"}${parsed.error ? `: ${parsed.error}` : ""}`],
    };
  }
  if (!text.trim()) {
    return {
      code: 1,
      text: "",
      conversationId: parsed.conversationId,
      notes: [...notes, "agy-companion: agy finished with an empty answer"],
    };
  }
  return { code: 0, text, conversationId: parsed.conversationId, notes };
}

async function finish(result, timeoutSec) {
  const j = judgeRun(result, timeoutSec);
  for (const n of j.notes) process.stderr.write(n + "\n");
  if (j.text) process.stdout.write(j.text);
  if (j.code !== 0) process.exit(j.code);
  return j;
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
    if (opts.positional.length > 0 && sub === "review") {
      die("review takes no focus text — use adversarial-review for focus", true);
    }
    const target = resolveReviewTarget(opts, die);
    const focus = sub === "adversarial-review" && opts.positional.length > 0 ? opts.positional.join(" ") : null;
    const prompt = buildReviewPrompt({
      cwd,
      target,
      adversarial: sub === "adversarial-review",
      focus,
    });
    process.stderr.write(
      `agy-companion: review scope=${target.kind}${target.base ? ` base=${target.base}` : ""} model=${opts.model || DEFAULT_MODEL || "default"} effort=${opts.effort || "default"} timeout=${opts.timeoutSec}s\n`
    );
    const result = await runAgyLane({
      prompt,
      model: opts.model,
      effort: opts.effort,
      readOnly: true,
      fullAccess: false,
      mcpConfig: null,
      resumeSessionId: null,
      timeoutSec: opts.timeoutSec,
    });
    await finish(result, opts.timeoutSec);
    return;
  }

  if (sub === "task") {
    const opts = parseArgs(argv, { allowTaskFlags: true });
    if (opts.resumeLast && opts.fresh) die("--resume-last and --fresh are mutually exclusive");
    if (opts.fullAccess && opts.readOnly) die("--full-access and --read-only are mutually exclusive");
    const text = opts.positional.join(" ").trim();
    if (!text && !opts.resumeLast) die("task needs prompt text", true);
    const repo = repoKey();
    let resumeSessionId = null;
    if (opts.resumeLast) {
      resumeSessionId = sessions.read(repo);
      if (!resumeSessionId) die(`no previous agy-companion session to resume for ${repo}`);
    }
    process.stderr.write(
      `agy-companion: task repo=${repo} ${resumeSessionId ? `(resumed ${resumeSessionId})` : "fresh"} ${opts.readOnly ? "read-only" : opts.fullAccess ? "full-access" : "write-capable"} model=${opts.model || DEFAULT_MODEL || "default"} effort=${opts.effort || "default"} timeout=${opts.timeoutSec}s\n`
    );
    checkApprovedSettings(opts.model || DEFAULT_MODEL, opts.effort, die);
    const result = await runAgyLane({
      prompt: text || "Continue from the previous session's state.",
      model: opts.model,
      effort: opts.effort,
      readOnly: opts.readOnly,
      fullAccess: opts.fullAccess,
      mcpConfig: opts.mcpConfig,
      resumeSessionId,
      timeoutSec: opts.timeoutSec,
    });
    const judged = await finish(result, opts.timeoutSec);
    if (judged.conversationId && judged.code === 0) {
      try {
        sessions.write(repo, judged.conversationId, {
          subcommand: "task",
          at: new Date().toISOString(),
          cwd,
        });
      } catch {
        // State persistence is best-effort; the answer is already written to stdout.
      }
    }
    return;
  }

  die(`unknown subcommand '${sub}'`, true);
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) main().catch((err) => die(err && err.message ? err.message : String(err)));
