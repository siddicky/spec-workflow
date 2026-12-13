// Pins P-2.1 to P-2.3: evaluator qualification receipts, CLI enforcement, and confirmatory binding.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

process.env.REVIEW_TRACKER_NO_FSYNC = "1";
const here = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(here, "..", "bin");
const { assignStudyV2 } = await import("../bin/study-roster.mjs");
const { blindEpisodeV2 } = await import("../bin/study-packet.mjs");
const { analyzeStudyV2 } = await import("../bin/study-analyze.mjs");

const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const ARMS = ["baseline-arm", "candidate-arm"];
const CONF_DIGEST = "c".repeat(64);

function sandbox(label) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `study-qual-${label}-`)));
  process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "state");
  fs.mkdirSync(state);
  const env = { ...process.env, REVIEW_TRACKER_STATE_DIR: state, REVIEW_TRACKER_NO_FSYNC: "1", HOME: root, XDG_STATE_HOME: root };
  return { root, state, experiments: path.join(state, "experiments"), env };
}

function cli(sb, script, args) {
  return spawnSync(process.execPath, [path.join(BIN, script), ...args], { cwd: sb.root, env: sb.env, encoding: "utf8" });
}

function snapshot(dir) {
  const out = new Map();
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { out.set(`${path.relative(dir, p)}/`, "dir"); walk(p); }
      else if (e.isFile()) out.set(path.relative(dir, p), sha(fs.readFileSync(p)));
    }
  };
  walk(dir);
  return out;
}

function refusesWithZeroWrites(sb, watch, script, args) {
  const before = snapshot(watch);
  const run = cli(sb, script, args);
  const after = snapshot(watch);
  assert.notEqual(run.status, 0, `expected refusal for ${script} ${args.join(" ")}`);
  assert.deepEqual([...after], [...before], "refused command must write zero files or directories");
  return run;
}

function passingControls() {
  return [
    { kind: "reference", observed: "pass" },
    { kind: "valid_alternative", observed: "pass" },
    { kind: "noop", observed: "fail" },
    { kind: "over_permissive", observed: "fail" },
    { kind: "over_restrictive", observed: "fail" },
    { kind: "invalid_state_transition", observed: "fail" },
  ];
}

function makeConfirmatoryStudy(sb, { studyId = "qual-study-1", heldOut = [{ id: "conf-1", role: "confirmatory", sha256: CONF_DIGEST }], purpose } = {}) {
  const inputs = path.join(sb.root, `inputs-${studyId}`);
  fs.mkdirSync(inputs, { recursive: true });
  const protocolDoc = path.join(inputs, "protocol.md");
  fs.writeFileSync(protocolDoc, `protocol for ${studyId}\n`);
  const protocol = {
    study_id: studyId,
    hypothesis: "arms differ",
    primary_metric: "verified_delivery",
    evaluation_protocol: "eval-v2",
    evaluation_protocol_file: protocolDoc,
    evaluation_window_days: 14,
    missing_measurement_policy: "count as failure",
    harness_version: "h-1",
    seed: "01".repeat(32),
    ...(purpose ? { purpose } : {}),
    ...(heldOut !== undefined ? { held_out: heldOut } : {}),
    arms: ARMS.map((arm_id) => ({
      arm_id,
      description: `${arm_id} description`,
      workflow: { models: { executor_model: `m-${arm_id}` }, budgets: { wave_cap: 4 } },
    })),
  };
  const tasks = [1, 2].map((i) => ({ task_id: `task-${i}`, block_id: "blk-1", base_sha: "1".repeat(40) }));
  const studyDir = path.join(sb.root, `study-${studyId}`);
  const study = assignStudyV2(protocol, tasks, studyDir, { stateDir: sb.state });
  const archive = (i) => path.join(sb.experiments, ".episodes-v2", study.episodes[i].episode_id);
  const manifestFile = (i) => path.join(studyDir, `${study.episodes[i].episode_id}.experiment.json`);
  return { study, studyDir, archive, manifestFile };
}

function addClosedBuild(root, { run_id = "i-1", created_at = "2026-01-01T00:00:00.000Z", closed_at = "2026-01-01T01:00:00.000Z" } = {}) {
  const patch = "diff --git a/a.txt b/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+ok\n";
  const bytes = Buffer.from(patch, "utf8");
  const digest = sha(bytes);
  fs.mkdirSync(path.join(root, "blobs"), { recursive: true });
  fs.writeFileSync(path.join(root, "blobs", digest), bytes);
  const runDir = path.join(root, "runs", run_id);
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(
    path.join(runDir, `1-${crypto.randomUUID()}.json`),
    JSON.stringify({
      schema_version: 1,
      captured_at: closed_at,
      runtime: {},
      state: { run_id, kind: "implement", status: "closed", outcome: "complete", created_at, closed_at, revision: 1, server_version: "h-1" },
      artifacts: [],
      code: [{ repo: "repo", base_sha: "base", head_sha: "head", status: "captured", sha256: digest, blob: `blobs/${digest}` }],
    }),
  );
}

function addBoundEval(root, study, { qualification_id, recorded_at } = {}) {
  const packet = blindEpisodeV2(root, study);
  const id = crypto.randomUUID();
  const data = {
    schema_version: 2,
    evaluator_id: packet.evaluator_id,
    protocol: packet.evaluation_protocol,
    protocol_sha256: packet.protocol_sha256,
    packet_sha256: packet.packet_sha256,
    final_revisions: packet.final_revisions,
    patch_sha256: packet.patches.map((p) => p.sha256),
    verified_delivery: true,
    findings: [{ id: "F1", disposition: "confirmed", severity: "MAJOR", basis: "observed", evidence: { command: "npm test", exit_code: 1 } }],
    evidence: "checks ran",
    ...(qualification_id !== undefined ? { qualification_id } : {}),
  };
  fs.mkdirSync(path.join(root, "observations"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "observations", `${id}.json`),
    JSON.stringify({ schema_version: 1, id, recorded_at: recorded_at ?? new Date().toISOString(), run_id: null, kind: "evaluation", source: "external", data, artifacts: [] }),
  );
  return id;
}

function addQualificationObs(root, { id = crypto.randomUUID(), qualification_id, protocol_sha256, controls, recorded_at }) {
  fs.mkdirSync(path.join(root, "observations"), { recursive: true });
  const obs = {
    schema_version: 1,
    id,
    recorded_at,
    run_id: null,
    kind: "evaluator_qualification",
    source: "external",
    data: { qualification_id, protocol_sha256, controls },
    artifacts: [],
  };
  fs.writeFileSync(path.join(root, "observations", `${id}.json`), JSON.stringify(obs));
  return obs;
}

test("P-2.1 study.mjs qualify and experiment.mjs observe record valid 6-control receipts matching manifest protocol_sha256 and refuse invalid paths/receipts/protocols with zero writes", () => {
  const sb = sandbox("p21");
  const { study, archive, manifestFile } = makeConfirmatoryStudy(sb);
  const writeJson = (name, obj) => {
    const f = path.join(sb.root, name);
    fs.writeFileSync(f, JSON.stringify(obj, null, 2));
    return f;
  };

  // Valid receipt via study.mjs qualify (with uppercase protocol_sha256 to verify case-insensitive check)
  const validReceipt = { qualification_id: "qual-1", protocol_sha256: study.protocol_sha256.toUpperCase(), controls: passingControls() };
  const validFile = writeJson("valid-qual.json", validReceipt);
  const runQualify = cli(sb, "study.mjs", ["qualify", validFile, archive(0)]);
  assert.equal(runQualify.status, 0, runQualify.stderr);
  const event1 = JSON.parse(runQualify.stdout);
  assert.equal(event1.kind, "evaluator_qualification");
  assert.equal(event1.data.qualification_id, "qual-1");
  assert.ok(fs.existsSync(path.join(archive(0), "observations", `${event1.id}.json`)));

  // Valid receipt via bin/experiment.mjs observe (passing manifest file path)
  const validObsFile = writeJson("valid-obs.json", {
    kind: "evaluator_qualification",
    source: "external",
    data: { qualification_id: "qual-2", protocol_sha256: study.protocol_sha256, controls: passingControls() },
  });
  const runObs = cli(sb, "experiment.mjs", ["observe", manifestFile(1), validObsFile]);
  assert.equal(runObs.status, 0, runObs.stderr);
  const event2 = JSON.parse(runObs.stdout);
  assert.equal(event2.kind, "evaluator_qualification");
  assert.ok(fs.existsSync(path.join(archive(1), "observations", `${event2.id}.json`)));

  // Non-archive paths (both non-existent dir and existing non-archive dir) refused with zero writes
  const nonArchiveDir = path.join(sb.root, "not-an-archive");
  fs.mkdirSync(nonArchiveDir);
  refusesWithZeroWrites(sb, sb.root, "study.mjs", ["qualify", validFile, path.join(sb.root, "missing-dir")]);
  refusesWithZeroWrites(sb, sb.root, "study.mjs", ["qualify", validFile, nonArchiveDir]);
  refusesWithZeroWrites(sb, sb.root, "experiment.mjs", ["observe", nonArchiveDir, validObsFile]);

  // Unenrolled manifest passed to experiment.mjs observe must NOT enroll or create directories
  const unenrolled = writeJson("unenrolled.experiment.json", {
    ...JSON.parse(fs.readFileSync(manifestFile(0), "utf8")),
    episode_id: "unenrolled-ep-99",
  });
  refusesWithZeroWrites(sb, sb.state, "experiment.mjs", ["observe", unenrolled, validObsFile]);

  // Malformed receipts refused with zero writes
  const badReceipts = [
    ["empty qualification_id", { ...validReceipt, qualification_id: "   " }],
    ["short protocol_sha256", { ...validReceipt, protocol_sha256: "abc" }],
    ["missing control", { ...validReceipt, controls: passingControls().slice(0, 5) }],
    ["duplicate control", { ...validReceipt, controls: [...passingControls(), { kind: "reference", observed: "pass" }] }],
    ["unknown control", { ...validReceipt, controls: [...passingControls(), { kind: "bogus", observed: "fail" }] }],
    ["bad observed value", { ...validReceipt, controls: [{ kind: "reference", observed: "maybe" }, ...passingControls().slice(1)] }],
  ];
  for (const [label, data] of badReceipts) {
    const f = writeJson(`bad-${label.replace(/\s+/g, "-")}.json`, data);
    refusesWithZeroWrites(sb, sb.state, "study.mjs", ["qualify", f, archive(0)]);
    const obsF = writeJson(`bad-obs-${label.replace(/\s+/g, "-")}.json`, { kind: "evaluator_qualification", source: "external", data });
    refusesWithZeroWrites(sb, sb.state, "experiment.mjs", ["observe", archive(0), obsF]);
    refusesWithZeroWrites(sb, sb.state, "experiment.mjs", ["observe", manifestFile(0), obsF]);
  }

  // Wrong protocol_sha256 or archive manifest missing protocol_sha256 refused with zero writes
  const wrongProto = (study.protocol_sha256[0] === "0" ? "1" : "0") + study.protocol_sha256.slice(1);
  const wrongFile = writeJson("wrong-proto.json", { ...validReceipt, protocol_sha256: wrongProto });
  const wrongObsFile = writeJson("wrong-proto-obs.json", { kind: "evaluator_qualification", source: "external", data: { ...validReceipt, protocol_sha256: wrongProto } });
  refusesWithZeroWrites(sb, sb.state, "study.mjs", ["qualify", wrongFile, archive(0)]);
  refusesWithZeroWrites(sb, sb.state, "experiment.mjs", ["observe", manifestFile(0), wrongObsFile]);

  const noProtoArchive = path.join(sb.root, "no-proto-archive");
  fs.mkdirSync(noProtoArchive);
  const baseManifest = JSON.parse(fs.readFileSync(manifestFile(0), "utf8"));
  delete baseManifest.protocol_sha256;
  fs.writeFileSync(path.join(noProtoArchive, "manifest.json"), JSON.stringify(baseManifest, null, 2));
  refusesWithZeroWrites(sb, noProtoArchive, "study.mjs", ["qualify", validFile, noProtoArchive]);
  refusesWithZeroWrites(sb, noProtoArchive, "experiment.mjs", ["observe", noProtoArchive, validObsFile]);
});

test("P-2.2 analyzeStudyV2 sets confirmatory_eligible true when every evaluated episode binds to a latest passing receipt (including superseding an earlier fail)", () => {
  const sb = sandbox("p22");
  const { study, archive } = makeConfirmatoryStudy(sb);
  for (const i of [0, 1]) addClosedBuild(archive(i));

  // Earlier failing receipt under qual-shared, superseded by a later passing receipt
  const failing = passingControls().map((c) => (c.kind === "noop" ? { kind: "noop", observed: "pass" } : c));
  addQualificationObs(archive(0), {
    id: "q-early",
    qualification_id: "qual-shared",
    protocol_sha256: study.protocol_sha256,
    controls: failing,
    recorded_at: "2026-01-01T00:00:00.000Z",
  });
  addQualificationObs(archive(0), {
    id: "q-later",
    qualification_id: "qual-shared",
    protocol_sha256: study.protocol_sha256,
    controls: passingControls(),
    recorded_at: "2026-01-01T01:00:00.000Z",
  });

  addBoundEval(archive(0), study, { qualification_id: "qual-shared" });
  addBoundEval(archive(1), study, { qualification_id: "qual-shared" });

  const analysis = analyzeStudyV2(study, sb.experiments);
  assert.equal(analysis.confirmatory_eligible, true);
  for (const row of analysis.episodes) {
    assert.equal(row.confirmatory_eligible, true);
    assert.equal(row.verified_delivery, true);
    assert.equal(row.confirmed_important_defects, 1);
  }

  // Non-confirmatory study yields confirmatory_eligible: null
  const devStudy = makeConfirmatoryStudy(sb, { studyId: "dev-study-1", heldOut: [{ id: "dev-1", role: "development", sha256: "d".repeat(64) }] });
  const devAnalysis = analyzeStudyV2(devStudy.study, sb.experiments);
  assert.equal(devAnalysis.confirmatory_eligible, null);
  assert.ok(devAnalysis.episodes.every((e) => e.confirmatory_eligible === null));
});

test("P-2.3 analyzeStudyV2 preserves episode data and sets confirmatory_eligible false with named diagnostics for missing/wrong/failing qualifications across all 6 controls", () => {
  const sb = sandbox("p23");

  // 1. Zero bound evaluations (with a closed build to prove episode data is preserved)
  const sZero = makeConfirmatoryStudy(sb, { studyId: "conf-zero", purpose: "confirmatory", heldOut: [] });
  addClosedBuild(sZero.archive(0));
  const rZero = analyzeStudyV2(sZero.study, sb.experiments);
  assert.equal(rZero.confirmatory_eligible, false);
  assert.equal(rZero.episodes.length, 2);
  assert.equal(rZero.episodes[0].delivered, true);
  assert.equal(rZero.episodes[0].outcome, "complete");
  assert.ok(rZero.episodes.every((e) => e.confirmatory_eligible === null));
  assert.ok(rZero.diagnostics.some((d) => (d.error ?? "").includes("no bound evaluations recorded")));

  // 2. Two evaluations where only one is qualified -> study confirmatory_eligible: false, episode data preserved
  const sPartial = makeConfirmatoryStudy(sb, { studyId: "conf-partial" });
  addClosedBuild(sPartial.archive(0));
  addClosedBuild(sPartial.archive(1));
  addQualificationObs(sPartial.archive(0), {
    qualification_id: "qual-ok",
    protocol_sha256: sPartial.study.protocol_sha256,
    controls: passingControls(),
    recorded_at: "2026-01-01T01:00:00.000Z",
  });
  addBoundEval(sPartial.archive(0), sPartial.study, { qualification_id: "qual-ok" });
  addBoundEval(sPartial.archive(1), sPartial.study, {}); // omits qualification_id
  const rPartial = analyzeStudyV2(sPartial.study, sb.experiments);
  assert.equal(rPartial.confirmatory_eligible, false);
  assert.equal(rPartial.episodes[0].confirmatory_eligible, true);
  assert.equal(rPartial.episodes[0].verified_delivery, true);
  assert.equal(rPartial.episodes[0].confirmed_important_defects, 1);
  assert.equal(rPartial.episodes[1].confirmatory_eligible, false);
  assert.equal(rPartial.episodes[1].verified_delivery, true);
  assert.equal(rPartial.episodes[1].confirmed_important_defects, 1);
  assert.ok(rPartial.episodes[1].diagnostics.some((d) => d.includes(sPartial.study.episodes[1].episode_id) && d.includes("qualification_id")));
  assert.ok(rPartial.episodes[1].departures.some((d) => d.includes(sPartial.study.episodes[1].episode_id) && d.includes("qualification_id")));
  assert.ok(rPartial.diagnostics.some((d) => d.episode_id === sPartial.study.episodes[1].episode_id && (d.error ?? "").includes("qualification_id")));

  // 3. Missing qualification_id reference & wrong-protocol receipt, plus mixed qualified + missing/wrong/failing in the same study
  const sRef = makeConfirmatoryStudy(sb, { studyId: "conf-ref-check" });
  addClosedBuild(sRef.archive(0));
  addClosedBuild(sRef.archive(1));
  addQualificationObs(sRef.archive(1), {
    qualification_id: "qual-wrong-proto",
    protocol_sha256: "f".repeat(64),
    controls: passingControls(),
    recorded_at: "2026-01-01T01:00:00.000Z",
  });
  addBoundEval(sRef.archive(0), sRef.study, { qualification_id: "qual-does-not-exist" });
  addBoundEval(sRef.archive(1), sRef.study, { qualification_id: "qual-wrong-proto" });
  const rRef = analyzeStudyV2(sRef.study, sb.experiments);
  assert.equal(rRef.confirmatory_eligible, false);
  assert.equal(rRef.episodes[0].confirmatory_eligible, false);
  assert.equal(rRef.episodes[1].confirmatory_eligible, false);
  assert.equal(rRef.episodes[0].verified_delivery, true);
  assert.equal(rRef.episodes[0].confirmed_important_defects, 1);
  assert.equal(rRef.episodes[1].verified_delivery, true);
  assert.equal(rRef.episodes[1].confirmed_important_defects, 1);
  assert.ok(rRef.episodes[0].diagnostics.some((d) => d.includes(sRef.study.episodes[0].episode_id) && d.includes("qual-does-not-exist")));
  assert.ok(rRef.episodes[0].departures.some((d) => d.includes(sRef.study.episodes[0].episode_id) && d.includes("qual-does-not-exist")));
  assert.ok(rRef.episodes[1].diagnostics.some((d) => d.includes(sRef.study.episodes[1].episode_id) && d.includes("qual-wrong-proto") && d.includes("protocol_sha256")));
  assert.ok(rRef.episodes[1].departures.some((d) => d.includes(sRef.study.episodes[1].episode_id) && d.includes("qual-wrong-proto") && d.includes("protocol_sha256")));

  const mixedCases = [
    {
      label: "missing",
      qualId: "qual-case-0",
      setup: () => {},
      expectToken: "not found",
    },
    {
      label: "wrong-protocol",
      qualId: "qual-case-1",
      setup: (s) => addQualificationObs(s.archive(1), {
        qualification_id: "qual-case-1",
        protocol_sha256: "e".repeat(64),
        controls: passingControls(),
        recorded_at: "2026-01-01T01:00:00.000Z",
      }),
      expectToken: "protocol_sha256",
    },
    {
      label: "failing",
      qualId: "qual-case-2",
      setup: (s) => addQualificationObs(s.archive(1), {
        qualification_id: "qual-case-2",
        protocol_sha256: s.study.protocol_sha256,
        controls: passingControls().map((c) => (c.kind === "valid_alternative" ? { kind: "valid_alternative", observed: "fail" } : c)),
        recorded_at: "2026-01-01T01:00:00.000Z",
      }),
      expectToken: "valid_alternative",
    },
  ];
  for (const mc of mixedCases) {
    const sMix = makeConfirmatoryStudy(sb, { studyId: `conf-mix-${mc.label}` });
    addClosedBuild(sMix.archive(0));
    addClosedBuild(sMix.archive(1));
    addQualificationObs(sMix.archive(0), {
      qualification_id: "qual-ok-mix",
      protocol_sha256: sMix.study.protocol_sha256,
      controls: passingControls(),
      recorded_at: "2026-01-01T01:00:00.000Z",
    });
    mc.setup(sMix);
    addBoundEval(sMix.archive(0), sMix.study, { qualification_id: "qual-ok-mix" });
    addBoundEval(sMix.archive(1), sMix.study, { qualification_id: mc.qualId });
    const rMix = analyzeStudyV2(sMix.study, sb.experiments);
    assert.equal(rMix.confirmatory_eligible, false, mc.label);
    assert.equal(rMix.episodes[0].confirmatory_eligible, true, mc.label);
    assert.equal(rMix.episodes[1].confirmatory_eligible, false, mc.label);
    assert.equal(rMix.episodes[1].verified_delivery, true, mc.label);
    assert.equal(rMix.episodes[1].confirmed_important_defects, 1, mc.label);
    assert.ok(rMix.episodes[1].diagnostics.some((d) => d.includes(sMix.study.episodes[1].episode_id) && d.includes(mc.qualId) && d.includes(mc.expectToken)), mc.label);
    assert.ok(rMix.episodes[1].departures.some((d) => d.includes(sMix.study.episodes[1].episode_id) && d.includes(mc.qualId) && d.includes(mc.expectToken)), mc.label);
  }

  // 4. Every single one of the 6 controls flipped independently from passing matrix (neutral opaque IDs: zero token leakage)
  const allControlKinds = passingControls().map((c) => c.kind);
  for (const [idx, target] of passingControls().entries()) {
    const flipped = passingControls().map((c) => (c.kind === target.kind ? { kind: c.kind, observed: c.observed === "pass" ? "fail" : "pass" } : c));
    const neutralQualId = `qual-flip-${idx}`;
    const sFlip = makeConfirmatoryStudy(sb, { studyId: `conf-flip-${idx}` });
    const epId = sFlip.study.episodes[0].episode_id;
    assert.equal(allControlKinds.some((k) => neutralQualId.includes(k) || epId.includes(k)), false);
    addClosedBuild(sFlip.archive(0));
    addQualificationObs(sFlip.archive(0), {
      qualification_id: neutralQualId,
      protocol_sha256: sFlip.study.protocol_sha256,
      controls: flipped,
      recorded_at: "2026-01-01T01:00:00.000Z",
    });
    addBoundEval(sFlip.archive(0), sFlip.study, { qualification_id: neutralQualId });
    const rFlip = analyzeStudyV2(sFlip.study, sb.experiments);
    assert.equal(rFlip.confirmatory_eligible, false, target.kind);
    assert.equal(rFlip.episodes[0].confirmatory_eligible, false, target.kind);
    assert.equal(rFlip.episodes[0].verified_delivery, true, target.kind);
    assert.equal(rFlip.episodes[0].confirmed_important_defects, 1, target.kind);
    const otherKinds = allControlKinds.filter((k) => k !== target.kind);
    const namesOnlyTarget = (d) => d.includes(epId) && d.includes(neutralQualId) && d.includes(target.kind) && otherKinds.every((k) => !d.includes(k));
    assert.ok(
      rFlip.episodes[0].diagnostics.some(namesOnlyTarget),
      `expected diagnostic naming only ${target.kind}, got ${JSON.stringify(rFlip.episodes[0].diagnostics)}`,
    );
    assert.ok(
      rFlip.episodes[0].departures.some(namesOnlyTarget),
      `expected departure naming only ${target.kind}, got ${JSON.stringify(rFlip.episodes[0].departures)}`,
    );
    assert.ok(
      rFlip.diagnostics.some((d) => d.episode_id === epId && (d.error ?? "").includes(target.kind) && otherKinds.every((k) => !(d.error ?? "").includes(k))),
      target.kind,
    );
  }

  // 5. Pass-then-fail re-qualification under the same qualification_id (equal timestamp tie-break AND strictly newer timestamp)
  const sPassFailTie = makeConfirmatoryStudy(sb, { studyId: "conf-pass-fail-tie" });
  addClosedBuild(sPassFailTie.archive(0));
  addQualificationObs(sPassFailTie.archive(0), {
    id: "0000-pass",
    qualification_id: "qual-requal-tie",
    protocol_sha256: sPassFailTie.study.protocol_sha256,
    controls: passingControls(),
    recorded_at: "2026-01-01T01:00:00.000Z",
  });
  addQualificationObs(sPassFailTie.archive(0), {
    id: "9999-fail",
    qualification_id: "qual-requal-tie",
    protocol_sha256: sPassFailTie.study.protocol_sha256,
    controls: passingControls().map((c) => (c.kind === "over_permissive" ? { kind: "over_permissive", observed: "pass" } : c)),
    recorded_at: "2026-01-01T01:00:00.000Z",
  });
  addBoundEval(sPassFailTie.archive(0), sPassFailTie.study, { qualification_id: "qual-requal-tie" });
  const rPassFailTie = analyzeStudyV2(sPassFailTie.study, sb.experiments);
  assert.equal(rPassFailTie.confirmatory_eligible, false);
  assert.equal(rPassFailTie.episodes[0].confirmatory_eligible, false);
  assert.equal(rPassFailTie.episodes[0].verified_delivery, true);
  assert.equal(rPassFailTie.episodes[0].confirmed_important_defects, 1);
  assert.ok(rPassFailTie.episodes[0].diagnostics.some((d) => d.includes("qual-requal-tie") && d.includes("over_permissive")));
  assert.ok(rPassFailTie.episodes[0].departures.some((d) => d.includes("qual-requal-tie") && d.includes("over_permissive")));

  const sPassFailNewer = makeConfirmatoryStudy(sb, { studyId: "conf-pass-fail-newer" });
  addClosedBuild(sPassFailNewer.archive(0));
  addQualificationObs(sPassFailNewer.archive(0), {
    id: "zzzz-pass-earlier",
    qualification_id: "qual-requal-newer",
    protocol_sha256: sPassFailNewer.study.protocol_sha256,
    controls: passingControls(),
    recorded_at: "2026-01-01T01:00:00.000Z",
  });
  addQualificationObs(sPassFailNewer.archive(0), {
    id: "0000-fail-newer",
    qualification_id: "qual-requal-newer",
    protocol_sha256: sPassFailNewer.study.protocol_sha256,
    controls: passingControls().map((c) => (c.kind === "invalid_state_transition" ? { kind: "invalid_state_transition", observed: "pass" } : c)),
    recorded_at: "2026-01-01T02:00:00.000Z",
  });
  addBoundEval(sPassFailNewer.archive(0), sPassFailNewer.study, { qualification_id: "qual-requal-newer" });
  const rPassFailNewer = analyzeStudyV2(sPassFailNewer.study, sb.experiments);
  assert.equal(rPassFailNewer.confirmatory_eligible, false);
  assert.equal(rPassFailNewer.episodes[0].confirmatory_eligible, false);
  assert.equal(rPassFailNewer.episodes[0].verified_delivery, true);
  assert.equal(rPassFailNewer.episodes[0].confirmed_important_defects, 1);
  assert.ok(rPassFailNewer.episodes[0].diagnostics.some((d) => d.includes("qual-requal-newer") && d.includes("invalid_state_transition")));
  assert.ok(rPassFailNewer.episodes[0].departures.some((d) => d.includes("qual-requal-newer") && d.includes("invalid_state_transition")));

  // 6. Extra null / non-object control entry in archived receipt must fail closed
  const sExtraNull = makeConfirmatoryStudy(sb, { studyId: "conf-extra-null" });
  addClosedBuild(sExtraNull.archive(0));
  addQualificationObs(sExtraNull.archive(0), {
    qualification_id: "qual-extra-null",
    protocol_sha256: sExtraNull.study.protocol_sha256,
    controls: [...passingControls(), null],
    recorded_at: "2026-01-01T01:00:00.000Z",
  });
  addBoundEval(sExtraNull.archive(0), sExtraNull.study, { qualification_id: "qual-extra-null" });
  const rExtraNull = analyzeStudyV2(sExtraNull.study, sb.experiments);
  assert.equal(rExtraNull.confirmatory_eligible, false);
  assert.equal(rExtraNull.episodes[0].confirmatory_eligible, false);
  assert.equal(rExtraNull.episodes[0].verified_delivery, true);
  assert.equal(rExtraNull.episodes[0].confirmed_important_defects, 1);
  assert.ok(rExtraNull.episodes[0].diagnostics.some((d) => d.includes("qual-extra-null") && d.includes("malformed")));
  assert.ok(rExtraNull.episodes[0].departures.some((d) => d.includes("qual-extra-null") && d.includes("malformed")));

  // 7. Unparseable recorded_at alongside a passing receipt (or alone) must fail closed and disqualify qualification_id
  const sBadTs = makeConfirmatoryStudy(sb, { studyId: "conf-bad-ts" });
  addClosedBuild(sBadTs.archive(0));
  addQualificationObs(sBadTs.archive(0), {
    id: "q-valid-pass",
    qualification_id: "qual-bad-ts",
    protocol_sha256: sBadTs.study.protocol_sha256,
    controls: passingControls(),
    recorded_at: "2026-01-01T01:00:00.000Z",
  });
  addQualificationObs(sBadTs.archive(0), {
    id: "q-corrupt-ts",
    qualification_id: "qual-bad-ts",
    protocol_sha256: sBadTs.study.protocol_sha256,
    controls: passingControls(),
    recorded_at: "not-an-iso-timestamp",
  });
  addBoundEval(sBadTs.archive(0), sBadTs.study, { qualification_id: "qual-bad-ts" });
  const rBadTs = analyzeStudyV2(sBadTs.study, sb.experiments);
  assert.equal(rBadTs.confirmatory_eligible, false);
  assert.equal(rBadTs.episodes[0].confirmatory_eligible, false);
  assert.equal(rBadTs.episodes[0].verified_delivery, true);
  assert.equal(rBadTs.episodes[0].confirmed_important_defects, 1);
  assert.ok(rBadTs.episodes[0].diagnostics.some((d) => d.includes("qual-bad-ts") && d.includes("recorded_at")));
  assert.ok(rBadTs.episodes[0].departures.some((d) => d.includes("qual-bad-ts") && d.includes("recorded_at")));

  // 8. Receipt archived under corrupt or protocol_sha256-mismatched manifest must NOT certify evaluations
  for (const [label, corruptManifest] of [
    ["corrupt-json", "{not-valid-json"],
    ["mismatched-proto", (orig) => JSON.stringify({ ...JSON.parse(orig), protocol_sha256: "e".repeat(64) }, null, 2)],
  ]) {
    const sBadManifest = makeConfirmatoryStudy(sb, { studyId: `conf-bad-man-${label}` });
    addClosedBuild(sBadManifest.archive(0));
    addQualificationObs(sBadManifest.archive(1), {
      qualification_id: `qual-bad-man-${label}`,
      protocol_sha256: sBadManifest.study.protocol_sha256,
      controls: passingControls(),
      recorded_at: "2026-01-01T01:00:00.000Z",
    });
    const manifestPath1 = path.join(sBadManifest.archive(1), "manifest.json");
    const origManifest1 = fs.readFileSync(manifestPath1, "utf8");
    fs.writeFileSync(manifestPath1, typeof corruptManifest === "function" ? corruptManifest(origManifest1) : corruptManifest);
    addBoundEval(sBadManifest.archive(0), sBadManifest.study, { qualification_id: `qual-bad-man-${label}` });
    const rBadManifest = analyzeStudyV2(sBadManifest.study, sb.experiments);
    assert.equal(rBadManifest.confirmatory_eligible, false, label);
    assert.equal(rBadManifest.episodes[0].confirmatory_eligible, false, label);
    assert.equal(rBadManifest.episodes[0].verified_delivery, true, label);
    assert.equal(rBadManifest.episodes[0].confirmed_important_defects, 1, label);
    assert.ok(rBadManifest.diagnostics.some((d) => (d.error ?? "").includes("manifest")), label);
  }
});
