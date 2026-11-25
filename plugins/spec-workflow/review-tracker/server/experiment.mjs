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
const OBSERVATIONS = ["checkpoint", "intervention", "deviation", "evaluation", "delivery", "escaped_defect"];
const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const sources = ["../../.claude-plugin/plugin.json", "../bin/study.mjs", "../../skills/spec-ralph/SKILL.md", "../../skills/spec-ralplan/SKILL.md", "../../skills/spec-flow/SKILL.md", "../companions/claude/2.1.0/scripts/claude-companion.mjs", "../companions/codex/2.1.0/scripts/codex-companion.mjs", "../companions/muse/0.3.0/scripts/muse-companion.mjs", "../companions/grok/0.3.0/scripts/grok-companion.mjs", "review-tracker.mjs", "impl.mjs", "prompts.mjs", "gate-model.mjs", "experiment.mjs", "../bin/lane-iter.mjs", "../bin/wave-merge.mjs", "../bin/check-delta.mjs"];
// Tests may copy only the server. Missing files are explicit rather than hashing an incomplete tree as complete.
const sourceHashes = Object.fromEntries(sources.map((file) => [file, fs.existsSync(path.join(moduleDir, file)) ? hash(fs.readFileSync(path.join(moduleDir, file))) : null]));

function exclusive(file, content) {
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

export function enrollExperiment(manifestPath, stateDir, { existingOnly = false, dryRun = false } = {}) {
  if (manifestPath === undefined) return null;
  if (typeof manifestPath !== "string" || !path.isAbsolute(manifestPath)) throw new Error("experiment_manifest must be an absolute path");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.schema_version !== 1) throw new Error("experiment schema_version must be 1");
  for (const k of ["study_id", "episode_id", "task_id", "arm"]) if (!id(manifest[k])) throw new Error(`experiment ${k} must be a safe identifier (1..100 characters)`);
  for (const k of ["hypothesis", "primary_metric", "evaluation_protocol", "assignment_method"]) if (!text(manifest[k])) throw new Error(`experiment ${k} is required`);
  if (!manifest.workflow || typeof manifest.workflow !== "object" || Array.isArray(manifest.workflow)) throw new Error("experiment workflow settings are required");
  // Freeze before the first run. A restart cannot silently relabel an arm or revise its protocol.
  const root = path.join(stateDir, "experiments", manifest.study_id, manifest.episode_id);
  const content = json(manifest);
  const frozen = path.join(root, "manifest.json");
  if (existingOnly && !fs.existsSync(frozen)) throw new Error("experiment archive does not exist in this state directory");
  if (dryRun) {
    if (fs.existsSync(frozen) && fs.readFileSync(frozen, "utf8") !== content)
      throw new Error("experiment manifest differs from the frozen archive");
  } else exclusive(frozen, content);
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
  const record = { schema_version: 1, captured_at: receipt?.captured_at ?? new Date().toISOString(), runtime: { capture_schema: 2, review_contract: state.review_contract_version ?? 0, protocol: "2024-11-05", server: state.server_version ?? null, node: process.version, platform: process.platform, arch: process.arch, source_hashes: sourceHashes }, state,
    artifacts: evidence, code, evidence_capture_ms: performance.now() - started };
  const content = json(record);
  // Same revision can legitimately be captured more than once at creation; never overwrite evidence.
  exclusive(destination ?? path.join(root, "runs", state.run_id, `${state.revision ?? 0}-${hash(content)}.json`), content);
}

export function recordObservation(experiment, { kind, source, data, run_id = null, evidence_files = [] }) {
  if (!experiment) throw new Error("run is not enrolled in an experiment");
  if (!OBSERVATIONS.includes(kind)) throw new Error(`kind must be one of ${OBSERVATIONS.join(", ")}`);
  if (!["operator", "external", "harness"].includes(source)) throw new Error("source must be operator, external or harness");
  if (!data || typeof data !== "object" || Array.isArray(data) || !Object.keys(data).length) throw new Error("non-empty observation data is required");
  if (!Array.isArray(evidence_files) || evidence_files.some((f) => typeof f !== "string" || !path.isAbsolute(f))) throw new Error("evidence_files must be absolute paths");
  const event = { schema_version: 1, id: crypto.randomUUID(), recorded_at: new Date().toISOString(), run_id, kind, source, data,
    artifacts: artifacts(experiment.root, evidence_files.map((evidence_file) => ({ evidence_file })), experiment.root) };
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
  const histories = fs.existsSync(runsDir) ? fs.readdirSync(runsDir).sort().map((id) => fs.readdirSync(path.join(runsDir, id)).filter((f) => f.endsWith(".json")).map((f) => read(path.join(runsDir, id, f))).filter(validSnapshot).sort((a,b) => a.state.revision - b.state.revision || a.captured_at.localeCompare(b.captured_at))) : [];
  const runs = histories.filter((h) => h.length).map((h) => h.at(-1).state);
  const obsDir = path.join(root, "observations");
  const observations = fs.existsSync(obsDir) ? fs.readdirSync(obsDir).filter((f) => f.endsWith(".json")).map((f) => read(path.join(obsDir, f))).filter(Boolean).sort((a,b) => a.recorded_at.localeCompare(b.recorded_at)) : [];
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
      exit_code: r.exit_code ?? null, ...metadataOf(snapshot, task?.err_file), result: r };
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
      const resultFile = l.out_dir && path.join(l.out_dir, "result.json");
      const resultArtifact = snapshot.artifacts.find((a) => a.path === resultFile && a.status === "captured");
      if (!resultArtifact && l.out_dir && l.assigned_at) add(snapshot, l.id, "executor", l.phase ?? "green", {
        attempt_id: l.attempt_id, iter: l.current_iter, prompt_file: l.prompt_file, output_file: resultFile,
        assigned_at: l.assigned_at, err_file: path.join(l.out_dir, "executor.err"),
        status: l.status === "running" ? "assigned" : "interrupted",
      });
      if (resultArtifact) {
        let r;
        try { const data = archiveBlob(resultArtifact); if (!data) continue; r = JSON.parse(data); }
        catch { diagnostics.push({ run_id: s.run_id, path: resultFile, status: "invalid_result_json" }); continue; }
        add(snapshot, l.id, "executor", r.phase ?? "green", {
          ...r, attempt_id: l.attempt_id, output_file: resultFile, assigned_at: l.assigned_at ?? r.executor_started_at ?? r.started_at,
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
