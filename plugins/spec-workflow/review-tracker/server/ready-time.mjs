// Ready-work timing for an implement run: how long work sat ready and unclaimed.
//
// Pure functions over a tracker state object. No I/O, no clock (callers pass `now`), no dependency on impl.mjs.
//
// The wall clock of a run is partitioned into three kinds of time:
//   worker    some process the server started is running: an executor (iteration assigned -> recorded), an attester
//             (attest assigned -> attested), the wave merge (merge assigned -> recorded) or a gate review (gate cycle
//             opened -> gate recorded). Several lanes in flight are one stretch of worker time, not several.
//             A worker whose output file was written before the orchestrator recorded it (`finished_at` on the history,
//             attest or merge record, the file's mtime) stops being worker time there: finished -> recorded is ready
//             time of the orchestrator, as `executor_finished`, `attester_finished` or `merge_finished`.
//   ready     no worker is running and an action is waiting for the orchestrator (or for an operator decision, or
//             the run is paused). This is the "ready and unclaimed" time. With several ready actions at once the
//             stretch is owned by one of them (orchestrator first, then decision, then paused; then the oldest), so
//             the run-level totals add up.
//   other     neither (time no event accounts for; zero on a well-formed event stream).
// A lane that waits for its next assignment while a sibling lane runs is lane-ready but the run is not idle: that is
// reported per interval (`minutes`) and in by_lane, and never added to ready_minutes (which is idle time only).
//
// Two sources, explicit first:
//   state.ready_log  [{action, lane?, wave?, ready_at, claimed_at?, claim?, waiting_on}]   written by recordEvent (the
//                    server calls it for every event it pushes) or, key by key, by markReady/markClaimed
//   state.pause      {since, reason, by} | null                                            written by setPause/clearPause
//   state.pauses     [{since, until, reason, by}]
// Without ready_log the intervals are derived from state.events (see derive()). A run that began without ready_log
// and has it later is "mixed": derived intervals before the first explicit row, explicit rows after. recordEvent
// adopts a run that has events but no log in one step (everything derived so far becomes explicit rows), so a run an
// older server started is explicit from the first event the new server pushes.
//
// derive() (a batch over the events) and recordEvent() (one event at a time, rows kept in ready_log) run the same
// `step` over the same event vocabulary, so the two cannot disagree about what an event opens or claims.

const MIN_MS = 60000;

export const WAITING_ON = Object.freeze(["orchestrator", "paused", "decision"]);
export const READY_LOG_CAP = 500;
export const PAUSES_CAP = 200;

const round2 = (x) => Math.round(x * 100) / 100;
const toMs = (v) => {
  if (v === null || v === undefined || v === "") return NaN;
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (v instanceof Date) return v.getTime();
  return typeof v === "string" ? Date.parse(v) : NaN;
};
const iso = (ms) => new Date(ms).toISOString();
const waitingOf = (v) => (WAITING_ON.includes(v) ? v : "orchestrator");

// ---------------------------------------------------------------------------------------------------------------
// Event vocabulary. One entry per `H.pushEvent(s, ...)` template of impl.mjs that matters here, in match order.
// ---------------------------------------------------------------------------------------------------------------
const RULES = [
  ["created", /^implementation run created/],
  ["resumed", /^resumed by create_impl_run/],
  ["merge_only_routed", /^wave (\d+) routed: merge-only/, (m) => ({ wave: +m[1] })],
  ["wave_routed", /^wave (\d+) routed: picked (.*)$/, (m) => ({ wave: +m[1], tasks: m[2].split(/,\s*/).filter(Boolean) })],
  ["route_blocked", /^route_wave: nothing ready, no wave opened/],
  ["iteration_assigned", /^lane (L-\d+) \((T-\d+)\) iteration (\d+)(?: \(run \d+\))? assigned/, (m) => ({ lane: m[1], task: m[2], iter: +m[3] })],
  ["iteration_recorded", /^lane (L-\d+) iteration (\d+)(?: \(run \d+\))? recorded: (.*) -> (\w+)$/, (m) => ({ lane: m[1], iter: +m[2], outcome: m[3], status: m[4] })],
  ["attest_assigned", /^lane (L-\d+) attest assigned to /, (m) => ({ lane: m[1] })],
  ["attested", /^lane (L-\d+) attested (\S+) by (\S+) -> (\w+)$/, (m) => ({ lane: m[1], stance: m[2], by: m[3], status: m[4] })],
  ["attest_unanswered", /^lane (L-\d+) attestation not recorded/, (m) => ({ lane: m[1] })],
  ["lane_reset_returned", /^lane (L-\d+) reset while (\w+): lane and task (T-\d+) returned to routing/, (m) => ({ lane: m[1], was: m[2], task: m[3] })],
  ["lane_reset", /^lane (L-\d+) reset \(iteration (\d+)/, (m) => ({ lane: m[1], iter: +m[2] })],
  ["merge_assigned", /^wave (\d+) merge assigned: (.*)$/, (m) => ({ wave: +m[1], lanes: m[2] === "(no lanes)" ? [] : m[2].split(/,\s*/) })],
  ["verification_retry", /^wave (\d+) verification retry (\d+)/, (m) => ({ wave: +m[1] })],
  ["merge_recorded", /^wave (\d+) merge recorded: (.*)$/, (m) => ({ wave: +m[1], held: /remote evidence held/.test(m[2]) })],
  ["remote_incident_resolved", /^remote incident \S+ resolved /],
  ["gate_run_created", /^gate run \S+ created/],
  ["gate_adopted", /^adopted open gate run /],
  ["gate_cycle", /^wave (\d+) gate cycle (\d+) (\w+)/, (m) => ({ wave: +m[1], cycle: +m[2], how: m[3] })],
  ["gate_no_review", /^wave (\d+) gate: no review/, (m) => ({ wave: +m[1] })],
  ["gate_recorded", /^wave (\d+) gate recorded: (\w+)(.*)$/, (m) => ({ wave: +m[1], status: m[2], new_tasks: +(/(\d+) new task/.exec(m[3])?.[1] ?? 0) })],
  ["task_resolved", /^task (T-\d+) resolved\b/, (m) => ({ task: m[1], retired: /\(lane (L-\d+) retired\)/.exec(m.input)?.[1] ?? null })],
  ["run_closed", /^run closed: (\w+)/, (m) => ({ outcome: m[1] })],
  ["plan_defect", /^plan defect:/],
  ["port_not_reserved", /^lane port not reserved/],
  ["workspace_not_updated", /^workspace state\.json not updated/],
  ["legacy_abort_recovered", /^legacy remote-ref abort recovered/],
  ["gate_close_failed", /^gate run close failed/],
  // a pause is a window (state.pause / state.pauses) applied to the intervals, not an event that opens or claims anything
  ["paused", /^run paused\b/],
  ["unpaused", /^run unpaused\b/],
  ["unattended_set", /^unattended authorization (?:set|cleared)\b/],
  ["replan_signal", /^replan signal: /],
  // the reproduction handoff (a reviewer's failing test kept for the next executor): notes inside a tool call
  ["repro_note", /^repro \S+ /],
];
// Events that record something happened inside a tool call the neighbouring events already account for: they open
// and claim nothing.
const INFORMATIONAL = new Set(["resumed", "plan_defect", "gate_run_created", "gate_adopted", "port_not_reserved", "workspace_not_updated", "legacy_abort_recovered", "gate_close_failed", "paused", "unpaused", "unattended_set", "replan_signal", "repro_note"]);

export function classifyEvent(what) {
  if (typeof what !== "string") return { type: "unknown" };
  for (const [type, re, pick] of RULES) {
    const m = re.exec(what);
    if (m) return { type, informational: INFORMATIONAL.has(type), ...(pick ? pick(m) : {}) };
  }
  return { type: "unknown" };
}

// Events in order, with the clock made monotone (a timestamp that goes backwards is read as the previous one).
function normalizeEvents(state) {
  const out = [];
  let prev = -Infinity;
  for (const e of Array.isArray(state?.events) ? state.events : []) {
    if (typeof e?.what !== "string") continue;
    let t = toMs(e.ts);
    if (Number.isNaN(t)) continue;
    if (t < prev) t = prev;
    prev = t;
    out.push({ t, what: e.what, c: classifyEvent(e.what) });
  }
  return out;
}

const lanesOf = (state) => (Array.isArray(state?.lanes) ? state.lanes : state?.lanes && typeof state.lanes === "object" ? Object.values(state.lanes) : []);

// ---------------------------------------------------------------------------------------------------------------
// finished_at: when the worker's output file was written, as recorded with the result
// ---------------------------------------------------------------------------------------------------------------
const pushTo = (map, key, v) => {
  const a = map.get(key);
  if (a) a.push(v);
  else map.set(key, [v]);
};
// iter:   `<lane>#<iteration>` -> ms (NaN when the record has none)
// attest: lane -> one entry per recorded attestation, oldest first
// unrec:  lane -> one entry per attestation that was not recorded (flags unanswered), oldest first
// merge:  wave -> one entry per recorded merge, oldest first (the merges a verification retry set aside, then the current one)
function finishedIndex(state) {
  const iter = new Map();
  const attest = new Map();
  const unrec = new Map();
  const merge = new Map();
  for (const l of lanesOf(state)) {
    if (typeof l?.id !== "string") continue;
    for (const h of Array.isArray(l.history) ? l.history : []) {
      const f = toMs(h?.finished_at);
      if (h?.attest !== undefined) pushTo(attest, l.id, f);
      else if (h?.attest_unrecorded !== undefined) pushTo(unrec, l.id, f);
      else if (h?.iter !== undefined) iter.set(`${l.id}#${h.iter}`, f);
    }
  }
  for (const w of Array.isArray(state?.waves) ? state.waves : []) {
    if (!Number.isInteger(w?.n)) continue;
    const merges = [...(Array.isArray(w.verification_attempts) ? w.verification_attempts.map((a) => a?.merge) : []), w.merge].filter(Boolean);
    if (merges.length) merge.set(w.n, merges.map((x) => toMs(x.finished_at)));
  }
  return { iter, attest, unrec, merge };
}

// ---------------------------------------------------------------------------------------------------------------
// The event machine
// ---------------------------------------------------------------------------------------------------------------
const LIVE = new Set(["running", "attesting", "checking", "interrupted"]);
const STALE_KIND = { executor: "iteration_unrecorded", attester: "attest_unrecorded", merge: "merge_unrecorded", gate_review: "gate_unrecorded" };
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

function newMachine() {
  return {
    items: [], // open items (memory store only)
    out: [], // closed rows (memory store only)
    spans: [],
    workers: new Map(),
    laneStatus: new Map(),
    laneTask: new Map(),
    laneWave: new Map(),
    mergeStarted: new Set(),
    counts: { attest: new Map(), unrec: new Map(), merge: new Map() },
    unclassified: [],
    wave: null,
    latestTs: -Infinity,
  };
}

function seedMachine(m, state) {
  for (const l of lanesOf(state)) {
    if (typeof l?.id !== "string") continue;
    if (l.task_id) m.laneTask.set(l.id, l.task_id);
    if (Number.isInteger(l.wave)) m.laneWave.set(l.id, l.wave);
  }
}

// The machine state recordEvent keeps between events, as plain JSON (state.ready_ctx).
const toCtx = (m) => ({
  wave: m.wave,
  latest_ts: Number.isFinite(m.latestTs) ? m.latestTs : null,
  lane_status: Object.fromEntries(m.laneStatus),
  lane_task: Object.fromEntries(m.laneTask),
  lane_wave: Object.fromEntries(m.laneWave),
  merge_started: [...m.mergeStarted],
  workers: Object.fromEntries(m.workers),
  counts: { attest: Object.fromEntries(m.counts.attest), unrec: Object.fromEntries(m.counts.unrec), merge: Object.fromEntries(m.counts.merge) },
});
function fromCtx(ctx) {
  const m = newMachine();
  const num = (o) => new Map(Object.entries(o ?? {}).map(([k, v]) => [k, +v]));
  m.wave = Number.isInteger(ctx?.wave) ? ctx.wave : null;
  m.latestTs = typeof ctx?.latest_ts === "number" && Number.isFinite(ctx.latest_ts) ? ctx.latest_ts : -Infinity;
  m.laneStatus = new Map(Object.entries(ctx?.lane_status ?? {}));
  m.laneTask = new Map(Object.entries(ctx?.lane_task ?? {}));
  m.laneWave = num(ctx?.lane_wave);
  m.mergeStarted = new Set((ctx?.merge_started ?? []).map(Number));
  m.workers = new Map(Object.entries(ctx?.workers ?? {}));
  // merges are counted per wave: the keys are numbers again (JSON object keys are strings)
  m.counts = { attest: num(ctx?.counts?.attest), unrec: num(ctx?.counts?.unrec), merge: new Map(Object.entries(ctx?.counts?.merge ?? {}).map(([k, v]) => [Number(k), +v])) };
  return m;
}

// An item is something ready for the orchestrator. scope says what claims it:
//   run   the next routing step (after run creation or a recorded gate)   claimed by route_wave
//   task  a task picked by route_wave that has no lane yet               claimed by the lane assigned for it
//   lane  the lane's next step (attest, iteration, or re-route)          claimed by the next assignment for the lane
//   wave  the wave's next step (merge, gate, record)                     claimed by the merge or gate call
//   hold  remote evidence held after a merge (an operator decision)      claimed by the last incident resolved
// A store keeps the items and the rows they become when claimed: in memory (derive) or in state.ready_log.
function memoryStore(m) {
  return {
    items: () => m.items,
    open(it, t) {
      m.items.push({ waiting_on: "orchestrator", lane: it.scope === "lane" ? it.ref : undefined, ...it, at: t });
    },
    claim(pred, t, claimKind, by) {
      for (let k = m.items.length - 1; k >= 0; k--) {
        const it = m.items[k];
        if (!pred(it)) continue;
        m.items.splice(k, 1);
        // a held gate with nothing new to route was read as waiting for a decision; routing straight away says it was not
        const waiting = it.tentative && claimKind === "wave_routed" ? "orchestrator" : it.waiting_on;
        m.out.push({ readyMs: it.at, claimedMs: t, ready_kind: it.kind, claim_kind: claimKind, lane: it.lane ?? by, wave: it.wave, waiting_on: waiting, source: "derived" });
      }
    },
    closed(row) {
      m.out.push(row);
    },
  };
}

function explicitStore(state) {
  const itemOf = (r) => ({
    kind: r.action,
    scope: r.scope,
    ref: r.scope === "lane" ? r.lane : r.scope === "task" ? r.task : r.wave,
    wave: r.wave,
    lane: r.lane,
    waiting_on: waitingOf(r.waiting_on),
    tentative: r.tentative === true,
    at: toMs(r.ready_at),
  });
  const openRows = () => (Array.isArray(state.ready_log) ? state.ready_log : []).filter((r) => !r.claimed_at && typeof r.scope === "string");
  return {
    items: () => openRows().map(itemOf),
    open(it, t) {
      state.ready_log ??= [];
      state.ready_log.push({
        action: it.kind,
        scope: it.scope,
        ...(it.scope === "lane" ? { lane: it.ref } : {}),
        ...(it.scope === "task" ? { task: it.ref } : {}),
        ...(it.wave !== undefined ? { wave: it.wave } : {}),
        ready_at: iso(t),
        waiting_on: it.waiting_on ?? "orchestrator",
        ...(it.tentative ? { tentative: true } : {}),
      });
    },
    claim(pred, t, claimKind, by) {
      for (const r of openRows()) {
        const it = itemOf(r);
        if (!pred(it)) continue;
        r.claimed_at = iso(Number.isNaN(it.at) ? t : Math.max(t, it.at));
        r.claim = claimKind;
        if (it.tentative && claimKind === "wave_routed") r.waiting_on = "orchestrator";
        if (!r.lane && by) r.lane = by;
      }
    },
    closed(row) {
      state.ready_log ??= [];
      state.ready_log.push(rowOfDerived(row));
    },
  };
}

// a closed derived row as an explicit one
const rowOfDerived = (r) => ({
  action: r.ready_kind,
  ...(r.lane ? { lane: r.lane } : {}),
  ...(r.wave !== undefined ? { wave: r.wave } : {}),
  ready_at: iso(r.readyMs),
  claimed_at: iso(r.claimedMs),
  claim: r.claim_kind,
  waiting_on: r.waiting_on,
  ...(r.stale ? { stale: true } : {}),
  ...(r.finished ? { finished: true } : {}),
});

// One event: what it opens, claims, starts and ends. `more()` says whether the next event resolves another remote incident.
function step(m, store, finish, { t, c, what }, more) {
  const items = () => store.items();
  const open = (it, at) => store.open(it, at);
  const claim = (pred, at, claimKind, by) => store.claim(pred, at, claimKind, by);
  const abandon = (key, at, claimKind) => {
    const wk = m.workers.get(key);
    if (!wk) return;
    m.workers.delete(key);
    // the assignment was superseded with no record: nothing says when (or whether) the worker finished, so the
    // stretch is reported as its own kind of ready time instead of being passed off as worker time
    store.closed({ readyMs: wk.start, claimedMs: at, ready_kind: STALE_KIND[wk.kind], claim_kind: claimKind, lane: wk.lane, wave: wk.wave, waiting_on: "orchestrator", stale: true, source: "derived" });
  };
  const startWorker = (key, kind, lane, w, at) => {
    abandon(key, at, "reassigned");
    m.workers.set(key, { key, kind, lane, wave: w, start: at });
  };
  // `fin` (finished_at) cuts the worker span short when it lies inside the assignment: what is left until the
  // orchestrator recorded the result is ready time (`<worker>_finished`), claimed by this record
  const endWorker = (key, at, how, fin, claimKind) => {
    const wk = m.workers.get(key);
    if (!wk) return;
    m.workers.delete(key);
    const cut = Number.isFinite(fin) && fin > wk.start && fin < at ? fin : at;
    m.spans.push({ kind: wk.kind, lane: wk.lane, wave: wk.wave, start: wk.start, end: cut, how: cut === at ? how : "finished" });
    if (cut < at) store.closed({ readyMs: cut, claimedMs: at, ready_kind: `${wk.kind}_finished`, claim_kind: claimKind, lane: wk.lane, wave: wk.wave, waiting_on: "orchestrator", finished: true, source: "derived" });
  };
  const nth = (kind, key) => {
    const n = m.counts[kind].get(key) ?? 0;
    m.counts[kind].set(key, n + 1);
    return n;
  };
  const wavOf = (L) => m.laneWave.get(L) ?? m.wave ?? undefined;
  const isRun = (it) => it.scope === "run";
  const ofLane = (L) => (it) => it.scope === "lane" && it.ref === L;
  const ofWave = (N) => (it) => it.scope === "wave" && it.ref === N;
  // the wave has no lane left in flight and no picked task without a lane: its merge is next
  const settle = (L, at) => {
    const W = m.laneWave.get(L);
    if (W === undefined || m.mergeStarted.has(W)) return;
    const live = [...m.laneStatus].some(([id, st]) => m.laneWave.get(id) === W && LIVE.has(st));
    const waiting = items().some((it) => (it.scope === "task" && it.wave === W) || (it.scope === "wave" && it.ref === W && it.kind === "wave_settled"));
    if (!live && !waiting) open({ kind: "wave_settled", scope: "wave", ref: W, wave: W }, at);
  };
  const lanesNext = (L, status, kind, at) => {
    if (status === "attesting") open({ kind: "iteration_recorded", scope: "lane", ref: L, wave: wavOf(L) }, at);
    else if (status === "checking") open({ kind, scope: "lane", ref: L, wave: wavOf(L) }, at);
    else if (status === "returned") open({ kind: "lane_returned", scope: "lane", ref: L, wave: wavOf(L) }, at);
  };

  switch (c.type) {
    case "created":
      open({ kind: "run_created", scope: "run" }, t);
      break;
    case "wave_routed":
      m.wave = c.wave;
      claim(isRun, t, "wave_routed");
      for (const task of c.tasks) open({ kind: "wave_routed", scope: "task", ref: task, wave: c.wave }, t);
      break;
    case "merge_only_routed":
      m.wave = c.wave;
      claim(isRun, t, "wave_routed");
      open({ kind: "merge_only_routed", scope: "wave", ref: c.wave, wave: c.wave }, t);
      break;
    case "route_blocked":
      claim(isRun, t, "route_blocked");
      open({ kind: "route_blocked", scope: "run", waiting_on: "decision" }, t);
      break;
    case "iteration_assigned": {
      const L = c.lane;
      m.laneTask.set(L, c.task);
      if (!m.laneWave.has(L) && m.wave !== null) m.laneWave.set(L, m.wave);
      claim(ofLane(L), t, "iteration_assigned");
      claim((it) => it.scope === "task" && it.ref === c.task, t, "iteration_assigned", L);
      // a new lane for the task of a returned lane answers that lane
      claim((it) => it.scope === "lane" && it.kind === "lane_returned" && m.laneTask.get(it.ref) === c.task, t, "iteration_assigned");
      abandon(`attest:${L}`, t, "iteration_assigned");
      startWorker(`iter:${L}`, "executor", L, wavOf(L), t);
      m.laneStatus.set(L, "running");
      break;
    }
    case "iteration_recorded":
      endWorker(`iter:${c.lane}`, t, "recorded", finish.iter.get(`${c.lane}#${c.iter}`), "iteration_recorded");
      m.laneStatus.set(c.lane, c.status);
      lanesNext(c.lane, c.status, "iteration_failing", t);
      break;
    case "attest_assigned":
      claim(ofLane(c.lane), t, "attest_assigned");
      startWorker(`attest:${c.lane}`, "attester", c.lane, wavOf(c.lane), t);
      break;
    case "attested":
      endWorker(`attest:${c.lane}`, t, "attested", finish.attest.get(c.lane)?.[nth("attest", c.lane)], "attested");
      m.laneStatus.set(c.lane, c.status);
      lanesNext(c.lane, c.status, `attested_${slug(c.stance)}`, t);
      if (c.status === "done") settle(c.lane, t);
      break;
    case "attest_unanswered":
      endWorker(`attest:${c.lane}`, t, "unanswered", finish.unrec.get(c.lane)?.[nth("unrec", c.lane)], "attest_unanswered");
      open({ kind: "attest_flags_unanswered", scope: "lane", ref: c.lane, wave: wavOf(c.lane) }, t);
      break;
    case "lane_reset":
    case "lane_reset_returned": {
      const L = c.lane;
      endWorker(`iter:${L}`, t, "reset");
      endWorker(`attest:${L}`, t, "reset");
      claim(ofLane(L), t, c.type);
      m.laneStatus.set(L, c.type === "lane_reset" ? "interrupted" : "returned");
      open({ kind: c.type === "lane_reset" ? "lane_interrupted" : "lane_returned", scope: "lane", ref: L, wave: wavOf(L) }, t);
      break;
    }
    case "merge_assigned":
      claim((it) => ofWave(c.wave)(it) || (it.scope === "lane" && it.kind === "lane_returned"), t, "merge_assigned");
      m.mergeStarted.add(c.wave);
      if (m.wave === null) m.wave = c.wave;
      startWorker(`merge:${c.wave}`, "merge", undefined, c.wave, t);
      break;
    case "verification_retry":
      claim(ofWave(c.wave), t, "verification_retry");
      m.mergeStarted.delete(c.wave);
      open({ kind: "verification_retry", scope: "wave", ref: c.wave, wave: c.wave }, t);
      break;
    case "merge_recorded":
      endWorker(`merge:${c.wave}`, t, "recorded", finish.merge.get(c.wave)?.[nth("merge", c.wave)], "merge_recorded");
      open(c.held ? { kind: "remote_hold", scope: "hold", ref: c.wave, wave: c.wave, waiting_on: "decision" } : { kind: "merge_recorded", scope: "wave", ref: c.wave, wave: c.wave }, t);
      break;
    case "remote_incident_resolved": {
      const hold = items().find((it) => it.scope === "hold");
      if (!hold || more()) break; // more incidents to resolve
      claim((it) => it.scope === "hold", t, "remote_hold_resolved");
      open({ kind: "remote_hold_resolved", scope: "wave", ref: hold.ref, wave: hold.wave }, t);
      break;
    }
    case "gate_cycle":
      claim(ofWave(c.wave), t, "gate_opened");
      startWorker(`gate:${c.wave}`, "gate_review", undefined, c.wave, t);
      break;
    case "gate_no_review":
      claim(ofWave(c.wave), t, "gate_no_review");
      open({ kind: "gate_no_review", scope: "wave", ref: c.wave, wave: c.wave }, t);
      break;
    case "gate_recorded": {
      endWorker(`gate:${c.wave}`, t, "recorded");
      claim(ofWave(c.wave), t, "gate_recorded");
      // events cannot show whether a task was open to route: a HELD gate that produced no new task is read as
      // waiting for a decision until the next route_wave picks tasks (then it was orchestrator time after all)
      const held = c.status === "HELD" && !c.new_tasks;
      open({ kind: `gate_recorded_${slug(c.status)}`, scope: "run", wave: c.wave, waiting_on: held ? "decision" : "orchestrator", tentative: held }, t);
      break;
    }
    case "task_resolved": {
      // the operator decided: what waited for a decision now waits for the orchestrator to act on it
      const isDecision = (it) => isRun(it) && it.waiting_on === "decision";
      const decisions = items().filter(isDecision);
      claim(isDecision, t, "task_resolved");
      for (const d of decisions) open({ kind: d.kind, scope: "run", wave: d.wave }, t);
      if (c.retired) {
        endWorker(`iter:${c.retired}`, t, "retired");
        endWorker(`attest:${c.retired}`, t, "retired");
        claim(ofLane(c.retired), t, "task_resolved");
        m.laneStatus.set(c.retired, "retired");
        settle(c.retired, t);
      }
      break;
    }
    case "run_closed":
      claim(() => true, t, "run_closed");
      for (const key of [...m.workers.keys()]) endWorker(key, t, "run_closed");
      break;
    default:
      if (c.type === "unknown") m.unclassified.push(what);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Derivation from events
// ---------------------------------------------------------------------------------------------------------------
function derive(evs, state, end, closed) {
  const m = newMachine();
  seedMachine(m, state);
  const store = memoryStore(m);
  const finish = finishedIndex(state);
  for (let i = 0; i < evs.length; i++) step(m, store, finish, evs[i], () => evs[i + 1]?.c.type === "remote_incident_resolved");

  // what is still open at the end
  const running = [];
  for (const wk of m.workers.values()) {
    m.spans.push({ kind: wk.kind, lane: wk.lane, wave: wk.wave, start: wk.start, end, how: "open" });
    running.push({ kind: wk.kind, ...(wk.lane ? { lane: wk.lane } : {}), ...(wk.wave !== undefined ? { wave: wk.wave } : {}), since: iso(wk.start) });
  }
  for (const it of m.items) {
    m.out.push({
      readyMs: it.at,
      claimedMs: closed ? end : null,
      ready_kind: it.kind,
      claim_kind: closed ? "run_closed" : null,
      lane: it.lane,
      wave: it.wave,
      waiting_on: it.waiting_on,
      source: "derived",
    });
  }
  return { rows: m.out, spans: m.spans, running: closed ? [] : running, unclassified: m.unclassified, machine: m };
}

// ---------------------------------------------------------------------------------------------------------------
// Explicit records
// ---------------------------------------------------------------------------------------------------------------
function explicitRows(state, end, closed) {
  const rows = [];
  for (const r of Array.isArray(state?.ready_log) ? state.ready_log : []) {
    const readyMs = toMs(r?.ready_at);
    if (typeof r?.action !== "string" || Number.isNaN(readyMs)) continue;
    let claimedMs = toMs(r.claimed_at);
    claimedMs = Number.isNaN(claimedMs) ? null : Math.max(claimedMs, readyMs);
    let claimKind = claimedMs === null ? null : (typeof r.claim === "string" ? r.claim : "claimed");
    if (claimedMs === null && closed) {
      claimedMs = Math.max(end, readyMs);
      claimKind = "run_closed";
    }
    rows.push({ readyMs, claimedMs, ready_kind: r.action, claim_kind: claimKind, lane: r.lane ?? undefined, wave: r.wave ?? undefined, waiting_on: waitingOf(r.waiting_on), source: "explicit", ...(r.stale ? { stale: true } : {}) });
  }
  return rows;
}

function pauseWindows(state, end) {
  const w = [];
  for (const p of Array.isArray(state?.pauses) ? state.pauses : []) {
    const s = toMs(p?.since);
    const u = toMs(p?.until);
    if (!Number.isNaN(s) && !Number.isNaN(u) && u > s) w.push([s, u]);
  }
  const cur = toMs(state?.pause?.since);
  if (!Number.isNaN(cur) && end > cur) w.push([cur, end]);
  w.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const x of w) {
    const last = merged.at(-1);
    if (last && x[0] <= last[1]) last[1] = Math.max(last[1], x[1]);
    else merged.push([...x]);
  }
  return merged;
}

// A row that overlaps a pause becomes up to three rows: the part before, the part inside (paused) and the part after.
function splitAtPauses(rows, windows, end) {
  if (!windows.length) return rows;
  const out = [];
  for (const r of rows) {
    const a = r.readyMs;
    const b = r.claimedMs ?? end;
    if (r.waiting_on === "paused" || b <= a) {
      out.push(r);
      continue;
    }
    const parts = [];
    let cur = a;
    for (const [s, u] of windows) {
      if (u <= cur) continue;
      if (s >= b) break;
      const ps = Math.max(s, cur);
      const pe = Math.min(u, b);
      if (ps > cur) parts.push([cur, ps, r.waiting_on]);
      parts.push([ps, pe, "paused"]);
      cur = pe;
    }
    if (cur < b) parts.push([cur, b, r.waiting_on]);
    if (parts.length <= 1 && parts[0]?.[2] === r.waiting_on) {
      out.push(r);
      continue;
    }
    parts.forEach(([ps, pe, waiting], k) => {
      const last = k === parts.length - 1;
      out.push({
        ...r,
        readyMs: ps,
        claimedMs: last ? r.claimedMs : pe,
        claim_kind: last ? r.claim_kind : "pause_boundary",
        waiting_on: waiting,
        ...(parts.length > 1 ? { split: true } : {}),
      });
    });
  }
  return out;
}

const PRIORITY = { orchestrator: 0, decision: 1, paused: 2 };

// One sweep over every boundary: worker time, idle time owned by one ready row, and the rest. An event sweep over the
// sorted boundaries, O((R + S) log(R + S)): a worker span covers its interval; otherwise the open row with the best
// priority, then the earliest ready time, owns it (the same choice the old pairwise scan made).
export function sweep(rows, spans, start, end) {
  const clamp = (x) => Math.min(Math.max(x, start), end);
  const total = { worker: 0, orchestrator: 0, decision: 0, paused: 0, other: 0 };
  const ev = [];
  for (let i = 0; i < spans.length; i++) {
    const a = clamp(spans[i].start);
    const b = clamp(spans[i].end);
    if (b > a) {
      ev.push({ t: a, kind: 0, v: 1 });
      ev.push({ t: b, kind: 0, v: -1 });
    }
  }
  const prio = new Uint8Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    r.idleMs = 0;
    prio[i] = PRIORITY[r.waiting_on] ?? 3;
    const a = clamp(r.readyMs);
    const b = clamp(r.claimedMs ?? end);
    if (b > a) {
      ev.push({ t: a, kind: 1, v: i });
      ev.push({ t: b, kind: 2, v: i });
    }
  }
  ev.sort((x, y) => x.t - y.t);
  const active = new Uint8Array(rows.length);
  const heap = [];
  const less = (a, b) => (prio[a] !== prio[b] ? prio[a] < prio[b] : rows[a].readyMs !== rows[b].readyMs ? rows[a].readyMs < rows[b].readyMs : a < b);
  const push = (idx) => {
    let i = heap.length;
    heap.push(idx);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!less(heap[i], heap[p])) break;
      const tmp = heap[p];
      heap[p] = heap[i];
      heap[i] = tmp;
      i = p;
    }
  };
  const pop = () => {
    const last = heap.pop();
    if (!heap.length) return;
    heap[0] = last;
    let i = 0;
    const n = heap.length;
    for (;;) {
      const l = (i << 1) + 1;
      const r = l + 1;
      let best = i;
      if (l < n && less(heap[l], heap[best])) best = l;
      if (r < n && less(heap[r], heap[best])) best = r;
      if (best === i) break;
      const tmp = heap[i];
      heap[i] = heap[best];
      heap[best] = tmp;
      i = best;
    }
  };
  let workerCount = 0;
  let cur = start;
  const charge = (dt) => {
    if (workerCount > 0) {
      total.worker += dt;
      return;
    }
    while (heap.length && !active[heap[0]]) pop();
    if (heap.length) {
      const owner = rows[heap[0]];
      owner.idleMs += dt;
      total[owner.waiting_on] += dt;
    } else {
      total.other += dt;
    }
  };
  let i = 0;
  while (i < ev.length) {
    const t = ev[i].t;
    if (t > cur) {
      charge(t - cur);
      cur = t;
    }
    while (i < ev.length && ev[i].t === t) {
      const e = ev[i++];
      if (e.kind === 0) workerCount += e.v;
      else if (e.kind === 1) {
        active[e.v] = 1;
        push(e.v);
      } else active[e.v] = 0;
    }
  }
  if (end > cur) charge(end - cur);
  return total;
}

// ---------------------------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------------------------

// Everything the other two readers need, computed once. `now` (ms, Date or ISO string) is the end of an open run;
// without it an open run ends at its last recorded time, and a closed run ends at closed_at.
export function analyzeReady(state, opts = {}) {
  const st = state && typeof state === "object" ? state : {};
  const impl = !st.kind || st.kind === "implement";
  const isOpen = st.status === "open";
  const evs = impl ? normalizeEvents(st) : [];
  const lastEvt = evs.length ? evs.at(-1).t : NaN;
  const firstEvt = evs.length ? evs[0].t : NaN;

  const times = [];
  for (const r of Array.isArray(st.ready_log) ? st.ready_log : []) times.push(toMs(r?.ready_at), toMs(r?.claimed_at));
  const explicitTimes = times.filter(Number.isFinite);
  const startC = [toMs(st.created_at), firstEvt, ...explicitTimes].filter(Number.isFinite);
  if (!startC.length) {
    return { rows: [], spans: [], running: [], unclassified: [], start: null, end: null, totals: { worker: 0, orchestrator: 0, decision: 0, paused: 0, other: 0 }, source: "derived", isOpen };
  }
  const start = Math.min(...startC);
  const endC = [lastEvt, ...explicitTimes, isOpen ? toMs(opts.now) : toMs(st.closed_at), toMs(st.pause?.since)].filter(Number.isFinite);
  const end = Math.max(start, ...endC);
  const closed = !isOpen;

  const derived = evs.length ? derive(evs, st, end, closed) : { rows: [], spans: [], running: [], unclassified: [] };
  const explicit = explicitRows(st, end, closed);
  let rows = derived.rows;
  let source = "derived";
  if (explicit.length) {
    const first = Math.min(...explicit.map((r) => r.readyMs));
    rows = derived.rows.filter((r) => r.readyMs < first);
    source = rows.length ? "mixed" : "explicit";
    rows = [...rows, ...explicit];
  }
  rows = splitAtPauses(rows, pauseWindows(st, end), end);
  rows.sort((x, y) => x.readyMs - y.readyMs || (x.claimedMs ?? Infinity) - (y.claimedMs ?? Infinity));
  const totals = sweep(rows, derived.spans, start, end);

  const intervals = rows.map((r) => ({
    ready_at: iso(r.readyMs),
    claimed_at: r.claimedMs === null ? null : iso(r.claimedMs),
    ready_kind: r.ready_kind,
    claim_kind: r.claim_kind,
    ...(r.lane !== undefined ? { lane: r.lane } : {}),
    ...(r.wave !== undefined ? { wave: r.wave } : {}),
    minutes: round2(((r.claimedMs ?? end) - r.readyMs) / MIN_MS),
    idle_minutes: round2(r.idleMs / MIN_MS),
    waiting_on: r.waiting_on,
    source: r.source,
    ...(r.stale ? { stale: true } : {}),
    ...(r.split ? { split: true } : {}),
    ...(r.claimedMs === null ? { open: true } : {}),
  }));
  const unclassified = derived.unclassified;
  return { rows: intervals, spans: derived.spans, running: derived.running, unclassified, start, end, totals, source, isOpen };
}

// The intervals where the run waited, oldest first:
//   {ready_at, claimed_at, ready_kind, claim_kind, lane?, wave?, minutes, idle_minutes, waiting_on, source, stale?, split?, open?}
// minutes is the action's own wait; idle_minutes is the part of it that the run as a whole was idle (no worker
// running) and that this interval owns, so idle_minutes of all intervals add up to ready_minutes.
export function readyIntervals(state, opts = {}) {
  return analyzeReady(state, opts).rows;
}

export function readySummary(state, opts = {}) {
  const a = analyzeReady(state, opts);
  const total = a.start === null ? 0 : a.end - a.start;
  const m = (ms) => round2(ms / MIN_MS);
  const longest = [...a.rows].sort((x, y) => y.minutes - x.minutes || x.ready_at.localeCompare(y.ready_at)).slice(0, 5);

  const by_kind = {};
  const by_lane = {};
  for (const r of a.rows) {
    const k = (by_kind[r.ready_kind] ??= { count: 0, minutes: 0, idle_minutes: 0, max_minutes: 0 });
    k.count++;
    k.minutes = round2(k.minutes + r.minutes);
    k.idle_minutes = round2(k.idle_minutes + r.idle_minutes);
    k.max_minutes = Math.max(k.max_minutes, r.minutes);
    if (r.lane) {
      const l = (by_lane[r.lane] ??= { count: 0, minutes: 0, idle_minutes: 0, max_minutes: 0 });
      l.count++;
      l.minutes = round2(l.minutes + r.minutes);
      l.idle_minutes = round2(l.idle_minutes + r.idle_minutes);
      l.max_minutes = Math.max(l.max_minutes, r.minutes);
    }
  }

  let open = null;
  if (a.isOpen) {
    const live = a.rows.filter((r) => r.open);
    if (live.length) {
      const order = { orchestrator: 0, decision: 1, paused: 2 };
      live.sort((x, y) => order[x.waiting_on] - order[y.waiting_on] || x.ready_at.localeCompare(y.ready_at));
      const r = live[0];
      open = { ready_kind: r.ready_kind, ...(r.lane ? { lane: r.lane } : {}), ...(r.wave !== undefined ? { wave: r.wave } : {}), since: r.ready_at, minutes: r.minutes, waiting_on: r.waiting_on, idle: a.running.length === 0, also_open: live.length - 1 };
    }
  }

  const distinct = [...new Set(a.unclassified)];
  return {
    ...(typeof state?.run_id === "string" ? { run_id: state.run_id } : {}),
    status: state?.status ?? null,
    source: a.source,
    start: a.start === null ? null : iso(a.start),
    end: a.end === null ? null : iso(a.end),
    total_wall_minutes: m(total),
    worker_minutes: m(a.totals.worker),
    ready_minutes: { orchestrator: m(a.totals.orchestrator), paused: m(a.totals.paused), decision: m(a.totals.decision) },
    other_minutes: m(a.totals.other),
    longest,
    by_kind,
    by_lane,
    open,
    running: a.running,
    unclassified: { count: a.unclassified.length, samples: distinct.slice(0, 5).map((s) => s.slice(0, 160)) },
    ready_log_dropped: Number.isInteger(state?.ready_log_dropped) ? state.ready_log_dropped : 0,
  };
}

// The summary as impl_status shows it: the totals, what is ready now and the `top` longest waits.
export function readyBrief(state, opts = {}, top = 3) {
  const s = readySummary(state, opts);
  return {
    source: s.source,
    total_wall_minutes: s.total_wall_minutes,
    worker_minutes: s.worker_minutes,
    ready_minutes: s.ready_minutes,
    other_minutes: s.other_minutes,
    open: s.open,
    longest: s.longest.slice(0, top),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Mutations the server calls to write explicit records. All act on the object passed in.
// `now` is required (ms, Date or ISO string): this module reads no clock.
// ---------------------------------------------------------------------------------------------------------------
const needNow = (now) => {
  const ms = toMs(now);
  if (Number.isNaN(ms)) throw new TypeError("now must be a valid time (ms, Date or ISO string)");
  return ms;
};
const notBefore = (ms, ref) => (Number.isNaN(toMs(ref)) ? ms : Math.max(ms, toMs(ref)));
const sameKey = (r, { action, lane, wave }) => r.action === action && (r.lane ?? null) === (lane ?? null) && (r.wave ?? null) === (wave ?? null);

function capLog(state) {
  const log = state.ready_log;
  if (!Array.isArray(log) || log.length <= READY_LOG_CAP) return;
  let drop = log.length - READY_LOG_CAP;
  const keep = [];
  // oldest claimed rows go first; an open row is never dropped
  for (const r of log) {
    if (drop > 0 && r.claimed_at) drop--;
    else keep.push(r);
  }
  const dropped = log.length - keep.length;
  if (dropped) {
    state.ready_log = keep;
    state.ready_log_dropped = (state.ready_log_dropped ?? 0) + dropped;
  }
}

// Something became ready. Idempotent: an open row for the same (action, lane, wave) is returned as it is. If it is
// open under another waiting_on, that row is closed here (claim "reclassified") and a new one opens, so each row
// keeps one waiting_on.
export function markReady(state, { action, lane, wave, waiting_on = "orchestrator" } = {}, now) {
  if (typeof action !== "string" || !action) throw new TypeError("markReady: action is required");
  if (!WAITING_ON.includes(waiting_on)) throw new TypeError(`markReady: waiting_on must be one of ${WAITING_ON.join(", ")}`);
  const ms = needNow(now);
  const at = iso(ms);
  state.ready_log ??= [];
  const spec = { action, lane, wave };
  const openRow = state.ready_log.find((r) => !r.claimed_at && sameKey(r, spec));
  if (openRow) {
    if (openRow.waiting_on === waiting_on) return openRow;
    openRow.claimed_at = iso(notBefore(ms, openRow.ready_at));
    openRow.claim = "reclassified";
  }
  const row = { action, ...(lane != null ? { lane } : {}), ...(wave != null ? { wave } : {}), ready_at: at, waiting_on };
  state.ready_log.push(row);
  bumpLatestTs(state, ms);
  capLog(state);
  return row;
}

// The orchestrator acted on it. Closes the oldest open row for (action, lane, wave); a call with nothing open is a
// no-op (returns null), so a retried tool call does not move the claim time. `claim` names what claimed it.
export function markClaimed(state, { action, lane, wave, claim } = {}, now) {
  const ms = needNow(now);
  const row = (state.ready_log ?? []).find((r) => !r.claimed_at && sameKey(r, { action, lane, wave }));
  if (!row) return null;
  const claimed = notBefore(ms, row.ready_at);
  row.claimed_at = iso(claimed);
  bumpLatestTs(state, claimed);
  if (typeof claim === "string" && claim) row.claim = claim;
  return row;
}

// The server calls this for every event it pushes on an implement run (the event is already the last of
// state.events): what the event opens becomes an open row of state.ready_log, what it claims is closed. An event it
// cannot classify, and one that opens and claims nothing (informational), change nothing. A run that has events but no
// log (an older server started it) is adopted first: what derive() makes of the earlier events becomes the rows, so the
// log is complete from the start. Returns the event's type, or null when nothing was written.
export function recordEvent(state, what, now) {
  const ms = needNow(now);
  const c = classifyEvent(what);
  if (c.type === "unknown") return null;
  const last = Array.isArray(state.events) ? state.events.at(-1) : null;
  if (!state.ready_ctx) {
    const hasLog = Array.isArray(state.ready_log);
    const prior = Array.isArray(state.events) ? (last?.what === what ? state.events.slice(0, -1) : state.events) : [];
    const m = newMachine();
    seedMachine(m, state);
    if (!hasLog && prior.length) {
      const evs = normalizeEvents({ events: prior });
      const store = memoryStore(m);
      const finish = finishedIndex(state);
      for (let i = 0; i < evs.length; i++) step(m, store, finish, evs[i], () => evs[i + 1]?.c.type === "remote_incident_resolved");
      state.ready_log = [
        ...m.out.map(rowOfDerived),
        ...m.items.map((it) => ({
          action: it.kind,
          scope: it.scope,
          ...(it.scope === "lane" ? { lane: it.ref } : {}),
          ...(it.scope === "task" ? { task: it.ref } : {}),
          ...(it.wave !== undefined ? { wave: it.wave } : {}),
          ready_at: iso(it.at),
          waiting_on: it.waiting_on ?? "orchestrator",
          ...(it.tentative ? { tentative: true } : {}),
        })),
      ].sort((x, y) => toMs(x.ready_at) - toMs(y.ready_at));
      m.items = [];
      m.out = [];
    }
    m.latestTs = maxLogTs(state.ready_log);
    state.ready_ctx = toCtx(m);
  }
  if (c.informational) return c.type;
  const m = fromCtx(state.ready_ctx);
  // the clock is kept monotone like normalizeEvents does: never earlier than the latest time already in the log
  const store = explicitStore(state);
  const latest = Number.isFinite(m.latestTs) ? m.latestTs : maxLogTs(state.ready_log);
  const t = Math.max(ms, latest);
  m.latestTs = t;
  step(m, store, needsFinish(c.type) ? finishedIndex(state) : null, { t, c, what }, () => (state.remote_incidents ?? []).some((r) => !r.resolution && r.classification !== "external_movement"));
  state.ready_ctx = toCtx(m);
  capLog(state);
  return c.type;
}

// Pause the run. Idempotent: pausing a paused run keeps the original since, reason and by.
export function setPause(state, reason, by, now) {
  if (state.pause) return state.pause;
  state.pause = { since: iso(needNow(now)), reason: String(reason ?? ""), by: String(by ?? "") };
  return state.pause;
}

// Resume the run. Idempotent: returns null when the run was not paused, else the closed window.
export function clearPause(state, now) {
  const p = state.pause;
  if (!p) return null;
  const win = { since: p.since, until: iso(notBefore(needNow(now), p.since)), reason: p.reason, by: p.by };
  state.pauses ??= [];
  state.pauses.push(win);
  if (state.pauses.length > PAUSES_CAP) {
    const n = state.pauses.length - PAUSES_CAP;
    state.pauses.splice(0, n);
    state.pauses_dropped = (state.pauses_dropped ?? 0) + n;
  }
  state.pause = null;
  return win;
}

function needsFinish(type) {
  return type === "iteration_recorded" || type === "attested" || type === "attest_unanswered" || type === "merge_recorded";
}

function maxLogTs(log) {
  let latest = -Infinity;
  for (const r of Array.isArray(log) ? log : []) {
    const a = toMs(r?.ready_at);
    if (Number.isFinite(a) && a > latest) latest = a;
    const b = toMs(r?.claimed_at);
    if (Number.isFinite(b) && b > latest) latest = b;
  }
  return latest;
}

function bumpLatestTs(state, ms) {
  if (state?.ready_ctx && typeof state.ready_ctx === "object" && Number.isFinite(ms)) {
    const prev = typeof state.ready_ctx.latest_ts === "number" && Number.isFinite(state.ready_ctx.latest_ts) ? state.ready_ctx.latest_ts : -Infinity;
    if (ms > prev) state.ready_ctx.latest_ts = ms;
  }
}

