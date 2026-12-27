// The model against machine/table.mjs: which table edges a step of the model takes, and the table edges the model leaves out.
//   edgesOf(state, action, cfg) -> [table edge id]   throws when the table has no edge for a change the model makes
//   EXCLUDED: {edge id: reason}
//   node machine/edges.mjs     explores small configurations; exit 1 when an edge is neither taken nor excluded, or both
import { TRANSITIONS } from "./table.mjs";
import { config, initial, step, calls, events, canon } from "./model.mjs";

const REPRO = "reproductions are not modelled: each one adds a reason for an iteration to fail, never a new call";
const LEGACY = "only a run written by an older server takes it, when it is loaded or resumed";
const POLICY = "a hold policy or its timeout answers with one of the operator's three answers, which are modelled";
const JOB = "the in-process job of record_wave_merge: a caller waits for it, and nothing of it is saved";
const ANCESTRY = "a lane judged against another merge base: the model keeps no commit graph";
const of = (entity, why) => Object.fromEntries(TRANSITIONS.filter((t) => t.entity === entity).map((t) => [t.id, why]));
export const EXCLUDED = {
  ...of("repro", REPRO), ...of("merge_job", JOB),
  "run.recovered": LEGACY, "task.normalised": LEGACY, "lane.retired_branch_legacy": LEGACY, "remote_incident.imported": LEGACY, "abort_flag.converted": LEGACY, "gate_run.reopened": LEGACY,
  "task.hold_closed_by_rule": POLICY, "lane.hold_closed_by_rule": POLICY, "pause.unpaused_by_policy": POLICY,
  "lane.iteration_repro_blocked": REPRO,
  "task.bundled": "covers_findings bundles: the model has at most one live finding",
  "task.gate_landed": "an open finding task whose finding another task's change fixed: needs a review of a finding the model does not carry",
  "task.unlanded": ANCESTRY, "lane.unlanded": ANCESTRY, "wave_merge.unassigned": ANCESTRY,
  "contract_change.found_permitted": "applied to the snapshot in the same call: no call reads it",
  "pause.paused_by_binding": "only on a run without the new rules",
  "remote_incident.observed_elsewhere": "recorded only: no call reads it",
  "gate_run.reopened_for_build": "the gate run closed by hand, outside the build: the model has no such call",
};
const byKey = new Map();
for (const t of TRANSITIONS) for (const f of t.from) { const k = `${t.entity}|${f}|${t.to}`; if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(t); }

const waveMerge = (w) => (w ? (w.mg ? "merged" : w.asg ? "assigned" : "routed") : null);
const waveGate = (w) => (w ? w.gate ?? (w.sc === "none" ? "no_review" : w.sc ? "open" : "none") : null);
const LIVE = new Set(["running", "checking", "attesting"]);
const TOOL = { propose_task: "route_wave", reset_waits: "reset_lane", reset_writes: "reset_lane", close_waits: "close_impl_run", close_writes: "close_impl_run" };

export function edgesOf(s, a, cfg) {
  if (a.who === "work" || a.who === "env") return []; // the table has no edge for what nobody recorded
  const r = step(s, a, cfg, { raw: true });
  if (!r.ok) return [];
  const n = r.state, out = [], tool = TOOL[a.do] ?? a.do;
  const go = (entity, from, to, want = null) => {
    const rows = (byKey.get(`${entity}|${from}|${to}`) ?? []).filter((t) => t.tools.includes(tool) && (want ? t.id === `${entity}.${want}` : !EXCLUDED[t.id]));
    if (rows.length !== 1) throw new Error(`${rows.length ? `more than one table edge (${rows.map((t) => t.id).join(", ")})` : "no table edge"} for ${entity}: ${from} -> ${to} by ${tool}${want ? ` (${want})` : ""}`);
    out.push(rows[0].id);
  };
  if (a.do === "close_impl_run" || a.do === "close_writes") {
    if (n.run === "aborted") for (const t of s.tasks) if (t.lane && LIVE.has(t.lane.st)) go("lane", t.lane.st, "interrupted", "run_closed");
    go("run", s.run === "open" ? "open" : "closed", "closed", { complete: "completed", wave_cap: "capped", aborted: "aborted" }[n.run]);
    return out;
  }
  for (const [i, t] of n.tasks.entries()) {
    const b = s.tasks[i];
    if (!b) { go("task", null, "pending"); continue; }
    const l = b.lane, m = t.lane, mine = a.t === i;
    if (b.st !== t.st) go("task", b.st, t.st, t.st === "skipped" ? (b.st === "done" ? "closed_with_repair" : { waived: "waived", on_base: "claimed_on_base", superseded_by: "handed_over" }[a.kind]) : a.do === "answer_plan_hold" ? (t.st === "done" ? "hold_closed" : "hold_returned") : a.do === "record_lane_attest" ? (t.st === "done" ? "attested_done" : "attested_capped") : null);
    if (mine && a.do === "assign_lane_iteration") {
      if (b.st === "active") go("task", "active", "active");
      if (l?.id === m.id) go("lane", l.st, "running"); else { go("lane", null, "interrupted"); go("lane", "interrupted", "running"); }
      continue;
    }
    if (!l) continue;
    if (!m) { if (l.st === "interrupted") go("lane", "interrupted", "returned"); else if (l.st === "done" && !l.merged) go("lane", "done", "superseded", "retired_branch"); continue; }
    if (l.st !== m.st || (mine && a.do === "reset_lane") || a.do === "reset_writes" && l.id === s.wait) {
      go("lane", l.st, m.st, a.do === "record_lane_iteration" && m.st === "returned" ? (l.res === "empty" ? "iteration_empty" : "iteration_capped") : a.do === "answer_plan_hold" ? { checking: "hold_continued", returned: "hold_returned", done: "hold_closed" }[m.st] : a.do === "record_lane_attest" ? { done: "attested_done", returned: "attested_capped", checking: "attested_open", held: "attested_held" }[m.st] ?? null : null);
    }
    if ((l.st === "held") !== (m.st === "held")) go("plan_hold", l.st === "held" ? "open" : "none", m.st === "held" ? "open" : "none");
    if (l.merged !== m.merged) { if (s.tasks.some((x) => x.conf === i)) go("lane", "done", "superseded", "landed_by_repair"); else go("lane_landing", "unmerged", "merged"); }
  }
  if (a.do === "retry_wave_verification") { go("wave_merge", "merged", "routed"); go("wave_merge", "routed", "assigned"); go("wave_gate", waveGate(s.w), "none"); }
  else if (tool === "route_wave") { if (JSON.stringify(n.w) !== JSON.stringify(s.w)) { go("wave_merge", null, "routed"); go("wave_gate", null, "none"); } }
  else {
    if (a.do === "assign_wave_merge" || waveMerge(s.w) !== waveMerge(n.w)) go("wave_merge", waveMerge(s.w), waveMerge(n.w));
    if (a.do === "record_wave_gate") go("wave_gate", waveGate(s.w), waveGate(n.w), s.w.sc === "none" && s.review === null ? "recorded_without_review" : n.w.gate === "OPEN" ? "recorded_open" : "recorded_held");
    else if (a.do === "open_wave_gate" && s.w.sc && n.w.sc !== s.w.sc) { go("wave_gate", waveGate(s.w), "none"); go("wave_gate", "none", waveGate(n.w)); }
    else if (waveGate(s.w) !== waveGate(n.w)) go("wave_gate", waveGate(s.w), waveGate(n.w));
  }
  for (const [bit, state, found] of [[1, "held", "found_needing_approval"], [2, "blocked", "found_blocking"]]) {
    if (!(s.change & bit) && n.change & bit) go("contract_change", null, state, found);
    if (s.change & bit && !(n.change & bit)) go("contract_change", state, bit === 1 ? "approved" : "restored");
  }
  if (s.pause !== n.pause) go("pause", s.pause ? "paused" : "running", n.pause ? "paused" : "running");
  if (s.hold !== n.hold) { if (n.hold) go("remote_incident", null, "held", "observed"); else go("remote_incident", "held", "resolved"); }
  return out;
}
// A refused call can move one entity as well: a contract change found on the way in.
export const refusedEdges = (s, a, cfg) => {
  const n = step(s, a, cfg), out = [];
  if (n.ok || n.state === s) return out;
  if (!(s.change & 1) && n.state.change & 1) out.push("contract_change.found_needing_approval");
  if (!(s.change & 2) && n.state.change & 2) out.push("contract_change.found_blocking");
  if (s.change & 2 && !(n.state.change & 2)) out.push("contract_change.restored");
  return out;
};

export function coverage(list = ["tiny", "small", "holds", "outside", "capped", "races"], { limit = 40000 } = {}) {
  const taken = new Map([["run.created", "initial()"]]), all = TRANSITIONS.map((t) => t.id);
  for (const name of list) {
    const cfg = config(name), seen = new Set(), queue = [initial(cfg)];
    for (let i = 0; i < queue.length; i++) {
      const s = queue[i];
      for (const a of [...calls(s, cfg), ...events(s, cfg)]) {
        for (const id of [...edgesOf(s, a, cfg), ...refusedEdges(s, a, cfg)]) if (!taken.has(id)) taken.set(id, `${name}: ${a.do}`);
        const n = step(s, a, cfg).state, k = canon(n, cfg);
        if (queue.length < limit && !seen.has(k)) { seen.add(k); queue.push(n); }
      }
    }
  }
  return { edges: all.length, taken: Object.fromEntries(taken), missing: all.filter((id) => !taken.has(id) && !EXCLUDED[id]), both: all.filter((id) => taken.has(id) && EXCLUDED[id]), unknown: Object.keys(EXCLUDED).filter((id) => !all.includes(id)) };
}
if (typeof process !== "undefined" && process.argv?.[1] && import.meta.url === `file://${process.argv[1]}`) {
  const c = coverage();
  console.log(`${c.edges} table edges: ${Object.keys(c.taken).length} taken by the model, ${Object.keys(EXCLUDED).length} excluded with a reason, ${c.missing.length} missing`);
  for (const id of c.missing) console.log(`  missing ${id}`);
  for (const id of [...c.both, ...c.unknown]) console.log(`  wrong exclusion ${id}`);
  process.exitCode = c.missing.length || c.both.length || c.unknown.length ? 1 : 0;
}
