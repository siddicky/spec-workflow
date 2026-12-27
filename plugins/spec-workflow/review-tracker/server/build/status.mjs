// What to do next; tool: impl_status.
import * as Orb from "../orbstack.mjs";
import fs from "node:fs";
import * as RE from "../repro-container.mjs";
import path from "node:path";
import * as GM from "../gate-model.mjs";
import * as OR from "../orchestration.mjs";
import * as RT from "../ready-time.mjs";
import { holdPolicyFields, holdPolicyOf } from "../hold-policy.mjs";
import * as REX from "../rex.mjs";
import { checkRepo, holdTimeoutHint, readRec, recAlive, reproCounts, taskFindings } from "./base.mjs";

export function installStatus(C) {
  const { tools, H } = C;
  // ---------- status / reset / close ----------

  // the processes of a lane, asked once per lane within a call (each ask is up to two `ps` runs)
  const laneProcs = (l) => {
    const seen = C.callScope?.procs.get(l);
    if (seen) return { ...seen };
    const procs = { lane_iter: recAlive(readRec(l.pid_file ?? "")), executor: recAlive(readRec(l.child_pid_file ?? "")) };
    C.callScope?.procs.set(l, procs);
    return { ...procs };
  };
  const resultExists = (l) => {
    try {
      return fs.statSync(path.join(l.out_dir, "result.json")).isFile();
    } catch {
      return false;
    }
  };

  // a result record_lane_iteration would refuse (unreadable/malformed, runner error, stale iter, missing head_sha,
  // or head failing ancestry validation): the lane must be reset/re-dispatched rather than stranded between
  // record_lane_iteration and reset_lane
  const resultUnusable = (s, l) => {
    let r;
    try {
      r = JSON.parse(fs.readFileSync(path.join(l.out_dir, "result.json"), "utf8"));
    } catch (err) {
      return `unreadable result.json (${err?.message ?? err})`.slice(0, 200);
    }
    const receipt = C.validateIterationReceipt(s, l, r);
    return receipt.ok ? null : receipt.reason.slice(0, 200);
  };

  function reportedStatus(l) {
    if (l.status !== "running") return l.status;
    if (resultExists(l)) return "finished_unrecorded";
    const procs = laneProcs(l);
    if (procs.lane_iter || procs.executor) return "running";
    const hasPidfile = fs.existsSync(l.pid_file ?? "");
    const age = Date.now() - Date.parse(l.assigned_at ?? 0);
    return !hasPidfile && age < 120000 ? "starting" : "interrupted";
  }

  // What to call next. While the run is open every state names at least one call the server accepts as written
  // (the exact route_wave arguments included): close_impl_run and route_wave decide with the same functions
  // (completeBlockers, emptyWave, routeCall), so a hint cannot offer what they refuse.
  function nextHints(s) {
    return C.withCallScope(() => {
      let hints = nextHintsOf(s);
      if (s.status !== "open") return hints;
      const openChanges = C.openContractChanges(s);
      if (openChanges.length) {
        hints = hints.filter((h) => !C.CONTRACT_CHANGE_DROPS.test(h));
        const blocked = openChanges.filter((c) => c.status === "blocked");
        const held = openChanges.filter((c) => c.status === "held");
        const changeHints = [
          ...blocked.map((c) => C.contractChangeRefusal(s, c)),
          ...held.map((c) => `approve_contract_change ${JSON.stringify({ run_id: s.run_id, change_id: c.id })} (${c.kind} ${C.contractChangeTarget(c)}: operator decision)`),
        ];
        hints = [...changeHints, ...hints];
      }
      const line = C.contractBlocker(s);
      if (!line) return hints;
      const rejudge = C.contractStatuses(s)
        .filter((o) => o.verify === "review" && (o.status === "stale" || o.needs_rejudge))
        .map((o) => `review obligation ${o.id} ${o.needs_rejudge ? "needs a review" : "is stale"}: route a new task for ${o.acceptance_criterion} to re-judge it; a re-judge lane with no change is closed as accepted, not on base`);
      return [...hints, `${line} (they clear when a merge at the current integration head passes their checks)`, ...rejudge];
    });
  }
  function nextHintsOf(s) {
    const w = C.curWave(s);
    const out = [];
    if (s.status !== "open") return [];
    if (s.capture_status?.status === "degraded") out.push(`retry_experiment_capture ${JSON.stringify({ run_id: s.run_id })}`);
    if (C.openRemoteHolds(s).length) return C.openRemoteHolds(s).map((h) => `resolve_remote_hold ${JSON.stringify({ run_id: s.run_id, incident_id: h.id, resolution: "external_movement", evidence: "<attribution evidence>" })}`);
    // the review run of the gate, when this wave has one: a lane out there is recorded before the merge is retried or gated again
    const gate = w?.merge && s.gate_run_id ? (() => { try { return H.loadRun(s.gate_run_id); } catch { return null; } })() : null;
    const lanesOut = w?.gate_cycle && C.gateLanesOut(gate) ? [`next_action ${JSON.stringify({ run_id: s.gate_run_id })} (record the gate lanes still out first)`] : null;
    // what keeps a new cycle from opening: a reviewer still out, also one of an earlier wave's cycle, or a returned finding not yet reconciled
    const gateBusy = gate?.status === "open" && C.gateBusy(gate) ? [`next_action ${JSON.stringify({ run_id: s.gate_run_id })} (the gate run opens no new cycle before this: ${C.gateBusy(gate)})`] : null;
    if (w?.verification_retry && lanesOut) return lanesOut;
    if (w?.verification_retry) return [`retry_wave_verification ${JSON.stringify({ run_id: s.run_id })} (same revision, independent verification budget)`];
    if (s.abort_reason) return [`close_impl_run outcome=aborted (${s.abort_reason})`];
    const verifyHint = (ew) => `${C.mergeOnlyCall(s)} opens a verification wave: no task is open and ${ew.verify}, so its merge runs Verification, the merge checks and the acceptance checks of done and resolved tasks, and its gate is recorded like any wave's`;
    // no open task can start although some are open: only a dependency nothing will ever deliver does that
    const noStart = () => {
      const stuck = C.openTasks(s).map((t) => `${t.id} waits on ${C.blockersOf(s, t).map((b) => `${b.task_id} (${b.status})`).join(", ") || "nothing"}`);
      const t = C.openTasks(s).find((x) => x.status !== "active");
      return `resolve_task ${JSON.stringify({ run_id: s.run_id, task_id: t?.id ?? "<task>", resolution: "waived", reason: "<why>" })} (or superseded_by a task that can start), or route_wave with an authorized repair proposal: no open task can start (${stuck.slice(0, 6).join("; ")})`;
    };
    if (!w) {
      if (!C.openTasks(s).length) return [verifyHint(C.emptyWave(s))];
      const rc = C.routeCall(s);
      return [rc ? `${rc} — route_wave with the plan's task ids (tasks with no depends_on start first)` : noStart()];
    }
    for (const id of w.task_ids) {
      const t = C.taskOf(s, id);
      const l = s.lanes.filter((x) => x.task_id === id && x.wave === w.n).pop();
      if (!l && (t.status === "done" || t.status === "skipped")) continue; // resolved before it got a lane
      if (!l) out.push(`assign_lane_iteration ${id}`);
      else if (l.status === "checking") out.push(`assign_lane_iteration ${id}`);
      else if (l.status === "held") out.push(`answer_plan_hold ${l.id} (operator decision${holdTimeoutHint(s)}: ${l.plan_hold?.reason ?? "plan hold"})`);
      else if (l.status === "attesting") {
        // an attestation left from an earlier iteration (already recorded, or assigned on an older head) is not in
        // flight: record_lane_attest would refuse it as stale, so the call is a fresh assignment
        const cur = l.attest && !l.attest.stance && l.attest.snapshot === l.last_head_sha ? l.attest : null;
        const issue = C.divergentLaneIssue(s, l, { checkAttest: Boolean(cur) });
        out.push(
          issue?.kind === "ancestry"
            ? `reset_lane ${l.id} (fix the cause before re-assigning: ${issue.reason})`
            : issue?.kind === "stale_facts"
              ? `reset_lane ${l.id} then assign_lane_iteration ${t.id}`
              : issue?.kind === "stale_attest"
                ? `assign_lane_attest ${l.id} (re-assign: pending attestation used wave base instead of merge-base)`
                : cur?.needs_reattest || cur?.missing_plan_line
                  ? `assign_lane_attest ${l.id} (re-attest: ${[...(cur.needs_reattest ? [`flag(s) ${cur.needs_reattest.join(", ")} unanswered`] : []), ...(cur.missing_plan_line ? ["no PLAN line"] : [])].join("; ")})`
                  : cur
                    ? `record_lane_attest ${l.id} (after the attester finishes)`
                    : `assign_lane_attest ${l.id}`,
        );
      }
      else if (l.status === "returned" && l.retired_by === "reset_lane (stale_facts)" && t.status === "returned") out.push(`assign_lane_iteration ${id}`);
      else if (l.status === "returned" && l.retired_by === "reset_lane (ancestry)" && t.status === "returned") out.push(`assign_lane_iteration ${id} (fix the cause first: resolve branch ancestry before re-assigning)`);
      else if (l.status === "interrupted") out.push(resultExists(l) && !resultUnusable(s, l) ? `record_lane_iteration ${l.id}` : `assign_lane_iteration ${t.id}`);
      else if (l.status === "running") {
        const rs = reportedStatus(l);
        const unusable = rs === "finished_unrecorded" ? resultUnusable(s, l) : null;
        out.push(
          rs === "finished_unrecorded"
            ? unusable
              ? `reset_lane ${l.id} then assign_lane_iteration ${t.id} (the iteration failed in the runner: ${unusable})`
              : `record_lane_iteration ${l.id}`
            : rs === "interrupted"
              ? `reset_lane ${l.id} then assign_lane_iteration ${t.id}`
              : `wait for ${l.id} (its iteration is running: record_lane_iteration ${l.id} once lane-iter exits; reset_lane ${l.id} interrupts it)`,
        );
      }
    }
    if (out.length) return out;
    if (w.merge?.check_contract_version === 1 && w.gate && C.completeBlockers(s).some((r) => /receipt is stale|environment changed/.test(r)) && !C.retriesSpent(w) && !w.merge.deterministic_failure) return [`retry_wave_verification ${JSON.stringify({ run_id: s.run_id })}`];
    if (!w.merge) {
      const staleMerge = C.mergeable(s)
        .map((l) => ({ l, issue: C.divergentLaneIssue(s, l, { checkAttest: !l.accepted && Boolean(l.attest) }) }))
        .filter(({ issue }) => Boolean(issue));
      if (staleMerge.length) {
        return staleMerge.map(({ l, issue }) =>
          issue.kind === "ancestry"
            ? `reset_lane ${l.id} (fix the cause before re-assigning: ${issue.reason})`
            : l.wave === w.n
              ? `reset_lane ${l.id} then assign_lane_iteration ${l.task_id}`
              : `reset_lane ${l.id} (re-run ${l.task_id} in a new wave: ${issue.reason})`,
        );
      }
    }
    if (!w.merge_assigned) {
      const accepted = C.mergeable(s).filter((l) => l.accepted);
      const why = [...(w.route?.merge_only ? ["merge-only wave: no lanes to run"] : []), ...(accepted.length ? [`lands ${C.laneList(accepted)}, ${C.acceptedLanding(accepted)}`] : [])];
      return [why.length ? `assign_wave_merge (${why.join("; ")})` : "assign_wave_merge"];
    }
    if (!w.merge) {
      // a lane of the assignment that is no longer done (its task was resolved, or it was reset): the record refuses it
      const gone = C.assignedNotDone(s, w);
      if (gone.length) return [`assign_wave_merge again (its assignment includes ${gone.map((l) => `${l.id}, now ${l.status}`).join("; ")}), run its command, then record_wave_merge`];
      // a wave-merge run that failed as a whole left a result record_wave_merge refuses: assigning again is the way on
      let failed = null;
      try {
        failed = JSON.parse(fs.readFileSync(w.merge_assigned.result_path, "utf8")).error ?? null;
      } catch {}
      return [failed ? `assign_wave_merge again (the last wave-merge run failed: ${String(failed).slice(0, 200)}; fix the cause first), run its command, then record_wave_merge` : "run the wave-merge command (if not already run), then record_wave_merge"];
    }
    const noReview = w.gate_scope?.scope === "none";
    if (!w.gate_cycle && !noReview) return gateBusy ?? ["open_wave_gate"];
    const outdated = !w.gate || w.gate.status === "HELD" ? C.gateOutdated(s, w, gate) ?? (gate?.status === "closed" ? "the gate run was closed on its own" : null) : null;
    if (outdated && (!w.gate || !C.openTasks(s).length)) return gateBusy ?? [`open_wave_gate (${outdated})`];
    if (!w.gate) return [noReview ? `record_wave_gate (nothing to review: ${w.gate_scope.why}; no gate lanes to run)` : "land carried_findings, run the gate review lanes, gate_status, record_wave_gate"];
    const blockers = C.completeBlockers(s);
    const retry = C.mergeable(s);
    // a done branch still waiting to merge is retried before the close is offered (the close itself does not ask)
    if (!blockers.length && !retry.length) return ["close_impl_run outcome=complete"];
    if (s.wave >= s.wave_cap) return ["close_impl_run outcome=wave_cap"];
    const ew = C.emptyWave(s);
    const rc = C.routeCall(s);
    const late = C.unverifiedWhy(s);
    const routeHint = rc
      ? `${rc} — route_wave with returned/merge/verification/gate tasks and the pending plan tasks (and any new proposals); repair tasks go first, a task waits until its depends_on have landed (done and merged, or resolved)${late ? `; its merge also verifies the run (${late})` : ""}`
      : null;
    // a branch that failed to merge without a conflict has no task to route: name the call that retries it
    if (retry.length) {
      const accepted = retry.filter((l) => l.accepted);
      const failed = retry.filter((l) => !l.accepted);
      const why = [
        ...(accepted.length ? [`lands ${C.laneList(accepted)} (${C.acceptedLanding(accepted)})`] : []),
        ...(failed.length ? [`retries ${C.laneList(failed)} (failed to merge without a conflict: fix the cause from the last wave merge's errors first)`] : []),
      ].join(" and ");
      return [
        `${C.mergeOnlyCall(s)} opens a merge-only wave whose merge ${why}${ew?.verify ? `; no task is open, so it also verifies the resolved tasks (${ew.verify})` : `; routing ready tasks instead also ${failed.length ? "retries" : "lands"} it in their wave merge`}`,
        ...(routeHint ? [routeHint] : []),
      ];
    }
    // every task resolved or done, but something changed after the latest merge: only a wave without lanes can verify that
    if (ew?.verify) return [verifyHint(ew)];
    if (routeHint) return [routeHint];
    if (C.openTasks(s).length) return [noStart()];
    // nothing to route and nothing to verify, yet not complete: say what holds the run and the call that moves it
    const mergeClean = w.merge.all_checks_passed && !(w.merge.deferred_merge_checks ?? []).length && !w.merge.conflicts.length && !(w.merge.errors ?? []).length;
    return [
      ...(w.gate.status !== "OPEN"
        ? [`record_wave_gate {"run_id":"${s.run_id}"} again once the wave ${w.n} gate can open: it is ${w.gate.status}${(w.gate.reasons ?? []).length ? ` (${w.gate.reasons.slice(0, 3).join("; ")})` : ""} and no task is open, so settle it on the gate run first${s.gate_run_id ? ` (next_action {"run_id":"${s.gate_run_id}"}: adjudicate, attest, finish its lanes)` : ""}`]
        : []),
      ...(!mergeClean || w.gate.status === "OPEN" ? [`route_wave with a proposal backed by failed_check, covers_findings, or an attended operator_decision: ${blockers[0] ?? "the run cannot complete"}, and no task is open to fix it`] : []),
    ];
  }

  // next[] of a paused run: the unpause call first, then only what a paused run still accepts (a record, a reset, a wait,
  // the close): the assign_* tools, route_wave, retry_wave_verification and open_wave_gate refuse until it is unpaused
  function nextWithPause(s) {
    const hints = nextHints(s);
    if (!s.pause || s.status !== "open") return hints;
    return [
      `unpause_impl_run ${JSON.stringify({ run_id: s.run_id })} — the run is paused since ${s.pause.since} by ${s.pause.by || "?"}${s.pause.reason ? `: ${s.pause.reason}` : ""}; assign_* tools and route_wave refuse until it is unpaused`,
      ...OR.pausedHints(hints),
    ];
  }

  function guideManualRuntimeChecks(s, actions) {
    const manual = s.runtime?.manual_checks ?? {};
    if (!Object.keys(manual).length) return actions;
    for (const action of actions) {
      try {
        let claims;
        let target;
        let laneId;
        if (action.tool === "record_lane_iteration") {
          const lane = C.laneOf(s, action.args.lane_id);
          const task = C.taskOf(s, lane.task_id);
          const result = C.readJson(path.join(lane.out_dir, "result.json"), "iteration result");
          if (!result.all_passed || !result.checks.every(C.checkOk)) continue;
          claims = C.withoutFinalManual(s, C.laneRuntimeClaims(s, task, result.checks));
          laneId = lane.id;
          target = C.implRuntimeTarget(s, laneId, result.head_sha);
        } else if (action.tool === "record_wave_merge" && !C.activeMergeJob(s.run_id)) {
          const wave = C.curWave(s);
          const result = C.readJson(wave.merge_assigned.result_path, "wave-merge result");
          const proof = C.mergeRuntimeProof(s, wave, result);
          if (!proof.passing) continue;
          claims = proof.claims;
          const head = C.multi(s) ? Object.fromEntries(C.repoIds(s).map((id) => [id, result.repos[id].head_sha])) : result.head_sha;
          target = C.implRuntimeTarget(s, null, head);
        } else continue;
        const pending = [...new Set(C.needsReceipt(s, claims))].filter((claim) => Object.hasOwn(manual, claim));
        if (!pending.length) continue;
        const { missing } = C.runtimeReceiptSet(s, target, pending);
        if (!missing.length) continue;
        action.mechanical = false;
        action.runtime_evidence = missing.map((claim) => {
          const { phase, prerequisites, ...definition } = manual[claim];
          return {
            target: target.key,
            deployment: { tool: "start_deployment", args: { run_id: s.run_id, ...(laneId ? { lane_id: laneId } : {}) } },
            before: {
              tool: "run_claim_check",
              args: { ...definition, run_id: s.run_id, claim, verdict: "verified" },
              needs: "Use the deployment_id for this exact target.",
            },
          };
        });
      } catch {
        // Status is read-only guidance. The record call still validates the artifact and target.
      }
    }
    return actions;
  }

  tools.impl_status = {
    description:
      "Read-only board of an implementation run: tasks (with depends_on, finding_ids, any resolution: {kind, by_task, reason, handed: what the task held when it was closed and where that went, held_by: the task, run or waived holding it now} and, for a task closed in favour of another, resolved_to {task_id, status, state}: that holder), unverified (what changed after the latest recorded merge was assigned: tasks resolved, regression checks added; `complete` is refused until a merge has run with it), completion_blockers (every reason close_impl_run outcome=complete would refuse now, in order: its refusal names the first; [] once the run is closed), run_checks (acceptance checks of tasks resolved on_base: every merge runs them), waived_checks, lanes (with process liveness), waves (merge_only marks a wave without lanes, verify says why it verifies; gate.no_review marks a gate recorded without a review), and next[] hints. While the run is open next[] always names a call the server accepts as written; `record_lane_attest L-n (after the attester finishes)` only while a review assigned on the lane's current head is unrecorded. Also: routing hints start with the exact call (route_wave {run_id, candidates: [the tasks that can start now]}); while a done branch waits to merge after failing without a conflict, or no task is open and the run is unverified, next[0] is the exact route_wave call with candidates []; close_impl_run outcome=complete is offered exactly when it would be accepted; when nothing can be routed or verified and the run is not complete it names what holds it (a HELD gate to settle and record again, a merge that needs a proposal). A lane in 'running' is reported 'interrupted' only when both its lane-iter group and its executor's detached group are gone (start-time checked against pid reuse) and no result.json exists; 'starting' covers the first two minutes after assignment. Orchestration fields: replan [{task, streak, findings: [{lane, iter, verdict, reviewed_sha, summary, output_file}], instruction}] lists the open tasks whose reviews in a row that found defects (PARTIAL or NOT-FIXED since the last FIXED, across lanes) reached replan_after (default 2; 0 = off); tasks[].review {streak, max_streak, replan?, findings: [{id: '<lane>#<iter>', verdict, status: fixed|still_broken|not_checked|no_answer|latest}], standing: [ids not fixed]} says which earlier findings still stand (the attester's PRIOR lines decide); ready_time {source, total_wall_minutes, worker_minutes, ready_minutes: {orchestrator, paused, decision}, other_minutes, open, longest[3]}; pause {since, reason, by} | null (pause_impl_run / unpause_impl_run; while paused next[] leads with the unpause call and the assign_* tools refuse); unattended (set_unattended); next_actions [{tool, args, mechanical, why}], one per next[] hint that names a call (a bare wait has none): mechanical true = no judgement needed, false = a decision or model work (a gate, a replan, a proposal, a remote hold, a pause, the close). Facts for a dispatcher (bin/dispatch.mjs): output_dir, plan_path, repo (null for a workspace run), lanes[].attest {output_file, assigned_at, command}, lanes[].launch {command, assigned_at} (the iteration assigned last while the lane runs), waves[].merge_assigned {out_dir, result_path, assigned_at, command}: a command is there so a dispatcher can launch a worker that a headless decider session assigned and did not start.",
    schema: { type: "object", required: ["run_id"], properties: { run_id: { type: "string" } } },
    run(params) { return C.withCallScope(() => implStatus(params)); },
  };
  function implStatus(params) {
      const s = C.loadImpl(params.run_id);
      const open = s.status === "open";
      // the replan signal (tasks with enough reviews in a row that found defects) and what the dispatcher may do next
      const replan = open ? OR.replanAll(s, C.laneDirOf(s)) : [];
      const next = nextWithPause(s);
      const boards = new Map(s.tasks.map((t) => [t.id, OR.reviewBoard(s, t, C.laneDirOf(s))]));
      let eligibleKnownIssues;
      if (open && s.gate_run_id) {
        try { const gate = H.loadRun(s.gate_run_id); eligibleKnownIssues = GM.defectViews(gate).filter(C.knownIssueEligible(s, gate)).map((view) => view.id); }
        catch { /* an unreadable gate cannot supply eligibility guidance */ }
      }
      return {
        run_id: s.run_id,
        status: s.status,
        outcome: s.outcome,
        abort_reason: s.abort_reason ?? null,
        unattended: s.unattended === true,
        ...(s.auto !== undefined ? { auto: s.auto } : {}),
        ...(s.monotonic_gate === true ? { monotonic_gate: true } : {}),
        plan_adherence: s.plan_adherence === true,
        ...holdPolicyFields(holdPolicyOf(s), s.hold_timeout_sec),
        ...(s.hold_policy_note ? { hold_policy_note: s.hold_policy_note } : {}),
        ...(s.plan_hold_known_issues?.length ? { plan_hold_known_issues: s.plan_hold_known_issues } : {}),
        visual_provider: s.visual_provider ?? null,
        visual_model: s.visual_model ?? null,
        ...(s.unattended_note ? { unattended_note: s.unattended_note } : {}),
        repro_container: s.repro_container ?? { on: false, service: null, reason: "existing build" },
        open_risks: RE.openRisks(s),
        ...(eligibleKnownIssues ? { eligible_known_issue_findings: eligibleKnownIssues } : {}),
        routing: { ...C.routingView(s), summary: C.routingSummaryOf(s) },
        // where this run keeps its lane, wave and gate output (a dispatcher keeps its lock, log and stop file there)
        revision: s.revision ?? 0,
        output_dir: C.od(s),
        // what a headless decider session needs to find the run: the plan, and the repo (a workspace run has workspace and repos below)
        plan_path: s.plan_path ?? null,
        repo: C.multi(s) ? null : C.repoPath(s),
        pause: s.pause ?? null,
        executor_settings: C.executorSettingsOf(s),
        executor_changes: s.executor_changes ?? [],
        ...(s.proposal_gate ? { proposal_gate: s.proposal_gate } : {}),
        deferred_known_issues: s.deferred_known_issues ?? [],
        replan_after: OR.replanAfterOf(s),
        replan,
        ready_time: RT.readyBrief(s, { now: H.nowIso() }),
        wave: s.wave,
        wave_cap: s.wave_cap,
        lane_iter_cap: s.lane_iter_cap,
        executor_timeout_sec: s.executor_timeout_sec ?? 1800,
        integration_branch: C.multi(s) ? null : s.integration_branch,
        integration_head: C.multi(s) ? null : C.integrationHeadOrNull(s),
        ...(C.multi(s) ? { workspace: s.workspace, repos: Object.fromEntries(C.repoIds(s).map((id) => [id, { path: C.repoPath(s, id), integration_branch: C.repoOf(s, id).integration_branch, integration_head: C.integrationHeadOrNull(s, id) }])) } : {}),
        gate_run_id: s.gate_run_id,
        ...C.rulesView(s),
        contract: s.contract ? { spec_path: s.contract.spec_path, sha256: s.contract.sha256 } : null,
        ...(s.contract_warning ? { contract_warning: s.contract_warning } : {}),
        contract_obligations: C.contractStatuses(s),
        assumptions: C.contractAssumptionStatuses(s),
        contract_changes: s.contract_changes ?? [],
        // every Verification bullet and its disposition (an old run lists none; its skipped bullets stay in skipped_verification)
        verification_obligations: C.verificationDispositions(s),
        ...(s.skipped_verification?.length ? { skipped_verification: s.skipped_verification } : {}),
        ...(s.runtime ? { runtime_claims: C.needsReceipt(s, [...Orb.runtimeClaims(s.acs, [...s.acs, ...s.verification]), ...(s.manual_verification ?? [])]), runtime_verification: Object.fromEntries(s.verification.map(({ cmd }) => [Orb.commandClaim(cmd), cmd])), runtime_manual_checks: s.runtime.manual_checks ?? {}, runtime_evidence: C.curWave(s)?.merge?.runtime_evidence ?? {} } : {}),
        test_edit_review: C.testEditReview(),
        plan_defects: s.plan_defects ?? [],
        // what changed after the latest recorded merge was assigned: `complete` is refused until a merge has run with it
        unverified: C.unverified(s).map((c) => c.what),
        completion_blockers: open ? C.completeBlockers(s) : [],
        run_checks: (s.run_checks ?? []).map((c) => ({ ac: c.ac ?? null, cmd: c.cmd, from: c.from ?? null })),
        waived_checks: (s.waived_checks ?? []).map((c) => ({ ac: c.ac ?? null, cmd: c.cmd, from: c.from ?? null, by: c.by ?? null })),
        tasks: s.tasks.map((t) => ({
          id: t.id,
          title: t.title,
          status: t.status,
          source: t.source,
          ...(C.multi(s) ? { repo: t.repo ?? null } : {}),
          depends_on: t.depends_on ?? [],
          attest_only: t.attest_only,
          last_branch: t.last_branch ?? null,
          ...(taskFindings(t).length ? { finding_ids: taskFindings(t) } : {}),
          ...(t.resolution ? { resolution: t.resolution } : {}),
          ...(C.resolvedTo(s, t) ? { resolved_to: C.resolvedTo(s, t) } : {}),
          ...(t.review_rule ? { review_rule: t.review_rule, review_discoveries: t.review_discoveries ?? [] } : {}),
          ...(t.proposal?.operator_decision ? { operator_decision: t.proposal.operator_decision } : {}),
          ...(t.protected_edits?.length ? { protected_edits: t.protected_edits } : {}),
          ...(t.repros?.some((r) => r.retirement) ? { retired_repros: t.repros.filter((r) => r.retirement).map(({ id, retirement }) => ({ id, retirement })) } : {}),
          ...(reproCounts(t) ? { repros: reproCounts(t) } : {}),
          // reviews in a row that found defects, and which earlier findings still stand (a later review's PRIOR line decides)
          ...(boards.get(t.id) ? { review: boards.get(t.id) } : {}),
        })),
        lanes: s.lanes.map((l) => ({
          id: l.id,
          task_id: l.task_id,
          wave: l.wave,
          ...(C.multi(s) ? { repo: l.repo ?? null } : {}),
          status: l.status,
          reported_status: reportedStatus(l),
          executor: l.executor,
          ...(l.executor_pinned ? { executor_pinned: l.executor_pinned } : {}),
          iterations: l.iterations,
          current_iter: l.current_iter,
          ...(l.attempts?.at(-1)?.execution ? { execution: l.attempts.at(-1).execution } : {}),
          ...(l.attempts?.at(-1)?.verification ? { verification: l.attempts.at(-1).verification } : {}),
          operator_notes: l.operator_notes ?? [],
          executor_timeout_sec: l.executor_timeout_sec ?? s.executor_timeout_sec ?? 1800,
          executor_timeout_reason: l.executor_timeout_reason ?? null,
          executor_timed_out: l.facts?.executor_timed_out ?? false,
          branch: l.branch,
          merged: l.merged,
          procs: l.status === "running" ? laneProcs(l) : null,
          // the command of the iteration assigned last, while it runs: a dispatcher launches one a decider session left unlaunched
          launch: l.status === "running" && (l.launch_spec || l.launch_command) ? { command: C.launchCommand(s, l.launch_spec ?? l.launch_command), assigned_at: l.assigned_at ?? null } : null,
          // a pending rerun_lane_checks: its checks-only command, then record_lane_iteration
          ...(l.checks_rerun?.pending ? { checks_rerun: { n: l.checks_rerun.n, head_sha: l.checks_rerun.head_sha, reason: l.checks_rerun.reason, command: C.launchCommand(s, l.checks_rerun.launch_spec) } } : {}),
          // output_file and assigned_at: where an attester that is still running writes, for a dispatcher that waits on it (command: to launch it)
          attest: l.attest ? { lane: l.attest.lane, stance: l.attest.stance, output_file: l.attest.output_file ?? null, assigned_at: l.attest.assigned_at ?? null, command: l.attest.command ?? null, ...(l.attest.rex || REX.readRexSidecar(l.attest.output_file) ? { rex: l.attest.rex || REX.readRexSidecar(l.attest.output_file) } : {}) } : null,
          // the executor's live session in Rex: the running iteration's block, else the last recorded one
          ...(() => { const rx = (l.status === "running" && l.out_dir && REX.readRexSidecar(path.join(l.out_dir, "executor.out"))) || l.rex; return rx ? { rex: rx } : {}; })(),
        })),
        waves: s.waves.map((w) => ({
          n: w.n,
          picked: w.task_ids,
          merge_only: w.route?.merge_only === true,
          lanes: w.lanes,
          merge: w.merge ? { head_sha: w.merge.head_sha, merged: w.merge.merged, conflicts: w.merge.conflicts.length, all_checks_passed: w.merge.all_checks_passed,
            ...(s.proposal_gate ? { failed_approved_checks: (w.merge.failed_approved_checks ?? []).map(({ claim, cmd }) =>
              ({ claim, ...(C.multi(s) ? { repo: checkRepo(cmd) } : {}) })) } : {}),
          } : null,
          // the assigned merge's output dir (merge.pid lives there) and result file: a worker that is still running writes them
          ...(w.merge_assigned ? { merge_assigned: { out_dir: w.merge_assigned.out_dir, result_path: w.merge_assigned.result_path, assigned_at: w.merge_assigned.assigned_at, command: C.launchCommand(s, w.merge_assigned.launch_spec ?? w.merge_assigned.command) } } : {}),
          ...(w.route?.verify ? { verify: w.route.verify } : {}),
          gate: w.gate
            ? { cycle: w.gate.cycle, status: w.gate.status, ...(w.gate.discretionary?.length ? { discretionary: w.gate.discretionary } : {}), ...(w.gate.no_review ? { no_review: true } : {}) }
            : w.gate_cycle
              ? { cycle: w.gate_cycle, status: "open" }
              : w.gate_scope?.scope === "none"
                ? { cycle: null, status: "open", no_review: true }
                : null,
        })),
        ...(C.activeMergeJob(s.run_id) ? { merge_recording: C.activeMergeJob(s.run_id) } : {}),
        next,
        // the same steps as {tool, args, mechanical, why} for a dispatcher: mechanical means no judgement is needed (assign or
        // record a lane iteration or attest, route_wave with candidates, assign or record a wave merge). A hint that only
        // waits for a running worker has no entry
        next_actions: open ? guideManualRuntimeChecks(s, OR.nextActions(s.run_id, next, { replanTasks: new Set(replan.map((r) => r.task)), paused: Boolean(s.pause) })) : [],
      };
  }

  Object.assign(C, {
    resultExists, resultUnusable, nextHints, nextWithPause,
  });
}
