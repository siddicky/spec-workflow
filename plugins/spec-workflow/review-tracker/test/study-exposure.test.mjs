// Pins P-3.1 to P-3.3: three-tier corpus partitions, shared exposure ledger, and cross-study disqualifier.
import test, { mock } from "node:test";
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
const { recordObservation } = await import("../server/experiment.mjs");

const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const ARMS = ["baseline-arm", "candidate-arm"];

function sandbox(label) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `study-exp-${label}-`)));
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

function makeProtocol(sb, { studyId, heldOut }) {
  const inputs = path.join(sb.root, `inputs-${studyId}`);
  fs.mkdirSync(inputs, { recursive: true });
  const protocolDoc = path.join(inputs, "protocol.md");
  fs.writeFileSync(protocolDoc, `protocol ${studyId}\n`);
  return {
    study_id: studyId,
    hypothesis: "arms differ",
    primary_metric: "verified_delivery",
    evaluation_protocol: "eval-v2",
    evaluation_protocol_file: protocolDoc,
    evaluation_window_days: 14,
    missing_measurement_policy: "count as failure",
    harness_version: "h-1",
    seed: "02".repeat(32),
    held_out: heldOut,
    arms: ARMS.map((arm_id) => ({
      arm_id,
      description: `${arm_id} description`,
      workflow: { models: { executor_model: `m-${arm_id}` }, budgets: { wave_cap: 4 } },
    })),
  };
}

function makeTasks() {
  return [1, 2].map((i) => ({ task_id: `t-${i}`, block_id: "b-1", base_sha: "1".repeat(40) }));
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

function addClosedBuild(root) {
  const patch = "diff --git a/a.txt b/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+ok\n";
  const bytes = Buffer.from(patch, "utf8");
  const digest = sha(bytes);
  fs.mkdirSync(path.join(root, "blobs"), { recursive: true });
  fs.writeFileSync(path.join(root, "blobs", digest), bytes);
  const runDir = path.join(root, "runs", "i-1");
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(
    path.join(runDir, `1-${crypto.randomUUID()}.json`),
    JSON.stringify({
      schema_version: 1,
      captured_at: "2026-01-01T01:00:00.000Z",
      runtime: {},
      state: { run_id: "i-1", kind: "implement", status: "closed", outcome: "complete", created_at: "2026-01-01T00:00:00.000Z", closed_at: "2026-01-01T01:00:00.000Z", revision: 1, server_version: "h-1" },
      artifacts: [],
      code: [{ repo: "repo", base_sha: "base", head_sha: "head", status: "captured", sha256: digest, blob: `blobs/${digest}` }],
    }),
  );
}

test("P-3.1 assignStudyV2 accepts development, validation, and confirmatory alongside legacy roles and refuses cross-class digest reuse", () => {
  const sb = sandbox("p31");
  const dDev = "1".repeat(64);
  const dVal = "2".repeat(64);
  const dConf = "3".repeat(64);
  const dTune = "4".repeat(64);
  const dHeld = "5".repeat(64);

  const studyDir = path.join(sb.root, "study-valid");
  const study = assignStudyV2(
    makeProtocol(sb, {
      studyId: "partition-ok",
      heldOut: [
        { id: "c-dev", role: "development", sha256: dDev },
        { id: "c-val", role: "validation", sha256: dVal },
        { id: "c-conf", role: "confirmatory", sha256: dConf },
        { id: "c-tune", role: "tuning", sha256: dTune },
        { id: "c-held", role: "held_out", sha256: dHeld },
      ],
    }),
    makeTasks(),
    studyDir,
    { stateDir: sb.state },
  );
  assert.deepEqual(study.held_out.map((e) => e.role), ["development", "validation", "confirmatory", "tuning", "held_out"]);

  for (const confRole of ["confirmatory", "held_out"]) {
    for (const nonConfRole of ["development", "validation", "tuning"]) {
      const collisionDir = path.join(sb.root, `collision-${confRole}-${nonConfRole}`);
      const before = snapshot(sb.state);
      assert.throws(
        () => assignStudyV2(
          makeProtocol(sb, {
            studyId: `col-${confRole}-${nonConfRole}`,
            heldOut: [
              { id: "n1", role: nonConfRole, sha256: dDev },
              { id: "c1", role: confRole, sha256: dDev.toUpperCase() },
            ],
          }),
          makeTasks(),
          collisionDir,
          { stateDir: sb.state },
        ),
        /share sha256/i,
      );
      assert.equal(fs.existsSync(collisionDir), false);
      assert.deepEqual([...snapshot(sb.state)], [...before]);
    }
  }

  const badRoleDir = path.join(sb.root, "bad-role");
  assert.throws(
    () => assignStudyV2(
      makeProtocol(sb, { studyId: "bad-role-study", heldOut: [{ id: "x1", role: "production", sha256: dDev }] }),
      makeTasks(),
      badRoleDir,
      { stateDir: sb.state },
    ),
    /role/,
  );
  assert.equal(fs.existsSync(badRoleDir), false);
});

test("P-3.2 study.mjs expose and experiment.mjs observe write both episode observation and shared .corpus-exposures ledger, refusing invalid inputs with zero writes", () => {
  const sb = sandbox("p32");
  const studyDir = path.join(sb.root, "study-expose");
  const study = assignStudyV2(
    makeProtocol(sb, { studyId: "expose-study", heldOut: [{ id: "dev-1", role: "development", sha256: "a".repeat(64) }] }),
    makeTasks(),
    studyDir,
    { stateDir: sb.state },
  );
  const archive = (i) => path.join(sb.experiments, ".episodes-v2", study.episodes[i].episode_id);
  const writeJson = (name, obj) => {
    const f = path.join(sb.root, name);
    fs.writeFileSync(f, JSON.stringify(obj, null, 2));
    return f;
  };

  const validExposure = {
    corpus_digest: "A".repeat(64),
    candidate_digest: "b".repeat(64),
    purpose: "development",
    protocol_digest: "c".repeat(64),
    evaluation_id: "eval-1",
    exposed_to_optimizer: true,
  };
  const expFile = writeJson("exposure.json", validExposure);
  const resExpose = cli(sb, "study.mjs", ["expose", expFile, archive(0)]);
  assert.equal(resExpose.status, 0, resExpose.stderr);
  const ev1 = JSON.parse(resExpose.stdout);
  assert.equal(ev1.kind, "corpus_exposure");
  const epObs1 = JSON.parse(fs.readFileSync(path.join(archive(0), "observations", `${ev1.id}.json`), "utf8"));
  const ledger1 = JSON.parse(fs.readFileSync(path.join(sb.experiments, ".corpus-exposures", `${ev1.id}.json`), "utf8"));
  assert.equal(epObs1.kind, "corpus_exposure");
  assert.equal(epObs1.id, ev1.id);
  assert.deepEqual(epObs1.data, validExposure);
  assert.equal(ledger1.kind, "corpus_exposure");
  assert.equal(ledger1.id, ev1.id);
  assert.deepEqual(ledger1.data, validExposure);
  assert.deepEqual(ledger1, epObs1);

  // Also test explicit [archives-root] and bin/experiment.mjs observe
  const customRoot = path.join(sb.root, "custom-archives-root");
  const resExposeCustom = cli(sb, "study.mjs", ["expose", expFile, archive(0), customRoot]);
  assert.equal(resExposeCustom.status, 0, resExposeCustom.stderr);
  const ev2 = JSON.parse(resExposeCustom.stdout);
  const epObs2 = JSON.parse(fs.readFileSync(path.join(archive(0), "observations", `${ev2.id}.json`), "utf8"));
  const ledger2 = JSON.parse(fs.readFileSync(path.join(customRoot, ".corpus-exposures", `${ev2.id}.json`), "utf8"));
  assert.equal(epObs2.kind, "corpus_exposure");
  assert.equal(epObs2.id, ev2.id);
  assert.deepEqual(epObs2.data, validExposure);
  assert.deepEqual(ledger2, epObs2);

  const obsData = { ...validExposure, exposed_to_optimizer: false };
  const obsFile = writeJson("exposure-obs.json", { kind: "corpus_exposure", source: "harness", data: obsData });
  const resObs = cli(sb, "experiment.mjs", ["observe", path.join(studyDir, `${study.episodes[1].episode_id}.experiment.json`), obsFile]);
  assert.equal(resObs.status, 0, resObs.stderr);
  const ev3 = JSON.parse(resObs.stdout);
  const epObs3 = JSON.parse(fs.readFileSync(path.join(archive(1), "observations", `${ev3.id}.json`), "utf8"));
  const ledger3 = JSON.parse(fs.readFileSync(path.join(sb.experiments, ".corpus-exposures", `${ev3.id}.json`), "utf8"));
  assert.equal(ev3.kind, "corpus_exposure");
  assert.equal(epObs3.kind, "corpus_exposure");
  assert.equal(epObs3.id, ev3.id);
  assert.equal(epObs3.source, "harness");
  assert.deepEqual(epObs3.data, obsData);
  assert.equal(ledger3.kind, "corpus_exposure");
  assert.equal(ledger3.id, ev3.id);
  assert.deepEqual(ledger3.data, obsData);
  assert.deepEqual(ledger3, epObs3);

  // Refusals writing zero files
  const nonArchive = path.join(sb.root, "non-archive");
  fs.mkdirSync(nonArchive);
  refusesWithZeroWrites(sb, sb.root, "study.mjs", ["expose", expFile, path.join(sb.root, "no-such-dir")]);
  refusesWithZeroWrites(sb, sb.root, "study.mjs", ["expose", expFile, nonArchive]);
  refusesWithZeroWrites(sb, sb.root, "experiment.mjs", ["observe", nonArchive, obsFile]);

  const malformedArchive = path.join(sb.root, "malformed-manifest-archive");
  fs.mkdirSync(malformedArchive);
  fs.writeFileSync(path.join(malformedArchive, "manifest.json"), "{not-valid-json");
  refusesWithZeroWrites(sb, sb.root, "study.mjs", ["expose", expFile, malformedArchive]);
  refusesWithZeroWrites(sb, sb.root, "experiment.mjs", ["observe", malformedArchive, obsFile]);

  const invalidManifestArchive = path.join(sb.root, "invalid-manifest-archive");
  fs.mkdirSync(invalidManifestArchive);
  fs.writeFileSync(path.join(invalidManifestArchive, "manifest.json"), JSON.stringify({ schema_version: 1 }));
  refusesWithZeroWrites(sb, sb.root, "study.mjs", ["expose", expFile, invalidManifestArchive]);
  refusesWithZeroWrites(sb, sb.root, "experiment.mjs", ["observe", invalidManifestArchive, obsFile]);

  const unenrolledManifest = writeJson("unenrolled-expose.experiment.json", {
    ...JSON.parse(fs.readFileSync(path.join(studyDir, `${study.episodes[0].episode_id}.experiment.json`), "utf8")),
    episode_id: "unenrolled-expose-99",
  });
  refusesWithZeroWrites(sb, sb.state, "experiment.mjs", ["observe", unenrolledManifest, obsFile]);

  const badExposures = [
    ["bad-corpus-digest", { ...validExposure, corpus_digest: "xyz" }],
    ["bad-candidate-digest", { ...validExposure, candidate_digest: "123" }],
    ["bad-protocol-digest", { ...validExposure, protocol_digest: "456" }],
    ["bad-purpose", { ...validExposure, purpose: "staging" }],
    ["empty-eval-id", { ...validExposure, evaluation_id: "" }],
    ["non-boolean-exposed", { ...validExposure, exposed_to_optimizer: "true" }],
  ];
  for (const [label, data] of badExposures) {
    const f = writeJson(`bad-${label}.json`, data);
    refusesWithZeroWrites(sb, sb.state, "study.mjs", ["expose", f, archive(0)]);
    const oF = writeJson(`bad-obs-${label}.json`, { kind: "corpus_exposure", source: "harness", data });
    refusesWithZeroWrites(sb, sb.state, "experiment.mjs", ["observe", archive(0), oF]);
  }

  // Fail-safe write ordering: if shared .corpus-exposures ledger write fails (EACCES), zero episode observation is written
  const failStudy = assignStudyV2(
    makeProtocol(sb, { studyId: "expose-fail-study", heldOut: [{ id: "dev-fail", role: "development", sha256: "d".repeat(64) }] }),
    makeTasks(),
    path.join(sb.root, "study-expose-fail"),
    { stateDir: sb.state },
  );
  const failArchive = path.join(sb.experiments, ".episodes-v2", failStudy.episodes[0].episode_id);
  const sharedLedgerDir = path.join(sb.experiments, ".corpus-exposures");
  const ledgerBeforeMock = snapshot(sharedLedgerDir);
  const archiveBeforeMock = snapshot(failArchive);
  const origOpenSync = fs.openSync;
  const openMock = mock.method(fs, "openSync", function (p, ...rest) {
    if (String(p).startsWith(sharedLedgerDir + path.sep)) {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    }
    return origOpenSync.call(fs, p, ...rest);
  });
  try {
    assert.throws(
      () => recordObservation({ root: failArchive }, { kind: "corpus_exposure", source: "harness", data: validExposure }),
      /EACCES|cannot be written/,
    );
  } finally {
    openMock.mock.restore();
  }
  assert.equal(fs.existsSync(path.join(failArchive, "observations")), false);
  assert.deepEqual([...snapshot(failArchive)], [...archiveBeforeMock]);
  assert.deepEqual([...snapshot(sharedLedgerDir)], [...ledgerBeforeMock]);

  if (typeof process.getuid === "function" && process.getuid() !== 0) {
    fs.chmodSync(sharedLedgerDir, 0o500);
    try {
      const failCliObserve = refusesWithZeroWrites(sb, failArchive, "experiment.mjs", ["observe", failArchive, obsFile]);
      assert.match(failCliObserve.stderr, /EACCES|permission denied|cannot be written/i);
      const failCliExpose = cli(sb, "study.mjs", ["expose", expFile, failArchive]);
      assert.notEqual(failCliExpose.status, 0);
      assert.equal(fs.existsSync(path.join(failArchive, "observations")), false);
    } finally {
      fs.chmodSync(sharedLedgerDir, 0o700);
    }
  }
});

test("P-3.3 cross-study CLI analyze detects case-insensitive optimizer exposure from earlier development study while non-optimizer and unrelated exposures do not disqualify", () => {
  const sb = sandbox("p33");
  const exposedDigest = "AbCdEf01".repeat(8);
  const cleanConfDigest = "12345678".repeat(8);
  const unrelatedDigest = "9999aaaa".repeat(8);

  const writeJson = (name, obj) => {
    const f = path.join(sb.root, name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(obj, null, 2));
    return f;
  };

  // Study A (development): records mixed-case optimizer exposure for exposedDigest,
  // non-optimizer exposure for cleanConfDigest, and optimizer exposure for unrelatedDigest.
  const studyADir = path.join(sb.root, "study-A");
  const studyA = assignStudyV2(
    makeProtocol(sb, {
      studyId: "study-dev-A",
      heldOut: [{ id: "dev-corpus", role: "development", sha256: exposedDigest }],
    }),
    makeTasks(),
    studyADir,
    { stateDir: sb.state },
  );
  const archiveA0 = path.join(sb.experiments, ".episodes-v2", studyA.episodes[0].episode_id);
  const expTrueFile = writeJson("exp-true.json", {
    corpus_digest: exposedDigest.toUpperCase(),
    candidate_digest: "b".repeat(64),
    purpose: "development",
    protocol_digest: studyA.protocol_sha256,
    evaluation_id: "eval-dev-1",
    exposed_to_optimizer: true,
  });
  const expFalseCleanFile = writeJson("exp-false-clean.json", {
    corpus_digest: cleanConfDigest.toUpperCase(),
    candidate_digest: "b".repeat(64),
    purpose: "confirmatory",
    protocol_digest: studyA.protocol_sha256,
    evaluation_id: "eval-dev-2",
    exposed_to_optimizer: false,
  });
  const expTrueUnrelatedFile = writeJson("exp-true-unrelated.json", {
    corpus_digest: unrelatedDigest,
    candidate_digest: "b".repeat(64),
    purpose: "development",
    protocol_digest: studyA.protocol_sha256,
    evaluation_id: "eval-dev-3",
    exposed_to_optimizer: true,
  });
  for (const f of [expTrueFile, expFalseCleanFile, expTrueUnrelatedFile]) {
    const r = cli(sb, "study.mjs", ["expose", f, archiveA0]);
    assert.equal(r.status, 0, r.stderr);
  }

  // Helper to assign, build, qualify, evaluate, and CLI-analyze a confirmatory study
  const runConfirmatory = (studyId, confDigest) => {
    const dir = path.join(sb.root, `study-${studyId}`);
    const study = assignStudyV2(
      makeProtocol(sb, {
        studyId,
        heldOut: [{ id: "conf-corpus", role: "confirmatory", sha256: confDigest }],
      }),
      makeTasks(),
      dir,
      { stateDir: sb.state },
    );
    const studyFile = path.join(dir, "study.json");
    const epArchive = path.join(sb.experiments, ".episodes-v2", study.episodes[0].episode_id);
    addClosedBuild(epArchive);
    const qualFile = writeJson(`qual-${studyId}.json`, {
      qualification_id: `qual-${studyId}`,
      protocol_sha256: study.protocol_sha256,
      controls: passingControls(),
    });
    assert.equal(cli(sb, "study.mjs", ["qualify", qualFile, epArchive]).status, 0);
    const packet = blindEpisodeV2(epArchive, study);
    const packetFile = writeJson(`packet-${studyId}.json`, packet);
    const evalFile = writeJson(`eval-${studyId}.json`, {
      schema_version: 2,
      evaluator_id: packet.evaluator_id,
      protocol: packet.evaluation_protocol,
      protocol_sha256: packet.protocol_sha256,
      packet_sha256: packet.packet_sha256,
      final_revisions: packet.final_revisions,
      patch_sha256: packet.patches.map((p) => p.sha256),
      verified_delivery: true,
      qualification_id: `qual-${studyId}`,
      findings: [{ id: "F1", disposition: "confirmed", severity: "MAJOR", basis: "observed", evidence: { command: "npm test", exit_code: 1 } }],
      evidence: "ran checks",
    });
    const evRun = cli(sb, "study.mjs", ["evaluate", packetFile, evalFile, epArchive, studyFile]);
    assert.equal(evRun.status, 0, evRun.stderr);
    const analyzeRun = cli(sb, "study.mjs", ["analyze", studyFile]);
    assert.equal(analyzeRun.status, 0, analyzeRun.stderr);
    return JSON.parse(analyzeRun.stdout);
  };

  // Study B uses lowercase exposedDigest -> disqualified via cross-study shared ledger
  const analysisB = runConfirmatory("study-conf-B", exposedDigest.toLowerCase());
  assert.equal(analysisB.confirmatory_eligible, false);
  assert.ok(analysisB.diagnostics.some((d) => (d.error ?? "").includes("confirmatory corpus previously exposed to optimizer")));
  assert.ok(analysisB.episodes[0].departures.includes("confirmatory corpus previously exposed to optimizer"));
  assert.equal(analysisB.episodes[0].verified_delivery, true);
  assert.equal(analysisB.episodes[0].confirmed_important_defects, 1);

  // Study C uses cleanConfDigest (which had exposed_to_optimizer: false) -> confirmatory_eligible: true
  const analysisC = runConfirmatory("study-conf-C", cleanConfDigest.toLowerCase());
  assert.equal(analysisC.confirmatory_eligible, true);
  assert.equal(analysisC.episodes[0].confirmatory_eligible, true);

  // Unreadable recorded exposure in shared .corpus-exposures ledger must fail closed (never confirmatory_eligible: true)
  const studyC = JSON.parse(fs.readFileSync(path.join(sb.root, "study-study-conf-C", "study.json"), "utf8"));
  const ledgerDir = path.join(sb.experiments, ".corpus-exposures");
  const ledgerFiles = fs.readdirSync(ledgerDir).filter((f) => f.endsWith(".json"));
  assert.ok(ledgerFiles.length > 0);
  const unreadableTarget = path.join(ledgerDir, ledgerFiles[0]);

  const origReadFileSync = fs.readFileSync;
  const readMock = mock.method(fs, "readFileSync", function (p, ...rest) {
    if (path.resolve(String(p)) === path.resolve(unreadableTarget)) {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    }
    return origReadFileSync.call(fs, p, ...rest);
  });
  let unreadFileAnalysis;
  try {
    unreadFileAnalysis = analyzeStudyV2(studyC, sb.experiments);
  } finally {
    readMock.mock.restore();
  }
  assert.equal(unreadFileAnalysis.confirmatory_eligible, false);
  assert.equal(unreadFileAnalysis.episodes[0].confirmatory_eligible, false);
  assert.equal(unreadFileAnalysis.episodes[0].verified_delivery, true);
  assert.equal(unreadFileAnalysis.episodes[0].confirmed_important_defects, 1);
  assert.ok(unreadFileAnalysis.diagnostics.some((d) => (d.error ?? "").includes("corpus exposure ledger unreadable")));
  assert.ok(unreadFileAnalysis.episodes[0].departures.includes("corpus exposure ledger unreadable"));

  const origReaddirSync = fs.readdirSync;
  const readdirMock = mock.method(fs, "readdirSync", function (p, ...rest) {
    if (path.resolve(String(p)) === path.resolve(ledgerDir)) {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    }
    return origReaddirSync.call(fs, p, ...rest);
  });
  let unreadDirAnalysis;
  try {
    unreadDirAnalysis = analyzeStudyV2(studyC, sb.experiments);
  } finally {
    readdirMock.mock.restore();
  }
  assert.equal(unreadDirAnalysis.confirmatory_eligible, false);
  assert.equal(unreadDirAnalysis.episodes[0].confirmatory_eligible, false);
  assert.equal(unreadDirAnalysis.episodes[0].verified_delivery, true);
  assert.ok(unreadDirAnalysis.diagnostics.some((d) => (d.error ?? "").includes("corpus exposure ledger unreadable")));
  assert.ok(unreadDirAnalysis.episodes[0].departures.includes("corpus exposure ledger unreadable"));

  // Corrupt JSON in .corpus-exposures via CLI study.mjs analyze also fails closed
  const corruptEntryPath = path.join(ledgerDir, "corrupt-entry.json");
  fs.writeFileSync(corruptEntryPath, "{not-valid-json");
  const corruptRun = cli(sb, "study.mjs", ["analyze", path.join(sb.root, "study-study-conf-C", "study.json")]);
  assert.equal(corruptRun.status, 0, corruptRun.stderr);
  const corruptAnalysis = JSON.parse(corruptRun.stdout);
  assert.equal(corruptAnalysis.confirmatory_eligible, false);
  assert.equal(corruptAnalysis.episodes[0].confirmatory_eligible, false);
  assert.equal(corruptAnalysis.episodes[0].verified_delivery, true);
  assert.ok(corruptAnalysis.diagnostics.some((d) => (d.error ?? "").includes("corpus exposure ledger unreadable")));
  assert.ok(corruptAnalysis.episodes[0].departures.includes("corpus exposure ledger unreadable"));
  fs.rmSync(corruptEntryPath);

  // Mocking fs.existsSync to return false for .corpus-exposures must NOT mask a recorded exposure or unreadable ledger
  const studyB = JSON.parse(fs.readFileSync(path.join(sb.root, "study-study-conf-B", "study.json"), "utf8"));
  const origExistsSync = fs.existsSync;
  const existsFalseMock = mock.method(fs, "existsSync", function (p, ...rest) {
    if (path.resolve(String(p)) === path.resolve(ledgerDir)) return false;
    return origExistsSync.call(fs, p, ...rest);
  });
  let hiddenExistsAnalysis;
  try {
    hiddenExistsAnalysis = analyzeStudyV2(studyB, sb.experiments);
  } finally {
    existsFalseMock.mock.restore();
  }
  assert.equal(hiddenExistsAnalysis.confirmatory_eligible, false);
  assert.equal(hiddenExistsAnalysis.episodes[0].confirmatory_eligible, false);
  assert.equal(hiddenExistsAnalysis.episodes[0].verified_delivery, true);
  assert.ok(hiddenExistsAnalysis.episodes[0].departures.includes("confirmatory corpus previously exposed to optimizer"));

  // Unreadable ledger file (dangling symlink *.json inside .corpus-exposures) must fail closed while preserving episode data
  const danglingFile = path.join(ledgerDir, "dangling-entry.json");
  fs.symlinkSync(path.join(sb.root, "does-not-exist.json"), danglingFile);
  const danglingFileAnalysis = analyzeStudyV2(studyC, sb.experiments);
  fs.rmSync(danglingFile);
  assert.equal(danglingFileAnalysis.confirmatory_eligible, false);
  assert.equal(danglingFileAnalysis.episodes[0].confirmatory_eligible, false);
  assert.equal(danglingFileAnalysis.episodes[0].verified_delivery, true);
  assert.equal(danglingFileAnalysis.episodes[0].confirmed_important_defects, 1);
  assert.ok(danglingFileAnalysis.diagnostics.some((d) => (d.error ?? "").includes("corpus exposure ledger unreadable")));
  assert.ok(danglingFileAnalysis.episodes[0].departures.includes("corpus exposure ledger unreadable"));

  // Inaccessible/dangling .corpus-exposures directory (dangling symlink AND regular file ENOTDIR AND chmod 000 on non-root)
  const backupLedger = path.join(sb.root, "ledger-backup");
  fs.renameSync(ledgerDir, backupLedger);
  try {
    // 1. Dangling symlink at .corpus-exposures (also affects Study B previously disqualified corpus)
    fs.symlinkSync(path.join(sb.root, "missing-ledger-target"), ledgerDir);
    const danglingDirB = analyzeStudyV2(studyB, sb.experiments);
    assert.equal(danglingDirB.confirmatory_eligible, false);
    assert.equal(danglingDirB.episodes[0].confirmatory_eligible, false);
    assert.equal(danglingDirB.episodes[0].verified_delivery, true);
    assert.ok(danglingDirB.diagnostics.some((d) => (d.error ?? "").includes("corpus exposure ledger unreadable")));
    assert.ok(danglingDirB.episodes[0].departures.includes("corpus exposure ledger unreadable"));
    fs.rmSync(ledgerDir);

    // 2. Regular file at .corpus-exposures (ENOTDIR)
    fs.writeFileSync(ledgerDir, "not a directory");
    const fileAtLedgerC = analyzeStudyV2(studyC, sb.experiments);
    assert.equal(fileAtLedgerC.confirmatory_eligible, false);
    assert.equal(fileAtLedgerC.episodes[0].confirmatory_eligible, false);
    assert.equal(fileAtLedgerC.episodes[0].verified_delivery, true);
    assert.ok(fileAtLedgerC.diagnostics.some((d) => (d.error ?? "").includes("corpus exposure ledger unreadable")));
    fs.rmSync(ledgerDir);
  } finally {
    fs.rmSync(ledgerDir, { recursive: true, force: true });
    fs.renameSync(backupLedger, ledgerDir);
  }

  // Real chmod 000 on .corpus-exposures when running as non-root
  if (typeof process.getuid === "function" && process.getuid() !== 0) {
    fs.chmodSync(ledgerDir, 0o000);
    let chmodAnalysis;
    try {
      chmodAnalysis = analyzeStudyV2(studyB, sb.experiments);
    } finally {
      fs.chmodSync(ledgerDir, 0o700);
    }
    assert.equal(chmodAnalysis.confirmatory_eligible, false);
    assert.equal(chmodAnalysis.episodes[0].confirmatory_eligible, false);
    assert.equal(chmodAnalysis.episodes[0].verified_delivery, true);
    assert.ok(chmodAnalysis.diagnostics.some((d) => (d.error ?? "").includes("corpus exposure ledger unreadable")));
  }

  // Episode-level dangling observations symlink on an un-evaluated episode in Study C must also fail closed
  const ep1Obs = path.join(sb.experiments, ".episodes-v2", studyC.episodes[1].episode_id, "observations");
  fs.symlinkSync(path.join(sb.root, "missing-ep-obs-target"), ep1Obs);
  const danglingEpObsAnalysis = analyzeStudyV2(studyC, sb.experiments);
  fs.rmSync(ep1Obs);
  assert.equal(danglingEpObsAnalysis.confirmatory_eligible, false);
  assert.equal(danglingEpObsAnalysis.episodes[0].confirmatory_eligible, false);
  assert.equal(danglingEpObsAnalysis.episodes[0].verified_delivery, true);
  assert.equal(danglingEpObsAnalysis.episodes[0].confirmed_important_defects, 1);
  assert.ok(danglingEpObsAnalysis.diagnostics.some((d) => (d.error ?? "").includes("episode observations unreadable")));
  assert.ok(danglingEpObsAnalysis.episodes[0].departures.includes("episode observations unreadable"));

  // Truncated/malformed corpus_digest in shared .corpus-exposures ledger must fail closed
  const truncatedLedgerPath = path.join(ledgerDir, "truncated-digest.json");
  fs.writeFileSync(truncatedLedgerPath, JSON.stringify({
    schema_version: 1,
    id: "exp-trunc-ledger",
    recorded_at: "2026-01-01T01:00:00.000Z",
    run_id: null,
    kind: "corpus_exposure",
    source: "harness",
    data: {
      corpus_digest: "abcdef01",
      candidate_digest: "b".repeat(64),
      purpose: "development",
      protocol_digest: "c".repeat(64),
      evaluation_id: "eval-trunc-ledger",
      exposed_to_optimizer: true,
    },
    artifacts: [],
  }));
  const truncLedgerAnalysis = analyzeStudyV2(studyC, sb.experiments);
  fs.rmSync(truncatedLedgerPath);
  assert.equal(truncLedgerAnalysis.confirmatory_eligible, false);
  assert.equal(truncLedgerAnalysis.episodes[0].confirmatory_eligible, false);
  assert.equal(truncLedgerAnalysis.episodes[0].verified_delivery, true);
  assert.equal(truncLedgerAnalysis.episodes[0].confirmed_important_defects, 1);
  assert.ok(truncLedgerAnalysis.diagnostics.some((d) => (d.error ?? "").includes("corpus exposure ledger unreadable")));
  assert.ok(truncLedgerAnalysis.episodes[0].departures.includes("corpus exposure ledger unreadable"));

  // Truncated/malformed corpus_digest in episode observations/ must fail closed
  fs.mkdirSync(ep1Obs, { recursive: true });
  const truncatedEpObsPath = path.join(ep1Obs, "truncated-ep-exposure.json");
  fs.writeFileSync(truncatedEpObsPath, JSON.stringify({
    schema_version: 1,
    id: "exp-trunc-ep",
    recorded_at: "2026-01-01T01:00:00.000Z",
    run_id: null,
    kind: "corpus_exposure",
    source: "harness",
    data: {
      corpus_digest: "abcd",
      candidate_digest: "b".repeat(64),
      purpose: "development",
      protocol_digest: "c".repeat(64),
      evaluation_id: "eval-trunc-ep",
      exposed_to_optimizer: true,
    },
    artifacts: [],
  }));
  const truncEpAnalysis = analyzeStudyV2(studyC, sb.experiments);
  fs.rmSync(truncatedEpObsPath);
  assert.equal(truncEpAnalysis.confirmatory_eligible, false);
  assert.equal(truncEpAnalysis.episodes[0].confirmatory_eligible, false);
  assert.equal(truncEpAnalysis.episodes[0].verified_delivery, true);
  assert.equal(truncEpAnalysis.episodes[0].confirmed_important_defects, 1);
  assert.ok(truncEpAnalysis.diagnostics.some((d) => (d.error ?? "").includes("corpus exposure ledger unreadable")));
  assert.ok(truncEpAnalysis.episodes[0].departures.includes("corpus exposure ledger unreadable"));
});
