#!/usr/bin/env node
// dispatch: continues an unattended spec-ralph build run without a live chat session: it takes the mechanical steps itself and, at a
// step that needs judgement, starts a headless orchestrator session (the decider) for that one decision.
//
//   node bin/dispatch.mjs --run <run_id> [--state-dir <dir>] [--once] [--max-actions N] [--poll-sec S] [--dry-run]
//                         [--no-decider | --decider '<command template>'] [--max-decisions N] [--decider-timeout-sec S]
//                         [--decider-budget-usd N]
//
// The dispatcher itself makes no model call. It is a client of the tracker server, spoken to over MCP stdio like any other. Each round
// it reads impl_status and does what next_actions marks mechanical (route_wave with candidates, assign or record a lane iteration,
// assign or record a lane attest, assign or record a wave merge), one call at a time. An assign call returns the command of a worker
// (executor, attester, merge runner): it is launched here, detached, the way the skill has the orchestrator launch it
// (`/bin/sh -c <command>`; the command carries its own cwd, output files and redirections), and the matching record call is made once
// the worker is done. The dispatcher keeps no plan of its own: every round starts from impl_status, so a dispatcher that was killed,
// or a worker a chat session launched, is picked up the same way.
//
// It only acts when the run is open, unauthorized work is never started (impl_status.unattended must be true, checked every round) and
// the run is not paused. It never calls close_impl_run, a gate tool, resolve_*, reset_lane, set_unattended, set_run_executor or unpause_impl_run itself;
// the one tracker call it makes beyond the mechanical ones is pause_impl_run, when two decider sessions in a row change nothing.
//
// A step that is not mechanical (the wave gate, a task with a replan signal, a lane to reset, a failed merge, a route_wave that needs a
// proposal, a worker that vanished, an idle run, the close as `complete`) goes to the decider unless --no-decider (or --once, which only
// does mechanical work) is given. The decider is a command run in the repo (the workspace root of a multi-repo run) with the prompt on
// stdin or in {prompt_file}: by default the Claude Code CLI in print mode, loading this checkout's plugin and told to take that ONE
// decision under the "Unattended runs" rules of the spec-ralph skill (bin/decider.mjs holds the command and the prompt). While it runs
// the dispatcher makes no tracker call and only waits; detached workers of other lanes keep running and stay unrecorded until it
// returns. It then launches the worker commands the session assigned and did not start (an assign call's command is kept in
// impl_status: lanes[].launch, lanes[].attest.command, waves[].merge_assigned.command), reads impl_status again and goes on.
//
// What stays with the operator, with or without a decider (the dispatcher stops, writes dispatch-stop.json and exits): a pause (also
// the decider's own pause_impl_run, which is how a session says it cannot go on), unattended revoked, a remote hold, the close with
// an outcome other than complete (the wave cap, an abort), --max-decisions reached, and two decider sessions in a row that left the
// same decision pending (the run is paused with a reason and the exit code is 2).
//
// Flags. The run is found by the tracker's own index (--state-dir, else REVIEW_TRACKER_STATE_DIR, else the plugin launcher's default
// ${XDG_STATE_HOME:-~/.local/state}/review-tracker; the decider session gets the same directory). --once: one pass, each action that is
// ready when it starts at most once (an assign launches its worker and does not wait for it), then exit: for a cron or launchd tick; it
// never starts a decider. --max-actions N: stop after N tool calls that change the run (route, assign, record). --poll-sec S: how
// often impl_status is read while workers run (default 15; a worker that exits wakes it at once). --dry-run: read impl_status only,
// print what it would do (the decider command included), write nothing.
// Decider: --no-decider stops at every decision as before. --decider '<template>' (else env SPEC_RALPH_DECIDER, else the default
// command) is run with /bin/sh -c; {prompt_file} {run_id} {output_dir} {plan_dir} {plugin_dir} {cwd} {state_dir} {n} are replaced by
// shell-quoted values, and the session's environment has REVIEW_TRACKER_STATE_DIR, SPEC_RALPH_RUN_ID, SPEC_RALPH_PROMPT_FILE,
// SPEC_RALPH_OUTPUT_DIR, SPEC_RALPH_DECISION and SPEC_RALPH_STOP_KIND. --max-decisions N (default 30): sessions for this run in all
// (counted from the decider-<n>.log files in the run dir, so a restarted dispatcher does not start the count again).
// --decider-timeout-sec S (default 3600): a session still running after S seconds is killed with its process group.
// The default command reads stages.decider (model, effort, subagent_model) from server/models.json (overridable in settings.json).
// --decider-budget-usd (no default) adds --max-budget-usd to the default command only.
//
// Workers: an assign call returns a shell command; it is run as `/bin/sh -c <command>`, detached (its own session, stdio ignored),
// in the dispatcher's cwd and environment with PATH led by the dispatcher's own node (the commands begin with a bare `node`).
// Export CODEX_COMPANION_MODEL and the like in the dispatcher's environment, as the skill does before a launch. A running worker
// is told apart as follows: a lane iteration by the tracker (lanes[].reported_status and procs), the wave merge by its merge.pid
// and result.json, an attester by a process record the dispatcher writes beside its output (attest-<n>.pid) and, for an attester
// someone else launched, by the ATTEST line of its output; one with no sign of life and no output is "gone" after a wait.
//
// One dispatcher per run: <run dir>/dispatch.lock {pid, host, lstart, started_at, run_id}, O_EXCL, a holder that is dead on this
// host is stale. The run dir is impl_status.output_dir. It holds dispatch.log (JSON lines, one per action; a decider session adds a
// start row, a launch row per worker it left unlaunched and an end row with its exit code, duration and the stop before and after),
// decider-<n>.prompt.md and decider-<n>.log (the session's stdin and its stdout and stderr) and, after every stop, dispatch-stop.json
// {at, reason, next_actions, last_action}.
//
// Exit: 0 stopped (at a decision, a pause, the close, --once, --max-actions, --max-decisions, a signal), 2 error (usage, tracker
// error, a record call the tracker refused, a lock held by another dispatcher, no progress after two decider sessions), 3 the run is
// not authorized for unattended work.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { holdTimeoutOf } from "../server/hold-policy.mjs";
import { isLive, readRecord } from "./lane-iter.mjs";
import { buildPrompt, defaultTemplate, expandTemplate, runSession, sessionResult } from "./decider.mjs";

const RT_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SERVER = path.join(RT_ROOT, "server", "review-tracker.mjs");
const PLUGIN_ROOT = path.dirname(RT_ROOT);
const SKILL = path.join(PLUGIN_ROOT, "skills", "spec-ralph", "SKILL.md");
const START_WAIT_MS = 120_000; // a launched worker may take this long to show itself (the tracker's own "starting" window)
const FOREIGN_ATTEST_WAIT_MS = (1800 + 60) * 1000; // an attester nobody here launched: the companion's own timeout, plus slack
const CALL_TIMEOUT_MS = 10 * 60 * 1000;
const TRANSIENT = /modified by another process|changed while recording/; // a second writer (a live session) won the race: nothing was changed
const NO_PROGRESS_TRIES = 2; // decider sessions in a row that leave the same decision pending before the run is paused

const USAGE = "usage: node bin/dispatch.mjs --run <run_id> [--state-dir <dir>] [--once] [--max-actions N] [--poll-sec S] [--dry-run] [--no-decider | --decider '<command template>'] [--max-decisions N] [--decider-timeout-sec S] [--decider-budget-usd N]";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const trim = (s, n = 300) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const exists = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

function parseArgs(argv, env = process.env) {
  const o = { run: null, stateDir: null, once: false, maxActions: Infinity, pollMs: 15_000, dryRun: false, noDecider: false, decider: null, maxDecisions: 30, deciderTimeoutMs: 3_600_000, deciderBudgetUsd: null };
  const value = (i, name) => { if (i + 1 >= argv.length) throw new Error(`${name} needs a value`); return argv[i + 1]; };
  const positive = (v, name) => { const n = Number(v); if (!(n > 0) || !Number.isFinite(n)) throw new Error(`${name} needs a positive number`); return n; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--run") o.run = value(i++, a);
    else if (a === "--state-dir") o.stateDir = path.resolve(value(i++, a));
    else if (a === "--once") o.once = true;
    else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--no-decider") o.noDecider = true;
    else if (a === "--decider") o.decider = value(i++, a);
    else if (a === "--decider-budget-usd") o.deciderBudgetUsd = positive(value(i++, a), a);
    else if (a === "--decider-timeout-sec") o.deciderTimeoutMs = positive(value(i++, a), a) * 1000;
    else if (a === "--max-decisions") {
      const v = value(i++, a);
      if (!/^[1-9]\d*$/.test(v)) throw new Error("--max-decisions needs a positive integer");
      o.maxDecisions = Number(v);
    } else if (a === "--max-actions") {
      const v = value(i++, a);
      if (!/^[1-9]\d*$/.test(v)) throw new Error("--max-actions needs a positive integer");
      o.maxActions = Number(v);
    } else if (a === "--poll-sec") {
      const v = Number(value(i++, a));
      if (!(v > 0)) throw new Error("--poll-sec needs a positive number of seconds");
      o.pollMs = v * 1000;
    } else throw new Error(`unknown argument ${a}`);
  }
  if (!o.run) throw new Error("--run <run_id> is required");
  // --no-decider wins; then --decider; then SPEC_RALPH_DECIDER; then the default command
  const custom = o.decider ?? (env.SPEC_RALPH_DECIDER?.trim() ? env.SPEC_RALPH_DECIDER : null);
  o.deciderTemplate = custom ?? defaultTemplate({ budgetUsd: o.deciderBudgetUsd });
  expandTemplate(o.deciderTemplate, {}); // an unknown placeholder is a usage error, not text for the shell
  return o;
}

// ---------------------------------------------------------------------------------------------------------------- tracker client

class Refused extends Error {} // the tracker answered with isError: a refusal, nothing was changed by this call

class Tracker {
  constructor(stateDir) {
    const env = { ...process.env, REVIEW_TRACKER_STATE_DIR: stateDir };
    delete env.REVIEW_TRACKER_NO_STDIO;
    this.child = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "pipe"], env });
    this.pending = new Map();
    this.id = 0;
    this.stderr = "";
    this.version = null;
    this.child.stderr.on("data", (d) => (this.stderr = (this.stderr + d).slice(-2000)));
    let buf = "";
    this.child.stdout.on("data", (d) => {
      buf += d;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        const p = this.pending.get(msg.id);
        if (p) { this.pending.delete(msg.id); clearTimeout(p.timer); p.resolve(msg); }
      }
    });
    const dead = (why) => { for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(why)); } this.pending.clear(); };
    this.child.on("exit", (code, sig) => { this.exited = true; dead(`tracker server exited (${sig ?? code}): ${trim(this.stderr, 200)}`); });
    this.child.on("error", (e) => dead(`tracker server did not start: ${e.message}`));
    this.child.stdin.on("error", () => {});
  }
  rpc(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out`)); }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      if (this.exited) { this.pending.delete(id); clearTimeout(timer); return reject(new Error("tracker server is not running")); }
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  async init() {
    const msg = await this.rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "spec-ralph-dispatch", version: "1" } });
    this.version = msg.result?.serverInfo?.version ?? null;
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  }
  async call(tool, args) {
    for (let attempt = 1; ; attempt++) {
      try {
        const msg = await this.rpc("tools/call", { name: tool, arguments: args });
        if (msg.error) throw new Error(`${tool}: ${msg.error.message}`);
        const text = msg.result?.content?.[0]?.text ?? "";
        if (msg.result?.isError) throw new Refused(text);
        return JSON.parse(text);
      } catch (e) {
        if (!(e instanceof Refused && TRANSIENT.test(e.message) && attempt < 4)) throw e;
        await sleep(500 * attempt);
      }
    }
  }
  close() {
    try { this.child.stdin.end(); } catch {}
    setTimeout(() => { try { this.child.kill(); } catch {} }, 500).unref();
  }
}

// ---------------------------------------------------------------------------------------------------------------- lock

const lstartOf = (pid) => spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).stdout?.trim() ?? "";
const readLock = (file) => { try { const v = JSON.parse(fs.readFileSync(file, "utf8")); return v && typeof v.pid === "number" ? v : null; } catch { return null; } };

// O_EXCL create. A holder on this host that is dead (or whose pid was reused: the start time differs) is stale and replaced; a
// live one, or one on another host (its liveness cannot be told), refuses. Returns the release function.
async function takeLock(file, runId) {
  const mine = { pid: process.pid, host: os.hostname(), lstart: lstartOf(process.pid), started_at: nowIso(), run_id: runId };
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const fd = fs.openSync(file, "wx");
      fs.writeSync(fd, JSON.stringify(mine) + "\n");
      fs.closeSync(fd);
      return () => { if (readLock(file)?.pid === process.pid) fs.rmSync(file, { force: true }); };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    let holder = readLock(file);
    if (!holder) { await sleep(300); holder = readLock(file); } // caught between the holder's create and its write
    if (holder && holder.host !== mine.host) throw new Refused(`${file} is held by pid ${holder.pid} on host ${holder.host}; remove it if that dispatcher is gone`);
    if (holder && isLive({ pid: holder.pid, lstart: holder.lstart })) throw new Refused(`another dispatcher is running this run: pid ${holder.pid} on ${holder.host} since ${holder.started_at} (${file})`);
    if (readLock(file)?.pid === holder?.pid) fs.rmSync(file, { force: true }); // stale (or garbage): take it over
  }
  throw new Refused(`${file}: could not take the lock`);
}

// ---------------------------------------------------------------------------------------------------------------- worker facts

// A worker's process record is "<pid> <pgid> <lstart>". lane-iter and wave-merge write their own (lane.pid, merge.pid) and
// the tracker reports lane liveness itself; an attester has none, so the dispatcher writes one beside its output file.
const attestPidFile = (outputFile) => outputFile.replace(/\.out\.md$/, "") + ".pid";
// the tracker's own verdict line (impl.mjs ATTEST_RE): the prompt's template line `ATTEST T-n: FIXED|PARTIAL|NOT-FIXED — ...` is not one
const ATTEST_LINE = /^ATTEST\s+T-\d+:\s*(FIXED|PARTIAL|NOT-FIXED)\b\s*(?:[—–-]+\s*(.*))?$/i;
const hasAttestLine = (file) => { try { return fs.readFileSync(file, "utf8").split("\n").some((l) => ATTEST_LINE.test(l.trim())); } catch { return false; } };

// running: its process is alive. done: it left what the record call reads. wait: no sign of it yet, still inside the window.
// gone: it is not running and left nothing, or the window passed with no sign: only the operator can say what happened.
function workerState({ rec, done, assignedAt, waitMs, deadRecordIsDone }) {
  if (rec && isLive(rec)) return "running";
  if (done()) return "done";
  if (rec) return deadRecordIsDone ? "done" : "gone";
  return Date.now() - Date.parse(assignedAt ?? 0) < waitMs ? "wait" : "gone";
}

function attesterState(lane) {
  const at = lane?.attest;
  if (!at?.output_file) return "done"; // nothing to wait on: the record call says what is wrong
  return workerState({ rec: readRecord(attestPidFile(at.output_file)), done: () => hasAttestLine(at.output_file), assignedAt: at.assigned_at, waitMs: FOREIGN_ATTEST_WAIT_MS, deadRecordIsDone: true });
}

function mergeState(st) {
  const w = [...(st.waves ?? [])].reverse().find((x) => x.merge_assigned && !x.merge);
  const m = w?.merge_assigned;
  if (!m) return "done";
  return workerState({ rec: readRecord(path.join(m.out_dir, "merge.pid")), done: () => exists(m.result_path), assignedAt: m.assigned_at, waitMs: START_WAIT_MS, deadRecordIsDone: false });
}

// ---------------------------------------------------------------------------------------------------------------- what to do

// The kind of a next action that is not mechanical.
function kindOf(a) {
  return /^replan:/.test(a.why ?? "") ? "replan"
    : /open_wave_gate|record_wave_gate/.test(a.tool) ? "gate"
    : a.tool === "resolve_remote_hold" ? "remote_hold"
    : a.tool === "answer_plan_hold" ? "plan_hold"
    : a.tool === "close_impl_run" ? "close"
    : a.tool === "reset_lane" ? "lane_failed"
    : /^assign_wave_merge|retry_wave_verification/.test(a.tool) ? "merge_failed"
    : "decision";
}

// Why a decision is the operator's whatever the decider is: a remote ref moved (only a person can say who published), a lane held
// for a plan decision, and a close that is not `complete` (the wave cap, an abort).
function operatorOnly(a) {
  const kind = kindOf(a);
  if (kind === "remote_hold") return "a remote ref moved: only the operator can say who published";
  if (kind === "plan_hold") return "a lane is held for a plan decision: only the operator answers it";
  if (kind === "close" && a.args?.outcome !== "complete") return `closing the run as ${a.args?.outcome ?? "an outcome other than complete"} is the operator's call`;
  return null;
}

// A stop for the dispatcher to end on, or to hand to the decider when `decide` is true.
function stopFor(a) {
  const kind = kindOf(a);
  return { code: 0, kind, reason: `${kind}: ${a.tool} needs a decision (${trim(a.why, 220)})`, decide: !operatorOnly(a), sig: "", action: a };
}

// Per next action: go (take it now), wait (its worker is still running or has not shown itself yet), gone (nothing is running it
// and nothing is left to record: stop).
function readiness(st, a) {
  const lane = a.args?.lane_id ? st.lanes.find((l) => l.id === a.args.lane_id) : null;
  if (a.tool === "record_lane_iteration") return lane?.procs && (lane.procs.lane_iter || lane.procs.executor) ? { state: "wait" } : { state: "go" };
  if (a.tool === "record_lane_attest") {
    const s = attesterState(lane);
    return { state: s === "done" ? "go" : s === "running" || s === "wait" ? "wait" : "gone", what: `the attester of ${a.args.lane_id} is not running and wrote no ATTEST line (${lane?.attest?.output_file})` };
  }
  if (a.tool === "record_wave_merge") {
    if (st.merge_recording?.status === "running") return { state: "wait" };
    const s = mergeState(st);
    return { state: s === "done" ? "go" : s === "running" || s === "wait" ? "wait" : "gone", what: "the wave merge is not running and wrote no result.json" };
  }
  return { state: "go" }; // route_wave, assign_*: the tracker only offers them when no worker holds the step
}

// A lane that is running has a worker (or a result about to be recorded) even though no next action names it. impl_status is not
// atomic with the files: its hints can be built a moment before a worker's result.json lands (reported_status finished_unrecorded,
// no hint), so any running lane means "read again", never "nothing left to do". A lane that is really interrupted gets its
// reset_lane hint on the next read.
const laneWorking = (st) => st.lanes.some((l) => l.status === "running");

// One round's decision from one impl_status. stop: end the run of the dispatcher (always without acting), or hand it to the decider
// when stop.decide; go: actions to take now (the first one is taken, then impl_status is read again); waiting: something is in
// flight; gone: a worker that vanished.
function decide(st) {
  const d = { stop: null, go: [], waiting: false, gone: null };
  const end = (code, reason) => ({ ...d, stop: { code, reason, kind: "end", decide: false, sig: "" } });
  if (st.status !== "open") return end(0, `closed: the run is ${st.status}${st.outcome ? ` (${st.outcome})` : ""}`);
  if (!Array.isArray(st.next_actions)) return end(2, "error: impl_status has no next_actions: the tracker server predates the dispatcher");
  if (st.unattended !== true) return end(3, "not_authorized: the run is not unattended (create_impl_run unattended: true, or set_unattended)");
  if (st.pause) return end(0, `paused: ${trim(st.pause.reason, 200) || "no reason given"} (since ${st.pause.since})`);
  // an operator-only step wins over a decision the decider could take beside it
  const blocked = st.next_actions.find((a) => !a.mechanical && operatorOnly(a)) ?? st.next_actions.find((a) => !a.mechanical);
  if (blocked) return { ...d, stop: stopFor(blocked) };
  const key = (a) => (a.args?.lane_id ? st.lanes.find((l) => l.id === a.args.lane_id)?.task_id ?? a.args.lane_id : a.args?.task_id ?? "run");
  for (const a of st.next_actions) {
    const r = readiness(st, a);
    if (r.state === "go") d.go.push(a);
    else if (r.state === "wait") d.waiting = true;
    else d.gone ??= { tool: a.tool, what: r.what };
  }
  if (laneWorking(st)) d.waiting = true;
  d.key = key;
  return d;
}

// What a decider session left pending, in a form that does not change when an unrelated lane finishes: the kind, the calls that need a
// decision with their arguments, and for the stops that name none (a vanished worker, a route that routed nothing) the stop's own text.
const fingerprint = (stop, st) => JSON.stringify([stop.kind, (st.next_actions ?? []).filter((a) => !a.mechanical).map((a) => ({ tool: a.tool, args: a.args })), stop.sig ?? ""]);

// ---------------------------------------------------------------------------------------------------------------- main

const brief = (args) =>
  Object.fromEntries(Object.entries(args ?? {}).filter(([k]) => k !== "run_id").map(([k, v]) => [k, k === "candidates" && Array.isArray(v) ? v.map((c) => (typeof c === "string" ? c : c?.task_id ?? "(new)")) : typeof v === "string" ? v.slice(0, 80) : v]));

// the number of the next decider session of a run: one more than the highest decider-<n>.log in its output dir
const sessionsUsed = (dir) => {
  try { return Math.max(0, ...fs.readdirSync(dir).map((f) => /^decider-(\d+)\.log$/.exec(f)?.[1]).filter(Boolean).map(Number)); } catch { return 0; }
};

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`dispatch: ${e.message}\n${USAGE}`);
    return 2;
  }
  const deciderOn = !opts.noDecider && !opts.once; // a tick does mechanical work only
  // A decider whose program is not there would only show at the first decision, hours into the build: refuse now (a template that starts
  // with anything but a plain word, such as an environment assignment, is not checked)
  if (deciderOn && !opts.dryRun) {
    const program = /^\s*(?:[A-Za-z_]\w*=[^\s'"$`\\]*\s+)*([^\s'"$`\\(){}=|&;<>]+)(?=\s|$)/.exec(opts.deciderTemplate)?.[1];
    if (program && spawnSync("/bin/sh", ["-c", 'command -v "$1" >/dev/null 2>&1', "sh", program]).status !== 0) {
      console.error(`dispatch: the decider command starts with \`${program}\`, which is not on PATH: install it, give --decider '<command template>', or use --no-decider\n${USAGE}`);
      return 2;
    }
  }
  const stateDir = opts.stateDir ?? process.env.REVIEW_TRACKER_STATE_DIR ?? path.join(process.env.XDG_STATE_HOME ?? path.join(os.homedir(), ".local", "state"), "review-tracker");
  const tracker = new Tracker(stateDir);
  const ctx = { st: null, last: null, taken: 0, shutdown: null, release: () => {}, runDir: null, session: null, sessions: 0 };
  let wakeNow = null;
  const wake = () => wakeNow?.();
  const pause = (ms) => new Promise((res) => { const t = setTimeout(done, ms); wakeNow = done; function done() { clearTimeout(t); wakeNow = null; res(); } });
  const log = (entry) => { if (ctx.runDir && !opts.dryRun) try { fs.appendFileSync(path.join(ctx.runDir, "dispatch.log"), JSON.stringify({ ts: nowIso(), ...entry }) + "\n"); } catch {} };

  // the last word: stop file, log line, release, one printed line
  const finish = (code, reason) => {
    const next = ctx.last?.next_actions ?? [];
    if (ctx.runDir && !opts.dryRun) {
      try { fs.writeFileSync(path.join(ctx.runDir, "dispatch-stop.json"), JSON.stringify({ at: nowIso(), reason, next_actions: next, last_action: ctx.lastAction ?? null }, null, 2) + "\n"); } catch {}
      log({ tool: "dispatch", args: { event: "stop" }, outcome: reason, exit: code });
    }
    ctx.release();
    tracker.close();
    const line = `dispatch: ${ctx.last?.run_id ?? opts.run} stopped, ${reason}${next[0] ? ` | next: ${next[0].tool}` : ""} | ${ctx.taken} action(s) taken${ctx.sessions ? `, ${ctx.sessions} decider session(s)` : ""}`;
    (code === 0 ? console.log : console.error)(line);
    return code;
  };

  // what a decider session would run, for a stop and a state: the paths, the values of the placeholders and the command
  const deciderPlan = (st, n) => {
    const base = ctx.runDir;
    const cwd = [st.workspace, st.repo].find((p) => typeof p === "string" && fs.existsSync(p)) ?? base;
    const vars = {
      prompt_file: path.join(base, `decider-${n}.prompt.md`), run_id: st.run_id, output_dir: base, plan_dir: st.plan_path ? path.dirname(st.plan_path) : base,
      plugin_dir: PLUGIN_ROOT, cwd, state_dir: stateDir, n,
    };
    return { vars, cwd, log: path.join(base, `decider-${n}.log`), command: expandTemplate(opts.deciderTemplate, vars) };
  };

  try {
    await tracker.init();
    ctx.st = ctx.last = await tracker.call("impl_status", { run_id: opts.run });
    if (typeof ctx.st.output_dir !== "string") return finish(2, "error: impl_status has no output_dir: the tracker server predates the dispatcher");
    ctx.runDir = ctx.st.output_dir;

    if (opts.dryRun) {
      const d = decide(ctx.st);
      for (const a of d.go) console.log(`would ${a.tool} ${JSON.stringify(brief(a.args))}${/^assign_/.test(a.tool) ? " and launch the command it returns" : ""}`);
      if (d.gone) console.log(`would stop: ${d.gone.tool}: ${d.gone.what}`);
      else if (d.stop?.kind === "plan_hold") console.log(`would pause the run and stop: ${d.stop.reason}`);
      else if (d.stop?.decide && deciderOn) console.log(`would run the decider for ${d.stop.reason} (session ${sessionsUsed(ctx.runDir) + 1} of at most ${opts.maxDecisions}): ${deciderPlan(ctx.st, sessionsUsed(ctx.runDir) + 1).command}`);
      else if (d.stop) console.log(`would stop: ${d.stop.reason}`);
      else if (d.waiting && !d.go.length) console.log("would wait: a worker is still running");
      return d.stop?.code ?? 0;
    }

    fs.mkdirSync(ctx.runDir, { recursive: true });
    try {
      ctx.release = await takeLock(path.join(ctx.runDir, "dispatch.lock"), ctx.st.run_id);
    } catch (e) {
      if (e instanceof Refused) { ctx.runDir = null; return finish(2, `error: ${e.message}`); }
      throw e;
    }
    fs.rmSync(path.join(ctx.runDir, "dispatch-stop.json"), { force: true });
    for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { ctx.shutdown = sig; ctx.session?.stop(); wake(); });
    process.on("exit", () => { ctx.session?.killNow(); ctx.release(); });
    log({ tool: "dispatch", args: { event: "start", once: opts.once, max_actions: Number.isFinite(opts.maxActions) ? opts.maxActions : null, decider: deciderOn }, outcome: "ok" });

    // launch a worker command the way the skill has the orchestrator run it as a background task, but detached: it outlives us
    // (a worker that exits other than 0 while we are still here is logged: lane-iter exits 75 when another instance holds the lane)
    const launch = (command, what) => {
      const child = spawn("/bin/sh", ["-c", command], { detached: true, stdio: "ignore", env: { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}` } });
      child.on("error", (e) => log({ tool: "worker", args: { what }, outcome: `error: ${e.message}` }));
      child.on("exit", (code, sig) => { if (code !== 0) log({ tool: "worker", args: { what, pid: child.pid }, outcome: `exit ${code ?? sig}` }); wake(); });
      child.unref();
      return child.pid;
    };
    const launchAttester = (command, outputFile, what) => {
      const pid = launch(command, what);
      fs.writeFileSync(attestPidFile(outputFile), `${pid} ${pid} ${lstartOf(pid) || "exited"}\n`); // the child leads its own group (detached): pgid = pid
      return pid;
    };

    // what an action returned: a short outcome for the log, a worker launched, and a stop when the answer says to
    const finishCall = (a, res) => {
      switch (a.tool) {
        case "route_wave": {
          const picked = (res.picked ?? []).map((p) => p?.task_id ?? p);
          if (res.routed === false) return { outcome: "ok: nothing routed", stop: `route_wave: routed nothing (${trim(res.note, 200) || "no task can start"})` };
          return { outcome: `ok: wave ${res.wave} picked ${picked.join(", ") || "nothing"}${res.merge_only ? " (merge only)" : ""}` };
        }
        case "assign_lane_iteration":
          return { outcome: `ok: ${res.lane_id} iteration ${res.iteration} launched, pid ${launch(res.command, res.lane_id)}` };
        case "assign_lane_attest": {
          const pid = launchAttester(res.command, res.output_file, `${res.lane_id} attest`);
          return { outcome: `ok: ${res.lane_id} attest by ${res.attester} launched, pid ${pid}` };
        }
        case "assign_wave_merge":
          return { outcome: `ok: wave ${res.wave} merge of ${(res.lanes ?? []).join(", ") || "no lanes"} launched, pid ${launch(res.command, "wave merge")}` };
        case "record_lane_iteration":
          return { outcome: `ok: ${res.lane_id} -> ${res.lane_status}${res.next ? `, next ${trim(res.next, 60)}` : ""}` };
        case "record_lane_attest":
          return { outcome: res.needs_reattest ? `ok: ${res.lane_id} flags unanswered, re-attest` : `ok: ${res.lane_id} ${res.stance} -> ${res.lane_status}, task ${res.task_status}` };
        case "record_wave_merge":
          if (res?.pending) return { outcome: `ok: wave ${res.wave ?? "?"} merge recording in background (${res.job_id})` };
          return { outcome: `ok: wave ${res.wave ?? "?"} merge recorded${res.all_checks_passed === false ? ", checks failed" : ""}${(res.conflicts ?? []).length ? `, ${res.conflicts.length} conflict(s)` : ""}` };
        default:
          return { outcome: "ok" };
      }
    };

    const perform = async (a) => {
      const t0 = Date.now();
      const entry = { tool: a.tool, args: brief(a.args) };
      try {
        const out = finishCall(a, await tracker.call(a.tool, a.args));
        ctx.lastAction = { ...entry, outcome: out.outcome, at: nowIso() };
        log({ ...entry, outcome: out.outcome, duration_ms: Date.now() - t0 });
        return out.stop ?? null;
      } catch (e) {
        ctx.lastAction = { ...entry, outcome: `error: ${trim(e.message)}`, at: nowIso() };
        log({ ...entry, outcome: ctx.lastAction.outcome, duration_ms: Date.now() - t0 });
        throw e;
      }
    };

    const handled = new Set(); // --once: the steps (a lane's task, or the run) that already had their one action
    let onceKeys = null; // --once: the steps that were ready when it started; what the first actions make ready is for the next run
    let before = null; // next_actions as they were before the last action: an action that changes nothing is a loop
    let rechecked = false;
    let carry = null; // {fp, sessions}: the decision the last decider sessions were run for, until a mechanical action is taken

    // ------------------------------------------------------------------------------------------------ the decider
    // The worker commands a session assigned and did not start: an iteration whose lane has no process, an attester with no output and no
    // process record, the wave merge with no merge.pid and no result. Only assignments made since the session began are launched.
    const adopt = (st, since, n) => {
      const fresh = (iso) => typeof iso === "string" && iso >= since;
      const todo = [];
      for (const l of st.lanes) {
        const live = l.procs && (l.procs.lane_iter || l.procs.executor);
        if (l.launch?.command && l.status === "running" && fresh(l.launch.assigned_at) && !live && l.reported_status !== "finished_unrecorded") todo.push({ what: `${l.id} iteration`, command: l.launch.command });
        const at = l.attest;
        if (at?.command && !at.stance && at.output_file && fresh(at.assigned_at) && !exists(at.output_file) && !readRecord(attestPidFile(at.output_file))) todo.push({ what: `${l.id} attest`, command: at.command, output: at.output_file });
      }
      const m = [...(st.waves ?? [])].reverse().find((x) => x.merge_assigned && !x.merge)?.merge_assigned;
      if (m?.command && fresh(m.assigned_at) && !readRecord(path.join(m.out_dir, "merge.pid")) && !exists(m.result_path)) todo.push({ what: "wave merge", command: m.command });
      for (const t of todo) {
        let outcome;
        try { outcome = `ok: launched, pid ${t.output ? launchAttester(t.command, t.output, t.what) : launch(t.command, t.what)}`; } catch (e) { outcome = `error: ${trim(e.message)}`; }
        log({ tool: "decider", args: { event: "launch", n, what: t.what }, outcome });
      }
      return todo.length;
    };

    const describe = (st) => {
      const d = decide(st);
      return d.stop ? d.stop.reason : d.go.length ? `mechanical: ${d.go[0].tool}` : d.gone ? `worker_gone: ${d.gone.tool}` : d.waiting ? "waiting: a worker is running" : "idle";
    };

    // Two sessions in a row that left the same decision pending: pause the run (the one tracker call the dispatcher makes of its own)
    const stuck = async (stop, sessions) => {
      const reason = `dispatcher: ${sessions} decider session(s) in a row changed nothing on ${stop.kind} (${trim(stop.reason, 160)}); the run is paused for the operator`;
      try {
        await tracker.call("pause_impl_run", { run_id: opts.run, reason });
        ctx.lastAction = { tool: "pause_impl_run", args: { reason: trim(reason, 120) }, outcome: "ok", at: nowIso() };
        log({ tool: "pause_impl_run", args: { reason: trim(reason, 200) }, outcome: "ok" });
      } catch (e) {
        return finish(2, `error: no_progress: ${trim(reason, 160)}; pause_impl_run failed: ${trim(e.message)}`);
      }
      return finish(2, `no_progress: ${reason}`);
    };

    // Takes one decision with a decider session. Returns an exit code when the dispatcher has to end, else undefined (read again).
    const decision = async (stop) => {
      const used = sessionsUsed(ctx.runDir);
      const st = (ctx.last = await tracker.call("impl_status", { run_id: opts.run })); // the prompt states the run as it is now
      // paused, unattended revoked or closed since the stop was read: no session
      const pre = decide(st);
      if (pre.stop?.kind === "end") return finish(pre.stop.code, pre.stop.reason);
      const fp = fingerprint(stop, st);
      const sessions = carry?.fp === fp ? carry.sessions : 0;
      if (sessions >= NO_PROGRESS_TRIES) return stuck(stop, sessions);
      if (used >= opts.maxDecisions) return finish(0, `max_decisions: ${used} decider session(s) already used for this run (limit ${opts.maxDecisions}); pending: ${stop.reason}`);
      const n = used + 1;
      const plan = deciderPlan(st, n);
      fs.writeFileSync(plan.vars.prompt_file, buildPrompt({ runId: opts.run, n, maxDecisions: opts.maxDecisions, kind: stop.kind, reason: stop.reason, st, skillPath: SKILL, serverVersion: tracker.version, cwd: plan.cwd }));
      const env = {
        ...process.env,
        PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`,
        REVIEW_TRACKER_STATE_DIR: stateDir, SPEC_RALPH_RUN_ID: opts.run, SPEC_RALPH_PROMPT_FILE: plan.vars.prompt_file, SPEC_RALPH_OUTPUT_DIR: ctx.runDir,
        SPEC_RALPH_DECISION: String(n), SPEC_RALPH_STOP_KIND: stop.kind,
        // a Bash call of the session may run as long as the session itself (a gate lane takes many minutes; the default is two)
        BASH_DEFAULT_TIMEOUT_MS: process.env.BASH_DEFAULT_TIMEOUT_MS ?? String(Math.min(opts.deciderTimeoutMs, 3_600_000)),
        BASH_MAX_TIMEOUT_MS: process.env.BASH_MAX_TIMEOUT_MS ?? String(Math.min(opts.deciderTimeoutMs, 3_600_000)),
      };
      delete env.REVIEW_TRACKER_NO_STDIO;
      const startedAt = nowIso();
      ctx.sessions++;
      log({ tool: "decider", args: { event: "start", n, kind: stop.kind, stop: trim(stop.reason, 200), log: plan.log }, outcome: "started" });
      ctx.lastAction = { tool: "decider", args: { n, kind: stop.kind }, outcome: "started", at: startedAt };
      // no tracker call from here until the session is over: the tracker refuses a second writer, and the session is the writer
      const session = (ctx.session = runSession({ command: plan.command, cwd: plan.cwd, env, promptFile: plan.vars.prompt_file, logFile: plan.log, timeoutMs: opts.deciderTimeoutMs }));
      const res = await session.done;
      ctx.session = null;
      const outcome = res.error ? `error: ${trim(res.error)}` : res.timed_out ? `timeout: killed after ${Math.round(opts.deciderTimeoutMs / 1000)}s` : res.stopped ? `stopped: ${ctx.shutdown ?? "signal"}` : `exit ${res.exit ?? res.signal}`;
      let st2 = st;
      let launched = 0;
      if (!ctx.shutdown) {
        const st1 = await tracker.call("impl_status", { run_id: opts.run });
        // the operator may have paused the run or revoked unattended while the session ran: then nothing it assigned is launched
        const after = decide(st1);
        if (after.stop?.kind === "end" && st1.status !== "open") launched = 0;
        else if (after.stop?.kind === "end") log({ tool: "decider", args: { event: "launch_skipped", n }, outcome: after.stop.reason });
        else launched = adopt(st1, startedAt, n);
        st2 = st1;
        // a launched worker needs a moment to show its process record (a lane assigned minutes ago reads interrupted, a merge gone, until
        // it does): wait for that, at most 15 s, so the instant is not taken for a failure and given to a second session
        for (let i = 0; launched && i < 50; i++) {
          await sleep(300);
          st2 = await tracker.call("impl_status", { run_id: opts.run });
          const d2 = decide(st2);
          if (!d2.gone && !(d2.stop && /^lane_failed:/.test(d2.stop.reason))) break;
        }
        ctx.last = st2;
      }
      const result = sessionResult(plan.log);
      const stopAfter = ctx.shutdown ? null : describe(st2);
      ctx.lastAction = { tool: "decider", args: { n, kind: stop.kind }, outcome: `${outcome}; stop after: ${trim(stopAfter, 160)}`, at: nowIso() };
      log({ tool: "decider", args: { event: "end", n, kind: stop.kind, stop_before: trim(stop.reason, 200), stop_after: trim(stopAfter, 200), launched, ...(result ? { cost_usd: result.cost_usd, turns: result.turns, session_error: result.is_error || undefined } : {}), log: plan.log }, outcome, exit: res.exit, duration_ms: res.duration_ms });
      carry = { fp, sessions: sessions + 1 };
      before = null;
      rechecked = false;
      return undefined;
    };

    // hold_policy ask_timeout: give the operator their time, then send the lane back to the plan and go on. The tracker measures the
    // time itself and refuses an early answer; anything it refuses for another reason falls back to the pause.
    const timeOutPlanHold = async (stop) => {
      const lane_id = stop.action.args?.lane_id;
      const seconds = holdTimeoutOf(ctx.last);
      const until = Date.now() + (seconds + 1) * 1000;
      while (Date.now() < until && !ctx.shutdown) await sleep(Math.min(500, Math.max(1, until - Date.now())));
      if (ctx.shutdown) return undefined; // the loop ends on it
      try {
        await tracker.call("answer_plan_hold", { run_id: opts.run, lane_id, timed_out: true });
      } catch (e) {
        if (/is not held$/.test(e.message)) return undefined; // the operator answered meanwhile
        log({ tool: "answer_plan_hold", args: { lane_id, timed_out: true }, outcome: `error: ${trim(e.message)}` });
        return pauseForPlanHold(stop);
      }
      ctx.lastAction = { tool: "answer_plan_hold", args: { lane_id, timed_out: true }, outcome: "ok", at: nowIso() };
      log({ tool: "answer_plan_hold", args: { lane_id, timed_out: true }, outcome: `ok: no operator answer in ${seconds} s, back to the plan` });
      return undefined;
    };

    const pauseForPlanHold = async (stop) => {
      const a = stop.action;
      const reason = `plan hold on ${a.args?.lane_id ?? "a lane"}: ${trim(a.why, 300)}`;
      try {
        const res = await tracker.call("pause_impl_run", { run_id: opts.run, reason, ...(a.args?.lane_id ? { plan_hold_lane: a.args.lane_id } : {}) });
        // the hold was answered (set_hold_policy auto_policy, or the operator) after the status was read: go on
        if (res?.skipped) {
          log({ tool: "pause_impl_run", args: { reason: trim(reason, 200) }, outcome: `skipped: ${trim(res.skipped, 200)}` });
          return undefined;
        }
        ctx.lastAction = { tool: "pause_impl_run", args: { reason: trim(reason, 120) }, outcome: "ok", at: nowIso() };
        log({ tool: "pause_impl_run", args: { reason: trim(reason, 200) }, outcome: "ok" });
      } catch (e) {
        return finish(2, `error: ${trim(stop.reason, 160)}; pause_impl_run failed: ${trim(e.message)}`);
      }
      return finish(stop.code, stop.reason);
    };

    // a stop that is not the end of the run: the decider takes it when there is one and it is not the operator's, else the dispatcher ends
    const stopOrDecide = async (stop) => (deciderOn && stop.decide ? decision(stop) : stop.kind === "plan_hold" ? (holdTimeoutOf(ctx.last) !== null && stop.action.args?.lane_id ? timeOutPlanHold(stop) : pauseForPlanHold(stop)) : finish(stop.code, stop.reason));

    for (;;) {
      if (ctx.shutdown) return finish(0, `signal: ${ctx.shutdown}`);
      ctx.last = await tracker.call("impl_status", { run_id: opts.run });
      const json = JSON.stringify(ctx.last.next_actions);
      if (before !== null && before === json) return finish(2, `error: no progress: ${ctx.lastAction?.tool} changed nothing in impl_status.next_actions`);
      before = null;
      const d = decide(ctx.last);
      // a lane.pid caught between its create and its write reads as an interrupted lane for an instant: look once more before stopping on one
      if (d.stop && /^lane_failed:/.test(d.stop.reason) && !rechecked) { rechecked = true; await sleep(700); continue; }
      rechecked = false;
      if (d.stop) {
        const code = await stopOrDecide(d.stop);
        if (code !== undefined) return code;
        continue;
      }
      if (opts.once) {
        onceKeys ??= new Set(d.go.map(d.key));
        d.go = d.go.filter((a) => onceKeys.has(d.key(a)) && !handled.has(d.key(a)));
      }
      // the budget is spent: stop now, whether the next thing is an action or a wait; workers already launched stay detached
      if (ctx.taken >= opts.maxActions && (d.go.length || d.waiting)) return finish(0, `max_actions: ${ctx.taken} action(s) taken`);
      if (d.go.length) {
        const a = d.go[0];
        const stop = await perform(a);
        ctx.taken++;
        handled.add(d.key(a));
        carry = null; // the run moved: a decision that comes up again is a new one
        if (stop) {
          const code = await stopOrDecide({ code: 0, kind: "decision", reason: stop, decide: true, sig: stop });
          if (code !== undefined) return code;
          continue;
        }
        before = json;
        continue;
      }
      if (d.gone) {
        const reason = `worker_gone: ${d.gone.tool}: ${d.gone.what}; assign it again or reset it by hand`;
        const code = await stopOrDecide({ code: 0, kind: "worker_gone", reason, decide: true, sig: `${d.gone.tool}: ${d.gone.what}` });
        if (code !== undefined) return code;
        continue;
      }
      if (opts.once) return finish(0, `once: nothing more to take${d.waiting ? " (workers are still running)" : ""}`);
      if (!d.waiting) {
        const reason = `idle: the run is open, impl_status names no next action and no worker is running (lanes: ${ctx.last.lanes.map((l) => `${l.id} ${l.status}/${l.reported_status}`).join(", ") || "none"}; next_actions: ${json})`;
        const code = await stopOrDecide({ code: 0, kind: "idle", reason, decide: true, sig: "idle" });
        if (code !== undefined) return code;
        continue;
      }
      await pause(opts.pollMs);
    }
  } catch (e) {
    return finish(2, `error: ${ctx.lastAction?.outcome?.startsWith("error:") ? `${ctx.lastAction.tool} failed: ${ctx.lastAction.outcome.slice(7)}` : trim(e.message)}`);
  }
}

process.exit(await main());
