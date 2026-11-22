// User escalation (1.17.0): on a runtime review a rejection needs a contradicted OrbStack receipt, or the user's own
// ruling (user_decision) for a claim no runtime check can settle. No deployment runs here: the ruling path needs none.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-escalation-")));
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
const { tools } = await import("../server/review-tracker.mjs");
const call = async (name, args) => tools[name].run(args);
let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`PASS: ${name}`); } catch (e) { failed++; console.log(`FAIL: ${name}\n  ${String(e.stack ?? e).split("\n").slice(0, 4).join("\n  ")}`); }
};
const SNAP = "c".repeat(64);
const major = (id, extra = {}) => ({ local_id: id, severity: "MAJOR", description: `claim ${id}`, evidence: "plan:1", scope_kind: "requirement", scope_ref: "AC-1", trigger: "routine input", consequence: "wrong output", ...extra });
let seq = 0;
// a git repo as the runtime baseline, one codex lane returned with the given findings
const reviewed = async (findings) => {
  const repo = path.join(root, `repo${++seq}`);
  fs.mkdirSync(repo);
  const git = (...argv) => execFileSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgsign=false", ...argv], { stdio: "pipe" });
  git("init", "-q");
  fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const run = await call("create_run", { name: `esc${seq}`, lanes: ["codex"], base_dir: repo, snapshot: SNAP, confirmation_scope: "full", cycle_cap: 3, runtime: {} });
  const prompt = path.join(root, `p${seq}.md`);
  fs.writeFileSync(prompt, "review");
  const a = await call("assign_task", { run_id: run.run_id, lane: "codex", prompt_file: prompt });
  const must = findings.filter((f) => ["CRITICAL", "MAJOR"].includes(f.severity)).length;
  fs.writeFileSync(a.output_file, `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: SNAP, findings })}\nVERDICT: ${must ? `FIX-FIRST (${must} must-fix)` : "SHIP"}\n`);
  await call("record_result", { run_id: run.run_id, lane: "codex" });
  return run.run_id;
};
try {
  await test("reconcile_review: a rejection needs a receipt or the user's ruling, and the ruling is listed at the gate and close", async () => {
    const run_id = await reviewed([major("A"), major("B"), { ...major("M"), severity: "MINOR" }]);
    await assert.rejects(call("reconcile_review", { run_id, lane: "codex", resolutions: [{ local_id: "A", disposition: "rejected", evidence: "I think it is wrong" }] }), /OrbStack evidence/);
    await assert.rejects(call("reconcile_review", { run_id, lane: "codex", resolutions: [{ local_id: "A", disposition: "rejected", evidence: "x", user_decision: "  " }] }), /user_decision/);
    await assert.rejects(call("reconcile_review", { run_id, lane: "codex", resolutions: [{ local_id: "M", disposition: "deferred", evidence: "x", user_decision: "fine" }] }), /only to a rejected/);
    await call("reconcile_review", { run_id, lane: "codex", resolutions: [{ local_id: "A", disposition: "rejected", evidence: "AC-1 means the summary view only", user_decision: "AC-1 covers the summary view only; the detail view is out of scope" }] });
    const gate = await call("gate_status", { run_id });
    assert.deepEqual(gate.escalated_rejections.map((e) => e.id), ["codex/A"]);
    assert.match(gate.escalated_rejections[0].decision, /summary view only/);
    assert.ok(gate.warnings.some((w) => w.includes("codex/A")));
    const closed = await call("close_run", { run_id, reason: "escalation fixture" });
    assert.deepEqual(closed.gate_at_close.escalated_rejections.map((e) => e.id), ["codex/A"]);
  });

  await test("adjudicate: ADJUDICATED-INVALID with the user's ruling passes the runtime gate; ADOPTED and STALE refuse it", async () => {
    const run_id = await reviewed([]);
    const f = await call("ledger_add", { run_id, lane: "codex", severity: "MAJOR", description: "the plan should use a queue", evidence: "plan:3", scope_kind: "requirement", scope_ref: "AC-1", trigger: "routine input", consequence: "wrong output" });
    await assert.rejects(call("adjudicate", { run_id, finding_id: f.id, disposition: "ADJUDICATED-INVALID", note: "disagree" }), /OrbStack evidence/);
    await assert.rejects(call("adjudicate", { run_id, finding_id: f.id, disposition: "ADOPTED", evidence: "x", user_decision: "yes" }), /only to ADJUDICATED-INVALID/);
    await assert.rejects(call("adjudicate", { run_id, finding_id: f.id, disposition: "STALE", user_decision: "yes" }), /only to ADJUDICATED-INVALID/);
    await call("adjudicate", { run_id, finding_id: f.id, disposition: "ADJUDICATED-INVALID", note: "design objection", user_decision: "No queue: one request per day, a cron job is enough" });
    const gate = await call("gate_status", { run_id });
    assert.equal(gate.runtime_claims.find((c) => c.claim === f.id).status, "user_decision");
    assert.ok(gate.reasons.every((r) => !r.includes("OrbStack evidence pending")), JSON.stringify(gate.reasons));
    assert.equal(gate.gate, "OPEN", JSON.stringify(gate.reasons));
    assert.deepEqual(gate.escalated_rejections.map((e) => [e.id, e.severity]), [[f.id, "MAJOR"]]);
    const next = await call("next_action", { run_id });
    assert.ok(!JSON.stringify(next.now ?? []).includes(f.id), JSON.stringify(next.now));

    // a later adjudication needs its own receipt or ruling; the earlier ruling stays in the history
    await assert.rejects(call("adjudicate", { run_id, finding_id: f.id, disposition: "ADJUDICATED-INVALID", force: true, note: "again" }), /OrbStack evidence/);
    await call("adjudicate", { run_id, finding_id: f.id, disposition: "ADJUDICATED-INVALID", force: true, note: "again", user_decision: "Still no queue" });
    const state = JSON.parse(fs.readFileSync(path.join(root, `repo${seq}`, "review-run", "tracker.json"), "utf8"));
    const ledger = state.findings.find((x) => x.id === f.id);
    assert.equal(ledger.user_decision.text, "Still no queue");
    assert.equal(ledger.adjudication_history.at(-1).user_decision.text, "No queue: one request per day, a cron job is enough");
    assert.equal((await call("gate_status", { run_id })).gate, "OPEN");
  });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
