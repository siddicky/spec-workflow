// Evidence (S03): the visible and two-sided side-effect steps of a feature, run through `store.check`, and the artifacts they
// declare, copied out of the container into a bundle directory.
//
// Only receipt fields reach disk from here: raw command output is never written. The one other thing written is the bytes of
// an artifact a step declared with `artifact_path`, and `bundle.json` naming them.
//
// Artifact rule: store.check hashes `artifact_path` before it runs the step and requires the same hash after, so a step that
// declares `artifact_path` must only read a file an earlier step created. A step that creates the file itself is `blocked`.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { loadMap } from "./verification-map.mjs";

// Callback form on purpose: `promisify(execFile)` resolves to the real implementation's custom promisified variant even when
// execFile is wrapped or replaced, so a replaced execFile would never be called.
const exec = (command, args, options) => new Promise((resolve, reject) => {
  execFile(command, args, options, (err, out) => (err ? reject(err) : resolve({ stdout: typeof out === "string" || Buffer.isBuffer(out) ? out : out?.stdout })));
});
const DEPLOYMENT_ID = /^[0-9a-f]{32}$/;
const MAX_ARTIFACT_BYTES = 32 * 1024 * 1024;
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const env = () => Object.fromEntries(["PATH", "HOME", "TMPDIR", "DOCKER_CONFIG"].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const safeName = (text) => String(text).replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_") || "_";

// Writes to a freshly created file: any existing entry at the path (a file, a hard link, a symlink) is removed first, and the
// file is created exclusively, so a pre-existing link can never alias two bundle entries or redirect a write elsewhere.
function writeFresh(file, data) {
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, data, { flag: "wx" });
}

function featureEntry(repo, feature) {
  if (isObject(feature) && typeof feature.id === "string") return feature;
  if (typeof feature === "string") return loadMap(repo).features.find((f) => f.id === feature)?.entry ?? null;
  return null;
}

const stepSummary = (step, claim, receipt) => ({
  name: step.name, claim, kind: step.kind, phase: step.phase, outcome: receipt.outcome,
  evidence_id: receipt.evidence_id,
  ...(step.effect !== undefined ? { effect: step.effect } : {}),
  ...(receipt.reason ? { reason: receipt.reason } : {}),
});

// runEvidence({stateDir, repo, executionId, deployment, feature, phase, store, bundleDir})
//   phase  "before" or "after": only the feature's evidence steps of that phase run, in manifest order
// -> {ok, phase, steps: [{name, claim, kind, phase, outcome, evidence_id, reason?}], receipts: [receipt], problems}
// Every step runs even after one fails, so the record shows each side of each effect. `ok` is true only when every step of the
// phase is verified. A phase with no steps is ok with no steps and no receipts, and the store is not called.
export async function runEvidence({ stateDir, repo, executionId, deployment, feature, phase, store, bundleDir }) {
  const result = { ok: false, phase, steps: [], receipts: [], problems: [] };
  if (phase !== "before" && phase !== "after") {
    result.problems.push(`phase must be "before" or "after", not ${JSON.stringify(phase ?? null)}`);
    return result;
  }
  let entry;
  try { entry = featureEntry(repo, feature); }
  catch (err) { result.problems.push(`the verification map cannot be read: ${err.message}`); return result; }
  if (!entry) { result.problems.push(`feature ${JSON.stringify(typeof feature === "string" ? feature : null)} is not in the verification map`); return result; }
  const id = deployment?.deployment_id;
  if (!DEPLOYMENT_ID.test(id ?? "")) { result.problems.push("the deployment has no valid deployment_id"); return result; }
  const steps = (Array.isArray(entry.evidence) ? entry.evidence : []).filter((s) => s?.phase === phase);
  // A phase with no declared steps is a no-op: a read-only feature has only visible steps (phase "after"), so its "before" phase is empty.
  if (!steps.length) { result.ok = true; return result; }
  for (const step of steps) {
    const claim = `${entry.id}.${step.name}`;
    let receipt;
    try {
      receipt = await store.check(executionId, {
        deployment_id: id, claim, service: step.service, argv: step.argv, expected: step.expected, observation: step.observation,
        ...(step.timeout_sec !== undefined ? { timeout_sec: step.timeout_sec } : {}),
        ...(step.level !== undefined ? { level: step.level } : {}),
        ...(step.artifact_path !== undefined ? { artifact_path: step.artifact_path } : {}),
      });
    } catch (err) {
      result.steps.push({ name: step.name, claim, kind: step.kind, phase: step.phase, outcome: "blocked", reason: "the check could not run" });
      result.problems.push(`evidence step ${step.name}: the check could not run`);
      continue;
    }
    result.receipts.push(receipt);
    result.steps.push(stepSummary(step, claim, receipt));
    if (receipt.outcome !== "verified") result.problems.push(`evidence step ${step.name} was ${receipt.outcome}${receipt.reason ? `: ${receipt.reason}` : ""}`);
  }
  result.ok = result.problems.length === 0;
  return result;
}

// collectArtifacts({stateDir, repo, executionId, deployment, feature, receipts, bundleDir})
//   receipts  the receipts runEvidence returned (both phases may be passed together)
// For each verified receipt of an evidence step that declares artifact_path: copy the file out with `compose exec -T <service>
// base64 -- <path>`, decode it to <bundleDir>/<step>-<basename>, and require the host sha256 to equal the receipt's
// artifact_sha256. A file whose hash differs is deleted and its step fails.
// -> {ok, artifacts: [{step, artifact_path, sha256, saved_as}], problems, bundle}; writes <bundleDir>/bundle.json
export async function collectArtifacts({ stateDir, repo, executionId, deployment, feature, receipts, bundleDir }) {
  const result = { ok: false, artifacts: [], problems: [], bundle: null };
  let entry;
  try { entry = featureEntry(repo, feature); }
  catch (err) { result.problems.push(`the verification map cannot be read: ${err.message}`); return result; }
  if (!entry) { result.problems.push(`feature ${JSON.stringify(typeof feature === "string" ? feature : null)} is not in the verification map`); return result; }
  const id = deployment?.deployment_id;
  if (!DEPLOYMENT_ID.test(id ?? "")) { result.problems.push("the deployment has no valid deployment_id"); return result; }
  if (typeof bundleDir !== "string" || !bundleDir) { result.problems.push("bundleDir is required"); return result; }
  const list = Array.isArray(receipts) ? receipts.filter(isObject) : [];
  const dir = path.join(path.resolve(String(stateDir)), "orbstack", String(executionId), id);
  const project = `specwf-${id}`;
  fs.mkdirSync(bundleDir, { recursive: true });

  const usedNames = new Set(["bundle.json"]);
  const declared = (Array.isArray(entry.evidence) ? entry.evidence : []).filter((s) => typeof s?.artifact_path === "string");
  for (const step of declared) {
    const claim = `${entry.id}.${step.name}`;
    const receipt = list.find((r) => r.claim === claim && r.outcome === "verified");
    if (!receipt) continue; // an unverified step's artifact is never collected; runEvidence already reports the step
    if (typeof receipt.artifact_sha256 !== "string" || receipt.artifact_path !== step.artifact_path) {
      result.problems.push(`step ${step.name}: its receipt does not carry the hash of ${step.artifact_path}`);
      continue;
    }
    let stdout;
    try {
      ({ stdout } = await exec("docker", [
        "--context", "orbstack", "compose", "--project-directory", path.join(dir, "source"), "--env-file", "/dev/null",
        "-p", project, "-f", path.join(dir, "compose.json"), "exec", "-T", step.service, "base64", "--", step.artifact_path,
      ], { cwd: path.join(dir, "source"), env: env(), timeout: (step.timeout_sec ?? 120) * 1000, maxBuffer: MAX_ARTIFACT_BYTES * 2, killSignal: "SIGKILL" }));
    } catch (err) {
      result.problems.push(`step ${step.name}: ${step.artifact_path} could not be copied out of the container${err.killed ? " (time or size limit)" : ""}`);
      continue;
    }
    const bytes = Buffer.from(stdout.replace(/\s+/g, ""), "base64");
    const digest = sha256(bytes);
    if (digest !== receipt.artifact_sha256) {
      result.problems.push(`step ${step.name}: ${step.artifact_path} copied out hashes to ${digest}, not the receipt's ${receipt.artifact_sha256}`);
      continue;
    }
    // Every artifact gets its own file. `<step>-<basename>` can repeat across steps (a/b-c.txt and a-b/c.txt), and a
    // case-insensitive filesystem folds more names together, so a repeat gets a hash and then a counter suffix.
    const base = `${safeName(step.name)}-${safeName(path.posix.basename(step.artifact_path))}`;
    let savedAs = base;
    for (let n = 0; usedNames.has(savedAs.toLowerCase()); n++) savedAs = `${base}.${digest.slice(0, 12)}${n ? `-${n}` : ""}`;
    usedNames.add(savedAs.toLowerCase());
    try { writeFresh(path.join(bundleDir, savedAs), bytes); }
    catch (err) { result.problems.push(`step ${step.name}: ${savedAs} could not be written: ${err.message}`); continue; }
    result.artifacts.push({ step: step.name, artifact_path: step.artifact_path, sha256: digest, saved_as: savedAs });
  }

  // Rule: collection is ok only if, after every write has finished, the bytes on disk for each bundle entry hash to that
  // entry's recorded receipt hash. Hashing the decoded bytes before writing proves nothing about the saved file.
  // A failed entry stays in the bundle, marked `status: "failed"` with its `problem`, so the bundle records every declared artifact.
  result.artifacts = result.artifacts.map((artifact) => {
    const file = path.join(bundleDir, artifact.saved_as);
    const fail = (problem) => {
      result.problems.push(`step ${artifact.step}: ${problem}`);
      return { ...artifact, status: "failed", problem };
    };
    let onDisk;
    try { onDisk = fs.readFileSync(file); }
    catch (err) {
      // Any read failure (missing file, permissions, a directory, ...) fails the entry: nothing unreadable counts as verified.
      return fail(`${artifact.saved_as} cannot be read back: ${err.message}`);
    }
    const actual = sha256(onDisk);
    if (actual === artifact.sha256) return artifact;
    try { fs.rmSync(file, { force: true }); } catch { /* the entry stays in the bundle, marked failed, either way */ }
    return fail(`${artifact.saved_as} on disk hashes to ${actual}, not the receipt's ${artifact.sha256}`);
  });

  result.bundle = { execution_id: executionId, receipts: list.map((r) => r.evidence_id).filter((e) => typeof e === "string"), artifacts: result.artifacts };
  try { writeFresh(path.join(bundleDir, "bundle.json"), JSON.stringify(result.bundle, null, 2) + "\n"); }
  catch (err) { result.problems.push(`bundle.json could not be written: ${err.message}`); }
  result.ok = result.problems.length === 0;
  return result;
}
