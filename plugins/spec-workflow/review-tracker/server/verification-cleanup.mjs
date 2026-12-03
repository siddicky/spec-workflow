// Cleanup (S03): remove what one verification execution created, and nothing else.
//
// The execution record is the only source of what an execution owns: its feature, its worktree path, and its run id, under
// which the deployment store keeps every deployment the execution started (`<stateDir>/orbstack/<executionId>/<id>/`). That
// includes a deployment whose Launch was interrupted, which the record may not name yet.
//
// In order:
//   1. ownership   each listed deployment must live in the execution's own directory and name project specwf-<id>; one that
//                  does not is never touched (no exec, no down) and is reported residual with reason "ownership"
//   2. steps       the feature's `cleanup` steps through store.check, only while the deployment is `ready`
//   3. stop        store.stop for every owned deployment whose status is not `stopped` (compose down -p specwf-<id>); a
//                  deployment whose owner process is still starting it is reported residual, never forced
//   4. worktree    `git worktree remove --force <record.worktree>` when that exact path is registered; never `worktree prune`
//                  and never another worktree
//   5. residual    docker ps -a / volume ls / network ls filtered by each owned project's label; any id found is reported,
//                  and never removed (no rm, prune, volume rm or network rm exists in this module)
//
// It writes only executions/<id>.cleanup.json, through writeCleanup. It never writes the execution record, the evidence
// directory or the credit record.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { deploymentStore } from "./orbstack.mjs";
import { loadMap, readExecution, readCleanup, writeCleanup, validateCleanup } from "./verification-map.mjs";

const exec = promisify(execFile);
const PROJECT_LABEL = "com.docker.compose.project";
const DEPLOYMENT_ID = /^[0-9a-f]{32}$/;
const env = () => Object.fromEntries(["PATH", "HOME", "TMPDIR", "DOCKER_CONFIG"].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

// Each side of a path comparison: the real path when it exists, otherwise as written.
const resolved = (p) => {
  const abs = path.resolve(String(p));
  try { return fs.realpathSync(abs); } catch { return abs; }
};

const git = (repo, args) => exec("git", ["-C", repo, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, maxBuffer: 8 * 1024 * 1024, timeout: 60000 });

// The worktrees `git worktree list --porcelain` reports for the repo: [{path}], the main worktree first.
async function registeredWorktrees(repo) {
  const { stdout } = await git(repo, ["worktree", "list", "--porcelain"]);
  return stdout.split("\n").filter((line) => line.startsWith("worktree ")).map((line) => line.slice("worktree ".length));
}

async function labelled(kind, project) {
  const args = kind === "container" ? ["ps", "-a", "-q"] : [kind, "ls", "-q"];
  const { stdout } = await exec("docker", ["--context", "orbstack", ...args, "--filter", `label=${PROJECT_LABEL}=${project}`], { env: env(), timeout: 30000, maxBuffer: 1024 * 1024 });
  return stdout.split("\n").map((line) => line.trim()).filter(Boolean)
    // raw listing text is never saved: a line that is not a Docker id or name becomes a fixed placeholder
    .map((line) => (/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(line) ? line : "unrecognised"));
}

// cleanupExecution({stateDir, repo, executionId}) -> the cleanup record
//   {execution_id, ok, steps, removed: [deployment ids], residual: [{id, reason, ...}], worktree_removed, finished_at}
export async function cleanupExecution({ stateDir, repo, executionId }) {
  const record = readExecution(stateDir, repo, executionId);
  if (!record) throw new Error(`no execution record for ${executionId}`);
  if (record.execution_id !== executionId) throw new Error(`the execution record names ${record.execution_id}, not ${executionId}`);

  const state = path.resolve(String(stateDir));
  const store = deploymentStore(state);
  const runDir = path.join(state, "orbstack", executionId);
  const entry = loadMap(repo).features.find((f) => f.id === record.feature_id)?.entry ?? null;
  const steps = [];
  const residual = [];

  // ---- 1. ownership: what the store lists for this execution, and which of it is provably this execution's
  const owned = new Map(); // deployment id -> {project}
  // The execution's own real directory: the real orbstack directory, then this execution id. A deployment directory or
  // record whose real path is anywhere else (a symlink or alias into another execution) is not this execution's.
  let realRun = null;
  try { realRun = path.join(fs.realpathSync(path.join(state, "orbstack")), executionId); } catch { realRun = null; }
  const realIs = (p, want) => { try { return fs.realpathSync(p) === want; } catch { return false; } };
  for (const listed of store.list(executionId)) {
    const id = listed?.deployment_id;
    const project = `specwf-${id}`;
    let onDisk = null;
    if (DEPLOYMENT_ID.test(id ?? "") && realRun) {
      const wantDir = path.join(realRun, id);
      const file = path.join(runDir, id, "deployment.json");
      if (realIs(path.join(runDir, id), wantDir) && realIs(file, path.join(wantDir, "deployment.json"))) {
        try { onDisk = readJson(file); } catch { onDisk = null; }
      }
    }
    const ok = isObject(onDisk) && onDisk.deployment_id === id && onDisk.project === project && listed.project === project;
    if (!ok) {
      if (!residual.some((r) => r.id === String(id) && r.reason === "ownership")) residual.push({ id: String(id), kind: "deployment", reason: "ownership" });
      continue;
    }
    owned.set(id, { project });
  }

  // ---- 2 and 3. the feature's cleanup steps while ready, then stop
  for (const [id, { project }] of owned) {
    let info = store.list(executionId).find((d) => d.deployment_id === id);
    if (info?.status === "ready" && entry) {
      for (const step of Array.isArray(entry.cleanup) ? entry.cleanup : []) {
        const claim = `${entry.id}.${step.name}`;
        try {
          const receipt = await store.check(executionId, {
            deployment_id: id, claim, service: step.service, argv: step.argv, expected: step.expected, observation: step.observation,
            ...(step.timeout_sec !== undefined ? { timeout_sec: step.timeout_sec } : {}), ...(step.level !== undefined ? { level: step.level } : {}),
          });
          steps.push({ name: step.name, kind: "cleanup", deployment_id: id, evidence_id: receipt.evidence_id, outcome: receipt.outcome, ...(receipt.reason ? { reason: receipt.reason } : {}) });
        } catch (err) {
          steps.push({ name: step.name, kind: "cleanup", deployment_id: id, outcome: "blocked", reason: "the cleanup step could not run" });
        }
      }
      info = store.list(executionId).find((d) => d.deployment_id === id);
    }
    if (info?.status !== "stopped") {
      try {
        await store.stop(executionId, id);
        steps.push({ name: "stop", kind: "stop", deployment_id: id, outcome: "stopped" });
      } catch (err) {
        const starting = /still starting/.test(err.message);
        steps.push({ name: "stop", kind: "stop", deployment_id: id, outcome: "blocked", reason: starting ? "the deployment is still starting" : "the deployment did not stop" });
        residual.push({ id, kind: "deployment", reason: starting ? "starting" : "stop failed" });
      }
    }
  }
  const removed = [...owned.keys()].filter((id) => {
    try { return readJson(path.join(runDir, id, "deployment.json")).status === "stopped"; } catch { return false; }
  }).sort();

  // ---- 4. the execution's own worktree, when it is still registered
  let worktreeRemoved = true;
  if (typeof record.worktree === "string" && record.worktree) {
    const repoDir = path.resolve(String(repo));
    try {
      const main = (await registeredWorktrees(repoDir))[0];
      const want = resolved(record.worktree);
      if (want === resolved(main)) throw new Error("the execution's worktree is the repository's main worktree");
      const registered = (await registeredWorktrees(repoDir)).find((p) => resolved(p) === want);
      if (registered !== undefined) {
        await git(repoDir, ["worktree", "remove", "--force", registered]);
        steps.push({ name: "worktree", kind: "worktree", outcome: "removed" });
      }
      worktreeRemoved = !(await registeredWorktrees(repoDir)).some((p) => resolved(p) === want);
    } catch (err) {
      worktreeRemoved = false;
      steps.push({ name: "worktree", kind: "worktree", outcome: "blocked", reason: "the worktree could not be removed" });
      residual.push({ id: String(record.worktree), kind: "worktree", reason: "worktree remove failed" });
    }
    if (!worktreeRemoved && !residual.some((r) => r.kind === "worktree")) residual.push({ id: String(record.worktree), kind: "worktree", reason: "still registered" });
  }

  // ---- 5. what is still labelled with an owned project (reported, never removed)
  for (const [id, { project }] of owned) {
    for (const kind of ["container", "volume", "network"]) {
      let ids;
      try { ids = await labelled(kind, project); }
      catch (err) {
        residual.push({ id: `${project}/${kind}`, kind, project, reason: "listing failed" });
        continue;
      }
      for (const resource of ids) residual.push({ id: resource, kind, project, deployment_id: id, reason: "left behind" });
    }
  }
  residual.sort((a, b) => (a.kind + a.id).localeCompare(b.kind + b.id));

  // ---- the record. A call that had nothing left to do keeps the earlier steps and time, so a later call rewrites the same content.
  const prior = readCleanup(stateDir, repo, executionId);
  const priorOk = prior && !validateCleanup(prior).length ? prior : null;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const idle = !steps.length && priorOk && same(priorOk.removed, removed) && same(priorOk.residual, residual) && priorOk.worktree_removed === worktreeRemoved;
  const keptSteps = !steps.length && priorOk ? priorOk.steps : steps;
  const result = {
    execution_id: executionId,
    ok: residual.length === 0 && worktreeRemoved && keptSteps.every((s) => s.outcome === "verified" || ["stopped", "removed"].includes(s.outcome)),
    steps: keptSteps,
    removed,
    residual,
    worktree_removed: worktreeRemoved,
    finished_at: idle ? priorOk.finished_at : new Date().toISOString(),
  };
  if (idle && same(priorOk, result)) return priorOk;
  writeCleanup(stateDir, repo, result);
  return result;
}
