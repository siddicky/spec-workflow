// Every edge of the table refuses when one piece of its evidence is taken away. FACTS is a state and the facts of a call in
// which every edge holds; WITHOUT[id] takes one piece away and nothing else the edge's other tests read decides the result.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as TABLE from "../machine/table.mjs";
import { MachineError, create, fire, registerMachine } from "../machine/machine.mjs";

registerMachine(TABLE);
const HEAD = "a".repeat(40);

// { obj, ctx } per call: tests change them freely. `status` puts a stored state on the object.
function facts(edge, from) {
  const lane = { id: "L-1", task_id: "T-1", wave: 1, branch: "b1", iterations: 1, current_iter: 1, last_head_sha: HEAD, executor: "codex", merged: false,
    attest: { lane: "claude", snapshot: HEAD, stance: "FIXED" } };
  const repair = { id: "T-9", status: "active", conflict_branch: "b1" };
  const task = { id: "T-1", status: "active", repros: [{ id: "R-1", status: "verified", passed: { head_sha: HEAD } }] };
  const wave = { n: 1, lanes: [], task_ids: ["T-1"], merge: null, gate: null };
  const s = { status: "open", revision: 3, wave: 1, wave_cap: 5, lane_iter_cap: 4, pause: null, tasks: [task, repair], lanes: [], waves: [], contract_changes: [], remote_incidents: [], runtime: {} };
  const decision = { reason: "because", decision_ref: "chat", expected_revision: 3 };
  const repro = { id: "R-1", status: from, reviewed_sha: HEAD, retirement: { decision_ref: "resolve_task accepted" } };
  const ctx = {
    s, task, lane, decision, by: { id: "T-2", status: "done" }, kind: "landed_by", group: [task, repair],
    qualified: "sha", plan_sha256: "sha", picked: [{}], executor: "/bin/x", r: { iter: 1, wave: 1, head_sha: HEAD, committed: false, merged: [{ branch: "b1" }], already: [{ branch: "b1" }] },
    failing: [], changed: [], blocked: [{}], claims: ["c"], receipts: { c: "e" }, closes: "fixed", hold: { reason: "deviates", would: "done" }, rule: 2, reason: "because",
    row: { head_sha: HEAD, result_sha256: "x" }, tip: HEAD, result_sha256: "x", covers: ["F-1"], findings: ["F-1"], fixed: [{ adopted: true, live: true }], attestation: { stance: "PARTIAL" },
    issue: { reason: "stale" }, usable: false, off_head: [], worker_alive: false, assignment: { attempt_id: "m" }, attempt: { merge: { all_checks_passed: false } }, due: "failed", gate: null,
    outdated: null, gs: { cycle: 1, status: "open" }, expected: 1, nothing_to_review: true, verdict: edge.event === "recorded_held" ? "HELD" : "OPEN", blockers: [], incidents: [{ legacy_abort_reason: "refs" }],
    attribution: "a teammate", conflicting: [], refs: { was: "a", now: "b" }, restored: "snap", block: { file: "t", cmd: "c" },
    outcome: { verified_on_host: "verified", rejected_on_host: "rejected", refuted: "refuted", unclassified: "unresolved" }[edge.event] ?? "confirmed",
    successor: { id: "R-2", status: "verified", verified_on: { sha: HEAD } }, change: { kind: "ac_changed" }, found: [], broken: [{}], hold_lane: "L-1",
  };
  if (edge.entity === "remote_incident") ctx.kind = "verification_restored";
  if (edge.event === "outdated") ctx.outdated = "another head";
  if (/capped|attested_open/.test(edge.event)) lane.attest.stance = "PARTIAL";
  if (/capped|at_iter_cap/.test(edge.event + edge.evidence)) lane.iterations = 4;
  if (edge.event === "closed_with_repair") s.lanes.push({ id: "L-1", task_id: "T-1", status: "superseded", branch: "b1" });
  if (edge.entity === "wave_merge") s.lanes.push({ id: "L-1", task_id: "T-1", wave: 1, status: "done" });
  if (edge.event === "retired_by_acceptance") lane.accepted = true;
  if (edge.event === "capped") s.wave = 5;
  wave.verification_attempts = [ctx.attempt];
  const obj = { run: s, task, lane, lane_landing: lane, repro, wave_merge: wave, wave_gate: wave, plan_hold: lane, pause: s, abort_flag: s,
    contract_change: { kind: "ac_changed", ac: "AC-1" }, remote_incident: { classification: "possible_publication" } }[edge.entity] ?? {};
  const field = TABLE.STATES[edge.entity].derive ? null : TABLE.STATES[edge.entity].field ?? "status";
  if (field) obj[field] = from;
  else put(edge.entity, obj, from);
  if (edge.entity === "wave_gate" && edge.event !== "dropped") wave.merge = { all_checks_passed: true, runtime_evidence: { c: "e" } };
  else if (edge.entity !== "wave_merge") ctx.wave = wave;
  if (edge.entity !== "lane" && edge.entity !== "lane_landing" && edge.entity !== "plan_hold" && edge.entity !== "task" && edge.entity !== "repro") delete ctx.lane;
  return { obj, ctx, wave, lane, task, s };
}
// the fields that carry a derived state
const PUT = {
  lane_landing: (o, v) => { o.merged = v === "merged"; },
  plan_hold: (o, v) => { if (v === "open") o.plan_hold = { reason: "deviates" }; else delete o.plan_hold; },
  wave_merge: (o, v) => { delete o.merge_assigned; o.merge = null; if (v !== "routed") o.merge_assigned = { attempt_id: "m" }; if (v === "merged") o.merge = {}; },
  wave_gate: (o, v) => {
    delete o.gate; delete o.gate_cycle; delete o.gate_scope;
    if (v === "no_review") o.gate_scope = { scope: "none" };
    if (["open", "OPEN", "HELD"].includes(v)) o.gate_cycle = 1;
    if (v === "OPEN" || v === "HELD") o.gate = { status: v };
  },
  pause: (o, v) => { o.pause = v === "paused" ? { reason: "x" } : null; },
  remote_incident: (o, v) => { o.classification = v === "recorded" ? "external_movement" : "possible_publication"; if (v === "resolved") o.resolution = {}; else delete o.resolution; },
  abort_flag: (o, v) => { if (v === "set") o.abort_reason = "x"; else delete o.abort_reason; },
};
const put = (entity, obj, v) => { assert.ok(PUT[entity], `no writer for ${entity}`); PUT[entity](obj, v); };

const drop = (key) => ({ ctx }) => { delete ctx[key]; };
const WITHOUT = {
  plan_qualified: ({ ctx }) => { ctx.qualified = "another plan"; },
  run_open: ({ s }) => { s.status = "closed"; },
  not_held_back: ({ s }) => { s.remote_incidents.push({ classification: "possible_publication" }); },
  no_open_contract_change: ({ s }) => { s.contract_changes.push({ status: "held" }); },
  previous_wave_gated: ({ s }) => { s.waves.push({ merge: {}, gate: null }); },
  under_wave_cap: ({ s }) => { s.wave = 6; },
  wave_has_work: ({ ctx }) => { ctx.picked = []; },
  task_picked_in_wave: ({ wave }) => { wave.task_ids = ["T-7"]; },
  under_iter_cap: ({ lane }) => { lane.iterations = 4; },
  executor_available: drop("executor"),
  iteration_receipt: ({ ctx }) => { ctx.r.iter = 2; },
  host_checks_passed: ({ ctx }) => { ctx.failing = [{}]; },
  container_claims_verified: drop("receipts"),
  repros_credited: ({ task }) => { task.repros[0].passed = null; task.repros[0].last_run = { head_sha: HEAD, passed: false }; },
  empty_diff: ({ ctx }) => { ctx.changed = ["src/a"]; },
  repro_not_startable: ({ ctx }) => { ctx.blocked = []; },
  at_iter_cap: ({ lane }) => { lane.iterations = 1; },
  attestation_on_head: ({ lane }) => { lane.attest.snapshot = "b".repeat(40); },
  other_vendor_attester: ({ lane }) => { lane.attest.lane = "codex-2"; },
  attestation_not_fixed: ({ lane }) => { lane.attest.stance = "FIXED"; },
  attestation_closes: ({ lane }) => { lane.attest.stance = "NOT-FIXED"; },
  plan_deviation: ({ ctx }) => { ctx.hold.reason = null; },
  hold_answer: ({ ctx }) => { ctx.decision.decision_ref = ""; },
  hold_would_close: ({ ctx }) => { ctx.hold.would = "checking"; },
  hold_fails_closed: ({ ctx }) => { ctx.rule = 3; },
  operator_reason: ({ ctx }) => { ctx.reason = "  "; },
  accepted_iteration: ({ ctx }) => { ctx.tip = "c".repeat(40); },
  receiver_holds_all: ({ ctx }) => { ctx.by.status = "pending"; },
  no_lane_in_flight: ({ s }) => { s.lanes.push({ task_id: "T-1", status: "attesting" }); },
  bundle_covers_owner: ({ ctx }) => { ctx.findings = ["F-1", "F-2"]; },
  gate_fixed_on_head: ({ ctx }) => { ctx.fixed.push({ adopted: true, live: false }); },
  gate_contradicts_fix: ({ ctx }) => { ctx.attestation.stance = "FIXED"; },
  repair_closed: ({ ctx }) => { ctx.group = [ctx.group[0]]; },
  branch_never_merged: ({ lane }) => { lane.merged = true; },
  repair_carries_branch: ({ s }) => { s.tasks.pop(); },
  stale_lane_evidence: ({ ctx }) => { ctx.issue = null; },
  no_usable_result: ({ ctx }) => { ctx.usable = true; },
  wave_lanes_terminal: ({ wave, s }) => { wave.lanes = ["L-5"]; s.lanes.push({ id: "L-5", status: "checking" }); },
  merging_heads_recorded: ({ ctx }) => { ctx.off_head = [{}]; },
  merge_receipt: ({ ctx }) => { ctx.r.wave = 2; },
  same_assignment: ({ ctx }) => { ctx.assignment = { attempt_id: "older" }; },
  merge_landed_branch: ({ ctx }) => { ctx.r.merged = []; ctx.r.already = []; },
  retry_budget: ({ wave }) => { wave.verification_attempts.unshift({ merge: { all_checks_passed: false } }, { merge: { all_checks_passed: false } }); },
  retry_due: ({ ctx }) => { ctx.due = null; },
  no_retry_due: ({ wave }) => { wave.verification_retry = true; },
  earlier_worker_stopped: ({ ctx }) => { ctx.worker_alive = true; },
  gate_outdated: ({ ctx }) => { ctx.outdated = null; },
  gate_judges_merged_head: ({ ctx }) => { ctx.outdated = "another head"; },
  gate_reviews_idle: ({ ctx }) => { ctx.gate = { lanes: { codex: { status: "assigned" } } }; },
  gate_cycle_matches: drop("gs"),
  nothing_to_review: ({ ctx }) => { ctx.nothing_to_review = false; },
  no_gate_run: ({ s }) => { s.gate_run_id = "g"; },
  gate_verdict_open: ({ ctx }) => { ctx.verdict = "HELD"; },
  gate_verdict_held: ({ ctx }) => { ctx.verdict = "OPEN"; },
  merge_receipts_current: ({ ctx }) => { ctx.receipts = null; },
  completion_unblocked: ({ ctx }) => { ctx.blockers = ["an open task"]; },
  wave_cap_reached: ({ s }) => { s.wave = 2; },
  legacy_remote_abort: ({ ctx }) => { ctx.incidents = []; },
  attribution_evidence: ({ ctx }) => { ctx.attribution = ""; },
  no_conflicting_build: ({ ctx }) => { ctx.conflicting = ["r2"]; },
  remote_refs_moved: ({ ctx }) => { ctx.refs = { was: "a", now: "a" }; },
  remote_restored: drop("restored"),
  repro_block_valid: ({ ctx }) => { ctx.block.problem = "no command"; },
  repro_fails_before_fix: ({ ctx }) => { ctx.outcome = "unresolved"; },
  repro_refuted: ({ ctx }) => { ctx.outcome = "confirmed"; },
  repro_unclassified: ({ ctx }) => { ctx.outcome = "confirmed"; },
  decision_on_revision: ({ ctx }) => { ctx.decision.expected_revision = 2; },
  successor_same_defect: ({ ctx }) => { ctx.successor.verified_on.sha = "d".repeat(40); },
  lane_acceptance: ({ lane }) => { lane.accepted = false; },
  acceptance_undone: ({ obj }) => { obj.retirement = { decision_ref: "chat" }; },
  spec_differs: drop("change"),
  spec_matches_again: ({ ctx, obj }) => { ctx.found = [{ kind: obj.kind, ac: obj.ac }]; },
  operator_approval: ({ ctx }) => { ctx.decision.auto = true; },
  binding_broken: ({ ctx }) => { ctx.broken = []; },
  hold_pause_moot: ({ ctx }) => { ctx.hold_lane = null; },
};

const states = (edge) => edge.from;
const take = (edge, from, fact) => {
  const { obj, ctx } = fact;
  if (from === null) return create(edge.entity, edge.event, { ...ctx, to: edge.to });
  return fire(edge.entity, obj, edge.event, { ...ctx, to: edge.to, write() { put(edge.entity, obj, edge.to === "same" ? from : edge.to); } });
};

test("every evidence id is a test fire() runs, and has a way to take it away here", () => {
  for (const [id, e] of Object.entries(TABLE.EVIDENCE)) assert.equal(typeof e.test, "function", id);
  assert.deepEqual(Object.keys(WITHOUT).sort(), Object.keys(TABLE.EVIDENCE).sort());
  const used = new Set(TABLE.TRANSITIONS.flatMap((t) => t.evidence));
  assert.deepEqual(Object.keys(TABLE.EVIDENCE).filter((id) => !used.has(id)), []);
});

test("every edge is taken with its evidence and refuses without any one piece of it", () => {
  let pairs = 0;
  for (const edge of TABLE.TRANSITIONS) for (const from of states(edge)) {
    assert.doesNotThrow(() => take(edge, from, facts(edge, from)), undefined, `${edge.id} from ${from}`);
    for (const id of edge.evidence) {
      const f = facts(edge, from);
      WITHOUT[id](f);
      const before = JSON.stringify(f.obj);
      assert.throws(() => take(edge, from, f), (e) => e instanceof MachineError && edge.evidence.includes(e.evidence) && TABLE.EVIDENCE[id].test(from === null ? null : f.obj, f.ctx) === false, `${edge.id} from ${from} without ${id}`);
      assert.equal(JSON.stringify(f.obj), before, `${edge.id}: refused, yet changed`);
      pairs++;
    }
  }
  assert.ok(pairs > 200, String(pairs));
});

test("a fact the call did not pass counts as missing", () => {
  // what these read is on the object itself, so there is nothing to pass
  const own = ["branch_never_merged", "no_retry_due", "acceptance_undone", "attestation_on_head", "other_vendor_attester", "attestation_not_fixed", "attestation_closes", "wave_cap_reached"];
  for (const edge of TABLE.TRANSITIONS) for (const from of states(edge)) for (const id of edge.evidence)
    if (!own.includes(id)) assert.equal(TABLE.EVIDENCE[id].test(from === null ? null : facts(edge, from).obj, {}), false, `${edge.id}: ${id}`);
});
