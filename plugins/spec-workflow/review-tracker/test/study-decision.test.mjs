// Decision observations and the basis rule (plan step 6): P-3.7, P-9.1, P-9.4, P-10.1 to P-10.3.
// Each pin is one top-level test whose name starts with the pin id and a space.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, "../bin/experiment.mjs");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-study-decision-")));
const stateDir = path.join(tmp, "state");
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_NO_FSYNC = "1";
process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
process.env.REVIEW_TRACKER_JEV_FAKE = "1";
const { validateBasis, enrollExperiment, exportExperiment } = await import("../server/experiment.mjs");

const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2) + "\n"); return p; };
const V1 = { schema_version: 1, study_id: "decision-study", episode_id: "episode-d1", task_id: "task-1", arm: "standard", hypothesis: "h text", primary_metric: "metric", evaluation_protocol: "protocol-1", assignment_method: "manual", workflow: { models: { executor_model: "m" } } };
const manifestFor = (name, extra = {}) => writeJson(path.join(tmp, `${name}.json`), { ...V1, episode_id: name, ...extra });
const archiveRoot = (manifest) => enrollExperiment(manifest, stateDir).root;
const obsDir = (manifest) => path.join(archiveRoot(manifest), "observations");
const obsCount = (manifest) => (fs.existsSync(obsDir(manifest)) ? fs.readdirSync(obsDir(manifest)).filter((f) => f.endsWith(".json")).length : 0);
const observe = (manifest, observation, n = 0) => {
  const file = writeJson(path.join(tmp, `obs-${path.basename(manifest, ".json")}-${n}-${Math.random().toString(36).slice(2)}.json`), observation);
  return spawnSync(process.execPath, [CLI, "observe", manifest, file], { encoding: "utf8", env: process.env });
};
const decision = (over = {}) => ({
  kind: "decision", source: "operator",
  data: { type: "finding_rejected", rationale: "duplicate of F-2", evidence_ids: ["E-1"], alternatives_rejected: ["adopt"], decided_by: { kind: "operator", id: "operator" }, basis: "judgment", judge: { kind: "human", id: "operator" }, ...over.data },
  ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== "data")),
});
const refusal = (fn, re) => { try { fn(); } catch (e) { assert.match(e.message, re); return; } assert.fail(`expected a refusal matching ${re}`); };

test("P-3.7 a v2 manifest's enrollment record in a review run's tracker.json carries only manifest_sha256, root and episode_id; v1 is unchanged", async () => {
  const { tools } = await import("../server/review-tracker.mjs");
  const armIds = ["seeded-baseline", "property-based"];
  const armDescription = "Generates properties with fast-check before implementation";
  const v2 = manifestFor("episode-v2", { arm: armIds[1], roster_sha256: "a".repeat(64), block_id: "b1", evaluator_id: "evaluator-1", protocol_sha256: "b".repeat(64), task_revision: { base_sha: "c".repeat(40), task_sha256: "d".repeat(64) }, held_out: [], workflow: { description: armDescription, models: { executor_model: "m" } } });
  const base2 = path.join(tmp, "review-v2");
  const run2 = tools.create_run.run({ name: "neutral run", lanes: ["codex"], base_dir: base2, confirmation_scope: "full", experiment_manifest: v2 });
  const tracker2 = fs.readFileSync(run2.tracker_file, "utf8");
  assert.equal(run2.tracker_file, path.join(base2, "review-run", "tracker.json"));
  for (const secret of [...armIds, armDescription]) assert.ok(!tracker2.includes(secret), `tracker.json leaks ${secret}`);
  assert.deepEqual(Object.keys(JSON.parse(tracker2).experiment).sort(), ["episode_id", "manifest_sha256", "root"]);

  const v1 = manifestFor("episode-v1");
  const base1 = path.join(tmp, "review-v1");
  const run1 = tools.create_run.run({ name: "v1 run", lanes: ["codex"], base_dir: base1, confirmation_scope: "full", experiment_manifest: v1 });
  const record = JSON.parse(fs.readFileSync(run1.tracker_file, "utf8")).experiment;
  assert.equal(record.arm, "standard");
  assert.equal(record.study_id, "decision-study");
  assert.equal(record.task_id, "task-1");
});

test("P-9.1 validateBasis refuses a missing evidence, a missing judge, an empty judge model and an unknown basis, and accepts the four valid forms", () => {
  refusal(() => validateBasis({ basis: "observed" }), /observed basis needs evidence/);
  refusal(() => validateBasis({ basis: "judgment" }), /judgment basis needs judge/);
  refusal(() => validateBasis({ basis: "judgment", judge: { kind: "model", id: "j", model: "" } }), /./);
  refusal(() => validateBasis({ basis: "guess" }), /./);
  validateBasis({ basis: "observed", evidence: { command: "npm test", exit_code: 1 } });
  validateBasis({ basis: "observed", evidence: { artifact_sha256: "e".repeat(64) } });
  validateBasis({ basis: "judgment", judge: { kind: "human", id: "evaluator-1" } });
  validateBasis({ basis: "judgment", judge: { kind: "model", id: "judge-1" } });
});

test("P-9.4 observe refuses a decision with observed basis and no evidence, or judgment basis and no judge, writing nothing; accepts a model judge with no judge.model", () => {
  const m = manifestFor("episode-basis");
  const noEvidence = decision({ data: { basis: "observed", judge: undefined } });
  const noJudge = decision({ data: { basis: "judgment", judge: undefined } });
  for (const bad of [noEvidence, noJudge]) {
    const r = observe(m, bad);
    assert.notEqual(r.status, 0);
    assert.equal(obsCount(m), 0);
  }
  assert.match(observe(m, noEvidence).stderr, /observed basis needs evidence/);
  assert.match(observe(m, noJudge).stderr, /judgment basis needs judge/);
  const ok = observe(m, decision({ data: { judge: { kind: "model", id: "judge-1" } } }));
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(obsCount(m), 1);
});

test("P-10.1 observe writes a valid decision and the export lists it with every field", () => {
  const m = manifestFor("episode-ok");
  const obs = decision();
  const r = observe(m, obs);
  assert.equal(r.status, 0, r.stderr);
  const listed = exportExperiment(archiveRoot(m)).observations.filter((o) => o.kind === "decision");
  assert.equal(listed.length, 1);
  assert.equal(listed[0].source, "operator");
  assert.deepEqual(listed[0].data, obs.data);
});

test("P-10.2 observe refuses an incomplete or ill-sourced decision and writes nothing", () => {
  const m = manifestFor("episode-refuse");
  const without = (key) => { const d = decision(); delete d.data[key]; return d; };
  const cases = [
    [without("rationale"), /decision needs rationale/],
    [without("decided_by"), /decision needs decided_by/],
    [decision({ source: "harness" }), /operator decision must come from source operator/],
    [decision({ source: "external" }), /operator decision must come from source operator/],
    [decision({ data: { decided_by: { kind: "robot", id: "r" } } }), /decided_by/],
  ];
  for (const [bad, message] of cases) {
    const r = observe(m, bad);
    assert.notEqual(r.status, 0, `accepted ${JSON.stringify(bad)}`);
    assert.match(r.stderr, message);
    assert.equal(obsCount(m), 0);
  }
  // A model or harness decision is fine from a non-operator source.
  const fine = observe(m, decision({ source: "harness", data: { decided_by: { kind: "harness", id: "wave-merge" } } }));
  assert.equal(fine.status, 0, fine.stderr);
});

test("P-10.3 a checkpoint without a basis is still accepted and the MCP tool enum keeps its six kinds", async () => {
  const m = manifestFor("episode-checkpoint");
  const r = observe(m, { kind: "checkpoint", source: "operator", data: { note: "halfway" } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(obsCount(m), 1);
  const { tools } = await import("../server/review-tracker.mjs");
  assert.deepEqual(tools.record_experiment_observation.schema.properties.kind.enum, ["checkpoint", "intervention", "deviation", "evaluation", "delivery", "escaped_defect"]);
});
