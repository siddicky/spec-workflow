// Plan holds and the policies that answer them; tool: answer_plan_hold.
import path from "node:path";
import { holdPolicyOf, holdTimeoutOf } from "../hold-policy.mjs";
import { fire } from "../../machine/machine.mjs";
import { refuse } from "../../machine/guards.mjs";
import { SERVER_ROOT, unsafeHold } from "./base.mjs";

export function installHolds(C) {
  const { tools, H } = C;
  const mdCell = (v) => String(v).replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
  const PLAN_HOLD_ANSWERS = ["back_to_plan", "accept_deviation", "return_task"];
  const planHoldRows = (s) => s.lanes.flatMap((l) => (l.history ?? []).filter((h) => h.plan_hold_answer).map((h) => ({
    lane: l.id, task: l.task_id, head: h.head, deviates: h.deviates, answer: h.plan_hold_answer, reason: h.reason, decision_ref: h.decision_ref, at: h.at,
    ...(h.rule ? { by: h.by, rule: h.rule, severity: h.severity, ...(h.known_issue ? { known_issue: h.known_issue } : {}) } : {}),
  })));

  tools.answer_plan_hold = {
    description:
      "The operator's answer to a lane held for a plan decision (a PLAN: DEVIATES line, or no PLAN line twice). back_to_plan: task.plan_guidance gets {from_lane, head, deviates, reason, decision_ref, at}, the lane goes 'checking' ('returned' with its task, last_branch kept, at lane_iter_cap) and every later iteration prompt of the task gets a '## Return to the plan' section. accept_deviation: task.accepted_deviations gets {lane, head, deviates, reason, decision_ref, at} and the lane takes plan_hold.would ('done': task done, regression checks added and the close the hold kept back written; 'checking'; 'returned'); a later DEVIATES holds again. return_task: lane and task 'returned', last_branch kept. Each answer goes to lane.history and the task's notes, clears plan_hold, and is listed in the report's Plan holds section and close_impl_run's plan_holds. Works on a paused run without unpausing it (next then names unpause_impl_run). Refused for a lane that is not held, an unknown answer, a closed run, and auto: true (an operator answers, never --auto).",
    schema: {
      type: "object",
      required: ["run_id", "lane_id"],
      properties: {
        run_id: { type: "string" },
        lane_id: { type: "string" },
        answer: { type: "string", enum: PLAN_HOLD_ANSWERS, description: "required unless timed_out" },
        reason: { type: "string", description: "the operator's words (required unless timed_out)" },
        decision_ref: { type: "string", description: "where the operator gave the answer (required unless timed_out)" },
        timed_out: { type: "boolean", description: "hold_policy ask_timeout only: the operator was asked and did not answer within hold_timeout_sec, so back_to_plan is taken. Pass no answer, reason or decision_ref with it. Refused before the time is up, on a paused run and under any other hold_policy" },
        auto: { type: "boolean", description: "refused when true: a plan hold is answered by the operator, never under --auto" },
      },
    },
    run(params) {
      if (params.auto === true) refuse("answer_plan_hold.auto", "a plan hold is answered by the operator, never under --auto");
      if (params.timed_out !== undefined && typeof params.timed_out !== "boolean") refuse("answer_plan_hold.timed_out_not_boolean", "timed_out must be a boolean");
      if (params.timed_out === true) return answerTimedOutHold(params);
      H.requireString(params.reason, "reason", { max: 2000 });
      H.requireString(params.decision_ref, "decision_ref", { max: 500 });
      if (!PLAN_HOLD_ANSWERS.includes(params.answer)) refuse("answer_plan_hold.answer_unknown", `answer must be one of ${PLAN_HOLD_ANSWERS.join("|")}`);
      const s = C.loadImpl(params.run_id);
      H.requireOpen(s);
      const lane = C.laneOf(s, params.lane_id);
      if (lane.status !== "held" || !lane.plan_hold) refuse("answer_plan_hold.not_held", `lane ${lane.id} is not held`);
      const task = C.taskOf(s, lane.task_id);
      const out = applyPlanHoldAnswer(s, lane, task, params.answer, { reason: params.reason, decision_ref: params.decision_ref });
      H.saveRun(s);
      return { ...out, next: s.pause ? `unpause_impl_run ${JSON.stringify({ run_id: s.run_id })} once the answer is in (the run is paused), then ${out.next}` : out.next };
    },
  };

  // What an orchestrator does with a hold under ask_timeout: show it, run the wait, then answer. The question is text, never a
  // blocking form: a form the operator is away from is what stops the build.
  function holdTimeoutSteps(s, lane) {
    const seconds = holdTimeoutOf(s);
    return {
      seconds,
      wait_command: `node ${H.shq(path.join(SERVER_ROOT, "bin", "hold-wait.mjs"))} --state ${H.shq(s.tracker_file)} --lane ${H.shq(lane.id)}`,
      then: `answer_plan_hold ${JSON.stringify({ run_id: s.run_id, lane_id: lane.id, timed_out: true })} when the operator said nothing; their answer otherwise`,
    };
  }

  // hold_policy ask_timeout: nobody answered in time, so the recommended answer is taken. The tracker measures the time itself.
  function answerTimedOutHold(params) {
    for (const k of ["answer", "reason", "decision_ref"]) if (params[k] !== undefined) refuse("answer_plan_hold.timed_out_with_answer", `timed_out takes no ${k}: it always sends the lane back to the plan`);
    const s = C.loadImpl(params.run_id);
    H.requireOpen(s);
    const seconds = holdTimeoutOf(s);
    if (seconds === null) refuse("answer_plan_hold.timeout_policy_off", `timed_out needs hold_policy ask_timeout: this run has ${holdPolicyOf(s)}`);
    const lane = C.laneOf(s, params.lane_id);
    if (lane.status !== "held" || !lane.plan_hold) refuse("answer_plan_hold.timed_out_not_held", `lane ${lane.id} is not held`);
    if (s.pause) refuse("answer_plan_hold.timed_out_paused", `the run is paused: a plan hold does not time out on a paused run (unpause_impl_run first)`);
    const left = Math.ceil((Date.parse(lane.plan_hold.at) + seconds * 1000 - Date.parse(H.nowIso())) / 1000);
    if (left > 0) refuse("answer_plan_hold.time_left", `lane ${lane.id}: the operator has ${left} s left to answer (hold_timeout_sec ${seconds})`);
    const hold = { ...lane.plan_hold };
    const decision_ref = `hold_policy ask_timeout, no operator answer in ${seconds} s`;
    const out = applyPlanHoldAnswer(s, lane, C.taskOf(s, lane.task_id), "back_to_plan", { reason: backToPlanReason(hold), decision_ref }, { policy: "ask_timeout", rule: 1 });
    H.saveRun(s);
    return { ...out, decision_ref, hold };
  }

  // One answer to a held lane, by the operator (answer_plan_hold) or by the run's hold_policy (auto: {rule, policy}).
  // Changes the run in memory; the caller saves it.
  function applyPlanHoldAnswer(s, lane, task, answer, { reason, decision_ref }, auto = null) {
    const hold = lane.plan_hold;
    const at = H.nowIso();
    const decision = { reason, decision_ref, at };
    const who = auto ? `hold_policy ${auto.policy} (rule ${auto.rule})` : "the operator";
    const toReturned = () => {
      fire("lane", lane, "hold_returned", facts);
      fire("task", task, "hold_returned", facts);
      task.last_branch = lane.branch;
    };
    const facts = { decision, hold, rule: auto?.rule };
    let closed = null;
    let noteText;
    if (answer === "back_to_plan") {
      (task.plan_guidance ??= []).push({ from_lane: lane.id, head: hold.head, deviates: hold.reason, ...decision });
      if (lane.iterations >= s.lane_iter_cap) toReturned();
      else fire("lane", lane, "hold_continued", facts);
      noteText = `${lane.id} sent back to the plan by ${who}: ${reason} (${decision_ref})${lane.status === "returned" ? `; at the iteration cap, returned to routing` : ""}`;
    } else if (answer === "accept_deviation") {
      (task.accepted_deviations ??= []).push({ lane: lane.id, head: hold.head, deviates: hold.reason, ...decision });
      if (hold.would === "done") {
        closed = C.writeHeldClose(s, lane, task, hold);
        fire("lane", lane, "hold_closed", facts);
        fire("task", task, "hold_closed", facts);
        C.addRegressionChecks(s, task, s.wave);
      } else if (auto?.rule === 2) {
        // hold_policy rule 2 closes the task whatever the verdict (PARTIAL, NOT-FIXED): the attester rated every remaining
        // finding FAILS-CLOSED, so each is filed as a note (a known issue, never a check) and the task is done. No
        // regression check is added: its finding may still reproduce, and a failing merge check would stop the build.
        closed = closeHeldByRule(lane, task, hold, auto.known_issue);
        fire("lane", lane, "hold_closed_by_rule", facts);
        fire("task", task, "hold_closed_by_rule", facts);
      } else if (hold.would === "returned") toReturned();
      else fire("lane", lane, "hold_continued", facts);
      noteText = `${lane.id} deviation accepted by ${who}: ${reason} (${decision_ref})${closed ? `; filed as notes (${closed.join(", ")})${hold.would === "done" ? "" : `, task done on the ${hold.stance} verdict`}` : ""}`;
    } else {
      toReturned();
      noteText = `${lane.id} returned by ${who} after a plan hold: ${reason} (${decision_ref})`;
    }
    lane.history.push({ plan_hold_answer: answer, head: hold.head, deviates: hold.reason, stance: hold.stance, would: hold.would, ...decision, status: lane.status,
      ...(auto ? { by: `hold_policy ${auto.policy}`, rule: auto.rule, severity: hold.severity ?? null, ...(auto.known_issue ? { known_issue: auto.known_issue } : {}) } : {}) });
    C.note(task, s.wave, noteText);
    fire("plan_hold", lane, "answered", { decision, write() { delete lane.plan_hold; } });
    H.pushEvent(s, `lane ${lane.id} plan hold answered ${answer} by ${who} -> ${lane.status}`);
    const next = lane.status === "checking" ? `assign_lane_iteration ${task.id}` : lane.status === "done" ? "done" : "returned to routing";
    return {
      lane_id: lane.id,
      task_id: task.id,
      answer,
      lane_status: lane.status,
      task_status: task.status,
      ...(closed ? { accepted_on_notes: closed } : {}),
      ...(answer === "back_to_plan" ? { plan_guidance: task.plan_guidance.at(-1) } : {}),
      ...(answer === "accept_deviation" ? { accepted_deviation: task.accepted_deviations.at(-1) } : {}),
      next,
    };
  }

  // Rule 2's close of a lane whose verdict would not close it: every reproduction of the task not yet filed (verified or
  // unresolved) and the attester's remaining concern become notes, listed with the plan-hold known issue.
  function closeHeldByRule(lane, task, hold, knownIssue) {
    const { fileNote } = C.convergedNoteFiler(lane, task, H.nowIso());
    const why = `hold_policy rule 2 (${knownIssue}): the attester rated every remaining finding FAILS-CLOSED`;
    const filed = (task.repros ?? []).filter((rep) => !rep.converged_note_id && ["unresolved", "verified"].includes(rep.status)).map((rep) => {
      const entry = fileNote({ from_repro: rep.id, behaviour: rep.behaviour, why, ...(rep.file ? { file: rep.file } : {}), ...(rep.cmd ? { cmd: rep.cmd } : {}) });
      rep.converged_note_id = entry.id;
      return entry.id;
    });
    filed.push(fileNote({ behaviour: `${hold.stance} closed by hold_policy rule 2`, why: `${why}: ${lane.attest?.evidence ?? "(no evidence given)"}`, evidence: lane.attest?.evidence ?? null }).id);
    if (lane.attest) lane.attest.accepted_on_notes = filed;
    const historyAt = lane.history.findLastIndex((h) => h.plan_hold && h.snapshot === hold.head);
    if (historyAt >= 0) lane.history[historyAt].accepted_on_notes = filed;
    return filed;
  }

  // hold_policy auto_policy: the rule that answers a held lane, read from what the tracker recorded, never a model judgment.
  //   1. iterations left on the lane -> back_to_plan;
  //   2. last iteration, the attester rated the deviation and its defects FAILS-CLOSED, and nothing the tracker measured
  //      contradicts it -> accept_deviation, filed as a known issue;
  //   3. last iteration otherwise (FAILS-OPEN, no rating, no PLAN line, a test-integrity problem) -> return_task, filed as a
  //      known issue. What cannot be judged is rule 3, never a stop.
  // hold_policy always_back: rule 1, and on the last iteration rule 4: return_task, filed as a known issue. Never rule 2.
  const HOLD_RULES = {
    1: { answer: "back_to_plan", name: "iterations left" },
    2: { answer: "accept_deviation", name: "last iteration, fails closed" },
    3: { answer: "return_task", name: "last iteration, may fail open" },
    4: { answer: "return_task", name: "last iteration, never accepted" },
  };
  const backToPlanReason = (hold) => `The attester found this departs from the plan step (${hold.reason}). Use the design the step names and keep each pin's expected values; do not keep the deviation.`;
  function holdRuleFor(s, lane) {
    const hold = lane.plan_hold;
    if (lane.iterations < s.lane_iter_cap) return 1;
    if (holdPolicyOf(s) === "always_back") return 4;
    // a hold recorded before this policy existed carries no severity of its own: read the attestation's
    const severity = hold.severity ?? lane.attest?.plan?.severity ?? null;
    const unsafe = hold.unsafe ?? (hold.severity === undefined ? unsafeHold({ plan: lane.attest?.plan, problems: (lane.attest?.flags ?? []).filter((f) => f.answer === "PROBLEM"), unanswered: lane.attest?.unanswered_flags ?? [], contradiction: null }) : []);
    return severity === "FAILS-CLOSED" && !unsafe.length ? 2 : 3;
  }
  function answerHoldByPolicy(s, lane, task) {
    const hold = lane.plan_hold;
    const rule = holdRuleFor(s, lane);
    const { answer, name } = HOLD_RULES[rule];
    const policy = holdPolicyOf(s);
    const decision_ref = `hold_policy ${policy}, rule ${rule} (${name})`;
    const reason = rule === 1
      ? backToPlanReason(hold)
      : rule === 4
        ? `Last iteration: this run never accepts a deviation, so the task is returned to routing and filed as a known issue: ${hold.reason}`
      : rule === 2
        ? `Last iteration: the attester rated the deviation and its defects FAILS-CLOSED (too strict, never a false pass, false score or data loss), so it is accepted, the task is closed done whatever the verdict and its remaining findings are filed as known issues: ${hold.reason}`
        : `Last iteration: ${hold.severity === "FAILS-OPEN" ? "the attester rated it FAILS-OPEN" : "it cannot be shown to fail closed"}${(hold.unsafe ?? []).length ? ` (${hold.unsafe.join("; ")})` : ""}, so the task is returned to routing and filed as a known issue: ${hold.reason}`;
    let known_issue = null;
    if (rule !== 1) {
      const list = s.plan_hold_known_issues ??= [];
      known_issue = `PH-${list.length + 1}`;
      list.push({ id: known_issue, lane: lane.id, task: task.id, head: hold.head, rule, answer, severity: hold.severity ?? null, ...(hold.unsafe ? { unsafe: hold.unsafe } : {}), deviates: hold.reason, stance: hold.stance, at: H.nowIso() });
    }
    const snapshot = { ...hold };
    const answered = applyPlanHoldAnswer(s, lane, task, answer, { reason, decision_ref }, { policy, rule, known_issue });
    if (known_issue && answered.accepted_on_notes) s.plan_hold_known_issues.at(-1).filed = answered.accepted_on_notes;
    return { answered: { ...answered, rule, decision_ref, ...(known_issue ? { known_issue } : {}), hold: snapshot }, next: answered.next };
  }

  Object.assign(C, {
    mdCell, planHoldRows, holdTimeoutSteps, answerHoldByPolicy,
  });
}
