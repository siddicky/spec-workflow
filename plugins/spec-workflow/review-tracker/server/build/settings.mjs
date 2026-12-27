// Pause and policies; tools: pause_impl_run, unpause_impl_run, set_unattended, set_hold_policy.
import * as RT from "../ready-time.mjs";
import { HOLD_POLICIES, HOLD_TIMEOUT_MAX_SEC, HOLD_TIMEOUT_MIN_SEC, holdAsks, holdPolicyError, holdPolicyFields, holdPolicyLabel, holdPolicyOf, holdTimeoutOf } from "../hold-policy.mjs";
import { fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";

export function installSettings(C) {
  const { tools, H } = C;
  // ---------- pause and unattended authorization ----------

  tools.pause_impl_run = {
    description:
      "Pause an open run: no new work is handed out until unpause_impl_run. route_wave, assign_lane_iteration, assign_lane_attest, assign_wave_merge, retry_wave_verification and open_wave_gate refuse with one error; record_*, reset_lane, resolve_task, impl_status and close_impl_run keep working, so a worker already running can still be recorded. impl_status.next leads with the unpause call and states the pause (impl_status.pause {since, reason, by}). The time paused is reported as paused (ready_time.ready_minutes.paused), not as orchestrator idle time. Pausing a paused run changes nothing (the first reason and time stand).",
    schema: { type: "object", required: ["run_id", "reason"], properties: { run_id: { type: "string" }, reason: { type: "string", maxLength: 2000, description: "why the run is paused (kept in impl_status.pause and the event log)" }, plan_hold_lane: { type: "string", description: "pause only while this lane is still held under hold_policy ask (the dispatcher's plan-hold pause); otherwise nothing changes and the answer has paused: false, skipped" } } },
    run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      H.requireString(params.reason, "reason", { max: 2000 });
      if (params.plan_hold_lane !== undefined) {
        const held = s.lanes.find((l) => l.id === params.plan_hold_lane);
        if (!holdAsks(s) || held?.status !== "held")
          return { run_id: s.run_id, paused: Boolean(s.pause), skipped: `lane ${params.plan_hold_lane} is no longer held for the operator (hold_policy ${holdPolicyOf(s)}, lane ${held?.status ?? "unknown"})`, next: C.nextWithPause(s) };
      }
      if (s.pause) return { run_id: s.run_id, paused: true, already: true, pause: s.pause, next: C.nextWithPause(s) };
      fire("pause", s, "paused", { reason: params.reason, write() { RT.setPause(s, params.reason.trim(), "operator", H.nowIso()); } });
      // the lane a plan-hold pause waits on, so set_hold_policy can lift it whatever its reason says
      if (params.plan_hold_lane !== undefined) s.pause.plan_hold_lane = params.plan_hold_lane;
      H.pushEvent(s, `run paused: ${params.reason.trim()}`);
      H.saveRun(s);
      return { run_id: s.run_id, paused: true, pause: s.pause, next: C.nextWithPause(s) };
    },
  };

  tools.unpause_impl_run = {
    description:
      "Lift a pause_impl_run: the assign_* tools, route_wave, retry_wave_verification and open_wave_gate work again. The window (since, until, reason) is kept (ready_time counts it as paused). Unpausing a run that is not paused changes nothing. (Not resume_remote_held_run, which recovers a legacy remote-ref abort, nor create_impl_run's resume.)",
    schema: { type: "object", required: ["run_id"], properties: { run_id: { type: "string" } } },
    run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      if (!s.pause) return { run_id: s.run_id, paused: false, already: true, next: C.nextWithPause(s) };
      let window;
      fire("pause", s, "unpaused", { write() { window = RT.clearPause(s, H.nowIso()); } });
      const minutes = Math.round((Date.parse(window.until) - Date.parse(window.since)) / 600) / 100;
      H.pushEvent(s, `run unpaused after ${minutes} min (paused since ${window.since}${window.reason ? `: ${window.reason}` : ""})`);
      H.saveRun(s);
      return { run_id: s.run_id, paused: false, window, minutes, next: C.nextWithPause(s) };
    },
  };

  tools.set_unattended = {
    description:
      "Authorize (unattended: true) or revoke (false) a dispatcher to issue this run's mechanical next_actions (impl_status.next_actions with mechanical: true) without a live session. Default false (create_impl_run unattended: true sets it at the start). The tracker only records the flag and shows it in impl_status.unattended; it never starts a process itself. A decision or model step (a gate, a replan, a task proposal, a remote hold, a pause, the close) is never mechanical, whatever this says.",
    schema: { type: "object", required: ["run_id", "unattended"], properties: { run_id: { type: "string" }, unattended: { type: "boolean" }, reason: { type: "string", maxLength: 2000, description: "who authorized it and why (kept in impl_status.unattended_note and the event log)" } } },
    run(params) {
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      if (typeof params.unattended !== "boolean") refuse("set_unattended.not_boolean", "unattended must be a boolean");
      if (params.reason !== undefined) H.requireString(params.reason, "reason", { max: 2000 });
      s.unattended = params.unattended;
      s.unattended_note = { at: H.nowIso(), set: params.unattended, reason: params.reason?.trim() || null };
      H.pushEvent(s, `unattended authorization ${params.unattended ? "set" : "cleared"}${params.reason?.trim() ? `: ${params.reason.trim()}` : ""}`);
      H.saveRun(s);
      return { run_id: s.run_id, unattended: s.unattended, unattended_note: s.unattended_note };
    },
  };

  tools.set_hold_policy = {
    description:
      "Set who answers a lane held by a PLAN: DEVIATES line on an open run. ask: the operator, with answer_plan_hold (the default; --auto and a dispatcher stop for it). ask_timeout: the operator is asked and has hold_timeout_sec (default 15) to answer; then answer_plan_hold timed_out: true takes back_to_plan, so a hold never stops the run for longer. always_back: the operator is never asked and no deviation is ever accepted: rule 1 iterations left -> back_to_plan, rule 4 last iteration -> return_task. auto_policy: record_lane_attest answers each new hold at once by rule, with decision_ref 'hold_policy auto_policy, rule <n> (<name>)': 1 iterations left on the lane -> back_to_plan; 2 last iteration and the attester rated the deviation and its defects FAILS-CLOSED with no test-integrity problem -> accept_deviation, and the task closes done whatever the verdict (FIXED, PARTIAL, NOT-FIXED) with every remaining reproduction and the attester's concern filed as notes, never checks; 3 last iteration otherwise (FAILS-OPEN, no rating, no PLAN line, a FLAG answered PROBLEM or unanswered) -> return_task. Rules 2, 3 and 4 are filed in plan_hold_known_issues (impl_status, report, close_impl_run). Setting auto_policy or always_back also answers every lane held now, by the same rules, and ends a pause taken for a plan hold (reason 'plan hold on <lane>: ...') once no lane is held; setting ask_timeout ends such a pause too, and a lane held now stays held until it is answered or timed out; any other pause stays and next names unpause_impl_run. Recorded in impl_status.hold_policy_note and the event log with who set it.",
    schema: {
      type: "object",
      required: ["run_id", "hold_policy", "by", "reason"],
      properties: {
        run_id: { type: "string" },
        hold_policy: { type: "string", enum: HOLD_POLICIES },
        hold_timeout_sec: { type: "integer", minimum: HOLD_TIMEOUT_MIN_SEC, maximum: HOLD_TIMEOUT_MAX_SEC, description: "with hold_policy ask_timeout only: how long the operator has to answer a hold before back_to_plan is taken (default 15)" },
        by: { type: "string", maxLength: 200, description: "who set it (the operator's name or where they said it)" },
        reason: { type: "string", maxLength: 2000, description: "the operator's words" },
      },
    },
    run(params) {
      const holdError = holdPolicyError({ hold_policy: params.hold_policy ?? null, hold_timeout_sec: params.hold_timeout_sec });
      if (holdError) refuse("set_hold_policy.invalid", holdError);
      H.requireString(params.by, "by", { max: 200 });
      H.requireString(params.reason, "reason", { max: 2000 });
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      const before = holdPolicyLabel(holdPolicyOf(s), holdTimeoutOf(s));
      delete s.hold_timeout_sec;
      Object.assign(s, holdPolicyFields(params.hold_policy, params.hold_timeout_sec));
      const label = holdPolicyLabel(params.hold_policy, s.hold_timeout_sec);
      s.hold_policy_note = { at: H.nowIso(), set: label, from: before, by: params.by.trim(), reason: params.reason.trim() };
      H.pushEvent(s, `hold policy set to ${label} (was ${before}) by ${params.by.trim()}: ${params.reason.trim()}`);
      const answered = [];
      if (!holdAsks(s))
        for (const lane of s.lanes.filter((l) => l.status === "held" && l.plan_hold)) answered.push(C.answerHoldByPolicy(s, lane, C.taskOf(s, lane.task_id)).answered);
      // a pause taken for a plan hold (the dispatcher's or spec-ralph's "plan hold on <lane>: ...") ends once no lane is held under the
      // new policy, whoever answered that hold; any other pause stays
      let unpaused = false;
      const holdPause = s.pause?.plan_hold_lane ?? /^plan hold on (\S+?):/.exec(s.pause?.reason ?? "")?.[1] ?? null;
      if (holdPause && (params.hold_policy === "ask_timeout" || (!holdAsks(s) && !s.lanes.some((l) => l.status === "held")))) {
        let window;
        fire("pause", s, "unpaused_by_policy", { hold_lane: holdPause, write() { window = RT.clearPause(s, H.nowIso()); } });
        H.pushEvent(s, `run unpaused by set_hold_policy ${params.hold_policy} (paused for: ${window.reason})`);
        unpaused = true;
      }
      H.saveRun(s);
      return {
        run_id: s.run_id,
        ...holdPolicyFields(s.hold_policy, s.hold_timeout_sec),
        hold_policy_note: s.hold_policy_note,
        ...(answered.length ? { answered } : {}),
        ...(unpaused ? { unpaused: true, ...(s.unattended === true ? { next: [`a dispatcher that paused for this hold has stopped: start it again (bin/dispatch.mjs --run ${s.run_id}) or drive the run from this session`] } : {}) } : {}),
        ...(s.pause ? { paused: true, next: C.nextWithPause(s) } : {}),
      };
    },
  };
}
