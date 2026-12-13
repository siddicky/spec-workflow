// Pins P-5.1 and P-5.2: joint treatment identity digest and observed treatment drift departures.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const { assignStudyV2 } = await import("../bin/study-roster.mjs");
const { analyzeStudyV2 } = await import("../bin/study-analyze.mjs");

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
function independentCanonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${Array.from(value, (item) => (item === undefined || typeof item === "function" || typeof item === "symbol" ? "null" : independentCanonicalJson(item))).join(",")}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined && typeof value[k] !== "function" && typeof value[k] !== "symbol")
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${independentCanonicalJson(value[k])}`).join(",")}}`;
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "study-treat-"));
const stateDir = path.join(tmpRoot, "state");
process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
process.on("exit", () => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const protocolDoc = path.join(tmpRoot, "protocol.md");
fs.writeFileSync(protocolDoc, "evaluation protocol\n");
let counter = 0;

function makeStudy(arms, harness_version = "h-1.0") {
  const id = ++counter;
  const dir = path.join(tmpRoot, `study-${id}`);
  const protocol = {
    study_id: `treat-study-${id}`,
    hypothesis: "arms differ",
    primary_metric: "verified_delivery",
    evaluation_protocol: "eval-v2",
    evaluation_protocol_file: protocolDoc,
    evaluation_window_days: 14,
    missing_measurement_policy: "count as failure",
    harness_version,
    seed: "03".repeat(32),
    arms,
  };
  const tasks = arms.map((_, i) => ({ task_id: `t-${i + 1}`, block_id: "b-1", base_sha: "1".repeat(40) }));
  const study = assignStudyV2(protocol, tasks, dir, { stateDir });
  return { study, dir, protocol };
}

function addEpisodeEvidence(episodeId, { buildState, calls = [] }) {
  const root = path.join(stateDir, "experiments", ".episodes-v2", episodeId);
  const artifacts = [];
  const lanes = {};
  for (const c of calls) {
    const errFile = `/tmp/p/${c.attempt}.err`;
    const telemetry = JSON.stringify({
      provider: c.provider,
      usage: { input_tokens: 10, output_tokens: 2 },
    });
    const header = `companion: task model=${c.model ?? "m1"}${c.effort ? ` effort=${c.effort}` : ""}\nSPEC_FLOW_TELEMETRY ${telemetry}\n`;
    const bytes = Buffer.from(header, "utf8");
    const digest = sha256(bytes);
    fs.mkdirSync(path.join(root, "blobs"), { recursive: true });
    fs.writeFileSync(path.join(root, "blobs", digest), bytes);
    artifacts.push({ path: errFile, status: "captured", sha256: digest, blob: `blobs/${digest}`, bytes: bytes.length });
    if (c.role === "executor") {
      const outDir = `/tmp/p/out-${c.attempt}`;
      const resultFile = path.join(outDir, "result.json");
      const resBytes = Buffer.from(JSON.stringify({ iter: 1, executor_exit: 0, executor_started_at: "2026-01-01T00:00:00Z", executor_finished_at: "2026-01-01T00:01:00Z" }), "utf8");
      const resDigest = sha256(resBytes);
      fs.writeFileSync(path.join(root, "blobs", resDigest), resBytes);
      artifacts.push({ path: resultFile, status: "captured", sha256: resDigest, blob: `blobs/${resDigest}`, bytes: resBytes.length });
      lanes.push({ id: c.lane, attempt_id: c.attempt, out_dir: outDir, assigned_at: "2026-01-01T00:00:00Z", current_iter: 1 });
    } else {
      lanes[c.lane] = {
        role: c.role ?? "reviewer",
        results: [{ cycle: 1, returned_at: "2026-01-01T00:01:00Z", task: { attempt_id: c.attempt, prompt_file: `/tmp/p/${c.attempt}.md`, err_file: errFile, assigned_at: "2026-01-01T00:00:00Z" } }],
      };
    }
  }
  const runDir = path.join(root, "runs", "i-1");
  fs.mkdirSync(runDir, { recursive: true });
  const state = {
    run_id: "i-1",
    kind: "implement",
    status: "closed",
    outcome: "complete",
    created_at: "2026-01-01T00:00:00.000Z",
    closed_at: "2026-01-01T01:00:00.000Z",
    revision: 1,
    server_version: "h-1.0",
    ...buildState,
    ...(Object.keys(lanes).length ? { lanes } : {}),
  };
  fs.writeFileSync(
    path.join(runDir, `1-${crypto.randomUUID()}.json`),
    JSON.stringify({ schema_version: 1, captured_at: state.closed_at, runtime: {}, state, artifacts, code: [] }),
  );
}

function addExecutorResultEvidence(episodeId, { buildState, provider, effort }) {
  const root = path.join(stateDir, "experiments", ".episodes-v2", episodeId);
  const outDir = `/tmp/exec-${episodeId}`;
  const errFile = path.join(outDir, "executor.err");
  const resultFile = path.join(outDir, "result.json");
  fs.mkdirSync(path.join(root, "blobs"), { recursive: true });

  const errText = `companion: task model=m1${effort ? ` effort=${effort}` : ""}\nSPEC_FLOW_TELEMETRY ${JSON.stringify({ provider, usage: { input_tokens: 5 } })}\n`;
  const errBytes = Buffer.from(errText, "utf8");
  const errSha = sha256(errBytes);
  fs.writeFileSync(path.join(root, "blobs", errSha), errBytes);

  const resBytes = Buffer.from(JSON.stringify({ iter: 1, executor_exit: 0, executor_started_at: "2026-01-01T00:00:00Z", executor_finished_at: "2026-01-01T00:01:00Z" }), "utf8");
  const resSha = sha256(resBytes);
  fs.writeFileSync(path.join(root, "blobs", resSha), resBytes);

  const runDir = path.join(root, "runs", "i-1");
  fs.mkdirSync(runDir, { recursive: true });
  const state = {
    run_id: "i-1",
    kind: "implement",
    status: "closed",
    outcome: "complete",
    created_at: "2026-01-01T00:00:00.000Z",
    closed_at: "2026-01-01T01:00:00.000Z",
    revision: 1,
    server_version: "h-1.0",
    ...buildState,
    lanes: [{ id: "L-1", attempt_id: "att-1", out_dir: outDir, assigned_at: "2026-01-01T00:00:00Z", current_iter: 1 }],
  };
  fs.writeFileSync(
    path.join(runDir, `1-${crypto.randomUUID()}.json`),
    JSON.stringify({
      schema_version: 1,
      captured_at: state.closed_at,
      runtime: {},
      state,
      artifacts: [
        { path: errFile, status: "captured", sha256: errSha, blob: `blobs/${errSha}`, bytes: errBytes.length },
        { path: resultFile, status: "captured", sha256: resSha, blob: `blobs/${resSha}`, bytes: resBytes.length },
      ],
      code: [],
    }),
  );
}

test("P-5.1 assignStudyV2 and analyzeStudyV2 compute deterministic key-order-invariant treatment_digest distinguishing non-treatment workflow keys without mutating arms or manifests", () => {
  const sharedTreatment = {
    provider: "anthropic",
    harness: "claude",
    harness_version: "h-1.0",
    reasoning_effort: "high",
    budget: { wave_cap: 4, custom_runner_cap: 20 },
  };
  const arms = [
    {
      arm_id: "arm-seeded",
      description: "seeded generator",
      workflow: {
        models: { executor_model: "m1" },
        budgets: { wave_cap: 4 },
        treatment: sharedTreatment,
        test_generation: "seeded",
      },
    },
    {
      arm_id: "arm-pbt-variant",
      description: "pbt generator",
      workflow: {
        test_generation: "property-based",
        treatment: {
          budget: { custom_runner_cap: 20, wave_cap: 4 },
          reasoning_effort: "high",
          harness_version: "h-1.0",
          harness: "claude",
          provider: "anthropic",
        },
        budgets: { wave_cap: 4 },
        models: { executor_model: "m1" },
      },
    },
  ];
  const snapshotArms = structuredClone(arms);
  const { study, dir } = makeStudy(arms, "h-1.0");

  // study.arms, study.protocol.arms, study.json on disk, and episode manifests remain unmutated
  const studyOnDisk = JSON.parse(fs.readFileSync(path.join(dir, "study.json"), "utf8"));
  assert.deepEqual(study.arms, snapshotArms);
  assert.equal(JSON.stringify(studyOnDisk.arms), JSON.stringify(snapshotArms));
  assert.equal(JSON.stringify(studyOnDisk.protocol.arms), JSON.stringify(snapshotArms));
  assert.equal(studyOnDisk.arms.some((a) => "treatment_digest" in a), false);
  assert.equal(studyOnDisk.protocol.arms.some((a) => "treatment_digest" in a), false);
  assert.equal(studyOnDisk.episodes.some((e) => "treatment_digest" in e), false);
  assert.deepEqual(Object.keys(studyOnDisk.arm_treatment_digests).sort(), ["arm-pbt-variant", "arm-seeded"]);
  for (const ep of study.episodes) {
    const manifestPath = path.join(stateDir, "experiments", ".episodes-v2", ep.episode_id, "manifest.json");
    const manifestBytes = fs.readFileSync(manifestPath);
    assert.equal(sha256(manifestBytes), ep.manifest_sha256);
    const manifest = JSON.parse(manifestBytes.toString("utf8"));
    assert.equal("treatment_digest" in manifest, false);
    assert.equal(JSON.stringify(manifest.workflow), JSON.stringify(snapshotArms.find((a) => a.arm_id === ep.arm_id).workflow));
    const localManifestPath = path.join(dir, `${ep.episode_id}.experiment.json`);
    const localManifestBytes = fs.readFileSync(localManifestPath);
    assert.equal(sha256(localManifestBytes), ep.manifest_sha256);
    assert.equal("treatment_digest" in JSON.parse(localManifestBytes.toString("utf8")), false);
  }

  // Independent expected digest verification (without importing study-canonical.mjs)
  const expectedSeeded = sha256(independentCanonicalJson({ workflow: snapshotArms[0].workflow, harness_version: "h-1.0" }));
  const expectedPbt = sha256(independentCanonicalJson({ workflow: snapshotArms[1].workflow, harness_version: "h-1.0" }));
  assert.notEqual(expectedSeeded, expectedPbt, "arms differing only in test_generation must have distinct treatment_digest");
  assert.equal(study.arm_treatment_digests["arm-seeded"], expectedSeeded);
  assert.equal(study.arm_treatment_digests["arm-pbt-variant"], expectedPbt);
  assert.deepEqual(studyOnDisk.arm_treatment_digests, study.arm_treatment_digests);

  // Key-order invariance: re-ordered keys with identical test_generation produce the exact same digest in both assignStudyV2 and analyzeStudyV2
  const reorderedSameArm = {
    arm_id: "arm-seeded",
    description: "seeded generator",
    workflow: {
      test_generation: "seeded",
      treatment: {
        budget: { custom_runner_cap: 20, wave_cap: 4 },
        reasoning_effort: "high",
        harness_version: "h-1.0",
        harness: "claude",
        provider: "anthropic",
      },
      budgets: { wave_cap: 4 },
      models: { executor_model: "m1" },
    },
  };
  const s2 = makeStudy([reorderedSameArm, arms[1]], "h-1.0");
  assert.equal(s2.study.arm_treatment_digests["arm-seeded"], expectedSeeded);
  const analysis2 = analyzeStudyV2(s2.study, path.join(stateDir, "experiments"));
  assert.equal(analysis2.arms["arm-seeded"].treatment_digest, expectedSeeded);

  // analyzeStudyV2 emits matching treatment_digest on arms[arm_id]
  const analysis = analyzeStudyV2(study, path.join(stateDir, "experiments"));
  assert.equal(analysis.arms["arm-seeded"].treatment_digest, expectedSeeded);
  assert.equal(analysis.arms["arm-pbt-variant"].treatment_digest, expectedPbt);
  assert.notEqual(analysis.arms["arm-seeded"].treatment_digest, analysis.arms["arm-pbt-variant"].treatment_digest);

  // Arms without workflow.treatment still get unconditional treatment_digest, and changing protocol.harness_version changes it
  const legacyArms = [
    { arm_id: "arm-legacy-a", description: "legacy arm a", workflow: { models: { executor_model: "m1" }, budgets: { wave_cap: 4 }, recovery_prompt: "v1" } },
    { arm_id: "arm-legacy-b", description: "legacy arm b", workflow: { models: { executor_model: "m1" }, budgets: { wave_cap: 4 }, recovery_prompt: "v2" } },
  ];
  const sLegacy1 = makeStudy(legacyArms, "h-1.0");
  const sLegacy2 = makeStudy(legacyArms, "h-2.0");
  const expectedLegacy1A = sha256(independentCanonicalJson({ workflow: legacyArms[0].workflow, harness_version: "h-1.0" }));
  const expectedLegacy2A = sha256(independentCanonicalJson({ workflow: legacyArms[0].workflow, harness_version: "h-2.0" }));
  assert.notEqual(expectedLegacy1A, expectedLegacy2A);
  assert.equal(sLegacy1.study.arm_treatment_digests["arm-legacy-a"], expectedLegacy1A);
  assert.equal(sLegacy2.study.arm_treatment_digests["arm-legacy-a"], expectedLegacy2A);
  assert.notEqual(sLegacy1.study.arm_treatment_digests["arm-legacy-a"], sLegacy1.study.arm_treatment_digests["arm-legacy-b"]);
  assert.equal(analyzeStudyV2(sLegacy1.study, path.join(stateDir, "experiments")).arms["arm-legacy-a"].treatment_digest, expectedLegacy1A);
  assert.equal(analyzeStudyV2(sLegacy2.study, path.join(stateDir, "experiments")).arms["arm-legacy-a"].treatment_digest, expectedLegacy2A);

  // Refusals for malformed treatment fields
  const invalidTreatments = [
    ["non-object treatment", "not-an-object"],
    ["null treatment", null],
    ["array treatment", ["anthropic"]],
    ["non-string provider", { provider: 123 }],
    ["empty provider", { provider: "" }],
    ["non-string harness", { harness: null }],
    ["whitespace harness", { harness: "   " }],
    ["non-string harness_version", { harness_version: 1 }],
    ["non-string reasoning_effort", { reasoning_effort: false }],
    ["non-object budget", { budget: "high" }],
    ["null budget", { budget: null }],
    ["array budget", { budget: [] }],
  ];
  for (const [label, badTreatment] of invalidTreatments) {
    const badDir = path.join(tmpRoot, `bad-treat-${++counter}`);
    const badArms = [
      { arm_id: "arm-valid-1", description: "valid arm", workflow: { models: { executor_model: "m" }, budgets: { wave_cap: 2 }, treatment: badTreatment } },
      { arm_id: "arm-valid-2", description: "valid arm 2", workflow: { models: { executor_model: "m" }, budgets: { wave_cap: 2 } } },
    ];
    assert.throws(
      () => assignStudyV2({
        study_id: `bad-treat-${counter}`,
        hypothesis: "h",
        primary_metric: "m",
        evaluation_protocol: "e",
        evaluation_protocol_file: protocolDoc,
        evaluation_window_days: 14,
        missing_measurement_policy: "f",
        harness_version: "h-1.0",
        arms: badArms,
      }, [{ task_id: "t1", block_id: "b1", base_sha: "1".repeat(40) }, { task_id: "t2", block_id: "b1", base_sha: "1".repeat(40) }], badDir, { stateDir }),
      /treatment/,
      label,
    );
    assert.equal(fs.existsSync(badDir), false, label);
  }
});

test("P-5.2 analyzeStudyV2 reports zero treatment departures on matching archive and exact single-component departures on drift", () => {
  const baseTreatment = {
    provider: "anthropic",
    harness: "claude",
    harness_version: "h-1.0",
    reasoning_effort: "high",
    budget: { wave_cap: 4, lane_iter_cap: 3, max_lanes: 2, executor_timeout_sec: 300, custom_runner_cap: 99 },
  };
  const makeArms = (treatment = baseTreatment, budgets = { wave_cap: 4 }) => [
    {
      arm_id: "arm-treated",
      description: "treated arm",
      workflow: { models: { executor_model: "m1" }, budgets, treatment },
    },
    {
      arm_id: "arm-control",
      description: "control arm",
      workflow: { models: { executor_model: "m1" }, budgets },
    },
  ];

  // Baseline matching archive -> zero departures (custom_runner_cap is unobservable and ignored even when build carries a differing value)
  const clean = makeStudy(makeArms(), "h-1.0");
  const cleanEp = clean.study.episodes.find((e) => e.arm_id === "arm-treated");
  addExecutorResultEvidence(cleanEp.episode_id, {
    buildState: { executor: "claude", server_version: "h-1.0", executor_model: "m1", executor_effort: "high", wave_cap: 4, lane_iter_cap: 3, max_lanes: 2, executor_timeout_sec: 300, custom_runner_cap: 1 },
    provider: "anthropic",
    effort: "high",
  });
  const cleanAnalysis = analyzeStudyV2(clean.study, path.join(stateDir, "experiments"));
  assert.deepEqual(cleanAnalysis.episodes.find((r) => r.episode_id === cleanEp.episode_id).departures, []);

  // Unobserved null treatment fields do not produce false-positive departures
  const sparse = makeStudy(makeArms(), "h-1.0");
  const sparseEp = sparse.study.episodes.find((e) => e.arm_id === "arm-treated");
  addEpisodeEvidence(sparseEp.episode_id, { buildState: { executor_model: "m1", wave_cap: 4 } });
  const sparseAnalysis = analyzeStudyV2(sparse.study, path.join(stateDir, "experiments"));
  assert.deepEqual(sparseAnalysis.episodes.find((r) => r.episode_id === sparseEp.episode_id).departures, []);

  // Table-driven isolated single-component mismatches
  const cases = [
    {
      label: "provider",
      buildState: { executor: "claude", server_version: "h-1.0", executor_model: "m1", executor_effort: "high", wave_cap: 4, lane_iter_cap: 3 },
      provider: "openai",
      effort: "high",
      expected: ["treatment.provider differs from arm"],
    },
    {
      label: "harness",
      buildState: { executor: "codex", server_version: "h-1.0", executor_model: "m1", executor_effort: "high", wave_cap: 4, lane_iter_cap: 3 },
      provider: "anthropic",
      effort: "high",
      expected: ["treatment.harness differs from arm"],
    },
    {
      label: "harness_version",
      protocolHarness: "h-2.0",
      buildState: { executor: "claude", server_version: "h-2.0", executor_model: "m1", executor_effort: "high", wave_cap: 4, lane_iter_cap: 3 },
      provider: "anthropic",
      effort: "high",
      expected: ["treatment.harness_version differs from arm"],
    },
    {
      label: "reasoning_effort via build.executor_effort",
      buildState: { executor: "claude", server_version: "h-1.0", executor_model: "m1", executor_effort: "low", wave_cap: 4, lane_iter_cap: 3 },
      provider: "anthropic",
      effort: "high",
      expected: ["treatment.reasoning_effort differs from arm"],
    },
    {
      label: "reasoning_effort via executor call.effort",
      buildState: { executor: "claude", server_version: "h-1.0", executor_model: "m1", executor_effort: "high", wave_cap: 4, lane_iter_cap: 3 },
      provider: "anthropic",
      effort: "medium",
      expected: ["treatment.reasoning_effort differs from arm"],
    },
    {
      label: "budget.wave_cap",
      budgets: { wave_cap: 6 },
      buildState: { executor: "claude", server_version: "h-1.0", executor_model: "m1", executor_effort: "high", wave_cap: 6, lane_iter_cap: 3 },
      provider: "anthropic",
      effort: "high",
      expected: ["treatment.budget.wave_cap differs from arm"],
    },
    {
      label: "budget.lane_iter_cap",
      buildState: { executor: "claude", server_version: "h-1.0", executor_model: "m1", executor_effort: "high", wave_cap: 4, lane_iter_cap: 9 },
      provider: "anthropic",
      effort: "high",
      expected: ["treatment.budget.lane_iter_cap differs from arm"],
    },
    {
      label: "budget.max_lanes",
      buildState: { executor: "claude", server_version: "h-1.0", executor_model: "m1", executor_effort: "high", wave_cap: 4, max_lanes: 8 },
      provider: "anthropic",
      effort: "high",
      expected: ["treatment.budget.max_lanes differs from arm"],
    },
    {
      label: "budget.executor_timeout_sec",
      buildState: { executor: "claude", server_version: "h-1.0", executor_model: "m1", executor_effort: "high", wave_cap: 4, executor_timeout_sec: 60 },
      provider: "anthropic",
      effort: "high",
      expected: ["treatment.budget.executor_timeout_sec differs from arm"],
    },
  ];

  for (const c of cases) {
    const s = makeStudy(makeArms(baseTreatment, c.budgets), c.protocolHarness ?? "h-1.0");
    const ep = s.study.episodes.find((e) => e.arm_id === "arm-treated");
    addExecutorResultEvidence(ep.episode_id, {
      buildState: c.buildState,
      provider: c.provider,
      effort: c.effort,
    });
    const res = analyzeStudyV2(s.study, path.join(stateDir, "experiments"));
    const row = res.episodes.find((r) => r.episode_id === ep.episode_id);
    assert.deepEqual(row.departures, c.expected, c.label);
  }
});
