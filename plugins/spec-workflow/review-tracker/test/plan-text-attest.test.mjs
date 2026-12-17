// A plan review (skeleton_stage ralplan) with runtime on a repo that holds no code yet (only the plan, specs and docs)
// skips the OrbStack evidence contract: create_run records runtime_skipped with the reason, findings are adjudicated
// and fixes attested against the plan text, and next_cycle advances. A repo with code, and a PR review, keep the guard.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const TD = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-plan-text-"));
Object.assign(process.env, {
  REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_REX: "0",
  REVIEW_TRACKER_NO_FSYNC: "1",
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TD, "../companions"),
});
const { tools } = await import("../server/review-tracker.mjs");

function repo(name, files) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const git = (...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  return dir;
}
const SPEC = { ".claude/specs/relay.md": "# Relay spec\n", ".claude/specs/relay-brief.md": "brief\n", "README.md": "# relay\n" };
const lanes = [{ lane: "codex", role: "verify" }, { lane: "claude", role: "verify" }];
const claim = { scope_kind: "requirement", scope_ref: "AC-1", trigger: "a wake-up arrives", consequence: "the reply is lost", evidence: "plan step 2" };
const create = (name, dir, extra = {}) => tools.create_run.run({ name, base_dir: dir, lanes, runtime: {}, confirmation_scope: "full", ...extra });

test("a plan review of a repo with no code skips the runtime contract, records why, and attests against the plan text", async () => {
  const dir = repo("greenfield", SPEC);
  const run = create("greenfield", dir);
  assert.match(run.runtime_skipped?.reason ?? "", /^no code at the reviewed revision \(.*\.claude\/specs\/relay\.md.*all plan, spec or doc files\): there is no code to deploy, so findings are adjudicated and fixes attested against the plan text$/);
  assert.deepEqual(run.runtime_skipped.requested, {});
  const state = tools.get_run.run({ run_id: run.run_id });
  assert.equal(state.runtime, undefined, "no OrbStack evidence contract");
  assert.equal(state.runtime_baseline, undefined);
  assert.equal(state.runtime_skipped.reason, run.runtime_skipped.reason);
  assert.equal(tools.status.run({ run_id: run.run_id }).runtime_skipped.reason, run.runtime_skipped.reason);
  await assert.rejects(async () => tools.start_deployment.run({ run_id: run.run_id }), /no OrbStack evidence contract: create_run skipped the runtime path \(no code at the reviewed revision/);

  // adjudicate on plan-text evidence, land the fix, attest it in prose, advance
  const f = tools.ledger_add.run({ run_id: run.run_id, severity: "MAJOR", description: "step 2 never acks the wake-up", lane: "codex", ...claim });
  tools.adjudicate.run({ run_id: run.run_id, finding_id: f.id, disposition: "ADOPTED", evidence: "plan step 2 has no ack" });
  tools.adjudicate.run({ run_id: run.run_id, finding_id: f.id, disposition: "ADOPTED", force: true, cycle_fixed: 1, note: "fix landed" });
  const task = tools.assign_task.run({ run_id: run.run_id, lane: "claude", kind: "attest", finding_ids: [f.id] });
  const prompt = fs.readFileSync(task.prompt_file, "utf8");
  assert.match(prompt, /This plan review has no deployment \(no code at the reviewed revision/);
  assert.match(prompt, /FIXED means the plan as it stands now resolves the original claim/);
  assert.doesNotMatch(prompt, /This run has a deployment/);
  fs.writeFileSync(task.output_file, `ATTEST ${f.id}: FIXED — plan step 2 now acks the wake-up before replying\n`);
  tools.record_result.run({ run_id: run.run_id, lane: "claude", kind: "attest", task_id: task.task_id, exit_code: 0 });
  const after = tools.get_run.run({ run_id: run.run_id }).findings.find((x) => x.id === f.id);
  assert.ok(after.attestations.some((a) => a.lane === "claude" && a.stance === "FIXED"), "the prose FIXED is recorded");
  const next = tools.next_cycle.run({ run_id: run.run_id });
  assert.equal(tools.get_run.run({ run_id: run.run_id }).cycle, 2, JSON.stringify(next));
});

test("a plan review of a repo with code keeps the contract: prose adjudication is refused", () => {
  const dir = repo("with-code", { ...SPEC, "src/relay.js": "export const relay = 1;\n" });
  const run = create("with-code", dir);
  assert.equal(run.runtime_skipped, undefined);
  const state = tools.get_run.run({ run_id: run.run_id });
  assert.deepEqual(state.runtime, {});
  assert.equal(state.runtime_skipped, undefined);
  const f = tools.ledger_add.run({ run_id: run.run_id, severity: "MAJOR", description: "relay drops replies", lane: "codex", ...claim });
  assert.throws(() => tools.adjudicate.run({ run_id: run.run_id, finding_id: f.id, disposition: "ADOPTED", evidence: "read relay.js" }), /needs verified OrbStack evidence/);
});

test("a PR review of a repo with no code keeps the contract (only the plan stage skips it)", () => {
  const dir = repo("pr-stage", SPEC);
  const run = create("pr-stage", dir, { skeleton_stage: "pr" });
  assert.equal(run.runtime_skipped, undefined);
  assert.deepEqual(tools.get_run.run({ run_id: run.run_id }).runtime, {});
});

const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
// each review lane hands in a structured review (findings[lane] or none); an attack lane its ranked attacks
async function reviewAll(run_id, run, tag, findings = {}) {
  for (const lane of Object.keys(run.lanes)) {
    const prompt = path.join(root, `${tag}-${lane}.prompt.md`);
    fs.writeFileSync(prompt, "Review the saved plan\n");
    const assigned = await tools.assign_task.run({ run_id, lane, prompt_file: prompt });
    const rev = JSON.parse(fs.readFileSync(assigned.lane_config, "utf8")).target?.snapshot ?? "rev-1";
    const mine = findings[lane] ?? [];
    const must = mine.filter((f) => ["CRITICAL", "MAJOR"].includes(f.severity)).length;
    fs.writeFileSync(assigned.output_file, lane.endsWith("attack") ? "1. attack\n"
      : `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: rev, findings: mine })}\n${must ? `VERDICT: FIX-FIRST (${must} must-fix)` : "VERDICT: SHIP"}\n`);
    await tools.record_result.run({ run_id, lane });
  }
}
const noReceiptAsk = (next) => assert.doesNotMatch(JSON.stringify(next), /run_claim_check|start_deployment|runtime_evidence|OrbStack/, "a skipped run never asks for a receipt");

test("next_action drives a skipped run from review to next_cycle on plan-text evidence, never asking for a receipt", async () => {
  const dir = repo("driven", { ...SPEC, ".claude/specs/relay.plan.md": "# plan\n2. reply\n" });
  const run = create("driven", dir, { gate_rule: "consensus" });
  assert.ok(run.runtime_skipped);
  await reviewAll(run.run_id, run, "driven", { codex: [{ local_id: "D1", severity: "MAJOR", realism: "EXPECTED", description: "step 2 never acks the wake-up", ...claim }] });
  const f = tools.ledger_add.run({ run_id: run.run_id, severity: "MAJOR", description: "step 2 never acks the wake-up", lane: "codex", ...claim });
  tools.reconcile_review.run({ run_id: run.run_id, lane: "codex", resolutions: [{ local_id: "D1", disposition: "new", finding_id: f.id, evidence: "plan step 2" }] });

  // cross-examination: the other lane attests the claim in prose
  let next = tools.next_action.run({ run_id: run.run_id });
  noReceiptAsk(next);
  const cross = next.now.find((a) => a.tool === "assign_task" && a.args.kind === "attest");
  assert.deepEqual(cross.args.finding_ids, [f.id]);
  let task = tools.assign_task.run(cross.args);
  fs.writeFileSync(task.output_file, `ATTEST ${f.id}: CONFIRM — relay.plan.md step 2 replies without an ack\n`);
  tools.record_result.run({ run_id: run.run_id, lane: cross.args.lane, kind: "attest", task_id: task.task_id, exit_code: 0 });

  // consensus settles it on that evidenced CONFIRM
  next = tools.next_action.run({ run_id: run.run_id });
  noReceiptAsk(next);
  assert.ok(next.now.some((a) => a.tool === "apply_consensus"), JSON.stringify(next.now));
  const settled = tools.apply_consensus.run({ run_id: run.run_id });
  assert.ok(settled.adopted.includes(f.id), JSON.stringify(settled));

  // land the fix; the fix attestation is plan text too
  tools.adjudicate.run({ run_id: run.run_id, finding_id: f.id, disposition: "ADOPTED", force: true, cycle_fixed: 1, note: "plan step 2 now acks" });
  next = tools.next_action.run({ run_id: run.run_id });
  noReceiptAsk(next);
  const fixAttest = next.now.find((a) => a.tool === "assign_task" && a.args.kind === "attest") ?? next.waiting?.find((w) => w.tool === "assign_task");
  assert.ok(fixAttest, JSON.stringify(next));
  task = tools.assign_task.run(fixAttest.args);
  assert.match(fs.readFileSync(task.prompt_file, "utf8"), /This plan review has no deployment/);
  fs.writeFileSync(task.output_file, `ATTEST ${f.id}: FIXED — relay.plan.md step 2 now acks before replying\n`);
  tools.record_result.run({ run_id: run.run_id, lane: fixAttest.args.lane, kind: "attest", task_id: task.task_id, exit_code: 0, ...(fixAttest.args.force ? { force: true } : {}) });

  next = tools.next_action.run({ run_id: run.run_id });
  noReceiptAsk(next);
  assert.ok(next.now.some((a) => a.tool === "next_cycle"), JSON.stringify(next.now));
  tools.next_cycle.run({ run_id: run.run_id });
  assert.equal(tools.get_run.run({ run_id: run.run_id }).cycle, 2);
});

test("a repo with no commit yet is skipped too, and a skipped run continues into a diff-only confirmation that stays skipped", async () => {
  const dir = path.join(root, "fresh");
  fs.mkdirSync(path.join(dir, ".claude/specs"), { recursive: true });
  execFileSync("git", ["-C", dir, "init", "-q", "-b", "main"]);
  const plan = path.join(dir, ".claude/specs/relay.plan.md");
  fs.writeFileSync(plan, "# plan\n1. relay\n");
  const config = {
    name: "fresh", base_dir: dir, runtime: {}, mode: "combo", gate_rule: "consensus", confirmation_scope: "diff", cycle_cap: 1, artifact_path: plan,
    lanes: [{ lane: "codex", role: "verify" }, { lane: "claude-blind", role: "discover" }, { lane: "codex-attack", role: "attack" }],
  };
  const prior = tools.create_run.run({ ...config, snapshot: sha(plan) });
  assert.match(prior.runtime_skipped?.reason ?? "", /^no code at the reviewed revision/);
  await reviewAll(prior.run_id, prior, "fresh");
  tools.ledger_add.run({ run_id: prior.run_id, lane: "claude-blind", severity: "MAJOR", description: "relay drops replies", ...claim });
  tools.close_run.run({ run_id: prior.run_id, reason: "cycle cap reached" });
  fs.appendFileSync(plan, "2. ack before replying\n");
  const followup = tools.create_run.run({ ...config, snapshot: sha(plan), carry_from: prior.run_id, continue_confirmation: true });
  assert.ok(followup.runtime_skipped, "the continuation is skipped too");
  assert.equal(followup.warnings, undefined);
  assert.match(followup.plan_diff_cmd ?? "", /diff -u/, "diff-only continuation, not a full re-review");
  tools.close_run.run({ run_id: followup.run_id, reason: "fixture cleanup" });
});
