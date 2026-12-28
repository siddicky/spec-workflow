// Orchestration signals for an implement run. Pure functions over a tracker state: no I/O except reading an
// attester's output file for a summary, no clock, no dependency on impl.mjs (it passes what it owns in).
//
//   Replan signal    The tracker cannot judge whether two findings are "the same behaviour". It counts the reviews in a
//                    row that found defects on a task (across lanes: a fresh lane does not reset the count) and hands
//                    the history to the orchestrator and the executor, who do the grouping.
//   next_actions     impl_status.next as {tool, args, mechanical, why}, for a dispatcher that reads no prose.
//   Report sections  "Review streaks" and "Time waiting".
import fs from "node:fs";
import path from "node:path";

// ---------------------------------------------------------------------------------------------------------------
// Replan signal
// ---------------------------------------------------------------------------------------------------------------
export const REPLAN_AFTER_DEFAULT = 2;
export const REPLAN_AFTER_MAX = 20;
export const REPLAN_LIST_CAP = 8; // findings shown in a prompt or an answer: the last 8 since the last FIXED
export const SUMMARY_CAP = 400; // characters of one finding's summary
const FILE_READ_CAP = 262144;

export const REPLAN_INSTRUCTION =
  "Group these findings and name the one rule they break (for example: a response from a disabled store or an earlier session cannot change the current state). " +
  "Pass that rule as operator_note on the next assign_lane_iteration for this task, so the executor audits every place the rule applies and fixes the rule, not the instance. " +
  "Do not assign another narrow fix for the newest finding alone.";

// The replan_after setting as a create_impl_run argument: an integer 1..20, or 0 / false for off. null = not valid.
export function normalizeReplanAfter(v) {
  if (v === undefined) return REPLAN_AFTER_DEFAULT;
  if (v === false || v === 0) return 0;
  return Number.isInteger(v) && v >= 1 && v <= REPLAN_AFTER_MAX ? v : null;
}
// What a run uses: a run created before the setting existed has none and gets the default.
export function replanAfterOf(s) {
  const n = normalizeReplanAfter(s?.replan_after === null ? undefined : s?.replan_after);
  return n === null ? REPLAN_AFTER_DEFAULT : n;
}

const cap = (text, n = SUMMARY_CAP) => {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
export const capSummary = (text) => cap(text) || null;
const ATTEST_LINE_RE =/^ATTEST\s+T-\d+:\s*(?:FIXED|PARTIAL|NOT-FIXED)\b\s*(?:[—–-]+\s*(.*))?$/i;
const SUMMARY_CACHE_MAX = 512;
const summaryCache = new Map();
// The verdict line of an attester's output file, else its first characters; null when the file cannot be read.
function summaryFromFile(file) {
  if (typeof file !== "string" || !file) return null;
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    summaryCache.delete(file);
    return null;
  }
  const cached = summaryCache.get(file);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.summary;
  let text;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const len = Math.min(st.size, FILE_READ_CAP);
      const buf = Buffer.alloc(len);
      text = buf.toString("utf8", 0, len > 0 ? fs.readSync(fd, buf, 0, len, 0) : 0);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  let hit = null;
  for (const raw of text.split("\n")) {
    const m = raw.trim().match(ATTEST_LINE_RE);
    if (m) hit = m[1] ?? "";
  }
  const s = cap(hit || text) || null;
  if (summaryCache.size >= SUMMARY_CACHE_MAX) summaryCache.delete(summaryCache.keys().next().value);
  summaryCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, summary: s });
  return s;
}

// Every recorded attestation of one lane, oldest first, from its history. A record written before this existed holds
// only {attest, by, ts, snapshot}: the iteration is the one recorded just before, the output file is attest-<n>.out.md
// (n counts the assignments that were recorded or left unanswered), and the summary is read from that file on demand.
function laneAttests(lane, laneDir) {
  const out = [];
  let lastIter = null;
  let n = 0;
  for (const h of Array.isArray(lane.history) ? lane.history : []) {
    if (h?.attest !== undefined || h?.attest_unrecorded !== undefined) {
      n++;
      if (h.attest === undefined) continue;
      out.push({
        lane: lane.id,
        iter: Number.isInteger(h.reviewed_iter) ? h.reviewed_iter : lastIter,
        verdict: String(h.attest).toUpperCase(),
        reviewed_sha: typeof h.snapshot === "string" ? h.snapshot : null,
        ts: typeof h.ts === "string" ? h.ts : "",
        summary: typeof h.summary === "string" && h.summary ? cap(h.summary) : null,
        output_file: typeof h.output_file === "string" ? h.output_file : typeof laneDir === "function" ? path.join(laneDir(lane), `attest-${n}.out.md`) : null,
        prior: Array.isArray(h.prior) ? h.prior : [],
      });
    } else if (Number.isInteger(h?.iter)) lastIter = h.iter;
  }
  // the lane's latest attestation also lives on lane.attest, with its full evidence
  const last = out.at(-1);
  if (last && !last.summary && lane.attest?.stance === last.verdict && lane.attest.snapshot === last.reviewed_sha) {
    if (lane.attest.evidence) last.summary = cap(lane.attest.evidence);
    if (typeof lane.attest.output_file === "string") last.output_file = lane.attest.output_file;
  }
  return out;
}

// Pre-index lanes by task_id so callers inspecting every task avoid O(T * L) scans.
export function lanesByTask(s) {
  const byTask = new Map();
  for (const l of Array.isArray(s?.lanes) ? s.lanes : []) {
    if (!l?.task_id) continue;
    let list = byTask.get(l.task_id);
    if (!list) { list = []; byTask.set(l.task_id, list); }
    list.push(l);
  }
  return byTask;
}

// Every recorded attestation of a task across its lanes, oldest first; the streak of reviews that found defects; the
// longest streak the task ever had; and the findings of the current streak (since the last FIXED), oldest first.
export function reviewStatus(s, task, laneDir, taskLanes = null) {
  const lanes = taskLanes ? (taskLanes.get(task?.id) ?? []) : (Array.isArray(s?.lanes) ? s.lanes : []).filter((l) => l?.task_id === task?.id);
  const records = lanes.flatMap((l) => laneAttests(l, laneDir));
  const laneNo = (id) => Number(String(id).replace(/\D/g, "")) || 0;
  records.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : laneNo(a.lane) - laneNo(b.lane)));
  let cur = 0;
  let max = 0;
  for (const r of records) {
    if (r.verdict === "FIXED") cur = 0;
    else max = Math.max(max, ++cur);
  }
  return { records, streak: cur, max_streak: max, since: cur ? records.slice(records.length - cur) : [] };
}

// Compute reviewStatus once per task using a single pass over s.lanes (shared by replanAll and reviewBoard).
export function reviewStatusMap(s, laneDir) {
  const byTask = lanesByTask(s);
  const out = new Map();
  for (const t of s?.tasks ?? []) out.set(t.id, reviewStatus(s, t, laneDir, byTask));
  return out;
}

export const findingId = (f) => `${f.lane}#${f.iter ?? "?"}`;

// The findings as an answer or a prompt shows them: the last `limit`, with a summary (read from the output file when
// the record has none).
function shown(since, limit = REPLAN_LIST_CAP) {
  return since.slice(-limit).map((f) => ({
    lane: f.lane,
    iter: f.iter,
    verdict: f.verdict,
    reviewed_sha: f.reviewed_sha,
    summary: f.summary ?? summaryFromFile(f.output_file),
    output_file: f.output_file,
  }));
}

const openTask = (t) => t && t.status !== "done" && t.status !== "skipped";

// The replan entry of one task, or null: the run has the signal on, the task is open and its streak reached the setting.
export function replanFor(s, task, laneDir, status = null) {
  const after = replanAfterOf(s);
  if (!after || !openTask(task)) return null;
  const st = status ?? reviewStatus(s, task, laneDir);
  if (st.streak < after) return null;
  return { task: task.id, streak: st.streak, findings: shown(st.since), instruction: REPLAN_INSTRUCTION };
}
export function replanAll(s, laneDir, statusMap = null) {
  const after = replanAfterOf(s);
  if (!after) return [];
  const byTask = statusMap ? null : lanesByTask(s);
  const out = [];
  for (const t of s.tasks ?? []) {
    if (!openTask(t)) continue;
    const st = statusMap ? statusMap.get(t.id) : reviewStatus(s, t, laneDir, byTask);
    const entry = replanFor(s, t, laneDir, st);
    if (entry) out.push(entry);
  }
  return out;
}

// What an event says when a task's streak reaches (or passes) the setting
export const replanEvent = (task, st) =>
  `replan signal: ${task.id} has ${st.streak} reviews in a row that found defects (${st.since.slice(-REPLAN_LIST_CAP).map((f) => `${findingId(f)} ${f.verdict}`).join(", ")})`;

const findingLine = (f) => `- ${findingId(f)} ${f.verdict}${f.reviewed_sha ? ` (reviewed ${f.reviewed_sha.slice(0, 10)})` : ""}: ${f.summary ?? "(no summary recorded)"}`;

// "## Earlier review findings on this task (all lanes)" of an executor prompt: every finding since the task's last
// FIXED, oldest first (the last 8), and from the setting on the instruction to fix the rule. [] when there are none.
export function executorSection(s, task, laneDir) {
  const after = replanAfterOf(s);
  if (!after) return [];
  const st = reviewStatus(s, task, laneDir);
  if (!st.streak) return [];
  const list = shown(st.since);
  return [
    "## Earlier review findings on this task (all lanes)",
    `Independent reviewers rejected this task ${st.streak} time(s) in a row, in every lane that worked on it${st.streak > list.length ? ` (the last ${list.length} are listed)` : ""}. Oldest first:`,
    ...list.map(findingLine),
    ...(st.streak >= after
      ? ["", `${st.streak} reviews in a row found defects. Before fixing the newest one, state the one rule these findings break, audit every place that rule applies, and fix the rule, not the instance.`]
      : []),
  ];
}

// The same findings in an attester's prompt, with the PRIOR line it is asked to write for each. [] when there are none.
export function attesterSection(s, task, laneDir) {
  const monotonic = s?.monotonic_gate === true;
  if (!monotonic && !replanAfterOf(s)) return { lines: [], ids: [] };
  const st = reviewStatus(s, task, laneDir);
  if (!st.streak) return { lines: [], ids: [] };
  const list = monotonic ? monotonicAsked(s, task, laneDir, st) : shown(st.since);
  const ids = list.map(findingId);
  return {
    ids,
    lines: [
      "## Earlier review findings on this task (answer each)",
      "Earlier independent reviews of this task, oldest first, from every lane that worked on it:",
      ...list.map(findingLine),
      "For each earlier finding, check whether this diff repairs it, then write one line before the ATTEST line (it stays the last line of your output):",
      "`PRIOR <lane>#<iter>: FIXED|STILL-BROKEN|NOT-CHECKED — <reason>` (for example `PRIOR " + ids[0] + ": STILL-BROKEN — <what still fails>`).",
      "A defect in a different place than the earlier ones is a new finding, not a failed repair: judge it in the ATTEST line, not here.",
      "",
    ],
  };
}

// `PRIOR L-16#3: FIXED|STILL-BROKEN|NOT-CHECKED — reason`, tolerant of list markers, bold, backticks, spacing and a
// missing reason. The last line for a finding wins. Never an error: no line, or one that matches nothing, gives [].
const PRIOR_RE = /^[-*>`\s]*PRIOR\s+(L-\d+)\s*#\s*(\d+)[*`\s]*:\s*[*`]*\s*(FIXED|STILL[-_ ]?BROKEN|NOT[-_ ]?CHECKED)\b[*`]*\s*(?:[—–:-]+\s*(.*?))?[`\s]*$/i;
export function parsePrior(text) {
  const byId = new Map();
  for (const raw of String(text ?? "").split("\n")) {
    const m = raw.trim().match(PRIOR_RE);
    if (!m) continue;
    const verdict = m[3].toUpperCase().replace(/[_ ]/g, "-").replace(/^STILL-?BROKEN$/, "STILL-BROKEN").replace(/^NOT-?CHECKED$/, "NOT-CHECKED");
    byId.set(`${m[1].toUpperCase()}#${Number(m[2])}`, { lane: m[1].toUpperCase(), iter: Number(m[2]), verdict, reason: cap(m[4] ?? "", SUMMARY_CAP) || null });
  }
  return [...byId.values()];
}

const PRIOR_STATUS = { FIXED: "fixed", "STILL-BROKEN": "still_broken", "NOT-CHECKED": "not_checked" };

function latestPriorStatus(recs, f) {
  const idx = recs.indexOf(f);
  for (let j = recs.length - 1; j > idx; j--) {
    const say = recs[j].prior.find((p) => p.lane === f.lane && p.iter === f.iter);
    if (say) return PRIOR_STATUS[say.verdict] ?? "no_answer";
  }
  return "no_answer";
}

// Every finding of the current streak except the newest, judged by the latest PRIOR line a later review wrote about it,
// over the whole streak (no REPLAN_LIST_CAP window) and whatever replan_after is. all_fixed is false when there are none.
export function priorHistoryStatus(s, task, laneDir, status = null) {
  const st = status ?? reviewStatus(s, task, laneDir);
  const recs = st.records;
  const earlier = st.since
    .filter((f) => recs.indexOf(f) !== recs.length - 1)
    .map((f) => ({ id: findingId(f), lane: f.lane, iter: f.iter, verdict: f.verdict, status: latestPriorStatus(recs, f) }));
  return {
    earlier_count: earlier.length,
    all_fixed: earlier.length > 0 && earlier.every((e) => e.status === "fixed"),
    standing: earlier.filter((e) => e.status !== "fixed").map((e) => e.id),
    earlier,
  };
}

function monotonicAsked(s, task, laneDir, st) {
  if (st.since.length <= REPLAN_LIST_CAP) return shown(st.since);
  const standing = new Set(priorHistoryStatus(s, task, laneDir, st).standing);
  const recent = new Set(st.since.slice(-REPLAN_LIST_CAP));
  return shown(st.since.filter((f) => recent.has(f) || standing.has(findingId(f))), Infinity);
}
// Per open task with a streak: which earlier findings still stand. A later review's PRIOR line decides (the latest
// one wins); a finding no later review spoke to is "no_answer", and the newest finding is "latest" (nothing has reviewed
// a repair of it yet). A fresh finding in another area shows as "latest" while the older ones read "fixed".
export function reviewBoard(s, task, laneDir, status = null) {
  const after = replanAfterOf(s);
  if (!after) return null; // the signal is off: nothing of it is shown
  const st = status ?? reviewStatus(s, task, laneDir);
  if (!st.streak) return null;
  const recs = st.records;
  const findings = st.since.slice(-REPLAN_LIST_CAP).map((f) => {
    const idx = recs.indexOf(f);
    let status = idx === recs.length - 1 ? "latest" : "no_answer";
    for (let j = recs.length - 1; j > idx; j--) {
      const say = recs[j].prior.find((p) => p.lane === f.lane && p.iter === f.iter);
      if (say) {
        status = PRIOR_STATUS[say.verdict] ?? "no_answer";
        break;
      }
    }
    return { id: findingId(f), lane: f.lane, iter: f.iter, verdict: f.verdict, status };
  });
  return {
    streak: st.streak,
    max_streak: st.max_streak,
    ...(after && st.streak >= after && openTask(task) ? { replan: true } : {}),
    findings,
    standing: findings.filter((f) => f.status !== "fixed").map((f) => f.id),
  };
}

// "## Review streaks" of the final report: the tasks whose streak reached the setting, how long it got, and whether
// the task ended FIXED.
export function reviewStreaksSection(s, laneDir) {
  const after = replanAfterOf(s);
  const out = ["## Review streaks", ""];
  if (!after) return [...out, "The replan signal was off for this run (replan_after 0)."];
  const byTask = lanesByTask(s);
  const rows = [];
  for (const t of s.tasks ?? []) {
    const st = reviewStatus(s, t, laneDir, byTask);
    if (st.max_streak < after) continue;
    const last = st.records.at(-1);
    const fixed = t.status === "done" || last?.verdict === "FIXED";
    rows.push(`| ${t.id} | ${st.max_streak} | ${st.records.length} | ${fixed ? "FIXED" : `not FIXED (${t.status})`} |`);
  }
  if (!rows.length) return [...out, `No task had ${after} reviews in a row that found defects.`];
  return [...out, `Reviews in a row that found defects, per task (replan_after ${after}):`, "", "| task | max streak | reviews | ended |", "|---|---|---|---|", ...rows];
}

// "## Time waiting" of the final report, from ready-time's summary.
export function timeWaitingSection(sum) {
  const f = (m) => `${(Math.round(m * 10) / 10).toFixed(1)} min`;
  const pct = (m) => (sum.total_wall_minutes > 0 ? ` (${Math.round((100 * m) / sum.total_wall_minutes)}%)` : "");
  const r = sum.ready_minutes;
  const out = [
    "## Time waiting",
    "",
    `- wall: ${f(sum.total_wall_minutes)}`,
    `- worker (an executor, attester, merge or gate review running): ${f(sum.worker_minutes)}${pct(sum.worker_minutes)}`,
    `- ready and unclaimed, by what it waited on: orchestrator ${f(r.orchestrator)}${pct(r.orchestrator)}, operator decision ${f(r.decision)}${pct(r.decision)}, paused ${f(r.paused)}${pct(r.paused)}`,
  ];
  if (sum.other_minutes > 0.05) out.push(`- other (no event accounts for it): ${f(sum.other_minutes)}`);
  if (sum.longest.length) {
    out.push("", "Longest waits:", "", "| minutes | waiting on | what was ready | what claimed it | lane | wave | ready at |", "|---|---|---|---|---|---|---|");
    for (const w of sum.longest.slice(0, 5))
      out.push(`| ${w.minutes.toFixed(1)} | ${w.waiting_on} | ${w.ready_kind}${w.stale ? " (assignment never recorded)" : ""} | ${w.claim_kind ?? "(open)"} | ${w.lane ?? "-"} | ${w.wave ?? "-"} | ${w.ready_at} |`);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// next_actions
// ---------------------------------------------------------------------------------------------------------------
// The calls of an implement run a hint can name, in the order a hint's own text is searched.
export const IMPL_TOOLS = [
  "create_impl_run", "route_wave", "assign_lane_iteration", "record_lane_iteration", "assign_lane_attest", "record_lane_attest",
  "assign_wave_merge", "retry_wave_verification", "record_wave_merge", "open_wave_gate", "record_wave_gate", "reset_lane",
  "resolve_task", "accept_test_flags", "resolve_remote_hold", "close_impl_run", "retry_experiment_capture", "pause_impl_run", "unpause_impl_run", "set_unattended", "set_run_executor",
  "answer_plan_hold", "approve_contract_change", "set_hold_policy",
];
const IMPL_TOOL_RES = IMPL_TOOLS.map((name) => [name, new RegExp(`(?<![a-z_])${name}(?![a-z_])`)]);
// Steps that need no judgement: the orchestrator only issues the call (and launches the command it returns).
export const MECHANICAL_TOOLS = new Set(["assign_lane_iteration", "record_lane_iteration", "assign_lane_attest", "record_lane_attest", "route_wave", "assign_wave_merge", "record_wave_merge"]);

// the first JSON object after `from` in text, or null
function jsonAfter(text, from) {
  const open = text.indexOf("{", from);
  if (open < 0) return null;
  let depth = 0;
  let inStr = false;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (ch === "\\") i++;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try {
        const v = JSON.parse(text.slice(open, i + 1));
        return v && typeof v === "object" && !Array.isArray(v) ? v : null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function resumeNote(state, status, details) {
  const wave = state.waves.at(-1);
  return {
    run_id: state.run_id, gate_run_id: state.gate_run_id ?? null, wave: state.wave,
    revision: state.revision, heads: details.heads, previous_note: details.previous,
    phase: state.status, pause: state.pause ?? null, dispatcher_lock: details.dispatcherLock,
    gate: wave?.gate ? { status: wave.gate.status, cycle: wave.gate.cycle, unresolved: wave.gate.unresolved } : null,
    tasks: state.tasks.filter((task) => !["done", "skipped"].includes(task.status)).map((task) => ({
      id: task.id, status: task.status, review_rule: task.review_rule?.rule ?? null,
      discoveries: (task.review_discoveries ?? []).map(({ id }) => id),
    })),
    known_issue_ids: (state.deferred_known_issues ?? []).map(({ known_issue_id }) => known_issue_id),
    receipts: { ...wave?.merge?.runtime_evidence, ...state.final_manual_evidence },
    lanes: state.lanes.filter((lane) => ["running", "checking", "attesting", "interrupted"].includes(lane.status))
      .map((lane) => ({
        id: lane.id, task: lane.task_id, attempt_id: lane.attempt_id ?? null,
        status: status.lanes.find(({ id }) => id === lane.id)?.reported_status ?? lane.status,
        result_path: lane.out_dir ? path.join(lane.out_dir, "result.json") : null,
        attestation_path: lane.attest?.output_file ?? null,
      })),
    merge: wave?.merge_assigned ? { attempt_id: wave.merge_assigned.attempt_id, result_path: wave.merge_assigned.result_path } : null,
    next_tools: status.next_actions.map(({ tool }) => tool),
  };
}

export function parseDiscoveries(text) {
  return String(text).split("\n").flatMap((line) => {
    const match = line.trim().match(/^DISCOVERY:\s*([^|]+)\|([^|]+)\|(.+)$/i);
    if (!match) return [];
    const [trigger, consequence, evidence] = match.slice(1).map((part) => part.trim());
    return trigger && consequence && evidence ? [{ trigger, consequence, evidence }] : [];
  });
}

const PAUSED_REFUSES = /^(?:assign_lane_iteration|assign_lane_attest|assign_wave_merge|retry_wave_verification|open_wave_gate|route_wave)\b/;

export function pausedHints(hints) {
  return hints.flatMap((hint) => {
    if (PAUSED_REFUSES.test(hint)) return [];
    // Reset changes lane state. Re-read status after it and before assigning again.
    const reset = hint.match(/^(reset_lane L-\d+) then assign_lane_iteration\b/);
    return [reset?.[1] ?? hint];
  });
}

// One entry per hint of impl_status.next that names a call. A hint that only says to wait for a running worker names no
// call and has no entry. `replanTasks` holds the tasks whose replan signal is on: their next assignment needs the
// orchestrator's grouping, so it is not mechanical.
export function nextActions(runId, hints, { replanTasks = new Set(), paused = false } = {}) {
  const out = [];
  for (const hint of Array.isArray(hints) ? hints : []) {
    if (typeof hint !== "string" || /^wait for L-\d+/.test(hint)) continue;
    let tool = null;
    let at = Infinity;
    for (const [name, re] of IMPL_TOOL_RES) {
      const i = hint.search(re);
      if (i >= 0 && i < at) {
        tool = name;
        at = i;
      }
    }
    if (!tool) continue;
    const after = hint.slice(at + tool.length);
    const args = { run_id: runId };
    const json = jsonAfter(hint, at + tool.length);
    if (json && /^\s*\{/.test(after)) Object.assign(args, json, { run_id: runId });
    else {
      const id = after.match(/^\s+((?:T|L|C)-\d+)\b/)?.[1];
      if (id && /^T-/.test(id) && tool === "assign_lane_iteration") args.task_id = id;
      else if (id && /^L-/.test(id)) args.lane_id = id;
      else if (id && /^C-/.test(id) && tool === "approve_contract_change") args.change_id = id;
      const outcome = after.match(/^\s+outcome=(\w+)/)?.[1];
      if (outcome) args.outcome = outcome;
    }
    let mechanical = MECHANICAL_TOOLS.has(tool);
    let why = hint.replace(/\s+/g, " ").trim().slice(0, 400);
    if (tool === "route_wave" && !Array.isArray(args.candidates)) mechanical = false; // a proposal to write
    if (/\bfix the cause\b/.test(hint)) mechanical = false; // a failed merge: something has to be fixed before the call helps
    const tasks = tool === "assign_lane_iteration" ? [args.task_id] : tool === "route_wave" ? (Array.isArray(args.candidates) ? args.candidates : []).map((c) => (typeof c === "string" ? c : c?.task_id)) : [];
    const replan = tasks.filter((t) => replanTasks.has(t));
    if (replan.length) {
      mechanical = false;
      why = `replan: ${replan.join(", ")} had repeated review findings; group them, name the shared rule and pass it as operator_note. ${why}`.slice(0, 500);
    }
    if (paused && tool !== "unpause_impl_run") mechanical = false;
    out.push({ tool, args, mechanical, why });
  }
  return out;
}
