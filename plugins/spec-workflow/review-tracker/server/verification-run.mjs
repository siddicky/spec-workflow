// Runner (S03): execute one feature of a verification map end to end against a deployment of the approved recipe, write its
// execution record and evidence bundle, classify the outcome, and credit it only when a passing, fully cleaned-up run asks.
//
// One execution:
//   record      the `running` execution record is written (with the worktree path) before a worktree or deployment exists
//   launch      a detached worktree at the revision, the recipe's secret files and setup commands, then the deployment
//   doctor      ownership, revision, environment, helpers, readiness (server/verification-doctor.mjs)
//   evidence    the `before` phase, then Drive (stops at the first failure), then the `after` phase and the artifacts
//   classify    classify(record, control); an action or evidence failure of a feature with a credit entry runs a control: the
//               current procedure at the credited revision
//   cleanup     in `finally`, for the execution and then the control's (server/verification-cleanup.mjs)
//   credit      only with `approve`, only for a `pass` whose cleanup left nothing, and only through recordCredit
//
// Raw command output is never written: setup commands run with stdio ignored, and every check result is a receipt field.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { approvedRecipe } from "./environment.mjs";
import { deploymentStore, setupProduced } from "./orbstack.mjs";
import {
  loadMap, readCredit, readCleanup, writeExecution, recordCredit, evidenceDir, executionPath, PHASE_NAMES,
} from "./verification-map.mjs";
import { doctor } from "./verification-doctor.mjs";
import { runEvidence, collectArtifacts } from "./verification-evidence.mjs";
import { cleanupExecution } from "./verification-cleanup.mjs";

const SETUP_TIMEOUT_SEC = 900;
const RESULT_KEYS = ["name", "kind", "phase", "evidence_id", "outcome", "reason", "exit_code", "timed_out"];
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const tail = (text, n = 400) => String(text ?? "").trim().split("\n").slice(-3).join(" ").slice(0, n);
// Evidence problems end with the text of an error for a few failures (a write, a read-back, the map load): cut that tail
const errorFree = (problem) => String(problem).replace(/^(.*? (?:cannot be read back|cannot be read|could not be written)): [\s\S]*$/, "$1");
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// ---- classification

const failedStep = (phase) => (Array.isArray(phase?.steps) ? phase.steps.find((s) => s?.outcome !== "verified") : undefined);
const phaseOk = (phase) => phase?.ran === true && phase.ok === true;

// Doctor writes the failing check as a step named `check:<kind>`; a readiness failure is the failing doctor step itself
function doctorFailure(doctorPhase) {
  const check = Array.isArray(doctorPhase?.steps) ? doctorPhase.steps.find((s) => typeof s?.name === "string" && s.name.startsWith("check:")) : undefined;
  return check ? check.name.slice("check:".length) : "readiness";
}

// What a failed action or evidence step means, from the control: the current procedure at the credited revision.
function fromControl(control) {
  if (!control) return "unclassified";
  if (control.environment_sha256 === null || !phaseOk(control.phases?.launch)) return "environment_blocked";
  if (!phaseOk(control.phases?.doctor))
    return doctorFailure(control.phases?.doctor) === "helpers" ? "unclassified" : "environment_blocked";
  return PHASE_NAMES.every((name) => phaseOk(control.phases?.[name])) ? "product_defect" : "procedure_drift";
}

// classify(record, control): the Context table of the plan, a pure function of the records.
//   record   the candidate's execution record (phases as the runner writes them)
//   control  the control's execution record, or null/undefined when none ran (a feature never credited)
export function classify(record, control = null) {
  const phases = record?.phases ?? {};
  if (record?.environment_sha256 === null || !phaseOk(phases.launch)) return "environment_blocked";
  if (!phaseOk(phases.doctor)) {
    const kind = doctorFailure(phases.doctor);
    if (kind === "ownership" || kind === "revision") return "instance_mismatch";
    if (kind === "helpers") return "procedure_drift";
    return "environment_blocked";
  }
  if (phases.drive?.ran === true && phases.drive.ok !== true && failedStep(phases.drive)?.kind === "precondition") return "procedure_drift";
  if (PHASE_NAMES.every((name) => phaseOk(phases[name]))) return "pass";
  return fromControl(control);
}

// ---- helpers

const stepResult = (s) => {
  const out = {};
  for (const key of RESULT_KEYS) if (s?.[key] !== undefined) out[key] = key === "reason" ? tail(s[key], 500) : s[key];
  return out;
};
const phaseOf = (ok, steps, problems = []) => ({ ran: true, ok, steps: steps.map(stepResult), problems: problems.map((p) => tail(errorFree(p), 500)) });

const checkArgs = (id, entry, step) => ({
  deployment_id: id, claim: `${entry.id}.${step.name}`, service: step.service, argv: step.argv, expected: step.expected, observation: step.observation,
  ...(step.timeout_sec !== undefined ? { timeout_sec: step.timeout_sec } : {}), ...(step.level !== undefined ? { level: step.level } : {}),
});

class SimulatedCrash extends Error {}

// ---- one execution (candidate or control)

async function execute(ctx, { controlOf = null, revision, creditEntry = null, hooks = {} }) {
  const { stateDir, repo, loaded, entry, feature_sha256, approved, root, toClean } = ctx;
  const executionId = `i-${crypto.randomUUID()}`;
  const worktree = path.join(fs.realpathSync(os.tmpdir()), `vmap-${executionId}`);
  const bundleDir = evidenceDir(stateDir, repo, executionId);
  const started = new Date().toISOString();

  let envChanged = false;
  try {
    const credited = readCredit(stateDir, repo).features[entry.id];
    envChanged = Boolean(credited && credited.environment_sha256 !== approved.sha256);
  } catch { envChanged = false; }

  const rec = {
    execution_id: executionId, repo: root, feature_id: entry.id, feature_sha256, map_sha256: loaded.sha256,
    environment_sha256: approved.sha256, revision, control_of: controlOf, status: "running", worktree, deployment: null,
    phases: Object.fromEntries(PHASE_NAMES.map((name) => [name, { ran: false }])),
    artifacts: [], classification: null, control_execution_id: null, environment_changed_since_credit: envChanged,
    started_at: started, finished_at: null,
  };
  const save = () => writeExecution(stateDir, repo, rec);
  save();
  toClean.push(executionId); // cleanup reads the record: the worktree path is known even if everything after this crashes

  const crashAt = (name) => { if (hooks.crashAt === name) { ctx.crashed = true; throw new SimulatedCrash(`simulated crash at ${name}`); } };
  const store = deploymentStore(path.resolve(String(stateDir)));
  let current = "launch";
  let control = null;
  try {
    // ---- launch
    crashAt("launch");
    const launch = [];
    let launchOk = true;
    const launchRepo = { dir: worktree, exclude: [] };
    const added = spawnSync("git", ["-C", root, "worktree", "add", "--detach", worktree, revision], { encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] });
    if (added.status !== 0) {
      launchOk = false;
      launch.push({ name: "worktree", outcome: "failed", reason: "the worktree could not be created" });
    } else {
      launch.push({ name: "worktree", outcome: "verified" });
      const secrets = approved.secret_files ?? [];
      launchRepo.exclude = secrets.map((p) => path.resolve(worktree, p));
      const { copySecretFiles } = await import("../bin/lane-iter.mjs");
      const { missing } = copySecretFiles(root, worktree, secrets);
      for (const file of secrets) launch.push({ name: `secret:${file}`, outcome: missing.includes(file) ? "missing" : "verified" });
      if (missing.length) launchOk = false;
      // setup commands: stdout and stderr are discarded, only the exit code and the timeout are kept
      if (launchOk) {
        // a step is named by its 1-based position, never by the command text, which may carry an inline value
        for (const [index, cmd] of (approved.recipe.setup_cmds ?? []).entries()) {
          const r = spawnSync("/bin/sh", ["-c", cmd], { cwd: worktree, env: process.env, stdio: "ignore", timeout: SETUP_TIMEOUT_SEC * 1000, killSignal: "SIGKILL" });
          const timedOut = r.error?.code === "ETIMEDOUT";
          const ok = r.status === 0 && !r.error;
          launch.push({ name: `setup:${index + 1}`, outcome: ok ? "verified" : "failed", exit_code: Number.isInteger(r.status) ? r.status : null, timed_out: timedOut });
          if (!ok) { launchOk = false; break; }
        }
        // this worktree is fresh (made above, secret files placed, nothing else), so the setup above is the clean run: its output
        // is what the deployment's snapshot copies, and the deployment must not run setup a second time
        const setupCmds = approved.recipe.setup_cmds ?? [];
        if (launchOk) {
          try { launchRepo.clean_setup_output = setupCmds.length ? setupProduced(worktree, approved.secret_files ?? []) : []; } catch { launchRepo.clean_setup_output = undefined; }
        }
      }
    }
    let deployment = null;
    const launchProblems = [];
    if (launchOk) {
      try {
        deployment = await store.start(executionId, { key: "verification-map", repos: [launchRepo] },
          { approved: { compose: approved.recipe.compose, services: approved.recipe.services, environment_sha256: approved.sha256, host_mounts: approved.host_mounts ?? [],
            setup: { ".": { setup_cmds: approved.recipe.setup_cmds ?? [], secret_files: approved.secret_files ?? [] } } } });
        launch.push({ name: "deployment", outcome: "verified" });
      } catch (err) {
        launchOk = false;
        launch.push({ name: "deployment", outcome: "failed", reason: "the deployment did not start" });
        launchProblems.push("the deployment did not start");
        if (/^[0-9a-f]{32}$/.test(err.deployment_id ?? "")) rec.deployment = { run_id: executionId, deployment_id: err.deployment_id, project: `specwf-${err.deployment_id}` };
      }
    } else {
      launchProblems.push(...launch.filter((s) => s.outcome !== "verified").map((s) => `launch step ${s.name} ${s.outcome}`));
    }
    if (deployment) rec.deployment = { run_id: executionId, deployment_id: deployment.deployment_id, project: deployment.project };
    rec.phases.launch = phaseOf(launchOk, launch, launchProblems);
    save();

    if (launchOk) {
      const id = deployment.deployment_id;
      // ---- doctor
      current = "doctor";
      crashAt("doctor");
      await hooks.beforeDoctor?.({ executionId, deployment, worktree, launchRepo, stateDir, repo, store, revision, bundleDir });
      const d = await doctor({ stateDir, repo, launchRepo, executionId, deployment, feature: entry, store, revision });
      const dsteps = d.steps.map((s) => ({ name: s.name, outcome: s.outcome, evidence_id: s.evidence_id, reason: s.reason }));
      if (!d.ok && (d.failed !== "readiness" || !d.steps.some((s) => s.outcome !== "verified"))) {
        dsteps.push({ name: `check:${d.failed ?? "readiness"}`, outcome: "failed", reason: d.problems[0] });
      }
      rec.phases.doctor = phaseOf(d.ok, dsteps, d.problems);
      save();

      if (d.ok) {
        // ---- evidence (before), drive, evidence (after)
        current = "evidence";
        crashAt("evidence");
        const evidenceSteps = [];
        const evidenceProblems = [];
        const receipts = [];
        const before = await runEvidence({ stateDir, repo, executionId, deployment, feature: entry, phase: "before", store, bundleDir });
        evidenceSteps.push(...before.steps);
        evidenceProblems.push(...before.problems);
        receipts.push(...before.receipts);
        let evidenceOk = before.ok;
        rec.phases.evidence = phaseOf(evidenceOk, evidenceSteps, evidenceProblems);
        save();

        if (before.ok) {
          current = "drive";
          crashAt("drive");
          const drive = [];
          const driveProblems = [];
          for (const step of entry.drive) {
            let result;
            try {
              const receipt = await store.check(executionId, checkArgs(id, entry, step));
              result = { name: step.name, kind: step.kind, outcome: receipt.outcome, evidence_id: receipt.evidence_id, ...(receipt.reason ? { reason: receipt.reason } : {}) };
            } catch (err) {
              result = { name: step.name, kind: step.kind, outcome: "blocked", reason: "the check could not run" };
            }
            drive.push(result);
            if (result.outcome !== "verified") { driveProblems.push(`drive step ${step.name} was ${result.outcome}${result.reason ? `: ${result.reason}` : ""}`); break; }
          }
          const driveOk = drive.length === entry.drive.length && drive.every((s) => s.outcome === "verified");
          rec.phases.drive = phaseOf(driveOk, drive, driveProblems);
          save();
          if (driveOk) {
            current = "evidence";
            const after = await runEvidence({ stateDir, repo, executionId, deployment, feature: entry, phase: "after", store, bundleDir });
            evidenceSteps.push(...after.steps);
            evidenceProblems.push(...after.problems);
            receipts.push(...after.receipts);
            evidenceOk = after.ok;
          } else {
            evidenceOk = false;
            evidenceProblems.push("the after phase did not run: drive failed");
          }
        } else {
          evidenceProblems.push("drive and the after phase did not run: a before step failed");
        }

        // the bundle: every verified receipt and each declared artifact, written even when a step failed
        const collected = await collectArtifacts({ stateDir, repo, executionId, deployment, feature: entry, receipts, bundleDir });
        evidenceProblems.push(...collected.problems);
        // only rows validateExecution accepts: a failed readback (extra status/problem keys) is not an artifact of the record
        rec.artifacts = collected.artifacts.filter((a) => a.status === undefined)
          .map(({ step, artifact_path, sha256, saved_as }) => ({ step, artifact_path, sha256, saved_as }));
        rec.phases.evidence = phaseOf(evidenceOk && collected.ok, evidenceSteps, evidenceProblems);
        save();
      }
    }
  } catch (err) {
    if (err instanceof SimulatedCrash) throw err;
    // an internal error ends the phase it happened in; the record still gets finished and classified
    const prior = rec.phases[current];
    rec.phases[current] = phaseOf(false, prior?.steps ?? [], [...(prior?.problems ?? []), "internal error"]);
  }

  // ---- classify, with a control when an action or evidence step failed and the feature was credited before
  let classification = classify(rec, null);
  if (classification === "unclassified" && controlOf === null && creditEntry) {
    const run = await execute(ctx, { controlOf: executionId, revision: creditEntry.revision, hooks: {} });
    control = run.record;
    rec.control_execution_id = control.execution_id;
    classification = classify(rec, control);
  }
  rec.classification = classification;
  rec.status = "finished";
  rec.finished_at = new Date().toISOString();
  save(); // the last write of this record: cleanup never touches it
  return { record: rec, control };
}

// ---- the public entry point

// runFeature({stateDir, repo, featureId, revision, approve, expect, hooks})
//   hooks  test-only seam, never reached by a CLI argument: {beforeDoctor(info), crashAt: "launch"|"doctor"|"drive"|"evidence"}
// -> {execution_id, classification, record_path, bundle_dir, credited, cleanup_ok, ...}
export async function runFeature({ stateDir, repo, featureId, revision, approve = false, expect, hooks = {} }) {
  const loaded = loadMap(repo);
  if (loaded.problems.length) throw new Error(`the verification map is not usable: ${loaded.problems.join("; ")}`);
  const feature = loaded.features.find((f) => f.id === featureId);
  if (!feature) throw new Error(`the verification map has no feature ${JSON.stringify(featureId ?? null)}`);
  const root = loaded.root;
  const approved = approvedRecipe(stateDir, repo);

  const parsed = spawnSync("git", ["-C", root, "rev-parse", "--verify", "--quiet", `${revision ?? "HEAD"}^{commit}`], { encoding: "utf8" });
  const resolved = parsed.status === 0 ? parsed.stdout.trim() : null;
  const done = (record, extra = {}) => ({
    execution_id: record.execution_id, classification: record.classification, record_path: executionPath(stateDir, repo, record.execution_id),
    bundle_dir: fs.existsSync(evidenceDir(stateDir, repo, record.execution_id)) ? evidenceDir(stateDir, repo, record.execution_id) : null,
    credited: false, ...extra,
  });

  if (!approved.approved) {
    // no approved recipe: a finished record straight away; no worktree, no deployment, nothing to clean
    const now = new Date().toISOString();
    const record = {
      execution_id: `i-${crypto.randomUUID()}`, repo: root, feature_id: feature.id, feature_sha256: feature.sha256, map_sha256: loaded.sha256,
      environment_sha256: null, revision: resolved ?? (String(revision ?? "HEAD").replace(/\s/g, "") || "HEAD"), control_of: null, status: "finished",
      worktree: null, deployment: null, phases: Object.fromEntries(PHASE_NAMES.map((name) => [name, { ran: false }])), artifacts: [],
      classification: "environment_blocked", control_execution_id: null, environment_changed_since_credit: false, started_at: now, finished_at: now,
    };
    writeExecution(stateDir, repo, record);
    return done(record, { cleanup_ok: true });
  }
  if (!resolved) throw new Error(`revision ${JSON.stringify(revision ?? "HEAD")} is not a commit of ${root}`);

  let creditEntry = null;
  try { creditEntry = readCredit(stateDir, repo).features[feature.id] ?? null; } catch { creditEntry = null; }

  const ctx = { stateDir, repo, loaded, entry: feature.entry, feature_sha256: feature.sha256, approved, root, toClean: [], crashed: false };
  let result;
  const cleanups = [];
  try {
    result = await execute(ctx, { revision: resolved, creditEntry, hooks });
  } finally {
    // a simulated crash leaves everything as a killed process would
    if (!ctx.crashed) {
      for (const id of ctx.toClean) {
        try {
          const c = await cleanupExecution({ stateDir, repo, executionId: id });
          cleanups.push({ id, ok: c.ok === true && c.residual.length === 0 });
        } catch {
          cleanups.push({ id, ok: false });
        }
      }
    }
  }
  const { record } = result;
  const cleanupOk = cleanups.every((c) => c.ok);
  const out = done(record, { cleanup_ok: cleanupOk });

  if (approve && record.classification === "pass") {
    const own = cleanups.find((c) => c.id === record.execution_id);
    const cleanupRecord = readCleanup(stateDir, repo, record.execution_id);
    if (!own?.ok || !cleanupRecord || cleanupRecord.ok !== true || cleanupRecord.residual.length) {
      out.credit_error = "the run's cleanup did not finish clean, so nothing was credited";
    } else {
      // the map and the feature are read again: a map edited since the run started is not what ran
      const now = loadMap(repo);
      const current = now.features.find((f) => f.id === feature.id);
      if (now.sha256 !== record.map_sha256 || current?.sha256 !== record.feature_sha256) out.credit_error = "the verification map changed during the run, so nothing was credited";
      else {
        try {
          recordCredit(stateDir, repo, { execution_id: record.execution_id, expect });
          out.credited = true;
        } catch (err) {
          out.credit_error = "the credit could not be recorded";
        }
      }
    }
  }
  return out;
}
