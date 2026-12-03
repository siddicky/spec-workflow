// Candidate check for a schema-2 study episode (PD-6). Read only: it never writes, never calls a model.
// It reads the candidate repo's tree at the episode's base_sha (never the working tree), the episode's task
// file, and where the study's own files live. A problem names its kind, the held-out id when there is one,
// the path and the line. It never carries the matched string or any held-out content.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { sha256 } from "./study-canonical.mjs";

const BATCH = 256; // blobs read per `git cat-file --batch` call, so memory stays bounded on large trees

const stateDir = () => process.env.REVIEW_TRACKER_STATE_DIR || path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"), "review-tracker");

// Run git against the candidate repo with the caller's repository-selecting variables removed.
function gitEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("GIT_") && !["GIT_EXEC_PATH", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_SYSTEM"].includes(key)) delete env[key];
  return env;
}
function git(repo, args, options = {}) {
  return execFileSync("git", ["-C", repo, ...args], { env: gitEnv(), maxBuffer: Infinity, stdio: ["pipe", "pipe", "pipe"], ...options });
}

// The tree of a commit: [{path, sha, mode}] for every blob (submodule entries are not blobs and are skipped).
function listTree(repo, commit) {
  const out = git(repo, ["ls-tree", "-r", "-z", "--full-name", `${commit}^{tree}`]);
  const entries = [];
  for (const record of out.toString("utf8").split("\0")) {
    if (!record) continue;
    const tab = record.indexOf("\t");
    const [mode, type, sha] = record.slice(0, tab).split(" ");
    if (type !== "blob") continue;
    entries.push({ path: record.slice(tab + 1), sha, mode });
  }
  return entries;
}

// Yields [sha, Buffer] for each unique blob, reading through one `git cat-file --batch` process per chunk.
function* readBlobs(repo, shas) {
  for (let start = 0; start < shas.length; start += BATCH) {
    const chunk = shas.slice(start, start + BATCH);
    const run = spawnSync("git", ["-C", repo, "cat-file", "--batch"], { env: gitEnv(), input: chunk.join("\n") + "\n", maxBuffer: Infinity });
    if (run.status !== 0) throw new Error(`git cat-file failed: ${String(run.stderr).trim() || run.error?.message || run.status}`);
    const buf = run.stdout;
    let at = 0;
    for (const sha of chunk) {
      const eol = buf.indexOf(10, at);
      const header = buf.toString("utf8", at, eol).split(" ");
      if (header[1] === "missing") throw new Error(`blob ${sha} is missing from the candidate repo`);
      const size = Number(header[2]);
      yield [sha, buf.subarray(eol + 1, eol + 1 + size)];
      at = eol + 1 + size + 1;
    }
  }
}

// 1-based line numbers (of the first occurrence, per string) of every study metadata string in bytes.
function metadataLines(bytes, needles) {
  const lines = new Set();
  for (const needle of needles) {
    const at = bytes.indexOf(needle);
    if (at === -1) continue;
    // Every occurrence is a leak, so every line holding one is reported.
    let from = at;
    while (from !== -1) {
      let line = 1;
      for (let i = bytes.indexOf(10); i !== -1 && i < from; i = bytes.indexOf(10, i + 1)) line++;
      lines.add(line);
      from = bytes.indexOf(needle, from + 1);
    }
  }
  return [...lines].sort((a, b) => a - b);
}

function metadataStrings(study) {
  const strings = new Set();
  const add = (v) => { if (typeof v === "string" && v.length > 0) strings.add(v); };
  add(study.protocol?.study_id);
  for (const arm of study.arms ?? study.protocol?.arms ?? []) { add(arm.arm_id); add(arm.description); }
  for (const episode of study.episodes ?? []) add(episode.evaluator_id);
  return [...strings].map((s) => Buffer.from(s, "utf8"));
}

function declaredHeldOut(study) {
  const byId = new Map();
  for (const entry of [...(study.protocol?.held_out ?? []), ...(study.held_out ?? [])]) {
    if (entry && typeof entry.sha256 === "string") {
      const declaredPath = typeof entry.path === "string" ? entry.path : undefined;
      byId.set(`${entry.id}:${entry.role}:${entry.sha256.toLowerCase()}:${declaredPath ?? ""}`, { id: entry.id, role: entry.role, sha256: entry.sha256.toLowerCase(), path: declaredPath });
    }
  }
  return [...byId.values()];
}

const normalizeRelative = (p) => path.posix.normalize(String(p).replace(/\\/g, "/")).replace(/^(\.\/)+/, "").replace(/^\/+/, "");

// Resolve through symlinks, tolerating a path that does not exist yet (the deepest existing ancestor is resolved).
function resolveReal(p) {
  const absolute = path.resolve(p);
  let existing = absolute, rest = "";
  for (;;) {
    try { return path.join(fs.realpathSync(existing), rest); }
    catch (e) {
      if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
      const parent = path.dirname(existing);
      if (parent === existing) return absolute;
      rest = path.join(path.basename(existing), rest);
      existing = parent;
    }
  }
}
const isInside = (child, root) => child === root || child.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

// checkCandidate(study, studyDir, episodeId, repo, archiveRoot) -> {ok, problems: [{kind, id?, path, line?, source}]}
// archiveRoot is the directory that holds <study_id>/<episode_id> archives (default: the tracker state directory's experiments).
export function checkCandidate(study, studyDir, episodeId, repo, archiveRoot = path.join(stateDir(), "experiments")) {
  const episode = (study?.episodes ?? []).find((e) => e.episode_id === episodeId);
  if (!episode) throw new Error(`episode ${episodeId} is not in this study`);
  const baseSha = episode.task_revision?.base_sha;
  if (typeof baseSha !== "string" || !baseSha) throw new Error(`episode ${episodeId} has no base_sha`);
  let commit, root;
  try {
    commit = git(repo, ["rev-parse", "--verify", "--end-of-options", `${baseSha}^{commit}`]).toString().trim();
    root = resolveReal(git(repo, ["rev-parse", "--show-toplevel"]).toString().trim());
  } catch (e) {
    throw new Error(`base_sha ${baseSha} is not a commit of ${repo}: ${String(e.stderr ?? e.message).trim()}`);
  }

  const problems = [];
  const seen = new Set();
  const report = (problem) => {
    const key = JSON.stringify([problem.kind, problem.id ?? null, problem.path, problem.line ?? null, problem.source]);
    if (seen.has(key)) return;
    seen.add(key);
    problems.push(problem);
  };

  const heldOut = declaredHeldOut(study);
  const needles = metadataStrings(study);
  const entries = listTree(repo, commit);

  // held_out_path: a declared path that exists in the tree at base_sha.
  const treePaths = new Set(entries.map((e) => e.path));
  for (const entry of heldOut) {
    if (entry.path === undefined) continue;
    const declared = normalizeRelative(entry.path);
    if (treePaths.has(declared)) report({ kind: "held_out_path", id: entry.id, path: declared, source: "tree" });
  }

  // held_out_content and study_metadata: every blob, at any path.
  const byDigest = new Map();
  for (const entry of heldOut) { const list = byDigest.get(entry.sha256) ?? []; list.push(entry); byDigest.set(entry.sha256, list); }
  const pathsBySha = new Map();
  for (const e of entries) { const list = pathsBySha.get(e.sha) ?? []; list.push(e.path); pathsBySha.set(e.sha, list); }
  for (const [sha, bytes] of readBlobs(repo, [...pathsBySha.keys()])) {
    const matches = byDigest.get(sha256(bytes));
    const lines = needles.length ? metadataLines(bytes, needles) : [];
    for (const p of pathsBySha.get(sha)) {
      for (const match of matches ?? []) report({ kind: "held_out_content", id: match.id, path: p, source: "tree" });
      for (const line of lines) report({ kind: "study_metadata", path: p, line, source: "tree" });
    }
  }

  // The task file: its text is read by the candidate workflow, so it is scanned like a blob.
  const taskFile = episode.task_file ?? null;
  const frozen = episode.task_revision?.task_sha256 ?? null;
  if (taskFile !== null || frozen !== null) {
    let bytes = null;
    if (taskFile !== null) { try { bytes = fs.readFileSync(taskFile); } catch { bytes = null; } }
    if (bytes === null || sha256(bytes) !== frozen) report({ kind: "task_text_changed", path: taskFile ?? "", source: "task_text" });
    if (bytes !== null) for (const line of metadataLines(bytes, needles)) report({ kind: "study_metadata", path: taskFile, line, source: "task_text" });
  }

  // study_files_in_candidate: files a lane could read must not sit inside the candidate repo.
  const manifestFile = path.resolve(studyDir, `${episode.episode_id}.experiment.json`);
  const archive = path.join(path.resolve(archiveRoot), study.protocol?.study_id ?? "", episode.episode_id);
  for (const where of [path.resolve(studyDir), manifestFile, archive]) {
    if (isInside(resolveReal(where), root)) report({ kind: "study_files_in_candidate", path: where, source: "manifest" });
  }

  return { ok: problems.length === 0, problems };
}
