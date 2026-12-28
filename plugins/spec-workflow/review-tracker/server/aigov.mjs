// Opt-in reporting to an AIGov Core service over HTTP. The tracker reports, never a model. Off by default: a run
// stores `aigov` only when it was created with mode observe or enforce, and nothing here runs for any other run.
//
// One AIGov run per (SpecFlow run, task, commit), so evidence recorded for one commit can never satisfy a promotion
// of another. Every event is derived from state the tracker has already saved (lane.history, lane.status) and carries
// a time taken from that state, so sending it again after a lost answer or a crash is the same request: the service
// answers `duplicate` and records nothing twice. What each event means here:
//   ai_discovery_reported  required by AIGov for any VALID verdict. The tracker runs NO discovery scan and says so.
//   evaluation_reported    one recorded iteration's test receipt: passed, the commit, the checks, the receipt's sha256
//   risk_reviewed          an attester's verdict on a commit (an AI or a script, never a person), or the tracker's own
//                          closing rule when it closed a task without a FIXED verdict
//   human_approved         AIGov's dev policy requires an event of this NAME. No human approved anything: it records
//                          that the tracker's rules let the commit merge, and the approver field says so
//   model_promoted         posted just before a merge: the tracker asks whether this exact commit may be merged
//
// Configuration (environment): REVIEW_TRACKER_AIGOV (off | observe | enforce), REVIEW_TRACKER_AIGOV_URL,
// REVIEW_TRACKER_AIGOV_API_KEY (read at each call, never stored or logged), REVIEW_TRACKER_AIGOV_TIMEOUT_MS,
// REVIEW_TRACKER_AIGOV_REVIEWER (a truthful label replacing the attester's lane name, for a scripted attester).
import crypto from "node:crypto";
import fs from "node:fs";

export const MODES = ["off", "observe", "enforce"];
export const aigovProperty = {
  type: "string",
  enum: MODES,
  description: "report test receipts, attestations and merges to an AIGov Core service (REVIEW_TRACKER_AIGOV_URL and REVIEW_TRACKER_AIGOV_API_KEY in the server's environment). off (default); observe: record the service's answers, never block; enforce: assign_wave_merge is refused unless the service accepts the promotion of each lane's exact head commit and answers VALID (an unreachable service refuses). Fixed at creation. The environment's REVIEW_TRACKER_AIGOV applies when it is stricter, so this option cannot weaken it",
};

const HARNESS = "harness:specflow-tracker";
const SYSTEM = "specflow-review-tracker";
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

// The stricter of the environment's mode and the option's. An unknown environment value refuses rather than reads as off.
export function runFields(params, env = process.env) {
  const fromEnv = (env.REVIEW_TRACKER_AIGOV ?? "").trim() || "off";
  if (!MODES.includes(fromEnv)) throw new Error(`REVIEW_TRACKER_AIGOV must be one of ${MODES.join(", ")} (got "${fromEnv.slice(0, 40)}")`);
  const mode = MODES[Math.max(MODES.indexOf(fromEnv), MODES.indexOf(params.aigov ?? "off"))];
  return mode === "off" ? {} : { aigov: { mode, sent: {}, problems: {}, gates: [] } };
}

export const aigovRunId = (runId, taskId, commit) => `sf.${runId}.${taskId}.${commit}`;

function config(env = process.env) {
  const raw = (env.REVIEW_TRACKER_AIGOV_URL ?? "").trim();
  let url = null;
  try {
    const u = new URL(raw);
    if (u.protocol === "http:" || u.protocol === "https:") url = `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
  } catch {}
  const timeout = Number(env.REVIEW_TRACKER_AIGOV_TIMEOUT_MS);
  return { url, key: (env.REVIEW_TRACKER_AIGOV_API_KEY ?? "").trim(), timeout: timeout > 0 ? timeout : 10000, reviewer: (env.REVIEW_TRACKER_AIGOV_REVIEWER ?? "").trim() };
}

// -> {status, body, text} or {unreachable: reason}. `text` (kept in state on a refusal) is clipped and never holds the key.
async function request(cfg, method, route, body) {
  if (!cfg.url) return { unreachable: "REVIEW_TRACKER_AIGOV_URL is not set to an http(s) URL" };
  const hide = (text) => (cfg.key ? String(text).split(cfg.key).join("[key]") : String(text));
  const scrub = (text) => hide(text).slice(0, 500);
  try {
    const res = await fetch(`${cfg.url}${route}`, {
      method,
      redirect: "error",
      headers: { ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(cfg.timeout),
    });
    const raw = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(hide(raw)); } catch {}
    return { status: res.status, body: parsed, text: scrub(raw) };
  } catch (err) {
    return { unreachable: scrub(`${err.name}: ${err.cause?.code ?? err.message}`) };
  }
}

// AIGov puts a policy refusal's message under `error`
const refusalText = (res) => res.body?.error?.message ?? res.body?.message ?? res.text;

const linkage = (s, task, commit) => ({
  ai_system_id: `specflow:${s.run_id}`,
  dataset_id: `specflow-plan:${String(s.plan_sha256 ?? "").slice(0, 16)}`,
  model_version_id: `git-commit:${commit}`,
  dataset_governance_commitment: `specflow-plan-sha256:${s.plan_sha256}`,
  assessment_id: aigovRunId(s.run_id, task, commit),
  risk_id: `merge:${task}`,
  specflow_run_id: s.run_id,
  task_id: task,
  commit,
});

function event(runId, type, ts, actor, payload) {
  const body = { event_type: type, ts_utc: ts, actor, system: SYSTEM, run_id: runId, payload };
  return { event_id: `${runId}:${type}:${sha256(JSON.stringify(body)).slice(0, 16)}`, ...body };
}

// The receipt's check rows, only while the file still is the receipt the tracker recorded.
function receiptChecks(row) {
  try {
    const result = JSON.parse(fs.readFileSync(row.result_path, "utf8"));
    if (sha256(JSON.stringify(result)) !== row.result_sha256) return null;
    return result.checks.map((c) => ({ ac: c.ac ?? null, cmd: c.cmd, exit: c.exit }));
  } catch {
    return null;
  }
}

// Every event the saved state calls for, in the order it has to reach the service.
export function eventsFor(s, env = process.env) {
  const cfg = config(env);
  const out = [];
  const seen = new Set();
  const add = (task, commit, type, ts, actor, payload) => {
    const runId = aigovRunId(s.run_id, task, commit);
    if (!seen.has(runId)) {
      seen.add(runId);
      out.push(event(runId, "ai_discovery_reported", s.created_at, HARNESS, { openai: false, transformers: false, model_artifacts: false, note: "no discovery scan was run: the tracker declares no signals", commit, task_id: task }));
    }
    const e = event(runId, type, ts, actor, { ...linkage(s, task, commit), ...payload });
    out.push(e);
    return e;
  };
  const review = (task, commit, ts, actor, decision, justification, extra = {}) => add(task, commit, "risk_reviewed", ts, actor, { decision, reviewer: actor, justification, ...extra });
  for (const lane of s.lanes ?? []) {
    const rows = lane.history ?? [];
    for (const row of rows) {
      if (row.attest !== undefined && row.snapshot) {
        const by = cfg.reviewer || `ai-reviewer:${row.by}`;
        review(lane.task_id, row.snapshot, row.ts, by, row.attest === "FIXED" ? "approve" : "reject", `attestation verdict ${row.attest} by ${by}: ${row.summary || "no evidence given"}`, { verdict: row.attest, lane_id: lane.id });
      } else if (Number.isInteger(row.iter) && row.head_sha && typeof row.all_passed === "boolean") {
        const checks = receiptChecks(row);
        const passedCount = checks?.filter((c) => c.exit === 0).length;
        add(lane.task_id, row.head_sha, "evaluation_reported", row.ts, HARNESS, {
          metric: "specflow_checks_passed_fraction",
          // the tracker's own judgement: a check can exit 0 and still not count, so `passed` is not derived from the exits
          value: checks?.length ? passedCount / checks.length : row.all_passed ? 1 : 0,
          threshold: 1,
          passed: row.all_passed,
          receipt_sha256: row.result_sha256,
          ...(checks ? { checks } : { checks_unavailable: "the result file no longer matches the recorded receipt" }),
          failing: (row.failing ?? []).map((f) => f.ac ?? f.cmd),
          lane_id: lane.id,
          iteration: row.iter,
        });
      }
    }
    // the tracker lets a done lane merge: record why, on the head it lets through
    const head = lane.accepted ? lane.accepted_head : lane.last_head_sha;
    if (lane.status !== "done" || !head) continue;
    const verdict = rows.findLast((r) => r.attest !== undefined && r.snapshot === head);
    const held = rows.findLast((r) => r.plan_hold_answer !== undefined && r.head === head);
    const task = (s.tasks ?? []).find((t) => t.id === lane.task_id);
    const how = lane.accepted ? "accepted through resolve_task (who asked is not verified)"
      : held?.plan_hold_answer === "accept_deviation" ? "a plan deviation was accepted"
        : verdict?.attest === "FIXED" ? "the attester's verdict was FIXED"
          : `the tracker's closing rules closed the task (attester verdict ${verdict?.attest ?? "none"})`;
    const ts = (lane.accepted ? task?.resolution?.at : null) ?? held?.at ?? held?.ts ?? verdict?.ts ?? s.created_at;
    if (lane.accepted || verdict?.attest !== "FIXED")
      review(lane.task_id, head, ts, HARNESS, "approve", `no FIXED attestation: ${how}`, { lane_id: lane.id });
    add(lane.task_id, head, "human_approved", ts, HARNESS, {
      scope: "model_promoted",
      decision: "approve",
      approver: `${HARNESS} (automated; NOT a human)`,
      approver_kind: "automated_harness",
      justification: `No human approved this. The SpecFlow tracker's rules let the commit merge: ${how}.`,
      lane_id: lane.id,
    });
  }
  return out;
}

// Sends what has not been delivered. One AIGov run's events stop at its first failure, so their order holds; an
// unreachable service stops everything. Mutates s.aigov; returns {aigov run id: problem}.
export async function sync(s, env = process.env) {
  const cfg = config(env);
  const a = s.aigov;
  if (a.url !== cfg.url) Object.assign(a, { url: cfg.url, sent: {} });
  const problems = {};
  let down = null;
  for (const e of eventsFor(s, env)) {
    if (a.sent[e.event_id] || problems[e.run_id]) continue;
    const res = down ?? await request(cfg, "POST", "/evidence", e);
    if (res.unreachable) down = res;
    if (res.status === 200 && res.body?.ok === true) {
      a.sent[e.event_id] = { type: e.event_type, record_hash: res.body.record_hash };
      delete a.problems[e.event_id];
      continue;
    }
    const problem = res.unreachable ? { unreachable: res.unreachable } : { status: res.status, message: refusalText(res) };
    problems[e.run_id] = { type: e.event_type, ...problem };
    a.problems[e.event_id] = problems[e.run_id];
  }
  return problems;
}

// May this commit of this task merge? Posts the promotion and reads the service's verdict; records and returns both.
export async function askPromotion(s, { taskId, commit, laneId = null }, env = process.env) {
  const cfg = config(env);
  const problems = await sync(s, env);
  const runId = aigovRunId(s.run_id, taskId, commit);
  const approval = eventsFor(s, env).findLast((e) => e.run_id === runId && e.event_type === "human_approved");
  const answer = { lane_id: laneId, task_id: taskId, commit, aigov_run_id: runId, checked_at: new Date().toISOString() };
  let refusal = null;
  const problem = problems[runId];
  if (problem) {
    refusal = problem.unreachable ? `the AIGov service is unreachable (${problem.unreachable})` : `AIGov refused the ${problem.type} event: ${problem.message}`;
    answer.delivery = problem;
  } else {
    const promotion = event(runId, "model_promoted", approval?.ts_utc ?? s.created_at, HARNESS, {
      ...linkage(s, taskId, commit),
      artifact_path: `git-commit:${commit}`,
      // a digest of the commit id, not of the tree's bytes: git's own id is what binds the content
      artifact_sha256: sha256(`git-commit:${commit}`),
      promotion_reason: "SpecFlow tracker asks to merge this commit",
      approved_human_event_id: approval?.event_id ?? `${runId}:no-approval-recorded`,
    });
    const posted = await request(cfg, "POST", "/evidence", promotion);
    const accepted = posted.status === 200 && posted.body?.ok === true;
    const summary = posted.unreachable ? posted : await request(cfg, "GET", `/compliance-summary/${encodeURIComponent(runId)}`);
    answer.promotion = posted.unreachable ? { unreachable: posted.unreachable }
      : { accepted, status: posted.status, ...(accepted ? { record_hash: posted.body.record_hash } : { message: refusalText(posted) }) };
    answer.summary = summary.unreachable ? { unreachable: summary.unreachable }
      : { status: summary.status, verdict: summary.body?.verdict ?? null, reason_codes: summary.body?.reason_codes ?? [], ...(summary.body?.ok === false ? { error: summary.body.error } : {}) };
    if (posted.unreachable || summary.unreachable) refusal = `the AIGov service is unreachable (${posted.unreachable ?? summary.unreachable})`;
    else if (!accepted) refusal = `AIGov refused the promotion: ${answer.promotion.message}`;
    else if (summary.body?.verdict !== "VALID") refusal = `AIGov's verdict is ${summary.body?.verdict ?? "unreadable"} (${(summary.body?.reason_codes ?? []).join(", ")})`;
  }
  answer.allowed = refusal === null;
  if (refusal) answer.refusal = refusal;
  s.aigov.gates.push(answer);
  return answer;
}

// assign_wave_merge: one question per lane about its exact head. -> {heads: {lane id: commit}, refusal: text or null}
export async function mergeGate(s, lanes, env = process.env) {
  const heads = {};
  const refused = [];
  for (const lane of lanes) {
    heads[lane.id] = lane.commit;
    const answer = await askPromotion(s, { taskId: lane.task_id, commit: lane.commit, laneId: lane.id }, env);
    if (!answer.allowed) refused.push(`${lane.id} (${lane.task_id}) at ${lane.commit}: ${answer.refusal}`);
  }
  const refusal = s.aigov.mode === "enforce" && refused.length
    ? `AIGov (enforce) refuses the wave merge, and nothing was merged. ${refused.join("; ")}. Make the service reachable, or get test and attestation receipts for that exact commit (reset_lane and run the lane again), then assign_wave_merge again`
    : null;
  return { heads, refusal };
}

// Opted-in runs report once the tool's own mutation is saved. A report never fails the call: what was not delivered is
// sent again with the next report, at the latest when assign_wave_merge asks. A run that is not opted in gets the
// tool's own answer, synchronously where the tool is synchronous.
export function reportAfter(tools, names, { load, save }) {
  for (const name of names) {
    const record = tools[name].run;
    const report = (params, answer) => {
      const s = load(params.run_id);
      if (!s.aigov) return answer;
      return sync(s).then((problems) => {
        save(s);
        const unsent = Object.values(problems);
        return unsent.length ? { ...answer, aigov_unsent: unsent } : answer;
      }).catch((err) => ({ ...answer, aigov_unsent: [{ message: `not recorded: ${err.message}` }] }));
    };
    tools[name].run = (params) => {
      const out = record(params);
      return typeof out?.then === "function" ? out.then((answer) => report(params, answer)) : report(params, out);
    };
  }
}
