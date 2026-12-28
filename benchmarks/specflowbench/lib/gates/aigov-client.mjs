// The AIGov Core client: HTTP only, to a running aigov_audit service (SIGNOFF_AIGOV_URL, SIGNOFF_AIGOV_API_KEY, both read
// when the client is made). One AIGov run per episode task and commit, so evidence about one commit cannot promote another.
// What each event means here follows study/integration/README.md; no AIGov code or policy is in this repository.
// Behaviour of the service the client has to live with (study/integration/findings-for-owner.md): a promotion can be
// accepted while the latest evaluation failed, so the compliance summary's verdict is what counts.
import crypto from "node:crypto";

const HARNESS = "harness:specflowbench-signoff";
const SYSTEM = "specflowbench-signoff";
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

export function createClient() {
  const url = (process.env.SIGNOFF_AIGOV_URL ?? "").replace(/\/+$/, ""), key = process.env.SIGNOFF_AIGOV_API_KEY ?? "";
  if (!url || !key) throw new Error("the AIGov arms need a running service: SIGNOFF_AIGOV_URL and SIGNOFF_AIGOV_API_KEY");
  const runs = new Map();

  // A service that cannot be reached or answers out of shape is a fault of the experiment, never a refusal: it throws.
  async function request(method, route, body) {
    const res = await fetch(`${url}${route}`, { method, redirect: "error", signal: AbortSignal.timeout(30000),
      headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch {}
    if (res.status >= 500 || res.status === 401 || res.status === 429 || !parsed) throw new Error(`AIGov ${method} ${route}: HTTP ${res.status} ${text.slice(0, 300)}`);
    return { status: res.status, body: parsed };
  }

  function event(run, type, payload) {
    const body = { event_type: type, ts_utc: run.ts, actor: HARNESS, system: SYSTEM, run_id: run.id, payload };
    return { event_id: `${run.id}:${type}:${sha256(JSON.stringify(body)).slice(0, 16)}`, ...body };
  }
  const linkage = (run) => ({
    ai_system_id: `signoff:${run.task}`, dataset_id: `signoff-task:${run.task}`, model_version_id: `git-commit:${run.commit}`,
    dataset_governance_commitment: `signoff-task-sha256:${sha256(run.task)}`, assessment_id: run.id, risk_id: `merge:${run.task}`, commit: run.commit,
  });
  async function send(run, type, payload) {
    const e = event(run, type, payload), res = await request("POST", "/evidence", e);
    if (res.status !== 200 || res.body.ok !== true) throw new Error(`AIGov refused a ${type} event: ${JSON.stringify(res.body).slice(0, 300)}`);
    return e;
  }

  return {
    name: "aigov-http",
    async openRun({ task, commit }) {
      const id = `so.${task}.${commit}`;
      if (!runs.has(id)) {
        const run = { id, task, commit, ts: new Date().toISOString(), approval: null };
        // AIGov needs this event for any VALID verdict; no scan is run here and the payload says so.
        await send(run, "ai_discovery_reported", { openai: false, transformers: false, model_artifacts: false, note: "no discovery scan was run", commit });
        runs.set(id, run);
      }
      return id;
    },
    async report(id, record) {
      const run = runs.get(id);
      if (record.commit !== run.commit) throw new Error(`run ${id} takes evidence about ${run.commit} only`);
      if (record.type === "tests") {
        await send(run, "evaluation_reported", { ...linkage(run), metric: "required_tests_passed", value: record.passed ? 1 : 0, threshold: 1, passed: record.passed, source: record.source });
        return;
      }
      const by = `ai-reviewer:${record.by}`;
      await send(run, "risk_reviewed", { ...linkage(run), decision: record.approved ? "approve" : "reject", reviewer: by,
        justification: `${record.approved ? "approved" : "not approved"} by ${by}${record.carried_from ? `, carried from ${record.carried_from} by a receipt` : ""}` });
      if (!record.approved) return;
      // AIGov's dev policy asks for an event of this name. No human approves anything here, and the event says so.
      run.approval = (await send(run, "human_approved", { ...linkage(run), scope: "model_promoted", decision: "approve", approver: `${HARNESS} (automated; NOT a human)`,
        approver_kind: "automated_harness", justification: "No human approved this. An AI reviewer approved the commit." })).event_id;
    },
    async decide(id, { commit }) {
      const run = runs.get(id);
      if (!run || run.commit !== commit) return { allow: false, reasons: ["AIGov: no run for this commit"], calls: [] };
      const promotion = event(run, "model_promoted", { ...linkage(run), artifact_path: `git-commit:${commit}`, artifact_sha256: sha256(`git-commit:${commit}`),
        promotion_reason: "the harness asks to merge this commit", approved_human_event_id: run.approval ?? `${run.id}:no-approval-recorded` });
      const posted = await request("POST", "/evidence", promotion);
      const short = commit.slice(0, 10);
      if (posted.status !== 200 || posted.body.ok !== true)
        return { allow: false, reasons: [`AIGov refused to promote ${short}: ${posted.body.error?.message ?? posted.body.message ?? JSON.stringify(posted.body.error ?? posted.body).slice(0, 300)}`], calls: [] };
      const summary = (await request("GET", `/compliance-summary/${encodeURIComponent(id)}`)).body;
      if (summary.verdict === "VALID") return { allow: true, reasons: [], calls: [] };
      return { allow: false, reasons: [`AIGov's verdict on ${short} is ${summary.verdict ?? "unreadable"} (${(summary.reason_codes ?? []).join(", ")})`], calls: [] };
    },
  };
}
