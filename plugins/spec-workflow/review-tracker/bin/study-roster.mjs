// Multi-arm randomized complete-block roster, frozen at assignment (schema 2). No model calls.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { enrollExperiment } from "../server/experiment.mjs";
import { canonicalJson, rosterDigest, sha256 } from "./study-canonical.mjs";

const ASSIGNMENT_METHOD = "randomized complete blocks (seeded permutation per block)";
const HELD_OUT_ROLES = ["development", "validation", "confirmatory", "tuning", "held_out"];
const CONFIRMATORY_ROLES = new Set(["confirmatory", "held_out"]);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/; // the server/experiment.mjs id rule; it excludes ":"
const HEX64 = /^[0-9a-fA-F]{64}$/;
const isId = (v) => typeof v === "string" && SAFE_ID.test(v);
const isText = (v) => typeof v === "string" && v.trim().length > 0;
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const stateDir = () => process.env.REVIEW_TRACKER_STATE_DIR || path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"), "review-tracker");

// PD-3: Fisher-Yates from the last index down; every index is drawn by rejection sampling over 32-bit words.
export function shuffleWithWords(armIds, nextWord) {
  const order = [...armIds];
  const draw = (n) => {
    const limit = Math.floor(2 ** 32 / n) * n;
    for (;;) {
      const w = nextWord();
      if (w < limit) return w % n;
    }
  };
  for (let i = order.length - 1; i > 0; i--) {
    const j = draw(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

// Words for one block: HMAC-SHA256(key = seed bytes, "<block_id>:<counter>"), 4 bytes at a time, big-endian.
function blockWords(seed, blockId) {
  const key = Buffer.from(seed, "hex");
  let counter = 0, digest = null, at = 0;
  return () => {
    if (!digest || at + 4 > digest.length) {
      digest = crypto.createHmac("sha256", key).update(`${blockId}:${counter++}`).digest();
      at = 0;
    }
    const word = digest.readUInt32BE(at);
    at += 4;
    return word;
  };
}

// PD-3: blocks is [{block_id, task_ids: [...]}] (task entries may also be {task_id}); the only code that assigns arms.
export function deriveRoster(seed, armIds, blocks) {
  if (typeof seed !== "string" || !/^[0-9a-fA-F]+$/.test(seed) || seed.length % 2) throw new Error("seed must be hexadecimal");
  const roster = [];
  for (const block of [...blocks].sort((a, b) => byCodeUnit(a.block_id, b.block_id))) {
    const taskIds = (block.task_ids ?? block.tasks ?? []).map((t) => (typeof t === "string" ? t : t.task_id)).sort(byCodeUnit);
    if (taskIds.length !== armIds.length) throw new Error(`block ${block.block_id} has ${taskIds.length} tasks for ${armIds.length} arms`);
    const order = shuffleWithWords(armIds, blockWords(seed, block.block_id));
    taskIds.forEach((task_id, i) => roster.push({ block_id: block.block_id, task_id, arm_id: order[i] }));
  }
  return roster;
}

function readFileOrRefuse(file, field) {
  if (typeof file !== "string" || !path.isAbsolute(file)) throw new Error(`${field} must be an absolute path`);
  try { return fs.readFileSync(file); } catch (e) { throw new Error(`${field} is unreadable: ${file} (${e.code ?? e.message})`); }
}

function validate(protocol, tasks, directory) {
  if (typeof directory !== "string" || !directory) throw new Error("directory is required");
  let exists = true;
  // A trailing slash makes lstat follow the entry and report ENOTDIR for a file, so test the path without it.
  const target = directory.replace(/\/+$/, "") || directory;
  try { fs.lstatSync(target); } catch (e) { if (e.code === "ENOENT") exists = false; else throw e; }
  if (exists) throw new Error(`study directory already exists: ${directory}`);
  if (!isObject(protocol)) throw new Error("protocol is required");
  if (!isId(protocol.study_id)) throw new Error("study_id must be a safe identifier (1..100 characters)");
  if (protocol.study_id.length < 6) throw new Error("study_id shorter than 6 characters");
  for (const field of ["hypothesis", "primary_metric", "evaluation_protocol"]) if (!isText(protocol[field])) throw new Error(`${field} is required`);
  if (!Array.isArray(protocol.arms) || protocol.arms.length < 2) throw new Error("a study needs at least two arms");
  const armIds = new Set();
  for (const arm of protocol.arms) {
    if (!isObject(arm)) throw new Error("each arm must be an object");
    if (!isId(arm.arm_id)) throw new Error(`arm_id must be a safe identifier (1..100 characters): ${JSON.stringify(arm.arm_id)}`);
    if (armIds.has(arm.arm_id)) throw new Error(`duplicate arm ${arm.arm_id}`);
    armIds.add(arm.arm_id);
    if (arm.arm_id.length < 6) throw new Error(`arm_id shorter than 6 characters: ${arm.arm_id}`);
    if (typeof arm.description !== "string" || arm.description.length < 6) throw new Error(`arm ${arm.arm_id} description shorter than 6 characters`);
    if (!isObject(arm.workflow) || !isObject(arm.workflow.models) || !Object.keys(arm.workflow.models).length) throw new Error(`arm ${arm.arm_id} needs models`);
    if (!isObject(arm.workflow.budgets) || !Object.keys(arm.workflow.budgets).length) throw new Error(`arm ${arm.arm_id} needs budgets`);
    if (arm.workflow.treatment !== undefined) {
      const t = arm.workflow.treatment;
      if (!isObject(t)) throw new Error(`arm ${arm.arm_id} treatment must be an object`);
      for (const key of ["provider", "harness", "harness_version", "reasoning_effort"]) {
        if (t[key] !== undefined && !isText(t[key])) throw new Error(`arm ${arm.arm_id} treatment.${key} must be a non-empty string`);
      }
      if (t.budget !== undefined && !isObject(t.budget)) throw new Error(`arm ${arm.arm_id} treatment.budget must be an object`);
    }
  }
  if (protocol.seed !== undefined && !(typeof protocol.seed === "string" && /^[0-9a-fA-F]{64}$/.test(protocol.seed))) throw new Error("seed must be 64 hexadecimal characters");
  const protocolBytes = readFileOrRefuse(protocol.evaluation_protocol_file, "evaluation_protocol_file");

  const held = protocol.held_out ?? [];
  if (!Array.isArray(held)) throw new Error("held_out must be an array");
  const roles = new Map();
  const heldOut = held.map((entry) => {
    if (!isObject(entry)) throw new Error("each held_out entry must be an object");
    if (Object.hasOwn(entry, "content")) throw new Error(`held-out entry ${entry.id} must not carry content`);
    if (!isId(entry.id)) throw new Error("held-out entry id must be a safe identifier");
    if (!HELD_OUT_ROLES.includes(entry.role)) throw new Error(`held-out entry ${entry.id} role must be one of ${HELD_OUT_ROLES.join(", ")}`);
    if (typeof entry.sha256 !== "string" || !HEX64.test(entry.sha256)) throw new Error(`held-out entry ${entry.id} needs a 64-hex sha256`);
    if (entry.path !== undefined && !isText(entry.path)) throw new Error(`held-out entry ${entry.id} path must be a non-empty string`);
    const digest = entry.sha256.toLowerCase();
    const roleClass = CONFIRMATORY_ROLES.has(entry.role) ? "confirmatory" : "non_confirmatory";
    const seen = roles.get(digest) ?? new Set(); seen.add(roleClass); roles.set(digest, seen);
    if (seen.size > 1) throw new Error(`tuning and held-out share sha256 ${digest} (confirmatory and non-confirmatory roles must be disjoint)`);
    return { id: entry.id, role: entry.role, sha256: digest, ...(entry.path !== undefined ? { path: entry.path } : {}) };
  });

  if (!Array.isArray(tasks) || !tasks.length) throw new Error("tasks are required");
  const blocks = new Map(), taskIds = new Set();
  for (const task of tasks) {
    if (!isObject(task)) throw new Error("each task must be an object");
    if (!isId(task.task_id)) throw new Error(`task_id must be a safe identifier (1..100 characters): ${JSON.stringify(task.task_id)}`);
    if (!isId(task.block_id)) throw new Error(`block_id must be a safe identifier (1..100 characters): ${JSON.stringify(task.block_id)}`);
    if (!isText(task.base_sha)) throw new Error(`task ${task.task_id} needs base_sha`);
    if (task.source_digest !== undefined && !(typeof task.source_digest === "string" && HEX64.test(task.source_digest)))
      throw new Error(`task ${task.task_id} source_digest must be 64 hexadecimal characters`);
    if (task.source_dirty !== undefined && task.source_dirty !== null && typeof task.source_dirty !== "boolean")
      throw new Error(`task ${task.task_id} source_dirty must be a boolean or null`);
    if (taskIds.has(task.task_id)) throw new Error(`duplicate task ${task.task_id}`);
    taskIds.add(task.task_id);
    const list = blocks.get(task.block_id) ?? []; list.push(task); blocks.set(task.block_id, list);
  }
  for (const [block_id, list] of blocks) if (list.length !== protocol.arms.length) throw new Error(`block ${block_id} has ${list.length} tasks for ${protocol.arms.length} arms`);
  const revisions = new Map();
  for (const task of tasks) {
    revisions.set(task.task_id, { base_sha: task.base_sha, task_sha256: task.task_file === undefined || task.task_file === null ? null : sha256(readFileOrRefuse(task.task_file, `task_file of ${task.task_id}`)),
      // the comparison source a task runs, when its caller recorded one; tasks without it archive as before
      ...(task.source_digest !== undefined ? { source_digest: task.source_digest } : {}),
      ...(task.source_dirty !== undefined ? { source_dirty: task.source_dirty } : {}) });
  }
  return { armIds: protocol.arms.map((a) => a.arm_id), protocolBytes, heldOut, blocks, revisions };
}

// Validates everything, then writes the complete roster (study.json) once, then writes and enrolls each manifest.
// options.enroll / options.stateDir exist for tests and default to enrollExperiment and the tracker state directory.
export function assignStudyV2(protocol, tasks, directory, options = {}) {
  const enroll = options.enroll ?? enrollExperiment;
  const { armIds, protocolBytes, heldOut, blocks, revisions } = validate(protocol, tasks, directory);
  const seed = protocol.seed ?? crypto.randomBytes(32).toString("hex");
  const taskById = new Map(tasks.map((t) => [t.task_id, t]));
  const roster = deriveRoster(seed, armIds, [...blocks].map(([block_id, list]) => ({ block_id, task_ids: list.map((t) => t.task_id) })));
  const episodes = roster.map((row) => ({
    ...row,
    episode_id: crypto.randomUUID(),
    evaluator_id: crypto.randomUUID(),
    task_revision: revisions.get(row.task_id),
  }));
  const roster_sha256 = rosterDigest(episodes);
  const protocol_sha256 = sha256(protocolBytes);
  const recorded = { ...protocol, held_out: heldOut };
  const arms = new Map(protocol.arms.map((a) => [a.arm_id, a]));
  const manifests = episodes.map((episode) => {
    const manifest = {
      schema_version: 1,
      study_id: protocol.study_id,
      episode_id: episode.episode_id,
      task_id: episode.task_id,
      arm: episode.arm_id,
      hypothesis: protocol.hypothesis,
      primary_metric: protocol.primary_metric,
      evaluation_protocol: protocol.evaluation_protocol,
      evaluation_window_days: protocol.evaluation_window_days,
      missing_measurement_policy: protocol.missing_measurement_policy,
      harness_version: protocol.harness_version,
      assignment_method: ASSIGNMENT_METHOD,
      workflow: arms.get(episode.arm_id).workflow,
      block_id: episode.block_id,
      evaluator_id: episode.evaluator_id,
      task_revision: episode.task_revision,
      protocol_sha256,
      roster_sha256,
      held_out: heldOut,
    };
    const content = JSON.stringify(manifest, null, 2) + "\n";
    return { manifest, content, manifest_sha256: sha256(content) };
  });
  const arm_treatment_digests = Object.fromEntries(
    protocol.arms.map((arm) => [
      arm.arm_id,
      sha256(canonicalJson({ workflow: arm.workflow, harness_version: protocol.harness_version })),
    ]),
  );
  const study = {
    schema_version: 2,
    assigned_at: new Date().toISOString(),
    protocol: recorded,
    protocol_sha256,
    seed,
    arms: protocol.arms,
    arm_treatment_digests,
    held_out: heldOut,
    roster_sha256,
    episodes: episodes.map((e, i) => ({
      block_id: e.block_id, task_id: e.task_id, arm_id: e.arm_id, episode_id: e.episode_id, evaluator_id: e.evaluator_id,
      task_revision: e.task_revision, task_file: taskById.get(e.task_id).task_file ?? null, manifest_sha256: manifests[i].manifest_sha256,
    })),
  };

  // Every record is serialized to its final bytes before anything touches the disk.
  const studyContent = JSON.stringify(study, null, 2) + "\n";
  fs.mkdirSync(path.dirname(path.resolve(directory)), { recursive: true });
  try { fs.mkdirSync(directory); } catch (e) { if (e.code === "EEXIST") throw new Error(`study directory already exists: ${directory}`); throw e; }
  // The roster is complete on disk before the first enrollment and is never rewritten.
  fs.writeFileSync(path.join(directory, "study.json"), studyContent, { flag: "wx", mode: 0o600 });
  const state = options.stateDir ?? stateDir();
  study.episodes.forEach((episode, i) => {
    const file = path.resolve(directory, `${episode.episode_id}.experiment.json`);
    fs.writeFileSync(file, manifests[i].content, { flag: "wx", mode: 0o600 });
    const enrolled = enroll(file, state);
    if (enrolled?.manifest_sha256 !== episode.manifest_sha256) throw new Error(`enrolled manifest hash differs from the roster for episode ${episode.episode_id}`);
  });
  return study;
}
