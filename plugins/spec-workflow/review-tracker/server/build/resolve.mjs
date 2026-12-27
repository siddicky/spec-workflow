// Closing a task without its own lane landing it; tool: resolve_task.
import fs from "node:fs";
import { fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";
import { LANE_ACTIVE, heldRefusal, hostReproSkipped, sha256, splitMergeChecks } from "./base.mjs";

export function installResolve(C) {
  const { tools, H } = C;
  const ACCEPTED = "accepted";
  const acceptedLane = (s, task) => {
    if (task.status === "returned") {
      const latest = s.lanes.findLast((l) => l.task_id === task.id) ?? null;
      return latest && task.last_branch === latest.branch ? latest : null;
    }
    if (task.status === "active") return s.lanes.findLast((l) => l.task_id === task.id && l.status === "interrupted") ?? null;
    return null;
  };
  const hostFailure = (c) => (c.non_run ? `ran no tests (${c.non_run})` : c.acceptance_valid === false ? c.acceptance_reason ?? "not accepted" : `exit ${c.exit}`);

  function acceptTask(s, task, reason) {
    if (task.status === "done" || task.status === "skipped") refuse("accept.already_closed", `${task.id} is already ${task.status}${task.resolution ? ` (${task.resolution.kind})` : ""}`);
    const busy = s.lanes.find((l) => l.task_id === task.id && ["running", "checking", "attesting"].includes(l.status));
    if (busy) refuse("accept.lane_in_flight", `${task.id} has lane ${busy.id} in flight (${busy.status}) — reset_lane ${busy.id} first, then resolve_task accepted`);
    const lane = acceptedLane(s, task);
    const row = lane?.history.findLast((h) => h.head_sha) ?? null;
    if (!lane || !row) refuse("accept.no_iteration", `${task.id} has no lane iteration to accept (accepted needs a returned task, or an active one whose lane is interrupted, with a recorded iteration)`);
    if (lane.status === "superseded" || lane.merged) refuse("accept.lane_landed", `${task.id}'s latest lane ${lane.id} ${lane.merged ? "already landed" : "was superseded"}, so accepting it would land nothing: route_wave ${task.id} for a new lane (or resolve_task it another way)`, [{ tool: "route_wave", args: { run_id: s.run_id, candidates: [task.id] } }]);
    if (row.head_sha !== lane.last_head_sha) refuse("accept.head_mismatch", `lane ${lane.id}: the recorded iteration's head ${row.head_sha} is not the lane's last head ${lane.last_head_sha}`);
    let result;
    try { result = JSON.parse(fs.readFileSync(row.result_path, "utf8")); }
    catch (err) { refuse("accept.result_unreadable", `lane ${lane.id}: the recorded result ${row.result_path} cannot be read (${err.message}); re-run the lane`); }
    if (sha256(JSON.stringify(result)) !== row.result_sha256) refuse("accept.result_changed", `lane ${lane.id}: ${row.result_path} does not match the recorded result_sha256 ${row.result_sha256}; re-run the lane`);
    const tip = C.git(C.repoPath(s, C.laneRepo(s, lane) ?? undefined), ["rev-parse", "--verify", "-q", `refs/heads/${lane.branch}^{commit}`], { allowFail: true });
    if (tip !== lane.last_head_sha) refuse("accept.branch_moved", `lane ${lane.id}: branch ${lane.branch} is at ${tip ?? "(missing)"}, not the recorded head ${lane.last_head_sha}; re-run the lane`);
    const checks = Array.isArray(result.checks) ? result.checks : [];
    const red = checks.find((c) => !c.repro && !C.checkOk(c));
    if (red) refuse("accept.check_failed", `lane ${lane.id}: the recorded iteration's check \`${red.cmd}\`${red.ac ? ` (${red.ac})` : ""} failed: ${hostFailure(red)}`);
    const tamper = (row.failing ?? []).find((f) => f.path);
    if (tamper) refuse("accept.tamper", `lane ${lane.id}: the recorded iteration changed ${tamper.path} (${tamper.reason ?? "tamper stop"})`);
    const staleDivergent = C.divergentLaneIssue(s, lane);
    if (staleDivergent) refuse("accept.stale_base", staleDivergent.reason);
    const reproIds = new Set((task.repros ?? []).map((r) => r.id));
    const containerFailed = new Set((row.container_failures ?? []).map((f) => f.claim));
    const foreign = [...containerFailed].find((claim) => !reproIds.has(claim));
    if (foreign) refuse("accept.container_failed", `lane ${lane.id}: the recorded iteration failed ${foreign} in the container`);
    const hostRedRepro = checks.find((c) => c.repro && !C.checkOk(c) && !hostReproSkipped(s, c));
    if (s.runtime && hostRedRepro)
      refuse("accept.repro_failed", `lane ${lane.id}: reproduction ${hostRedRepro.repro} failed on the host in the recorded iteration (${hostFailure(hostRedRepro)}), so its container checks never ran; re-run the lane`);
    const receiptOk = (claim) => {
      const id = row.runtime_evidence?.[claim];
      const receipt = id ? H.runtimeStore.evidence(s.run_id, id) : null;
      return receipt?.outcome === "verified" && receipt.claim === claim;
    };
    const kept = (rep) => {
      const host = checks.find((c) => c.repro === rep.id);
      return rep.status === "verified" && rep.passed?.lane === lane.id && rep.passed?.head_sha === lane.last_head_sha &&
        !!host && C.checkOk(host) && (s.repro_container?.on
          ? !C.reproCredit(s, task, rep, C.implRuntimeTarget(s, lane.id), "fix", C.fixAttempt(lane, row.iter))
          : !s.runtime || (receiptOk(rep.id) && !containerFailed.has(rep.id)));
    };
    const converting = (task.repros ?? []).filter((r) => ["proposed", "verified"].includes(r.status) && !kept(r));
    if (s.runtime) {
      const gone = new Set(converting.map((r) => r.id));
      const view = { ...task, repros: (task.repros ?? []).map((r) => (gone.has(r.id) ? { ...r, status: "retired" } : r)) };
      const unproven = C.needsReceipt(s, C.withoutFinalManual(s, C.laneRuntimeClaims(s, view, checks))).filter((claim) => !receiptOk(claim));
      if (unproven.length) refuse("accept.receipts_missing", `lane ${lane.id}: the recorded iteration holds no verified container receipt for ${unproven.join(", ")}; re-run the lane`);
    }

    const at = H.nowIso();
    const facts = { s, lane, reason, row, tip, result_sha256: sha256(JSON.stringify(result)) };
    fire("lane", lane, "accepted", facts);
    lane.accepted = true;
    lane.accepted_head = lane.last_head_sha;
    fire("task", task, "accepted", facts);
    const seq = C.stamp(s, { kind: "task_resolved", task: task.id, what: `${task.id} was accepted by the operator at ${lane.last_head_sha.slice(0, 10)}` });
    task.resolution = { kind: ACCEPTED, reason, at, seq, head_sha: lane.last_head_sha, lane: lane.id };
    task.history.push({ ts: at, wave: s.wave, ...task.resolution });
    C.addRegressionChecks(s, task, s.wave);
    const notes = [];
    for (const rep of converting) {
      rep.retirement = { prior_status: rep.status, reason: `accepted: ${reason}`, decision_ref: "resolve_task accepted", at };
      fire("repro", rep, "retired_by_acceptance", { lane });
      task.repro_notes ??= [];
      const id = `N-${1 + Math.max(0, ...task.repro_notes.map((n) => Number(String(n.id).slice(2)) || 0))}`;
      const entry = {
        id, from_repro: rep.id, from_lane: rep.from_lane, from_iter: rep.from_iter, by: rep.by, reviewed_sha: rep.reviewed_sha,
        behaviour: rep.behaviour, why: `open when the operator accepted ${task.id}: ${reason}`,
        ...(rep.file ? { file: rep.file } : {}), ...(rep.content_file ? { content_file: rep.content_file } : {}), filed_at: at,
      };
      task.repro_notes.push(entry);
      notes.push(entry);
    }
    C.note(task, s.wave, `accepted by the operator at ${lane.last_head_sha.slice(0, 10)} (lane ${lane.id}): ${reason}${notes.length ? `; filed as notes: ${notes.map((n) => `${n.from_repro} -> ${n.id}`).join(", ")}` : ""}`);
    H.pushEvent(s, `task ${task.id} accepted by the operator: lane ${lane.id} lands ${lane.last_head_sha.slice(0, 10)} in the next merge`);
    H.saveRun(s);
    return {
      task_id: task.id,
      status: task.status,
      resolution: task.resolution,
      lane_id: lane.id,
      kept_repros: (task.repros ?? []).filter((r) => r.status === "verified" && r.passed?.lane === lane.id).map((r) => r.id),
      filed: notes.map((n) => ({ id: n.id, from_repro: n.from_repro, why: n.why })),
      note: `${lane.id} (${lane.branch} at ${lane.last_head_sha.slice(0, 10)}) was accepted by the operator and lands in the next wave merge (impl_status next[] names the call)`,
    };
  }

  tools.resolve_task = {
    description:
      "Close a task without running (or finishing) a lane, handing everything it holds over in the same call: resolution landed_by (by_task, which must be done, delivered it), superseded_by (by_task, open or done, replaces it), on_base (the step was already on the base, e.g. after an 'empty diff' return) or waived (dropped on purpose). The task becomes 'skipped' and keeps only a record: resolution {kind, by_task, reason, at, seq, handed, held_by}. landed_by / superseded_by: by_task takes over the task's acceptance checks (they are its own from now on: its lane runs them, and every merge once it is done; one command is one check, and when by_task already holds the same command as a baseline-delta check the ordinary exit-zero check replaces it), its gate findings (by_task is their single owner), the ACs whose merge check waited on the task (it stays deferred while by_task is open) and its dependents (they depend on by_task now). by_task must not be closed itself (the refusal names the task that carries its work now). If by_task depended on the task, that dependency is dropped; if it waits on the task through other tasks, the call is refused naming the cycle (close those in favour of by_task first). on_base: the acceptance checks become the run's (every merge runs them and they must pass), each finding is unowned with a claim the next gate must attest, dependents are released. waived: the acceptance checks are dropped (listed in impl_status.waived_checks and the report), each finding is unowned (the gate makes a new task if it is still unresolved), dependents are released. A merge-conflict task also answers for a held-back branch: closing it retires that branch (never merged), and the done task the branch belonged to is closed with it in the same way (closed_with_it), so its checks, findings and dependents go where the repair's went. Every resolution counts as a change no merge has run with yet: `complete` is refused until the next merge (impl_status.unverified). Allowed on pending and returned tasks, and on an active task whose lane is 'interrupted' (that lane is retired as 'returned'). Refuses done/skipped tasks and an active task whose lane is running, between iterations ('checking') or awaiting attestation: reset_lane that lane first (a running lane becomes interrupted; a checking or attesting lane is returned to routing with its task), then resolve_task. Returns handed {to, checks, findings, acs, dependents, dropped_dependencies?, closed_with_it?, retired_branches?} and still_deferred_merge_checks. accepted (the operator's ruling, no by_task): the task's last recorded lane iteration lands as it is. Eligible: a returned task (its lane is its latest lane, whose branch must be task.last_branch) or an active task whose lane is 'interrupted'; everything is read from that lane's latest iteration row with a head_sha. Refused, with nothing written, when reason is empty or only spaces; the task has no such lane or the lane has no recorded iteration ('no lane iteration'); a lane of the task is running, checking or attesting (reset_lane it first); the row's head is not the lane's last head; the row's result.json does not hash to its result_sha256; the lane branch has moved from that head; a check of the row that is not a reproduction did not pass (an exit 0 that ran no tests, or a property pin VIOLATED, is a failure); the row has a tamper stop or a container failure for a claim that is not a reproduction of the task; or, on a run with runtime, a reproduction failed on the host in the row (its container checks never ran) or a claim of the row (an AC, a pin, a kept reproduction, the task-level claim) has no verified receipt in the row's runtime_evidence. On success the lane is done with accepted: true and accepted_head, the task is done with resolution {kind: accepted, reason, at, seq, head_sha, lane} (also appended to task.history), its regression checks are added; a reproduction that passed on that head on the host (and, with runtime, has a verified receipt and no container failure there) stays verified and becomes a merge check when the lane merges; every other open reproduction is retired (retirement.reason 'accepted: <reason>') and filed as a note {id, from_repro, why: 'open when the operator accepted <task>: <reason>'}. Dependents route once the branch merges. Returns {task_id, status, resolution, lane_id, kept_repros, filed, note}.",
    schema: {
      type: "object",
      required: ["run_id", "task_id", "resolution", "reason"],
      properties: {
        run_id: { type: "string" },
        task_id: { type: "string" },
        resolution: { type: "string", enum: [...C.RESOLUTIONS, ACCEPTED] },
        by_task: { type: "string", description: "required for landed_by (a done task) and superseded_by (any other task that is open or done); refused with accepted" },
        reason: { type: "string", description: "why, with the evidence (commit, file, the task that carries the change); shown in impl_status and the report" },
      },
    },
    run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      const task = C.taskOf(s, params.task_id);
      const heldLane = s.lanes.find((l) => l.task_id === task.id && l.status === "held");
      if (heldLane) refuse("resolve_task.lane_held", heldRefusal(heldLane));
      const kind = params.resolution;
      if (kind === ACCEPTED) {
        if (typeof params.reason !== "string" || !params.reason.trim()) refuse("resolve_task.accepted_without_reason", "accepted needs a reason: the operator's ruling, in words (reason is empty)");
        if (params.by_task !== undefined) refuse("resolve_task.accepted_with_receiver", "by_task does not apply to accepted");
        return acceptTask(s, task, H.requireString(params.reason.trim(), "reason", { max: 2000 }));
      }
      if (!C.RESOLUTIONS.includes(kind)) refuse("resolve_task.resolution_unknown", `resolution must be one of ${[...C.RESOLUTIONS, ACCEPTED].join("|")}`);
      const reason = H.requireString(params.reason, "reason", { max: 2000 });
      let by = null;
      if (kind === "landed_by" || kind === "superseded_by") {
        if (params.by_task === undefined) refuse("resolve_task.receiver_missing", `${kind} needs by_task: the task that ${kind === "landed_by" ? "delivered" : "replaces"} ${task.id}`);
        by = C.taskOf(s, params.by_task);
        if (by.id === task.id) refuse("resolve_task.stands_for_itself", `${task.id} cannot be ${kind} itself`);
        if (kind === "landed_by" && by.status !== "done")
          refuse("resolve_task.receiver_not_done", `by_task ${by.id} is ${by.status}; landed_by needs a done task (${C.isClosed(by) ? "it is closed itself: name the task that carries its work now" : "use superseded_by for one still open"})`);
      } else if (params.by_task !== undefined) refuse("resolve_task.receiver_unused", `by_task only applies to landed_by / superseded_by`);
      // a hand-over moves checks a lane runs in its own worktree: across repos they would run in the wrong one
      if (by && C.multi(s) && C.taskRepo(s, by) && C.taskRepo(s, task) && C.taskRepo(s, by) !== C.taskRepo(s, task))
        refuse("resolve_task.receiver_other_repo", `${task.id} (${C.taskRepo(s, task)}) cannot be ${kind} ${by.id} (${C.taskRepo(s, by)}): a workspace run hands work over only within one repo — resolve ${task.id} on_base or waived, or name a task of ${C.taskRepo(s, task)}`);
      if (task.status === "done" || task.status === "skipped") refuse("resolve_task.already_closed", `${task.id} is already ${task.status}${task.resolution ? ` (${task.resolution.kind})` : ""}`);
      const lane = s.lanes.find((l) => l.task_id === task.id && LANE_ACTIVE.has(l.status));
      // Only an interrupted lane is retired with its task. One that is running, between iterations or awaiting
      // attestation is work in flight: resolving under it would throw away a result nobody looked at. reset_lane
      // is the explicit step out (running -> interrupted; checking / attesting -> lane and task returned).
      if (lane && lane.status !== "interrupted")
        refuse("resolve_task.lane_in_flight", `${task.id} has lane ${lane.id} in flight (${lane.status}${lane.status === "running" ? `, iteration ${lane.current_iter}` : ""}) — reset_lane ${lane.id} first (or let it finish), then resolve_task`);
      if (task.status === "active" && !lane) refuse("resolve_task.active_without_lane", `${task.id} is active with no live lane — impl_status, then reset_lane`);
      // every obligation the task holds changes hands here, or the call is refused with nothing written
      const done = C.closeTask(s, task, { kind, by, reason, lane, wave: s.wave });
      C.note(task, s.wave, `resolved ${kind}${by ? ` ${by.id}` : ""}: ${reason}`);
      H.pushEvent(s, `task ${task.id} resolved ${kind}${by ? ` by ${by.id}` : ""}${lane ? ` (lane ${lane.id} retired)` : ""}${done.group.length > 1 ? `; closed with it: ${done.group.slice(1).map((g) => g.id).join(", ")}` : ""}`);
      H.saveRun(s);
      const { deferred } = splitMergeChecks(s);
      const h = task.resolution.handed;
      return {
        task_id: task.id,
        status: task.status,
        resolution: task.resolution,
        ...(lane ? { retired_lane: lane.id } : {}),
        // where everything the task held went
        handed: {
          to: done.to,
          checks: done.group.flatMap((g) => g.resolution.handed.checks),
          findings: done.group.flatMap((g) => g.resolution.handed.findings),
          acs: C.uniq(done.group.flatMap((g) => g.resolution.handed.acs)),
          repros: done.group.flatMap((g) => g.resolution.handed.repros ?? []),
          ...(done.group.some((g) => g.resolution.handed.repros_not_handed?.length)
            ? { repros_not_handed: done.group.flatMap((g) => (g.resolution.handed.repros_not_handed ?? []).map((id) => `${g.id}/${id}`)) } : {}),
          dependents: done.dependents,
          ...(done.dropped.length ? { dropped_dependencies: done.dropped } : {}),
          ...(done.group.length > 1 ? { closed_with_it: done.group.slice(1).map((g) => g.id) } : {}),
          ...(done.retired.length ? { retired_branches: done.retired } : {}),
        },
        still_deferred_merge_checks: deferred,
        note: `${h.checks.length || h.findings.length || done.dependents.length ? `${by ? `${by.id} now holds` : done.to === C.RUN ? "the run now holds" : "waived:"} ${h.checks.length} acceptance check(s), ${h.findings.length} finding(s)${by ? ` and ${done.dependents.length} dependent(s)` : `; ${done.dependents.length} dependent(s) released`}; ` : ""}${deferred.length ? `ACs still waiting on open tasks: ${deferred.map((d) => `${d.ac} (${d.waiting_on.join(", ")})`).join("; ")}` : "no AC merge check is deferred any more"}${C.openTasks(s).length ? "" : `; no task is open now: the next wave merge verifies the resolved tasks (impl_status next[] names the call${(!C.curWave(s) || (C.curWave(s).merge && C.curWave(s).gate)) && s.wave < s.wave_cap ? `: ${C.mergeOnlyCall(s)}` : ""})`}`,
      };
    },
  };

  Object.assign(C, {
    ACCEPTED,
  });
}
