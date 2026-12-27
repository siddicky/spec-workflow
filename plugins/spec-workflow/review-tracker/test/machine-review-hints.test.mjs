// next_action's promise on a plan-review run: the call it names is accepted as it is written.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv, initGitRepo } from "./helpers/env.mjs";

process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const env = setupTestEnv("rt-hints-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");
const call = (name, args) => tools[name].run(args);
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

let n = 0;
async function start(extra = {}, text = "# Plan\n") {
  const dir = path.join(env.root, `run-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const plan = path.join(dir, "plan.md");
  fs.writeFileSync(plan, text);
  const { run_id } = await call("create_run", { name: `hints-${n}`, mode: "adversary", gate_rule: "consensus", confirmation_scope: "full", lanes: ["claude", "codex"], base_dir: dir, snapshot: sha(text), artifact_path: plan, ...extra });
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

const enter = async (r, lane, id = "D1") => {
  const entry = await call("ledger_add", { run_id: r.run_id, lane, severity: "MAJOR", description: `defect ${id}`, scope_kind: "requirement", scope_ref: "AC-1", trigger: "routine input", consequence: "wrong output", evidence: "plan.md:1" });
  await call("reconcile_review", { run_id: r.run_id, lane, resolutions: [{ local_id: id, disposition: "new", finding_id: entry.id, evidence: "plan.md:1" }] });
  return entry.id;
};

test("runtime run: the fix step of a finding bound to a pin records the edited plan first, so its adjudicate is accepted", async () => {
  const code = initGitRepo(path.join(env.root, "code")).dir;
  const r = await start({ runtime: {}, runtime_repo: code }, "# Plan\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | step 1 | `true` |\n\n## Pins\n- P-1.1 the thing holds\n");
  await r.review("claude", [finding("D1", { gate_defect: true })]);
  await r.review("codex");
  const id = await enter(r, "claude");
  await call("adjudicate", { run_id: r.run_id, finding_id: id, disposition: "ADOPTED", runtime_obligation: "P-1.1" });
  const [step] = (await r.next()).now;
  assert.match(step.edit, new RegExp(`fix ${id}`));
  fs.appendFileSync(r.plan, "\nfixed\n");
  if (step.record) await call(step.record.tool, { ...step.record.args, snapshot: sha(fs.readFileSync(r.plan)) });
  assert.equal((await call("adjudicate", step.then.args)).cycle_fixed, 1);
});

test("propose cycle: a failed-over discover lane does not count as the reviewer that stays, so one still reviews", async () => {
  const r = await start({ lanes: [{ lane: "claude", role: "discover", backup: "muse" }, { lane: "codex", role: "discover" }], cycle_cap: 4 });
  const fail = async (lane) => { const prompt = path.join(r.dir, "p.md"); fs.writeFileSync(prompt, "review"); await call("assign_task", { run_id: r.run_id, lane, prompt_file: prompt }); return call("record_result", { run_id: r.run_id, lane, exit_code: 1 }); };
  await fail("claude"); await fail("claude");
  const adopt = async (id) => call("adjudicate", { run_id: r.run_id, finding_id: await enter(r, "codex", id), disposition: "ADOPTED", evidence: "plan.md:1", cycle_fixed: 1 });
  await r.review("muse"); await r.review("codex", [finding("D1")]); await adopt("D1");
  await call("next_cycle", { run_id: r.run_id, snapshot: sha(fs.readFileSync(r.plan)) });
  await r.review("muse"); await r.review("codex", [finding("D2")]); await adopt("D2");
  const next = await call("next_cycle", { run_id: r.run_id, snapshot: sha(fs.readFileSync(r.plan)) });
  assert.equal(next.strategy, "propose");
  const { lanes } = await call("get_run", { run_id: r.run_id });
  assert.deepEqual(Object.keys(lanes).filter((n) => lanes[n].status === "unassigned"), ["codex"]);
});

test("attest twice with force: only the lane's last verdict of the cycle counts", async () => {
  const r = await start();
  await r.review("claude", [finding("D1")]);
  await r.review("codex");
  const id = await enter(r, "claude");
  const attest = (stance) => call("attest", { run_id: r.run_id, lane: "codex", force: true, attestations: [{ finding_id: id, stance, evidence: "plan.md:1" }] });
  await attest("CONFIRM"); await attest("REFUTE");
  const { consensus } = (await attest("CONFIRM")).applied[0];
  assert.deepEqual(consensus.refuted_by, []);
  assert.deepEqual((await call("apply_consensus", { run_id: r.run_id })).adopted, [id]);
});

test("runtime run: a plan edited since it was gated is gated again before an attestation of its pins is asked for", async () => {
  const code = initGitRepo(path.join(env.root, "code2")).dir;
  const r = await start({ runtime: {}, runtime_repo: code }, "# Plan\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | step 1 | `true` |\n\n## Pins\n- P-1.1 the thing holds\n");
  await r.review("claude", [finding("D1", { gate_defect: true })]);
  await r.review("codex");
  const id = await enter(r, "claude");
  await call("adjudicate", { run_id: r.run_id, finding_id: id, disposition: "ADOPTED", runtime_obligation: "P-1.1", cycle_fixed: 1 });
  assert.equal((await r.next()).now[0].args.kind, "attest");
  fs.appendFileSync(r.plan, "\nreworded\n");
  const [step] = (await r.next()).now;
  assert.equal(step.tool, "gate_status");
  await call("gate_status", step.args);
  assert.equal((await r.next()).now[0].args.kind, "attest");
});

test("runtime run: a MINOR finding whose fix a lane rejected holds the gate, and next_action says to fix it again", async () => {
  const code = initGitRepo(path.join(env.root, "code3")).dir;
  const r = await start({ runtime: {}, runtime_repo: code, cycle_cap: 1 }, "# Plan\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | step 1 | `true` |\n\n## Pins\n- P-1.1 the thing holds\n");
  await r.review("claude", [finding("D1", { severity: "MINOR" })]);
  await r.review("codex");
  const id = (await call("ledger_add", { run_id: r.run_id, lane: "claude", severity: "MINOR", description: "defect D1", evidence: "plan.md:1" })).id;
  await call("reconcile_review", { run_id: r.run_id, lane: "claude", resolutions: [{ local_id: "D1", disposition: "new", finding_id: id, evidence: "plan.md:1" }] });
  await call("adjudicate", { run_id: r.run_id, finding_id: id, disposition: "ADOPTED", runtime_obligation: "P-1.1", cycle_fixed: 1 });
  await call("attest", { run_id: r.run_id, lane: "codex", attestations: [{ finding_id: id, stance: "NOT-FIXED", evidence: "plan:1" }] });
  assert.equal((await r.next()).gate.gate, "OPEN"); // bound to a pin, it is the build's to show
  fs.writeFileSync(r.plan, "# Plan\n\nno pins\n");
  await call("gate_status", { run_id: r.run_id, snapshot: sha(fs.readFileSync(r.plan)), artifact_path: r.plan });
  const res = await r.next();
  assert.equal(res.gate.gate, "HELD");
  assert.match(res.now[0].edit, new RegExp(`fix ${id} again`));
});
