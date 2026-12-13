// Pins P-4.1 and P-4.2: reviewer 4-stage exposure-vs-recognition funnel validation and arm rollups.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "study-funnel-"));
const stateDir = path.join(tmpRoot, "state");
process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
process.on("exit", () => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const { assignStudyV2 } = await import("../bin/study-roster.mjs");
const { blindEpisodeV2, validateEvaluationV2 } = await import("../bin/study-packet.mjs");
const { analyzeStudyV2 } = await import("../bin/study-analyze.mjs");

const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const protocolDoc = path.join(tmpRoot, "protocol.md");
fs.writeFileSync(protocolDoc, "funnel protocol\n");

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
    study_id: `funnel-study-${counter}`,
    hypothesis: "reviewer stages separate",
    primary_metric: "verified delivery",
    evaluation_protocol: "eval-v2",
    evaluation_protocol_file: protocolDoc,
    evaluation_window_days: 14,
    missing_measurement_policy: "count as failure",
    harness_version: "h-1",
    seed: "22".repeat(32),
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

test("P-4.1 validateEvaluationV2 accepts valid review_funnel objects and hard-refuses invalid enums or non-boolean flags", () => {
  const { study, roots } = makeStudy(["arm-alpha", "arm-beta"], 1);
  closedBuild(roots[0]);
  const packet = blindEpisodeV2(roots[0], study);

  const validFunnels = [
    {
      artifact_exposure: true,
      recognition_outcome: "recognized",
      evidence_generation: "succeeded",
      adjudication_correctness: "correct",
      false_positive_remediation: true,
    },
    {
      artifact_exposure: false,
      recognition_outcome: "not_applicable",
      evidence_generation: "failed",
      adjudication_correctness: "incorrect",
      false_positive_remediation: false,
    },
    {
      artifact_exposure: true,
      recognition_outcome: "missed",
      evidence_generation: "not_applicable",
      adjudication_correctness: "not_applicable",
      false_positive_remediation: false,
    },
  ];
  for (const review_funnel of validFunnels) {
    const ev = baseEvaluation(packet, { review_funnel });
    assert.equal(validateEvaluationV2(packet, ev), ev);
  }

  const invalidCases = [
    ["null review_funnel", null],
    ["array review_funnel", []],
    ["non-boolean artifact_exposure", { ...validFunnels[0], artifact_exposure: "yes" }],
    ["missing artifact_exposure", { ...validFunnels[0], artifact_exposure: undefined }],
    ["invalid recognition_outcome", { ...validFunnels[0], recognition_outcome: "unknown" }],
    ["invalid evidence_generation", { ...validFunnels[0], evidence_generation: "partial" }],
    ["invalid adjudication_correctness", { ...validFunnels[0], adjudication_correctness: "skipped" }],
    ["non-boolean false_positive_remediation", { ...validFunnels[0], false_positive_remediation: 0 }],
    ["missing false_positive_remediation", { ...validFunnels[0], false_positive_remediation: undefined }],
  ];
  for (const [label, review_funnel] of invalidCases) {
    assert.throws(() => validateEvaluationV2(packet, baseEvaluation(packet, { review_funnel })), label);
  }
});

test("P-4.2 analyzeStudyV2 computes exact stage-specific review_funnel rates with numeric 0 vs null on empty denominators", () => {
  const { study, roots } = makeStudy(["arm-mixed", "arm-zero", "arm-exposed-na", "arm-empty"], 6);
  const byArm = (arm) =>
    study.episodes
      .map((ep, idx) => ({ ep, root: roots[idx] }))
      .filter(({ ep }) => ep.arm_id === arm);

  const mixed = byArm("arm-mixed");
  const zero = byArm("arm-zero");
  const exposedNa = byArm("arm-exposed-na");
  const empty = byArm("arm-empty");
  for (const { root } of [...mixed, ...zero, ...exposedNa, ...empty]) closedBuild(root);

  const f1 = {
    artifact_exposure: true,
    recognition_outcome: "recognized",
    evidence_generation: "succeeded",
    adjudication_correctness: "correct",
    false_positive_remediation: true,
  };
  const f2 = {
    artifact_exposure: false,
    recognition_outcome: "not_applicable",
    evidence_generation: "not_applicable",
    adjudication_correctness: "incorrect",
    false_positive_remediation: false,
  };
  const f3 = {
    artifact_exposure: true,
    recognition_outcome: "missed",
    evidence_generation: "failed",
    adjudication_correctness: "not_applicable",
    false_positive_remediation: false,
  };
  const f4 = {
    artifact_exposure: true,
    recognition_outcome: "not_applicable",
    evidence_generation: "not_applicable",
    adjudication_correctness: "not_applicable",
    false_positive_remediation: false,
  };
  const f5 = {
    artifact_exposure: false,
    recognition_outcome: "recognized",
    evidence_generation: "succeeded",
    adjudication_correctness: "correct",
    false_positive_remediation: false,
  };
  recordEvaluation(mixed[0].root, study, { review_funnel: f1 });
  recordEvaluation(mixed[1].root, study, { review_funnel: f2 });
  recordEvaluation(mixed[2].root, study, { review_funnel: f3 });
  recordEvaluation(mixed[3].root, study, { review_funnel: f4 });
  recordEvaluation(mixed[4].root, study, { review_funnel: f5 });
  // mixed[5] evaluated without review_funnel to confirm episode-level null is excluded from denominator.
  recordEvaluation(mixed[5].root, study, {});

  recordEvaluation(zero[0].root, study, {
    review_funnel: {
      artifact_exposure: true,
      recognition_outcome: "missed",
      evidence_generation: "failed",
      adjudication_correctness: "not_applicable",
      false_positive_remediation: false,
    },
  });
  recordEvaluation(zero[1].root, study, {
    review_funnel: {
      artifact_exposure: false,
      recognition_outcome: "not_applicable",
      evidence_generation: "not_applicable",
      adjudication_correctness: "not_applicable",
      false_positive_remediation: false,
    },
  });

  recordEvaluation(exposedNa[0].root, study, {
    review_funnel: {
      artifact_exposure: true,
      recognition_outcome: "not_applicable",
      evidence_generation: "not_applicable",
      adjudication_correctness: "not_applicable",
      false_positive_remediation: false,
    },
  });
  recordEvaluation(exposedNa[1].root, study, {
    review_funnel: {
      artifact_exposure: false,
      recognition_outcome: "recognized",
      evidence_generation: "not_applicable",
      adjudication_correctness: "not_applicable",
      false_positive_remediation: false,
    },
  });

  // arm-empty has zero evaluations with review_funnel.

  const result = analyzeStudyV2(study, path.join(stateDir, "experiments"));
  const rowOf = (ep) => result.episodes.find((r) => r.episode_id === ep.episode_id);

  assert.deepEqual(rowOf(mixed[0].ep).review_funnel, f1);
  assert.deepEqual(rowOf(mixed[1].ep).review_funnel, f2);
  assert.deepEqual(rowOf(mixed[2].ep).review_funnel, f3);
  assert.deepEqual(rowOf(mixed[3].ep).review_funnel, f4);
  assert.deepEqual(rowOf(mixed[4].ep).review_funnel, f5);
  assert.equal(rowOf(mixed[5].ep).review_funnel, null);

  assert.deepEqual(result.arms["arm-mixed"].review_funnel, {
    exposure_rate: 3 / 5,
    recognition_given_exposure_rate: 0.5,
    evidence_generation_rate: 2 / 3,
    adjudication_accuracy: 2 / 3,
    false_positive_remediation_rate: 1 / 5,
  });

  const zeroFunnel = result.arms["arm-zero"].review_funnel;
  assert.equal(zeroFunnel.exposure_rate, 0.5);
  assert.strictEqual(zeroFunnel.recognition_given_exposure_rate, 0);
  assert.strictEqual(zeroFunnel.evidence_generation_rate, 0);
  assert.strictEqual(zeroFunnel.adjudication_accuracy, null);
  assert.strictEqual(zeroFunnel.false_positive_remediation_rate, 0);

  assert.deepEqual(result.arms["arm-exposed-na"].review_funnel, {
    exposure_rate: 0.5,
    recognition_given_exposure_rate: null,
    evidence_generation_rate: null,
    adjudication_accuracy: null,
    false_positive_remediation_rate: 0,
  });

  assert.deepEqual(result.arms["arm-empty"].review_funnel, {
    exposure_rate: null,
    recognition_given_exposure_rate: null,
    evidence_generation_rate: null,
    adjudication_accuracy: null,
    false_positive_remediation_rate: null,
  });
});
