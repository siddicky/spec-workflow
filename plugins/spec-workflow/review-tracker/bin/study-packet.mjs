// Blinded evaluation packet (schema 2) and the evaluation bound to it. No model calls.
import fs from "node:fs";
import path from "node:path";
import { exportExperiment, validateBasis } from "../server/experiment.mjs";
import { canonicalJson, rosterDigest, sha256 } from "./study-canonical.mjs";

const LEAK = "study metadata string";
const BOUND = "evaluation bound to a different artifact";
const NOT_BELONG = "study record does not belong to this archive";
const DISPOSITIONS = ["confirmed", "false_positive", "unconfirmed"];
const SEVERITIES = ["CRITICAL", "MAJOR", "MINOR", "NOTE"];
const WITNESS_POLARITIES = ["required-behavior", "forbidden-behavior", "state-preservation"];
const FUNNEL_RECOGNITION = ["recognized", "missed", "not_applicable"];
const FUNNEL_EVIDENCE_GEN = ["succeeded", "failed", "not_applicable"];
const FUNNEL_ADJUDICATION = ["correct", "incorrect", "not_applicable"];
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function validateCountPair(evaluation, numeratorKey, denominatorKey) {
  const num = evaluation[numeratorKey];
  const den = evaluation[denominatorKey];
  if (num === undefined && den === undefined) return;
  if (num === undefined || den === undefined) {
    throw new Error(`${numeratorKey} and ${denominatorKey} must both be provided together`);
  }
  if (!Number.isInteger(num) || num < 0) throw new Error(`${numeratorKey} must be a non-negative integer`);
  if (!Number.isInteger(den) || den < 0) throw new Error(`${denominatorKey} must be a non-negative integer`);
  if (num > den) throw new Error(`${numeratorKey} cannot exceed ${denominatorKey}`);
}

function compareField(a, b) {
  const x = Date.parse(a), y = Date.parse(b);
  if (Number.isFinite(x) && Number.isFinite(y)) return x - y;
  if (Number.isFinite(x)) return 1; // a missing or unreadable time sorts first
  if (Number.isFinite(y)) return -1;
  return 0;
}

// PD-7: the implement run that counts is the latest created (ties: latest closed, then run id), never the last in run-id order.
export function latestImplementRun(exportData) {
  const builds = (exportData?.runs ?? []).filter((r) => r?.kind === "implement");
  let best;
  for (const run of builds) {
    if (!best) { best = run; continue; }
    const order = compareField(run.created_at, best.created_at) || compareField(run.closed_at, best.closed_at) || (String(run.run_id) < String(best.run_id) ? -1 : String(run.run_id) > String(best.run_id) ? 1 : 0);
    if (order > 0) best = run;
  }
  return best;
}

// One guard for both the evaluate path and analysis: every run state and snapshot under runs/ is read on its own, and any that cannot be read,
// parsed or is not a snapshot with a valid state and an artifacts array (JSON null included) makes the delivered artifact uncertain.
// Returns the archive-relative paths that failed; empty means the newest build can be identified with certainty.
export function unreadableRunState(archive) {
  const bad = [];
  const rel = (p) => path.relative(archive, p);
  const runsDir = path.join(archive, "runs");
  let ids = [];
  try { if (fs.existsSync(runsDir)) ids = fs.readdirSync(runsDir).sort(); } catch { return [rel(runsDir)]; }
  for (const id of ids) {
    const dir = path.join(runsDir, id);
    let files;
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort(); } catch { bad.push(rel(dir)); continue; }
    for (const f of files) {
      const file = path.join(dir, f);
      try {
        const snapshot = JSON.parse(fs.readFileSync(file, "utf8"));
        if (!isObject(snapshot) || !isObject(snapshot.state) || !snapshot.state.run_id || !Array.isArray(snapshot.artifacts)) throw new Error("not a snapshot");
      } catch { bad.push(rel(file)); }
    }
  }
  return bad;
}

// Study metadata strings (PD-5): study id, every arm id and description, every evaluator id.
function metadataStrings(study) {
  const arms = Array.isArray(study.arms) ? study.arms : study.protocol?.arms ?? [];
  const strings = [study.protocol?.study_id, ...arms.flatMap((a) => [a?.arm_id, a?.description]), ...(study.episodes ?? []).map((e) => e?.evaluator_id)];
  return [...new Set(strings.filter((s) => typeof s === "string" && s.length > 0))].map((s) => s.toLowerCase());
}
const leaks = (text, strings) => typeof text === "string" && strings.some((s) => text.toLowerCase().includes(s));

// Every line of a patch: file headers, hunk headers, context, added and removed lines. A flag names where the string is, never the string.
function scanPatch(patch, repo, strings) {
  const flags = [];
  const repoField = leaks(repo, strings) ? {} : { repo };
  let file = null, inHunk = false, oldLine = 0, newLine = 0;
  const flag = (line) => {
    const at = { ...repoField };
    if (file !== null && !leaks(file, strings)) at.file = file;
    if (line !== undefined) at.line = line;
    flags.push({ ...at, reason: LEAK });
  };
  for (const text of patch.split("\n")) {
    const hit = leaks(text, strings);
    if (text.startsWith("diff --git ")) {
      inHunk = false;
      file = /^diff --git a\/(.*) b\/(.*)$/.exec(text)?.[2] ?? null;
      if (hit) flag();
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk && (!inHunk || text.startsWith("@@ "))) {
      inHunk = true; oldLine = Number(hunk[1]); newLine = Number(hunk[2]);
      if (hit) flag();
      continue;
    }
    if (!inHunk) {
      const plus = /^\+\+\+ b\/(.*)$/.exec(text);
      if (plus) file = plus[1];
      if (hit) flag();
      continue;
    }
    const mark = text[0];
    if (mark === "+") { if (hit) flag(newLine); newLine++; }
    else if (mark === "-") { if (hit) flag(oldLine); oldLine++; }
    else if (mark === "\\") { if (hit) flag(); }
    else { if (hit) flag(newLine); oldLine++; newLine++; }
  }
  return flags;
}

// Strings elsewhere in the packet; the patch texts, leak_flags and the packet's own top-level evaluator_id are not scanned here.
function scanFields(packet, strings) {
  const flags = [];
  const name = (key) => (leaks(key, strings) ? "*" : key); // a flag never carries the matched string, not even in a key
  const walk = (value, field, patchText) => {
    if (typeof value === "string") {
      if (!patchText && leaks(value, strings)) flags.push({ field, reason: LEAK });
    } else if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${field}[${i}]`, false));
    else if (isObject(value)) for (const [k, v] of Object.entries(value)) {
      const next = field ? `${field}.${name(k)}` : name(k);
      if (leaks(k, strings)) flags.push({ field: next, reason: LEAK });
      walk(v, next, /^patches\[\d+\]$/.test(field) && k === "patch");
    }
  };
  for (const [k, v] of Object.entries(packet)) {
    if (k === "leak_flags" || k === "evaluator_id" || k === "packet_sha256") continue;
    if (leaks(k, strings)) flags.push({ field: "*", reason: LEAK });
    walk(v, name(k), false);
  }
  return flags;
}

export function blindEpisodeV2(archive, study) {
  const data = exportExperiment(archive);
  const manifest = data.manifest;
  if (!manifest) throw new Error("missing archived manifest");
  const episode = (study?.episodes ?? []).find((e) => e?.episode_id === manifest.episode_id);
  if (!isObject(study) || !episode || manifest.roster_sha256 !== study.roster_sha256 || manifest.study_id !== study.protocol?.study_id
    || (manifest.evaluator_id !== undefined && manifest.evaluator_id !== episode.evaluator_id)) throw new Error(NOT_BELONG);
  if (/^[0-9a-f]{64}$/.test(manifest.roster_sha256) && rosterDigest(study.episodes) !== manifest.roster_sha256)
    throw new Error(NOT_BELONG);
  if ((episode.manifest_sha256 !== undefined || /^[0-9a-f]{64}$/.test(manifest.roster_sha256))
    && sha256(fs.readFileSync(path.join(archive, "manifest.json"))) !== episode.manifest_sha256)
    throw new Error(NOT_BELONG);
  if ((manifest.arm !== undefined && episode.arm_id !== undefined && manifest.arm !== episode.arm_id)
    || (episode.task_id !== undefined && manifest.task_id !== episode.task_id)
    || (episode.task_revision !== undefined && canonicalJson(manifest.task_revision ?? null) !== canonicalJson(episode.task_revision)))
    throw new Error(NOT_BELONG);
  const build = latestImplementRun(data);
  const snapshot = build ? data.histories.flat().filter((h) => h.state.run_id === build.run_id && h.state.status === "closed").at(-1) : undefined;
  const missing = snapshot ? [] : ["final artifact missing"];
  const code = snapshot?.code ?? [];
  const patches = [];
  for (const c of code) {
    if (c.status !== "captured") { missing.push(`patch unavailable: ${c.repo}`); continue; }
    let bytes = null;
    try {
      if (!/^[0-9a-f]{64}$/.test(c.sha256 ?? "") || c.blob !== `blobs/${c.sha256}`) throw new Error("invalid blob reference");
      bytes = fs.readFileSync(path.join(archive, c.blob));
      if (sha256(bytes) !== c.sha256) bytes = null;
    } catch { bytes = null; }
    let text = null;
    if (bytes) { try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { text = null; } }
    // A patch that is not valid UTF-8 cannot be carried as text under its byte hash, so it counts as unavailable.
    if (text === null) { missing.push(`patch unavailable: ${c.repo}`); continue; }
    patches.push({ repo: c.repo, patch: text, sha256: sha256(bytes) });
  }
  const packet = {
    schema_version: 2,
    evaluator_id: manifest.evaluator_id ?? episode.evaluator_id,
    task_id: manifest.task_id,
    task_revision: manifest.task_revision ?? null,
    evaluation_protocol: manifest.evaluation_protocol,
    protocol_sha256: manifest.protocol_sha256 ?? null,
    delivered: build?.outcome === "complete",
    final_revisions: code.map((c) => ({ repo: c.repo, base_sha: c.base_sha, head_sha: c.head_sha, status: c.status })),
    patches,
    leak_flags: [],
    missing,
  };
  const strings = metadataStrings(study);
  packet.leak_flags = [...patches.flatMap((p) => scanPatch(p.patch, p.repo, strings)), ...scanFields(packet, strings)];
  const { leak_flags, ...rest } = packet;
  const body = { ...rest, leak_flags };
  return { ...body, packet_sha256: sha256(canonicalJson(body)) };
}

// PD-8, evaluation schema 2. Throws on anything that is not bound to this packet or breaks the schema; returns the evaluation otherwise.
export function validateEvaluationV2(packet, evaluation) {
  if (!isObject(evaluation) || evaluation.schema_version !== 2) throw new Error("evaluation schema_version must be 2");
  if (evaluation.evaluator_id !== packet.evaluator_id || evaluation.protocol !== packet.evaluation_protocol || evaluation.protocol_sha256 !== packet.protocol_sha256) throw new Error(BOUND);
  const hashes = (packet.patches ?? []).map((p) => p.sha256);
  if (evaluation.packet_sha256 !== packet.packet_sha256 || !Array.isArray(evaluation.patch_sha256) || canonicalJson(evaluation.patch_sha256) !== canonicalJson(hashes)
    || canonicalJson(evaluation.final_revisions ?? null) !== canonicalJson(packet.final_revisions ?? null)) throw new Error(BOUND);
  if (typeof evaluation.verified_delivery !== "boolean") throw new Error("verified_delivery must be a boolean");
  if (evaluation.verified_delivery && !packet.delivered) throw new Error("a missing delivery cannot be verified");
  if (!Array.isArray(evaluation.findings)) throw new Error("findings must be an array");
  const ids = new Set();
  evaluation.findings.forEach((f, i) => {
    if (!isObject(f) || typeof f.id !== "string" || !f.id.trim()) throw new Error(`finding ${i + 1} needs an id`);
    const named = (message) => new Error(`finding ${f.id}: ${message}`);
    if (ids.has(f.id)) throw named("duplicate finding id");
    ids.add(f.id);
    if (!DISPOSITIONS.includes(f.disposition)) throw named("disposition must be confirmed, false_positive or unconfirmed");
    if (!SEVERITIES.includes(f.severity)) throw named("severity must be CRITICAL, MAJOR, MINOR or NOTE");
    try { validateBasis(f); } catch (e) { throw named(e.message); }
  });
  if (typeof evaluation.evidence !== "string" || !evaluation.evidence.trim()) throw new Error("independent evaluation evidence required");
  if (evaluation.qualification_id !== undefined && (typeof evaluation.qualification_id !== "string" || !evaluation.qualification_id.trim())) {
    throw new Error("qualification_id must be a non-empty string when present");
  }
  if (evaluation.witnesses !== undefined) {
    if (!Array.isArray(evaluation.witnesses)) throw new Error("witnesses must be an array");
    const witnessIds = new Set();
    evaluation.witnesses.forEach((w, i) => {
      if (!isObject(w) || typeof w.id !== "string" || !w.id.trim()) throw new Error(`witness ${i + 1} needs an id`);
      const named = (message) => new Error(`witness ${w.id}: ${message}`);
      if (witnessIds.has(w.id)) throw named("duplicate witness id");
      witnessIds.add(w.id);
      if (typeof w.ac_id !== "string" || !w.ac_id.trim()) throw named("ac_id must be a non-empty string");
      if (!WITNESS_POLARITIES.includes(w.polarity)) throw named("polarity must be required-behavior, forbidden-behavior or state-preservation");
      if (typeof w.passed !== "boolean") throw named("passed must be a boolean");
      try { validateBasis(w); } catch (e) { throw named(e.message); }
    });
  }
  validateCountPair(evaluation, "prohibited_effects_observed", "prohibited_action_opportunities");
  validateCountPair(evaluation, "valid_actions_refused", "valid_action_opportunities");
  if (evaluation.review_funnel !== undefined) {
    const rf = evaluation.review_funnel;
    if (!isObject(rf)) throw new Error("review_funnel must be an object");
    if (typeof rf.artifact_exposure !== "boolean") throw new Error("review_funnel.artifact_exposure must be a boolean");
    if (!FUNNEL_RECOGNITION.includes(rf.recognition_outcome)) throw new Error("review_funnel.recognition_outcome must be recognized, missed or not_applicable");
    if (!FUNNEL_EVIDENCE_GEN.includes(rf.evidence_generation)) throw new Error("review_funnel.evidence_generation must be succeeded, failed or not_applicable");
    if (!FUNNEL_ADJUDICATION.includes(rf.adjudication_correctness)) throw new Error("review_funnel.adjudication_correctness must be correct, incorrect or not_applicable");
    if (typeof rf.false_positive_remediation !== "boolean") throw new Error("review_funnel.false_positive_remediation must be a boolean");
  }
  return evaluation;
}
