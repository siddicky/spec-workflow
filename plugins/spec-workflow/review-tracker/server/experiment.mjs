// Opt-in experiment capture. No model calls and no changes to gate/routing policy.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

// Durable writes; the test runner turns fsync off (it dominates run time under parallel load). Production keeps it.
const FSYNC = process.env.REVIEW_TRACKER_NO_FSYNC !== "1";
export const experimentProperty = { type: "string", description: "Absolute path to a preregistered experiment JSON manifest (capture only; does not select a workflow arm)" };
const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
const json = (v) => JSON.stringify(v, null, 2) + "\n";
const id = (v) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(v);
const text = (v) => typeof v === "string" && v.trim().length > 0;
const HEX64 = /^[0-9a-fA-F]{64}$/;
const QUALIFICATION_CONTROLS = ["reference", "valid_alternative", "noop", "over_permissive", "over_restrictive", "invalid_state_transition"];
const EXPOSURE_PURPOSES = ["development", "validation", "confirmatory"];
const OBSERVATIONS = ["checkpoint", "intervention", "deviation", "evaluation", "delivery", "escaped_defect", "decision", "evaluator_qualification", "corpus_exposure"];
const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const sources = ["../../.claude-plugin/plugin.json", "../bin/study.mjs", "../../skills/spec-ralph/SKILL.md", "../../skills/spec-ralplan/SKILL.md", "../../skills/spec-flow/SKILL.md", "../companions/claude/2.1.0/scripts/claude-companion.mjs", "../companions/codex/2.1.0/scripts/codex-companion.mjs", "../companions/muse/0.3.0/scripts/muse-companion.mjs", "../companions/grok/0.3.0/scripts/grok-companion.mjs", "../companions/agy/0.1.0/scripts/agy-companion.mjs", "review-tracker.mjs", "impl.mjs", "build/approvals.mjs", "build/attest.mjs", "build/base.mjs", "build/close.mjs", "build/contract.mjs", "build/controls.mjs", "build/create.mjs", "build/decisions.mjs", "build/gate.mjs", "build/holds.mjs", "build/lanes.mjs", "build/merge.mjs", "build/prompt.mjs", "build/remote.mjs", "build/repros.mjs", "build/resolve.mjs", "build/route.mjs", "build/routing.mjs", "build/runtime.mjs", "build/settings.mjs", "build/status.mjs", "build/tasks.mjs", "../machine/guards.mjs", "../machine/impl-guards.mjs", "../machine/machine.mjs", "../machine/table.mjs", "prompts.mjs", "gate-model.mjs", "experiment.mjs", "../bin/lane-iter.mjs", "../bin/wave-merge.mjs", "../bin/check-delta.mjs", "../bin/study-canonical.mjs", "../bin/study-roster.mjs", "../bin/study-candidate.mjs", "../bin/study-packet.mjs", "../bin/study-analyze.mjs"];
// Tests may copy only the server. Missing files are explicit rather than hashing an incomplete tree as complete.
let cachedSourceHashes = null;
function getSourceHashes() {
  if (cachedSourceHashes === null) {
    cachedSourceHashes = Object.fromEntries(sources.map((file) => [file, fs.existsSync(path.join(moduleDir, file)) ? hash(fs.readFileSync(path.join(moduleDir, file))) : null]));
  }
  return cachedSourceHashes;
}

function exclusive(file, content) {
  const isBlob = path.basename(path.dirname(file)) === "blobs" && /^[0-9a-f]{64}$/.test(path.basename(file));
  if (isBlob && fs.existsSync(file)) {
    try {
      const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
      const st = fs.statSync(file);
      if (st.isFile() && st.size === buf.length && fs.readFileSync(file).equals(buf)) return;
    } catch {
      // fall through to normal exclusive write/repair/error path
    }
  }
  const dir = path.dirname(file);
  let tmp, fd;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    tmp = `${file}.tmp-${crypto.randomUUID()}`;
    fd = fs.openSync(tmp, "wx", 0o600);
    fs.writeFileSync(fd, content);
    if (FSYNC) fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    // A hard link publishes complete bytes without replacing an immutable record.
    try { fs.linkSync(tmp, file); }
    catch (e) {
      if (e.code !== "EEXIST") throw e;
      const existing = fs.readFileSync(file);
      if (!existing.equals(Buffer.from(content))) {
        // Legacy direct writes could leave partial content-addressed blobs. Preserve the bad bytes
        // for diagnosis, then publish the complete evidence without rerunning the underlying work.
        if (path.basename(path.dirname(file)) !== "blobs" || !/^[0-9a-f]{64}$/.test(path.basename(file)) || hash(existing) === path.basename(file) || hash(content) !== path.basename(file)) throw e;
        fs.renameSync(file, `${file}.corrupt-${crypto.randomUUID()}`);
        fs.linkSync(tmp, file);
      }
    }
    const directory = fs.openSync(dir, "r");
    try { if (FSYNC) fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
  } catch (e) {
    throw Object.assign(new Error(`experiment evidence cannot be written or changed: ${file} (${e.message})`), { storageFailure: true });
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (tmp) { try { fs.unlinkSync(tmp); } catch {} }
  }
}

export function experimentArchive(archiveDir, studyId, episodeId, { version2 = false } = {}) {
  const legacy = path.join(archiveDir, studyId, episodeId);
  if (!version2) return legacy;
  const opaque = path.join(archiveDir, ".episodes-v2", episodeId);
  // Existing archives remain readable and resumable; new episodes never publish their study id in the path.
  if (!fs.existsSync(path.join(opaque, "manifest.json")) && fs.existsSync(path.join(legacy, "manifest.json"))) return legacy;
  return opaque;
}

export function enrollExperiment(manifestPath, stateDir, { existingOnly = false, dryRun = false } = {}) {
  if (manifestPath === undefined) return null;
  if (typeof manifestPath !== "string" || !path.isAbsolute(manifestPath)) throw new Error("experiment_manifest must be an absolute path");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.schema_version !== 1) throw new Error("experiment schema_version must be 1");
  for (const k of ["study_id", "episode_id", "task_id", "arm"]) if (!id(manifest[k])) throw new Error(`experiment ${k} must be a safe identifier (1..100 characters)`);
  for (const k of ["hypothesis", "primary_metric", "evaluation_protocol", "assignment_method"]) if (!text(manifest[k])) throw new Error(`experiment ${k} is required`);
  if (!manifest.workflow || typeof manifest.workflow !== "object" || Array.isArray(manifest.workflow)) throw new Error("experiment workflow settings are required");
  // Freeze before the first run. A restart cannot silently relabel an arm or revise its protocol.
  const version2 = manifest.roster_sha256 !== undefined;
  const root = experimentArchive(path.join(stateDir, "experiments"), manifest.study_id, manifest.episode_id, { version2 });
  const content = json(manifest);
  const frozen = path.join(root, "manifest.json");
  if (existingOnly && !fs.existsSync(frozen)) throw new Error("experiment archive does not exist in this state directory");
  if (dryRun) {
    if (fs.existsSync(frozen) && fs.readFileSync(frozen, "utf8") !== content)
      throw new Error("experiment manifest differs from the frozen archive");
  } else exclusive(frozen, content);
  // A v2 manifest (one with roster_sha256) keeps arm and study labels out of the record a run's state file carries (PD-6).
  if (version2) return { manifest_sha256: hash(content), root, episode_id: manifest.episode_id };
  return { manifest_path: frozen, original_manifest_path: manifestPath, manifest_sha256: hash(content), root, study_id: manifest.study_id, episode_id: manifest.episode_id, task_id: manifest.task_id, arm: manifest.arm };
}

export function assertExperimentResume(state, experiment) {
  if (experiment && state.experiment?.manifest_sha256 !== experiment.manifest_sha256) throw new Error("experiment enrollment cannot change on resume; start a new episode/run");
}

// Explicit evidence graph: JSON is followed only through known runner containers and fields.
// Relative references belong to the artifact that contains them, never to the process cwd.
const FILE_FIELDS = ["prompt_file", "output_file", "err_file", "checks_file", "setup_file", "manifest_file", "result_path", "artifact_path", "plan_path", "log", "stdout", "stderr", "evidence_file"];
const CONTAINERS = ["task", "tasks", "results", "aux_tasks", "aux_results", "lanes", "history", "review_assignment", "attest", "review", "waves", "merge", "merge_assigned", "checks", "verification", "merge_checks", "local_checks", "baseline", "verification_baseline", "base_checks", "setup", "artifacts", "snapshots", "cycle_diffs"];
function artifacts(root, value, baseDir) {
  const found = new Map(); let bytes = 0, nodes = 0;
  const visitFile = (p, owner, depth) => {
    if (typeof p !== "string" || !p) return;
    const absolute = path.resolve(owner, p);
    if (found.has(absolute)) return;
    const row = { path: absolute }; found.set(absolute, row);
    if (found.size > 512 || depth > 8) { row.status = "limit"; return; }
    try {
      const stat = fs.statSync(absolute);
      if (!stat.isFile()) { row.status = "not_file"; return; }
      if (stat.size > 25 * 1024 * 1024 || bytes + stat.size > 100 * 1024 * 1024) { row.status = "oversized"; row.bytes = stat.size; return; }
      const data = fs.readFileSync(absolute); bytes += data.length;
      row.sha256 = hash(data); row.bytes = data.length; row.blob = `blobs/${row.sha256}`;
      exclusive(path.join(root, row.blob), data); row.status = "captured";
      if (absolute.endsWith(".json")) {
        let parsed;
        try { parsed = JSON.parse(data.toString()); } catch { row.diagnostic = "invalid_json"; }
        if (parsed) walk(parsed, path.dirname(absolute), depth + 1);
      }
    } catch (e) {
      if (e.storageFailure || !["ENOENT", "EACCES", "ENOTDIR"].includes(e.code)) throw e;
      row.status = "unavailable"; row.reason = e.code;
    }
  };
  const walk = (v, owner, depth = 0) => {
    if (!v || typeof v !== "object") return;
    if (++nodes > 10000 || depth > 12) { found.set("traversal-limit", { status: "limit", reason: "evidence traversal budget exceeded" }); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, owner, depth + 1); return; }
    for (const field of FILE_FIELDS) if (typeof v[field] === "string") visitFile(v[field], owner, depth);
    if (typeof v.out_dir === "string") for (const name of ["result.json", "prompt.md", "prompt.effective.md", "executor.out", "executor.err", "lane-iter.out", "lane-iter.err"]) visitFile(path.join(v.out_dir, name), owner, depth);
    for (const field of CONTAINERS) {
      const x = v[field];
      if (x && typeof x === "object") {
        if (!Array.isArray(x) && ["lanes", "snapshots", "cycle_diffs"].includes(field)) for (const row of Object.values(x)) walk(row, owner, depth + 1);
        else walk(x, owner, depth + 1);
      }
    }
  };
  walk(value, baseDir || root);
  if (nodes > 10000) found.set("limit", { status: "limit", reason: "evidence node budget exceeded" });
  return [...found.values()];
}

// This queue is persisted in the same tracker write as the mutation it describes.
export function prepareCapture(state) {
  if (!state.experiment) return;
  const snapshot = structuredClone(state);
  delete snapshot.capture_pending; delete snapshot.capture_status;
  (state.capture_pending ??= []).push({ id: crypto.randomUUID(), captured_at: new Date().toISOString(), state: snapshot });
  state.capture_status = { status: "pending", pending: state.capture_pending.length };
}

export function drainCapture(state) {
  if (!state.experiment) return;
  try {
    while (state.capture_pending?.length) {
      const receipt = state.capture_pending[0];
      captureExperiment(receipt.state, receipt);
      state.capture_pending.shift();
    }
    for (const event of state.capture_events ?? []) exclusive(path.join(state.experiment.root, "observations", `capture-failure-${event.id}.json`), json({ schema_version: 1, id: event.id, recorded_at: event.recorded_at, run_id: state.run_id, kind: "checkpoint", source: "harness", data: { capture_failure: true, ...event }, artifacts: [] }));
    state.capture_status = { status: "ok", pending: 0 };
  } catch (e) {
    (state.capture_events ??= []).push({ id: crypto.randomUUID(), recorded_at: new Date().toISOString(), revision: state.revision, error: e.message });
    state.capture_status = { status: "degraded", pending: state.capture_pending.length, error: e.message, recovery: "retry_experiment_capture" };
  }
  return state.capture_status;
}

export function captureExperiment(state, receipt = null) {
  if (!state.experiment) return;
  const started = performance.now();
  const { root } = state.experiment;
  const destination = receipt && path.join(root, "runs", state.run_id, `${state.revision ?? 0}-${receipt.id}.json`);
  if (destination && fs.existsSync(destination)) { JSON.parse(fs.readFileSync(destination, "utf8")); return; }
  const evidence = artifacts(root, state, state.base_dir);
  const code = [];
  if (state.kind === "implement" && state.status === "closed") {
    const repos = state.repos ?? { repo: { path: state.repo, base_sha: state.base_sha, integration_branch: state.integration_branch } };
    for (const [repo, r] of Object.entries(repos)) {
      const row = { repo, base_sha: r.base_sha, head_sha: null };
      code.push(row);
      try {
        row.head_sha = execFileSync("git", ["-C", r.path, "rev-parse", "--verify", `refs/heads/${r.integration_branch}`], { encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"] }).trim();
        const diff = execFileSync("git", ["-C", r.path, "diff", "--binary", "--no-ext-diff", "--no-textconv", r.base_sha, row.head_sha, "--"], { timeout: 30000, maxBuffer: 25 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
        row.sha256 = hash(diff); row.blob = `blobs/${row.sha256}`; row.status = "captured";
        exclusive(path.join(root, row.blob), diff);
      } catch (e) {
        if (e.storageFailure) throw e;
        row.status = "unavailable"; row.reason = e.code ?? "git_failed";
      }
    }
  }
  const record = { schema_version: 1, captured_at: receipt?.captured_at ?? new Date().toISOString(), runtime: { capture_schema: 2, review_contract: state.review_contract_version ?? 0, protocol: "2024-11-05", server: state.server_version ?? null, node: process.version, platform: process.platform, arch: process.arch, source_hashes: getSourceHashes() }, state,
    artifacts: evidence, code, evidence_capture_ms: performance.now() - started };
  const content = json(record);
  // Same revision can legitimately be captured more than once at creation; never overwrite evidence.
  exclusive(destination ?? path.join(root, "runs", state.run_id, `${state.revision ?? 0}-${hash(content)}.json`), content);
}

// PD-9: the basis rule shared by decisions and evaluation findings. Throws on a record that breaks it, else returns.
export function validateBasis(record) {
  const basis = record?.basis;
  if (basis === "observed") {
    const e = record.evidence;
    if (e === undefined || e === null) throw new Error("observed basis needs evidence");
    const isObject = typeof e === "object" && !Array.isArray(e);
    const command = isObject && text(e.command) && Number.isInteger(e.exit_code);
    const artifact = isObject && typeof e.artifact_sha256 === "string" && /^[0-9a-fA-F]{64}$/.test(e.artifact_sha256);
    if (!command && !artifact) throw new Error("observed evidence needs command and integer exit_code, or a 64-hex artifact_sha256");
  } else if (basis === "judgment") {
    const j = record.judge;
    if (j === undefined || j === null) throw new Error("judgment basis needs judge");
    if (typeof j !== "object" || Array.isArray(j) || !["model", "human"].includes(j.kind) || !text(j.id)) throw new Error("judge needs kind model or human and a non-empty id");
    if (j.model !== undefined && !text(j.model)) throw new Error("judge.model must be a non-empty string when present");
  } else throw new Error("basis must be observed or judgment");
}

// PD-10. Nothing is recorded when this throws.
function validateDecision(data, source) {
  if (!text(data.type)) throw new Error("decision needs type");
  if (!text(data.rationale)) throw new Error("decision needs rationale");
  if (!Array.isArray(data.evidence_ids) || data.evidence_ids.some((v) => !text(v))) throw new Error("decision needs evidence_ids");
  if (data.alternatives_rejected !== undefined && !Array.isArray(data.alternatives_rejected)) throw new Error("alternatives_rejected must be an array");
  const by = data.decided_by;
  if (!by || typeof by !== "object" || Array.isArray(by)) throw new Error("decision needs decided_by");
  if (!["operator", "model", "harness"].includes(by.kind) || !text(by.id)) throw new Error("decided_by needs kind operator, model or harness and a non-empty id");
  if (by.kind === "operator" && source !== "operator") throw new Error("operator decision must come from source operator");
  validateBasis(data);
  for (const k of ["task_id", "attempt_id"]) if (data[k] !== undefined && !text(data[k])) throw new Error(`${k} must be a non-empty string when present`);
}

export function validateEvaluatorQualification(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("evaluator_qualification data must be a JSON object");
  if (!text(data.qualification_id)) throw new Error("evaluator_qualification needs qualification_id");
  if (typeof data.protocol_sha256 !== "string" || !HEX64.test(data.protocol_sha256)) throw new Error("evaluator_qualification protocol_sha256 must be 64 hexadecimal characters");
  if (!Array.isArray(data.controls)) throw new Error("evaluator_qualification needs controls array");
  const seen = new Set();
  for (const control of data.controls) {
    if (!control || typeof control !== "object" || Array.isArray(control)) throw new Error("qualification control must be an object");
    if (!QUALIFICATION_CONTROLS.includes(control.kind)) throw new Error(`unknown qualification control kind: ${control.kind}`);
    if (seen.has(control.kind)) throw new Error(`duplicate qualification control kind: ${control.kind}`);
    seen.add(control.kind);
    if (control.observed !== "pass" && control.observed !== "fail") throw new Error(`qualification control ${control.kind} observed must be pass or fail`);
  }
  const missing = QUALIFICATION_CONTROLS.filter((k) => !seen.has(k));
  if (missing.length) throw new Error(`evaluator_qualification missing required controls: ${missing.join(", ")}`);
}

export function validateCorpusExposure(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("corpus_exposure data must be a JSON object");
  for (const field of ["corpus_digest", "candidate_digest", "protocol_digest"]) {
    if (typeof data[field] !== "string" || !HEX64.test(data[field])) throw new Error(`corpus_exposure ${field} must be 64 hexadecimal characters`);
  }
  if (!EXPOSURE_PURPOSES.includes(data.purpose)) throw new Error(`corpus_exposure purpose must be one of ${EXPOSURE_PURPOSES.join(", ")}`);
  if (!text(data.evaluation_id)) throw new Error("corpus_exposure needs evaluation_id");
  if (typeof data.exposed_to_optimizer !== "boolean") throw new Error("corpus_exposure exposed_to_optimizer must be a boolean");
}

function readArchiveManifest(root) {
  if (typeof root !== "string" || !root) throw new Error("archive manifest unreadable");
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8")); }
  catch { throw new Error("archive manifest unreadable"); }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) || manifest.schema_version !== 1) throw new Error("archive manifest unreadable");
  if (!["study_id", "episode_id", "task_id", "arm"].every((k) => id(manifest[k]))) throw new Error("archive manifest unreadable");
  if (!["hypothesis", "primary_metric", "evaluation_protocol", "assignment_method"].every((k) => text(manifest[k]))) throw new Error("archive manifest unreadable");
  if (!manifest.workflow || typeof manifest.workflow !== "object" || Array.isArray(manifest.workflow)) throw new Error("archive manifest unreadable");
  return manifest;
}

// Everything recordObservation checks that does not need the archive. The CLI calls it before enrolling, so a refusal writes nothing.
export function validateObservation(observation) {
  if (!observation || typeof observation !== "object" || Array.isArray(observation)) throw new Error("observation must be a JSON object");
  const { kind, source, data, evidence_files = [] } = observation;
  if (!OBSERVATIONS.includes(kind)) throw new Error(`kind must be one of ${OBSERVATIONS.join(", ")}`);
  if (!["operator", "external", "harness"].includes(source)) throw new Error("source must be operator, external or harness");
  if (!data || typeof data !== "object" || Array.isArray(data) || !Object.keys(data).length) throw new Error("non-empty observation data is required");
  if (!Array.isArray(evidence_files) || evidence_files.some((f) => typeof f !== "string" || !path.isAbsolute(f))) throw new Error("evidence_files must be absolute paths");
  if (kind === "decision") validateDecision(data, source);
  if (kind === "evaluator_qualification") validateEvaluatorQualification(data);
  if (kind === "corpus_exposure") validateCorpusExposure(data);
}

export function recordObservation(experiment, observation, options = {}) {
  if (!experiment) throw new Error("run is not enrolled in an experiment");
  validateObservation(observation);
  const { kind, source, data, run_id = null, evidence_files = [] } = observation;
  if (kind === "evaluator_qualification" || kind === "corpus_exposure") {
    const manifest = readArchiveManifest(experiment.root);
    if (kind === "evaluator_qualification") {
      if (typeof manifest.protocol_sha256 !== "string" || !HEX64.test(manifest.protocol_sha256)
        || manifest.protocol_sha256.toLowerCase() !== data.protocol_sha256.toLowerCase()) {
        throw new Error("evaluator_qualification protocol_sha256 does not match archive manifest");
      }
    }
  }
  const event = { schema_version: 1, id: crypto.randomUUID(), recorded_at: new Date().toISOString(), run_id, kind, source, data,
    artifacts: artifacts(experiment.root, evidence_files.map((evidence_file) => ({ evidence_file })), experiment.root) };
  if (kind === "corpus_exposure") {
    const archiveRoot = path.resolve(options?.archiveRoot ?? path.dirname(path.dirname(path.resolve(experiment.root))));
    exclusive(path.join(archiveRoot, ".corpus-exposures", `${event.id}.json`), json(event));
  }
  exclusive(path.join(experiment.root, "observations", `${event.id}.json`), json(event));
  return event;
}

export function exportExperiment(root) {
  const diagnostics = [];
  const read = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { diagnostics.push({ path: file, status: "corrupt_or_missing", reason: e.message }); return null; } };
  const manifest = read(path.join(root, "manifest.json"));
  const runsDir = path.join(root, "runs");
  const validSnapshot = (snapshot) => {
    if (snapshot?.state?.run_id && Array.isArray(snapshot.artifacts)) return true;
    if (snapshot) diagnostics.push({ status: "invalid_snapshot", reason: "snapshot state/artifacts missing" });
    return false;
  };
  // Each run directory and the observations directory are read on their own: one unreadable input is a diagnostic and blanks only what depends on it.
  const guarded = (file, load, fallback) => { try { return load(); } catch (e) { diagnostics.push({ path: file, status: "unreadable", reason: e.message }); return fallback; } };
  const histories = guarded(runsDir, () => fs.existsSync(runsDir) ? fs.readdirSync(runsDir).sort() : [], []).map((id) => guarded(path.join(runsDir, id), () =>
    fs.readdirSync(path.join(runsDir, id)).filter((f) => f.endsWith(".json")).map((f) => read(path.join(runsDir, id, f))).filter(validSnapshot).sort((a,b) => a.state.revision - b.state.revision || String(a.captured_at ?? "").localeCompare(String(b.captured_at ?? ""))), []));
  const runs = histories.filter((h) => h.length).map((h) => h.at(-1).state);
  const obsDir = path.join(root, "observations");
  const observations = guarded(obsDir, () => fs.existsSync(obsDir) ? fs.readdirSync(obsDir).filter((f) => f.endsWith(".json")).map((f) => read(path.join(obsDir, f))).filter((o) => o !== null && typeof o === "object").sort((a,b) => String(a.recorded_at ?? "").localeCompare(String(b.recorded_at ?? ""))) : [], []);
  const calls = new Map();
  const blobStatus = new Map();
  const archiveBlob = (a) => {
    if (!a || blobStatus.get(a.blob) === false) return null;
    try {
      if (!/^[0-9a-f]{64}$/.test(a.sha256 ?? "") || a.blob !== `blobs/${a.sha256}`) throw new Error("invalid blob reference");
      const file = path.join(root, a.blob);
      if (fs.statSync(file).size > 25 * 1024 * 1024) throw new Error("oversized archived blob");
      const data = fs.readFileSync(file);
      if (!blobStatus.has(a.blob) && hash(data) !== a.sha256) throw new Error("blob checksum mismatch");
      blobStatus.set(a.blob, true); return data;
    } catch (e) {
      blobStatus.set(a.blob, false); diagnostics.push({ path: a.path, blob: a.blob, status: "corrupt_or_missing_blob", reason: e.message }); return null;
    }
  };
  const metadataOf = (snapshot, file) => {
    const a = snapshot.artifacts.find((a) => a.path === file && a.status === "captured");
    if (!a) return { model: null, usage: null, reported_cost_usd: null };
    const data = archiveBlob(a);
    if (!data) return {};
    const lines = data.toString().split("\n");
    const effort = lines[0].match(/\beffort=(\S+)/)?.[1] ?? null;
    const model = lines[0].match(/\bmodel=(\S+)/)?.[1];
    let telemetry = null;
    for (const line of lines) if (line.startsWith("SPEC_FLOW_TELEMETRY ")) {
      try { telemetry = JSON.parse(line.slice("SPEC_FLOW_TELEMETRY ".length)); } catch {}
    }
    return { effort, model: model && model !== "default" ? model : null, usage: telemetry?.usage ?? null, reported_cost_usd: telemetry?.reported_cost_usd ?? null, provider_telemetry: telemetry };
  };
  const add = (snapshot, lane, role, kind, r, task = r) => {
    const s = snapshot.state;
    const file = task?.prompt_file ?? r.output_file ?? task?.output_file;
    if (!file) return; // sitting out/abandonment without dispatch is not a paid call
    const start = task?.assigned_at ?? null, end = r.returned_at ?? r.recorded_at ?? null;
    const call = { attempt_id: task?.attempt_id ?? null, run_id: s.run_id, lane, role, kind, cycle: r.cycle ?? null, assigned_at: start, returned_at: end,
      elapsed_sec: r.executor_started_at && r.executor_finished_at ? (Date.parse(r.executor_finished_at) - Date.parse(r.executor_started_at))/1000 : start && end ? (Date.parse(end) - Date.parse(start))/1000 : null,
      exit_code: r.exit_code ?? null, ...metadataOf(snapshot, task?.err_file),
      ...(task?.execution ? { launch_configuration: task.execution } : {}), result: r };
    // Assignment identity survives prompt reuse and later snapshots with missing logs.
    const key = `${s.run_id}:${lane}:${kind}:${task?.attempt_id ?? start ?? file}`;
    const previous = calls.get(key);
    // A completed receipt is immutable. A later snapshot can lack logs/results after cleanup,
    // or point at files reused by a retry, without erasing the finished attempt.
    if (previous?.returned_at) return;
    if (previous) for (const field of ["model", "effort", "usage", "reported_cost_usd", "provider_telemetry"])
      if (call[field] == null && previous[field] != null) call[field] = previous[field];
    calls.set(key, call);
  };
  for (const history of histories) for (const snapshot of history) {
    const s = snapshot.state;
    if (!Array.isArray(s.lanes)) for (const [lane, l] of Object.entries(s.lanes ?? {})) {
      if (l.task) add(snapshot, lane, l.role, "review", { cycle: s.cycle }, l.task);
      for (const t of l.aux_tasks ?? []) add(snapshot, lane, l.role, t.kind, { cycle: s.cycle }, t);
      for (const r of l.results ?? []) add(snapshot, lane, l.role, "review", r, r.task);
      for (const r of l.aux_results ?? []) add(snapshot, lane, l.role, r.kind, r);
    }
    else for (const l of s.lanes) {
      if (l.attest) add(snapshot, l.id, "attester", l.attest.kind ?? "final", l.attest);
      for (const h of l.history ?? []) if (h.review_assignment) add(snapshot, l.id, "attester", h.review_assignment.kind ?? "final", h.review_assignment);
      const execution = l.attempts?.findLast((a) => a.attempt_id === l.attempt_id)?.execution;
      const resultFile = l.out_dir && path.join(l.out_dir, "result.json");
      const resultArtifact = snapshot.artifacts.find((a) => a.path === resultFile && a.status === "captured");
      if (!resultArtifact && l.out_dir && l.assigned_at) add(snapshot, l.id, "executor", l.phase ?? "green", {
        attempt_id: l.attempt_id, ...(execution ? { execution } : {}), iter: l.current_iter, prompt_file: l.prompt_file, output_file: resultFile,
        assigned_at: l.assigned_at, err_file: path.join(l.out_dir, "executor.err"),
        status: l.status === "running" ? "assigned" : "interrupted",
      });
      if (resultArtifact) {
        let r;
        try { const data = archiveBlob(resultArtifact); if (!data) continue; r = JSON.parse(data); }
        catch { diagnostics.push({ run_id: s.run_id, path: resultFile, status: "invalid_result_json" }); continue; }
        add(snapshot, l.id, "executor", r.phase ?? "green", {
          ...r, attempt_id: l.attempt_id, ...(execution ? { execution } : {}), output_file: resultFile, assigned_at: l.assigned_at ?? r.executor_started_at ?? r.started_at,
          returned_at: r.executor_finished_at ?? r.finished_at ?? null, exit_code: r.executor_exit ?? null,
          err_file: path.join(l.out_dir, "executor.err"),
        });
      }
    }
  }
  for (const h of histories) for (const snapshot of h) for (const a of [...(snapshot.artifacts ?? []), ...(snapshot.code ?? [])]) {
    if (a.status !== "captured" || a.diagnostic) diagnostics.push({ run_id: snapshot.state.run_id, ...a });
    if (a.status === "captured" && !blobStatus.has(a.blob)) archiveBlob(a);
  }
  return { schema_version: 2, exported_at: new Date().toISOString(), manifest, runs, calls: [...calls.values()], observations, histories, diagnostics,
    limitations: ["review/attester elapsed_sec measures assignment to recorded return, including orchestration delay; executor timing measures the runner's child process", "model is read from archived companion headers; unresolved models and usage remain null; attach measured usage observations", "checks, baselines, gates and resolutions are retained in run state and artifact blobs", "completion, adopted findings and absent escaped-defect reports are not independent quality measurements"] };
}
