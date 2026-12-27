// The state machine of an implementation run as data: every state an entity can be in, every edge the tracker takes, the
// tools that cause it and the evidence it needs. server/impl.mjs changes state only through fire() (machine.mjs) on these
// rows; the model, the checker and the replay read them too. Browser-safe: no imports.
//
// A transition: { id, entity, event, from, to, tools, evidence, guard?, note?, suspect?, unchecked? }
//   from       exact states the code takes the edge from; null is "does not exist yet" (a create edge)
//   tools      every tool that can cause it; LOAD = any tool, while loading a tracker written by an older server
//   evidence   ids of EVIDENCE: what must be on record, and where the code checks it today
//   guard      what decides between this edge and its siblings (plain words)
//   suspect    the code permits the edge from (some of) these states, but it looks wrong; kept so a live build does not break
//   unchecked  evidence the edge should need and no code checks today
//   rules      evidence it deliberately leaves to another call (RULES)

export const LOAD = "(load)";

const ALL_LANE = ["running", "checking", "attesting", "held", "interrupted", "done", "returned", "superseded"];
// tools that compare the plan's contract with the spec file (syncContractDrift)
const DRIFT = ["create_impl_run", "route_wave", "assign_wave_merge", "retry_wave_verification", "close_impl_run"];
const HOLD_POLICY_TOOLS = ["record_lane_attest", "set_hold_policy"];

// ---------- states ----------

const waveMergeOf = (w) => (w.merge ? "merged" : w.merge_assigned ? "assigned" : "routed");
const waveGateOf = (w) => (w.gate ? w.gate.status : w.gate_scope?.scope === "none" ? "no_review" : w.gate_cycle ? "open" : null) ?? "none";

export const STATES = {
  // the outcome of a closed run is run.outcome: complete | wave_cap | aborted (null while open)
  run: { values: ["open", "closed"], initial: "open", terminal: ["closed"] },
  task: { values: ["pending", "active", "returned", "done", "skipped"], initial: "pending", terminal: ["done", "skipped"] },
  lane: { values: ALL_LANE, initial: "interrupted", terminal: ["done", "returned", "superseded"] },
  // lane.merged: whether a done lane's branch is on the integration branch
  lane_landing: { values: ["unmerged", "merged"], initial: "unmerged", terminal: ["merged"], derive: (l) => (l.merged === true ? "merged" : "unmerged") },
  // lane.plan_hold: present exactly while the lane is held
  plan_hold: { values: ["none", "open"], initial: "none", terminal: [], derive: (l) => (l.plan_hold ? "open" : "none") },
  // the current wave: its merge (merge_assigned, merge) and its gate (gate_scope, gate_cycle, gate)
  wave_merge: { values: ["routed", "assigned", "merged"], initial: "routed", terminal: ["merged"], derive: waveMergeOf },
  wave_gate: { values: ["none", "open", "no_review", "OPEN", "HELD"], initial: "none", terminal: ["OPEN", "HELD"], derive: waveGateOf },
  repro: { values: ["proposed", "verified", "rejected", "unresolved", "retired", "superseded"], initial: "proposed", terminal: ["rejected", "retired", "superseded"] },
  contract_change: { values: ["blocked", "held", "permitted", "restored", "approved"], initial: null, terminal: ["permitted", "restored", "approved"] },
  pause: { values: ["running", "paused"], initial: "running", terminal: [], derive: (s) => (s.pause ? "paused" : "running") },
  // one entry of run.remote_incidents: `held` stops every new assignment (openRemoteHolds), `recorded` never did
  remote_incident: { values: ["held", "recorded", "resolved"], initial: null, terminal: ["recorded", "resolved"], derive: (r) => (r.resolution ? "resolved" : r.classification === "external_movement" ? "recorded" : "held") },
  // run.abort_reason: no code sets it any more; only a tracker of an older server carries it
  abort_flag: { values: ["clear", "set"], initial: "clear", terminal: [], derive: (s) => (s.abort_reason ? "set" : "clear") },
  // the review run a build owns (run.gate_run_id). The review table lists its whole life; this is the one edge a build takes
  gate_run: { values: ["open", "closed"], initial: "open", terminal: ["closed"] },
  // record_wave_merge's in-process job (never saved)
  merge_job: { values: ["running", "done", "error"], initial: "running", terminal: ["done", "error"] },
};

// ---------- evidence ----------
// meaning: what must be true; code: the function of the server that checks it today; test(obj, ctx): what fire
// checks again from the object and the facts the call passes.

const attestOf = (o, ctx) => (ctx.lane ?? o)?.attest;

// Each test reads the object and the facts its call passes to fire(); a fact that was not passed counts as missing, so an edge
// taken without its evidence throws. The guards named in `code` refuse first, in the user's words.
const text = (v) => typeof v === "string" && v.trim().length > 0;
const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const sameJson = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const vendorOf = (lane) => String(lane ?? "").split("-")[0];
export const EVIDENCE = {
  plan_qualified: { meaning: "the plan parses, lints and passes the build preflight, and its bytes are the ones checked", code: "checkBuild", test: (_, { qualified, plan_sha256 }) => text(plan_sha256) && qualified === plan_sha256 },
  run_open: { meaning: "the run is open", code: "H.requireOpen", test: (_, { s }) => s?.status === "open" },
  not_held_back: { meaning: "no unresolved remote incident, no abort reason, not paused", code: "noAbort, noPause", test: (_, { s }) => Boolean(s) && !s.pause && !s.abort_reason && (s.remote_incidents ?? []).every((r) => r.resolution || r.classification === "external_movement") },
  no_open_contract_change: { meaning: "no contract change is blocked or held", code: "requireNoOpenContractChanges", test: (_, { s }) => Boolean(s) && (s.contract_changes ?? []).every((c) => c.status !== "blocked" && c.status !== "held") },
  previous_wave_gated: { meaning: "the previous wave has its merge and its gate recorded", code: "tools.route_wave", test: (_, { s }) => { const w = s?.waves?.at(-1); return Boolean(s) && (!w || Boolean(w.merge && w.gate)); } },
  under_wave_cap: { meaning: "run.wave < run.wave_cap", code: "tools.route_wave", test: (_, { s }) => s?.wave <= s?.wave_cap },
  wave_has_work: { meaning: "a ready candidate was picked, or (no candidates) a done branch waits to merge or the run is unverified with no open task", code: "selectWave, emptyWave", test: (_, { picked, retry, verify }) => picked?.length > 0 || retry?.length > 0 || Boolean(verify) },
  task_picked_in_wave: { meaning: "the current wave picked the task and is not merged", code: "tools.assign_lane_iteration", test: (o, { wave, task }) => Boolean(wave) && !wave.merge && wave.task_ids.includes((task ?? o).id) },
  under_iter_cap: { meaning: "lane.iterations < run.lane_iter_cap", code: "tools.assign_lane_iteration", test: (o, { s }) => o.iterations < s?.lane_iter_cap },
  executor_available: { meaning: "a companion of the lane's executor (or the test command) exists", code: "tools.assign_lane_iteration", test: (_, { executor }) => Boolean(executor) },
  iteration_receipt: { meaning: "result.json is of this lane's current iteration and attempt, names a head, and that head descends from the wave base", code: "validateIterationReceipt", test: (o, { r, lane = o }) => Boolean(r) && r.iter === lane.current_iter && text(r.head_sha) && r.head_sha === lane.last_head_sha },
  host_checks_passed: { meaning: "every check of the iteration passed on the lane head, with no tamper stop, no dropped counterexample and no executor failure", code: "tools.record_lane_iteration", test: (_, { failing }) => failing?.length === 0 },
  container_claims_verified: { meaning: "on a runtime run, a verified receipt for every claim of the lane, on the lane head and in the approved environment", code: "laneRuntimeVerdict, requireRuntimeClaims", test: (_, { s, claims, receipts }) => Boolean(s) && (!s.runtime || claims?.length === 0 || (Boolean(claims) && isObject(receipts))) },
  repros_credited: { meaning: "every verified reproduction of the task passed on the lane head (in the container when the run judges them there); one handed over from another task meanwhile runs at the merge instead", code: "reproCredit, applyReproResults", test: (o, { s, task = o, lane = o }) => Boolean(s) && isObject(task) && (task.repros ?? []).filter((x) => x.status === "verified").every((x) => x.passed?.head_sha === lane.last_head_sha || (s.repro_container?.on ? Boolean(x.moved_from) : x.last_run?.head_sha !== lane.last_head_sha)) },
  empty_diff: { meaning: "nothing was committed and the lane's whole diff against the wave base is empty", code: "tools.record_lane_iteration", test: (_, { r, changed }) => r?.committed === false && changed?.length === 0 },
  repro_not_startable: { meaning: "a reproduction row could not start on the host", code: "tools.record_lane_iteration", test: (_, { blocked }) => blocked?.length > 0 },
  at_iter_cap: { meaning: "lane.iterations >= run.lane_iter_cap", code: "tools.record_lane_iteration, tools.record_lane_attest, applyPlanHoldAnswer", test: (o, { s, lane }) => (lane ?? o).iterations >= s?.lane_iter_cap },
  attestation_on_head: { meaning: "the recorded attestation was assigned on the lane's last head", code: "tools.record_lane_attest", test: (o, ctx) => { const a = attestOf(o, ctx); return text(a?.snapshot) && a.snapshot === (ctx.lane ?? o).last_head_sha; } },
  other_vendor_attester: { meaning: "the attester's vendor is not the executor's", code: "tools.assign_lane_attest, tools.record_lane_attest", test: (o, ctx) => { const a = attestOf(o, ctx); return text(a?.lane) && vendorOf(a.lane) !== vendorOf((ctx.lane ?? o).executor); } },
  attestation_not_fixed: { meaning: "the verdict is PARTIAL or NOT-FIXED and none of the closing rules applies", code: "tools.record_lane_attest", test: (o, ctx) => ["PARTIAL", "NOT-FIXED"].includes(attestOf(o, ctx)?.stance) },
  attestation_closes: { meaning: "the verdict is FIXED after the FLAG, reproduction and receipt checks; or a PARTIAL / NOT-FIXED one that names no requirement the lane fails (every reproduction filed as a note); or (monotonic gate, container-judged) a PARTIAL with nothing confirmed and every earlier finding answered FIXED", code: "tools.record_lane_attest (stance, notesOnly, unconfirmedPartial)", test: (o, ctx) => { const a = attestOf(o, ctx); return a?.stance === "FIXED" || (ctx.closes === "notes_only" && a?.repros?.filed?.length > 0 && !a.repros.stored?.length) || (ctx.closes === "unconfirmed_partial" && a?.stance === "PARTIAL"); } },
  plan_deviation: { meaning: "a PLAN: DEVIATES line, or no PLAN line on two attestations of one head", code: "tools.record_lane_attest (holdReason)", test: (_, { hold }) => text(hold?.reason) },
  hold_answer: { meaning: "the operator's answer with reason and decision_ref; or the timeout ran out under ask_timeout; or a rule of the saved hold_policy", code: "tools.answer_plan_hold, answerTimedOutHold, answerHoldByPolicy", test: (_, { decision }) => text(decision?.reason) && text(decision?.decision_ref) },
  hold_would_close: { meaning: "the verdict before the hold would have closed the task (plan_hold.would is done)", code: "applyPlanHoldAnswer", test: (_, { hold }) => hold?.would === "done" },
  hold_fails_closed: { meaning: "last iteration, the attester rated the deviation FAILS-CLOSED and nothing the tracker measured contradicts it (hold_policy rule 2)", code: "holdRuleFor, unsafeHold", test: (_, { rule }) => rule === 2 },
  operator_reason: { meaning: "a reason in words was given with the call", code: "H.requireString", test: (_, { reason }) => text(reason) },
  accepted_iteration: { meaning: "the lane's recorded result matches its sha256, its head is the branch tip, no acceptance check failed, no tamper stop, and (runtime run) its claims have verified receipts", code: "acceptTask", test: (o, { lane = o, row, tip, result_sha256 }) => text(tip) && tip === lane.last_head_sha && row?.head_sha === tip && text(result_sha256) && row.result_sha256 === result_sha256 },
  receiver_holds_all: { meaning: "the receiving task is done (landed_by) or not closed (superseded_by), is in the same repo and creates no dependency cycle", code: "tools.resolve_task, closeTask", test: (o, { by, kind }) => Boolean(by) && by !== o && (kind === "landed_by" ? by.status === "done" : by.status !== "skipped") },
  no_lane_in_flight: { meaning: "the task has no running, checking, attesting or held lane", code: "tools.resolve_task, coversCheck, acceptTask", test: (o, { s }) => Boolean(s) && !s.lanes.some((l) => l.task_id === o.id && ["running", "checking", "attesting", "held"].includes(l.status)) },
  bundle_covers_owner: { meaning: "the proposal's covers_findings names every finding the open gate-finding task holds", code: "coversCheck", test: (_, { covers, findings }) => findings?.length > 0 && findings.every((id) => covers?.includes(id)) },
  gate_fixed_on_head: { meaning: "every finding of the task is ADOPTED and has a live FIXED attestation on this cycle's snapshot", code: "gateLiveFixed, tools.record_wave_gate", test: (_, { fixed }) => fixed?.length > 0 && fixed.every((f) => f.adopted && f.live) },
  gate_contradicts_fix: { meaning: "the gate lists the finding unresolved and holds a live PARTIAL / NOT-FIXED attestation or a report later than its fix", code: "tools.record_wave_gate", test: (_, { attestation, reported_again }) => ["PARTIAL", "NOT-FIXED"].includes(attestation?.stance) || Boolean(reported_again) },
  repair_closed: { meaning: "the merge-conflict task that repairs the done task's never-merged branch is being closed", code: "closeTask (group)", test: (o, { s, group }) => Boolean(s && group) && s.lanes.some((l) => l.task_id === o.id && l.status === "superseded" && group.some((g) => g !== o && g.conflict_branch === l.branch)) },
  branch_never_merged: { meaning: "the done lane's branch has not merged", code: "closeTask (retire), tools.reset_lane", test: (o) => o.merged !== true },
  repair_carries_branch: { meaning: "the merge found the branch already contained, and a merge-conflict task was made for it", code: "tools.record_wave_merge", test: (o, { s, r }) => Boolean(s) && s.tasks.some((x) => x.conflict_branch === o.branch) && Boolean(r?.already?.some((a) => a.branch === o.branch)) },
  stale_lane_evidence: { meaning: "the unmerged done lane's facts or attestation were taken against another merge base, or its head no longer descends from the wave base", code: "divergentLaneIssue", test: (_, { issue }) => text(issue?.reason) },
  no_usable_result: { meaning: "the current iteration has no result, or one record_lane_iteration would refuse", code: "resultUnusable", test: (_, { usable }) => usable === false },
  wave_lanes_terminal: { meaning: "every lane of the wave is done, returned or superseded and every picked task had a lane or was resolved", code: "tools.assign_wave_merge", test: (o, { s }) => Boolean(s) && s.lanes.filter((l) => o.lanes.includes(l.id)).every((l) => ["done", "returned", "superseded"].includes(l.status)) && o.task_ids.every((id) => s.lanes.some((l) => l.task_id === id && l.wave === o.n) || ["done", "skipped"].includes(s.tasks.find((x) => x.id === id)?.status)) },
  merging_heads_recorded: { meaning: "each branch to merge is still at its recorded (or operator-accepted) head and was judged against the right merge base", code: "tools.assign_wave_merge", test: (_, { off_head }) => off_head?.length === 0 },
  merge_receipt: { meaning: "the worker's result is of this wave, has a head per repo, and every assigned lane is still done", code: "tools.record_wave_merge (mergeAssignmentProblem)", test: (o, { r, wave = o }) => Boolean(r) && r.wave === wave.n && (text(r.head_sha) || (isObject(r.repos) && Object.values(r.repos).every((x) => text(x?.head_sha)))) },
  same_assignment: { meaning: "the wave still has the merge assignment the record started with", code: "tools.record_wave_merge", test: (o, { assignment }) => Boolean(assignment && o.merge_assigned) && (assignment.attempt_id ?? null) === (o.merge_assigned.attempt_id ?? null) },
  merge_landed_branch: { meaning: "the merge result lists the lane's branch as merged or already contained", code: "tools.record_wave_merge", test: (o, { r }) => [...(r?.merged ?? []), ...(r?.already ?? [])].some((m) => m.branch === o.branch) },
  retry_budget: { meaning: "fewer than two verification retries after a failure on this wave, the last one not deterministic; a passed merge whose receipts went stale spends none", code: "tools.retry_wave_verification", test: (o, { attempt }) => Boolean(attempt?.merge) && !attempt.merge.deterministic_failure && (attempt.merge.all_checks_passed === true || o.verification_attempts.filter((a) => a !== attempt && a.merge?.all_checks_passed !== true).length < 2) },
  retry_due: { meaning: "a verification retry is due: the merge failed a check, its receipts are stale (head or environment moved), or its container receipts no longer count", code: "tools.retry_wave_verification (retryDue)", test: (_, { due }) => text(due) },
  no_retry_due: { meaning: "the wave's failed checks are not waiting for a verification retry", code: "tools.open_wave_gate, tools.record_wave_gate", test: (o) => o.verification_retry !== true },
  earlier_worker_stopped: { meaning: "no merge worker of an earlier assignment is alive in this wave's out dir (merge.pid)", code: "tools.assign_wave_merge", test: (_, { worker_alive }) => worker_alive === false },
  gate_outdated: { meaning: "the cycle opened for this wave does not judge its merged head: the gate run moved to another cycle or snapshot, or something to review came up in a wave found to have nothing", code: "gateOutdated", test: (_, { outdated }) => text(outdated) },
  gate_judges_merged_head: { meaning: "the snapshot of the gate run's cycle is the head this wave's merge left, or (nothing to review) holds the same content", code: "gateOutdated, tools.record_wave_gate", test: (_, { outdated }) => outdated === null },
  gate_reviews_idle: { meaning: "no lane of the gate run is assigned", code: "tools.retry_wave_verification", test: (_, { gate }) => gate === null || (Boolean(gate) && Object.values(gate.lanes ?? {}).every((l) => l.status !== "assigned" && !l.aux_tasks?.length)) },
  gate_cycle_matches: { meaning: "the gate run is at the cycle this wave expects (and, when the gate is opened, open)", code: "tools.open_wave_gate, tools.record_wave_gate", test: (o, { gs, expected }) => Boolean(gs) && (o.gate_cycle ? gs.cycle === o.gate_cycle : o.gate_scope?.scope === "none" || (gs.status === "open" && gs.cycle >= expected)) },
  nothing_to_review: { meaning: "the wave landed nothing, no finding awaits its FIXED attestation and no discovery is pending", code: "tools.open_wave_gate", test: (_, { nothing_to_review }) => nothing_to_review === true },
  no_gate_run: { meaning: "no gate cycle has ever run on this build, so there is no finding", code: "tools.record_wave_gate", test: (_, { s }) => Boolean(s) && !s.gate_run_id },
  gate_verdict_open: { meaning: "computeGate of the gate run says OPEN", code: "H.computeGate", test: (_, { verdict }) => verdict === "OPEN" },
  gate_verdict_held: { meaning: "computeGate of the gate run says HELD", code: "H.computeGate", test: (_, { verdict }) => verdict === "HELD" },
  merge_receipts_current: { meaning: "on a runtime run whose merge passed, the merge's receipts still match the merged head", code: "tools.record_wave_gate", test: (o, { s, receipts }) => Boolean(s) && (!s.runtime || !o.merge.all_checks_passed || !Object.keys(o.merge.runtime_evidence ?? {}).length || isObject(receipts)) },
  completion_unblocked: { meaning: "completeBlockers is empty: merged and gated OPEN on the current head, no open task, no lane in flight, every obligation verified or waived", code: "completeBlockers", test: (_, { blockers }) => blockers?.length === 0 },
  wave_cap_reached: { meaning: "run.wave >= run.wave_cap and no lane is in flight", code: "tools.close_impl_run", test: (o) => o.wave >= o.wave_cap && !o.lanes.some((l) => ["running", "checking", "attesting", "held"].includes(l.status)) },
  legacy_remote_abort: { meaning: "the run was closed as aborted only because remote refs moved, by an older server", code: "tools.resume_remote_held_run", test: (_, { incidents }) => incidents?.length > 0 && incidents.every((r) => text(r.legacy_abort_reason)) },
  attribution_evidence: { meaning: "words that say who moved the remote refs (required, not verified)", code: "H.requireString", test: (_, { attribution }) => text(attribution) },
  no_conflicting_build: { meaning: "no other open build holds one of the run's repositories", code: "tools.resume_remote_held_run", test: (_, { conflicting }) => conflicting?.length === 0 },
  remote_refs_moved: { meaning: "the remote's refs differ from the last snapshot, or cannot be read", code: "observeRemoteRefs", test: (_, { refs }) => Boolean(refs) && (refs.now === null || refs.was !== refs.now) },
  remote_restored: { meaning: "for verification_restored: the remote is readable again and matches the snapshot from before", code: "tools.resolve_remote_hold", test: (_, { kind, restored }) => text(kind) && (kind !== "verification_restored" || Boolean(restored)) },
  repro_block_valid: { meaning: "a well-formed REPRO block: a new test file on a test path, a command that runs it, its citation holds", code: "storeRepros", test: (_, { block }) => Boolean(block) && !block.problem && text(block.file) && text(block.cmd) },
  repro_fails_before_fix: { meaning: "the reproduction failed as a test on the lane's start commit (host), or was confirmed on the reviewed head (container)", code: "applyReproResults, reproCredit", test: (_, { outcome }) => outcome === "verified" || outcome === "confirmed" },
  repro_refuted: { meaning: "the reproduction did not fail as a test where it had to", code: "applyReproResults, reproCredit", test: (_, { outcome }) => outcome === "rejected" || outcome === "refuted" },
  repro_unclassified: { meaning: "the container run neither confirmed nor refuted the reproduction, or its receipt does not count", code: "reproCredit", test: (_, { outcome }) => typeof outcome === "string" && !["confirmed", "refuted"].includes(outcome) },
  decision_on_revision: { meaning: "reason and decision_ref, on the revision the operator saw, with no worker on the task", code: "decisionTask", test: (_, { s, decision }) => text(decision?.reason) && text(decision?.decision_ref) && s?.revision === decision.expected_revision },
  successor_same_defect: { meaning: "the successor was verified on the same original source and its stored file matches its digest", code: "reproSuccessorProblem, tools.disposition_repro", test: (o, { successor }) => successor?.status === "verified" && successor.id !== o.id && text(o.reviewed_sha) && successor.verified_on?.sha === o.reviewed_sha },
  lane_acceptance: { meaning: "the operator accepted the lane while this reproduction had no passing evidence", code: "acceptTask", test: (_, { lane }) => lane?.accepted === true },
  acceptance_undone: { meaning: "the accepted lane is reset, and this reproduction was retired by that acceptance", code: "tools.reset_lane", test: (o) => o.retirement?.decision_ref === "resolve_task accepted" },
  spec_differs: { meaning: "the spec file's contract (or assumptions) differs from the stored snapshot, or cannot be read", code: "syncContractDrift", test: (_, { change }) => text(change?.kind) },
  spec_matches_again: { meaning: "the blocked difference is no longer in the spec file", code: "syncContractDrift", test: (o, { found }) => Array.isArray(found) && !found.some((d) => ["ac", "assumption", "clause", "kind", "before", "after"].every((k) => sameJson(d[k], o[k]))) },
  operator_approval: { meaning: "reason and decision_ref, never under auto", code: "tools.approve_contract_change", test: (_, { decision }) => text(decision?.reason) && text(decision?.decision_ref) && decision.auto !== true },
  binding_broken: { meaning: "a bound property file differs from the approved plan", code: "pauseOnBinding", test: (_, { broken }) => broken?.length > 0 },
  hold_pause_moot: { meaning: "the pause was taken for a plan hold the new hold_policy answers", code: "tools.set_hold_policy", test: (_, { hold_lane }) => text(hold_lane) },
};

// Evidence some edge should need and no code checks where the edge is taken (transition.unchecked names these ids).
export const UNCHECKED = {
  abort_reason_given: { meaning: "why the build was aborted; the reason is optional", at: "tools.close_impl_run" },
  operator_decision_ref: { meaning: "where the operator gave the ruling: accepted and waived take free text from any caller, attended or not", at: "tools.resolve_task" },
  receiver_landed: { meaning: "the task named by landed_by is done, but its branch may not have merged", at: "tools.resolve_task" },
  on_base_shown: { meaning: "for a task with neither a check nor a finding, nothing ever tests that its step is on the base", at: "tools.resolve_task, closeTask" },
  remote_attribution: { meaning: "external_movement and acknowledged_publication take the evidence text as it is", at: "tools.resolve_remote_hold" },
  binding_restored: { meaning: "the bound files match the plan again; the next record pauses again when they do not", at: "tools.unpause_impl_run" },
};

// Evidence an edge deliberately does not ask for, and what asks instead (transition.rules names these ids).
export const RULES = {
  merge_checks_at_close: { rule: "a wave can be gated OPEN although its merge failed a check or conflicted: the gate judges the code, and the failure is a repair task of a later wave. The close holds it: completeBlockers refuses complete until the latest merge passed everything", at: "completeBlockers, tools.close_impl_run" },
};

// ---------- transitions ----------

// `key` names the row when one event has several (the id is entity.key); the id is entity.event otherwise
const T = (entity, event, from, to, tools, evidence, { key = event, ...rest } = {}) => ({ id: `${entity}.${key}`, entity, event, from: Array.isArray(from) ? from : [from], to, tools, evidence, ...rest });
const ATTESTED = ["attestation_on_head", "other_vendor_attester"];
const CLOSED_BY_ATTEST = [...ATTESTED, "attestation_closes", "container_claims_verified", "repros_credited"];
const HANDS_OUT = ["run_open", "not_held_back"];
const ANSWERED_BY = ["answer_plan_hold", ...HOLD_POLICY_TOOLS];

export const TRANSITIONS = [
  // ----- run -----
  T("run", "created", null, "open", ["create_impl_run"], ["plan_qualified"]),
  T("run", "completed", "open", "closed", ["close_impl_run"], ["completion_unblocked"], { note: "outcome complete" }),
  T("run", "capped", "open", "closed", ["close_impl_run"], ["wave_cap_reached"], { note: "outcome wave_cap; open tasks are listed as unresolved. The latest wave may be unmerged or ungated" }),
  T("run", "aborted", "open", "closed", ["close_impl_run"], [], { note: "outcome aborted: always legal; kills running lanes first. A held lane stays held on the closed run", unchecked: ["abort_reason_given"] }),
  T("run", "recovered", "closed", "open", ["resume_remote_held_run"], ["legacy_remote_abort", "attribution_evidence", "no_conflicting_build"], { note: "the only reopen; outcome back to null" }),

  // ----- task -----
  T("task", "created", null, "pending", ["create_impl_run", "preflight_impl_run", "route_wave", "record_wave_merge", "record_wave_gate"], [], { note: "a plan step; a {new} proposal; a merge-conflict or failing-check repair; a gate finding (preflight parses the plan and saves nothing)" }),
  T("task", "assigned", ["pending", "returned", "active"], "active", ["assign_lane_iteration"], [...HANDS_OUT, "task_picked_in_wave", "executor_available"], { note: "from active: the next iteration of a live lane" }),
  T("task", "returned_by_iteration", "active", "returned", ["record_lane_iteration"], ["iteration_receipt"], { guard: "with lane.iteration_empty, iteration_repro_blocked or iteration_capped" }),
  T("task", "attested_done", "active", "done", ["record_lane_attest"], CLOSED_BY_ATTEST, { guard: "with lane.attested_done" }),
  T("task", "attested_capped", "active", "returned", ["record_lane_attest"], [...ATTESTED, "attestation_not_fixed", "at_iter_cap"], { guard: "with lane.attested_capped" }),
  T("task", "hold_returned", "active", "returned", ANSWERED_BY, ["hold_answer"], { guard: "with lane.hold_returned" }),
  T("task", "hold_closed", "active", "done", ANSWERED_BY, ["hold_answer", "hold_would_close"], { guard: "with lane.hold_closed" }),
  T("task", "hold_closed_by_rule", "active", "done", HOLD_POLICY_TOOLS, ["hold_answer", "hold_fails_closed"], { note: "hold_policy rule 2: done on a PARTIAL / NOT-FIXED verdict, its findings filed as known issues" }),
  T("task", "reset", "active", "returned", ["reset_lane"], [], { guard: "with lane.reset_idle" }),
  T("task", "unlanded", "done", "returned", ["reset_lane"], ["stale_lane_evidence"], { guard: "with lane.unlanded, when the task has no resolution or was accepted" }),
  T("task", "accepted", ["returned", "active"], "done", ["resolve_task"], ["operator_reason", "accepted_iteration", "no_lane_in_flight"], { note: "resolution accepted: the lane lands in the next merge", unchecked: ["operator_decision_ref"] }),
  T("task", "handed_over", ["pending", "returned", "active"], "skipped", ["resolve_task"], ["operator_reason", "receiver_holds_all", "no_lane_in_flight"], { guard: "resolution landed_by / superseded_by; from active only with an interrupted lane", unchecked: ["receiver_landed"] }),
  T("task", "claimed_on_base", ["pending", "returned", "active"], "skipped", ["resolve_task"], ["operator_reason", "no_lane_in_flight"], { guard: "resolution on_base; its checks become the run's and run at every merge", unchecked: ["on_base_shown"] }),
  T("task", "waived", ["pending", "returned", "active"], "skipped", ["resolve_task"], ["operator_reason", "no_lane_in_flight"], { guard: "resolution waived; its checks are dropped", unchecked: ["operator_decision_ref"] }),
  T("task", "bundled", ["pending", "returned"], "skipped", ["route_wave"], ["bundle_covers_owner", "no_lane_in_flight"], { note: "an open gate-finding task a covers_findings proposal takes over" }),
  T("task", "closed_with_repair", "done", "skipped", ["resolve_task", LOAD], ["repair_closed"], { note: "a done task whose branch never merged goes with the merge-conflict task that repaired it" }),
  T("task", "gate_landed", ["pending", "returned"], "done", ["record_wave_gate"], ["gate_fixed_on_head"], { note: "a gate-finding task fixed by another task's change; its checks run at the next merge (the run is unverified until then)" }),
  T("task", "gate_reopened", "done", "returned", ["record_wave_gate"], ["gate_contradicts_fix"]),
  T("task", "normalised", "skipped", "skipped", [LOAD], [], { note: "a tracker from before the hand-over model (run.handover unset): the closed task's obligations are handed over" }),

  // ----- lane -----
  T("lane", "created", null, "interrupted", ["assign_lane_iteration"], [...HANDS_OUT, "task_picked_in_wave"], { note: "placeholder: the same call dispatches it" }),
  T("lane", "dispatched", ["interrupted", "checking"], "running", ["assign_lane_iteration"], [...HANDS_OUT, "task_picked_in_wave", "under_iter_cap", "executor_available"]),
  T("lane", "iteration_passed", ["running", "interrupted"], "attesting", ["record_lane_iteration"], ["iteration_receipt", "host_checks_passed", "container_claims_verified", "repros_credited"], { note: "also at the iteration cap. From interrupted: a result written before the reset, or after a restart" }),
  T("lane", "iteration_failed", ["running", "interrupted"], "checking", ["record_lane_iteration"], ["iteration_receipt"], { guard: "a check failed and iterations are left" }),
  T("lane", "iteration_empty", ["running", "interrupted"], "returned", ["record_lane_iteration"], ["iteration_receipt", "empty_diff"], { guard: "every check passed, or the second empty diff in a row" }),
  T("lane", "iteration_repro_blocked", ["running", "interrupted"], "returned", ["record_lane_iteration"], ["iteration_receipt", "repro_not_startable"]),
  T("lane", "iteration_capped", ["running", "interrupted"], "returned", ["record_lane_iteration"], ["iteration_receipt", "at_iter_cap"], { guard: "a check failed at the cap" }),
  T("lane", "attested_done", "attesting", "done", ["record_lane_attest"], CLOSED_BY_ATTEST),
  T("lane", "attested_open", "attesting", "checking", ["record_lane_attest"], [...ATTESTED, "attestation_not_fixed"], { guard: "iterations are left" }),
  T("lane", "attested_capped", "attesting", "returned", ["record_lane_attest"], [...ATTESTED, "attestation_not_fixed", "at_iter_cap"]),
  T("lane", "attested_held", "attesting", "held", ["record_lane_attest"], [...ATTESTED, "plan_deviation"], { guard: "plan_adherence runs only; under a hold_policy that answers by itself the answer follows in the same call" }),
  T("lane", "hold_continued", "held", "checking", ANSWERED_BY, ["hold_answer"], { guard: "back_to_plan with iterations left, or accept_deviation where the verdict would have iterated" }),
  T("lane", "hold_returned", "held", "returned", ANSWERED_BY, ["hold_answer"], { guard: "return_task, back_to_plan at the cap, or accept_deviation where the verdict would have returned" }),
  T("lane", "hold_closed", "held", "done", ANSWERED_BY, ["hold_answer", "hold_would_close"]),
  T("lane", "hold_closed_by_rule", "held", "done", HOLD_POLICY_TOOLS, ["hold_answer", "hold_fails_closed"]),
  T("lane", "reset", ["running", "interrupted"], "interrupted", ["reset_lane"], ["no_usable_result"], { note: "its workers are killed; the iteration does not count. A lane or run that moved while they died refuses" }),
  T("lane", "reset_idle", ["checking", "attesting"], "returned", ["reset_lane"], []),
  T("lane", "unlanded", "done", "returned", ["reset_lane"], ["stale_lane_evidence", "branch_never_merged"], { note: "an assigned, unrecorded merge of the wave is dropped with it (wave_merge.unassigned)" }),
  T("lane", "accepted", ["returned", "interrupted", "done"], "done", ["resolve_task"], ["operator_reason", "accepted_iteration", "branch_never_merged"], { unchecked: ["operator_decision_ref"] }),
  T("lane", "retired_with_task", "interrupted", "returned", ["resolve_task"], ["operator_reason"]),
  T("lane", "retired_branch", "done", "superseded", ["resolve_task", "route_wave", LOAD], ["branch_never_merged"]),
  T("lane", "retired_branch", "superseded", "superseded", [LOAD], [], { key: "retired_branch_legacy", note: "a tracker from before the hand-over model" }),
  T("lane", "landed_by_repair", ["done", "returned", "interrupted"], "superseded", ["record_wave_merge"], ["merge_receipt", "repair_carries_branch"]),
  T("lane", "run_closed", ["running", "checking", "attesting"], "interrupted", ["close_impl_run"], []),

  // ----- lane_landing (lane.merged) -----
  T("lane_landing", "landed", ["unmerged", "merged"], "merged", ["record_wave_merge"], ["merge_receipt", "merge_landed_branch"], { note: "from merged: a retried merge can report the branch again" }),

  // ----- plan_hold (lane.plan_hold) -----
  T("plan_hold", "opened", "none", "open", ["record_lane_attest"], ["attestation_on_head"], { note: "with lane.attested_held; plan_hold.would is what the verdict alone would have done" }),
  T("plan_hold", "answered", "open", "none", ANSWERED_BY, ["hold_answer"], { note: "with one of lane.hold_*" }),

  // ----- wave_merge -----
  T("wave_merge", "routed", null, "routed", ["route_wave"], [...HANDS_OUT, "no_open_contract_change", "previous_wave_gated", "under_wave_cap", "wave_has_work"]),
  T("wave_merge", "assigned", ["routed", "assigned"], "assigned", ["assign_wave_merge", "retry_wave_verification"], [...HANDS_OUT, "no_open_contract_change", "wave_lanes_terminal", "merging_heads_recorded", "earlier_worker_stopped"], { note: "from assigned: the earlier assignment and its result are dropped" }),
  T("wave_merge", "unassigned", "assigned", "routed", ["reset_lane"], ["stale_lane_evidence"]),
  T("wave_merge", "recorded", "assigned", "merged", ["record_wave_merge"], ["merge_receipt", "same_assignment"], { note: "green or not: failing checks become repair tasks, or set wave.verification_retry" }),
  T("wave_merge", "retried", "merged", "routed", ["retry_wave_verification"], [...HANDS_OUT, "retry_due", "retry_budget", "gate_reviews_idle"], { note: "drops the wave's gate too (its wave_gate reads none again), then assigns in the same call; saved in between, so a refused assignment leaves the wave routed" }),

  // ----- wave_gate -----
  T("wave_gate", "unopened", null, "none", ["route_wave"], []),
  T("wave_gate", "opened", "none", "open", ["open_wave_gate"], [...HANDS_OUT, "no_retry_due", "gate_cycle_matches"]),
  T("wave_gate", "found_empty", "none", "no_review", ["open_wave_gate"], [...HANDS_OUT, "no_retry_due", "nothing_to_review"]),
  T("wave_gate", "recorded_open", ["open", "no_review", "OPEN", "HELD"], "OPEN", ["record_wave_gate"], ["run_open", "no_retry_due", "gate_cycle_matches", "gate_judges_merged_head", "gate_verdict_open", "merge_receipts_current"], { note: "recording again on the same cycle is legal: the gate run may have moved on", rules: ["merge_checks_at_close"] }),
  T("wave_gate", "recorded_held", ["open", "no_review", "OPEN", "HELD"], "HELD", ["record_wave_gate"], ["run_open", "no_retry_due", "gate_cycle_matches", "gate_judges_merged_head", "gate_verdict_held", "merge_receipts_current"]),
  T("wave_gate", "recorded_without_review", ["no_review", "OPEN"], "OPEN", ["record_wave_gate"], ["run_open", "no_retry_due", "no_gate_run", "nothing_to_review"], { rules: ["merge_checks_at_close"] }),
  T("wave_gate", "dropped", ["none", "open", "no_review", "OPEN", "HELD"], "none", ["retry_wave_verification"], ["retry_budget", "gate_reviews_idle"], { note: "with wave_merge.retried" }),

  T("wave_gate", "outdated", ["open", "no_review", "OPEN", "HELD"], "none", ["open_wave_gate"], [...HANDS_OUT, "gate_outdated"], { note: "the same call then opens a new cycle, or finds nothing to review" }),

  // ----- repro (task.repros[]) -----
  T("repro", "stored", null, "proposed", ["record_lane_attest"], ["repro_block_valid"], { guard: "a PARTIAL or NOT-FIXED verdict" }),
  T("repro", "verified_on_host", "proposed", "verified", ["record_lane_iteration"], ["iteration_receipt", "repro_fails_before_fix"], { note: "an outcome for a reproduction the runner was not handed is ignored, with an event" }),
  T("repro", "rejected_on_host", "proposed", "rejected", ["record_lane_iteration"], ["iteration_receipt", "repro_refuted"]),
  T("repro", "confirmed", "proposed", "verified", ["record_lane_attest"], ["repro_fails_before_fix"], { guard: "container-judged runs" }),
  T("repro", "refuted", "proposed", "rejected", ["record_lane_attest"], ["repro_refuted"], { guard: "container-judged runs" }),
  T("repro", "unclassified", "proposed", "unresolved", ["record_lane_attest"], ["repro_unclassified"], { guard: "container-judged runs", note: "no tool moves an unresolved reproduction on (disposition_repro takes proposed and verified ones only)" }),
  T("repro", "retired", ["proposed", "verified"], "retired", ["disposition_repro"], ["decision_on_revision"]),
  T("repro", "succeeded", ["proposed", "verified"], "superseded", ["disposition_repro"], ["decision_on_revision", "successor_same_defect"]),
  T("repro", "retired_by_acceptance", ["proposed", "verified"], "retired", ["resolve_task"], ["lane_acceptance"]),
  T("repro", "reinstated", "retired", "proposed", ["reset_lane"], ["acceptance_undone"], { key: "reinstated_proposed" }),
  T("repro", "reinstated", "retired", "verified", ["reset_lane"], ["acceptance_undone"], { key: "reinstated_verified" }),

  // ----- contract_change (run.contract_changes[]) -----
  T("contract_change", "found_blocking", null, "blocked", DRIFT, ["spec_differs"], { note: "a weakening, or a spec that cannot be read or parsed" }),
  T("contract_change", "found_needing_approval", null, "held", DRIFT, ["spec_differs"]),
  T("contract_change", "found_permitted", null, "permitted", DRIFT, ["spec_differs"], { note: "applied to the snapshot in the same call" }),
  T("contract_change", "restored", "blocked", "restored", DRIFT, ["spec_matches_again"], { note: "a held change is not restored when the spec goes back: it stays open until it is approved, and approving it applies a clause the spec no longer has" }),
  T("contract_change", "approved", "held", "approved", ["approve_contract_change"], ["operator_approval"]),

  // ----- pause (run.pause) -----
  T("pause", "paused", "running", "paused", ["pause_impl_run"], ["operator_reason"]),
  T("pause", "paused_by_binding", "running", "paused", ["record_lane_iteration", "record_wave_merge"], ["binding_broken"], { note: "by the harness, only on a run without the new rules (run.rules is not 2)" }),
  T("pause", "unpaused", "paused", "running", ["unpause_impl_run"], [], { unchecked: ["binding_restored"] }),
  T("pause", "unpaused_by_policy", "paused", "running", ["set_hold_policy"], ["hold_pause_moot"]),

  // ----- remote_incident (run.remote_incidents[]) -----
  T("remote_incident", "observed", null, "held", ["record_wave_merge"], ["remote_refs_moved"], { note: "a change that touches this run, or a remote that cannot be read" }),
  T("remote_incident", "observed_elsewhere", null, "recorded", ["record_wave_merge"], ["remote_refs_moved"], { note: "no ref, commit or local commit ties the change to this run" }),
  T("remote_incident", "imported", null, "held", [LOAD], [], { note: "from a legacy abort_reason" }),
  T("remote_incident", "resolved", ["held", "recorded"], "resolved", ["resolve_remote_hold", "resume_remote_held_run"], ["attribution_evidence", "remote_restored"], { guard: "remote_restored applies to verification_restored only", unchecked: ["remote_attribution"] }),

  // ----- abort_flag (run.abort_reason) -----
  T("abort_flag", "converted", "set", "clear", [LOAD], [], { note: "a remote-ref abort of an older server becomes a remote_incident; any other legacy abort_reason stays set and only close_impl_run aborted is left (no current code sets one)" }),

  // ----- gate_run -----
  T("gate_run", "reopened", "closed", "open", ["resume_remote_held_run"], ["legacy_remote_abort"], { note: "only when this build's own close closed it" }),
  T("gate_run", "reopened_for_build", "closed", "open", ["open_wave_gate"], ["run_open"], { note: "closed on its own while its build is open: the build could never gate a wave again" }),

  // ----- merge_job -----
  T("merge_job", "started", null, "running", ["record_wave_merge"], []),
  T("merge_job", "finished", "running", "done", ["record_wave_merge"], []),
  T("merge_job", "failed", "running", "error", ["record_wave_merge"], []),
];
