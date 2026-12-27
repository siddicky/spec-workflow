// The state machine of a plan-review run as data: every state an entity can be in, every edge the tracker takes, the tools
// that cause it and the evidence it needs. Same shape as machine/table.mjs; browser-safe (gate-model.mjs is pure).
//
// Two kinds of entity:
//   written    review_run, review_lane, finding, review_cycle, review_gate: server/review-tracker.mjs and gate-model.mjs
//              change them only through fire()/create() on these rows
//   observed   defect: derived from the event order of its findings, so nothing writes it. Its rows are what any call may
//              do to it; the conformance test compares the state of every defect before and after each call with them
//
// suspect    the code permits the edge, but it looks wrong (kept so a live run does not break)
import * as G from "../server/gate-model.mjs";

const known = (x, f) => (x === undefined || x === null ? undefined : Boolean(f(x)));
const DISMISSED = ["ADJUDICATED-INVALID", "STALE"];

// ---------- states ----------

const findingOf = (f) => (f.merged_into ? "merged" : !f.disposition ? "open" : ["ADOPTED", ...DISMISSED].includes(f.disposition) ? f.disposition : "invalid");
// obj = { state, id }: the defect whose live root is finding `id`; a finding merged into another has no defect of its own
const defectOf = ({ state, id }) => {
  const f = (state.findings ?? []).find((x) => x.id === id);
  if (!f) return null;
  if (f.merged_into) return "merged";
  const d = G.defectOf(state, id);
  if (d.disposition === null) return "unadjudicated";
  if (d.disposition !== "ADOPTED") return "dismissed";
  if (!d.fix) return "adopted";
  if (d.rereported.length) return "reopened";
  if (!d.fix_attestation) return "fixed";
  return d.fix_attestation.stance === "FIXED" ? "resolved" : "fix_rejected";
};
const cycleOf = (state) => (Object.values(state.lanes ?? {}).some((l) => ["unassigned", "assigned", "violated"].includes(l.status)) ? "reviewing" : "reviewed");
const gateOf = (state) => {
  const last = (state.gate_evaluations ?? []).at(-1);
  return last && last.cycle === state.cycle ? last.gate : "unevaluated";
};

const DEFECT = ["unadjudicated", "adopted", "fixed", "fix_rejected", "reopened", "resolved", "dismissed"];
const FINDING = ["open", "ADOPTED", ...DISMISSED];

export const STATES = {
  // the outcome of a closed run is gate_at_close.gate
  review_run: { values: ["open", "closed"], initial: "open", terminal: ["closed"] },
  review_lane: { values: ["unassigned", "assigned", "returned", "violated", "dead"], initial: "unassigned", terminal: [] },
  finding: { values: [...FINDING, "merged", "invalid"], initial: "open", terminal: ["merged"], derive: findingOf },
  defect: { values: [...DEFECT, "merged"], initial: "unadjudicated", terminal: ["merged"], derive: defectOf },
  review_cycle: { values: ["reviewing", "reviewed"], initial: "reviewing", terminal: [], derive: cycleOf },
  review_gate: { values: ["unevaluated", "HELD", "OPEN", "N/A"], initial: "unevaluated", terminal: [], derive: gateOf },
};

// ---------- evidence ----------

const lastResult = (lane) => (lane.results ?? []).at(-1);
export const EVIDENCE = {
  review_run_open: { meaning: "the run is open", code: "requireOpen", test: (_, { state }) => known(state, (s) => s.status === "open") },
  review_run_request: { meaning: "a valid roster, mode and gate rule, and no open run in the directory", code: "tools.create_run" },
  review_close_reason: { meaning: "a stated reason; the gate at close is on record with its residue", code: "tools.close_run", test: (_, { reason }) => (reason === undefined ? undefined : Boolean(String(reason).trim())) },
  review_build_resumed: { meaning: "the build this gate run belongs to is resumed from a remote hold, and that build closed the gate run", code: "tools.resume_remote_held_run (impl.mjs)" },
  review_prompt: { meaning: "a non-empty prompt file and an output path no other task has", code: "tools.assign_task, checkPromptFile" },
  review_under_budget: { meaning: "a dead or violated lane has fewer than two attempts in the cycle, and no backup holds its lens", code: "tools.assign_task", test: (l, { cycle }) => known(cycle, (c) => !l.replaced_by && (!["dead", "violated"].includes(l.status) || l.results.filter((r) => r.cycle === c).length < 2)) },
  review_result: { meaning: "a result of the current task is on record: its verdict, or a clean exit with an output file", code: "tools.record_result", test: (l) => { const r = lastResult(l); return Boolean(r && !r.dead && !r.abandoned && r.contract_ok); } },
  review_failure: { meaning: "a result with a failed exit or dead=true and no verdict", code: "tools.record_result", test: (l) => { const r = lastResult(l); return Boolean(r && r.dead && !r.verdict); } },
  review_contract_broken: { meaning: "a clean exit with no output file, or no verdict where the gate rule counts verdicts", code: "tools.record_result", test: (l) => { const r = lastResult(l); return Boolean(r && !r.dead && !r.contract_ok); } },
  review_retired: { meaning: "an abandoned result of the cycle says why the lane is out", code: "abandon_lane, sitOutLane, failOver, advanceCycle", test: (l) => lastResult(l)?.abandoned === true },
  review_two_failures: { meaning: "the primary lane failed twice in the cycle and named a backup", code: "tools.record_result, failOver" },
  review_adoption: { meaning: "a must-fix adopted by hand carries evidence: a repro, corroboration with evidence, an answer to every lower rating, on a runtime run a receipt or a plan pin; new scope has the operator's decision", code: "tools.adjudicate, tools.apply_consensus" },
  review_refutation: { meaning: "a rejection says why; on a runtime run by a contradicted receipt or the user's ruling", code: "tools.adjudicate, tools.apply_consensus" },
  review_forced: { meaning: "a decision on record is replaced only with force and a note; the old one is kept in the history", code: "tools.adjudicate", test: (f, { history }) => (history === undefined ? undefined : !f.disposition || (f.adjudication_history ?? []).length > 0) },
  review_report: { meaning: "a lane's or the operator's report, with its claim when it blocks", code: "tools.ledger_add" },
  review_fix_event: { meaning: "cycle_fixed names the cycle the fix landed in", code: "tools.adjudicate" },
  review_fix_attested: { meaning: "a lane that did not write the fix attested it, later than the fix and every report", code: "applyAttestation, gate-model buildDefect" },
  review_operator_ruling: { meaning: "the operator's ruling, quoted, on a landed fix no report contradicts", code: "tools.accept_fix" },
  review_merge_target: { meaning: "the target is another live defect", code: "tools.link_duplicate", test: (f, { into }) => known(into, (o) => o.id !== f.id && !o.merged_into) },
  review_nothing_pending: { meaning: "every returned review is reconciled and no lane or task is in flight, or the operator forced past them (logged)", code: "advanceCycle", test: (s, { forced }) => (G.reviewIssues(s).length ? false : forced ? undefined : !Object.values(s.lanes).some((l) => l.status === "assigned" || (l.aux_tasks ?? []).length)) },
  review_under_cap: { meaning: "the cap leaves another cycle (or review round of the variant)", code: "tools.next_cycle", test: (s, { capped }) => (capped === undefined ? undefined : !capped || G.capCounter(s).n < s.cycle_cap) },
  review_gate_clean: { meaning: "every review is in and reconciled, every must-fix decided, and under the consensus rule every adopted one fixed, attested FIXED and seen by a later review; or not blocking, listed as such", code: "computeGate, gate-model gateHolds", test: gateClean },
  review_gate_reasons: { meaning: "a held gate says what holds it", code: "computeGate", test: (_, { gate }) => known(gate, (g) => g.reasons.length > 0) },
};

// Read off the records again, apart from computeGate: OPEN with one of these on record would be a gate without its evidence.
export function gateClean(state) {
  const voting = Object.values(state.lanes).filter((l) => ["verify", "discover", "adversary"].includes(l.role));
  if (voting.some((l) => !["returned", "dead"].includes(l.status)) || !voting.some((l) => l.status === "returned")) return false;
  if (G.reviewIssues(state).length) return false;
  const consensus = state.gate_rule === "consensus";
  return G.defectViews(state).every((d) => !d.must_fix || d.dismissed || (d.disposition === "ADOPTED" && (!consensus || d.resolved)) || (state.cycle_scope === "variant" && ![d.root, ...d.reports.filter((r) => r.live)].some((x) => x.variant_id === state.current_variant)));
}

// ---------- edges ----------

const T = (entity, event, from, to, tools, evidence, extra) => ({ id: `${entity}.${event}${to === null || to === "same" ? "" : `>${to}`}`, entity, event, from, to, tools, evidence, ...extra });
const ANY_LANE = STATES.review_lane.values;
const REPORTS = ["ledger_add"];
const MERGE = ["link_duplicate"];
const ATTESTS = ["attest", "record_result"];

export const TRANSITIONS = [
  // ---- run
  T("review_run", "create", [null], "open", ["create_run", "open_wave_gate"], ["review_run_request"]),
  T("review_run", "close", ["open"], "closed", ["close_run", "close_impl_run"], ["review_close_reason"], { note: "with any gate: a HELD run closes with its residue" }),
  T("review_run", "reopen", ["closed"], "open", ["resume_remote_held_run"], ["review_build_resumed"], { note: "only the gate run of a build held by a remote incident; written by impl.mjs" }),
  // ---- lane, within one cycle
  T("review_lane", "add", [null], "unassigned", ["create_run", "add_lane", "open_wave_gate", "record_result"], [], { note: "record_result: the backup of a lane that failed twice" }),
  T("review_lane", "assign", ["unassigned", "assigned", "violated", "dead"], "assigned", ["assign_task"], ["review_prompt", "review_under_budget"], { note: "from assigned only with force: the attempt in flight is recorded as abandoned" }),
  T("review_lane", "result", ["assigned"], "returned", ["record_result"], ["review_result"]),
  T("review_lane", "result", ["assigned"], "dead", ["record_result"], ["review_failure"]),
  T("review_lane", "result", ["assigned"], "violated", ["record_result"], ["review_contract_broken"]),
  T("review_lane", "fail_over", ["dead", "violated"], "dead", ["record_result"], ["review_two_failures", "review_retired"]),
  T("review_lane", "abandon", ["unassigned", "violated", "dead"], "dead", ["abandon_lane"], ["review_retired"]),
  T("review_lane", "sit_out", ANY_LANE, "dead", ["next_cycle", "open_wave_gate"], ["review_retired"], { note: "a strategy or scope decision, not a failure", suspect: "from assigned or returned a result would be dropped; both callers run right after the cycle opens" }),
  T("review_lane", "new_cycle", ANY_LANE, "unassigned", ["next_cycle", "open_wave_gate", "register_variant"], [], { note: "from assigned only with force" }),
  T("review_lane", "retire", ["unassigned"], "dead", ["next_cycle", "open_wave_gate", "register_variant"], ["review_retired"], { note: "its backup holds the lens from here on" }),
  // ---- finding: one ledger row
  T("finding", "report", [null], "open", REPORTS, ["review_report"]),
  ...[...FINDING, "merged"].map((to) => T("finding", "carry", [null], to, ["create_run"], ["review_run_request"], { note: "carry_from: the row as the closed run left it" })),
  T("finding", "adjudicate", FINDING, "ADOPTED", ["adjudicate", "apply_consensus"], ["review_adoption", "review_forced"]),
  T("finding", "adjudicate", FINDING, "ADJUDICATED-INVALID", ["adjudicate", "apply_consensus"], ["review_refutation", "review_forced"]),
  T("finding", "adjudicate", FINDING, "STALE", ["adjudicate"], ["review_forced"]),
  T("finding", "merge", FINDING, "merged", MERGE, ["review_merge_target"]),
  T("finding", "clear", ["invalid"], "open", ["(load)"], [], { note: "a tracker of an older server with a disposition that no longer exists" }),
  // ---- defect: what its findings' events add up to
  T("defect", "surface", [null], "unadjudicated", REPORTS, ["review_report"]),
  ...[...DEFECT, "merged"].map((to) => T("defect", "carry", [null], to, ["create_run"], ["review_run_request"])),
  T("defect", "report", ["unadjudicated", "dismissed"], "unadjudicated", REPORTS, ["review_report"], { note: "a dismissal does not answer a later report" }),
  T("defect", "report", ["adopted"], "adopted", REPORTS, ["review_report"]),
  T("defect", "report", ["fixed", "fix_rejected", "reopened", "resolved"], "reopened", REPORTS, ["review_report"], { note: "the fix did not hold" }),
  T("defect", "decide", DEFECT, "adopted", ["adjudicate", "apply_consensus"], ["review_adoption"]),
  T("defect", "decide", DEFECT, "dismissed", ["adjudicate", "apply_consensus"], ["review_refutation"]),
  T("defect", "land_fix", DEFECT, "fixed", ["adjudicate"], ["review_adoption", "review_fix_event"]),
  T("defect", "attest", ["fixed", "fix_rejected", "resolved"], "resolved", ATTESTS, ["review_fix_attested"]),
  T("defect", "attest", ["fixed", "fix_rejected", "resolved"], "fix_rejected", ATTESTS, ["review_fix_attested"]),
  T("defect", "attest", ["fix_rejected", "resolved"], "fixed", ATTESTS, [], { note: "with force: the same lane replaces its verdict of the cycle by one that is no verdict on the fix" }),
  T("defect", "own_fix", ["resolved", "fix_rejected"], "fixed", ["assign_task"], [], { note: "a propose task makes the lane the author of a fix, so its own attestation stops counting", suspect: "proposing a fix for a defect already attested; another lane attests it again" }),
  T("defect", "accept", ["fixed", "fix_rejected", "resolved"], "resolved", ["accept_fix"], ["review_operator_ruling"]),
  T("defect", "absorbed", DEFECT, "merged", MERGE, ["review_merge_target"]),
  ...DEFECT.map((to) => T("defect", "absorb", DEFECT, to, MERGE, ["review_merge_target"], { note: "the state of the two defects' events in one order; a report neither answered nor later than its fix can never be hidden" })),
  // ---- cycle
  T("review_cycle", "start", [null], "reviewing", ["create_run", "open_wave_gate"], ["review_run_request"]),
  T("review_cycle", "next", ["reviewing", "reviewed"], "reviewing", ["next_cycle", "open_wave_gate", "register_variant"], ["review_nothing_pending", "review_under_cap"]),
  // ---- gate: the outcome on record for the current cycle
  T("review_gate", "evaluate", STATES.review_gate.values, "OPEN", ["gate_status"], ["review_gate_clean"]),
  T("review_gate", "evaluate", STATES.review_gate.values, "HELD", ["gate_status"], ["review_gate_reasons"]),
  T("review_gate", "evaluate", STATES.review_gate.values, "N/A", ["gate_status"], [], { note: "advisory runs have no gate" }),
];

// ---------- observing a run ----------

// Every entity of a run and the state it is in: { "review_lane claude": "returned", "defect F-001": "fixed", ... }
export function statesOf(state) {
  const out = { "review_run ": state.status, "review_cycle ": cycleOf(state), "review_gate ": gateOf(state) };
  for (const [n, l] of Object.entries(state.lanes ?? {})) out[`review_lane ${n}`] = l.status;
  for (const f of state.findings ?? []) { out[`finding ${f.id}`] = findingOf(f); out[`defect ${f.id}`] = defectOf({ state, id: f.id }); }
  return out;
}

// What changes by itself when a cycle opens or a lane moves: derived, no edge of its own.
const FOLLOWS = { review_cycle: () => true, review_gate: (to) => to === "unevaluated" };

// The changes between two states of a run that no path of edges of `tool` explains -> [{ entity, id, from, to, tool }]
export function unlistedChanges(before, after, tool) {
  const a = before ? statesOf(before) : {};
  const b = statesOf(after);
  const out = [];
  for (const [key, to] of Object.entries(b)) {
    const from = a[key] ?? null;
    if (from === to) continue;
    const [entity, id] = key.split(" ");
    if (FOLLOWS[entity]?.(to)) continue;
    const edges = TRANSITIONS.filter((t) => t.entity === entity && t.tools.includes(tool));
    const seen = new Set([from]);
    for (const x of seen) for (const t of edges) if (t.from.includes(x)) seen.add(t.to);
    if (!seen.has(to)) out.push({ entity, id, from, to, tool });
  }
  return out;
}
