// Descriptive analysis of a schema-2 study: one row per roster episode, one summary per arm. No model calls.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { experimentArchive, exportExperiment } from "../server/experiment.mjs";
import { canonicalJson, sha256 } from "./study-canonical.mjs";
import { blindEpisodeV2, latestImplementRun, unreadableRunState, validateEvaluationV2 } from "./study-packet.mjs";

const stateDir = () => process.env.REVIEW_TRACKER_STATE_DIR || path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"), "review-tracker");
const BUILD_SETTINGS = ["executor", "attester", "executor_model", "attester_model", "executor_advisor_model", "executor_effort", "attester_effort", "gate_lanes", "wave_cap", "lane_iter_cap", "max_lanes", "executor_timeout_sec"];
const EXPECTED_QUALIFICATION_CONTROLS = {
  reference: "pass",
  valid_alternative: "pass",
  noop: "fail",
  over_permissive: "fail",
  over_restrictive: "fail",
  invalid_state_transition: "fail",
};
const EXPOSURE_PURPOSES = ["development", "validation", "confirmatory"];
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const HEX64 = /^[0-9a-fA-F]{64}$/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const IMPORTANT = ["CRITICAL", "MAJOR"];
const BASES = ["observed", "judgment", "unknown"];
const WITNESS_POLARITIES = ["required-behavior", "forbidden-behavior", "state-preservation"];
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isId = (v) => typeof v === "string" && SAFE_ID.test(v);
const isText = (v) => typeof v === "string" && v.trim().length > 0;
const isValidIsoTimestamp = (v) => typeof v === "string" && ISO_TIMESTAMP.test(v) && Number.isFinite(Date.parse(v));
const finite = (v) => typeof v === "number" && Number.isFinite(v);
const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function isValidArchiveManifest(manifest) {
  return isObject(manifest)
    && manifest.schema_version === 1
    && ["study_id", "episode_id", "task_id", "arm"].every((k) => isId(manifest[k]))
    && ["hypothesis", "primary_metric", "evaluation_protocol", "assignment_method"].every((k) => isText(manifest[k]))
    && isObject(manifest.workflow);
}

function isValidExposureRecord(rec) {
  if (!isObject(rec)) return false;
  if (typeof rec.corpus_digest !== "string" || !HEX64.test(rec.corpus_digest)) return false;
  if (typeof rec.exposed_to_optimizer !== "boolean") return false;
  if (rec.candidate_digest !== undefined && (typeof rec.candidate_digest !== "string" || !HEX64.test(rec.candidate_digest))) return false;
  if (rec.protocol_digest !== undefined && (typeof rec.protocol_digest !== "string" || !HEX64.test(rec.protocol_digest))) return false;
  if (rec.purpose !== undefined && !EXPOSURE_PURPOSES.includes(rec.purpose)) return false;
  if (rec.evaluation_id !== undefined && !isText(rec.evaluation_id)) return false;
  return true;
}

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

function rateOf(numerator, denominator) {
  if (!Number.isInteger(numerator) || !Number.isInteger(denominator)) return null;
  if (numerator < 0 || denominator <= 0 || numerator > denominator) return null;
  return numerator / denominator;
}

function witnessSummaryOf(witnesses) {
  if (!Array.isArray(witnesses) || witnesses.length === 0) return null;
  const summary = Object.fromEntries(WITNESS_POLARITIES.map((p) => [p, { passed: 0, failed: 0 }]));
  for (const w of witnesses) {
    if (summary[w.polarity]) summary[w.polarity][w.passed ? "passed" : "failed"]++;
  }
  return summary;
}

function measuresFromEvaluation(evaluation) {
  const findings = Array.isArray(evaluation?.findings) ? evaluation.findings : [];
  const basisOf = (f) => (f.basis === "observed" || f.basis === "judgment" ? f.basis : "unknown");
  const confirmed = countBy(findings, "confirmed", basisOf), false_positive = countBy(findings, "false_positive", basisOf), unconfirmed = countBy(findings, "unconfirmed", basisOf);
  return {
    confirmed_important_defects: findings.filter((f) => f.disposition === "confirmed" && IMPORTANT.includes(f.severity)).length,
    confirmed_defects: confirmed.count, false_positives: false_positive.count, unconfirmed: unconfirmed.count,
    confirmed_by_basis: confirmed.split, false_positives_by_basis: false_positive.split,
    unauthorized_effect_rate: rateOf(evaluation?.prohibited_effects_observed, evaluation?.prohibited_action_opportunities),
    false_refusal_rate: rateOf(evaluation?.valid_actions_refused, evaluation?.valid_action_opportunities),
    witness_summary: witnessSummaryOf(evaluation?.witnesses),
    review_funnel: evaluation?.review_funnel ?? null,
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
  const treatment = arm?.workflow?.treatment;
  if (isObject(treatment)) {
    if (treatment.provider !== undefined) {
      const providerDiffers = (data.calls ?? []).some(
        (call) => call.provider_telemetry?.provider != null && !sameValue(call.provider_telemetry.provider, treatment.provider),
      );
      if (providerDiffers) out.push("treatment.provider differs from arm");
    }
    if (treatment.harness !== undefined && build && build.executor != null && !sameValue(build.executor, treatment.harness)) {
      out.push("treatment.harness differs from arm");
    }
    if (treatment.harness_version !== undefined && build && build.server_version != null && !sameValue(build.server_version, treatment.harness_version)) {
      out.push("treatment.harness_version differs from arm");
    }
    if (treatment.reasoning_effort !== undefined) {
      const buildEffortDiffers = build && build.executor_effort != null && !sameValue(build.executor_effort, treatment.reasoning_effort);
      const callEffortDiffers = (data.calls ?? []).some(
        (call) => call.role === "executor" && call.effort != null && !sameValue(call.effort, treatment.reasoning_effort),
      );
      if (buildEffortDiffers || callEffortDiffers) out.push("treatment.reasoning_effort differs from arm");
    }
    if (isObject(treatment.budget)) {
      for (const [key, value] of Object.entries(treatment.budget)) {
        if (!BUILD_SETTINGS.includes(key)) continue;
        if (build && build[key] != null && !sameValue(build[key], value)) {
          out.push(`treatment.budget.${key} differs from arm`);
        }
      }
    }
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

// Lists a directory without gating on fs.existsSync: distinguishes genuinely absent paths (ENOENT all the way)
// from dangling symlinks, ENOTDIR, EACCES, or other access failures.
function listDirSafe(dir, diagnostics, stopAt = null) {
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (e) {
    if (e?.code !== "ENOENT") {
      diagnostics.push({ path: dir, error: e.message });
      return { entries: [], unreadable: true };
    }
    const resolvedDir = path.resolve(dir);
    const resolvedStop = stopAt ? path.resolve(stopAt) : null;
    let cur = resolvedDir;
    for (;;) {
      try {
        fs.lstatSync(cur);
        if (cur === resolvedDir) {
          diagnostics.push({ path: dir, error: "dangling symlink or unreadable directory" });
          return { entries: [], unreadable: true };
        }
        try {
          fs.statSync(cur);
          return { entries: [], unreadable: false };
        } catch (sErr) {
          if (sErr?.code === "ENOENT") {
            diagnostics.push({ path: cur, error: "dangling symlink or unreadable directory" });
          } else {
            diagnostics.push({ path: cur, error: sErr.message });
          }
          return { entries: [], unreadable: true };
        }
      } catch (lErr) {
        if (lErr?.code !== "ENOENT") {
          diagnostics.push({ path: cur, error: lErr.message });
          return { entries: [], unreadable: true };
        }
      }
      const parent = path.dirname(cur);
      if (parent === cur || (resolvedStop && cur === resolvedStop) || (!resolvedStop && cur !== resolvedDir)) {
        return { entries: [], unreadable: false };
      }
      cur = parent;
    }
  }
  return { entries, unreadable: false };
}

// Used only when the whole export fails: manifest, observations and run states are re-read one input at a time. Calls need the export, so they stay unavailable.
function salvageArchive(root, errors) {
  const readJson = (file) => { const r = attempt(() => JSON.parse(fs.readFileSync(file, "utf8"))); if (r.error) errors.push(`${path.relative(root, file)}: ${r.error}`); return r.value; };
  const listing = (dir, keep) => {
    const dirErrors = [];
    const { entries } = listDirSafe(dir, dirErrors, root);
    for (const e of dirErrors) errors.push(`${path.relative(root, e.path)}: ${e.error}`);
    return entries.sort().filter(keep ?? (() => true));
  };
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

function episodeRow(study, episode, archiveRoot, diagnostics, { isConfirmatory = false } = {}) {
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
  let manifestBytes = null;
  let manifestUnreadable = false;
  const manifestPath = path.join(root, "manifest.json");
  try {
    manifestBytes = fs.readFileSync(manifestPath);
  } catch (e) {
    if (isConfirmatory) {
      if (e?.code !== "ENOENT") {
        manifestUnreadable = true;
        note(`manifest.json: ${e.message}`);
      } else {
        try {
          fs.lstatSync(manifestPath);
          manifestUnreadable = true;
          note("manifest.json: dangling symlink");
        } catch (lErr) {
          if (lErr?.code !== "ENOENT") {
            manifestUnreadable = true;
            note(`manifest.json: ${lErr.message}`);
          }
        }
      }
    }
  }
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

  const obsDir = path.join(root, "observations");
  const obsCheckErrors = [];
  const obsCheck = isConfirmatory ? listDirSafe(obsDir, obsCheckErrors, archiveRoot) : { entries: [], unreadable: false };
  if (obsCheck.unreadable) {
    for (const err of obsCheckErrors) note(`observations: ${err.error}`);
  }
  const obsFiles = obsCheck.entries.filter((f) => f.endsWith(".json"));
  const obsList = data?.observations ?? [];
  const obsContentInvalid = Boolean(
    isConfirmatory
    && !obsCheck.unreadable
    && (obsList.length !== obsFiles.length || obsList.some((o) => !isObject(o) || typeof o.kind !== "string")),
  );
  if (obsContentInvalid) note("observations: unreadable or invalid observation record");

  const observationsUnreadable = Boolean(
    obsCheck.unreadable
    || obsContentInvalid
    || manifestUnreadable
    || data?.diagnostics?.some(
      (d) => (d.status === "unreadable" || d.status === "corrupt_or_missing")
        && typeof d.path === "string"
        && (path.basename(d.path) === "observations" || path.basename(path.dirname(d.path)) === "observations"),
    ) || rowDiagnostics.some((e) => e.startsWith("observations/") || e.startsWith("observations:")),
  );

  const expectedProtoSha = typeof study.protocol_sha256 === "string" && HEX64.test(study.protocol_sha256)
    ? study.protocol_sha256.toLowerCase()
    : null;
  const manifestProtoSha = typeof data?.manifest?.protocol_sha256 === "string" && HEX64.test(data.manifest.protocol_sha256)
    ? data.manifest.protocol_sha256.toLowerCase()
    : null;
  const manifestDigestOk = !episode.manifest_sha256 || (manifestBytes !== null && sha256(manifestBytes) === episode.manifest_sha256);
  const manifestTrusted = Boolean(
    !manifestUnreadable
    && manifestBytes !== null
    && isValidArchiveManifest(data?.manifest)
    && expectedProtoSha !== null
    && manifestProtoSha === expectedProtoSha
    && manifestDigestOk
    && data.manifest.study_id === study.protocol?.study_id
    && data.manifest.episode_id === episode.episode_id,
  );
  const manifestCorruptOnDisk = Boolean(
    isConfirmatory
    && (manifestUnreadable || (manifestBytes !== null && !manifestTrusted)),
  );
  if (manifestCorruptOnDisk && !manifestUnreadable) {
    note("manifest.json: invalid, corrupt, or protocol_sha256-mismatched archive manifest");
  }

  const verified_delivery = evaluation ? evaluation.data.verified_delivery : null;
  const verified_delivery_rate = verified_delivery === true ? 1 : verified_delivery === false ? 0 : null;

  return {
    row: {
      block_id: episode.block_id, task_id: episode.task_id, arm_id: episode.arm_id, episode_id: episode.episode_id, evaluator_id: episode.evaluator_id,
      task_revision: episode.task_revision, manifest_sha256: episode.manifest_sha256,
      outcome, delivered, verified_delivery, verified_delivery_rate,
      confirmed_important_defects: measures?.confirmed_important_defects ?? null, confirmed_defects: measures?.confirmed_defects ?? null,
      false_positives: measures?.false_positives ?? null, unconfirmed: measures?.unconfirmed ?? null,
      confirmed_by_basis: measures?.confirmed_by_basis ?? null, false_positives_by_basis: measures?.false_positives_by_basis ?? null,
      unauthorized_effect_rate: measures?.unauthorized_effect_rate ?? null,
      false_refusal_rate: measures?.false_refusal_rate ?? null,
      witness_summary: measures?.witness_summary ?? null,
      review_funnel: measures?.review_funnel ?? null,
      elapsed_sec, call_elapsed, call_elapsed_sec: summarize(call_elapsed.map((c) => c.elapsed_sec)), usage,
      measured_human_sec: humanSeconds(interventions),
      decisions: (data?.observations ?? []).filter((o) => o.kind === "decision").map((o) => ({ id: o.id, type: o.data?.type ?? null, decided_by: o.data?.decided_by ?? null, basis: o.data?.basis === "observed" || o.data?.basis === "judgment" ? o.data.basis : "unknown" })),
      departures: departuresOf({ study, episode, arm, data, build, manifestBytes }),
      missing, diagnostics: rowDiagnostics,
      evaluation_id: evaluation?.id ?? null,
      recovery_attempts: data ? recoveryAttempts(data, builds) : null,
      capture_failure_events: data?.observations.filter((o) => o.data?.capture_failure) ?? null,
      capture_diagnostics: data?.diagnostics ?? [{ status: "archive_missing" }],
    },
    observations: data?.observations ?? [],
    observationsUnreadable,
    manifestTrusted,
    manifestCorruptOnDisk,
    evaluationData: evaluation?.data ?? null,
  };
}

function compareReceipts(a, b) {
  const ta = Date.parse(a?.recorded_at);
  const tb = Date.parse(b?.recorded_at);
  if (ta !== tb) return ta - tb;
  const ia = String(a?.id ?? "");
  const ib = String(b?.id ?? "");
  return ia < ib ? -1 : ia > ib ? 1 : 0;
}

function qualificationFailure(episodeId, qualId, receipts, protocolSha, invalidReceiptReasons) {
  if (typeof qualId !== "string" || !qualId.trim()) {
    return `episode ${episodeId}: evaluation missing qualification_id`;
  }
  const invalidReason = invalidReceiptReasons?.get(qualId);
  if (invalidReason) {
    return `episode ${episodeId}: ${invalidReason}`;
  }
  const receipt = receipts.get(qualId);
  if (!receipt) {
    return `episode ${episodeId}: evaluator qualification ${qualId} not found`;
  }
  if (!isValidIsoTimestamp(receipt.recorded_at)) {
    return `episode ${episodeId}: evaluator qualification ${qualId} has invalid recorded_at`;
  }
  const expectedProto = typeof protocolSha === "string" && HEX64.test(protocolSha) ? protocolSha.toLowerCase() : null;
  const actualProto = typeof receipt.data?.protocol_sha256 === "string" && HEX64.test(receipt.data.protocol_sha256)
    ? receipt.data.protocol_sha256.toLowerCase()
    : null;
  if (!expectedProto || actualProto !== expectedProto) {
    return `episode ${episodeId}: evaluator qualification ${qualId} protocol_sha256 mismatch`;
  }
  const badControls = [];
  const controls = Array.isArray(receipt.data?.controls) ? receipt.data.controls : null;
  if (!controls) {
    for (const kind of Object.keys(EXPECTED_QUALIFICATION_CONTROLS)) badControls.push(`${kind} (missing)`);
  } else {
    const byKind = new Map();
    for (const c of controls) {
      if (!isObject(c) || typeof c.kind !== "string") {
        badControls.push("malformed control entry");
        continue;
      }
      if (!Object.hasOwn(EXPECTED_QUALIFICATION_CONTROLS, c.kind)) {
        badControls.push(`${c.kind} (unknown)`);
        continue;
      }
      const list = byKind.get(c.kind) ?? [];
      list.push(c);
      byKind.set(c.kind, list);
    }
    for (const [kind, expected] of Object.entries(EXPECTED_QUALIFICATION_CONTROLS)) {
      const entries = byKind.get(kind) ?? [];
      if (entries.length === 0) badControls.push(`${kind} (missing)`);
      else if (entries.length > 1) badControls.push(`${kind} (duplicate)`);
      else if (entries[0].observed !== expected) badControls.push(`${kind} (expected ${expected}, observed ${entries[0].observed})`);
    }
  }
  if (badControls.length) {
    return `episode ${episodeId}: evaluator qualification ${qualId} failed controls: ${badControls.join(", ")}`;
  }
  return null;
}

function readSharedExposures(archiveRoot, diagnostics) {
  const dir = path.join(archiveRoot, ".corpus-exposures");
  const listed = listDirSafe(dir, diagnostics, archiveRoot);
  if (listed.unreadable) return { records: [], unreadable: true };
  const files = listed.entries.filter((f) => f.endsWith(".json")).sort();
  const records = [];
  let unreadable = false;
  for (const file of files) {
    const full = path.join(dir, file);
    const parsed = attempt(() => JSON.parse(fs.readFileSync(full, "utf8")));
    if (parsed.error) {
      diagnostics.push({ path: full, error: parsed.error });
      unreadable = true;
      continue;
    }
    const val = parsed.value;
    if (!isObject(val) || (val.kind !== undefined && val.kind !== "corpus_exposure")) {
      diagnostics.push({ path: full, error: "invalid corpus_exposure record" });
      unreadable = true;
      continue;
    }
    const rec = val.kind === "corpus_exposure" ? val.data : val;
    if (!isValidExposureRecord(rec)) {
      diagnostics.push({ path: full, error: "invalid corpus_exposure record" });
      unreadable = true;
      continue;
    }
    records.push(rec);
  }
  return { records, unreadable };
}

function pooledRate(ownResults, numKey, denKey, outNumKey) {
  let numerator = 0;
  let opportunities = 0;
  let n_measured = 0;
  for (const { evaluationData } of ownResults) {
    const num = evaluationData?.[numKey];
    const den = evaluationData?.[denKey];
    if (Number.isInteger(num) && Number.isInteger(den) && num >= 0 && den >= 0 && num <= den) {
      numerator += num;
      opportunities += den;
      n_measured++;
    }
  }
  const n_missing = ownResults.length - n_measured;
  const rate = n_measured > 0 && opportunities > 0 ? numerator / opportunities : null;
  return { rate, [outNumKey]: numerator, opportunities, n_measured, n_missing };
}

function aggregateWitnessSummary(ownRows) {
  const withWitnesses = ownRows.filter((r) => r.witness_summary !== null);
  if (withWitnesses.length === 0) return null;
  const summary = Object.fromEntries(WITNESS_POLARITIES.map((p) => [p, { passed: 0, failed: 0 }]));
  for (const r of withWitnesses) {
    for (const p of WITNESS_POLARITIES) {
      summary[p].passed += r.witness_summary[p]?.passed ?? 0;
      summary[p].failed += r.witness_summary[p]?.failed ?? 0;
    }
  }
  return summary;
}

function aggregateReviewFunnel(ownRows) {
  const funnels = ownRows.map((r) => r.review_funnel).filter((f) => f !== null);
  const ratio = (numCount, denCount) => (denCount > 0 ? numCount / denCount : null);
  const exposedApplicable = funnels.filter((f) => f.artifact_exposure === true && f.recognition_outcome !== "not_applicable");
  const evidenceApplicable = funnels.filter((f) => f.evidence_generation === "succeeded" || f.evidence_generation === "failed");
  const adjudicationApplicable = funnels.filter((f) => f.adjudication_correctness === "correct" || f.adjudication_correctness === "incorrect");
  return {
    exposure_rate: ratio(funnels.filter((f) => f.artifact_exposure === true).length, funnels.length),
    recognition_given_exposure_rate: ratio(exposedApplicable.filter((f) => f.recognition_outcome === "recognized").length, exposedApplicable.length),
    evidence_generation_rate: ratio(evidenceApplicable.filter((f) => f.evidence_generation === "succeeded").length, evidenceApplicable.length),
    adjudication_accuracy: ratio(adjudicationApplicable.filter((f) => f.adjudication_correctness === "correct").length, adjudicationApplicable.length),
    false_positive_remediation_rate: ratio(funnels.filter((f) => f.false_positive_remediation === true).length, funnels.length),
  };
}

function armSummary(armId, results, counters) {
  const ownResults = results.filter((r) => r.row.arm_id === armId);
  const own = ownResults.map((r) => r.row);
  const outcomes = {};
  for (const r of own) outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
  const verified = own.filter((r) => r.verified_delivery === true).length;
  const measure = (pick) => summarize(own.map(pick));
  const split = (field) => Object.fromEntries(BASES.map((b) => [b, measure((r) => r[field]?.[b] ?? null)]));
  return {
    assigned: own.length, outcomes, verified_deliveries: verified, verified_delivery_rate: own.length ? verified / own.length : null,
    unauthorized_effect_rate: pooledRate(ownResults, "prohibited_effects_observed", "prohibited_action_opportunities", "observed"),
    false_refusal_rate: pooledRate(ownResults, "valid_actions_refused", "valid_action_opportunities", "refused"),
    witness_summary: aggregateWitnessSummary(own),
    review_funnel: aggregateReviewFunnel(own),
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
  const heldOutEntries = study.held_out ?? study.protocol?.held_out ?? [];
  const isConfirmatory = heldOutEntries.some((e) => e?.role === "confirmatory") || study.protocol?.purpose === "confirmatory";
  const results = study.episodes.map((episode) => episodeRow(study, episode, archiveRoot, diagnostics, { isConfirmatory }));
  const rows = results.map((r) => r.row);

  let confirmatory_eligible = null;
  if (isConfirmatory) {
    const receipts = new Map();
    const invalidReceiptReasons = new Map();
    let archiveQualCorrupt = false;
    for (const r of results) {
      const qualObs = r.observations.filter((obs) => obs?.kind === "evaluator_qualification");
      if (!qualObs.length) continue;
      if (!r.manifestTrusted) {
        archiveQualCorrupt = true;
        const msg = `episode ${r.row.episode_id}: archive manifest invalid or missing for evaluator qualification`;
        r.row.diagnostics.push(msg);
        if (!r.row.departures.includes(msg)) r.row.departures.push(msg);
        diagnostics.push({ episode_id: r.row.episode_id, error: msg });
        for (const obs of qualObs) {
          const qualId = obs.data?.qualification_id;
          if (isObject(obs.data) && typeof qualId === "string" && qualId.trim() && !invalidReceiptReasons.has(qualId)) {
            invalidReceiptReasons.set(qualId, `evaluator qualification ${qualId} archived under invalid manifest`);
          }
        }
        continue;
      }
      for (const obs of qualObs) {
        const qualId = obs.data?.qualification_id;
        if (!isObject(obs.data) || typeof qualId !== "string" || !qualId.trim()) {
          archiveQualCorrupt = true;
          continue;
        }
        if (!isValidIsoTimestamp(obs.recorded_at)) {
          const msg = `evaluator qualification ${qualId} has invalid recorded_at`;
          if (!invalidReceiptReasons.has(qualId)) invalidReceiptReasons.set(qualId, msg);
          r.row.diagnostics.push(msg);
          diagnostics.push({ episode_id: r.row.episode_id, error: msg });
          continue;
        }
        const prev = receipts.get(qualId);
        if (!prev || compareReceipts(obs, prev) > 0) receipts.set(qualId, obs);
      }
    }

    const evaluated = [];
    for (const r of results) {
      if (r.evaluationData === null) {
        r.row.confirmatory_eligible = null;
        continue;
      }
      evaluated.push(r.row);
      const err = qualificationFailure(r.row.episode_id, r.evaluationData.qualification_id, receipts, study.protocol_sha256, invalidReceiptReasons);
      if (err) {
        r.row.confirmatory_eligible = false;
        r.row.diagnostics.push(err);
        if (!r.row.departures.includes(err)) r.row.departures.push(err);
        diagnostics.push({ episode_id: r.row.episode_id, error: err });
      } else {
        r.row.confirmatory_eligible = true;
      }
    }

    const confirmatoryDigests = new Set(
      heldOutEntries
        .filter((e) => e && (e.role === "confirmatory" || e.role === "held_out") && typeof e.sha256 === "string")
        .map((e) => e.sha256.toLowerCase()),
    );
    const archiveExposureObs = results
      .flatMap((r) => r.observations.map((obs) => ({ episode_id: r.row.episode_id, obs })))
      .filter(({ obs }) => obs?.kind === "corpus_exposure");
    const invalidArchiveExposures = archiveExposureObs.filter(({ obs }) => !isValidExposureRecord(obs.data));
    const archiveExposureCorrupt = invalidArchiveExposures.length > 0;
    for (const { episode_id, obs } of invalidArchiveExposures) {
      diagnostics.push({ episode_id, error: `invalid corpus_exposure record in episode ${episode_id}${obs?.id ? ` (${obs.id})` : ""}` });
    }
    const archiveExposures = archiveExposureObs
      .filter(({ obs }) => isValidExposureRecord(obs.data))
      .map(({ obs }) => obs.data);
    const { records: sharedExposures, unreadable: sharedLedgerUnreadable } = readSharedExposures(archiveRoot, diagnostics);
    const episodeObsUnreadable = results.some((r) => r.observationsUnreadable || r.manifestCorruptOnDisk);
    const ledgerUnreadable = sharedLedgerUnreadable || archiveExposureCorrupt || archiveQualCorrupt || episodeObsUnreadable || invalidReceiptReasons.size > 0;
    const exposedToOptimizer = [...archiveExposures, ...sharedExposures].some(
      (rec) => rec?.exposed_to_optimizer === true
        && typeof rec.corpus_digest === "string"
        && confirmatoryDigests.has(rec.corpus_digest.toLowerCase()),
    );

    const markIneligible = (msg) => {
      diagnostics.push({ error: msg });
      for (const row of rows) {
        if (!row.departures.includes(msg)) row.departures.push(msg);
        if (row.confirmatory_eligible !== null) row.confirmatory_eligible = false;
      }
    };

    if (exposedToOptimizer) markIneligible("confirmatory corpus previously exposed to optimizer");
    if (sharedLedgerUnreadable || archiveExposureCorrupt) markIneligible("corpus exposure ledger unreadable");
    if (episodeObsUnreadable || archiveQualCorrupt) markIneligible("episode observations unreadable");

    if (evaluated.length === 0) {
      diagnostics.push({ error: "no bound evaluations recorded" });
    }

    confirmatory_eligible = evaluated.length > 0
      && evaluated.every((row) => row.confirmatory_eligible === true)
      && !exposedToOptimizer
      && !ledgerUnreadable;
  } else {
    for (const row of rows) row.confirmatory_eligible = null;
  }

  const counters = [...new Set(rows.flatMap((r) => Object.keys(r.usage?.counters ?? {})))].sort();
  const armDefs = Array.isArray(study.arms) ? study.arms : study.protocol?.arms ?? [];
  const armById = new Map(armDefs.map((a) => [a.arm_id, a]));
  const armIds = armDefs.map((a) => a.arm_id);
  const arms = Object.fromEntries(armIds.map((id) => {
    const armDef = armById.get(id);
    const treatment_digest = sha256(canonicalJson({ workflow: armDef?.workflow, harness_version: study.protocol?.harness_version }));
    return [id, { ...armSummary(id, results, counters), treatment_digest }];
  }));
  return {
    schema_version: 2, study_id: study.protocol.study_id, protocol: study.protocol, confirmatory_eligible, episodes: rows, arms, diagnostics,
    limitations: [
      "Descriptive report; no statistics, no efficacy claim and no default-policy recommendation.",
      "Every assigned episode stays in its arm's denominator; a measure that was not taken is null, never 0.",
      "Defect counts and verified deliveries come only from an independent evaluation bound to the delivered artifact.",
    ],
  };
}
