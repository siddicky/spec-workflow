import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "guided-compare.mjs");
const studyCli = path.join(here, "..", "bin", "study.mjs");
const tuningDir = path.join(here, "mutants");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

function digestJsonDir(dir) {
  const files = fs.readdirSync(dir).filter((file) => file.endsWith(".json")).sort();
  return sha256(files.map((file) => `${file}\t${sha256(fs.readFileSync(path.join(dir, file)))}\n`).join(""));
}

function setupSandbox(t, { useDefaultLedger = false, useHomeFallback = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-exposure-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const held = path.join(root, "held");
  fs.mkdirSync(held);
  const mutant = { ...read(path.join(tuningDir, "impl-no-pause-off.json")), set: "heldout" };
  fs.writeFileSync(path.join(held, "trial.json"), JSON.stringify(mutant));
  const heldDigest = digestJsonDir(held);
  const homeDir = path.join(root, "home");
  const xdgStateHome = path.join(root, "xdg-state");
  const defaultStateDir = useHomeFallback
    ? path.join(homeDir, ".local", "state", "review-tracker")
    : path.join(xdgStateHome, "review-tracker");
  const stateDir = useDefaultLedger ? defaultStateDir : path.join(root, "state");
  const env = { ...process.env, REVIEW_TRACKER_NO_FSYNC: "1" };
  if (useHomeFallback) {
    env.HOME = homeDir;
    delete env.XDG_STATE_HOME;
  } else {
    env.XDG_STATE_HOME = xdgStateHome;
  }
  if (useDefaultLedger) delete env.REVIEW_TRACKER_STATE_DIR;
  else env.REVIEW_TRACKER_STATE_DIR = stateDir;
  const runCompare = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env, timeout: 30000 });
  const runCompareWithEnv = (extraEnv, ...args) =>
    spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...env, ...extraEnv }, timeout: 30000 });
  const runStudy = (...args) => spawnSync(process.execPath, [studyCli, ...args], { encoding: "utf8", env, timeout: 30000 });
  return { root, held, heldDigest, stateDir, defaultStateDir, env, runCompare, runCompareWithEnv, runStudy };
}

function writeOfflineDriver(root, { cleanFalsePositiveOnGuided = false } = {}) {
  const driver = path.join(root, "offline-driver.mjs");
  fs.writeFileSync(
    driver,
    `import fs from "node:fs";
import path from "node:path";
const arg = (key) => process.argv[process.argv.indexOf(key) + 1];
const arm = arg("--arm");
const budget = Number(arg("--budget-calls"));
const isCandidate = arg("--server").includes("/candidate/");
const fp = ${Boolean(cleanFalsePositiveOnGuided)} && !isCandidate && arm === "guided";
fs.writeFileSync(path.join(arg("--work"), "budget-seen.txt"), String(budget));
const killed = isCandidate || fp;
fs.writeFileSync(arg("--out"), JSON.stringify({
  spent_calls: killed ? 2 : budget,
  detection: killed ? { index: 0, class: fp ? "clean-fp" : "fixture" } : null,
  coverage: { transitions: arm === "guided" ? { t_guided: 1 } : { t_seeded: 1 } },
}));
process.exitCode = killed ? 1 : 0;
`,
  );
  return driver;
}

function recordSharedLedgerExposure(sb, { digest, exposedToOptimizer, studyId = "dev-prior-study" }) {
  const inputs = path.join(sb.root, `inputs-${studyId}`);
  fs.mkdirSync(inputs, { recursive: true });
  const protocolDoc = path.join(inputs, "protocol.md");
  fs.writeFileSync(protocolDoc, "prior development study\n");
  const protocolFile = path.join(inputs, "protocol.json");
  const tasksFile = path.join(inputs, "tasks.json");
  fs.writeFileSync(
    protocolFile,
    JSON.stringify({
      study_id: studyId,
      hypothesis: "prior dev exposure",
      primary_metric: "detected",
      evaluation_protocol: "dev-v1",
      evaluation_protocol_file: protocolDoc,
      evaluation_window_days: 7,
      missing_measurement_policy: "count as failure",
      harness_version: "h-dev-1",
      held_out: [{ id: "dev-corpus", role: "development", sha256: "f".repeat(64) }],
      arms: [
        { arm_id: "arm-alpha", description: "alpha baseline", workflow: { models: { g: "none" }, budgets: { calls: 10 } } },
        { arm_id: "arm-beta", description: "beta candidate", workflow: { models: { g: "none" }, budgets: { calls: 10 } } },
      ],
    }),
  );
  fs.writeFileSync(
    tasksFile,
    JSON.stringify([
      { task_id: "task-1", block_id: "b-1", base_sha: "1".repeat(40) },
      { task_id: "task-2", block_id: "b-1", base_sha: "1".repeat(40) },
    ]),
  );
  const priorStudyDir = path.join(sb.root, `study-${studyId}`);
  const assigned = sb.runStudy("assign", protocolFile, tasksFile, priorStudyDir);
  assert.equal(assigned.status, 0, assigned.stderr);
  const study = read(path.join(priorStudyDir, "study.json"));
  const epArchive = path.join(sb.stateDir, "experiments", ".episodes-v2", study.episodes[0].episode_id);
  const exposureFile = path.join(inputs, `exposure-${studyId}.json`);
  fs.writeFileSync(
    exposureFile,
    JSON.stringify({
      corpus_digest: digest,
      candidate_digest: "b".repeat(64),
      purpose: "development",
      protocol_digest: study.protocol_sha256,
      evaluation_id: "eval-prior-1",
      exposed_to_optimizer: exposedToOptimizer,
    }),
  );
  const exposed = sb.runStudy("expose", exposureFile, epArchive);
  assert.equal(exposed.status, 0, exposed.stderr);
  return JSON.parse(exposed.stdout);
}

test("P-7.1 assign validates --purpose and --exposure-log formats, auto-scans .corpus-exposures, and preserves heldout==tuning disjointness refusal", (t) => {
  const sb = setupSandbox(t);

  // Default purpose is "validation"
  const outDefault = path.join(sb.root, "out-default");
  const resDefault = sb.runCompare("assign", "--out", outDefault, "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sb.held);
  assert.equal(resDefault.status, 0, resDefault.stderr);
  const rosterDefault = read(path.join(outDefault, "roster.json"));
  assert.equal(rosterDefault.purpose, "validation");
  assert.equal(rosterDefault.corpus_fresh, true);
  assert.equal(rosterDefault.confirmatory_eligible, false);
  assert.deepEqual(rosterDefault.confirmatory_reasons, ["purpose is validation, not confirmatory"]);
  assert.equal(read(path.join(outDefault, "study", "study.json")).held_out[0].role, "held_out");

  // Explicit --purpose development
  const outDev = path.join(sb.root, "out-dev");
  const resDev = sb.runCompare("assign", "--out", outDev, "--purpose", "development", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sb.held);
  assert.equal(resDev.status, 0, resDev.stderr);
  const rosterDev = read(path.join(outDev, "roster.json"));
  assert.equal(rosterDev.purpose, "development");
  assert.equal(rosterDev.confirmatory_eligible, false);
  assert.deepEqual(rosterDev.confirmatory_reasons, ["purpose is development, not confirmatory"]);
  assert.equal(read(path.join(outDev, "study", "study.json")).held_out[0].role, "held_out");

  // Invalid --purpose refused with zero writes
  for (const badPurpose of ["production", ""]) {
    const outBad = path.join(sb.root, `out-bad-purpose-${badPurpose || "empty"}`);
    const res = sb.runCompare("assign", "--out", outBad, "--purpose", badPurpose, "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sb.held);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /invalid --purpose/);
    assert.equal(fs.existsSync(outBad), false);
  }

  // Malformed --exposure-log refused with zero writes
  const badLogs = [
    ["not-json.json", "{not-json"],
    ["array-bad-digest.json", JSON.stringify([{ corpus_digest: "abc", exposed_to_optimizer: true }])],
    ["flat-non-bool.json", JSON.stringify({ corpus_digest: sb.heldDigest, exposed_to_optimizer: "true" })],
    ["bad-envelope-kind.json", JSON.stringify({ kind: "checkpoint", data: { corpus_digest: sb.heldDigest, exposed_to_optimizer: true } })],
    ["bad-jsonl.jsonl", `${JSON.stringify({ corpus_digest: sb.heldDigest, exposed_to_optimizer: false })}\n{broken-line\n`],
  ];
  for (const [name, content] of badLogs) {
    const logFile = path.join(sb.root, name);
    fs.writeFileSync(logFile, content);
    const outBadLog = path.join(sb.root, `out-bad-${name}`);
    const res = sb.runCompare("assign", "--out", outBadLog, "--purpose", "confirmatory", "--exposure-log", logFile, "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sb.held);
    assert.notEqual(res.status, 0, `expected refusal for ${name}`);
    assert.equal(fs.existsSync(outBadLog), false);
  }
  const missingOut = path.join(sb.root, "out-missing-log");
  const missingRes = sb.runCompare("assign", "--out", missingOut, "--exposure-log", path.join(sb.root, "does-not-exist.json"), "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sb.held);
  assert.notEqual(missingRes.status, 0);
  assert.equal(fs.existsSync(missingOut), false);

  // Valid --exposure-log formats: flat JSON array, JSONL, and directory of study.mjs expose envelopes
  const flatArrayLog = path.join(sb.root, "flat-array.json");
  fs.writeFileSync(
    flatArrayLog,
    JSON.stringify([
      { corpus_digest: "9".repeat(64), exposed_to_optimizer: true },
      { corpus_digest: sb.heldDigest.toUpperCase(), exposed_to_optimizer: false },
    ]),
  );
  const outCleanLog = path.join(sb.root, "out-clean-log");
  const resCleanLog = sb.runCompare("assign", "--out", outCleanLog, "--purpose", "confirmatory", "--exposure-log", flatArrayLog, "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sb.held);
  assert.equal(resCleanLog.status, 0, resCleanLog.stderr);
  assert.equal(read(path.join(outCleanLog, "roster.json")).corpus_fresh, true);
  assert.equal(read(path.join(outCleanLog, "roster.json")).confirmatory_eligible, true);
  assert.equal(read(path.join(outCleanLog, "study", "study.json")).held_out[0].role, "confirmatory");

  const jsonlLog = path.join(sb.root, "exposures.jsonl");
  fs.writeFileSync(
    jsonlLog,
    [
      JSON.stringify({ corpus_digest: "8".repeat(64), exposed_to_optimizer: false }),
      JSON.stringify({ kind: "corpus_exposure", data: { corpus_digest: sb.heldDigest.toUpperCase(), exposed_to_optimizer: true } }),
    ].join("\n") + "\n",
  );
  const outJsonl = path.join(sb.root, "out-jsonl");
  const resJsonl = sb.runCompare("assign", "--out", outJsonl, "--purpose", "confirmatory", "--exposure-log", jsonlLog, "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sb.held);
  assert.equal(resJsonl.status, 0, resJsonl.stderr);
  const rosterJsonl = read(path.join(outJsonl, "roster.json"));
  assert.equal(rosterJsonl.corpus_fresh, false);
  assert.equal(rosterJsonl.confirmatory_eligible, false);
  assert.deepEqual(rosterJsonl.confirmatory_reasons, ["held-out mutant corpus previously exposed to optimizer"]);

  // Independent explicit --exposure-log directory before any shared ledger writes
  const outNoFlagClean = path.join(sb.root, "out-no-flag-clean");
  const resNoFlagClean = sb.runCompare("assign", "--out", outNoFlagClean, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sb.held);
  assert.equal(resNoFlagClean.status, 0, resNoFlagClean.stderr);
  assert.equal(read(path.join(outNoFlagClean, "roster.json")).corpus_fresh, true);
  assert.equal(read(path.join(outNoFlagClean, "roster.json")).confirmatory_eligible, true);

  const indepEnvelope = {
    schema_version: 1,
    id: "exp-indep-1",
    recorded_at: "2026-01-01T00:00:00.000Z",
    run_id: null,
    kind: "corpus_exposure",
    source: "harness",
    data: {
      corpus_digest: sb.heldDigest.toUpperCase(),
      candidate_digest: "b".repeat(64),
      purpose: "development",
      protocol_digest: "c".repeat(64),
      evaluation_id: "eval-indep-1",
      exposed_to_optimizer: true,
    },
    artifacts: [],
  };
  const independentExposureDir = path.join(sb.root, "independent-exposure-dir");
  fs.mkdirSync(independentExposureDir);
  fs.writeFileSync(path.join(independentExposureDir, "expose-event.json"), JSON.stringify(indepEnvelope));
  const outExplicitDir = path.join(sb.root, "out-explicit-dir");
  const resExplicitDir = sb.runCompare("assign", "--out", outExplicitDir, "--purpose", "confirmatory", "--exposure-log", independentExposureDir, "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sb.held);
  assert.equal(resExplicitDir.status, 0, resExplicitDir.stderr);
  const rosterExplicitDir = read(path.join(outExplicitDir, "roster.json"));
  assert.equal(rosterExplicitDir.corpus_fresh, false);
  assert.equal(rosterExplicitDir.confirmatory_eligible, false);
  assert.deepEqual(rosterExplicitDir.confirmatory_reasons, ["held-out mutant corpus previously exposed to optimizer"]);

  // Directory of study.mjs expose JSON observation files + automatic scan when --exposure-log is omitted
  const exposedEvent = recordSharedLedgerExposure(sb, { digest: sb.heldDigest.toUpperCase(), exposedToOptimizer: true });
  const sharedLedgerDir = path.join(sb.stateDir, "experiments", ".corpus-exposures");
  assert.ok(fs.existsSync(path.join(sharedLedgerDir, `${exposedEvent.id}.json`)));

  // Explicit --exposure-log directory rejects [] inside an individual observation .json file
  const dirWithArray = path.join(sb.root, "dir-with-array");
  fs.mkdirSync(dirWithArray);
  fs.writeFileSync(path.join(dirWithArray, "bad-array.json"), "[]");
  const outBadDir = path.join(sb.root, "out-bad-dir-array");
  const resBadDir = sb.runCompare("assign", "--out", outBadDir, "--purpose", "confirmatory", "--exposure-log", dirWithArray, "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sb.held);
  assert.notEqual(resBadDir.status, 0);
  assert.equal(fs.existsSync(outBadDir), false);

  // Omitting --exposure-log still detects the exposure in <stateDir>/experiments/.corpus-exposures/
  const outAutoScan = path.join(sb.root, "out-auto-scan");
  const resAutoScan = sb.runCompare("assign", "--out", outAutoScan, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sb.held);
  assert.equal(resAutoScan.status, 0, resAutoScan.stderr);
  const rosterAuto = read(path.join(outAutoScan, "roster.json"));
  assert.equal(rosterAuto.corpus_fresh, false);
  assert.equal(rosterAuto.confirmatory_eligible, false);
  assert.deepEqual(rosterAuto.confirmatory_reasons, ["held-out mutant corpus previously exposed to optimizer"]);

  // Exposure in the default tracker ledger (HOME/.local/state/review-tracker, REVIEW_TRACKER_STATE_DIR unset)
  // disqualifies confirmatory runs whether REVIEW_TRACKER_STATE_DIR is unset, pointed elsewhere, or pointed at it.
  const sbHomeDefault = setupSandbox(t, { useDefaultLedger: true, useHomeFallback: true });
  recordSharedLedgerExposure(sbHomeDefault, { digest: sbHomeDefault.heldDigest, exposedToOptimizer: true });
  assert.equal(sbHomeDefault.env.REVIEW_TRACKER_STATE_DIR, undefined);

  const outDefaultUnset = path.join(sbHomeDefault.root, "out-default-unset");
  const resDefaultUnset = sbHomeDefault.runCompare("assign", "--out", outDefaultUnset, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbHomeDefault.held);
  assert.equal(resDefaultUnset.status, 0, resDefaultUnset.stderr);
  const rosterDefaultUnset = read(path.join(outDefaultUnset, "roster.json"));
  assert.equal(rosterDefaultUnset.stateDir, path.join(outDefaultUnset, "state"));
  assert.equal(rosterDefaultUnset.corpus_fresh, false);
  assert.equal(rosterDefaultUnset.confirmatory_eligible, false);
  assert.deepEqual(rosterDefaultUnset.confirmatory_reasons, ["held-out mutant corpus previously exposed to optimizer"]);

  const outOtherState = path.join(sbHomeDefault.root, "out-other-state");
  const resOtherState = sbHomeDefault.runCompareWithEnv(
    { REVIEW_TRACKER_STATE_DIR: path.join(sbHomeDefault.root, "separate-state") },
    "assign", "--out", outOtherState, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbHomeDefault.held,
  );
  assert.equal(resOtherState.status, 0, resOtherState.stderr);
  const rosterOtherState = read(path.join(outOtherState, "roster.json"));
  assert.equal(rosterOtherState.corpus_fresh, false);
  assert.equal(rosterOtherState.confirmatory_eligible, false);
  assert.deepEqual(rosterOtherState.confirmatory_reasons, ["held-out mutant corpus previously exposed to optimizer"]);

  const outSameState = path.join(sbHomeDefault.root, "out-same-state");
  const resSameState = sbHomeDefault.runCompareWithEnv(
    { REVIEW_TRACKER_STATE_DIR: sbHomeDefault.defaultStateDir },
    "assign", "--out", outSameState, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbHomeDefault.held,
  );
  assert.equal(resSameState.status, 0, resSameState.stderr);
  const rosterSameState = read(path.join(outSameState, "roster.json"));
  assert.equal(rosterSameState.corpus_fresh, false);
  assert.equal(rosterSameState.confirmatory_eligible, false);
  assert.deepEqual(rosterSameState.confirmatory_reasons, ["held-out mutant corpus previously exposed to optimizer"]);

  // heldout == tuning collision preserves assignStudyV2 disjointness refusal
  const collidingHeld = path.join(sb.root, "colliding-held");
  fs.mkdirSync(collidingHeld);
  for (const name of fs.readdirSync(tuningDir).filter((f) => f.endsWith(".json"))) {
    fs.copyFileSync(path.join(tuningDir, name), path.join(collidingHeld, name));
  }
  const outCollision = path.join(sb.root, "out-collision");
  const resCollision = sb.runCompare("assign", "--out", outCollision, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", collidingHeld);
  assert.notEqual(resCollision.status, 0);
  assert.match(resCollision.stderr, /share sha256/i);
  assert.equal(fs.existsSync(path.join(outCollision, "study", "study.json")), false);
  const errRecord = read(path.join(outCollision, "assignment-error.json"));
  assert.match(errRecord.reason, /share sha256/i);
  const collisionRoster = read(path.join(outCollision, "roster.json"));
  assert.equal(collisionRoster.corpus_fresh, false);
  assert.equal(collisionRoster.confirmatory_eligible, false);
  assert.ok(collisionRoster.confirmatory_reasons.includes("held-out mutant digest matches tuning digest"));
  const collisionResult = read(path.join(outCollision, "result.json"));
  assert.equal(collisionResult.study_id, null);
  assert.equal(collisionResult.corpus_fresh, false);
  assert.equal(collisionResult.confirmatory_eligible, false);
  assert.ok(collisionResult.confirmatory_reasons.includes("held-out mutant digest matches tuning digest"));
});

test("P-7.2 guided-compare.mjs run propagates purpose, confirmatory_eligible, corpus_fresh, matched budgets, and clean control rows/false positives into result.json", (t) => {
  // 1. Fresh unexposed confirmatory run
  const sbFresh = setupSandbox(t);
  const driver = writeOfflineDriver(sbFresh.root);
  const outFresh = path.join(sbFresh.root, "out-fresh");
  const runFresh = sbFresh.runCompare("run", "--out", outFresh, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "7", "--heldout-dir", sbFresh.held, "--driver", driver);
  assert.equal(runFresh.status, 0, runFresh.stderr);

  const studyFresh = read(path.join(outFresh, "study", "study.json"));
  assert.equal(studyFresh.protocol.purpose, "confirmatory");
  assert.equal(studyFresh.held_out[0].role, "confirmatory");

  const resultFresh = read(path.join(outFresh, "result.json"));
  assert.equal(resultFresh.purpose, "confirmatory");
  assert.equal(resultFresh.corpus_fresh, true);
  assert.equal(resultFresh.confirmatory_eligible, true);
  assert.deepEqual(resultFresh.confirmatory_reasons, []);
  assert.match(resultFresh.confirmatory_scope, /study\.mjs analyze/);
  assert.equal(resultFresh.matched_budgets, true);
  assert.equal(resultFresh.clean_controls.total, 2);
  assert.equal(resultFresh.clean_controls.false_positives, 0);
  for (const arm of ["seeded", "guided"]) {
    assert.deepEqual(resultFresh.arms[arm].budget, { tool_calls: 7, seq_timeout_sec: 60 });
    assert.equal(resultFresh.arms[arm].budget_calls, 7);
    assert.equal(resultFresh.arms[arm].clean_rows, 1);
    assert.equal(resultFresh.arms[arm].clean_false_positives, 0);
    assert.equal(resultFresh.arms[arm].heldout_killed, 1);
  }
  assert.equal(resultFresh.rows.length, 4);
  for (const row of resultFresh.rows) {
    assert.equal(row.outcome, row.mutant === "clean" ? "survived" : "killed");
    assert.equal(row.commands[row.commands.indexOf("--budget-calls") + 1], "7");
    const workBudget = fs.readFileSync(path.join(outFresh, "runs", String(row.seed), row.arm, row.mutant, "budget-seen.txt"), "utf8");
    assert.equal(workBudget, "7");
  }

  // 2. Confirmatory run with clean-control false positive records clean_false_positives accurately
  const fpDriver = writeOfflineDriver(sbFresh.root, { cleanFalsePositiveOnGuided: true });
  const outFp = path.join(sbFresh.root, "out-fp");
  const runFp = sbFresh.runCompare("run", "--out", outFp, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "6", "--heldout-dir", sbFresh.held, "--driver", fpDriver);
  assert.equal(runFp.status, 0, runFp.stderr);
  const resultFp = read(path.join(outFp, "result.json"));
  assert.equal(resultFp.confirmatory_eligible, true);
  assert.equal(resultFp.arms.seeded.clean_false_positives, 0);
  assert.equal(resultFp.arms.guided.clean_false_positives, 1);
  assert.equal(resultFp.clean_controls.total, 2);
  assert.equal(resultFp.clean_controls.false_positives, 1);

  // 3. Confirmatory run flagged via flat --exposure-log AND envelope --exposure-log propagates confirmatory_eligible: false
  for (const [label, payload] of [
    ["flat", { corpus_digest: sbFresh.heldDigest, exposed_to_optimizer: true }],
    ["envelope", { kind: "corpus_exposure", source: "harness", data: { corpus_digest: sbFresh.heldDigest.toUpperCase(), exposed_to_optimizer: true } }],
  ]) {
    const expLog = path.join(sbFresh.root, `log-${label}.json`);
    fs.writeFileSync(expLog, JSON.stringify(payload));
    const outFlagged = path.join(sbFresh.root, `out-flagged-${label}`);
    const ran = sbFresh.runCompare("run", "--out", outFlagged, "--purpose", "confirmatory", "--exposure-log", expLog, "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbFresh.held, "--driver", driver);
    assert.equal(ran.status, 0, ran.stderr);
    const res = read(path.join(outFlagged, "result.json"));
    assert.equal(res.purpose, "confirmatory");
    assert.equal(res.corpus_fresh, false);
    assert.equal(res.confirmatory_eligible, false);
    assert.deepEqual(res.confirmatory_reasons, ["held-out mutant corpus previously exposed to optimizer"]);
  }

  // 4. Confirmatory run flagged via configured stateDir ledger (.corpus-exposures/) when --exposure-log is omitted
  const sbLedger = setupSandbox(t);
  const ledgerDriver = writeOfflineDriver(sbLedger.root);
  recordSharedLedgerExposure(sbLedger, { digest: sbLedger.heldDigest, exposedToOptimizer: true });
  const outLedger = path.join(sbLedger.root, "out-ledger");
  const runLedger = sbLedger.runCompare("run", "--out", outLedger, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbLedger.held, "--driver", ledgerDriver);
  assert.equal(runLedger.status, 0, runLedger.stderr);
  const resultLedger = read(path.join(outLedger, "result.json"));
  assert.equal(resultLedger.purpose, "confirmatory");
  assert.equal(resultLedger.corpus_fresh, false);
  assert.equal(resultLedger.confirmatory_eligible, false);
  assert.deepEqual(resultLedger.confirmatory_reasons, ["held-out mutant corpus previously exposed to optimizer"]);

  // 5. Confirmatory run flagged via default shared tracker ledger when REVIEW_TRACKER_STATE_DIR is unset and --exposure-log is omitted
  const sbDefaultLedger = setupSandbox(t, { useDefaultLedger: true });
  const defaultLedgerDriver = writeOfflineDriver(sbDefaultLedger.root);
  recordSharedLedgerExposure(sbDefaultLedger, { digest: sbDefaultLedger.heldDigest, exposedToOptimizer: true });
  assert.equal(sbDefaultLedger.env.REVIEW_TRACKER_STATE_DIR, undefined);
  const outDefaultLedger = path.join(sbDefaultLedger.root, "out-default-ledger");
  const runDefaultLedger = sbDefaultLedger.runCompare("run", "--out", outDefaultLedger, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbDefaultLedger.held, "--driver", defaultLedgerDriver);
  assert.equal(runDefaultLedger.status, 0, runDefaultLedger.stderr);
  const resultDefaultLedger = read(path.join(outDefaultLedger, "result.json"));
  assert.equal(resultDefaultLedger.purpose, "confirmatory");
  assert.equal(resultDefaultLedger.corpus_fresh, false);
  assert.equal(resultDefaultLedger.confirmatory_eligible, false);
  assert.deepEqual(resultDefaultLedger.confirmatory_reasons, ["held-out mutant corpus previously exposed to optimizer"]);

  // 6. Post-assign / pre-execute exposure recorded into default shared ledger flips result.json live while preserving executed rows
  const sbPostAssign = setupSandbox(t, { useDefaultLedger: true, useHomeFallback: true });
  const postAssignDriver = writeOfflineDriver(sbPostAssign.root);
  const outPostAssign = path.join(sbPostAssign.root, "out-post-assign");
  const assignPostAssign = sbPostAssign.runCompare("assign", "--out", outPostAssign, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbPostAssign.held);
  assert.equal(assignPostAssign.status, 0, assignPostAssign.stderr);
  const rosterPostAssign = read(path.join(outPostAssign, "roster.json"));
  assert.equal(rosterPostAssign.corpus_fresh, true);
  assert.equal(rosterPostAssign.confirmatory_eligible, true);
  assert.deepEqual(rosterPostAssign.confirmatory_reasons, []);

  recordSharedLedgerExposure(sbPostAssign, { digest: sbPostAssign.heldDigest, exposedToOptimizer: true });
  const execPostAssign = sbPostAssign.runCompare("execute", "--out", outPostAssign, "--driver", postAssignDriver);
  assert.equal(execPostAssign.status, 0, execPostAssign.stderr);
  const resultPostAssign = read(path.join(outPostAssign, "result.json"));
  assert.equal(resultPostAssign.purpose, "confirmatory");
  assert.equal(resultPostAssign.corpus_fresh, false);
  assert.equal(resultPostAssign.confirmatory_eligible, false);
  assert.ok(resultPostAssign.confirmatory_reasons.includes("held-out mutant corpus previously exposed to optimizer"));
  assert.equal(resultPostAssign.rows.length, 4);
  assert.equal(resultPostAssign.clean_controls.total, 2);
  assert.equal(resultPostAssign.clean_controls.false_positives, 0);
  for (const row of resultPostAssign.rows) {
    assert.equal(row.outcome, row.mutant === "clean" ? "survived" : "killed");
  }

  // 7. Re-reading persisted --exposure-log on execute/report catches post-assign exposure, and monotonically preserves prior disqualifications
  const sbLogUpdate = setupSandbox(t);
  const logUpdateDriver = writeOfflineDriver(sbLogUpdate.root);
  const mutableLog = path.join(sbLogUpdate.root, "mutable-exposure-log.json");
  fs.writeFileSync(mutableLog, JSON.stringify([{ corpus_digest: "7".repeat(64), exposed_to_optimizer: false }]));
  const outLogUpdate = path.join(sbLogUpdate.root, "out-log-update");
  const assignLogUpdate = sbLogUpdate.runCompare("assign", "--out", outLogUpdate, "--purpose", "confirmatory", "--exposure-log", mutableLog, "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbLogUpdate.held);
  assert.equal(assignLogUpdate.status, 0, assignLogUpdate.stderr);
  const rosterLogUpdate = read(path.join(outLogUpdate, "roster.json"));
  assert.equal(rosterLogUpdate.confirmatory_eligible, true);
  assert.equal(rosterLogUpdate.exposure_log, path.resolve(mutableLog));

  fs.writeFileSync(mutableLog, JSON.stringify([{ corpus_digest: sbLogUpdate.heldDigest, exposed_to_optimizer: true }]));
  const execLogUpdate = sbLogUpdate.runCompare("execute", "--out", outLogUpdate, "--driver", logUpdateDriver);
  assert.equal(execLogUpdate.status, 0, execLogUpdate.stderr);
  const resultLogUpdate = read(path.join(outLogUpdate, "result.json"));
  assert.equal(resultLogUpdate.corpus_fresh, false);
  assert.equal(resultLogUpdate.confirmatory_eligible, false);
  assert.ok(resultLogUpdate.confirmatory_reasons.includes("held-out mutant corpus previously exposed to optimizer"));
  assert.equal(resultLogUpdate.rows.length, 4);

  const removedLog = path.join(sbLogUpdate.root, "removed-exposure-log.json");
  fs.writeFileSync(removedLog, JSON.stringify([{ corpus_digest: sbLogUpdate.heldDigest, exposed_to_optimizer: true }]));
  const outRemovedLog = path.join(sbLogUpdate.root, "out-removed-log");
  const assignRemovedLog = sbLogUpdate.runCompare("assign", "--out", outRemovedLog, "--purpose", "confirmatory", "--exposure-log", removedLog, "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbLogUpdate.held);
  assert.equal(assignRemovedLog.status, 0, assignRemovedLog.stderr);
  assert.equal(read(path.join(outRemovedLog, "roster.json")).confirmatory_eligible, false);
  fs.rmSync(removedLog);
  const reportRemovedLog = sbLogUpdate.runCompare("report", "--out", outRemovedLog);
  assert.equal(reportRemovedLog.status, 0, reportRemovedLog.stderr);
  const resultRemovedLog = read(path.join(outRemovedLog, "result.json"));
  assert.equal(resultRemovedLog.corpus_fresh, false);
  assert.equal(resultRemovedLog.confirmatory_eligible, false);
  assert.ok(resultRemovedLog.confirmatory_reasons.includes("held-out mutant corpus previously exposed to optimizer"));

  // 8. Fail closed on corrupt ledger JSON or dangling symlink in .corpus-exposures
  const sbCorrupt = setupSandbox(t, { useDefaultLedger: true });
  const corruptDriver = writeOfflineDriver(sbCorrupt.root);
  const outCorrupt = path.join(sbCorrupt.root, "out-corrupt");
  const assignCorrupt = sbCorrupt.runCompare("assign", "--out", outCorrupt, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbCorrupt.held);
  assert.equal(assignCorrupt.status, 0, assignCorrupt.stderr);
  assert.equal(read(path.join(outCorrupt, "roster.json")).confirmatory_eligible, true);
  const defaultExposureDir = path.join(sbCorrupt.defaultStateDir, "experiments", ".corpus-exposures");
  fs.mkdirSync(defaultExposureDir, { recursive: true });
  fs.writeFileSync(path.join(defaultExposureDir, "corrupt.json"), "{not-valid-json");
  const execCorrupt = sbCorrupt.runCompare("execute", "--out", outCorrupt, "--driver", corruptDriver);
  assert.equal(execCorrupt.status, 0, execCorrupt.stderr);
  const resultCorrupt = read(path.join(outCorrupt, "result.json"));
  assert.equal(resultCorrupt.corpus_fresh, false);
  assert.equal(resultCorrupt.confirmatory_eligible, false);
  assert.ok(resultCorrupt.confirmatory_reasons.some((r) => r.includes("corrupt.json")));
  assert.equal(resultCorrupt.rows.length, 4);

  const sbSymlink = setupSandbox(t);
  const expParent = path.join(sbSymlink.stateDir, "experiments");
  fs.mkdirSync(expParent, { recursive: true });
  fs.symlinkSync(path.join(sbSymlink.root, "missing-target"), path.join(expParent, ".corpus-exposures"));
  const outSymlink = path.join(sbSymlink.root, "out-symlink");
  const assignSymlink = sbSymlink.runCompare("assign", "--out", outSymlink, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbSymlink.held);
  assert.equal(assignSymlink.status, 0, assignSymlink.stderr);
  const rosterSymlink = read(path.join(outSymlink, "roster.json"));
  assert.equal(rosterSymlink.corpus_fresh, false);
  assert.equal(rosterSymlink.confirmatory_eligible, false);
  assert.ok(rosterSymlink.confirmatory_reasons.some((r) => /dangling symlink/i.test(r)));
  const reportSymlink = sbSymlink.runCompare("report", "--out", outSymlink);
  assert.equal(reportSymlink.status, 0, reportSymlink.stderr);
  const resultSymlink = read(path.join(outSymlink, "result.json"));
  assert.equal(resultSymlink.corpus_fresh, false);
  assert.equal(resultSymlink.confirmatory_eligible, false);
  assert.ok(resultSymlink.confirmatory_reasons.some((r) => /dangling symlink/i.test(r)));

  const sbRotated = setupSandbox(t);
  const rotatedLog = path.join(sbRotated.root, "rotated-exposure-log.json");
  fs.writeFileSync(rotatedLog, JSON.stringify([]));
  const outRotated = path.join(sbRotated.root, "out-rotated");
  const assignRotated = sbRotated.runCompare("assign", "--out", outRotated, "--purpose", "confirmatory", "--exposure-log", rotatedLog, "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbRotated.held);
  assert.equal(assignRotated.status, 0, assignRotated.stderr);
  assert.equal(read(path.join(outRotated, "roster.json")).confirmatory_eligible, true);

  fs.writeFileSync(rotatedLog, JSON.stringify([{ corpus_digest: sbRotated.heldDigest, exposed_to_optimizer: true }]));
  const firstReportRotated = sbRotated.runCompare("report", "--out", outRotated);
  assert.equal(firstReportRotated.status, 0, firstReportRotated.stderr);
  const firstResultRotated = read(path.join(outRotated, "result.json"));
  assert.equal(firstResultRotated.corpus_fresh, false);
  assert.equal(firstResultRotated.confirmatory_eligible, false);
  assert.deepEqual(firstResultRotated.confirmatory_reasons, ["held-out mutant corpus previously exposed to optimizer"]);

  fs.writeFileSync(rotatedLog, JSON.stringify([]));
  const secondReportRotated = sbRotated.runCompare("report", "--out", outRotated);
  assert.equal(secondReportRotated.status, 0, secondReportRotated.stderr);
  const secondResultRotated = read(path.join(outRotated, "result.json"));
  assert.equal(secondResultRotated.corpus_fresh, false);
  assert.equal(secondResultRotated.confirmatory_eligible, false);
  assert.deepEqual(secondResultRotated.confirmatory_reasons, ["held-out mutant corpus previously exposed to optimizer"]);

  const missingAfterAssignLog = path.join(sbRotated.root, "vanishing-exposure-log.json");
  fs.writeFileSync(missingAfterAssignLog, JSON.stringify([]));
  const outVanishing = path.join(sbRotated.root, "out-vanishing");
  const assignVanishing = sbRotated.runCompare("assign", "--out", outVanishing, "--purpose", "confirmatory", "--exposure-log", missingAfterAssignLog, "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbRotated.held);
  assert.equal(assignVanishing.status, 0, assignVanishing.stderr);
  assert.equal(read(path.join(outVanishing, "roster.json")).confirmatory_eligible, true);
  fs.rmSync(missingAfterAssignLog);
  const reportVanishing = sbRotated.runCompare("report", "--out", outVanishing);
  assert.equal(reportVanishing.status, 0, reportVanishing.stderr);
  const resultVanishing = read(path.join(outVanishing, "result.json"));
  assert.equal(resultVanishing.corpus_fresh, false);
  assert.equal(resultVanishing.confirmatory_eligible, false);
  assert.ok(resultVanishing.confirmatory_reasons.some((r) => r.includes("vanishing-exposure-log.json")));

  const outCorruptPrior = path.join(sbRotated.root, "out-corrupt-prior");
  const assignCorruptPrior = sbRotated.runCompare("assign", "--out", outCorruptPrior, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbRotated.held);
  assert.equal(assignCorruptPrior.status, 0, assignCorruptPrior.stderr);
  fs.writeFileSync(path.join(outCorruptPrior, "result.json"), "{corrupt-prior");
  const reportCorruptPrior = sbRotated.runCompare("report", "--out", outCorruptPrior);
  assert.equal(reportCorruptPrior.status, 0, reportCorruptPrior.stderr);
  const resultCorruptPrior = read(path.join(outCorruptPrior, "result.json"));
  assert.equal(resultCorruptPrior.corpus_fresh, false);
  assert.equal(resultCorruptPrior.confirmatory_eligible, false);
  assert.ok(resultCorruptPrior.confirmatory_reasons.some((r) => r.includes("prior result.json")));

  // 9. Overwriting an individual .corpus-exposures/<id>.json file with [] (or {}, empty, dangling symlink, non-regular file)
  // fails closed in both assign() and report() (never treated as an empty log).
  const sbArrayObs = setupSandbox(t, { useDefaultLedger: true });
  const priorObs = recordSharedLedgerExposure(sbArrayObs, { digest: "5".repeat(64), exposedToOptimizer: false });
  const obsPath = path.join(sbArrayObs.defaultStateDir, "experiments", ".corpus-exposures", `${priorObs.id}.json`);
  const outArrayAfterAssign = path.join(sbArrayObs.root, "out-array-after-assign");
  const assignArrayOk = sbArrayObs.runCompare("assign", "--out", outArrayAfterAssign, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbArrayObs.held);
  assert.equal(assignArrayOk.status, 0, assignArrayOk.stderr);
  assert.equal(read(path.join(outArrayAfterAssign, "roster.json")).corpus_fresh, true);
  assert.equal(read(path.join(outArrayAfterAssign, "roster.json")).confirmatory_eligible, true);

  fs.writeFileSync(obsPath, "[]");
  const reportArrayObs = sbArrayObs.runCompare("report", "--out", outArrayAfterAssign);
  assert.equal(reportArrayObs.status, 0, reportArrayObs.stderr);
  const resultArrayObs = read(path.join(outArrayAfterAssign, "result.json"));
  assert.equal(resultArrayObs.corpus_fresh, false);
  assert.equal(resultArrayObs.confirmatory_eligible, false);
  assert.ok(resultArrayObs.confirmatory_reasons.some((r) => r.includes(`${priorObs.id}.json`)));

  const outArrayOnAssign = path.join(sbArrayObs.root, "out-array-on-assign");
  const assignArrayFail = sbArrayObs.runCompare("assign", "--out", outArrayOnAssign, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbArrayObs.held);
  assert.equal(assignArrayFail.status, 0, assignArrayFail.stderr);
  const rosterArrayFail = read(path.join(outArrayOnAssign, "roster.json"));
  assert.equal(rosterArrayFail.corpus_fresh, false);
  assert.equal(rosterArrayFail.confirmatory_eligible, false);
  assert.ok(rosterArrayFail.confirmatory_reasons.some((r) => r.includes(`${priorObs.id}.json`)));

  for (const [label, setupBadEntry] of [
    ["empty", (p) => fs.writeFileSync(p, "   \n")],
    ["empty-object", (p) => fs.writeFileSync(p, "{}")],
    ["directory", (p) => fs.mkdirSync(p)],
    ["dangling-symlink", (p) => fs.symlinkSync(path.join(sbArrayObs.root, "missing-obs-target"), p)],
  ]) {
    const sbEntry = setupSandbox(t);
    const outEntry = path.join(sbEntry.root, `out-${label}`);
    assert.equal(sbEntry.runCompare("assign", "--out", outEntry, "--purpose", "confirmatory", "--seeds", "1", "--budget-calls", "5", "--heldout-dir", sbEntry.held).status, 0);
    const entryDir = path.join(sbEntry.stateDir, "experiments", ".corpus-exposures");
    fs.mkdirSync(entryDir, { recursive: true });
    const badPath = path.join(entryDir, `${label}.json`);
    setupBadEntry(badPath);
    assert.equal(sbEntry.runCompare("report", "--out", outEntry).status, 0);
    const resEntry = read(path.join(outEntry, "result.json"));
    assert.equal(resEntry.corpus_fresh, false, `expected corpus_fresh false for ${label}`);
    assert.equal(resEntry.confirmatory_eligible, false, `expected confirmatory_eligible false for ${label}`);
    assert.ok(resEntry.confirmatory_reasons.some((r) => r.includes(`${label}.json`)), `expected reason naming ${label}.json`);
  }
});
