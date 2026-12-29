// decider: what bin/dispatch.mjs needs to hand one decision of an unattended build to a headless orchestrator session: the command
// template (with its placeholders), the prompt, the process handling (detached, one process group, killed on a timeout) and the
// result line a session leaves in its log. Pure helpers plus one process runner; no tracker call and no import of the dispatcher, so
// a test can build the command the dispatcher would run without running it.
import fs from "node:fs";
import { spawn } from "node:child_process";
import { PROC_TAG_ENV, newProcTag, stopTree } from "../companions/_shared/process-tree.mjs";
import { deciderConfig } from "../server/model-config.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const trim = (s, n = 300) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

// shell-quote one value for a /bin/sh command line; plain words stay bare
export const shq = (v) => (/^[\w@%+=:,./-]+$/.test(String(v)) ? String(v) : `'${String(v).replace(/'/g, `'\\''`)}'`);

// ---------------------------------------------------------------------------------------------------------------- the command

// Placeholders of a decider command template, each replaced by the shell-quoted value: the prompt file, the run id, the run's output dir,
// the directory of the plan, the plugin root (this checkout), the session's working directory, the tracker state dir, the session number.
export const PLACEHOLDERS = ["prompt_file", "run_id", "output_dir", "plan_dir", "plugin_dir", "cwd", "state_dir", "n"];
const PLACEHOLDER_RE = /(?<!\$)\{([a-z_]+)\}/g;

// Throws on a placeholder this does not know (a typo would otherwise reach the shell as literal text).
export function expandTemplate(template, vars) {
  return String(template).replace(PLACEHOLDER_RE, (whole, name) => {
    if (!PLACEHOLDERS.includes(name)) throw new Error(`unknown placeholder ${whole} in the decider command (known: ${PLACEHOLDERS.map((p) => `{${p}}`).join(" ")})`);
    return shq(vars[name] ?? "");
  });
}

// Only flags that `claude --help` lists (Claude Code 2.1.323). -p reads the prompt from stdin, so the command ends `< {prompt_file}`.
//   --plugin-dir          load this checkout's plugin for the session: the session's tracker server and skills are the dispatcher's own
//   --permission-mode dontAsk, --permission-prompts none
//                         nobody answers a prompt: whatever --allowedTools does not name is denied and nothing waits for an answer
//   --allowedTools        the tracker tools, file tools, Bash (lane commands, git), Skill and ToolSearch, and Agent (subagents, forced to Haiku 5.5)
//   --model, --effort     from server/models.json stages.decider (overridable in settings.json)
//   --disallowedTools     the questions and the publishing the skill forbids, and the rulings only the operator makes (a plan hold, a contract change, the hold policy, a test flag)
//   --add-dir             the run's output dir and the plan's dir (the known-issues file is written beside the plan)
//   --output-format stream-json --verbose
//                         a log of everything the session did (print mode asks for --verbose with stream-json)
export const ALLOWED_TOOLS = ["mcp__plugin_spec-workflow_review-tracker__*", "Read", "Grep", "Glob", "Bash", "Edit", "Write", "Skill", "ToolSearch", "Agent"];
export const DENIED_TOOLS = ["AskUserQuestion", "Bash(git push *)", "Bash(gh pr *)", "Bash(gh repo *)", "Bash(git worktree remove *)", "mcp__plugin_spec-workflow_review-tracker__answer_plan_hold", "mcp__plugin_spec-workflow_review-tracker__approve_contract_change", "mcp__plugin_spec-workflow_review-tracker__set_hold_policy", "mcp__plugin_spec-workflow_review-tracker__accept_test_flags"];

// The headless orchestrator defaults come from server/models.json (`stages.decider`, overridable in settings.json).
const _decider = deciderConfig();
export const DECIDER_MODEL = _decider.model;
export const DECIDER_EFFORT = _decider.effort;
export const DECIDER_SUBAGENT_MODEL = _decider.subagent_model;

export function defaultTemplate({ budgetUsd = null } = {}) {
  const cfg = deciderConfig();
  return [
    `CLAUDE_CODE_SUBAGENT_MODEL=${shq(cfg.subagent_model)} claude -p`,
    `--model ${shq(cfg.model)} --effort ${shq(cfg.effort)}`,
    "--plugin-dir {plugin_dir}",
    "--permission-mode dontAsk --permission-prompts none",
    `--allowedTools ${ALLOWED_TOOLS.map(shq).join(" ")}`,
    `--disallowedTools ${DENIED_TOOLS.map(shq).join(" ")}`,
    "--add-dir {output_dir} {plan_dir}",
    "--output-format stream-json --verbose",
    budgetUsd ? `--max-budget-usd ${shq(budgetUsd)}` : "",
    "< {prompt_file}",
  ].filter(Boolean).join(" ");
}

// ---------------------------------------------------------------------------------------------------------------- the prompt

// What a session is told to do for each kind of stop (the dispatcher's own stop kinds, see classify in dispatch.mjs).
const GUIDE = {
  gate:
    "Run this wave's gate through to its recorded verdict (section 2, steps 6 and 7 of the skill, and the rules in its section \"Unattended runs\"). open_wave_gate is idempotent: an earlier session may have left the cycle part done, so continue from impl_status.next and from `next_action {run_id: <gate_run_id>}`, and re-assign only the gate lanes that have not returned. That covers the carried findings, every gate lane's review (run in the foreground), reconcile_review, cross-examination, apply_consensus, adjudication under the realism rule, finding_checks and bundles, the new tasks the adopted findings need, and record_wave_gate. After record_wave_gate returns, append any new deferred findings to the known-issues file and link each adopted non-required finding as section 2, step 8 describes. Reuse existing rows on resume. Then stop. Do not route the next wave and do not close the run.",
  replan:
    "A task has repeated review findings. Follow section 2, step 4, \"Replan\", with the unattended rules: read the attest output of each listed finding (the output_file paths are in the replan list above) and the diff it judged, write the one rule the findings break as a rule about behaviour, and call assign_lane_iteration for the task with that rule as operator_note (up to 8000 characters; tell the executor to audit every place the rule applies and to fix the rule, not the instance). Do not assign a narrow fix for the newest finding. When the pending call is route_wave (the task came back as returned and is among its candidates), call route_wave with the listed candidates first, then assign the replan task in the new wave with the note. Do not launch the command the call returns: the dispatcher does. Stop after the assignment.",
  lane_failed:
    "A lane has no live worker and no result. Call reset_lane for the lane the next action names, then assign_lane_iteration for its task (a reset lane keeps showing the same \"reset_lane then assign_lane_iteration\" hint until it is assigned again; if impl_status.replan lists the task, the assignment also needs the rule as operator_note). Do not launch the command the assignment returns: the dispatcher does. If the dispatch log (<output_dir>/dispatch.log) shows that an earlier session already reset this lane for the same cause, call pause_impl_run instead.",
  merge_failed:
    "The wave merge failed as a whole, or needs a retry. Read the error in the merge's result file and its wave-merge.err (impl_status.waves[].merge_assigned names both). For a cause that can pass on a second run (a killed process, a lock, a timeout) call assign_wave_merge again, or retry_wave_verification when impl_status.next names it, and stop: the dispatcher launches the command and records the merge. For a cause that needs the operator (a broken base, a full disk, missing credentials, a check that cannot run) call pause_impl_run with it.",
  worker_gone:
    "A worker vanished: it is not running and left nothing to record. For an attester whose output is missing, call assign_lane_attest again for its lane. For the wave merge, call assign_wave_merge again. Do not launch the command: the dispatcher does. If the same worker already vanished once in an earlier session (see the dispatch log), call pause_impl_run.",
  close:
    "The tracker offers close_impl_run outcome=complete. Close the run as section 2, step 8 describes. The QA pass of section 4 cannot run here (no operator, no browser): skip it, and put \"QA pass not run (unattended)\" with the user-visible ACs in the close reason. Call close_impl_run outcome=complete, then print the final message the skill lists (report path, integration branch, git log, known issues, ready time, residue), saying that the QA pass was not run and which flows the operator should try before merging.",
  idle:
    "The run is open, impl_status names no next action and no worker is running. Read impl_status and the run's events to find out why. If one step is plainly available, take it. Otherwise call pause_impl_run with what you found.",
  decision:
    "impl_status names a step that needs judgement and no other rule here covers it (for example a route_wave proposal backed by a recorded Must Fix or failed approved check, or one that routed nothing). Take exactly that step as section 2 describes it, within the rules in \"Unattended runs\". Defer optional findings as known issues and route any operator-selected tasks already on the board. If you cannot, call pause_impl_run with the reason.",
};

// ctx: {runId, n, maxDecisions, kind, reason, st (impl_status), skillPath, serverVersion, cwd}. Plain text, one decision per prompt.
export function buildPrompt(ctx) {
  const { runId, n, maxDecisions, kind, reason, st, skillPath, serverVersion, cwd } = ctx;
  const pending = (st.next_actions ?? []).filter((a) => !a.mechanical);
  const where = st.workspace ? `workspace ${st.workspace} (repos: ${Object.keys(st.repos ?? {}).join(", ") || "none"})` : `repo ${st.repo ?? cwd}`;
  const lines = [
    "You are a headless decider for an unattended spec-ralph build. No operator is present and none will answer: never ask a question and never wait for input. Take the ONE decision below, then exit.",
    "",
    `Run: ${runId} (${where})`,
    `Plan: ${st.plan_path ?? "(unknown)"}`,
    `Run output dir: ${st.output_dir}`,
    `Wave ${st.wave} of cap ${st.wave_cap}; integration branch ${st.integration_branch ?? "(one per repo)"}; gate run ${st.gate_run_id ?? "(none yet)"}`,
    `This is decider session ${n} of at most ${maxDecisions} for this run. The dispatcher (bin/dispatch.mjs) is waiting for you and keeps the mechanical work: it assigns, launches and records lane iterations, attesters and wave merges, and routes waves that need no judgement.`,
    "",
    "How to start",
    `1. Load the spec-ralph skill (the Skill tool, skill "spec-workflow:spec-ralph"; if it does not load, read ${skillPath}) and follow its section "Unattended runs" with the sections it points to. Skip section 0 and section 1: the run exists, so never call create_impl_run.`,
    "2. Load the tracker tools with ToolSearch (mcp__plugin_spec-workflow_review-tracker__*). Call list_runs {} once: if its server_version is older than " + (serverVersion ?? "the dispatcher's server") + ", this session's tracker is not the dispatcher's: change nothing and exit (the dispatcher pauses the run when two sessions in a row change nothing).",
    `3. Call impl_status {run_id: "${runId}"} and check the decision below is still pending. If something already settled it, do nothing and exit.`,
    "",
    "The pending decision",
    `Kind: ${kind}`,
    `Stop reason: ${reason}`,
    "next_actions with mechanical false (this is the decision; the dispatcher takes the mechanical ones):",
    JSON.stringify(pending, null, 2),
  ];
  if ((st.replan ?? []).length) lines.push("", "replan (from impl_status; read each output_file):", JSON.stringify(st.replan, null, 2));
  lines.push(
    "",
    "What to do",
    (GUIDE[kind] ?? GUIDE.decision).replace(/<output_dir>/g, st.output_dir).replace(/<gate_run_id>/g, st.gate_run_id ?? "the gate run"),
    "",
    "Rules for this session",
    "- Take exactly this decision and nothing else. Do not start the next wave, and do not close the run unless the decision is the close.",
    "- Never ask the operator anything. When you cannot go on within the rules of \"Unattended runs\", call pause_impl_run {run_id, reason} with the specific reason and exit: that stops the dispatcher cleanly and leaves the run for the operator.",
    "- Do not run an executor, attester or merge command that assign_lane_iteration, assign_lane_attest, assign_wave_merge or retry_wave_verification returns. The dispatcher launches it after you exit; until then the lane may read starting or interrupted in impl_status, which is expected: do not reset it.",
    "- The commands of the gate's own lanes (assign_task) are yours: run each in the foreground, one Bash call per lane, all calls of one step in a single message so they run in parallel, with the Bash timeout set to the maximum. Do not use background tasks and do not end the session while a lane you started is running.",
    "- Never git push, never run gh, never remove a worktree, never edit a tracker file or a lane worktree by hand.",
    "- Finish with one short paragraph: what you decided and which calls you made.",
  );
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------------------------------------------- the process

// SIGTERM to the process group, its descendants, and tagged orphans; SIGKILL survivors after graceMs
export async function stopGroup(pid, graceMs = 10_000, { tag = null, startedAt = null } = {}) {
  await stopTree({ pid, pgid: pid, tag, graceMs, startedAt });
}

// Runs `command` with /bin/sh in its own process group: stdin is the prompt file, stdout and stderr go to the log file. A timeout,
// stop(), or normal exit kills the whole group and any escaped descendants/orphans. Resolves {exit, signal, timed_out, stopped, duration_ms, pid, error?}; never rejects.
export function runSession({ command, cwd, env, promptFile, logFile, timeoutMs, graceMs = 10_000 }) {
  const t0 = Date.now();
  const handle = { pid: null, killNow: () => {}, stop: async () => {}, done: null };
  const inFd = fs.openSync(promptFile, "r");
  const logFd = fs.openSync(logFile, "a");
  const tag = newProcTag();
  const childEnv = { ...(env ?? process.env), [PROC_TAG_ENV]: tag };
  let child;
  try {
    child = spawn("/bin/sh", ["-c", command], { cwd, env: childEnv, detached: true, stdio: [inFd, logFd, logFd] });
  } catch (e) {
    fs.closeSync(inFd); fs.closeSync(logFd);
    handle.done = Promise.resolve({ exit: null, signal: null, timed_out: false, stopped: false, duration_ms: 0, pid: null, error: e.message });
    return handle;
  }
  fs.closeSync(inFd); fs.closeSync(logFd);
  handle.pid = child.pid;
  let timedOut = false;
  let stopped = false;
  let kill = null;
  const killOnce = (why) => { if (!kill) { if (why === "timeout") timedOut = true; else stopped = true; kill = stopGroup(child.pid, graceMs, { tag, startedAt: t0 }); } return kill; };
  handle.stop = () => killOnce("stop");
  handle.killNow = () => { void stopTree({ pid: child.pid, pgid: child.pid, tag, sigkillOnly: true, startedAt: t0 }); };
  const timer = setTimeout(() => killOnce("timeout"), timeoutMs);
  handle.done = new Promise((resolve) => {
    const end = async (exit, signal, error) => {
      clearTimeout(timer);
      if (kill) await kill; // the group is gone before the dispatcher goes on
      else if (child.pid) await stopTree({ pid: null, pgid: child.pid, tag, graceMs, startedAt: t0 });
      resolve({ exit, signal, timed_out: timedOut, stopped, duration_ms: Date.now() - t0, pid: child.pid, ...(error ? { error } : {}) });
    };
    child.on("error", (e) => end(null, null, e.message));
    child.on("exit", (code, signal) => end(code, signal));
  });
  return handle;
}

// The result line of a stream-json log ({"type":"result", total_cost_usd, num_turns, is_error, subtype}), or null: the log is the
// session's own and may be anything.
export function sessionResult(logFile) {
  try {
    const size = fs.statSync(logFile).size;
    const len = Math.min(size, 262144);
    const fd = fs.openSync(logFile, "r");
    const buf = Buffer.alloc(len);
    try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
    const rows = buf.toString("utf8").split("\n");
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i].trim();
      if (!row.startsWith("{") || !row.includes('"result"')) continue;
      let v;
      try { v = JSON.parse(row); } catch { continue; }
      if (v?.type !== "result") continue;
      return { cost_usd: typeof v.total_cost_usd === "number" ? v.total_cost_usd : null, turns: Number.isInteger(v.num_turns) ? v.num_turns : null, is_error: v.is_error === true, subtype: typeof v.subtype === "string" ? v.subtype : null };
    }
  } catch {}
  return null;
}
