// Doctor (S03): before Drive runs anything, prove that the deployment is the one this execution launched and that the feature's
// own helpers can run in it. It runs no Drive step and writes nothing but the receipts `store.check` writes for the `doctor` steps.
//
// Checks, in this order, stopping at the first failure:
//   ownership    deployment.json lives under <stateDir>/orbstack/<executionId>/ and names project specwf-<deployment_id>; every
//                container `compose ps` lists for each launch.services name carries com.docker.compose.project = that project
//   revision     source.heads["."] is the requested revision and source.digest is the digest of a fresh snapshot of launchRepo
//   environment  environment_sha256 is the approved recipe's hash now
//   helpers      each helper file in the worktree hashes to its manifest digest
//   readiness    each `doctor` step is verified through store.check, claim <feature>.<step>
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { approvedRecipe } from "./environment.mjs";
import { snapshot } from "./orbstack.mjs";
import { loadMap } from "./verification-map.mjs";

const exec = promisify(execFile);
const PROJECT_LABEL = "com.docker.compose.project";
const DEPLOYMENT_ID = /^[0-9a-f]{32}$/;
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const env = () => Object.fromEntries(["PATH", "HOME", "TMPDIR", "DOCKER_CONFIG"].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
const inside = (dir, file) => file === dir || file.startsWith(dir + path.sep);
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

// `compose ps` rows of one service of the deployment: [{ID, Service, Labels}]. The argument shape is the store's own.
async function psRows(dir, project, service) {
  const { stdout } = await exec("docker", [
    "--context", "orbstack", "compose", "--project-directory", path.join(dir, "source"), "--env-file", "/dev/null",
    "-p", project, "-f", path.join(dir, "compose.json"), "ps", "--all", "--format", "json", service,
  ], { cwd: path.join(dir, "source"), env: env(), timeout: 20000, maxBuffer: 512 * 1024, killSignal: "SIGKILL" });
  const data = stdout.trim();
  if (!data) return [];
  const rows = data.startsWith("[") ? JSON.parse(data) : data.split("\n").map((line) => JSON.parse(line));
  return rows.filter((row) => row.Service === service);
}

// Labels as `compose ps --format json` reports them: "k=v,k=v" (or an object).
function labelsOf(row) {
  if (isObject(row.Labels)) return row.Labels;
  const out = {};
  for (const pair of typeof row.Labels === "string" ? row.Labels.split(",") : []) {
    const at = pair.indexOf("=");
    if (at > 0) out[pair.slice(0, at)] = pair.slice(pair.indexOf("=") + 1);
  }
  return out;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

// doctor({stateDir, repo, launchRepo, executionId, deployment, feature, store, revision})
//   repo        the operator's checkout (its recipe and approval record)
//   launchRepo  the exact {dir, exclude} entry Launch passed to store.start; dir is the worktree
//   deployment  the deployment info store.start returned
//   feature     the manifest's feature entry, or its id (then read from repo's manifest)
// -> {ok, failed: null|"ownership"|"revision"|"environment"|"helpers"|"readiness", steps, problems}
export async function doctor({ stateDir, repo, launchRepo, executionId, deployment, feature, store, revision }) {
  const steps = [];
  const fail = (failed, ...problems) => ({ ok: false, failed, steps, problems });

  let entry = feature;
  if (typeof feature === "string") entry = loadMap(repo).features.find((f) => f.id === feature)?.entry;
  if (!isObject(entry) || typeof entry.id !== "string") return fail("readiness", `feature ${JSON.stringify(typeof feature === "string" ? feature : null)} is not in the verification map`);

  // ---- (a) ownership
  const id = deployment?.deployment_id;
  if (!DEPLOYMENT_ID.test(id ?? "")) return fail("ownership", "the deployment has no valid deployment_id");
  const project = `specwf-${id}`;
  const runDir = path.join(path.resolve(String(stateDir)), "orbstack", String(executionId));
  const dir = path.join(runDir, id);
  let stored;
  try { stored = readJson(path.join(dir, "deployment.json")); }
  catch (err) { return fail("ownership", `deployment.json is not under ${runDir}: ${err.code ?? err.message}`); }
  if (!inside(runDir, dir) || path.dirname(dir) !== runDir) return fail("ownership", "deployment.json is not under the execution's own directory");
  // the deployment the caller holds and the record on disk must both be this deployment's
  for (const [where, info] of [["the deployment", deployment], ["deployment.json", stored]]) {
    if (info.deployment_id !== id || info.project !== project) return fail("ownership", `${where} names project ${JSON.stringify(info.project)}, not ${project}`);
  }
  const services = Array.isArray(entry.launch?.services) ? entry.launch.services : [];
  if (!services.length) return fail("ownership", `feature ${entry.id} lists no launch.services`);
  for (const service of services) {
    let rows;
    try { rows = await psRows(dir, project, service); }
    catch (err) { return fail("ownership", `compose ps for service ${service} failed: ${err.message}`); }
    if (!rows.length) return fail("ownership", `service ${service} has no container in project ${project}`);
    for (const row of rows) {
      const label = labelsOf(row)[PROJECT_LABEL];
      if (label !== project) return fail("ownership", `container ${row.ID} of service ${service} is labelled ${PROJECT_LABEL}=${JSON.stringify(label ?? null)}, not ${project}`);
    }
  }

  // ---- (b) revision (the held deployment and the record on disk must both match)
  for (const [where, info] of [["the deployment", deployment], ["deployment.json", stored]]) {
    const head = info.source?.heads?.["."];
    if (head !== revision) return fail("revision", `${where} was started at ${JSON.stringify(head ?? null)}, not at ${revision}`);
  }
  let fresh;
  try { fresh = snapshot([launchRepo]); }
  catch (err) { return fail("revision", `the worktree cannot be snapshotted: ${err.message}`); }
  for (const [where, info] of [["the deployment", deployment], ["deployment.json", stored]]) {
    if (info.source?.digest !== fresh.digest) return fail("revision", `the worktree no longer matches ${where}'s source digest (a file changed after launch)`);
  }

  // ---- (c) environment
  const approved = approvedRecipe(stateDir, repo);
  if (!approved.approved) return fail("environment", `the environment recipe is not approved now: ${approved.detail}`);
  for (const [where, info] of [["the deployment", deployment], ["deployment.json", stored]]) {
    if (info.environment_sha256 !== approved.sha256) return fail("environment", `${where} was started from environment ${info.environment_sha256 ?? "none"}, the approved recipe is ${approved.sha256}`);
  }

  // ---- (d) helpers
  const worktree = path.resolve(launchRepo.dir);
  const helperProblems = [];
  for (const helper of Array.isArray(entry.helpers) ? entry.helpers : []) {
    const file = path.resolve(worktree, String(helper?.path ?? ""));
    if (!helper?.path || !inside(worktree, file)) { helperProblems.push(`helper ${JSON.stringify(helper?.path)} is outside the worktree`); continue; }
    let bytes;
    try { bytes = fs.readFileSync(file); }
    catch { helperProblems.push(`helper ${helper.path} is missing from the worktree`); continue; }
    if (sha256(bytes) !== helper.sha256) helperProblems.push(`helper ${helper.path} in the worktree does not hash to its manifest digest`);
  }
  if (helperProblems.length) return fail("helpers", ...helperProblems);

  // ---- (e) readiness
  for (const step of Array.isArray(entry.doctor) ? entry.doctor : []) {
    const claim = `${entry.id}.${step.name}`;
    let receipt;
    try {
      receipt = await store.check(executionId, {
        deployment_id: id, claim, service: step.service, argv: step.argv, expected: step.expected, observation: step.observation,
        ...(step.timeout_sec !== undefined ? { timeout_sec: step.timeout_sec } : {}), ...(step.level !== undefined ? { level: step.level } : {}),
      });
    } catch (err) {
      steps.push({ name: step.name, claim, outcome: "blocked", reason: err.message });
      return fail("readiness", `doctor step ${step.name}: ${err.message}`);
    }
    steps.push({ name: step.name, claim, outcome: receipt.outcome, evidence_id: receipt.evidence_id, ...(receipt.reason ? { reason: receipt.reason } : {}) });
    if (receipt.outcome !== "verified") return fail("readiness", `doctor step ${step.name} was ${receipt.outcome}${receipt.reason ? `: ${receipt.reason}` : ""}`);
  }
  return { ok: true, failed: null, steps, problems: [] };
}
