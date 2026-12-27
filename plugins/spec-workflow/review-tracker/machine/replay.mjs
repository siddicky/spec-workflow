// Replay of recorded runs against the tracker of this checkout (CLI: bin/replay-runs.mjs). No file is read or written here
// except by replayReview, which works in the sandbox directory it is given. What each check can and cannot decide:
//   auditEvidence     P2 on a saved tracker.json, read as raw JSON of any version
//   walkEvents        the event log as transitions, compared with the tables (machine/table.mjs, machine/review-table.mjs)
//   auditLive         the real tracker on a sandbox copy: its status and hint tools, and a completed run asked again
//   transcriptReader  Claude Code and Codex session files -> tracker calls with their recorded results
//   reconstructCalls  a review run's calls rebuilt from its saved state, for runs whose transcripts are gone
//   replayReview      those calls on the real tracker in a sandbox state dir, ids and paths mapped
//   judgeBuildCalls   a build's recorded calls against the schemas and the tables (nothing is run)
// Every check returns items {check, verdict, code, detail?, ...}. verdict: "pass" | "refused" (the new tracker says no and why) |
// "mismatch" (something the record and the tracker cannot both be right about) | "undecidable" (why, never counted as a pass).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { classifyEvent } from "../server/ready-time.mjs";

export const VERDICTS = ["mismatch", "refused", "undecidable", "pass"];
const item = (check, verdict, code, detail, extra = {}) => ({ check, verdict, code, ...(detail ? { detail: String(detail).slice(0, 1200) } : {}), ...extra });
const sha = (v) => crypto.createHash("sha256").update(v).digest("hex");
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
export const kindOf = (s) => (s?.kind === "implement" ? "implement" : "review");
const olderThan = (v, min) => {
  const a = String(v ?? "0").split(".").map(Number), b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) < (b[i] || 0);
  return false;
};
const OPEN_TASKS_BLOCK = "1.9.0"; // the server that began to refuse a completion with open tasks
const mustFix = (f) => f?.severity === "CRITICAL" || f?.severity === "MAJOR";
const laneRows = (s) => (Array.isArray(s?.lanes) ? s.lanes : Object.values(s?.lanes ?? {})).filter(isObj);
const VOTING = ["verify", "discover", "adversary"];

export const isTracker = (s) => isObj(s) && /^[ri]-/.test(String(s.run_id)) && typeof s.status === "string" && (isObj(s.lanes) || Array.isArray(s.lanes));

// ---------- P2 on the saved state ----------

// gate: the build's gate run state, or null when it was not found
export function auditEvidence(s, { gate = null } = {}) {
  return kindOf(s) === "implement" ? auditBuildEvidence(s, gate) : auditReviewEvidence(s);
}

const closesTask = (h) => h?.attest === "FIXED" || list(h?.accepted_on_notes).length > 0 || h?.accepted === true || h?.plan_hold_answer === "accept_deviation";

function auditBuildEvidence(s, gate) {
  const out = [];
  const lanes = laneRows(s);
  const add = (...a) => out.push(item("evidence", ...a));
  for (const t of list(s.tasks)) {
    if (t.status === "done") {
      const mine = lanes.filter((l) => l.task_id === t.id && ["done", "superseded"].includes(l.status));
      const proven = mine.find((l) => l.accepted === true || l.attest?.stance === "FIXED" || list(l.attest?.accepted_on_notes).length || list(l.history).some(closesTask));
      if (t.resolution || t.gate_closed) add("pass", "task_done_resolution", t.id);
      else if (!proven) add("mismatch", "task_done_without_evidence", `${t.id} is done with ${mine.length ? `lane ${mine.map((l) => l.id).join(", ")} but no attestation that closes it` : "no finished lane"} and no resolution`);
      else {
        const at = proven.attest?.stance === "FIXED" ? String(proven.attest.snapshot ?? "") : "";
        const head = String(proven.last_head_sha ?? "");
        if (at && head && !head.startsWith(at) && !at.startsWith(head)) add("mismatch", "attest_not_on_head", `${t.id}: ${proven.id} was attested on ${at.slice(0, 10)}, its head is ${head.slice(0, 10)}`);
        else add("pass", "task_done_attested", t.id);
      }
    } else if (t.status === "skipped") {
      if (t.resolution) add("pass", "task_skipped_resolution", t.id);
      else if (s.handover >= 1) add("mismatch", "task_skipped_without_resolution", `${t.id} is skipped and names no resolution`);
      else add("undecidable", "task_skipped_before_resolutions", `${t.id} was skipped by a server that recorded no resolution`);
    }
  }
  for (const w of list(s.waves)) {
    const g = w.gate;
    if (g?.status !== "OPEN") continue;
    if (!w.merge) { add("mismatch", "gate_open_without_merge", `wave ${w.n}: the gate is OPEN and no merge is recorded`); continue; }
    if (list(g.unresolved).length) add("mismatch", "gate_open_with_unresolved", `wave ${w.n}: OPEN with ${list(g.unresolved).length} unresolved finding(s)`);
    if (g.no_review || g.cycle == null) {
      if (g.no_review) add("pass", "gate_open_no_review_reason", `wave ${w.n}`);
      else add("mismatch", "gate_open_without_cycle", `wave ${w.n}: OPEN with no gate cycle and no reason for having no review`);
      continue;
    }
    if (!gate) { add("undecidable", "gate_run_missing", `wave ${w.n}: the review run behind the gate was not found`); continue; }
    const voting = laneRows(gate).filter((l) => VOTING.includes(l.role));
    const returned = voting.flatMap((l) => list(l.results)).filter((r) => r.cycle === g.cycle && !r.dead && !r.abandoned && !r.sat_out);
    if (!returned.length) { add("mismatch", "gate_open_without_review", `wave ${w.n}: gate cycle ${g.cycle} has no returned review of a voting lane`); continue; }
    const rev = gate.gated_snapshots?.[g.cycle] ?? gate.snapshots?.[g.cycle];
    if (rev && w.merge.head_sha && rev !== w.merge.head_sha) add("mismatch", "gate_on_other_head", `wave ${w.n}: gate cycle ${g.cycle} reviewed ${String(rev).slice(0, 12)}, the merge is ${String(w.merge.head_sha).slice(0, 12)}`);
    else add("pass", "gate_open_reviewed", `wave ${w.n}`);
  }
  if (s.status === "closed" && s.outcome === "complete") {
    const w = list(s.waves).at(-1);
    const why = [];
    if (!w?.merge || !w?.gate) why.push("the last wave has no merge and gate");
    else {
      if (w.gate.status !== "OPEN") why.push(`the last gate is ${w.gate.status}`);
      if (w.merge.all_checks_passed === false) why.push("the last merge has failing checks");
      if (list(w.merge.conflicts).length || list(w.merge.errors).length) why.push("the last merge had conflicts or errors");
    }
    const open = list(s.tasks).filter((t) => !["done", "skipped"].includes(t.status));
    if (why.length) add("mismatch", "complete_without_evidence", why.join("; "));
    else if (open.length) add(olderThan(s.server_version, OPEN_TASKS_BLOCK) ? "refused" : "mismatch", "complete_with_open_tasks", `open tasks: ${open.map((t) => t.id).join(", ")}`);
    else add("pass", "complete_has_evidence");
  }
  return out;
}

const lastGate = (s) => s.gate_at_close ?? list(s.gate_evaluations).at(-1) ?? null;

function auditReviewEvidence(s) {
  const out = [];
  const add = (...a) => out.push(item("evidence", ...a));
  const last = lastGate(s);
  if (last?.gate !== "OPEN") { add("pass", last ? "gate_not_open" : "gate_never_evaluated"); return out; }
  const live = list(s.findings).filter((f) => !f.merged_into && mustFix(f));
  const undecided = live.filter((f) => !f.disposition);
  if (undecided.length) add("mismatch", "gate_open_with_unadjudicated", `OPEN with ${undecided.map((f) => f.id).join(", ")} unadjudicated`);
  const unfixed = live.filter((f) => f.disposition === "ADOPTED" && !Number.isInteger(f.cycle_fixed) && !f.runtime_obligation);
  if ((s.gate_rule ?? "verdict") === "consensus" && unfixed.length) add("mismatch", "gate_open_with_unfixed", `OPEN with ${unfixed.map((f) => f.id).join(", ")} adopted and not fixed`);
  const voting = laneRows(s).filter((l) => VOTING.includes(l.role));
  const back = voting.flatMap((l) => list(l.results)).filter((r) => r.cycle === last.cycle && !r.dead && !r.abandoned && !r.sat_out);
  if (voting.length && !back.length) add("mismatch", "gate_open_without_review", `OPEN in cycle ${last.cycle} with no returned review of a voting lane`);
  if (!out.length) add("pass", "gate_open_has_evidence");
  return out;
}

// ---------- the event log as transitions ----------

// A move is [entity, id, to]. "@L-1": the task of that lane. "*": every lane of a review run.
const REVIEW_RULES = [
  [/^run created: mode=/, () => [["run", "", "open"]], "create_run"],
  [/^lane (\S+) assigned \(cycle/, (m) => [["review_lane", m[1], "assigned"]], "assign_task"],
  [/^lane (\S+) (returned|dead|violated): exit=/, (m) => [["review_lane", m[1], m[2]]], "record_result"],
  [/^lane (\S+) abandoned in-session/, (m) => [["review_lane", m[1], "dead"]], "abandon_lane"],
  [/^lane (\S+) failed twice in cycle \d+: failed over to backup (\S+)/, (m) => [["review_lane", m[1], "dead"], ["review_lane", m[2], "unassigned"]], "record_result"],
  [/^lane (\S+) added \(cycle/, (m) => [["review_lane", m[1], "unassigned"]], "add_lane"],
  [/^advanced to cycle (\d+)/, () => [["review_lane", "*", "unassigned"], ["review_gate", "", "unevaluated"]], null],
  [/sitting out:? (.*)$/, (m) => m[1].split(/,\s*/).map((l) => ["review_lane", l, "dead"]), null],
  [/^variant \S+ registered/, () => [["review_lane", "*", "unassigned"]], "register_variant"],
  [/^ledger (F-\d+) (?:CRITICAL|MAJOR|MINOR|NOTE) \(/, (m) => [["finding", m[1], "open"]], "ledger_add"],
  [/^adjudicate (F-\d+) -> (\S+)/, (m) => [["finding", m[1], m[2]]], "adjudicate"],
  [/^apply_consensus: ADOPTED (.*); INVALID (.*)$/, (m) => [["ADOPTED", m[1]], ["ADJUDICATED-INVALID", m[2]]].flatMap(([to, ids]) => (ids === "-" ? [] : ids.split(",").map((id) => ["finding", id, to]))), "apply_consensus"],
  [/^link_duplicate (F-\d+) -> F-\d+/, (m) => [["finding", m[1], "merged"]], "link_duplicate"],
  [/^gate evaluated: (\S+) /, (m) => [["review_gate", "", m[1]]], null],
  [/^run closed/, () => [["run", "", "closed"]], null],
  [/^(lane \S+ (attest|propose) |lane \S+ (re-assigned|attested)|cycle |ledger |gated revision|jev_|review \S+ reconciled|accept_fix|carried |reopened |close_run forced|closed \d+ Rex|not converging|wave \d+: light gate|variant |ship_variant|turn \d+|falsifier |GRADED_BREAK|outcome )/, () => [], null],
];
const BUILD_MORE = [
  [/^lane (L-\d+) plan hold answered (\S+) by (.*) -> (\w+)$/, (m) => [["lane", m[1], m[4]], ...(["done", "returned"].includes(m[4]) ? [["task", `@${m[1]}`, m[4]]] : [])], null],
  [/^task (T-\d+) accepted by the operator: lane (L-\d+)/, (m) => [["lane", m[2], "done"], ["task", m[1], "done"]], "resolve_task"],
  [/^(contract change|hold policy|wave_cap |executor changed|lanes moved|reference oracle|repro note|task \S+ closed on an unconfirmed|\S+ recorded as known issue|closed \d+ Rex|lane \S+: |lane \S+ iteration \d+: checks rerun|lane \S+ checks rerun|wave \d+ verification failed again|implementation run)/, () => [], null],
];
const BUILD_BY = {
  created: () => ["create_impl_run", [["run", "", "open"]]],
  wave_routed: (c) => ["route_wave", [["wave_merge", `W-${c.wave}`, "routed"], ["wave_gate", `W-${c.wave}`, "none"]]],
  merge_only_routed: (c) => ["route_wave", [["wave_merge", `W-${c.wave}`, "routed"], ["wave_gate", `W-${c.wave}`, "none"]]],
  iteration_assigned: (c) => ["assign_lane_iteration", [["lane", c.lane, "running"], ["task", c.task, "active"]]],
  iteration_recorded: (c) => ["record_lane_iteration", [["lane", c.lane, c.status], ...(c.status === "returned" ? [["task", `@${c.lane}`, "returned"]] : [])]],
  attested: (c) => ["record_lane_attest", [["lane", c.lane, c.status], ...(["done", "returned"].includes(c.status) ? [["task", `@${c.lane}`, c.status]] : [])]],
  attest_assigned: () => ["assign_lane_attest", []],
  lane_reset_returned: (c) => ["reset_lane", [["lane", c.lane, "returned"], ["task", c.task, "returned"]]],
  lane_reset: (c) => ["reset_lane", [["lane", c.lane, "interrupted"]]],
  merge_assigned: (c) => ["assign_wave_merge", [["wave_merge", `W-${c.wave}`, "assigned"]]],
  verification_retry: (c) => ["retry_wave_verification", [["wave_merge", `W-${c.wave}`, "assigned"], ["wave_gate", `W-${c.wave}`, "none"]]],
  merge_recorded: (c) => ["record_wave_merge", [["wave_merge", `W-${c.wave}`, "merged"]]],
  gate_cycle: (c) => ["open_wave_gate", [["wave_gate", `W-${c.wave}`, "open"]]],
  gate_no_review: (c) => ["open_wave_gate", [["wave_gate", `W-${c.wave}`, "no_review"]]],
  gate_recorded: (c) => ["record_wave_gate", [["wave_gate", `W-${c.wave}`, c.status]]],
  task_resolved: (c) => ["resolve_task", [["task", c.task, "skipped"], ...(c.retired ? [["lane", c.retired, "returned"]] : [])]],
  run_closed: () => ["close_impl_run", [["run", "", "closed"]]],
  legacy_abort_recovered: () => ["resume_remote_held_run", [["run", "", "open"]]],
};

// -> [{i, ts, what, tool, moves}] ; moves null: a line no rule knows; tool null: several tools write that line
export function eventMoves(s, events) {
  const build = kindOf(s) === "implement";
  return events.map((e, i) => {
    const what = String(e?.what ?? "");
    const row = { i, ts: e?.ts ?? null, what };
    const c = build ? classifyEvent(what) : null;
    if (c && BUILD_BY[c.type]) { const [tool, moves] = BUILD_BY[c.type](c); return { ...row, tool, moves, ...(c.type === "iteration_assigned" ? { lane: c.lane, task: c.task } : {}) }; }
    const hit = (build ? BUILD_MORE : REVIEW_RULES).find(([re]) => re.test(what));
    if (hit) return { ...row, tool: hit[2], moves: hit[1](hit[0].exec(what)) };
    return { ...row, tool: null, moves: !c || c.type === "unknown" ? null : [] };
  });
}

// Edges the tracker takes without a log line of their own: a logged step may go through SILENT ones, and an object may be
// left at the end of a LAST one.
const LAST = new Set(["lane.landed_by_repair", "lane.retired_branch", "lane.retired_branch_legacy", "lane.retired_with_task", "lane.run_closed"]);
const SILENT = new Set(["lane.created", "lane.attested_held", "lane.landed_by_repair", "lane.retired_branch",
  "task.created", "task.bundled", "task.closed_with_repair", "task.gate_landed", "task.gate_reopened", "task.normalised", "wave_merge.retried", "wave_merge.unassigned", "wave_gate.dropped", "wave_gate.outdated", "wave_gate.unopened"]);

export function tableIndex(...mods) {
  const by = {}, states = {};
  for (const m of mods) { for (const t of list(m?.TRANSITIONS)) (by[t.entity] ??= []).push(t); Object.assign(states, m?.STATES ?? {}); }
  return Object.keys(by).length ? { by, states } : null;
}
function edgesOf(table, entity, build) {
  const name = (build ? [entity] : entity === "run" ? ["review_run", "review"] : [entity]).find((n) => table?.by[n]);
  return name ? { rows: table.by[name], def: table.states[name] ?? {} } : null;
}
const goes = (t, from) => (t.to === "same" ? from : t.to);

// "edge": a listed edge. "silent": through listed edges the log has no line for. "path": only through logged ones. null: none.
export function edgeKind(rows, from, to, tool = null) {
  if (rows.some((t) => t.from.includes(from) && goes(t, from) === to)) return "edge";
  const reach = (allowed) => {
    const seen = new Set([from]);
    for (let front = [from]; front.length; ) {
      const next = [];
      for (const x of front) for (const t of rows) if (t.from.includes(x)) {
        const y = goes(t, x);
        if (y === to && (!tool || list(t.tools).includes(tool))) return true; // the last step is the logged one
        if (allowed(t) && !seen.has(y)) { seen.add(y); next.push(y); }
      }
      front = next;
    }
    return false;
  };
  return reach((t) => SILENT.has(t.id)) ? "silent" : reach(() => true) ? "path" : null;
}

// spill: events moved to tracker-events-spill.jsonl. table: tableIndex() or null.
export function walkEvents(s, { spill = [], table = null } = {}) {
  const check = "events";
  // a spill written before a save that then failed holds events the state still has: drop the repeats
  const key = (e) => `${e.ts}|${e.what}`;
  const kept = new Set(list(s.events).map(key));
  const events = [...spill.filter((e) => e?.run_id === s.run_id && !kept.has(key(e))), ...list(s.events)];
  if (!events.length) return { items: [item(check, "undecidable", "no_events", "the saved state has no event log")], moves: [], coverage: { events: 0, transitions: 0 } };
  const build = kindOf(s) === "implement";
  const moves = eventMoves(s, events);
  const out = [];
  const cov = { events: events.length, transitions: 0, direct: 0, through_unlogged_steps: 0, unknown_lines: 0 };
  const complete = /^(run created|implementation run created)/.test(String(events[0].what));
  if (!complete) out.push(item(check, "undecidable", "log_starts_late", "the first event is not the creation of the run: earlier events were lost, so starting states are taken from the log"));
  const now = new Map(); // "entity id" -> state
  const taskOf = new Map(laneRows(s).filter((l) => l.task_id).map((l) => [l.id, l.task_id]));
  if (!build) for (const [n, l] of Object.entries(s.lanes)) if ((l.added_cycle ?? 1) === 1 && !l.backup_for) now.set(`review_lane ${n}`, "unassigned");
  const noTable = new Set(), carried = new Set(), regated = new Set();
  const move = (e, entity, id, to) => {
    const k = `${entity} ${id}`;
    let from = now.get(k) ?? null;
    // a further review cycle after a recorded gate: older servers kept the recorded status until the next record, newer ones
    // drop it. The log line is the same, so either is right for the saved state
    if (entity === "wave_gate" && ["open", "no_review"].includes(to) && ["OPEN", "HELD"].includes(from)) { regated.add(id); return; }
    if (entity === "wave_gate") regated.delete(id);
    if (from === to) return;
    cov.transitions++;
    now.set(k, to);
    const where = { event: e.i, entity, id, from, to, ...(e.tool ? { tool: e.tool } : {}) };
    if (entity === "review_gate" && to === "unevaluated") return; // follows from the new cycle, no edge of its own
    const t = edgesOf(table, entity, build);
    if (!t) { noTable.add(entity); return; }
    if (entity === "review_gate" && from === null) from = t.def.initial;
    if (entity === "finding" && from === null && to !== "open") { carried.add(id); if (s.carried_from) return; } // it came with the run it continues
    if (from === null && !complete) { out.push(item(check, "undecidable", "start_state_unknown", `${k} -> ${to}`, where)); return; }
    if (from === null && entity === "task") from = t.def.initial; // a task's creation has no line
    if (t.def.values && !t.def.values.includes(to)) { out.push(item(check, "mismatch", "status_not_in_table", `${k} -> ${to}`, where)); return; }
    const kind = edgeKind(t.rows, from, to, e.tool);
    if (kind === "edge") {
      const named = t.rows.filter((x) => x.from.includes(from) && goes(x, from) === to);
      if (e.tool && !named.some((x) => list(x.tools).includes(e.tool))) out.push(item(check, "mismatch", "edge_by_unlisted_tool", `${k}: ${from ?? "new"} -> ${to} by ${e.tool}; the table lists ${[...new Set(named.flatMap((x) => list(x.tools)))].join(", ")}`, where));
      else cov.direct++;
    } else if (kind === "silent") cov.through_unlogged_steps++;
    else out.push(item(check, "mismatch", "edge_not_in_table", `${k}: ${from ?? "new"} -> ${to}${kind === "path" ? " skips a step the log should show" : ""}`, where));
  };
  let closed = false;
  for (const e of moves) {
    if (e.moves === null) { cov.unknown_lines++; out.push(item(check, "undecidable", "event_not_understood", e.what, { event: e.i })); continue; }
    if (closed && e.moves.length && !e.moves.some(([entity]) => entity === "run")) out.push(item(check, "mismatch", "change_after_close", e.what, { event: e.i }));
    if (e.lane && e.task) taskOf.set(e.lane, e.task);
    for (const [entity, id0, to] of e.moves) {
      if (id0 === "*") { for (const k of [...now.keys()]) if (k.startsWith(`${entity} `)) move(e, entity, k.slice(entity.length + 1), to); continue; }
      const id = id0.startsWith("@") ? taskOf.get(id0.slice(1)) : id0;
      if (id === undefined) { out.push(item(check, "undecidable", "lane_task_unknown", e.what, { event: e.i })); continue; }
      if (entity === "run") closed = to === "closed";
      move(e, entity, id, to);
    }
  }
  out.push(...finalStates(s, now, { complete, build, table, regated }));
  if (noTable.size) out.push(item(check, "undecidable", "no_table", `this checkout has no transition table for ${[...noTable].join(", ")}: only closed-is-final and the final states were compared for it`));
  if (cov.transitions && !out.some((x) => x.verdict === "mismatch") && table && !noTable.size) out.push(item(check, "pass", "log_follows_table", `${cov.transitions} transition(s)`));
  return { items: out, moves, coverage: cov };
}

// The states the log ends in against the saved ones. Every lane, wave and run change has a log line, so they must agree.
function finalStates(s, now, { complete, build, table, regated }) {
  const out = [];
  const differ = (entity, id, logged, saved) => out.push(item("events", complete ? "mismatch" : "undecidable", "saved_state_not_in_log", `${entity} ${id}: the log ends at ${logged ?? "nothing"}, the saved state says ${saved}`, { entity, id, from: logged ?? null, to: saved }));
  const run = now.get("run ") ?? null;
  if (run !== s.status) differ("run", "", run, s.status);
  if (!build) { // a review lane's status is also set by rows the log does not name; the replay compares those
    const derive = table?.states.finding?.derive;
    if (derive) for (const f of list(s.findings)) {
      const logged = now.get(`finding ${f.id}`) ?? null, saved = derive(f);
      if (logged !== saved && !(logged === null && s.carried_from)) differ("finding", f.id, logged, saved);
    }
    return out;
  }
  for (const l of laneRows(s)) {
    const logged = now.get(`lane ${l.id}`) ?? null;
    if (logged === l.status) continue;
    const t = edgesOf(table, "lane", build);
    if (logged && ["superseded", "interrupted", "returned"].includes(l.status) && t?.rows.some((x) => LAST.has(x.id) && x.from.includes(logged) && goes(x, logged) === l.status)) {
      if (l.status !== "interrupted" || s.status === "closed") continue;
    }
    differ("lane", l.id, logged, l.status);
  }
  for (const w of list(s.waves)) for (const entity of ["wave_merge", "wave_gate"]) {
    const derive = table?.states[entity]?.derive;
    if (!derive) continue;
    const saved = derive(w), logged = now.get(`${entity} W-${w.n}`) ?? null;
    const unread = ["none", "open", "no_review"];
    if (logged !== saved && !(entity === "wave_gate" && unread.includes(saved) && (unread.includes(logged) || regated.has(`W-${w.n}`)))) differ(entity, `W-${w.n}`, logged, saved);
  }
  for (const t of list(s.tasks)) {
    const logged = now.get(`task ${t.id}`) ?? null;
    if (t.status === "done" && logged !== "done" && !t.resolution && !t.gate_closed) differ("task", t.id, logged, t.status);
  }
  return out;
}

// Consecutive saved snapshots of an enrolled run (experiment capture): every status change must be reachable in the table.
export function walkSnapshots(states, { table = null } = {}) {
  if (states.length < 2) return [];
  const out = [];
  let changes = 0;
  const none = new Set();
  for (let i = 1; i < states.length; i++) {
    const [a, b] = [states[i - 1], states[i]];
    const build = kindOf(b) === "implement";
    const rows = (s) => new Map([["run ", ["run", s.status]],
      ...(build ? list(s.tasks).map((x) => [`task ${x.id}`, ["task", x.status]]) : []),
      ...(build ? laneRows(s).map((x) => [`lane ${x.id}`, ["lane", x.status]]) : Object.entries(s.lanes ?? {}).map(([n, x]) => [`review_lane ${n}`, ["review_lane", x.status]])),
      ...(build ? list(s.waves).flatMap((w) => ["wave_merge", "wave_gate"].filter((e) => table?.states[e]?.derive).map((e) => [`${e} W-${w.n}`, [e, table.states[e].derive(w)]])) : [])]);
    const before = rows(a);
    for (const [k, [entity, to]] of rows(b)) {
      const from = before.get(k)?.[1] ?? null;
      if (from === to) continue;
      const t = edgesOf(table, entity, build);
      if (!t) { none.add(entity); continue; }
      changes++;
      if (!edgeKind(t.rows, from, to)) out.push(item("snapshots", "mismatch", "edge_not_in_table", `revision ${b.revision}: ${k} ${from ?? "new"} -> ${to}`, { entity, from, to }));
    }
  }
  if (none.size) out.push(item("snapshots", "undecidable", "no_table", `no transition table for ${[...none].join(", ")}`));
  if (!out.length) out.push(item("snapshots", "pass", "snapshots_follow_table", `${states.length} snapshots, ${changes} state changes`));
  return out;
}

// ---------- the real tracker on a sandbox copy ----------

// Reasons that depend on the world as it is now (a moved branch, an installed tool, a stopped container), not on the rules.
const WORLD = [/environment recipe is not approved/, /verification environment changed/, /receipt is stale: integration revision changed/, /ENOENT|not a git repository|no such file/i];
const isRefusal = (err, ToolError) => err instanceof ToolError || err?.constructor?.name === "ToolError";
export const FORMAT_REFUSAL = /was written by state format/;

// ctx: {tools, ToolError, TRACKER_FORMAT, validateArgs, write(state), lost?()} ; write stores a state where the tracker finds it;
// lost() lists what the tracker asked of the machine and could not get (a repository or commit that is gone)
export async function auditLive(raw, ctx) {
  const { tools, ToolError } = ctx;
  const out = [];
  const build = kindOf(raw) === "implement";
  const runId = raw.run_id;
  const call = async (name, args) => {
    try { return { ok: true, value: await tools[name].run(args) }; }
    catch (err) { return { ok: false, refusal: isRefusal(err, ToolError), message: String(err?.message), stack: err?.stack }; }
  };
  const failed = (check, name, r) => item(check, r.refusal ? "refused" : "mismatch", r.refusal ? "tool_refuses" : "tool_crashes", `${name}: ${r.message}`, { tool: name });
  const board = build ? "impl_status" : "status";
  // as it is on disk
  ctx.write(raw);
  const asIs = await call(board, { run_id: runId });
  const formatRefused = !asIs.ok && FORMAT_REFUSAL.test(asIs.message);
  out.push(asIs.ok ? item("opens", "pass", "opens_as_saved") : formatRefused ? item("opens", "refused", "state_format", asIs.message) : failed("opens", board, asIs));
  const usable = { ...structuredClone(raw), ...(formatRefused ? { tracker_format: ctx.TRACKER_FORMAT } : {}) };
  const add = (x) => out.push(formatRefused ? { ...x, stamped: true } : x);
  // hints and boards
  ctx.write(usable);
  let bad = 0;
  for (const name of [board, "next_action", ...(build ? [] : ["get_run"])]) {
    const r = await call(name, { run_id: runId });
    if (!r.ok && build && name === "next_action" && /use the spec-ralph tools/.test(r.message)) continue; // older servers answered it for reviews only
    if (!r.ok) { bad++; add(failed("hints", name, r)); continue; }
    if (name !== "next_action") continue;
    for (const h of [...list(r.value.next_actions), ...list(r.value.now)]) {
      if (!h?.tool) continue;
      const problems = !tools[h.tool] ? ["no such tool"] : ctx.validateArgs(tools[h.tool].schema, h.args ?? {}).filter((p) => !/: required$/.test(p)); // what the caller fills in is named beside the call
      if (problems.length) { bad++; add(item("hints", "mismatch", "hint_not_callable", `${h.tool}: ${problems.join("; ")}`)); }
    }
  }
  if (!bad) add(item("hints", "pass", "hints_compute"));
  // is it stuck, and is a completed run still complete? A closed run is opened again in the sandbox copy only.
  const wasClosed = raw.status === "closed";
  const recorded = lastGate(raw)?.gate ?? null;
  const completed = wasClosed && (build ? raw.outcome === "complete" : recorded === "OPEN");
  const check = completed ? "still_complete" : "can_go_on";
  const reopened = { ...structuredClone(usable), status: "open", ...(build ? { outcome: null } : {}) };
  delete reopened.closed_at; delete reopened.close_reason;
  if (build && wasClosed && !completed) { add(item(check, "undecidable", "ended_early", `closed ${raw.outcome}: closing interrupted its lanes, so what the open run would have offered is not on record`)); return out; }
  ctx.write(reopened);
  if (build) {
    const st = await call("impl_status", { run_id: runId });
    if (!st.ok) { add(failed(check, "impl_status", st)); return out; }
    const blockers = list(st.value.completion_blockers);
    const lost = ctx.lost?.() ?? [];
    const rules = lost.length ? [] : blockers.filter((b) => !WORLD.some((re) => re.test(b)));
    const actions = list(st.value.next_actions);
    const next = actions.map((a) => a.tool).join(", ");
    if (completed && !blockers.length) add(item(check, "pass", "complete_under_new_rules"));
    else if (completed && !lost.length && !rules.length) add(item(check, "pass", "complete_as_of_its_close", `only today's state of this computer speaks against it: ${[...new Set(blockers)].join("; ")}`));
    else if (completed && !rules.length) add(item(check, "undecidable", "world_moved", `${blockers.join("; ")}; not readable here: ${lost.join(", ")}`));
    else if (completed && actions.length) add(item(check, "refused", "not_complete_under_new_rules", `${rules.join("; ")}; next: ${next}`));
    else if (completed) add(item(check, "mismatch", "completed_run_is_stuck", rules.join("; ")));
    else if (list(st.value.next).length) add(item(check, "pass", "open_run_has_next_step", next));
    else add(item(check, "mismatch", "open_run_is_stuck", "no next step is offered"));
    return out;
  }
  const g = await call("gate_status", { run_id: runId });
  if (!g.ok) { add(failed(check, "gate_status", g)); return out; }
  const n = await call("next_action", { run_id: runId });
  if (!n.ok) { add(failed(check, "next_action", n)); return out; }
  const all = [...list(n.value.now), ...list(n.value.waiting)];
  const steps = completed ? all.filter((x) => x.tool !== "close_run") : all; // giving up is no way to complete
  const why = list(g.value.reasons).join("; ");
  if (completed && g.value.gate === "OPEN") add(item(check, "pass", "complete_under_new_rules"));
  else if (completed && list(g.value.reasons).length && list(g.value.reasons).every((t) => /not covered by a review of the gated revision/.test(t)) && laneRows(raw).flatMap((l) => list(l.results)).every((r) => !r.target))
    add(item(check, "undecidable", "record_predates_rule", `${why}. The server of this run did not record which revision a review read, so the saved state cannot show it; the replay of its calls does`));
  else if (completed) add(item(check, steps.length ? "refused" : "mismatch", steps.length ? "not_complete_under_new_rules" : "completed_run_is_stuck", why));
  else if (g.value.gate === "OPEN" && recorded === "HELD") add(item(check, "mismatch", "held_gate_now_opens", `recorded HELD: ${list(lastGate(raw)?.reasons).join("; ")}`));
  else if (g.value.gate !== "OPEN" && !steps.length) add(item(check, "mismatch", "run_is_stuck", why));
  else add(item(check, "pass", steps.length && steps.every((x) => x.tool === "close_run") ? "only_close_left" : "has_next_step", why));
  return out;
}

// ---------- transcripts ----------

export const trackerTool = (name, server) => {
  const n = String(name ?? "");
  if (server) return /review.tracker|orbstack/.test(server) ? n.replace(/^.*__/, "") : null;
  return /(?:review.tracker|orbstack)(?:__|[./])([a-z_]+)$/.exec(n)?.[1] ?? null;
};
const textOf = (c) => (typeof c === "string" ? c : list(c).map((x) => (typeof x === "string" ? x : x?.text ?? "")).join("\n"));
const parseJson = (t) => { try { return JSON.parse(t); } catch { return undefined; } };
const NEXT_ACTION = '\n{"next_action"';

// One reader per session file: feed(line), then done() -> {calls: [{id, ts, n, tool, args, result: {ok, text, value?} | null}], writes}
export function transcriptReader({ keepWrite = (p) => /\.(md|txt|json)$/.test(p) } = {}) {
  const calls = new Map(), writes = [];
  const start = (id, ts, tool, args) => { if (id && !calls.has(id)) calls.set(id, { id, ts: ts ?? null, n: calls.size, tool, args: isObj(args) ? args : {}, result: null }); };
  const finish = (id, ts, text, isError, extra = {}) => {
    const c = calls.get(id);
    if (!c || c.result) return;
    const value = parseJson(text);
    c.result = { ok: !isError, text, at: ts ?? null, ...(value !== undefined ? { value } : {}), ...extra };
  };
  const codex = (p, ts) => {
    if (p.type === "function_call") {
      const tool = trackerTool(p.namespace ? `${String(p.namespace).replace(/__$/, "")}__${p.name}` : p.name);
      if (tool) start(p.call_id, ts, tool, typeof p.arguments === "string" ? parseJson(p.arguments) : p.arguments);
    } else if (p.type === "function_call_output" && calls.has(p.call_id)) {
      let o = p.output;
      const j = typeof o === "string" ? parseJson(o) : undefined;
      if (Array.isArray(j) || Array.isArray(j?.content)) o = j;
      const text = textOf(isObj(o) ? o.content ?? "" : o).replace(/^(?:Wall time:.*\n)?Output:\n/, "");
      // some versions put no error mark on a refused call; the tracker answers an accepted one with JSON, a refused one with prose
      finish(p.call_id, ts, text, (isObj(o) && (o.success === false || o.isError === true || o.is_error === true)) || parseJson(text) === undefined);
    } else if (/^mcp_tool_call_(begin|end)$/.test(p.type)) {
      const tool = trackerTool(p.invocation?.tool, p.invocation?.server);
      if (!tool) return;
      start(p.call_id, ts, tool, p.invocation.arguments);
      if (p.type !== "mcp_tool_call_end") return;
      const good = p.result?.Ok ?? p.result?.ok;
      calls.get(p.call_id).result = null; // this record carries the error mark, so it wins
      if (good) finish(p.call_id, ts, textOf(good.content), good.isError === true || good.is_error === true);
      else finish(p.call_id, ts, String(p.result?.Err ?? p.result?.err ?? "no result"), true, { transport: true });
    }
  };
  const wanted = (line) => { // session files run to gigabytes: parse only the lines that can matter
    if (/review.tracker|orbstack/.test(line) || /"name":\s*"Write"/.test(line)) return true;
    const id = /"(?:tool_use_id|call_id)":\s*"([^"]+)"/.exec(line)?.[1];
    return id !== undefined && [...line.matchAll(/"(?:tool_use_id|call_id)":\s*"([^"]+)"/g)].some((m) => calls.has(m[1]));
  };
  const feed = (line) => {
    if (!/tool_use|tool_result|function_call|mcp_tool_call/.test(line) || !wanted(line)) return;
    const d = parseJson(line);
    if (!isObj(d)) return;
    for (const c of list(d.message?.content)) {
      if (c?.type === "tool_use") {
        const tool = trackerTool(c.name);
        if (tool) start(c.id, d.timestamp, tool, c.input);
        else if (c.name === "Write" && typeof c.input?.file_path === "string" && typeof c.input.content === "string" && keepWrite(c.input.file_path)) writes.push({ ts: d.timestamp, path: c.input.file_path, content: c.input.content });
      } else if (c?.type === "tool_result" && calls.has(c.tool_use_id)) {
        const text = textOf(c.content);
        const file = /saved to:?\s+(\S+)/.exec(text.slice(0, 500))?.[1];
        finish(c.tool_use_id, d.timestamp, text, c.is_error === true, /^<persisted-output>|^Output too large/.test(text) ? { cut: true, ...(file ? { file } : {}) } : {});
      }
    }
    if (isObj(d.payload)) codex(d.payload, d.timestamp);
    else if (/^(function_call|mcp_tool_call)/.test(d.type ?? "")) codex(d, d.timestamp);
  };
  return { feed, done: () => ({ calls: [...calls.values()], writes }) };
}
export function parseTranscript(text, opts) {
  const r = transcriptReader(opts);
  for (const line of String(text).split("\n")) r.feed(line);
  return r.done();
}

// calls of many files -> {runs: Map run_id -> calls in order, loose}; a create call belongs to the run its result names
export function groupCalls(calls) {
  const seen = new Set(), runs = new Map(), loose = [];
  for (const c of [...calls].sort((a, b) => String(a.ts ?? "").localeCompare(String(b.ts ?? "")) || a.n - b.n)) {
    if (seen.has(c.id)) continue; // a resumed session repeats its history in a new file
    seen.add(c.id);
    const id = c.args.run_id ?? c.result?.value?.run_id ?? (c.result?.ok && /^create_/.test(c.tool) ? /"run_id":\s*"([ri]-[0-9a-f-]{36})"/.exec(c.result.text)?.[1] : undefined);
    if (typeof id !== "string") { loose.push(c); continue; }
    if (!runs.has(id)) runs.set(id, []);
    runs.get(id).push(c);
  }
  return { runs, loose };
}

// ---------- a review run's calls from its saved state ----------

const PROSE = "stand-in text: the recorded text was not found";
const present = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));
const claimOf = (c) => (isObj(c) ? { scope_kind: c.scope_kind, scope_ref: c.scope_ref, trigger: c.trigger, consequence: c.consequence, evidence: c.evidence } : {});

// -> {calls: [{tool, args, result: {ok, expect?, value?}, output?}], gaps: [why]} ; expect: what the record says came of the call
export function reconstructCalls(s, { spill = [] } = {}) {
  const gaps = new Set();
  const gap = (t) => gaps.add(t);
  const events = [...spill.filter((e) => e.run_id === s.run_id), ...list(s.events)];
  if (!/^run created/.test(String(events[0]?.what))) gap("the event log does not start at the creation of the run");
  const calls = [];
  const lanes = s.lanes ?? {};
  const byId = new Map(list(s.findings).map((f) => [f.id, f]));
  const seen = new Map();
  const nth = (k) => { const n = seen.get(k) ?? 0; seen.set(k, n + 1); return n; };
  const plan = s.artifact_path ?? `${s.base_dir}/plan-under-review.md`;
  const withPlan = (snapshot) => (snapshot && (s.confirmation_scope === "diff" || s.artifact_path) ? { snapshot, artifact_path: plan } : { snapshot });
  const take = (flag) => { const v = flags.delete(flag); return v ? { force: true } : {}; };
  const flags = new Set();
  let cycle = 1;
  const attestText = (lane, ids) => {
    const rows = list(s.findings).flatMap((f) => list(f.attestations).filter((a) => a.lane === lane && a.cycle === cycle && a.via !== "manual" && (!ids || ids.includes(f.id))).map((a) => `ATTEST ${f.id}: ${a.stance} — ${String(a.evidence ?? "checked").replace(/\s+/g, " ")}`));
    return `${rows.join("\n") || "no attestation line"}\n`;
  };
  events.forEach((e, i) => {
    const what = String(e.what ?? "");
    const push = (tool, args, result = {}) => { calls.push({ tool, args: present(args), result: { ok: true, ...result }, from: i, ts: e.ts ?? null }); return calls.at(-1); };
    const on = (re, fn) => { const m = re.exec(what); if (m) fn(m); return Boolean(m); };
    on(/^run created: mode=(\w+), gate_rule=(\w+)/, (m) => {
      const named = / lanes=(\S+)/.exec(what)?.[1].split("+").map((x) => x.split(":")[0]).filter((n) => lanes[n]); // a lane added later in cycle 1 is not in it
      push("create_run", {
        name: s.name || "run", mode: m[1], gate_rule: m[2], base_dir: s.base_dir,
        lanes: Object.entries(lanes).filter(([n, l]) => (named ? named.includes(n) : (l.added_cycle ?? 1) === 1 && !l.backup_for)).map(([lane, l]) => present({ lane, role: l.role, lens: l.lens, model: l.model, effort: l.effort, timeout_sec: l.timeout_sec, idle_timeout_sec: l.idle_timeout_sec, backup: l.backup })),
        cycle_cap: s.cycle_cap, cycle_scope: s.cycle_scope, behaviors: isObj(s.behaviors) && Object.keys(s.behaviors).length ? Object.fromEntries(Object.entries(s.behaviors).map(([k, b]) => [k, isObj(b) ? present(b) : b])) : undefined,
        convergence_check: s.convergence_check, confirmation_scope: s.confirmation_scope ?? "full", review_contract_version: s.review_contract_version ?? 0,
        skeleton_stage: s.skeleton_stage, tags: list(s.tags).length ? s.tags : undefined, carry_from: s.carried_from, gate_for: s.gate_for,
        monotonic_gate: s.monotonic_gate, plan_adherence: s.plan_adherence, reachability_rules: s.reachability_rules, ...withPlan(s.snapshots?.["1"]),
      });
      if (s.runtime) gap("the runtime evidence contract is left out: receipts need containers");
      if (s.require_skeleton) gap("require_skeleton is left out: prompts are stand-ins");
    }) ||
    on(/^lane \S+ (?:(?:attest|propose) task )?re-assigned by force/, () => flags.add("assign")) ||
    on(/^lane (\S+) assigned \(cycle \d+, attempt/, (m) => push("assign_task", { lane: m[1], prompt_file: "@prompt", ...take("assign") })) ||
    on(/^lane (\S+) (returned|dead|violated): exit=(-?\d+|null) verdict=(\S+)(?: \((.*)\))?$/, (m) => {
      const r = list(lanes[m[1]]?.results).filter((x) => !x.abandoned && !x.sat_out)[nth(`result ${m[1]}`)] ?? {};
      const verdict = m[4] === "none" ? null : m[4];
      const forced = verdict && (/forced/.test(m[5] ?? "") || r.forced);
      push("record_result", { lane: m[1], exit_code: Number(m[3]) || 0, ...(forced ? { verdict, must_fix: r.must_fix, force: true } : {}), ...(m[2] === "dead" && !Number(m[3]) ? { dead: true } : {}) }, { expect: { status: m[2], verdict } })
        .output = { file: r.output_file, raw: r.raw_output, verdict: r.parsed_verdict ?? (forced ? null : verdict), must_fix: r.parsed_must_fix ?? r.must_fix, review: r.review_reconciliation?.error ? null : r.review_reconciliation, status: m[2] };
    }) ||
    on(/^wave \d+: light gate .*sitting out (.*)$/, (m) => { for (const lane of m[1].split(/,\s*/)) { push("abandon_lane", { lane }); calls.at(-1).standIn = "a lane the build left out of a light gate is abandoned instead"; } }) ||
    on(/^lane (\S+) abandoned in-session/, (m) => push("abandon_lane", { lane: m[1] })) ||
    on(/^lane (\S+) (attest|propose) task (?:(A-\d+) )?assigned \(cycle \d+\): (.*)$/, (m) => push("assign_task", { lane: m[1], kind: m[2], finding_ids: m[4].split(/,\s*/), ...take("assign") }, { value: { task_id: m[3] } })) ||
    on(/^lane (\S+) (attest|propose) returned: exit=(-?\d+)/, (m) => {
      const r = list(lanes[m[1]]?.aux_results).filter((x) => x.kind === m[2] && !x.abandoned)[nth(`aux ${m[1]} ${m[2]}`)] ?? {};
      if (m[2] === "attest") for (const f of list(r.finding_ids)) nth(`attested ${m[1]} ${cycle} ${f}`);
      push("record_result", { lane: m[1], kind: m[2], exit_code: Number(m[3]), task_id: r.id }).output = { file: r.output_file, attest: m[2] === "attest" ? attestText(m[1], r.finding_ids) : null };
    }) ||
    on(/^lane (\S+) attested: (.*)$/, (m) => push("attest", { lane: m[1], ...(m[2].split(/,\s*/).filter((x) => nth(`attested ${m[1]} ${cycle} ${x.split(":")[0]}`)).length ? { force: true } : {}), attestations: m[2].split(/,\s*/).map((x) => {
      const [finding_id, stance] = x.split(":");
      const a = list(byId.get(finding_id)?.attestations).findLast((y) => y.lane === m[1] && y.stance === stance && y.cycle === cycle);
      return present({ finding_id, stance, evidence: a?.evidence, snapshot: a?.snapshot });
    }) })) ||
    on(/^ledger (F-\d+) independently re-reported by (\S+)(.*)$/, (m) => {
      const f = byId.get(m[1]);
      const r = list(f?.independent_reports).find((x) => x.lane === m[2] && !x.from_finding) ?? {};
      push("ledger_add", { severity: r.severity ?? f?.severity, description: r.description || PROSE, lane: m[2], duplicate_of: /\(against (F-\d+)/.exec(m[3])?.[1] ?? m[1], ref: r.ref, scope: r.scope, ...claimOf(r.claim) });
    }) ||
    on(/^ledger (F-\d+) (\w+) \(/, (m) => {
      const f = byId.get(m[1]);
      if (!f) { gap("the log names a finding the ledger does not hold"); return; }
      push("ledger_add", { severity: m[2], description: f.description || PROSE, lane: f.lane, ref: f.ref, fix: f.fix, repro: f.repro, scope: f.scope, cycle_added: f.cycle_added === cycle ? undefined : f.cycle_added, gate_defect: f.gate_defect, coverage: f.coverage, test_hardening: f.test_hardening, ...claimOf(f.claim) }, { value: { id: m[1] } });
    }) ||
    on(/^adjudicate (F-\d+) -> (\S+)/, (m) => {
      const f = byId.get(m[1]) ?? {};
      const k = nth(`adjudication ${m[1]}`);
      const a = [...list(f.adjudication_history), { disposition: f.disposition, note: f.disposition_note, cycle_fixed: f.cycle_fixed, user_decision: f.user_decision }][k] ?? {};
      if (a.disposition !== m[2]) gap("an adjudication in the log is not the one the ledger holds");
      push("adjudicate", { finding_id: m[1], disposition: m[2], note: a.note || (k ? PROSE : undefined), cycle_fixed: a.cycle_fixed, evidence: m[2] === "ADOPTED" ? f.adoption_evidence : undefined, user_decision: a.user_decision?.text, ...(k ? { force: true } : {}) });
    }) ||
    on(/^apply_consensus: ADOPTED (.*); INVALID (.*)$/, (m) => {
      const ids = (t) => (t === "-" ? [] : t.split(","));
      for (const id of [...ids(m[1]), ...ids(m[2])]) nth(`adjudication ${id}`);
      push("apply_consensus", {}, { expect: { adopted: ids(m[1]), adjudicated_invalid: ids(m[2]) } });
    }) ||
    on(/^link_duplicate (F-\d+) -> (F-\d+)(.*)$/, (m) => push("link_duplicate", { finding_id: m[1], duplicate_of: m[2], ...(/forced/.test(m[3]) ? { force: true } : {}) })) ||
    on(/^(cycle advance|close_run) forced/, () => flags.add("late")) ||
    on(/^advanced to cycle (\d+)(?: on snapshot (.*?))? \(cycle/, (m) => { cycle = Number(m[1]); push("next_cycle", { ...withPlan(m[2]), ...take("late") }, { expect: { cycle } }); }) ||
    on(/^gated revision for cycle \d+: (.*)$/, (m) => push("gate_status", withPlan(m[1]))) ||
    on(/^gate evaluated: (\S+) /, (m) => {
      const prev = calls.at(-1);
      const reasons = list(s.gate_evaluations)[nth("evaluation") + Math.max(0, list(s.gate_evaluations).length - events.filter((x) => /^gate evaluated/.test(x.what)).length)]?.reasons;
      const result = { expect: { gate: m[1], ...(reasons ? { reasons } : {}) } };
      if (prev?.tool === "gate_status" && prev.from === i - 1 && prev.args.snapshot) Object.assign(prev.result, result);
      else push("gate_status", {}, result);
    }) ||
    on(/^lane (\S+) added \(cycle \d+, (\w+)\)/, (m) => push("add_lane", { lane: m[1], role: m[2], lens: lanes[m[1]]?.lens, model: lanes[m[1]]?.model, effort: lanes[m[1]]?.effort })) ||
    on(/^review (\S+) reconciled (\d+)\/\d+/, (m) => {
      const r = list(lanes[m[1]]?.results).findLast((x) => x.cycle === cycle && x.review_reconciliation);
      const k = `reconciled ${m[1]} ${cycle}`;
      const from = seen.get(k) ?? 0;
      seen.set(k, Number(m[2]));
      push("reconcile_review", { lane: m[1], resolutions: Object.values(r?.review_reconciliation?.resolutions ?? {}).slice(from, Number(m[2])) });
    }) ||
    on(/^accept_fix (F-\d+)/, (m) => push("accept_fix", { finding_id: m[1], operator_decision: list(byId.get(m[1])?.attestations).findLast((a) => a.grade === "operator")?.evidence ?? PROSE })) ||
    on(/^run closed(?: \(gate (\S+)\))?(?:: ([\s\S]*))?$/, (m) => push("close_run", { reason: m[2]?.trim() || s.close_reason || PROSE, ...take("late") }, { expect: { gate: m[1] ?? s.gate_at_close?.gate } })) ||
    on(/^jev_/, () => gap("scoring calls of an outside service are left out")) ||
    on(/^(variant|ship_variant|turn|falsifier|GRADED_BREAK|outcome) /, () => gap("campaign calls (variants, turns, outcomes) are not rebuilt from the log"));
  });
  return { calls, gaps: [...gaps] };
}

// A build's gate run is created and moved on by the build's own tools, so a transcript of it lacks those calls: they are
// rebuilt from the saved state and put in by time.
export function withBuildCalls(calls, s) {
  if (!isGateRun(s) || calls.some((c) => c.tool === "create_run")) return calls;
  const made = reconstructCalls(s).calls.filter((c) => ["create_run", "next_cycle", "gate_status", "close_run"].includes(c.tool) && !calls.some((x) => x.tool === c.tool) || c.standIn);
  return [...made, ...calls].sort((a, b) => String(a.ts ?? "").localeCompare(String(b.ts ?? "")));
}
export const isGateRun = (s) => Boolean(s?.gate_for) || String(s?.name ?? "").startsWith("spec-ralph-gate-");

// ---------- real replay of a review run ----------

const OUTSIDE = { jev_check_evidence: "calls a scoring service", jev_find_duplicates: "calls a scoring service" };
const DEPLOYMENT = /deployment|run_claim_check|claim_check/;
const PATH_ARGS = ["prompt_file", "output_file", "err_file", "artifact_path", "base_dir", "run_id", "carry_from", "gate_for"];

// Choices an old call does not name because they did not exist: the run keeps the rules it was created under. What the
// sandbox cannot offer is left out and noted.
function translateCreate(args, saved, note) {
  const a = { ...args };
  if (saved && a.review_contract_version === undefined && !saved.review_contract_version) { a.review_contract_version = 0; note("created with review_contract_version 0, as the run had"); }
  if (saved && a.confirmation_scope === undefined && (saved.confirmation_scope ?? "full") === "full") { a.confirmation_scope = "full"; note("created with confirmation_scope full, as the run had"); }
  if (saved && a.gate_rule === undefined) a.gate_rule = saved.gate_rule ?? "verdict";
  for (const [k, why] of [["runtime", "receipts need containers"], ["workspace", "its repositories are not in the sandbox"], ["experiment_manifest", "enrolment writes an archive"]])
    if (a[k] !== undefined) { delete a[k]; note(`${k} left out: ${why}`); }
  for (const k of ["runtime_repo", "min_server_version", "routing_menu", "routing_ceiling", "routing_policy", "continue_confirmation"]) delete a[k];
  a.routing = "off";
  return a;
}

// A call the record accepted and the tracker refuses now: the refusal is reported, then the replay goes on with a call that
// meets the rule, so the rest of the run is still exercised. -> new args, or null
function repair(tool, args, message) {
  const without = (o, ...ks) => Object.fromEntries(Object.entries(o).filter(([k]) => !ks.includes(k)));
  if (tool === "create_run") {
    if (/lane_mcp_servers/.test(message) && args.lane_mcp_servers) return without(args, "lane_mcp_servers");
    if (/model|effort/.test(message) && list(args.lanes).some((l) => l?.model || l?.effort || l?.backup)) return { ...args, lanes: args.lanes.map((l) => (isObj(l) ? { ...without(l, "model", "effort"), ...(isObj(l.backup) ? { backup: { lane: l.backup.lane } } : {}) } : l)) };
    if (/confirmation_scope|artifact_path/.test(message) && args.confirmation_scope !== "full") return { ...without(args, "artifact_path"), confirmation_scope: "full" };
    if (/carry_from/.test(message) && args.carry_from) return without(args, "carry_from");
    if (/^name/.test(message)) return { ...args, name: String(args.name ?? "run").slice(0, 190) || "run" };
  }
  if (tool === "add_lane" && /model|effort/.test(message) && (args.model || args.effort)) return without(args, "model", "effort");
  if (tool === "ledger_add") {
    if (/needs scope_kind/.test(message)) return { ...args, ...Object.fromEntries(["scope_ref", "trigger", "consequence", "evidence"].map((k) => [k, args[k]?.trim?.() ? args[k] : PROSE])), scope_kind: ["requirement", "stakes", "new_scope"].includes(args.scope_kind) ? args.scope_kind : "requirement" };
    if (/drop scope/.test(message)) return without(args, "scope");
    if (/pass scope/.test(message)) return { ...args, scope: "in_diff" };
  }
  if (tool === "adjudicate") {
    if (/no evidenced corroboration/.test(message)) return { ...args, evidence: PROSE };
    if (/requires a note|needs a note/.test(message)) return { ...args, note: PROSE };
    if (/requires force=true/.test(message)) return { ...args, force: true, note: args.note ?? PROSE };
  }
  return null;
}

// job: {calls, saved (tracker.json or null), writes: [{ts, path, content}], source: "transcript" | "state", gaps, companions: [ids indexed in the sandbox]}
// ctx: {tools, ToolError, validateArgs, dir (sandbox), stateDir}
export async function replayReview(job, ctx) {
  const { tools, ToolError, dir } = ctx;
  const { saved } = job;
  const check = job.source === "state" ? "replay_from_state" : "replay_from_transcript";
  const out = [], notes = new Set();
  const cov = { calls: job.calls.length, run: 0, accepted: 0, refused_as_recorded: 0, refused_new: 0, newly_accepted: 0, undecidable: 0, stand_in_inputs: 0, went_on_with_a_repaired_call: 0 };
  const note = (t) => notes.add(t);
  const base = path.join(dir, "base");
  fs.mkdirSync(base, { recursive: true });
  if (!job.calls.some((c) => c.tool === "create_run" && c.result?.ok)) {
    cov.undecidable = job.calls.length;
    return { items: [item(check, "undecidable", "creation_not_recorded", "no recorded, accepted create_run for this run: the calls have no starting state")], coverage: cov, notes: [] };
  }
  const shaMap = new Map(), idMap = new Map(), auxMap = new Map(), pathMap = new Map(), pending = new Map();
  let runId = null, files = 0, diverged = null;
  const swap = (v) => {
    if (typeof v === "string") {
      let t = v;
      for (const [a, b] of shaMap) if (t.includes(a)) t = t.split(a).join(b);
      return idMap.size ? t.replace(/\bF-\d{3,}\b/g, (x) => idMap.get(x) ?? x) : t;
    }
    if (Array.isArray(v)) return v.map(swap);
    return isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)])) : v;
  };
  const origBase = saved?.base_dir ?? job.calls.find((c) => c.tool === "create_run").args.base_dir ?? null;
  const absOf = (p) => (path.isAbsolute(p) || !origBase ? p : path.join(origBase, p));
  // a later run on the same base_dir moved this run's cycle directories aside; the plain path may hold that later run's file
  const places = (p) => { const m = /^(.*\/review-run)\/(c\d+\/.*)$/.exec(p); return m && saved ? [path.join(m[1], `archive-${saved.run_id}`, m[2]), p] : [p]; };
  const readFirst = (paths) => { for (const p of paths) { try { const st = fs.statSync(p); if (st.isFile() && st.size < 8e6) return fs.readFileSync(p, "utf8"); } catch {} } return null; };
  const writtenBefore = (p, ts) => list(job.writes).filter((w) => w.path === p && (!ts || !w.ts || w.ts <= ts)).at(-1)?.content ?? null;
  const place = (name, text) => { const f = path.join(dir, "files", `${++files}-${name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-60)}`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
  const stateFile = path.join(base, "review-run", "tracker.json");
  const watched = [stateFile, path.join(ctx.stateDir, "runs-index.json")];
  const read = (f) => { try { return fs.readFileSync(f); } catch { return null; } };
  const putBack = (kept) => kept.forEach((buf, k) => { if (buf) { fs.writeFileSync(`${watched[k]}.back`, buf); fs.renameSync(`${watched[k]}.back`, watched[k]); } });
  const live = () => { const b = read(stateFile); return b ? JSON.parse(b) : null; };

  // the plan file at a revision: the tracker's own copy, the file itself, a recorded Write, else a stand-in with its own hash
  const planAt = (c, p, snapshot) => {
    const orig = absOf(p);
    const target = pathMap.get(orig) ?? path.join(dir, "files", `plan-${pathMap.size}.md`);
    pathMap.set(orig, target);
    const want = String(snapshot ?? "").toLowerCase();
    const real = [origBase ? readFirst([path.join(origBase, "review-run", "snapshots", `${want}.md`)]) : null, readFirst([orig]), ...list(job.writes).filter((w) => w.path === orig).map((w) => w.content)].find((t) => t !== null && sha(t) === want);
    const text = real ?? `stand-in for revision ${want}\n`;
    if (real === undefined && c.result.ok) { shaMap.set(snapshot, sha(text)); c.standIn = "a plan revision was not found: a stand-in with its own hash"; }
    else if (real === undefined) c.blind = "the plan file of a refused call was not found";
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
    return target;
  };
  const prepare = (c) => {
    let a = structuredClone(c.args);
    if (c.tool === "create_run") {
      a = translateCreate(a, saved, note);
      a.base_dir = base;
      if (/\/claude-\d+\/[^/]+\/[^/]+\/scratchpad(\/|$)/.test(base)) a.ephemeral = true;
      if (a.carry_from && !list(job.companions).includes(a.carry_from)) c.standIn = "the run it carries findings from was not found";
    } else a.run_id = runId;
    if (a.cwd !== undefined) a.cwd = base;
    if (typeof a.artifact_path === "string") a.artifact_path = planAt(c, a.artifact_path, a.snapshot);
    if (typeof a.prompt_file === "string") {
      const orig = absOf(a.prompt_file);
      const text = a.prompt_file === "@prompt" ? null : writtenBefore(orig, c.ts) ?? readFirst(places(orig));
      if (text === null) c.standIn = "a prompt was not found";
      a.prompt_file = place(path.basename(orig), text ?? "stand-in prompt\n");
    }
    for (const k of ["output_file", "err_file"]) if (typeof a[k] === "string") {
      const orig = absOf(a[k]);
      if (!pathMap.has(orig)) pathMap.set(orig, path.join(dir, "out", `${pathMap.size}-${path.basename(orig)}`));
      a[k] = pathMap.get(orig);
    }
    delete a.attempt_id;
    if (a.task_id !== undefined) { if (auxMap.has(a.task_id)) a.task_id = auxMap.get(a.task_id); else delete a.task_id; }
    for (const [k, v] of Object.entries(a)) if (!PATH_ARGS.includes(k)) a[k] = swap(v);
    return a;
  };
  // the output a lane left, written after the assignment as the lane would have
  const writeOutput = (c, a) => {
    const kind = c.args.kind ?? "review";
    const queue = pending.get(`${c.args.lane} ${kind}`) ?? [];
    const task = (kind !== "review" && a.task_id ? queue.find((t) => t.task_id === a.task_id) : null) ?? queue[0];
    const dest = a.output_file ?? task?.output;
    if (!dest) return;
    const o = c.output ?? {};
    const orig = o.file ?? task?.original ?? (c.args.output_file ? absOf(c.args.output_file) : null);
    const row = laneRows(saved).flatMap((l) => list(l.results)).find((x) => orig && x.output_file === orig);
    let text = o.raw || row?.raw_output || (orig ? readFirst(places(orig)) : null);
    if (text === null || text === undefined) {
      const was = { ...(isObj(c.result.value) ? c.result.value : {}), ...o };
      if (kind === "review" && ["dead", "violated"].includes(was.status)) return; // the lane left nothing usable
      const target = live()?.lanes?.[c.args.lane]?.task?.target?.snapshot;
      if (kind === "attest") text = o.attest ?? `${list(was.applied).map((x) => `ATTEST ${x.finding_id}: ${x.stance} — stand-in evidence`).join("\n") || "no attestation line"}\n`;
      else if (kind === "propose") text = "stand-in patch\n";
      else text = `${o.review ? `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: target ?? o.review.reviewed_revision, findings: o.review.findings })}` : "stand-in review"}\n${was.verdict === "SHIP" ? "VERDICT: SHIP\n" : was.verdict ? `VERDICT: FIX-FIRST (${was.must_fix ?? 0} must-fix)\n` : ""}`;
      c.standIn = "a lane's output was not found: built from the recorded outcome";
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, swap(text));
    const after = new Date(Date.now() + 50); // a file's own clock can lag a few ms behind the assignment
    fs.utimesSync(dest, after, after);
  };
  const run = async (tool, args) => {
    if (!tools[tool]) return { ok: false, refusal: true, message: `unknown tool "${tool}"` };
    const problems = ctx.validateArgs(tools[tool].schema, args);
    if (problems.length) return { ok: false, refusal: true, message: `invalid arguments for ${tool}:\n- ${problems.join("\n- ")}` };
    try { return { ok: true, value: await tools[tool].run(args) }; }
    catch (err) { return { ok: false, refusal: isRefusal(err, ToolError), message: String(err?.message), stack: String(err?.stack) }; }
  };
  const settle = (c, v) => { // what later calls refer to
    const was = isObj(c.result.value) ? c.result.value : {};
    const kind = c.args.kind ?? "review";
    const k = `${c.args.lane} ${kind}`;
    if (c.tool === "create_run") runId = v.run_id;
    if (c.tool === "assign_task") {
      const row = { output: v.output_file, original: was.output_file ?? (c.args.output_file ? absOf(c.args.output_file) : null), task_id: v.task_id };
      pending.set(k, kind === "review" ? [row] : [...(pending.get(k) ?? []), row]);
      if (was.task_id && v.task_id) auxMap.set(was.task_id, v.task_id);
    }
    if (c.tool === "record_result" && kind !== "review") pending.set(k, (pending.get(k) ?? []).filter((t) => t.task_id !== v.task_id && t !== pending.get(k)[0]));
    if (c.tool === "ledger_add" && was.id && v.id && was.id !== v.id) idMap.set(was.id, v.id);
  };
  const compare = (c, v) => { // the recorded outcome against the new one: only what a user would act on
    const was = { ...(isObj(c.result.value) ? c.result.value : {}), ...(c.result.expect ?? {}) };
    const gateNow = v.gate ?? v.gate_at_close?.gate, gateWas = was.gate ?? was.gate_at_close?.gate;
    if (gateWas && gateNow && gateWas !== gateNow) {
      if (isGateRun(saved)) return ["undecidable", "gate_run_of_a_build", `recorded ${gateWas}, now ${gateNow}: ${list(v.reasons ?? v.gate_at_close?.reasons).join("; ") || "no reason"}. A gate run is judged with its build, and only the build's last state is on record`];
      if (gateNow === "OPEN") return ["mismatch", "gate_opens_where_it_held", list(was.reasons ?? was.gate_at_close?.reasons).join("; ") || "recorded HELD"];
      return ["refused", "gate_holds_where_it_opened", list(v.reasons ?? v.gate_at_close?.reasons).join("; ")];
    }
    if (c.tool === "next_cycle" && was.cycle && v.cycle !== was.cycle) return ["mismatch", "other_cycle", `recorded ${was.cycle}, now ${v.cycle}`];
    if (c.tool === "record_result" && was.status && v.status && was.status !== v.status) return ["mismatch", "other_lane_status", `recorded ${was.status}, now ${v.status}`];
    if (c.tool === "apply_consensus") for (const k of ["adopted", "adjudicated_invalid"]) if (Array.isArray(was[k])) {
      const now = list(v[k]).join(","), old = was[k].map((x) => idMap.get(x) ?? x).join(",");
      if (now !== old) return ["refused", "other_consensus", `${k}: recorded ${old || "none"}, now ${now || "none"}; ${list(v.left_for_operator).join("; ")}`];
    }
    return null;
  };

  const changes = (before, tool, i) => { // what the call changed, against the table
    if (!ctx.unlistedChanges) return;
    for (const x of ctx.unlistedChanges(before, live(), tool)) out.push(item(check, "mismatch", "change_not_in_table", `${x.entity} ${x.id}: ${x.from ?? "new"} -> ${x.to} by ${tool}`, { call: i, tool }));
    cov.changes_checked_with_table = (cov.changes_checked_with_table ?? 0) + 1;
  };
  for (const [i, c0] of job.calls.entries()) {
    const c = { ...c0 };
    const say = (verdict, code, detail, extra = {}) => { if (verdict === "undecidable") cov.undecidable++; out.push(item(check, verdict, code, detail, { call: i, tool: c.tool, ...extra })); };
    if (OUTSIDE[c.tool] || DEPLOYMENT.test(c.tool)) { say("undecidable", "needs_outside_service", OUTSIDE[c.tool] ?? "works on containers"); continue; }
    if (!c.result) { say("undecidable", "no_recorded_result", "the transcript has no result for this call; it was not replayed"); continue; }
    if (c.result.transport) { say("undecidable", "transport_error", c.result.text); continue; }
    if (!runId && c.tool !== "create_run") { say("undecidable", "before_creation", "a call before the creation was recorded"); continue; }
    if (runId && c.tool === "create_run") { say("undecidable", "second_creation", "another create_run in this run's calls was not replayed"); continue; }
    const args = prepare(c);
    if (c.tool === "record_result") writeOutput(c, args);
    const kept = c.result.ok ? null : watched.map(read);
    const was = ctx.unlistedChanges ? live() : null;
    let r = await run(c.tool, args);
    cov.run++;
    if (c.standIn) { cov.stand_in_inputs++; note(c.standIn); }
    if (!r.ok && !r.refusal) { say("mismatch", "tool_crashes", r.message, { stack: r.stack.split("\n").slice(1, 3).join(" ").trim() }); diverged ??= i; continue; }
    if (!c.result.ok) {
      if (c.blind) { if (r.ok) putBack(kept); say("undecidable", "refused_on_lost_input", c.blind); }
      else if (!r.ok) { cov.refused_as_recorded++; if (r.message !== c.result.text.split(NEXT_ACTION)[0]) note("some refusals carry another text than recorded"); }
      else { putBack(kept); cov.newly_accepted++; say("pass", "newly_accepted", `refused then: ${c.result.text}`); } // the recorded run went on without this change
      continue;
    }
    if (!r.ok) {
      if (diverged !== null) { say("undecidable", "after_divergence", `${r.message} (may follow from call ${diverged})`); continue; }
      if (c.standIn && !/model|effort|corroboration|needs scope_kind/.test(r.message)) { say("undecidable", "refused_on_stand_in", `${r.message} (${c.standIn})`); diverged = i; continue; }
      const first = r.message;
      cov.refused_new++;
      let next = args;
      for (let k = 0; k < 4 && !r.ok && (next = repair(c.tool, next, r.message)); k++) r = await run(c.tool, next);
      if (r.ok) cov.went_on_with_a_repaired_call++;
      say("refused", "refused_now_accepted_then", first, r.ok ? { repaired: true } : {});
      if (r.ok) { settle(c, r.value); changes(was, c.tool, i); } else diverged = i;
      continue;
    }
    settle(c, r.value);
    changes(was, c.tool, i);
    const d = compare(c, r.value);
    if (d) say(diverged !== null || (c.standIn && d[1] === "other_lane_status") ? "undecidable" : d[0], d[1], d[2]);
    else cov.accepted++;
  }
  const end = live();
  if (!end) out.push(item(check, "undecidable", "not_created", "the run could not be created in the sandbox"));
  else if (saved) {
    const complete = job.source === "state" || sameLog(saved, end);
    if (!complete) out.push(item(check, "undecidable", "calls_missing", "the saved event log has changes no recorded call explains: the transcript is not the whole run"));
    const diff = endsDiffer(saved, end, idMap);
    if (diff.length) out.push(item(check, complete && diverged === null && !cov.refused_new && !cov.undecidable && !list(job.gaps).length ? "mismatch" : "undecidable", "ends_differ", `recorded / replayed: ${diff.join("; ")}`));
  }
  for (const g of list(job.gaps)) out.push(item(check, "undecidable", "left_out", g));
  if (cov.accepted && !out.some((x) => ["mismatch", "refused"].includes(x.verdict))) out.push(item(check, "pass", "replayed_clean", `${cov.accepted} call(s) accepted again, ${cov.refused_as_recorded} refused again, ${cov.stand_in_inputs} with stand-in input`));
  return { items: out, coverage: cov, notes: [...notes] };
}

const eventShape = (e) => String(e.what).replace(/ \(.*$/, "").replace(/: .*$/, "").replace(/\b(?:[0-9a-f]{12,64}|A-\d+)\b/g, "#").replace(/ on snapshot .*$/, "");
function sameLog(a, b) {
  const count = (s) => { const m = {}; for (const e of list(s.events)) if (!/^closed \d+ Rex|^jev_|^wave \d+: light gate/.test(e.what)) m[eventShape(e)] = (m[eventShape(e)] ?? 0) + 1; return m; };
  const x = count(a), y = count(b);
  return Object.keys(x).every((k) => (y[k] ?? 0) >= x[k]);
}
function endsDiffer(saved, end, idMap) {
  const diff = [];
  for (const k of ["status", "cycle"]) if (saved[k] !== end[k]) diff.push(`${k} ${saved[k]} / ${end[k]}`);
  const mine = new Map(list(end.findings).map((f) => [f.id, f]));
  for (const f of list(saved.findings)) {
    const g = mine.get(idMap.get(f.id) ?? f.id);
    if (!g) diff.push(`${f.id} missing`);
    else if ((f.disposition ?? null) !== (g.disposition ?? null)) diff.push(`${f.id} ${f.disposition ?? "open"} / ${g.disposition ?? "open"}`);
    else if (Boolean(f.merged_into) !== Boolean(g.merged_into)) diff.push(`${f.id} merged ${Boolean(f.merged_into)} / ${Boolean(g.merged_into)}`);
  }
  return diff;
}

// ---------- a build's recorded calls ----------

const READ_ONLY = new Set(["impl_status", "next_action", "status", "get_run", "list_runs", "lane_stats", "preflight_impl_run"]);

// Nothing runs: a build's calls need its repositories, workers and containers. The schema check is the real one; an accepted
// call is compared with the change the log shows for it and the table's tools; everything else is undecidable and says why.
export function judgeBuildCalls(calls, { tools, validateArgs, saved = null, walk = null, table = null }) {
  const out = [];
  const cov = { calls: calls.length, schema_checked: 0, matched_to_log: 0, refused_new: 0, read_only: 0, undecidable: 0 };
  const moves = list(walk?.moves).filter((m) => m.tool && m.ts);
  const bad = new Set(list(walk?.items).filter((x) => x.verdict !== "pass" && x.event !== undefined).map((x) => x.event));
  const used = new Set();
  calls.forEach((c, i) => {
    const say = (verdict, code, why) => { if (verdict === "undecidable") cov.undecidable++; else cov.refused_new++; out.push(item("build_calls", verdict, code, why, { call: i, tool: c.tool })); };
    if (!tools[c.tool]) return say("refused", "tool_gone", `the tracker has no tool ${c.tool}`);
    const problems = validateArgs(tools[c.tool].schema, c.args);
    cov.schema_checked++;
    if (problems.length && c.result?.ok) return say("refused", "arguments_not_valid_now", problems.join("; "));
    if (READ_ONLY.has(c.tool)) { cov.read_only++; return; }
    if (!c.result) return say("undecidable", "no_recorded_result", "the transcript has no result for this call");
    if (!c.result.ok) return say("undecidable", "recorded_refusal_not_rerun", `refused then, not run again: ${c.result.text}`);
    if (!saved) return say("undecidable", "no_saved_state", "no saved tracker of this build was found");
    const until = c.result.at ? new Date(Date.parse(c.result.at) + 2000).toISOString() : null;
    const hit = moves.find((m) => !used.has(m.i) && m.tool === c.tool && (!c.ts || m.ts >= c.ts) && (!until || m.ts <= until));
    if (!hit) return say("undecidable", "no_log_line", `the log has no line for this ${c.tool}`);
    used.add(hit.i);
    if (!table) return say("undecidable", "no_table", "this checkout has no transition table");
    if (bad.has(hit.i)) return say("undecidable", "transition_in_question", "the log line of this call is reported under events");
    cov.matched_to_log++;
  });
  if (cov.matched_to_log) out.push(item("build_calls", "undecidable", "checked_on_paper_only", `${cov.matched_to_log} call(s) have arguments that are valid now and a recorded change the table lists; whether the tracker would accept them again needs their repositories, workers and containers, so they were not run`));
  return { items: out, coverage: cov };
}

// ---------- report ----------

// The verdict of a run. The refusal of its state format is a rule about reopening old files, reported apart.
export const verdictOf = (items) => VERDICTS.find((v) => items.some((x) => x.verdict === v && x.code !== "state_format")) ?? "undecidable";

// Pieces of the tracker's own message texts, longest first. A redacted message keeps those and drops everything else.
export function messagePieces(sources) {
  const out = new Set();
  for (const src of sources) for (const p of src.split(/\$\{|\}|[`"\n]|\\n/)) {
    const t = p.trim();
    if (t.length >= 9 && t.length <= 300 && /[a-z]{2,} [a-z]/i.test(t)) out.add(t);
  }
  return [...out].sort((a, b) => b.length - a.length);
}
export function redactor(pieces) {
  const memo = new Map();
  const message = (text) => {
    if (memo.has(text)) return memo.get(text);
    const taken = [];
    for (const p of pieces) for (let at = text.indexOf(p); at >= 0; at = text.indexOf(p, at + p.length)) if (!taken.some(([a, b]) => at < b && at + p.length > a)) taken.push([at, at + p.length]);
    const kept = taken.sort((a, b) => a[0] - b[0]).map(([a, b]) => text.slice(a, b)).join(" ... ") || "(text removed)";
    memo.set(text, kept);
    return kept;
  };
  // ids the tracker numbers itself, statuses and codes; a lane id carries a free tag, so only its command line name stays
  const value = (v) => (typeof v !== "string" ? (v === null || typeof v === "number" || typeof v === "boolean" ? v : undefined) : /^(?:[TLWF]-\d+|OPEN|HELD|ADOPTED|STALE|ADJUDICATED-INVALID|)$/.test(v) ? v : undefined);
  const WORDS = new Set(["check", "verdict", "code", "tool", "entity", "from", "to"]);
  const items = (rows) => rows.map((x) => Object.fromEntries(Object.entries(x).flatMap(([k, v]) => {
    if (k === "stack") return [];
    if (k === "detail") return [[k, message(v)]];
    if (typeof v === "string" && WORDS.has(k) && /^(?:[a-z_]{1,40}|P\d[a-z]?(?:-[a-z]+)?)$/.test(v)) return [[k, v]];
    const safe = value(v);
    return safe === undefined ? [[k, "(removed)"]] : [[k, safe]];
  })));
  return { message, items };
}

const oneOf = (v, ...ok) => (ok.includes(v) ? v : null);
export function redactReport(report, pieces) {
  const R = redactor(pieces);
  return {
    redacted: true,
    checkout: report.checkout,
    sources: Object.fromEntries(Object.entries(report.sources).filter(([, v]) => typeof v === "number" || typeof v === "boolean")),
    totals: report.totals,
    sandbox: report.sandbox,
    unmatched: report.unmatched,
    runs: report.runs.map((r, i) => ({
      run: `R${String(i + 1).padStart(3, "0")}`, kind: r.kind, version: /^\d+\.\d+\.\d+$/.test(r.version ?? "") ? r.version : null, format: Number.isInteger(r.format) ? r.format : null,
      status: oneOf(r.status, "open", "closed"), outcome: oneOf(r.outcome, "complete", "wave_cap", "aborted"), gate: oneOf(r.gate, "OPEN", "HELD", "N/A"),
      verdict: r.verdict, coverage: r.coverage, items: R.items(r.items), notes: list(r.notes).map(R.message),
    })),
  };
}
