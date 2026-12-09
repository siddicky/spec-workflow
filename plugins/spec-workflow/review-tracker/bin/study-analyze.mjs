// Descriptive analysis of a schema-2 study: one row per roster episode, one summary per arm. No model calls.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { experimentArchive, exportExperiment } from "../server/experiment.mjs";
import { sha256 } from "./study-canonical.mjs";
import { blindEpisodeV2, latestImplementRun, unreadableRunState, validateEvaluationV2 } from "./study-packet.mjs";

const stateDir = () => process.env.REVIEW_TRACKER_STATE_DIR || path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"), "review-tracker");
const BUILD_SETTINGS = ["executor", "attester", "executor_model", "attester_model", "executor_advisor_model", "executor_effort", "attester_effort", "gate_lanes", "wave_cap", "lane_iter_cap", "max_lanes", "executor_timeout_sec"];
const IMPORTANT = ["CRITICAL", "MAJOR"];
const BASES = ["observed", "judgment", "unknown"];
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const finite = (v) => typeof v === "number" && Number.isFinite(v);
const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// {sum, n_measured, n_missing}: a missing value is counted as missing, never summed as 0.
function summarize(values) {
  const measured = values.filter(finite);
  return { sum: measured.length ? measured.reduce((a, b) => a + b, 0) : null, n_measured: measured.length, n_missing: values.length - measured.length };
}

const countBy = (findings, disposition, basisOf) => {
  const rows = findings.filter((f) => f.disposition === disposition);
  const split = { observed: 0, judgment: 0, unknown: 0 };
  for (const f of rows) split[basisOf(f)]++;
  return { count: rows.length, split };
};

function measuresFromEvaluation(evaluation) {
  const findings = Array.isArray(evaluation?.findings) ? evaluation.findings : [];
  const basisOf = (f) => (f.basis === "observed" || f.basis === "judgment" ? f.basis : "unknown");
  const confirmed = countBy(findings, "confirmed", basisOf), false_positive = countBy(findings, "false_positive", basisOf), unconfirmed = countBy(findings, "unconfirmed", basisOf);
  return {
    confirmed_important_defects: findings.filter((f) => f.disposition === "confirmed" && IMPORTANT.includes(f.severity)).length,
    confirmed_defects: confirmed.count, false_positives: false_positive.count, unconfirmed: unconfirmed.count,
    confirmed_by_basis: confirmed.split, false_positives_by_basis: false_positive.split,
  };
}

// Sums every numeric field per counter name; a list-valued usage (Codex) is summed over its records.
function usageOf(calls) {
  const counters = {};
  let withUsage = 0;
  for (const call of calls) {
    if (call.usage == null) continue;
    withUsage++;
    for (const record of Array.isArray(call.usage) ? call.usage : [call.usage]) {
      if (!isObject(record)) continue;
      for (const [name, value] of Object.entries(record)) if (finite(value)) counters[name] = (counters[name] ?? 0) + value;
    }
  }
  return withUsage ? { counters, calls_with_usage: withUsage, calls_missing_usage: calls.length - withUsage } : null;
}

// PD-11: the sum of duration_sec (or active_minutes * 60) over interventions; null when none is recorded or any has neither.
function humanSeconds(interventions) {
  if (!interventions.length) return null;
  let total = 0;
  for (const o of interventions) {
    const d = o.data?.duration_sec, m = o.data?.active_minutes;
    if (finite(d) && d >= 0) total += d;
    else if (finite(m) && m >= 0) total += m * 60;
    else return null;
  }
  return total;
}

function recoveryAttempts(data, builds) {
  const groups = new Map();
  for (const c of data.calls) {
    const key = `${c.run_id}:${c.lane}:${c.kind}:${c.role === "executor" ? c.result?.iter ?? "unknown" : c.cycle}`;
    const group = groups.get(key) ?? { role: c.role, count: 0 }; group.count++; groups.set(key, group);
  }
  const redispatch = (executor) => [...groups.values()].filter((g) => (g.role === "executor") === executor).reduce((n, g) => n + Math.max(0, g.count - 1), 0);
  return {
    verification: builds.reduce((n, b) => n + (b.waves ?? []).reduce((k, w) => k + (w.verification_attempts?.length ?? 0), 0), 0),
    remote_resolutions: builds.reduce((n, b) => n + (b.remote_incidents ?? []).filter((r) => r.resolution).length, 0),
    executor_redispatch: data.callsUnavailable ? null : redispatch(true), review_redispatch: data.callsUnavailable ? null : redispatch(false),
    scope: "observed harness recoveries; external interventions require observations",
  };
}

// The departures of one episode from its arm and from the frozen protocol.
function departuresOf({ study, episode, arm, data, build, manifestBytes }) {
  const out = [];
  // The manifest check hashes raw bytes: it needs neither a parsed manifest nor any run state.
  if (manifestBytes && sha256(manifestBytes) !== episode.manifest_sha256) out.push("manifest differs from roster");
  if (!data) return [...new Set(out)];
  if (build) {
    if (build.server_version !== study.protocol.harness_version) out.push("harness differs from frozen version");
    const sourceHashes = data.histories.find((h) => h[0]?.state.run_id === build.run_id)?.[0]?.runtime?.source_hashes ?? null;
    if (study.protocol.harness_source_hashes && !sameValue(sourceHashes, study.protocol.harness_source_hashes)) out.push("harness source differs from frozen version");
  }
  const settings = { ...(arm?.workflow?.models ?? {}), ...(arm?.workflow?.budgets ?? {}) };
  for (const [key, value] of Object.entries(settings)) {
    if (BUILD_SETTINGS.includes(key)) {
      const role = key === "executor_model" || key === "executor_effort" ? "executor"
        : key === "attester_model" || key === "attester_effort" ? "attester" : null;
      const field = key.endsWith("_effort") ? "effort" : "model";
      const changedCall = role !== null && data.calls.some((call) => call.role === role
        && call[field] != null && !sameValue(call[field], value));
      if ((build && !sameValue(build[key], value)) || changedCall) out.push(`${key} differs from arm`);
      continue;
    }
    const lane = /^lanes\.(.+)\.(model|effort)$/.exec(key);
    if (!lane) continue;
    const differs = data.runs.some((run) => run.kind !== "implement" && isObject(run.lanes) && isObject(run.lanes[lane[1]]) && !sameValue(run.lanes[lane[1]][lane[2]], value));
    if (differs) out.push(`${key} differs from arm`);
  }
  const exposed = data.histories.flat().some((snapshot) => isObject(snapshot.state?.experiment) && ["arm", "study_id"].some((k) => Object.hasOwn(snapshot.state.experiment, k)));
  if (exposed) out.push("enrollment record exposes arm");
  const legacyEnrollment = data.histories.flat().some(({ state }) => {
    const root = state.experiment?.root;
    return typeof root === "string" && path.basename(path.dirname(root)) === study.protocol.study_id;
  });
  if (legacyEnrollment) out.push("enrollment archive path exposes study id");
  return [...new Set(out)];
}

function outcomeOf(data, build) {
  if (!data?.manifest) return "archive_missing";
  if (build) return build.status === "closed" ? build.outcome ?? "unknown" : "in_progress";
  if (data.observations.some((o) => o.data?.episode_status === "blocked" && typeof o.data.reason === "string" && o.data.reason.trim())) return "blocked";
  return data.runs.length ? "no_build" : "not_started";
}

// Each archive input is loaded on its own: a read or parse failure is returned as an error and blanks only what depends on it.
const attempt = (load) => { try { return { value: load(), error: null }; } catch (e) { return { value: null, error: e.message }; } };

// Used only when the whole export fails: manifest, observations and run states are re-read one input at a time. Calls need the export, so they stay unavailable.
function salvageArchive(root, errors) {
  const readJson = (file) => { const r = attempt(() => JSON.parse(fs.readFileSync(file, "utf8"))); if (r.error) errors.push(`${path.relative(root, file)}: ${r.error}`); return r.value; };
  const listing = (dir, keep) => { const r = attempt(() => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [])); if (r.error) errors.push(`${path.relative(root, dir)}: ${r.error}`); return r.value.filter(keep ?? (() => true)); };
  const manifest = readJson(path.join(root, "manifest.json"));
  const histories = listing(path.join(root, "runs")).map((id) => listing(path.join(root, "runs", id), (f) => f.endsWith(".json"))
    .map((f) => readJson(path.join(root, "runs", id, f))).filter((h) => h?.state?.run_id && Array.isArray(h.artifacts))
    .sort((a, b) => a.state.revision - b.state.revision || String(a.captured_at ?? "").localeCompare(String(b.captured_at ?? ""))));
  const observations = listing(path.join(root, "observations"), (f) => f.endsWith(".json")).map((f) => readJson(path.join(root, "observations", f))).filter(isObject)
    .sort((a, b) => String(a.recorded_at ?? "").localeCompare(String(b.recorded_at ?? "")));
  return { manifest, runs: histories.filter((h) => h.length).map((h) => h.at(-1).state), calls: [], callsUnavailable: true, observations, histories, diagnostics: [] };
}

// The patches the final snapshot of the counted build carries, read from run state and blobs only: the manifest is not an input here.
function patchMissingOf(root, data, build) {
  const snapshot = build ? data.histories.flat().filter((h) => h.state.run_id === build.run_id && h.state.status === "closed").at(-1) : undefined;
  if (!snapshot) return ["final artifact missing"];
  const out = [];
  for (const c of Array.isArray(snapshot.code) ? snapshot.code : []) {
    let usable = false;
    if (c?.status === "captured") {
      const bytes = attempt(() => {
        if (!/^[0-9a-f]{64}$/.test(c.sha256 ?? "") || c.blob !== `blobs/${c.sha256}`) throw new Error("invalid blob reference");
        const read = fs.readFileSync(path.join(root, c.blob));
        if (sha256(read) !== c.sha256) throw new Error("blob checksum mismatch");
        new TextDecoder("utf-8", { fatal: true }).decode(read);
        return read;
      });
      usable = bytes.error === null;
    }
    if (!usable) out.push(`patch unavailable: ${c?.repo}`);
  }
  return out;
}

function episodeRow(study, episode, archiveRoot, diagnostics) {
  const root = experimentArchive(archiveRoot, study.protocol.study_id, episode.episode_id, { version2: true });
  const rowDiagnostics = [];
  const note = (error) => { rowDiagnostics.push(error); diagnostics.push({ episode_id: episode.episode_id, error }); };
  const exported = attempt(() => exportExperiment(root));
  let data = exported.value;
  if (exported.error) {
    note(`export: ${exported.error}`);
    const errors = [];
    data = salvageArchive(root, errors);
    for (const e of errors) note(e);
  }
  const manifestBytes = attempt(() => fs.readFileSync(path.join(root, "manifest.json"))).value;
  const arms = Array.isArray(study.arms) ? study.arms : study.protocol.arms ?? [];
  const arm = arms.find((a) => a.arm_id === episode.arm_id);
  const build = data ? latestImplementRun(data) : undefined;
  const outcome = outcomeOf(data, build);
  // Run states and observations that were readable still feed every check below, even when the manifest was not.
  const known = Boolean(data && (data.manifest || data.runs.length || data.observations.length));
  const delivered = build?.status === "closed" && build.outcome === "complete";

  // Evaluation: the last external one for this evaluator and protocol inside the window that is bound to the current packet.
  let evaluation = null;
  const windowStart = Date.parse(study.assigned_at);
  const deadline = windowStart + study.protocol.evaluation_window_days * 86400000;
  const candidates = (data?.observations ?? []).filter((o) => {
    if (o.kind !== "evaluation" || o.source !== "external") return false;
    if (o.data?.protocol !== study.protocol.evaluation_protocol || o.data?.evaluator_id !== episode.evaluator_id) return false;
    const at = Date.parse(o.recorded_at);
    return at >= windowStart && at <= deadline;
  });
  const packet = attempt(() => blindEpisodeV2(root, study));
  // A run state or snapshot that could not be read may be the delivered artifact: the build the packet rebuilds is then uncertain, so no evaluation binds to it.
  const bindingFailures = unreadableRunState(root);
  for (const chosen of [...candidates].reverse()) {
    try {
      if (bindingFailures.length) {
        throw new Error(`delivered artifact cannot be identified (run state unreadable: ${bindingFailures.join(", ")})`);
      }
      if (chosen.data.schema_version === 1) throw new Error("evaluation is schema 1: not bound to a packet");
      if (packet.error) throw new Error(packet.error);
      validateEvaluationV2(packet.value, chosen.data);
      evaluation = chosen;
      break;
    } catch (e) { note(`evaluation ${chosen.id}: ${e.message}`); }
  }
  const measures = evaluation ? measuresFromEvaluation(evaluation.data) : null;

  const calls = data?.calls ?? [];
  const call_elapsed = calls.map((c) => ({ attempt_id: c.attempt_id, lane: c.lane, role: c.role, kind: c.kind, elapsed_sec: finite(c.elapsed_sec) ? c.elapsed_sec : null }));
  const starts = (data?.runs ?? []).map((r) => Date.parse(r.created_at)).filter(Number.isFinite);
  const ended = build?.status === "closed" ? Date.parse(build.closed_at) : NaN;
  const elapsed_sec = starts.length && Number.isFinite(ended) ? (ended - Math.min(...starts)) / 1000 : null;
  const usage = usageOf(calls);
  const interventions = (data?.observations ?? []).filter((o) => o.kind === "intervention");
  const packetMissing = known ? patchMissingOf(root, data, build) : [];
  const missing = [...new Set([
    ...(episode.task_revision?.task_sha256 == null ? ["task text"] : []),
    ...(!data?.manifest ? ["archive"] : []),
    ...(known && !build ? ["build"] : []),
    ...(known && !evaluation ? ["independent evaluation"] : []),
    ...(known && calls.some((c) => c.usage == null) ? ["provider usage"] : []),
    ...(known && !calls.length ? ["call measurements"] : []),
    ...packetMissing,
  ])];
  const builds = data?.runs.filter((r) => r.kind === "implement") ?? [];

  return {
    block_id: episode.block_id, task_id: episode.task_id, arm_id: episode.arm_id, episode_id: episode.episode_id, evaluator_id: episode.evaluator_id,
    task_revision: episode.task_revision, manifest_sha256: episode.manifest_sha256,
    outcome, delivered, verified_delivery: evaluation ? evaluation.data.verified_delivery : null,
    confirmed_important_defects: measures?.confirmed_important_defects ?? null, confirmed_defects: measures?.confirmed_defects ?? null,
    false_positives: measures?.false_positives ?? null, unconfirmed: measures?.unconfirmed ?? null,
    confirmed_by_basis: measures?.confirmed_by_basis ?? null, false_positives_by_basis: measures?.false_positives_by_basis ?? null,
    elapsed_sec, call_elapsed, call_elapsed_sec: summarize(call_elapsed.map((c) => c.elapsed_sec)), usage,
    measured_human_sec: humanSeconds(interventions),
    decisions: (data?.observations ?? []).filter((o) => o.kind === "decision").map((o) => ({ id: o.id, type: o.data?.type ?? null, decided_by: o.data?.decided_by ?? null, basis: o.data?.basis === "observed" || o.data?.basis === "judgment" ? o.data.basis : "unknown" })),
    departures: departuresOf({ study, episode, arm, data, build, manifestBytes }),
    missing, diagnostics: rowDiagnostics,
    evaluation_id: evaluation?.id ?? null,
    recovery_attempts: data ? recoveryAttempts(data, builds) : null,
    capture_failure_events: data?.observations.filter((o) => o.data?.capture_failure) ?? null,
    capture_diagnostics: data?.diagnostics ?? [{ status: "archive_missing" }],
  };
}

function armSummary(armId, rows, counters) {
  const own = rows.filter((r) => r.arm_id === armId);
  const outcomes = {};
  for (const r of own) outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
  const verified = own.filter((r) => r.verified_delivery === true).length;
  const measure = (pick) => summarize(own.map(pick));
  const split = (field) => Object.fromEntries(BASES.map((b) => [b, measure((r) => r[field]?.[b] ?? null)]));
  return {
    assigned: own.length, outcomes, verified_deliveries: verified, verified_delivery_rate: own.length ? verified / own.length : null,
    confirmed_important_defects: measure((r) => r.confirmed_important_defects), confirmed_defects: measure((r) => r.confirmed_defects),
    false_positives: measure((r) => r.false_positives), unconfirmed: measure((r) => r.unconfirmed),
    confirmed_by_basis: split("confirmed_by_basis"), false_positives_by_basis: split("false_positives_by_basis"),
    elapsed_sec: measure((r) => r.elapsed_sec), call_elapsed_sec: measure((r) => r.call_elapsed_sec.sum),
    usage: Object.fromEntries(counters.map((name) => [name, measure((r) => r.usage?.counters[name] ?? null)])),
    measured_human_sec: measure((r) => r.measured_human_sec),
  };
}

export function analyzeStudyV2(study, archiveRoot = path.join(stateDir(), "experiments")) {
  const diagnostics = [];
  const rows = study.episodes.map((episode) => episodeRow(study, episode, archiveRoot, diagnostics));
  const counters = [...new Set(rows.flatMap((r) => Object.keys(r.usage?.counters ?? {})))].sort();
  const armIds = (Array.isArray(study.arms) ? study.arms : study.protocol.arms ?? []).map((a) => a.arm_id);
  const arms = Object.fromEntries(armIds.map((id) => [id, armSummary(id, rows, counters)]));
  return {
    schema_version: 2, study_id: study.protocol.study_id, protocol: study.protocol, episodes: rows, arms, diagnostics,
    limitations: [
      "Descriptive report; no statistics, no efficacy claim and no default-policy recommendation.",
      "Every assigned episode stays in its arm's denominator; a measure that was not taken is null, never 0.",
      "Defect counts and verified deliveries come only from an independent evaluation bound to the delivered artifact.",
    ],
  };
}
