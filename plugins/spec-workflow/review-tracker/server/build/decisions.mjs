// Decisions of the operator on one task; tools: disposition_repro, approve_protected_edit.
import fs from "node:fs";
import { globToRe } from "../test-paths.mjs";
import { fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";
import { LANE_ACTIVE, reproSuccessorProblem, sha256 } from "./base.mjs";

export function installDecisions(C) {
  const { tools, H } = C;
  // The operator closes a task no lane needs to run: another task landed it (a bundle, a conflict lane), a later
  // task replaced it, its step was already on the base, or it is dropped on purpose. Without this a dead task kept
  // its AC's merge check deferred forever and `complete` was unreachable (16-wave run: 21 of 26 pending tasks had
  // already landed elsewhere).
  const RESOLUTIONS = ["landed_by", "superseded_by", "on_base", "waived"];
  const decisionFields = {
    run_id: { type: "string" }, task_id: { type: "string" }, expected_revision: { type: "integer" },
    reason: { type: "string" }, decision_ref: { type: "string" },
  };

  // A lane whose iteration has finished (usable result for the current iteration) but is not recorded yet.
  const laneFinishedUnrecorded = (s, lane) => lane.status === "running" && C.resultExists(lane) && !C.resultUnusable(s, lane);
  // Retiring a reproduction is safe while its task's lane is not being worked on: it is between iterations ('checking'), or
  // its iteration is finished and waiting to be recorded (the record is what a reproduction with no container receipt blocks).
  // An 'attesting' lane may have a reviewer reading the old prompt, a 'running' one has an executor, so neither qualifies.
  const reproRetirementOpen = (task, s) => {
    const lanes = s.lanes.filter((l) => l.task_id === task.id && (LANE_ACTIVE.has(l.status) || l.status === "held"));
    return lanes.length > 0 && lanes.every((l) => l.status === "checking" || l.status === "held" || laneFinishedUnrecorded(s, l));
  };

  // relax(task, s): true when this call may go ahead although the wave is open or a lane of the task is active
  function decisionTask(params, already, relax = null) {
    H.requireString(params.reason, "reason", { max: 2000 });
    H.requireString(params.decision_ref, "decision_ref", { max: 500 });
    H.requireInt(params.expected_revision, "expected_revision", { min: 0 });
    const s = C.loadImpl(params.run_id);
    H.requireOpen(s);
    const task = C.taskOf(s, params.task_id);
    const existing = already(task, s);
    if (existing) return { existing };
    if (s.revision !== params.expected_revision) refuse("operator.revision_changed", "tracker revision changed; reload impl_status");
    const wave = C.curWave(s);
    if (((wave && !wave.gate) || s.lanes.some((lane) => lane.task_id === task.id && LANE_ACTIVE.has(lane.status))) && !relax?.(task, s)) {
      refuse("operator.wave_active", "finish the active wave before changing this task's checks or write permissions");
    }
    return { s, task };
  }

  tools.disposition_repro = {
    description: "Retire a stored reproduction or supersede it with one verified on its original reviewed source. Allowed while the task has no lane at work: its lane is between iterations ('checking'), or its iteration has finished and is not recorded yet (the record is blocked by a reproduction that has no container receipt; retiring it lets the record go through, with the runner's result, its digest and its failing rows unchanged, and no claim asked for the retired reproduction). Refused while a lane runs its executor or is attesting, and while the wave is open for a task with no such lane.",
    schema: {
      type: "object",
      required: [...Object.keys(decisionFields), "repro_id"],
      properties: { ...decisionFields, repro_id: { type: "string" }, successor_id: { type: "string" } },
    },
    run(params) {
      const sameDecision = (task) => task.repros?.find((r) => r.id === params.repro_id &&
        r.retirement?.decision_ref === params.decision_ref && r.retirement?.reason === params.reason &&
        r.retirement?.successor_id === params.successor_id);
      const { s, task, existing } = decisionTask(params, sameDecision, reproRetirementOpen);
      if (existing) return { repro_id: existing.id, retirement: existing.retirement };
      const repro = task.repros?.find((r) => r.id === params.repro_id);
      if (!repro || !["proposed", "verified"].includes(repro.status)) refuse("disposition_repro.not_active", "retirement requires an active reproduction");
      const successor = params.successor_id ? task.repros.find((r) => r.id === params.successor_id) : null;
      if (params.successor_id) {
        const problem = reproSuccessorProblem(repro, successor);
        if (problem) refuse("disposition_repro.successor_unfit", problem);
        const bytes = fs.readFileSync(successor.content_file);
        if (sha256(bytes) !== successor.content_sha256) refuse("disposition_repro.successor_changed", "successor's stored source does not match its digest");
      }
      repro.retirement = { prior_status: repro.status, reason: params.reason, decision_ref: params.decision_ref,
        ...(successor ? { successor_id: successor.id } : {}), at: H.nowIso() };
      fire("repro", repro, successor ? "succeeded" : "retired", { s, decision: params, successor });
      C.stamp(s, { kind: "repro_retired", task: task.id, what: `${task.id}/${repro.id} reproduction ${repro.status}` });
      C.note(task, s.wave, `reproduction ${repro.id} ${repro.status}: ${params.reason} (${params.decision_ref})`);
      H.saveRun(s);
      return { repro_id: repro.id, retirement: repro.retirement };
    },
  };

  tools.approve_protected_edit = {
    description: "Record an operator-approved protected file edit for one task and integration base.",
    schema: {
      type: "object",
      required: [...Object.keys(decisionFields), "path", "base_sha"],
      properties: { ...decisionFields, path: { type: "string" }, base_sha: { type: "string" } },
    },
    run(params) {
      const file = params.path;
      if (typeof file !== "string" || !file || file.includes(String.fromCharCode(92)) || file.includes("\0") ||
          file.split("/").some((part) => !part || part === "." || part === ".." || part === ".git")) {
        refuse("approve_protected_edit.path_invalid", "path must be an exact repo-relative file path");
      }
      const sameDecision = (task) => task.protected_edits?.find((edit) => edit.path === file &&
        edit.base_sha === params.base_sha && edit.decision_ref === params.decision_ref && edit.reason === params.reason);
      const { s, task, existing } = decisionTask(params, sameDecision);
      if (existing) return existing;
      const repo = C.taskRepo(s, task);
      if (!["pending", "returned"].includes(task.status)) refuse("approve_protected_edit.task_not_waiting", "protected edit approval requires a pending or returned task");
      if (!params.base_sha || C.integrationHeadOrNull(s, repo) !== params.base_sha) refuse("approve_protected_edit.base_mismatch", "protected edit approval must name the current integration base");
      if (!C.pathsFor(s, s.protected_paths ?? [], repo).some((glob) => globToRe(glob).test(file)) && !C.frozenReferencePaths(s).has(file)) {
        refuse("approve_protected_edit.not_protected", "path is outside the run's protected paths");
      }
      const edit = { path: file, base_sha: params.base_sha, reason: params.reason, decision_ref: params.decision_ref, at: H.nowIso() };
      (task.protected_edits ??= []).push(edit);
      C.note(task, s.wave, `protected edit approved for ${file}: ${params.reason} (${params.decision_ref})`);
      H.saveRun(s);
      return edit;
    },
  };

  Object.assign(C, {
    RESOLUTIONS, decisionFields, laneFinishedUnrecorded, decisionTask,
  });
}
