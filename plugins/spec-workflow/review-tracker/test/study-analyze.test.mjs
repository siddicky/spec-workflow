// Pins P-2.3, P-2.4, P-5.2, P-6.1 to P-6.4, P-7.1 to P-7.3, P-8.1 to P-8.4, P-9.3, P-10.4: analysis over every assigned episode (bin/study-analyze.mjs).
// Each pin is one top-level test(); loops over cases live inside the single body.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "study-analyze-"));
const stateDir = path.join(tmpRoot, "state");
process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
process.on("exit", () => fs.rmSync(tmpRoot, { recursive: true, force: true }));
const { assignStudyV2 } = await import("../bin/study-roster.mjs");
const { blindEpisodeV2 } = await import("../bin/study-packet.mjs");
const { analyzeStudyV2 } = await import("../bin/study-analyze.mjs");

const ARMS = ["seeded-baseline", "property-based", "agent-generators"];
let counter = 0;
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const protocolDoc = path.join(tmpRoot, "protocol.md");
fs.writeFileSync(protocolDoc, "evaluation protocol document\n");
const armWorkflow = (arm_id) => ({ models: { executor_model: "model-y", executor_effort: "high", "lanes.codex.model": "gpt-b" }, budgets: { wave_cap: 8 }, test_generation: arm_id });

// A three-arm study of `blockCount` blocks of three tasks; archives are enrolled under the test's state directory.
function makeStudy({ blockCount = 2, taskFiles = true, studyId = `analysis-study-${++counter}` } = {}) {
  const dir = path.join(tmpRoot, `study-${counter}`);
  const tasks = [];
  for (let b = 1; b <= blockCount; b++) for (let i = 1; i <= 3; i++) {
    const task = { task_id: `t${b}-${i}`, block_id: `b${b}`, base_sha: `sha-${b}-${i}` };
    if (taskFiles) { task.task_file = path.join(tmpRoot, `task-${counter}-${b}-${i}.md`); fs.writeFileSync(task.task_file, `task ${b} ${i}\n`); }
    tasks.push(task);
  }
  const protocol = { study_id: studyId, hypothesis: "arms differ", primary_metric: "verified delivery", evaluation_protocol: "eval-v1", evaluation_protocol_file: protocolDoc,
    evaluation_window_days: 14, missing_measurement_policy: "count as failure", harness_version: "h-1",
    arms: ARMS.map((arm_id) => ({ arm_id, description: `${arm_id} description`, workflow: armWorkflow(arm_id) })), seed: "00".repeat(32) };
  const study = assignStudyV2(protocol, tasks, dir, { stateDir });
  const roots = study.episodes.map((e) => path.join(stateDir, "experiments", ".episodes-v2", e.episode_id));
  return { study, roots, episodes: study.episodes };
}

const rowOf = (result, episode) => result.episodes.find((r) => r.episode_id === episode.episode_id);
const analyze = (study) => analyzeStudyV2(study, path.join(stateDir, "experiments"));
const byArm = (study) => Object.fromEntries(ARMS.map((a) => [a, study.episodes.filter((e) => e.arm_id === a)]));

function blob(root, text) {
  const bytes = Buffer.from(text, "utf8"), digest = sha(bytes);
  fs.mkdirSync(path.join(root, "blobs"), { recursive: true });
  fs.writeFileSync(path.join(root, "blobs", digest), bytes);
  return { sha256: digest, blob: `blobs/${digest}`, bytes: bytes.length };
}

// Writes one captured snapshot of a run into the archive. calls: [{lane, attempt, assigned_at, returned_at?, usage?}] become exported review calls.
function addRun(root, { run_id = "i-1", kind = "implement", status = "closed", outcome = "complete", created_at, closed_at = null, patch, calls = [], lanes, state: extra = {} }) {
  const artifacts = [];
  const laneRows = lanes ?? {};
  for (const c of calls) {
    const task = { attempt_id: c.attempt, prompt_file: `/p/${c.attempt}.md`, assigned_at: c.assigned_at };
    if (c.usage !== undefined) {
      const err = `/p/${c.attempt}.err`, stored = blob(root, `companion: task x model=gpt effort=low\nSPEC_FLOW_TELEMETRY ${JSON.stringify({ usage: c.usage })}\n`);
      task.err_file = err; artifacts.push({ path: err, status: "captured", ...stored });
    }
    laneRows[c.lane] = c.returned_at ? { role: "reviewer", results: [{ cycle: 1, returned_at: c.returned_at, task }] } : { role: "reviewer", task };
  }
  const code = patch === undefined ? [] : [{ repo: "repo", base_sha: "base", head_sha: "head", status: "captured", ...(({ sha256, blob: b }) => ({ sha256, blob: b }))(blob(root, patch)) }];
  const state = { run_id, kind, status, outcome: status === "closed" ? outcome : null, created_at, closed_at, revision: 1, server_version: "h-1", executor_model: "model-y", executor_effort: "high", wave_cap: 8,
    ...(Object.keys(laneRows).length ? { lanes: laneRows } : {}), ...extra };
  const dir = path.join(root, "runs", run_id); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `1-${crypto.randomUUID()}.json`), JSON.stringify({ schema_version: 1, captured_at: closed_at ?? created_at, runtime: {}, state, artifacts, code }));
}
const cleanPatch = "diff --git a/src/a.mjs b/src/a.mjs\nindex 111..222 100644\n--- a/src/a.mjs\n+++ b/src/a.mjs\n@@ -1,2 +1,3 @@\n const a = 1;\n const b = 2;\n+const c = 3;\n";
const closedBuild = (root, over = {}) => addRun(root, { created_at: "2026-01-01T00:00:00.000Z", closed_at: "2026-01-01T01:00:00.000Z", patch: cleanPatch, ...over });

function addObs(root, { id = crypto.randomUUID(), kind, source = "external", data, recorded_at = new Date().toISOString() }) {
  fs.mkdirSync(path.join(root, "observations"), { recursive: true });
  fs.writeFileSync(path.join(root, "observations", `${id}.json`), JSON.stringify({ schema_version: 1, id, recorded_at, run_id: null, kind, source, data, artifacts: [] }));
  return id;
}

const finding = (id, disposition, severity, basis = "judgment") => ({ id, disposition, severity, basis,
  ...(basis === "observed" ? { evidence: { command: "npm test", exit_code: 1 } } : { judge: { kind: "human", id: "h1" } }) });
const evaluationFor = (packet, findings, over = {}) => ({ schema_version: 2, evaluator_id: packet.evaluator_id, protocol: packet.evaluation_protocol, protocol_sha256: packet.protocol_sha256,
  packet_sha256: packet.packet_sha256, final_revisions: packet.final_revisions, patch_sha256: packet.patches.map((p) => p.sha256), verified_delivery: true, findings, evidence: "ran the checks", ...over });
// Records an evaluation bound to the episode's current archive (the closed build must exist already).
const addBoundEvaluation = (root, study, findings, over = {}, recorded_at) => addObs(root, { kind: "evaluation", data: evaluationFor(blindEpisodeV2(root, study), findings, over), ...(recorded_at ? { recorded_at } : {}) });

// Nine episodes over three blocks, one per outcome (P-6.1), by roster index.
const NINE = ["complete", "aborted", "wave_cap", "blocked", "not_started", "archive_missing", "in_progress", "no_build", "complete"];
function nineEpisodes() {
  const s = makeStudy({ blockCount: 3 });
  const [r0, r1, r2, r3, , r5, r6, r7, r8] = s.roots;
  closedBuild(r0);
  closedBuild(r1, { outcome: "aborted" });
  closedBuild(r2, { outcome: "wave_cap" });
  addObs(r3, { kind: "checkpoint", data: { episode_status: "blocked", reason: "fixture repo missing" } });
  fs.rmSync(r5, { recursive: true, force: true });
  addRun(r6, { status: "running", created_at: "2026-01-01T00:00:00.000Z" });
  addRun(r7, { run_id: "r-1", kind: "review", created_at: "2026-01-01T00:00:00.000Z", closed_at: "2026-01-01T00:10:00.000Z" });
  closedBuild(r8);
  return s;
}

test("P-2.3 departures from the arm and the frozen record are listed, and only those", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 3 });
  const exposed = { arm: "x", study_id: "y", manifest_sha256: "z" };
  closedBuild(roots[0], { state: { executor_model: "model-x" } });
  closedBuild(roots[1], { state: { executor_effort: "low" } });
  closedBuild(roots[2], { state: { wave_cap: 5 } });
  addRun(roots[3], { run_id: "r-1", kind: "review", created_at: "2026-01-01T00:00:00.000Z", closed_at: "2026-01-01T00:10:00.000Z", lanes: { codex: { role: "reviewer", model: "gpt-a" } } });
  closedBuild(roots[4]);
  closedBuild(roots[5], { state: { experiment: exposed } });
  closedBuild(roots[6], { state: { experiment: { manifest_sha256: "z", root: "r", episode_id: "e" } } });
  addRun(roots[7], { run_id: "r-1", kind: "review", created_at: "2026-01-01T00:00:00.000Z", closed_at: "2026-01-01T00:10:00.000Z", lanes: { codex: { role: "reviewer", model: "gpt-b" } } });
  // The roster's hash for episode 4 differs from the archived manifest's (the on-disk study is untouched).
  const changed = { ...study, episodes: study.episodes.map((e, i) => (i === 4 ? { ...e, manifest_sha256: "0".repeat(64) } : e)) };
  const result = analyzeStudyV2(changed, path.join(stateDir, "experiments"));
  const expected = [["executor_model differs from arm"], ["executor_effort differs from arm"], ["wave_cap differs from arm"], ["lanes.codex.model differs from arm"],
    ["manifest differs from roster"], ["enrollment record exposes arm"], [], [], []];
  expected.forEach((departures, i) => assert.deepEqual(rowOf(result, episodes[i]).departures, departures, `episode ${i}`));
});

test("an older schema-2 enrollment reports the identifying archive path", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 1 });
  const archive = path.join(stateDir, "experiments", study.protocol.study_id, episodes[0].episode_id);
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  fs.renameSync(roots[0], archive);
  closedBuild(archive, { state: { experiment: { root: archive, episode_id: episodes[0].episode_id } } });
  assert.deepEqual(rowOf(analyze(study), episodes[0]).departures, ["enrollment archive path exposes study id"]);
});

test("analysis reports frozen executor, attester, and advisor departures", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 1 });
  const arm = study.arms.find((entry) => entry.arm_id === episodes[0].arm_id);
  Object.assign(arm.workflow.models, { executor: "claude", attester: "codex", executor_advisor_model: "advisor-x" });
  closedBuild(roots[0], { state: { executor: "codex", attester: "claude", executor_advisor_model: null } });
  assert.deepEqual(rowOf(analyze(study), episodes[0]).departures, [
    "executor differs from arm", "attester differs from arm", "executor_advisor_model differs from arm",
  ]);
});

test("P-2.4 a task assigned without task_file has task_sha256 null and the row lists task text as missing", () => {
  const without = makeStudy({ blockCount: 1, taskFiles: false });
  assert.ok(without.episodes.every((e) => e.task_revision.task_sha256 === null));
  const result = analyze(without.study);
  for (const row of result.episodes) assert.ok(row.missing.includes("task text"), "task text listed");
  const withFiles = makeStudy({ blockCount: 1 });
  for (const row of analyze(withFiles.study).episodes) assert.ok(!row.missing.includes("task text"));
});

test("P-5.2 an evaluation bound to another artifact leaves every evaluation-derived measure null and out of the arm", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 2 });
  const arms = byArm(study);
  const [p, q, r] = ARMS.map((a) => arms[a].map((e) => episodes.indexOf(e)));
  const [e2, e1, e3, e4] = [p[0], q[0], q[1], r[0]];
  for (const i of [e1, e2, e3, e4]) closedBuild(roots[i]);
  const everyDisposition = [finding("F1", "confirmed", "MAJOR"), finding("F2", "false_positive", "MINOR"), finding("F3", "unconfirmed", "MINOR")];
  const bound = evaluationFor(blindEpisodeV2(roots[e2], study), [finding("F1", "confirmed", "MAJOR"), finding("F2", "confirmed", "MINOR"), finding("F3", "false_positive", "MAJOR"), finding("F4", "unconfirmed", "CRITICAL")]);
  addObs(roots[e2], { kind: "evaluation", data: bound });
  const own = (i) => evaluationFor(blindEpisodeV2(roots[i], study), everyDisposition);
  addObs(roots[e1], { kind: "evaluation", data: { ...evaluationFor(blindEpisodeV2(roots[e2], study), everyDisposition), evaluator_id: episodes[e1].evaluator_id } });
  addObs(roots[e3], { kind: "evaluation", data: { ...own(e3), patch_sha256: ["f".repeat(64)] } });
  addObs(roots[e4], { kind: "evaluation", data: { ...own(e4), packet_sha256: "e".repeat(64) } });
  const result = analyze(study);
  for (const i of [e1, e3, e4]) {
    const row = rowOf(result, episodes[i]);
    for (const k of ["verified_delivery", "confirmed_important_defects", "confirmed_defects", "false_positives", "unconfirmed", "confirmed_by_basis", "false_positives_by_basis"]) assert.equal(row[k], null, `${k} of episode ${i}`);
    assert.ok(result.diagnostics.some((d) => d.episode_id === episodes[i].episode_id && d.error.includes("evaluation bound to a different artifact")), `diagnostic of episode ${i}`);
    assert.ok(row.diagnostics.some((d) => d.includes("evaluation bound to a different artifact")));
  }
  const good = rowOf(result, episodes[e2]);
  assert.deepEqual([good.verified_delivery, good.confirmed_important_defects, good.confirmed_defects, good.false_positives, good.unconfirmed], [true, 1, 2, 1, 1]);
  const evaluationMeasures = ["confirmed_important_defects", "confirmed_defects", "false_positives", "unconfirmed"];
  const goodArm = result.arms[ARMS[0]];
  assert.deepEqual(evaluationMeasures.map((k) => goodArm[k]), [1, 2, 1, 1].map((sum) => ({ sum, n_measured: 1, n_missing: 1 })));
  assert.equal(goodArm.verified_deliveries, 1);
  assert.deepEqual(goodArm.confirmed_by_basis, { observed: { sum: 0, n_measured: 1, n_missing: 1 }, judgment: { sum: 2, n_measured: 1, n_missing: 1 }, unknown: { sum: 0, n_measured: 1, n_missing: 1 } });
  for (const arm of [ARMS[1], ARMS[2]]) {
    const summary = result.arms[arm];
    for (const k of evaluationMeasures) assert.deepEqual(summary[k], { sum: null, n_measured: 0, n_missing: 2 }, `${arm} ${k}`);
    for (const field of ["confirmed_by_basis", "false_positives_by_basis"]) for (const b of ["observed", "judgment", "unknown"]) assert.deepEqual(summary[field][b], { sum: null, n_measured: 0, n_missing: 2 });
    assert.equal(summary.verified_deliveries, 0);
    assert.equal(summary.verified_delivery_rate, 0);
    // elapsed time does not come from the evaluation, so the closed builds still count.
    assert.equal(summary.elapsed_sec.n_measured, summary === result.arms[ARMS[1]] ? 2 : 1);
  }
});

test("P-6.1 one row per roster episode, in roster order, with the outcome of each", () => {
  const { study, episodes } = nineEpisodes();
  const result = analyze(study);
  assert.equal(result.episodes.length, 9);
  assert.deepEqual(result.episodes.map((r) => r.episode_id), episodes.map((e) => e.episode_id));
  assert.deepEqual(result.episodes.map((r) => r.outcome), NINE);
});

test("P-6.2 each arm's denominator is its roster count, whatever ran", () => {
  const { study, roots, episodes } = nineEpisodes();
  addBoundEvaluation(roots[0], study, [finding("F1", "confirmed", "MAJOR")]);
  const result = analyze(study);
  for (const arm of ARMS) {
    const own = episodes.map((e, i) => [e, i]).filter(([e]) => e.arm_id === arm);
    assert.equal(own.length, 3);
    const summary = result.arms[arm];
    assert.equal(summary.assigned, 3);
    const expected = {};
    for (const [, i] of own) expected[NINE[i]] = (expected[NINE[i]] ?? 0) + 1;
    assert.deepEqual(summary.outcomes, expected);
    assert.equal(Object.values(summary.outcomes).reduce((a, b) => a + b, 0), 3);
    assert.equal(summary.verified_delivery_rate, own.some(([, i]) => i === 0) ? 1 / 3 : 0);
  }
  assert.deepEqual(Object.keys(result.arms), ARMS);
});

test("P-6.3 the build that counts is the latest created, and elapsed time ends at its close", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 1 });
  const a = "i-ffffffff-ffff-ffff-ffff-ffffffffffff", b = "i-00000000-0000-0000-0000-000000000000";
  addRun(roots[0], { run_id: a, outcome: "aborted", created_at: "2026-01-01T00:00:00.000Z", closed_at: "2026-01-01T05:00:00.000Z", patch: cleanPatch });
  addRun(roots[0], { run_id: b, outcome: "complete", created_at: "2026-01-02T00:00:00.000Z", closed_at: "2026-01-02T01:00:00.000Z", patch: cleanPatch });
  const row = rowOf(analyze(study), episodes[0]);
  assert.equal(row.outcome, "complete");
  assert.equal(row.delivered, true);
  // From the first run's creation (2026-01-01T00:00) to the newer build's close (2026-01-02T01:00): 25 hours.
  assert.equal(row.elapsed_sec, 25 * 3600);
});

test("P-6.4 in_progress and no_build rows are undelivered and stay in their arm's assigned", () => {
  const { study, episodes } = nineEpisodes();
  const result = analyze(study);
  for (const i of [6, 7]) {
    const row = rowOf(result, episodes[i]);
    assert.equal(row.outcome, i === 6 ? "in_progress" : "no_build");
    assert.equal(row.delivered, false);
    assert.equal(row.verified_delivery, null);
    assert.equal(result.arms[episodes[i].arm_id].assigned, 3);
    assert.ok(result.arms[episodes[i].arm_id].outcomes[row.outcome] >= 1);
  }
});

test("P-7.1 an unmeasured value is null, never 0", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 2 });
  const arms = byArm(study);
  const none = episodes.findIndex((e) => e.arm_id === ARMS[1]), noRecord = episodes.indexOf(arms[ARMS[0]][0]), measured = episodes.indexOf(arms[ARMS[0]][1]);
  addObs(roots[none], { kind: "intervention", source: "operator", data: { note: "restarted the run" } });
  addObs(roots[measured], { kind: "intervention", source: "operator", data: { duration_sec: 30 } });
  const result = analyze(study);
  for (const i of [none, noRecord]) {
    const row = rowOf(result, episodes[i]);
    for (const k of ["confirmed_important_defects", "confirmed_defects", "false_positives", "unconfirmed", "usage", "measured_human_sec"]) assert.equal(row[k], null, `${k} of episode ${i}`);
  }
  assert.deepEqual(result.arms[ARMS[0]].measured_human_sec, { sum: 30, n_measured: 1, n_missing: 1 });
  assert.deepEqual(result.arms[ARMS[1]].measured_human_sec, { sum: null, n_measured: 0, n_missing: 2 });
});

test("P-7.2 arm measures are {sum, n_measured, n_missing} and an arm with nothing measured has a null sum", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 2 });
  const arms = byArm(study);
  const full = episodes.indexOf(arms[ARMS[0]][0]), bare = episodes.indexOf(arms[ARMS[0]][1]);
  addRun(roots[full], { created_at: "2026-02-01T00:00:00.000Z", closed_at: "2026-02-01T00:01:40.000Z", patch: cleanPatch });
  addRun(roots[full], { run_id: "r-1", kind: "review", created_at: "2026-02-01T00:00:00.000Z", closed_at: "2026-02-01T00:01:00.000Z", calls: [
    { lane: "l1", attempt: "a1", assigned_at: "2026-02-01T00:00:00.000Z", returned_at: "2026-02-01T00:00:05.000Z", usage: { input_tokens: 10 } },
    { lane: "l2", attempt: "a2", assigned_at: "2026-02-01T00:00:10.000Z", returned_at: "2026-02-01T00:00:17.000Z" }] });
  addBoundEvaluation(roots[full], study, [finding("F1", "confirmed", "CRITICAL"), finding("F2", "confirmed", "MAJOR"), finding("F3", "confirmed", "MINOR"), finding("F4", "false_positive", "MAJOR")]);
  addObs(roots[full], { kind: "intervention", source: "operator", data: { duration_sec: 60 } });
  addObs(roots[bare], { kind: "intervention", source: "operator", data: { note: "no duration" } });
  const result = analyze(study);
  const row = rowOf(result, episodes[full]);
  assert.deepEqual([row.confirmed_important_defects, row.confirmed_defects, row.false_positives, row.unconfirmed, row.elapsed_sec, row.measured_human_sec], [2, 3, 1, 0, 100, 60]);
  const one = (sum) => ({ sum, n_measured: 1, n_missing: 1 });
  const summary = result.arms[ARMS[0]];
  assert.deepEqual([summary.confirmed_important_defects, summary.confirmed_defects, summary.false_positives, summary.unconfirmed, summary.usage.input_tokens, summary.measured_human_sec, summary.elapsed_sec, summary.call_elapsed_sec],
    [one(2), one(3), one(1), one(0), one(10), one(60), one(100), one(12)]);
  for (const arm of [ARMS[1], ARMS[2]]) {
    const empty = { sum: null, n_measured: 0, n_missing: 2 };
    const s = result.arms[arm];
    assert.deepEqual([s.confirmed_important_defects, s.confirmed_defects, s.false_positives, s.unconfirmed, s.usage.input_tokens, s.measured_human_sec, s.elapsed_sec, s.call_elapsed_sec], Array(8).fill(empty), arm);
  }
});

test("P-7.3 one intervention without a measured duration makes the episode's human time unmeasured", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 2 });
  const arms = byArm(study);
  const mixed = episodes.indexOf(arms[ARMS[0]][0]), other = episodes.indexOf(arms[ARMS[0]][1]);
  addObs(roots[mixed], { kind: "intervention", source: "operator", data: { duration_sec: 60 } });
  addObs(roots[mixed], { kind: "intervention", source: "operator", data: { note: "unmeasured" } });
  addObs(roots[other], { kind: "intervention", source: "operator", data: { active_minutes: 1 } });
  const result = analyze(study);
  assert.equal(rowOf(result, episodes[mixed]).measured_human_sec, null);
  assert.equal(rowOf(result, episodes[other]).measured_human_sec, 60);
  assert.deepEqual(result.arms[ARMS[0]].measured_human_sec, { sum: 60, n_measured: 1, n_missing: 1 });
});

test("P-8.1 findings are counted by disposition and severity", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 1 });
  closedBuild(roots[0]);
  addBoundEvaluation(roots[0], study, [finding("F1", "confirmed", "MAJOR"), finding("F2", "confirmed", "MINOR"), finding("F3", "false_positive", "MAJOR"), finding("F4", "unconfirmed", "CRITICAL")]);
  const row = rowOf(analyze(study), episodes[0]);
  assert.deepEqual([row.confirmed_important_defects, row.confirmed_defects, row.false_positives, row.unconfirmed], [1, 2, 1, 1]);
});

test("P-8.2 elapsed time runs from the first run to the counting build's close and every call's elapsed is listed", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 1 });
  const t = (s) => `2026-11-01T00:00:${s}.000Z`;
  addRun(roots[0], { created_at: "2026-11-01T00:00:00.000Z", closed_at: "2026-11-01T01:00:00.000Z", patch: cleanPatch });
  addRun(roots[0], { run_id: "r-1", kind: "review", created_at: "2026-11-01T00:00:00.000Z", closed_at: "2026-11-01T00:10:00.000Z", calls: [
    { lane: "l1", attempt: "a1", assigned_at: t("00"), returned_at: t("10") }, { lane: "l2", attempt: "a2", assigned_at: t("00"), returned_at: t("20") }, { lane: "l3", attempt: "a3", assigned_at: t("00") }] });
  addRun(roots[1], { run_id: "r-0", kind: "review", status: "closed", outcome: "complete", created_at: "2026-11-01T00:00:00.000Z", closed_at: "2026-11-01T00:20:00.000Z" });
  addRun(roots[1], { run_id: "i-1", created_at: "2026-11-01T00:30:00.000Z", closed_at: "2026-11-01T01:00:00.000Z", patch: cleanPatch });
  const result = analyze(study);
  const row = rowOf(result, episodes[0]);
  assert.equal(row.elapsed_sec, 3600);
  assert.deepEqual(row.call_elapsed, [
    { attempt_id: "a1", lane: "l1", role: "reviewer", kind: "review", elapsed_sec: 10 },
    { attempt_id: "a2", lane: "l2", role: "reviewer", kind: "review", elapsed_sec: 20 },
    { attempt_id: "a3", lane: "l3", role: "reviewer", kind: "review", elapsed_sec: null }]);
  assert.deepEqual(row.call_elapsed_sec, { sum: 30, n_measured: 2, n_missing: 1 });
  assert.equal(rowOf(result, episodes[1]).elapsed_sec, 3600);
});

test("P-8.3 usage counters are summed per name over every call, a list-valued usage over its records", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 1 });
  const at = "2026-11-01T00:00:00.000Z";
  addRun(roots[0], { run_id: "r-1", kind: "review", created_at: at, closed_at: at, calls: [
    { lane: "l1", attempt: "a1", assigned_at: at, returned_at: at, usage: { input_tokens: 10, output_tokens: 5 } },
    { lane: "l2", attempt: "a2", assigned_at: at, returned_at: at, usage: { input_tokens: 7 } },
    { lane: "l3", attempt: "a3", assigned_at: at, returned_at: at, usage: [{ input_tokens: 3 }, { input_tokens: 4 }] },
    { lane: "l4", attempt: "a4", assigned_at: at, returned_at: at }] });
  assert.deepEqual(rowOf(analyze(study), episodes[0]).usage, { counters: { input_tokens: 24, output_tokens: 5 }, calls_with_usage: 3, calls_missing_usage: 1 });
});

test("P-8.4 human time adds duration_sec and active_minutes times 60", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 1 });
  addObs(roots[0], { kind: "intervention", source: "operator", data: { duration_sec: 120 } });
  addObs(roots[0], { kind: "intervention", source: "operator", data: { active_minutes: 2 } });
  assert.equal(rowOf(analyze(study), episodes[0]).measured_human_sec, 240);
});

test("P-9.3 confirmed findings and false positives are split by basis, and a decision without a basis reads unknown", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 1 });
  closedBuild(roots[0]);
  addBoundEvaluation(roots[0], study, [finding("F1", "confirmed", "MAJOR", "observed"), finding("F2", "confirmed", "CRITICAL", "judgment"), finding("F3", "confirmed", "MINOR", "observed"),
    finding("F4", "false_positive", "MAJOR", "judgment"), finding("F5", "false_positive", "MINOR", "observed")]);
  addObs(roots[0], { id: "dec-1", kind: "decision", source: "harness", data: { type: "finding_rejected", rationale: "duplicate", evidence_ids: ["E-1"], decided_by: { kind: "harness", id: "h" } } });
  const row = rowOf(analyze(study), episodes[0]);
  assert.equal(row.confirmed_defects, 3);
  assert.deepEqual(row.confirmed_by_basis, { observed: 2, judgment: 1, unknown: 0 });
  assert.equal(row.false_positives, 2);
  assert.deepEqual(row.false_positives_by_basis, { observed: 1, judgment: 1, unknown: 0 });
  assert.deepEqual(row.decisions, [{ id: "dec-1", type: "finding_rejected", decided_by: { kind: "harness", id: "h" }, basis: "unknown" }]);
});

test("P-10.4 decisions are listed in recording order and nothing else is", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 1 });
  const by = { kind: "model", id: "m1" };
  const decision = (id, type, recorded_at, basis) => addObs(roots[0], { id, kind: "decision", source: "harness", recorded_at, data: { type, rationale: "r", evidence_ids: ["E"], decided_by: by, basis, judge: { kind: "model", id: "j" } } });
  decision("d1", "first", "2026-03-01T00:00:01.000Z", "judgment");
  addObs(roots[0], { id: "c1", kind: "checkpoint", source: "harness", recorded_at: "2026-03-01T00:00:02.000Z", data: { note: "x" } });
  addObs(roots[0], { id: "e1", kind: "evaluation", recorded_at: "2026-03-01T00:00:03.000Z", data: { schema_version: 2 } });
  decision("d2", "second", "2026-03-01T00:00:04.000Z", "judgment");
  const row = rowOf(analyze(study), episodes[0]);
  assert.deepEqual(row.decisions, [{ id: "d1", type: "first", decided_by: by, basis: "judgment" }, { id: "d2", type: "second", decided_by: by, basis: "judgment" }]);
});

// Supplementary cases (not pins).
test("an evaluation recorded after the window, or a schema 1 evaluation, is not used and the reason is a diagnostic", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 1 });
  for (const root of roots.slice(0, 2)) closedBuild(root);
  addBoundEvaluation(roots[0], study, [finding("F1", "confirmed", "MAJOR")], {}, "2099-01-01T00:00:00.000Z");
  const packet = blindEpisodeV2(roots[1], study);
  addObs(roots[1], { kind: "evaluation", data: { schema_version: 1, evaluator_id: packet.evaluator_id, protocol: packet.evaluation_protocol, important_defects: 1, verified_delivery: true, final_revisions: packet.final_revisions, evidence: "x" } });
  const result = analyze(study);
  assert.equal(rowOf(result, episodes[0]).confirmed_defects, null);
  assert.equal(rowOf(result, episodes[1]).confirmed_defects, null);
  assert.ok(result.diagnostics.some((d) => d.episode_id === episodes[1].episode_id && d.error.includes("evaluation is schema 1: not bound to a packet")));
});

test("a patch that is not valid UTF-8 is listed as unavailable in missing", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 1 });
  closedBuild(roots[0]);
  const bytes = Buffer.from([0x2b, 0xff, 0xfe, 0x0a]), digest = sha(bytes);
  fs.writeFileSync(path.join(roots[0], "blobs", digest), bytes);
  const dir = path.join(roots[0], "runs", "i-1"), file = path.join(dir, fs.readdirSync(dir)[0]);
  const snapshot = JSON.parse(fs.readFileSync(file, "utf8"));
  Object.assign(snapshot.code[0], { sha256: digest, blob: `blobs/${digest}` });
  fs.writeFileSync(file, JSON.stringify(snapshot));
  assert.ok(rowOf(analyze(study), episodes[0]).missing.includes("patch unavailable: repo"));
});

test("a malformed archived manifest keeps the hash departure and the departures read from run states", () => {
  const { study, roots, episodes } = makeStudy({ blockCount: 1 });
  closedBuild(roots[0], { state: { executor_model: "model-x", experiment: { arm: "x" } } });
  fs.writeFileSync(path.join(roots[0], "manifest.json"), "{");
  const row = rowOf(analyze(study), episodes[0]);
  assert.equal(row.outcome, "archive_missing");
  assert.deepEqual(row.departures, ["manifest differs from roster", "executor_model differs from arm", "enrollment record exposes arm"]);
  assert.ok(row.missing.includes("archive"));
});
