// next_action's promise on a plan-review run: the call it names is accepted as it is written.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";

process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const env = setupTestEnv("rt-hints-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");
const call = (name, args) => tools[name].run(args);
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

let n = 0;
async function start(extra = {}) {
  const dir = path.join(env.root, `run-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const plan = path.join(dir, "plan.md");
  fs.writeFileSync(plan, "# Plan\n");
  const { run_id } = await call("create_run", { name: `hints-${n}`, mode: "adversary", gate_rule: "consensus", confirmation_scope: "full", lanes: ["claude", "codex"], base_dir: dir, snapshot: sha("# Plan\n"), artifact_path: plan, ...extra });
  const review = async (lane, findings = []) => {
    const prompt = path.join(dir, `${lane}.md`);
    fs.writeFileSync(prompt, "review");
    const task = await call("assign_task", { run_id, lane, prompt_file: prompt });
    const must = findings.filter((f) => ["CRITICAL", "MAJOR"].includes(f.severity)).length;
    fs.writeFileSync(task.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: sha(fs.readFileSync(plan)), findings })}\nVERDICT: ${must ? `FIX-FIRST (${must} must-fix)` : "SHIP"}\n`);
    return call("record_result", { run_id, lane, exit_code: 0 });
  };
  return { run_id, dir, plan, review, next: () => call("next_action", { run_id }) };
}
const finding = (local_id, extra = {}) => ({
  local_id, severity: "MAJOR", realism: "EXPECTED", description: `defect ${local_id}`, evidence: "plan.md:1", fix: "fix it",
  scope_kind: "requirement", scope_ref: "AC-1", trigger: "routine input", consequence: "wrong output", ...extra,
});

test("gate OPEN but the plan was edited since it was gated: next_action asks for gate_status first, then a close that is accepted", async () => {
  const r = await start();
  await r.review("claude");
  await r.review("codex");
  assert.equal((await r.next()).now[0].tool, "close_run");
  fs.writeFileSync(r.plan, "# Plan\n\nreworded\n");
  const [step] = (await r.next()).now;
  assert.equal(step.tool, "gate_status");
  await call("gate_status", step.args);
  const [close] = (await r.next()).now;
  assert.equal(close.tool, "close_run");
  assert.equal((await call("close_run", close.args)).gate_at_close.gate, "OPEN");
});

test("monotonic run: a stakes finding that is test_hardening is accepted onto a stakes entry of its own, as the refusal prescribes", async () => {
  const r = await start({ monotonic_gate: true });
  await r.review("claude", [finding("D1", { severity: "MINOR", scope_kind: "stakes", test_hardening: true })]);
  await r.review("codex");
  const entry = await call("ledger_add", { run_id: r.run_id, lane: "claude", severity: "MINOR", description: "defect D1", scope_kind: "stakes", scope_ref: "AC-1", trigger: "routine input", consequence: "wrong output", evidence: "plan.md:1", test_hardening: true });
  const res = await call("reconcile_review", { run_id: r.run_id, lane: "claude", resolutions: [{ local_id: "D1", disposition: "new", finding_id: entry.id, evidence: "plan.md:1" }] });
  assert.deepEqual(res.pending, []);
});

test("combo run: an attack lane's must-fix dismissed as STALE is offered for a new decision, not for another cycle", async () => {
  const r = await start({ mode: "combo", lanes: [{ lane: "claude", role: "verify" }, { lane: "muse", role: "attack" }], cycle_cap: 1 });
  await r.review("claude");
  await r.review("muse", [finding("D1")]);
  const entry = await call("ledger_add", { run_id: r.run_id, lane: "muse", severity: "MAJOR", description: "defect D1", scope_kind: "requirement", scope_ref: "AC-1", trigger: "routine input", consequence: "wrong output", evidence: "plan.md:1" });
  await call("reconcile_review", { run_id: r.run_id, lane: "muse", resolutions: [{ local_id: "D1", disposition: "new", finding_id: entry.id, evidence: "plan.md:1" }] });
  await call("adjudicate", { run_id: r.run_id, finding_id: entry.id, disposition: "STALE", note: "gone" });
  const [step] = (await r.next()).now;
  assert.equal(step.tool, "adjudicate");
  assert.equal(step.args.finding_id, entry.id);
  await call("adjudicate", { ...step.args, disposition: "ADJUDICATED-INVALID", note: "refuted at plan.md:1" });
  assert.equal((await r.next()).gate.gate, "OPEN");
});
