// From the JSON of a real implement run to a state of machine/model.mjs.
//
//   abstractState(run, { gateRun }) -> state of the model, or { undecidable: [why] } when the JSON is no implement run
//
// Pure, and it never throws on an old or damaged run: what it cannot tell is listed in state.undecidable. The state holds what the
// run records. What only the disk or the world knows (a worker's unread answer, a moved branch, a stopped container runtime, a
// defect nobody has seen) reads as "nothing happened", so compare with observe(), or ask checkProps().
import { tidy } from "./model.mjs";

const SRC = { plan: "plan", "merge-conflict": "conflict", verification: "verification", "gate-finding": "finding", proposed: "operator" };
const LANES = new Set(["running", "interrupted", "checking", "attesting", "held", "returned", "done", "superseded"]);
const list = (x) => (Array.isArray(x) ? x.filter((y) => y && typeof y === "object") : []);
const findingsOf = (t) => (list0(t.finding_ids).length ? t.finding_ids : t.finding_id ? [t.finding_id] : []);
const list0 = (x) => (Array.isArray(x) ? x : []);

export function abstractState(run, { gateRun = null, keepAll = false } = {}) {
  if (!run || typeof run !== "object" || run.kind !== "implement" || !Array.isArray(run.tasks)) return { undecidable: ["not an implement run"] };
  const undecidable = [];
  const rows = list(run.tasks), lanes = list(run.lanes), waves = list(run.waves), wave = waves.at(-1) ?? null;
  const at = new Map(rows.map((t, i) => [t.id, i]));
  const laneOf = (branch) => lanes.find((l) => l.branch === branch);

  // a finding is live until a gate that saw its fix no longer lists it
  const gates = waves.flatMap((w) => [...list(w.verification_attempts).map((a) => a.gate), w.gate]).filter((g) => g && typeof g === "object" && !g.no_review && g.cycle != null);
  const settled = (id, since) => {
    const g = gates.at(-1);
    return Boolean(g) && gates.indexOf(g) > since && !list0(g.unresolved).some((x) => String(x).startsWith(id)) && !list0(g.reasons).some((r) => String(r).includes("not final"));
  };
  const seen = (id) => gates.findLastIndex((g) => list0(g.unresolved).some((x) => String(x).startsWith(id)));
  const live = (id) => (seen(id) < 0 ? !gates.some((g) => list0(g.auto_closed).length) && !gateFixed(id) : !settled(id, seen(id)) && !gateFixed(id));
  const gateFixed = (id) => { const f = list(gateRun?.findings).find((x) => x.id === id); return Boolean(f && list(f.attestations).some((a) => a.stance === "FIXED" && String(a.cycle) === String(gateRun.cycle))); };

  const lane = (l, t) => {
    if (!LANES.has(l.status)) { undecidable.push(`lane ${l.id}: status ${l.status}`); return null; }
    const h = list(l.history).findLast((x) => x.head_sha || Array.isArray(x.failing) || x.checks);
    const a = l.attest;
    return {
      id: l.id, st: l.status, it: Number(l.iterations) || 0, res: null, green: h && !list0(h.failing).length ? 1 : 0,
      att: l.status !== "attesting" || !a ? null : reassign(a) ? "again" : a.stance === null || a.stance === undefined ? "assigned" : null,
      miss: 0, would: l.plan_hold?.would ?? null, by: l.accepted ? "operator" : l.status === "held" || (l.status === "done" && (a?.stance || l.plan_answer)) || (l.status === "superseded" && (a?.stance === "FIXED" || list(l.history).some((x) => x.stance === "FIXED" || x.attest === "FIXED"))) ? "attester" : null,
      cur: wave && l.wave === wave.n ? 1 : 0, merged: l.merged === true || (l.status === "superseded" && t.status === "done") ? 1 : 0, inHead: 0, moved: 0, acc: l.accepted ? 1 : 0,
    };
  };
  const reassign = (a) => Boolean(a.needs_reattest || a.missing_plan_line);

  const state = {
    run: run.status === "open" ? "open" : ["complete", "wave_cap", "aborted"].includes(run.outcome) ? run.outcome : "aborted",
    pause: run.pause ? 1 : 0, hold: list(run.remote_incidents).some((r) => !r.resolution && r.classification !== "external_movement") ? 1 : 0, remote: 0,
    change: (list(run.contract_changes).some((c) => c.status === "blocked") ? 2 : 0) | (list(run.contract_changes).some((c) => c.status === "held") ? 1 : 0),
    spec: 0, docker: 1, wave: Number(run.wave) || waves.length, cap: Number(run.wave_cap) || 0, raises: 0,
    tasks: rows.map((t) => {
      const own = [...(t.source === "plan" || t.source === "proposed" ? list0(t.ac_refs) : []), ...list0(t.delivers_acs)];
      const l = lanes.findLast((x) => x.task_id === t.id), o = t.conflict_branch ? at.get(laneOf(t.conflict_branch)?.task_id) : undefined;
      if (!SRC[t.source ?? "plan"]) undecidable.push(`task ${t.id}: source ${t.source}`);
      return {
        id: t.id, st: t.status, src: SRC[t.source ?? "plan"] ?? "operator", deps: list0(t.depends_on).filter((d) => at.has(d)).map((d) => at.get(d)),
        conf: o === undefined || t.status === "skipped" ? null : o, ac: t.status !== "skipped" && own.length ? 1 : 0, fo: t.status !== "skipped" && findingsOf(t).some(live) ? 1 : 0, lane: l ? lane(l, t) : null, ...(t.gate_closed ? { byGate: 1 } : {}),
      };
    }),
    bad: 0, dirty: 0, runChecks: list0(run.run_checks).length ? 1 : 0, unowned: 0, review: null, w: null, seq: { task: rows.length, lane: lanes.length },
  };
  // a finding whose task was closed without a receiver
  for (const t of rows) if (t.status === "skipped" && ["waived", "on_base"].includes(t.resolution?.kind)) for (const id of list0(t.resolution.handed?.findings)) if (live(id) && !rows.some((x) => x.status !== "skipped" && findingsOf(x).includes(id))) state.unowned = t.resolution.kind;

  const seqs = list(run.changes).map((c) => Number(c.seq) || 0), late = (n) => (seqs.some((x) => x > n) ? 1 : 0);
  if (!wave) state.dirty = seqs.length ? 1 : 0;
  if (wave) {
    const m = wave.merge, a = wave.merge_assigned, last = waves.findLast((w) => w.merge)?.merge;
    state.dirty = m ? late(Number(m.seq) || 0) : a ? late(Number(a.seq) || 0) : last ? late(Number(last.seq) || 0) : seqs.length ? 1 : 0;
    const deferred = (x) => (list0(x?.deferred_merge_checks).length || list0(x?.deferred_verification).length ? 1 : 0);
    state.w = {
      picks: list0(wave.task_ids).filter((id) => at.has(id)).map((id) => at.get(id)),
      asg: a && !m ? { lanes: list0(a.lanes).map((id) => at.get(lanes.find((l) => l.id === id)?.task_id)).filter((i) => i !== undefined && rows[i].status !== "skipped"), out: null, confs: [], err: 0, def: deferred(a), gone: 0 } : null,
      mg: m ? { ok: m.all_checks_passed === false ? 0 : 1, conf: list0(m.conflicts).length ? 1 : 0, err: list0(m.errors).length ? 1 : 0, def: deferred(m), same: m.deterministic_failure ? 1 : 0 } : null,
      retry: wave.verification_retry && m ? 1 : 0, att: Math.min(2, list0(wave.verification_attempts).length),
      sc: wave.gate_scope?.scope === "none" ? "none" : wave.gate_cycle ? "cycle" : null, gate: ["OPEN", "HELD"].includes(wave.gate?.status) ? wave.gate.status : null, stale: 0, landed: 0,
    };
  }
  if (gateRun || gates.length) state.review = reviewOf(gateRun, gates.at(-1));
  if (!keepAll) tidy(state, { tasks: rows.filter((t) => (t.source ?? "plan") === "plan"), resolve: ["accepted"] });
  if (undecidable.length) state.undecidable = undecidable;
  return state;
}

// The gate run's last cycle in the model's words. Without the gate run: what the last recorded gate says.
function reviewOf(gateRun, gate) {
  if (gateRun?.lanes) {
    const ls = Object.values(gateRun.lanes);
    if (ls.some((l) => l.status === "assigned")) return "busy";
    if (ls.some((l) => l.status === "unassigned")) return "open";
  }
  if (!gate) return "open";
  if (gate.status === "OPEN") return "ship";
  if (list0(gate.unresolved).length || list0(gate.adopted).length) return "finding";
  return list0(gate.reasons).some((r) => /all dead|no live voting/.test(String(r))) ? "none" : "open";
}
