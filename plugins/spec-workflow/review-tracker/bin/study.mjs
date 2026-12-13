#!/usr/bin/env node
// Preregistered feasibility studies. No model calls or publication.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { enrollExperiment, exportExperiment, recordObservation } from "../server/experiment.mjs";
import { canonicalJson } from "./study-canonical.mjs";
import { assignStudyV2 } from "./study-roster.mjs";
import { checkCandidate } from "./study-candidate.mjs";
import { blindEpisodeV2, unreadableRunState, validateEvaluationV2 } from "./study-packet.mjs";
import { analyzeStudyV2 } from "./study-analyze.mjs";
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const write = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2) + "\n", { flag: "wx", mode: 0o600 });
const stateDir = () => process.env.REVIEW_TRACKER_STATE_DIR || path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"), "review-tracker");
const need = (value, field) => { if (!value) throw new Error(`${field} is required`); };

export function assignStudy(protocol, tasks, directory) {
  for (const field of ["study_id", "hypothesis", "primary_metric", "evaluation_protocol", "evaluation_window_days", "missing_measurement_policy", "harness_version", "workflow"]) need(protocol[field], field);
  if (!Number.isFinite(protocol.evaluation_window_days) || protocol.evaluation_window_days <= 0) throw new Error("evaluation_window_days must be positive");
  if (!Array.isArray(tasks) || !tasks.length) throw new Error("matched tasks required");
  const pairs = new Map();
  for (const task of tasks) {
    for (const field of ["task_id", "pair_id", "base_sha"]) need(task[field], field);
    const pair = pairs.get(task.pair_id) ?? []; pair.push(task); pairs.set(task.pair_id, pair);
  }
  if ([...pairs.values()].some((p) => p.length !== 2)) throw new Error("each matched pair must have exactly two assigned episodes");
  fs.mkdirSync(directory, { recursive: true });
  const study = { schema_version: 1, assigned_at: new Date().toISOString(), protocol, episodes: [] };
  // Freeze the complete assignment roster before creating enrollment archives: partial setup is visible.
  for (const [pair_id, pair] of pairs) {
    const arms = crypto.randomInt(2) ? ["standard", "reduced"] : ["reduced", "standard"];
    for (const [i, task] of pair.entries()) study.episodes.push({ ...task, pair_id, arm: arms[i], episode_id: crypto.randomUUID(), evaluator_id: crypto.randomUUID() });
  }
  write(path.join(directory, "study.json"), study);
  for (const episode of study.episodes) {
    const manifest = { ...protocol, ...episode, schema_version: 1, assignment_method: "randomized within preregistered matched pairs", workflow: { ...protocol.workflow, review_policy: episode.arm } };
    const file = path.join(directory, `${episode.episode_id}.experiment.json`); write(file, manifest); enrollExperiment(file, stateDir());
  }
  return study;
}

export function blindEpisode(archive) {
  const data = exportExperiment(archive);
  if (!data.manifest) throw new Error("missing archived manifest");
  const build = data.runs.filter((r) => r.kind === "implement").at(-1);
  const snapshot = data.histories.flat().filter((h) => h.state.run_id === build?.run_id && h.state.status === "closed").at(-1);
  return { schema_version: 1, evaluator_id: data.manifest.evaluator_id, task_id: data.manifest.task_id, base_sha: data.manifest.base_sha, evaluation_protocol: data.manifest.evaluation_protocol,
    delivered: build?.outcome === "complete", final_revisions: (snapshot?.code ?? []).map((c) => ({ repo: c.repo, base_sha: c.base_sha, head_sha: c.head_sha, status: c.status })),
    patches: (snapshot?.code ?? []).map((c) => ({ repo: c.repo, patch: c.status === "captured" ? fs.readFileSync(path.join(archive, c.blob), "utf8") : null })),
    missing: !snapshot ? ["final artifact missing"] : [] };
}

export function validateEvaluation(packet, evaluation) {
  if (evaluation.schema_version !== 1 || evaluation.evaluator_id !== packet.evaluator_id || evaluation.protocol !== packet.evaluation_protocol) throw new Error("evaluation identity/protocol differs from blinded packet");
  if (!Number.isInteger(evaluation.important_defects) || evaluation.important_defects < 0 || typeof evaluation.verified_delivery !== "boolean") throw new Error("evaluation needs important_defects and verified_delivery");
  if (evaluation.verified_delivery && !packet.delivered) throw new Error("a missing delivery cannot be verified");
  if (JSON.stringify(evaluation.final_revisions) !== JSON.stringify(packet.final_revisions)) throw new Error("evaluation revision is stale");
  if (typeof evaluation.evidence !== "string" || !evaluation.evidence.trim()) throw new Error("independent evaluation evidence required");
  return evaluation;
}

export function analyzeStudy(study, archiveRoot = path.join(stateDir(), "experiments")) {
  const diagnostics = [], episodes = [];
  const deadline = Date.parse(study.assigned_at) + study.protocol.evaluation_window_days * 86400000;
  for (const episode of study.episodes) {
    const root = path.join(archiveRoot, study.protocol.study_id, episode.episode_id);
    let data;
    try { data = exportExperiment(root); } catch (e) { diagnostics.push({ episode_id: episode.episode_id, error: e.message }); }
    const builds = data?.runs.filter((r) => r.kind === "implement") ?? [];
    const build = builds.at(-1);
    const evaluations = data?.observations.filter((o) => o.kind === "evaluation" && o.source === "external" && o.data.protocol === study.protocol.evaluation_protocol && o.data.evaluator_id === episode.evaluator_id && Date.parse(o.recorded_at) <= deadline) ?? [];
    let evaluation = evaluations.at(-1);
    if (evaluation) {
      try { validateEvaluation(blindEpisode(root), evaluation.data); }
      catch (e) { diagnostics.push({ episode_id: episode.episode_id, error: e.message }); evaluation = null; }
    }
    const defects = evaluation?.data.important_defects;
    if (evaluation && (!Number.isInteger(defects) || defects < 0)) diagnostics.push({ episode_id: episode.episode_id, error: "important_defects must be a nonnegative integer" });
    const actual = build ? { settings: Object.fromEntries(["executor", "executor_model", "executor_effort", "attester", "attester_effort", "gate_lanes", "wave_cap", "lane_iter_cap", "max_lanes", "executor_timeout_sec"].map((key) => [key, build[key] ?? null])), source_hashes: data.histories.find((h) => h[0]?.state.run_id === build.run_id)?.[0]?.runtime.source_hashes ?? null, review_policy: build.review_policy ?? "standard", server_version: build.server_version } : null;
    const departures = [];
    if (actual && actual.review_policy !== episode.arm) departures.push("review policy differs from assignment");
    if (actual && actual.server_version !== study.protocol.harness_version) departures.push("harness differs from frozen version");
    for (const [key, value] of Object.entries(study.protocol.workflow)) if (actual && key in actual.settings && JSON.stringify(actual.settings[key]) !== JSON.stringify(value)) departures.push(`${key} differs from protocol`);
    if (actual && study.protocol.harness_source_hashes && JSON.stringify(actual.source_hashes) !== JSON.stringify(study.protocol.harness_source_hashes)) departures.push("harness source differs from frozen version");
    const usage = (data?.calls ?? []).map((c) => c.usage);
    const interventions = data?.observations.filter((o) => o.kind === "intervention") ?? [];
    const starts = (data?.runs ?? []).map((r) => Date.parse(r.created_at)).filter(Number.isFinite);
    const ended = Date.parse(build?.closed_at);
    const elapsed_sec = starts.length && Number.isFinite(ended) ? (ended - Math.min(...starts)) / 1000 : null;
    const measuredHuman = interventions.map((o) => o.data.duration_sec);
    const measured_human_sec = measuredHuman.length && measuredHuman.every((n) => Number.isFinite(n) && n >= 0) ? measuredHuman.reduce((a, b) => a + b, 0) : null;
    const dispatchGroups = new Map();
    for (const c of data?.calls ?? []) {
      const key = `${c.run_id}:${c.lane}:${c.kind}:${c.role === "executor" ? c.result.iter ?? "unknown" : c.cycle}`;
      const group = dispatchGroups.get(key) ?? { role: c.role, count: 0 }; group.count++; dispatchGroups.set(key, group);
    }
    const recovery_attempts = {
      verification: builds.reduce((n, b) => n + (b.waves ?? []).reduce((k, w) => k + (w.verification_attempts?.length ?? 0), 0), 0),
      remote_resolutions: builds.reduce((n, b) => n + (b.remote_incidents ?? []).filter((r) => r.resolution).length, 0),
      executor_redispatch: [...dispatchGroups.values()].filter((g) => g.role === "executor").reduce((n, g) => n + Math.max(0, g.count - 1), 0),
      review_redispatch: [...dispatchGroups.values()].filter((g) => g.role !== "executor").reduce((n, g) => n + Math.max(0, g.count - 1), 0),
      scope: "observed harness recoveries; external interventions require observations",
    };
    episodes.push({ ...episode, delivered: build?.outcome === "complete", verified_delivery: evaluation?.data.verified_delivery ?? null, outcome: build?.outcome ?? "missing", actual, departures,
      important_defects: Number.isInteger(defects) && defects >= 0 ? defects : null,
      // v1 evaluations only count important defects, so their basis is unknown (PD-8).
      confirmed_by_basis: Number.isInteger(defects) && defects >= 0 ? { observed: 0, judgment: 0, unknown: defects } : null,
      missing: [!build && "build", !evaluation && "independent evaluation", usage.some((u) => u == null) && "provider usage", !usage.length && "call measurements"].filter(Boolean),
      calls: data?.calls ?? null, elapsed_sec, elapsed_censored: elapsed_sec === null, measured_human_sec, interventions, provider_usage_missing_calls: usage.filter((u) => u == null).length,
      recovery_attempts,
      capture_failure_events: data?.observations.filter((o) => o.data.capture_failure) ?? null,
      capture_diagnostics: data?.diagnostics ?? [{ status: "archive_missing" }], evaluation: evaluation ?? null });
  }
  const arms = Object.fromEntries(["standard", "reduced"].map((arm) => {
    const rows = episodes.filter((r) => r.arm === arm);
    return [arm, { assigned: rows.length, verified_deliveries: rows.filter((r) => r.verified_delivery === true).length, verified_delivery_rate: rows.length ? rows.filter((r) => r.verified_delivery === true).length / rows.length : null,
      evaluated: rows.filter((r) => r.important_defects !== null).length, important_defects_observed: rows.reduce((n, r) => n + (r.important_defects ?? 0), 0), missing_evaluations: rows.filter((r) => r.important_defects === null).length, delivery_verification_missing: rows.filter((r) => r.verified_delivery === null).length, elapsed_sec_observed: rows.map((r) => r.elapsed_sec).filter((n) => n !== null), measured_human_sec_observed: rows.map((r) => r.measured_human_sec).filter((n) => n !== null),
      capture_failures: rows.filter((r) => r.capture_diagnostics.some((d) => ["archive_missing", "corrupt_or_missing", "corrupt_or_missing_blob"].includes(d.status)) || r.capture_failure_events?.length).length }];
  }));
  return { schema_version: 1, study_id: study.protocol.study_id, protocol: study.protocol, episodes, arms, diagnostics, limitations: ["Feasibility/descriptive report; no efficacy claim or default-policy recommendation.", "All assigned episodes remain in delivery denominators; missing defects remain unknown.", "Independent evaluator must remain blind to arm, prompts and workflow history; share only blind output."] };
}

const USAGE = "Usage: study.mjs assign <protocol.json> <tasks.json> <directory> | blind <archive> [study.json] | evaluate <packet.json> <evaluation.json> <archive> [study.json] | qualify <qualification.json> <archive> | expose <exposure.json> <archive> [archives-root] | analyze <study.json> [archives-root] | check-candidate <study.json> <episode_id> <repo>";
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const idOk = (v) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(v);
const textOk = (v) => typeof v === "string" && v.trim().length > 0;

// The archive's frozen manifest, read directly. Null when it is missing, not JSON or not a manifest enrollExperiment would accept.
function archiveManifest(archive) {
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(archive, "manifest.json"), "utf8")); } catch { return null; }
  if (!isObject(manifest) || manifest.schema_version !== 1) return null;
  if (!["study_id", "episode_id", "task_id", "arm"].every((k) => idOk(manifest[k]))) return null;
  if (!["hypothesis", "primary_metric", "evaluation_protocol", "assignment_method"].every((k) => textOk(manifest[k]))) return null;
  if (!isObject(manifest.workflow)) return null;
  return manifest;
}

function blindCommand(archive, studyFile) {
  let manifest = null;
  try { manifest = JSON.parse(fs.readFileSync(path.join(archive, "manifest.json"), "utf8")); } catch {}
  if (manifest?.roster_sha256 === undefined) return blindEpisode(archive);
  if (!studyFile) throw new Error("a v2 archive needs its study.json");
  return blindEpisodeV2(archive, read(studyFile));
}

function evaluateCommand(packetFile, evaluationFile, archive, studyFile) {
  const manifest = archiveManifest(archive);
  if (!manifest) throw new Error("archive manifest unreadable");
  if (manifest.roster_sha256 === undefined) return recordObservation({ root: archive }, { kind: "evaluation", source: "external", data: validateEvaluation(read(packetFile), read(evaluationFile)), evidence_files: [path.resolve(evaluationFile)] });
  if (!studyFile) throw new Error("a v2 archive needs its study.json");
  const packet = read(packetFile), evaluation = read(evaluationFile);
  if (packet?.schema_version !== 2 || evaluation?.schema_version !== 2) throw new Error("a v2 archive needs a schema 2 evaluation");
  // A run state or snapshot that cannot be read may be the delivered build: refuse rather than bind to an older one.
  const unreadable = unreadableRunState(archive);
  if (unreadable.length) throw new Error(`delivered artifact cannot be identified (run state unreadable: ${unreadable.join(", ")})`);
  // The packet is rebuilt from the archive: the submitted one is only compared with it, never trusted.
  const rebuilt = blindEpisodeV2(archive, read(studyFile));
  if (canonicalJson(packet) !== canonicalJson(rebuilt)) throw new Error("packet does not match the archive: rebuild it with blind");
  return recordObservation({ root: archive }, { kind: "evaluation", source: "external", data: validateEvaluationV2(rebuilt, evaluation), evidence_files: [path.resolve(evaluationFile)] });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, file, second, third, fourth] = process.argv.slice(2);
    let result = null;
    if (command === "assign") {
      const protocol = read(file);
      result = Array.isArray(protocol.arms) ? assignStudyV2(protocol, read(second), path.resolve(third)) : assignStudy(protocol, read(second), path.resolve(third));
    } else if (command === "blind" && file) result = blindCommand(path.resolve(file), second);
    else if (command === "evaluate" && file && second && third) result = evaluateCommand(file, second, path.resolve(third), fourth);
    else if (command === "qualify" && file && second) {
      result = recordObservation(
        { root: path.resolve(second) },
        { kind: "evaluator_qualification", source: "external", data: read(file), evidence_files: [path.resolve(file)] },
      );
    } else if (command === "expose" && file && second) {
      result = recordObservation(
        { root: path.resolve(second) },
        { kind: "corpus_exposure", source: "harness", data: read(file), evidence_files: [path.resolve(file)] },
        third ? { archiveRoot: path.resolve(third) } : undefined,
      );
    } else if (command === "analyze" && file) { const study = read(file); result = study.schema_version === 2 ? analyzeStudyV2(study, second) : analyzeStudy(study, second); }
    else if (command === "check-candidate" && file && second && third) {
      result = checkCandidate(read(file), path.dirname(path.resolve(file)), second, path.resolve(third));
      if (!result.ok) process.exitCode = 1;
    }
    if (!result) throw new Error(USAGE);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (e) { process.stderr.write(e.message + "\n"); process.exitCode = 1; }
}
