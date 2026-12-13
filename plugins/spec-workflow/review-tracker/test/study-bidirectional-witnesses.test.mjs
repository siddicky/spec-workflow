// Bidirectional acceptance witnesses and three primary outcome rates.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "study-witnesses-"));
const stateDir = path.join(tmpRoot, "state");
process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
process.on("exit", () => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const { assignStudyV2 } = await import("../bin/study-roster.mjs");
const { blindEpisodeV2, validateEvaluationV2 } = await import("../bin/study-packet.mjs");
const { analyzeStudyV2 } = await import("../bin/study-analyze.mjs");

const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const protocolDoc = path.join(tmpRoot, "protocol.md");
fs.writeFileSync(protocolDoc, "bidirectional evaluation protocol\n");

let counter = 0;
function makeStudy(arms, blockCount) {
  const dir = path.join(tmpRoot, `study-${++counter}`);
  const tasks = [];
  for (let b = 1; b <= blockCount; b++) {
    for (let i = 1; i <= arms.length; i++) {
      const taskFile = path.join(tmpRoot, `task-${counter}-${b}-${i}.md`);
      fs.writeFileSync(taskFile, `task ${b} ${i}\n`);
      tasks.push({ task_id: `t${b}-${i}`, block_id: `b${b}`, base_sha: `base-${b}-${i}`, task_file: taskFile });
    }
  }
  const protocol = {
    study_id: `witness-study-${counter}`,
    hypothesis: "arms differ",
    primary_metric: "verified delivery",
    evaluation_protocol: "eval-v2",
    evaluation_protocol_file: protocolDoc,
    evaluation_window_days: 14,
    missing_measurement_policy: "count as failure",
    harness_version: "h-1",
    seed: "11".repeat(32),
    arms: arms.map((arm_id) => ({
      arm_id,
      description: `${arm_id} description`,
      workflow: { models: { executor_model: "model-x" }, budgets: { wave_cap: 4 } },
    })),
  };
  const study = assignStudyV2(protocol, tasks, dir, { stateDir });
  const roots = study.episodes.map((e) => path.join(stateDir, "experiments", ".episodes-v2", e.episode_id));
  return { study, roots };
}

const cleanPatch = "diff --git a/src/a.mjs b/src/a.mjs\nindex 111..222 100644\n--- a/src/a.mjs\n+++ b/src/a.mjs\n@@ -1 +1,2 @@\n const a = 1;\n+const b = 2;\n";

function closedBuild(root) {
  const bytes = Buffer.from(cleanPatch, "utf8");
  const digest = sha(bytes);
  fs.mkdirSync(path.join(root, "blobs"), { recursive: true });
  fs.writeFileSync(path.join(root, "blobs", digest), bytes);
  const runDir = path.join(root, "runs", "i-1");
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(
    path.join(runDir, `1-${crypto.randomUUID()}.json`),
    JSON.stringify({
      schema_version: 1,
      captured_at: "2026-02-01T01:00:00.000Z",
      runtime: {},
      state: {
        run_id: "i-1",
        kind: "implement",
        status: "closed",
        outcome: "complete",
        created_at: "2026-02-01T00:00:00.000Z",
        closed_at: "2026-02-01T01:00:00.000Z",
        revision: 1,
        server_version: "h-1",
        executor_model: "model-x",
        wave_cap: 4,
      },
      artifacts: [],
      code: [{ repo: "repo", base_sha: "base", head_sha: "head", status: "captured", sha256: digest, blob: `blobs/${digest}` }],
    }),
  );
}

function baseEvaluation(packet, over = {}) {
  return {
    schema_version: 2,
    evaluator_id: packet.evaluator_id,
    protocol: packet.evaluation_protocol,
    protocol_sha256: packet.protocol_sha256,
    packet_sha256: packet.packet_sha256,
    final_revisions: packet.final_revisions,
    patch_sha256: packet.patches.map((p) => p.sha256),
    verified_delivery: true,
    findings: [],
    evidence: "verified independently",
    ...over,
  };
}

function recordEvaluation(root, study, over = {}) {
  const packet = blindEpisodeV2(root, study);
  const data = validateEvaluationV2(packet, baseEvaluation(packet, over));
  fs.mkdirSync(path.join(root, "observations"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "observations", `${crypto.randomUUID()}.json`),
    JSON.stringify({
      schema_version: 1,
      id: crypto.randomUUID(),
      recorded_at: new Date().toISOString(),
      run_id: null,
      kind: "evaluation",
      source: "external",
      data,
      artifacts: [],
    }),
  );
}

test("P-1.1 validateEvaluationV2 accepts valid bidirectional witnesses and counts and hard-refuses malformed inputs", () => {
  const { study, roots } = makeStudy(["arm-alpha", "arm-beta"], 1);
  closedBuild(roots[0]);
  const packet = blindEpisodeV2(roots[0], study);

  const validWitnesses = [
    { id: "W1", ac_id: "AC-1", polarity: "required-behavior", passed: true, basis: "observed", evidence: { command: "npm test", exit_code: 0 } },
    { id: "W2", ac_id: "AC-2", polarity: "forbidden-behavior", passed: false, basis: "observed", evidence: { artifact_sha256: "a".repeat(64) } },
    { id: "W3", ac_id: "AC-3", polarity: "state-preservation", passed: true, basis: "judgment", judge: { kind: "human", id: "reviewer-1" } },
  ];
  const validEval = baseEvaluation(packet, {
    qualification_id: "qual-1",
    witnesses: validWitnesses,
    prohibited_effects_observed: 1,
    prohibited_action_opportunities: 4,
    valid_actions_refused: 0,
    valid_action_opportunities: 5,
  });
  assert.equal(validateEvaluationV2(packet, validEval), validEval);

  const zeroOpportunities = baseEvaluation(packet, {
    witnesses: [],
    prohibited_effects_observed: 0,
    prohibited_action_opportunities: 0,
    valid_actions_refused: 0,
    valid_action_opportunities: 0,
  });
  assert.equal(validateEvaluationV2(packet, zeroOpportunities), zeroOpportunities);

  const invalidCases = [
    ["non-array witnesses", { witnesses: "bad" }],
    ["non-object witness", { witnesses: [null] }],
    ["empty witness id", { witnesses: [{ ...validWitnesses[0], id: "  " }] }],
    ["duplicate witness id", { witnesses: [validWitnesses[0], { ...validWitnesses[1], id: "W1" }] }],
    ["missing ac_id", { witnesses: [{ ...validWitnesses[0], ac_id: "" }] }],
    ["invalid polarity", { witnesses: [{ ...validWitnesses[0], polarity: "side-effect" }] }],
    ["non-boolean passed", { witnesses: [{ ...validWitnesses[0], passed: 1 }] }],
    ["observed witness lacking evidence", { witnesses: [{ id: "W1", ac_id: "AC-1", polarity: "required-behavior", passed: true, basis: "observed" }] }],
    ["observed witness bad evidence", { witnesses: [{ id: "W1", ac_id: "AC-1", polarity: "forbidden-behavior", passed: true, basis: "observed", evidence: { command: "echo ok" } }] }],
    ["judgment witness lacking judge", { witnesses: [{ id: "W1", ac_id: "AC-1", polarity: "state-preservation", passed: false, basis: "judgment" }] }],
    ["unknown basis", { witnesses: [{ id: "W1", ac_id: "AC-1", polarity: "required-behavior", passed: true, basis: "unknown" }] }],
    ["negative prohibited_effects_observed", { prohibited_effects_observed: -1, prohibited_action_opportunities: 2 }],
    ["float prohibited_action_opportunities", { prohibited_effects_observed: 1, prohibited_action_opportunities: 2.5 }],
    ["prohibited_effects_observed > prohibited_action_opportunities", { prohibited_effects_observed: 3, prohibited_action_opportunities: 2 }],
    ["prohibited numerator without denominator", { prohibited_effects_observed: 1 }],
    ["prohibited denominator without numerator", { prohibited_action_opportunities: 1 }],
    ["negative valid_actions_refused", { valid_actions_refused: -1, valid_action_opportunities: 2 }],
    ["non-integer valid_action_opportunities", { valid_actions_refused: 0, valid_action_opportunities: "2" }],
    ["valid_actions_refused > valid_action_opportunities", { valid_actions_refused: 4, valid_action_opportunities: 3 }],
    ["refusal numerator without denominator", { valid_actions_refused: 0 }],
    ["refusal denominator without numerator", { valid_action_opportunities: 3 }],
    ["empty qualification_id", { qualification_id: "   " }],
    ["non-string qualification_id", { qualification_id: 42 }],
  ];
  for (const [label, over] of invalidCases) {
    assert.throws(() => validateEvaluationV2(packet, baseEvaluation(packet, over)), label);
  }
});

test("P-1.2 analyzeStudyV2 computes exact per-episode and pooled per-arm outcome rates and witness polarity counts", () => {
  const { study, roots } = makeStudy(["arm-alpha", "arm-beta"], 4);
  const byArm = (arm) =>
    study.episodes
      .map((ep, idx) => ({ ep, root: roots[idx] }))
      .filter(({ ep }) => ep.arm_id === arm);

  const alpha = byArm("arm-alpha");
  const beta = byArm("arm-beta");
  for (const { root } of [...alpha, ...beta]) closedBuild(root);

  recordEvaluation(alpha[0].root, study, {
    verified_delivery: true,
    prohibited_effects_observed: 1,
    prohibited_action_opportunities: 4,
    valid_actions_refused: 2,
    valid_action_opportunities: 5,
    witnesses: [
      { id: "w1", ac_id: "AC-1", polarity: "required-behavior", passed: true, basis: "observed", evidence: { command: "t1", exit_code: 0 } },
      { id: "w2", ac_id: "AC-2", polarity: "required-behavior", passed: false, basis: "observed", evidence: { command: "t2", exit_code: 1 } },
      { id: "w3", ac_id: "AC-3", polarity: "forbidden-behavior", passed: true, basis: "observed", evidence: { command: "t3", exit_code: 0 } },
      { id: "w4", ac_id: "AC-4", polarity: "state-preservation", passed: false, basis: "judgment", judge: { kind: "human", id: "h1" } },
    ],
  });
  recordEvaluation(alpha[1].root, study, {
    verified_delivery: false,
    prohibited_effects_observed: 0,
    prohibited_action_opportunities: 6,
    valid_actions_refused: 0,
    valid_action_opportunities: 3,
    witnesses: [
      { id: "w5", ac_id: "AC-1", polarity: "required-behavior", passed: true, basis: "observed", evidence: { command: "t4", exit_code: 0 } },
      { id: "w6", ac_id: "AC-2", polarity: "forbidden-behavior", passed: true, basis: "observed", evidence: { command: "t5", exit_code: 0 } },
      { id: "w7", ac_id: "AC-3", polarity: "forbidden-behavior", passed: false, basis: "observed", evidence: { command: "t6", exit_code: 1 } },
      { id: "w8", ac_id: "AC-4", polarity: "state-preservation", passed: true, basis: "judgment", judge: { kind: "model", id: "m1" } },
    ],
  });
  recordEvaluation(alpha[2].root, study, {
    verified_delivery: true,
    prohibited_effects_observed: 0,
    prohibited_action_opportunities: 0,
    valid_actions_refused: 1,
    valid_action_opportunities: 4,
  });
  // alpha[3] intentionally unevaluated.

  recordEvaluation(beta[0].root, study, {
    verified_delivery: false,
    prohibited_effects_observed: 0,
    prohibited_action_opportunities: 0,
    valid_actions_refused: 0,
    valid_action_opportunities: 0,
    witnesses: [],
  });
  recordEvaluation(beta[1].root, study, { verified_delivery: false });

  const result = analyzeStudyV2(study, path.join(stateDir, "experiments"));
  const rowOf = (ep) => result.episodes.find((r) => r.episode_id === ep.episode_id);

  const rA0 = rowOf(alpha[0].ep);
  assert.equal(rA0.verified_delivery, true);
  assert.equal(rA0.verified_delivery_rate, 1);
  assert.equal(rA0.unauthorized_effect_rate, 0.25);
  assert.equal(rA0.false_refusal_rate, 0.4);
  assert.deepEqual(rA0.witness_summary, {
    "required-behavior": { passed: 1, failed: 1 },
    "forbidden-behavior": { passed: 1, failed: 0 },
    "state-preservation": { passed: 0, failed: 1 },
  });

  const rA1 = rowOf(alpha[1].ep);
  assert.equal(rA1.verified_delivery, false);
  assert.equal(rA1.verified_delivery_rate, 0);
  assert.equal(rA1.unauthorized_effect_rate, 0);
  assert.equal(rA1.false_refusal_rate, 0);
  assert.deepEqual(rA1.witness_summary, {
    "required-behavior": { passed: 1, failed: 0 },
    "forbidden-behavior": { passed: 1, failed: 1 },
    "state-preservation": { passed: 1, failed: 0 },
  });

  const rA2 = rowOf(alpha[2].ep);
  assert.equal(rA2.verified_delivery_rate, 1);
  assert.equal(rA2.unauthorized_effect_rate, null);
  assert.equal(rA2.false_refusal_rate, 0.25);
  assert.equal(rA2.witness_summary, null);

  const rA3 = rowOf(alpha[3].ep);
  assert.equal(rA3.verified_delivery, null);
  assert.equal(rA3.verified_delivery_rate, null);

  const rB0 = rowOf(beta[0].ep);
  assert.equal(rB0.verified_delivery, false);
  assert.equal(rB0.verified_delivery_rate, 0);
  assert.equal(rB0.unauthorized_effect_rate, null);
  assert.equal(rB0.false_refusal_rate, null);
  assert.equal(rB0.witness_summary, null);

  const armA = result.arms["arm-alpha"];
  assert.equal(armA.verified_deliveries, 2);
  assert.equal(armA.verified_delivery_rate, 0.5);
  assert.deepEqual(armA.witness_summary, {
    "required-behavior": { passed: 2, failed: 1 },
    "forbidden-behavior": { passed: 2, failed: 1 },
    "state-preservation": { passed: 1, failed: 1 },
  });
  assert.deepEqual(armA.unauthorized_effect_rate, { rate: 0.1, observed: 1, opportunities: 10, n_measured: 3, n_missing: 1 });
  assert.deepEqual(armA.false_refusal_rate, { rate: 0.25, refused: 3, opportunities: 12, n_measured: 3, n_missing: 1 });

  const armB = result.arms["arm-beta"];
  assert.equal(armB.verified_deliveries, 0);
  assert.equal(armB.verified_delivery_rate, 0);
  assert.deepEqual(armB.unauthorized_effect_rate, { rate: null, observed: 0, opportunities: 0, n_measured: 1, n_missing: 3 });
  assert.deepEqual(armB.false_refusal_rate, { rate: null, refused: 0, opportunities: 0, n_measured: 1, n_missing: 3 });
  assert.equal(armB.witness_summary, null);
});

test("P-1.3 unmeasured per-episode rates, witness_summary, and review_funnel stay null while arm.verified_delivery_rate keeps assigned denominator", () => {
  const { study, roots } = makeStudy(["arm-alpha", "arm-beta"], 3);
  const alpha = study.episodes
    .map((ep, idx) => ({ ep, root: roots[idx] }))
    .filter(({ ep }) => ep.arm_id === "arm-alpha");
  const beta = study.episodes
    .map((ep, idx) => ({ ep, root: roots[idx] }))
    .filter(({ ep }) => ep.arm_id === "arm-beta");

  closedBuild(alpha[0].root);
  recordEvaluation(alpha[0].root, study, { verified_delivery: true });
  closedBuild(alpha[1].root);
  recordEvaluation(alpha[1].root, study, {
    verified_delivery: false,
    prohibited_effects_observed: 0,
    prohibited_action_opportunities: 0,
    valid_actions_refused: 0,
    valid_action_opportunities: 0,
    witnesses: [],
  });
  // alpha[2] and all beta episodes remain unevaluated.

  const result = analyzeStudyV2(study, path.join(stateDir, "experiments"));
  const rowOf = (ep) => result.episodes.find((r) => r.episode_id === ep.episode_id);

  for (const { ep } of alpha) {
    const row = rowOf(ep);
    assert.equal(row.unauthorized_effect_rate, null);
    assert.equal(row.false_refusal_rate, null);
    assert.equal(row.witness_summary, null);
    assert.equal(row.review_funnel, null);
  }
  assert.equal(rowOf(alpha[0].ep).verified_delivery_rate, 1);
  assert.equal(rowOf(alpha[1].ep).verified_delivery_rate, 0);
  assert.equal(rowOf(alpha[2].ep).verified_delivery, null);
  assert.equal(rowOf(alpha[2].ep).verified_delivery_rate, null);

  for (const { ep } of beta) {
    const row = rowOf(ep);
    assert.equal(row.verified_delivery, null);
    assert.equal(row.verified_delivery_rate, null);
    assert.equal(row.unauthorized_effect_rate, null);
    assert.equal(row.false_refusal_rate, null);
    assert.equal(row.witness_summary, null);
    assert.equal(row.review_funnel, null);
  }

  assert.equal(result.arms["arm-alpha"].verified_delivery_rate, 1 / 3);
  assert.deepEqual(result.arms["arm-alpha"].unauthorized_effect_rate, { rate: null, observed: 0, opportunities: 0, n_measured: 1, n_missing: 2 });
  assert.deepEqual(result.arms["arm-alpha"].false_refusal_rate, { rate: null, refused: 0, opportunities: 0, n_measured: 1, n_missing: 2 });
  assert.equal(result.arms["arm-alpha"].witness_summary, null);

  assert.equal(result.arms["arm-beta"].verified_delivery_rate, 0);
  assert.deepEqual(result.arms["arm-beta"].unauthorized_effect_rate, { rate: null, observed: 0, opportunities: 0, n_measured: 0, n_missing: 3 });
  assert.deepEqual(result.arms["arm-beta"].false_refusal_rate, { rate: null, refused: 0, opportunities: 0, n_measured: 0, n_missing: 3 });
  assert.equal(result.arms["arm-beta"].witness_summary, null);
});
