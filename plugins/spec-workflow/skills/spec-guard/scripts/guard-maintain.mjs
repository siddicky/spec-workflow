#!/usr/bin/env node
// guard-maintain.mjs: the coverage registry of a guard (Coverage.json in its model dir) and the drift between the code a guard
// was synced to and the code at HEAD. The exports are shared by the recorder (guard-record.mjs) and this script's CLI.
//
//   readCoverage(modelDir)                          -> { coverage } | { absent: true } | { reason }
//   coverageState(coverage, repoPaths, { head })    -> { reason } | { repos, items }
//   driftReport(coverage, repoPaths, { head })      -> { reason } | { lines, findings, writers, state }
//
// Coverage.json (schema_version 1):
//   { "schema_version": 1,
//     "repos": { "<alias>": { "synced": "<40-hex commit>" } },
//     "items": [ { "repo", "path", "symbol", "definition": "<JS regexp, one line>", "lines": [first, last],
//                  "pending"?: true, "head_lines"?: [first, last] } ],
//     "writers"?: [ { "repo", "pattern": "<JS regexp, one line>", "label"? } ],
//     "excluded_writers"?: [ { "repo", "path", "text", "reason" } ],
//     "replay"?: { "repo"?, "argv": [...], "reproduces_exit"?, "timeout_sec"? } }
// The covered hash of an item at a revision: the first line of <path> matching `definition`, and the lines after it up to the
// item's length, joined with "\n", sha256. A range that moves inside its file without changing is not drift.
//
// This module only reads git objects; it never writes to a repo, the known-issues file, the guards file or the evidence dir.
// It does not import guard-record.mjs (the recorder imports this module).
//
// Usage (the maintain CLI):
//   node guard-maintain.mjs report <model-dir> [--repo <alias>=<path>]...
//       prints driftReport's lines, then `drift: <n> finding(s)`; exit 0 no finding, 1 a finding, 2 a usage or Coverage.json
//       problem (the reason on stderr)
//   node guard-maintain.mjs resync <model-dir> [--repo <alias>=<path>]...
//       refuses (exit 1, Coverage.json unchanged) while the report has an `unlocated` or `new writer` line or a changed item
//       without `head_lines`; otherwise rewrites <model-dir>/Coverage.json (temp file and rename) to the code at HEAD and
//       prints `resynced <alias> <old8> -> <new8>` per repo; exit 2 on a usage or Coverage.json problem
//   node guard-maintain.mjs entries <specs-dir> <slug>
//       prints, sorted by KI number, every entry of the slug to recheck: a <slug>.guards/<KI-n>/ holding Coverage.json, or a
//       <slug>.guards.evidence/<KI-n>/ with an attempt whose result.json has a non-null coverage; exit 0, 2 on a usage problem
// Without --repo, the alias `repo` maps to `git rev-parse --show-toplevel` of the model dir. Only resync writes, and only
// <model-dir>/Coverage.json: the known-issues file, the guards file and the evidence dir are never touched.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ALIAS_RE } from "../../../review-tracker/server/workspace.mjs";

// guard-maintain takes every input exactly as written: an argument, a slug, a KI number or a Coverage.json number is never
// trimmed, rounded or coerced, and what the recorder (guard-record.mjs) would refuse is a usage problem (exit 2).
// The recorder's slug pattern (guard-record.mjs) and the workspace alias pattern it checks --commit aliases with.
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const SPECS_PREFIX = ".claude/specs/";
const MAX_SCAN_BYTES = 1024 * 1024;           // the writer scan reads text files under 1 MiB only (KI-2); the move scan reads every file whole
const BATCH_BYTES = 32 * 1024 * 1024;          // blob bytes per `git cat-file --batch` call, to keep each output bounded

function gitEnv() {
  const env = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) delete env[k];
  return env;
}
// never throws: a spawn that cannot start (an argument git cannot take) is returned as a failed result
const git = (cwd, args, opts = {}) => {
  try { return spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, env: gitEnv(), ...opts }); } catch (error) {
    return { status: null, error, stdout: opts.encoding === "buffer" ? Buffer.alloc(0) : "", stderr: "" };
  }
};

// ---- readCoverage ----

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isRange = (v) => Array.isArray(v) && v.length === 2 && v.every((n) => Number.isInteger(n) && n >= 1) && v[0] <= v[1];
const nonBlank = (v) => typeof v === "string" && v.trim() !== "";
const validPattern = (p) => {
  if (typeof p !== "string" || p === "") return false;
  try { new RegExp(p); return true; } catch { return false; }
};

// A Coverage.json path as the one canonical repo-relative git path every reader uses, or null when it cannot name a file in
// a repo: a leading "./" and "." segments are dropped and repeated or trailing slashes collapsed, so "./x" and "x" are the same
// file; an empty or absolute path, a ".." segment, or a NUL or other control character is refused.
function canonicalPath(p) {
  if (typeof p !== "string" || p === "" || /[\u0000-\u001f\u007f]/.test(p) || p.startsWith("/")) return null;
  const segs = p.split("/").filter((s) => s !== "" && s !== ".");
  if (segs.length === 0 || segs.includes("..")) return null;
  return segs.join("/");
}

// A parsed Coverage.json checked, with every path in its canonical form: { coverage } (a copy; the input is not changed)
// or { reason }, the first problem.
function checkCoverage(c) {
  const reason = validate(c);
  if (reason) return { reason };
  const out = { ...c, items: c.items.map((it) => ({ ...it, path: canonicalPath(it.path) })) };
  if (c.excluded_writers) out.excluded_writers = c.excluded_writers.map((x) => ({ ...x, path: canonicalPath(x.path) }));
  return { coverage: out };
}

// The one validation of a parsed Coverage.json, run before any other use of it: every field is type-checked here, so a value
// of the wrong type, a required value that is missing, or an entry of an unknown shape (a key outside the schema above) is a
// reason, never an exception later. A message interpolates only values already checked to be strings or numbers.
// Returns the first problem, or null. (Unknown top-level keys are kept, so resync can carry them unchanged.)
const ITEM_KEYS = new Set(["repo", "path", "symbol", "definition", "lines", "pending", "head_lines"]);
const WRITER_KEYS = new Set(["repo", "pattern", "label"]);
const EXCLUSION_KEYS = new Set(["repo", "path", "text", "reason"]);
const REPLAY_KEYS = new Set(["repo", "argv", "reproduces_exit", "timeout_sec"]);
const REPO_KEYS = new Set(["synced"]);
// the first key of o outside the schema keys, or undefined (a key from Object.keys is always a string)
const extraKey = (o, keys) => Object.keys(o).find((k) => !keys.has(k));
function validate(c) {
  if (!isObj(c)) return "Coverage.json is not valid JSON";
  if (c.schema_version !== 1) return "Coverage.json schema_version must be 1";
  if (!isObj(c.repos) || Object.keys(c.repos).length === 0) return "Coverage.json has no repos";
  for (const [alias, r] of Object.entries(c.repos)) {
    if (isObj(r) && extraKey(r, REPO_KEYS) !== undefined) return `Coverage.json repos.${alias} has unknown key ${extraKey(r, REPO_KEYS)}`;
    if (!isObj(r) || typeof r.synced !== "string" || !/^[0-9a-f]{40}$/i.test(r.synced)) {
      return `Coverage.json repos.${alias}.synced is not a commit`;
    }
  }
  if (!Array.isArray(c.items) || c.items.length === 0) return "Coverage.json has no items";
  // an alias is checked to be a non-blank string before known() or unknown() sees it
  const known = (alias) => Object.hasOwn(c.repos, alias);
  const unknown = (alias) => `Coverage.json names repo ${alias}, which repos does not list`;
  for (const [i, it] of c.items.entries()) {
    if (isObj(it) && extraKey(it, ITEM_KEYS) !== undefined) return `Coverage.json item ${i} has unknown key ${extraKey(it, ITEM_KEYS)}`;
    if (!isObj(it) || !nonBlank(it.repo) || !nonBlank(it.path) || !nonBlank(it.symbol)
      || typeof it.definition !== "string" || it.definition === "" || !isRange(it.lines)
      || (it.head_lines !== undefined && !isRange(it.head_lines))
      || (it.pending !== undefined && typeof it.pending !== "boolean")) return `Coverage.json item ${i} is incomplete`;
    if (canonicalPath(it.path) === null) return `Coverage.json item ${i} path is not a repo-relative file path`;
    if (it.pending && it.head_lines !== undefined) return `Coverage.json item ${i} is pending and has head_lines; a pending item's lines are at HEAD`;
    if (!known(it.repo)) return unknown(it.repo);
    if (!validPattern(it.definition)) return `Coverage.json item ${i} definition is not a valid pattern`;
  }
  if (c.writers !== undefined && !Array.isArray(c.writers)) return "Coverage.json writers must be a list";
  for (const [i, w] of (c.writers ?? []).entries()) {
    if (isObj(w) && extraKey(w, WRITER_KEYS) !== undefined) return `Coverage.json writer ${i} has unknown key ${extraKey(w, WRITER_KEYS)}`;
    if (!isObj(w) || !nonBlank(w.repo)
      || (w.label !== undefined && typeof w.label !== "string")) return `Coverage.json writer ${i} is incomplete`;
    if (!known(w.repo)) return unknown(w.repo);
    if (!validPattern(w.pattern)) return `Coverage.json writer ${i} pattern is not a valid pattern`;
  }
  if (c.excluded_writers !== undefined && !Array.isArray(c.excluded_writers)) return "Coverage.json excluded_writers must be a list";
  for (const [i, x] of (c.excluded_writers ?? []).entries()) {
    if (!isObj(x) || !nonBlank(x.reason)) return `Coverage.json excluded_writers ${i} has no reason`;
    if (extraKey(x, EXCLUSION_KEYS) !== undefined) return `Coverage.json excluded_writers ${i} has unknown key ${extraKey(x, EXCLUSION_KEYS)}`;
    if (!nonBlank(x.repo) || !nonBlank(x.path) || typeof x.text !== "string") {
      return `Coverage.json excluded_writers ${i} is incomplete`;
    }
    if (canonicalPath(x.path) === null) return `Coverage.json excluded_writers ${i} path is not a repo-relative file path`;
    if (!known(x.repo)) return unknown(x.repo);
  }
  if (c.replay !== undefined) {
    const r = c.replay;
    if (!isObj(r) || !Array.isArray(r.argv) || r.argv.length === 0 || !r.argv.every((a) => typeof a === "string")) return "Coverage.json replay has no argv";
    if (extraKey(r, REPLAY_KEYS) !== undefined) return `Coverage.json replay has unknown key ${extraKey(r, REPLAY_KEYS)}`;
    if ((r.repo !== undefined && !nonBlank(r.repo))
      || (r.reproduces_exit !== undefined && !(Number.isInteger(r.reproduces_exit) && r.reproduces_exit >= 0 && r.reproduces_exit <= 255))
      || (r.timeout_sec !== undefined && !(typeof r.timeout_sec === "number" && Number.isFinite(r.timeout_sec) && r.timeout_sec > 0))) {
      return "Coverage.json replay is incomplete";
    }
    if (r.repo !== undefined && !known(r.repo)) return unknown(r.repo);
  }
  return null;
}

export function readCoverage(modelDir) {
  const file = path.join(modelDir, "Coverage.json");
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (err) {
    if (err?.code === "ENOENT") return { absent: true };
    return { reason: `Coverage.json cannot be read: ${err?.code ?? err?.message ?? err}` };
  }
  const numberSources = new WeakMap();
  let coverage;
  try {
    coverage = JSON.parse(text, function (key, value, context) {
      if (typeof value === "number" && context && typeof context.source === "string") {
        let map = numberSources.get(this);
        if (!map) { map = new Map(); numberSources.set(this, map); }
        map.set(key, context.source);
      }
      return value;
    });
  } catch { return { reason: "Coverage.json is not valid JSON" }; }
  const checked = checkCoverage(coverage);
  if (checked.reason) return checked;
  const inexact = inexactInteger(coverage, numberSources);
  return inexact ? { reason: inexact } : checked;
}

// The integer fields of an already validated Coverage.json, read via the source tokens captured during the single
// JSON.parse pass: each must be a plain decimal integer that a JavaScript number holds exactly, so `1.0`, `1e0` or an
// integer above 2^53 (which JSON.parse would round) is refused with the reason the same field gets for any other bad value.
// Returns that reason, or null. Floats elsewhere (replay.timeout_sec, unknown keys) are not integers and stay as written.
const exactInt = (s) => typeof s === "string" && /^(0|[1-9][0-9]*)$/.test(s) && BigInt(s) <= BigInt(Number.MAX_SAFE_INTEGER);
function inexactInteger(coverage, numberSources) {
  const srcOf = (obj, key) => numberSources.get(obj)?.get(String(key));
  if (srcOf(coverage, "schema_version") !== "1") return "Coverage.json schema_version must be 1";
  for (const [i, it] of coverage.items.entries()) {
    if (!it.lines.every((_, idx) => exactInt(srcOf(it.lines, idx)))
      || (it.head_lines !== undefined && !it.head_lines.every((_, idx) => exactInt(srcOf(it.head_lines, idx))))) {
      return `Coverage.json item ${i} is incomplete`;
    }
  }
  if (coverage.replay?.reproduces_exit !== undefined && !exactInt(srcOf(coverage.replay, "reproduces_exit"))) return "Coverage.json replay is incomplete";
  return null;
}

// ---- git reads ----

// the lowercase sha when the 40-hex id names a commit object itself (a tag object is not peeled to its target), or null
function commitObject(repo, sha) {
  const id = sha.toLowerCase();
  const r = git(repo, ["cat-file", "-t", id]);
  return r.status === 0 && r.stdout.trim() === "commit" ? id : null;
}

// a full commit sha for rev in the repo, or null
function commitOf(repo, rev) {
  const r = git(repo, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
  return r.status === 0 ? r.stdout.trim() : null;
}

// the lines of <rev>:<file> (blobLines), or null when the path is not a regular file there: the tree entry at exactly that
// path must be a blob of mode 100644 or 100755, so a symlink (which the writer scan skips), a directory or a submodule is not
// a covered file
function showFile(repo, rev, file) {
  const ls = git(repo, ["ls-tree", "-z", "--full-tree", rev, "--", file], { env: { ...gitEnv(), GIT_LITERAL_PATHSPECS: "1" } });
  if (ls.status !== 0 || ls.error) return null;
  const entry = ls.stdout.split("\0").find((rec) => rec.slice(rec.indexOf("\t") + 1) === file);
  if (!entry) return null;
  const [mode, type, oid] = entry.slice(0, entry.indexOf("\t")).split(/\s+/);
  if (type !== "blob" || (mode !== "100644" && mode !== "100755")) return null;
  const r = git(repo, ["cat-file", "blob", oid], { encoding: "buffer" });
  return r.status === 0 && !r.error ? blobLines(r.stdout) : null;
}

// old path -> new path for every rename between two commits (unfiltered: a pathspec would stop git pairing the paths)
function renamesBetween(repo, from, to) {
  const r = git(repo, ["diff", "-M", "-l0", "--name-status", "-z", "--no-color", from, to]);
  const out = new Map();
  if (r.status !== 0 || r.error) return { reason: `cannot diff ${from.slice(0, 8)}..${to.slice(0, 8)}: ${gitFailure(r)}` };
  const parts = r.stdout.split("\0");
  for (let i = 0; i < parts.length;) {
    const status = parts[i];
    if (!status) { i += 1; continue; }
    if (status[0] === "R" || status[0] === "C") {
      if (status[0] === "R") out.set(parts[i + 1], parts[i + 2]);
      i += 3;
    } else i += 2;
  }
  return { renames: out };
}

const gitFailure = (r) => (r.error ? r.error.code ?? r.error.message : (r.stderr?.toString().trim() || `exit ${r.status}`));

// Two streaming readers of a whole tree, invoking onFile(path, bodyBuffer) in ls-tree order without retaining every
// file's decoded lines[] in RAM simultaneously. Both skip .claude/specs/ and both fail closed when the tree or any blob
// cannot be read (every chunk is validated, never dropping files silently).
// - WRITER_SCAN: the writer scan, text files under 1 MiB (KI-2).
// - MOVE_SCAN: the move scan, every file showFile reads (a regular file, mode 100644 or 100755), whole, whatever its size or
//   content, so the drift of a covered item depends only on its content and location, never on which reader ran.
const WRITER_SCAN = { maxBytes: MAX_SCAN_BYTES, skipBinary: true, regularOnly: false };
const MOVE_SCAN = { maxBytes: Infinity, skipBinary: false, regularOnly: true };
function listTreeBlobs(repo, rev, alias) {
  const fail = (r) => ({ reason: `cannot read ${alias} at ${rev.slice(0, 8)}: ${gitFailure(r)}` });
  const ls = git(repo, ["ls-tree", "-r", "-l", "-z", "--full-tree", rev]);
  if (ls.status !== 0 || ls.error) return fail(ls);
  const blobs = [];
  for (const rec of ls.stdout.split("\0")) {
    if (!rec) continue;
    const tab = rec.indexOf("\t");
    const [mode, type, oid, size] = rec.slice(0, tab).split(/\s+/);
    const file = rec.slice(tab + 1);
    if (type !== "blob" || mode === "120000" || file.startsWith(SPECS_PREFIX)) continue;
    if (!/^\d+$/.test(size)) return { reason: `cannot read ${alias} at ${rev.slice(0, 8)}: ${file} is missing from the object store` };
    blobs.push({ path: file, mode, oid, size: Number(size) });
  }
  return { blobs };
}

function forEachTreeFile(repo, rev, alias, { maxBytes, skipBinary, regularOnly } = WRITER_SCAN, onFile, cachedTree = null) {
  const fail = (r) => ({ reason: `cannot read ${alias} at ${rev.slice(0, 8)}: ${gitFailure(r)}` });
  const listed = cachedTree ?? listTreeBlobs(repo, rev, alias);
  if (listed.reason) return listed;
  const blobs = [];
  for (const b of listed.blobs) {
    if (regularOnly && b.mode !== "100644" && b.mode !== "100755") continue;
    if (b.size >= maxBytes) continue;
    blobs.push(b);
  }
  const chunks = [];
  let cur = []; let bytes = 0;
  for (const b of blobs) {
    if (cur.length && bytes + b.size > BATCH_BYTES) { chunks.push(cur); cur = []; bytes = 0; }
    cur.push(b); bytes += b.size;
  }
  if (cur.length) chunks.push(cur);
  for (const chunk of chunks) {
    const r = git(repo, ["cat-file", "--batch"], { input: Buffer.from(chunk.map((b) => b.oid).join("\n") + "\n"), encoding: "buffer" });
    if (r.status !== 0 || r.error) return fail(r);
    const buf = r.stdout;
    let pos = 0;
    for (const b of chunk) {
      const nl = buf.indexOf(0x0a, pos);
      if (nl < 0) return { reason: `cannot read ${alias} at ${rev.slice(0, 8)}: ${b.path} is missing from the object store` };
      const header = buf.subarray(pos, nl).toString("utf8").split(" ");
      if (header[1] === "missing") return { reason: `cannot read ${alias} at ${rev.slice(0, 8)}: ${b.path} is missing from the object store` };
      const size = Number(header[2]);
      const body = buf.subarray(nl + 1, nl + 1 + size);
      pos = nl + 1 + size + 1;
      if (skipBinary && body.includes(0)) continue;      // binary (writer scan only)
      onFile(b.path, body);
    }
  }
  return {};
}

// Iterate lines of a Buffer with the exact same line semantics as blobLines(buf) without allocating a lines[] array.
function forEachBlobLine(buf, fn) {
  const len = buf.length;
  if (len === 0) return;
  let pos = 0;
  let lineNum = 0;
  while (pos < len) {
    const nl = buf.indexOf(0x0a, pos);
    lineNum += 1;
    if (nl < 0) {
      fn(buf.toString("utf8", pos, len), lineNum);
      break;
    }
    const end = nl > pos && buf[nl - 1] === 0x0d ? nl - 1 : nl;
    fn(buf.toString("utf8", pos, end), lineNum);
    pos = nl + 1;
  }
}

// The one reader of file content into lines, used by every line-based scan (definition lookup, line ranges and their hashes,
// the moved scan, the writer scan): the blob is decoded as UTF-8, "\n" and "\r\n" each end a line, a terminal line break ends
// the last line without starting another, and an empty blob has no lines. Line n of the result is line n of the file, so a
// reported line number always exists in the file at that revision.
function blobLines(buf) {
  const text = Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf);
  if (text === "") return [];
  const lines = text.split(/\r?\n/);
  if (/\n$/.test(text)) lines.pop();
  return lines;
}

// the 1-based line of the first match of re, or 0
function findDefinition(lines, re) {
  for (let i = 0; i < lines.length; i += 1) if (re.test(lines[i])) return i + 1;
  return 0;
}
// sha256 of lines first..first+length-1; callers hash only ranges that lie within the file
const rangeHash = (lines, first, length) => {
  if (first < 1 || first - 1 + length > lines.length) throw new Error(`range ${first}+${length} is outside a ${lines.length}-line file`);
  return sha256(lines.slice(first - 1, first - 1 + length).join("\n"));
};
const lengthOf = (range) => range[1] - range[0] + 1;
// A Coverage.json range checked against the file at the revision it names: { lines, at, length } or { reason }. `fileLines` is
// the file's blobLines there (null when the path is not a file at rev); the range must start on the definition's first match
// and end on a line that exists.
function locateRange(fileLines, re, it, file, range, rev) {
  const r8 = rev.slice(0, 8);
  if (!fileLines) return { reason: `Coverage.json item ${it.symbol}: ${file} not found at ${r8}` };
  const at = findDefinition(fileLines, re);
  if (!at) return { reason: `Coverage.json item ${it.symbol}: definition not found in ${file} at ${r8}` };
  if (at !== range[0]) return { reason: `Coverage.json item ${it.symbol}: definition is at line ${at}, not ${range[0]}, at ${r8}` };
  if (range[1] > fileLines.length) {
    return { reason: `Coverage.json item ${it.symbol}: lines ${range[0]}-${range[1]} end past the last line of ${file} (${fileLines.length}) at ${r8}` };
  }
  return { lines: fileLines, at, length: lengthOf(range) };
}
// an own property of obj (a repo alias such as "constructor" never resolves to an inherited Object member), or undefined
const own = (obj, key) => (isObj(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined);

// ---- coverageState ----

// per returned state: the located covered ranges at HEAD and the file scan, for driftReport (kept off the plain result)
const INTERNAL = new WeakMap();

// One pass validates every repository-dependent value of every item at the commit it names, before anything is hashed or
// scanned: the path is a file there, the definition is on the range's first line, and the range ends within the file
// (line counts by blobLines). A value that fails is a finding (the entry is stale); it is never clamped or skipped.
// Returns { located: [{ it, c, re, synced?, head?, candidate?, renamedFrom? }] } in item order, or { reason }.
function validateItems(coverage, ctx, fileAt) {
  const located = [];
  for (const it of coverage.items) {
    const c = ctx(it.repo);
    const re = new RegExp(it.definition);
    let v;
    if (it.pending) {
      // added for a resync: validated at HEAD with its own lines
      v = locateRange(fileAt(c, c.head, it.path), re, it, it.path, it.lines, c.head);
      if (v.reason) return { reason: v.reason };
      located.push({ it, c, re, head: v });
      continue;
    }
    const synced = locateRange(fileAt(c, c.synced, it.path), re, it, it.path, it.lines, c.synced);
    if (synced.reason) return { reason: synced.reason };
    // at HEAD, the item's path, or the path it was renamed to since synced
    let candidate = it.path; let renamedFrom = null;
    if (!fileAt(c, c.head, it.path)) {
      const rn = c.renames();
      if (rn.reason) return { reason: rn.reason };
      const to = rn.renames.get(it.path);
      if (to) { candidate = to; renamedFrom = it.path; }
    }
    let head = null;
    if (it.head_lines) {
      // a restated range is validated at HEAD like a pending item: its definition must be there, never reported unlocated
      head = locateRange(fileAt(c, c.head, candidate), re, it, candidate, it.head_lines, c.head);
      if (head.reason) return { reason: head.reason };
    }
    located.push({ it, c, re, synced, head, candidate, renamedFrom });
  }
  // a writer exclusion names a line of the HEAD scan: its (canonical) path must be a regular file at that HEAD, or it is stale
  for (const [i, x] of (coverage.excluded_writers ?? []).entries()) {
    const c = ctx(x.repo);
    if (!fileAt(c, c.head, x.path)) return { reason: `Coverage.json excluded_writers ${i}: ${x.path} not found at ${c.head.slice(0, 8)}` };
  }
  return { located };
}

export function coverageState(input, repoPaths, options = {}) {
  const head = isObj(options) ? options.head : undefined;
  if (head !== undefined && !isObj(head)) return { reason: "coverage head must map repo aliases to revisions" };
  // the one validation, before any git read: from here on every path is canonical
  const checked = checkCoverage(input);
  if (checked.reason) return { reason: checked.reason };
  const { coverage } = checked;
  // alias-keyed: every alias is defined as an own data property, so "__proto__" or "constructor" is an ordinary key
  const repos = {};
  for (const [alias, r] of Object.entries(coverage.repos)) {
    const repo = own(repoPaths, alias);
    if (!nonBlank(repo)) return { reason: `Coverage.json repos.${alias} has no repo path` };
    const s8 = r.synced.slice(0, 8);
    const synced = commitObject(repo, r.synced);
    if (!synced) return { reason: `Coverage.json repos.${alias}.synced ${s8} is not a commit of ${alias}` };
    const headRev = own(head, alias) ?? "HEAD";
    if (!nonBlank(headRev)) return { reason: `Coverage.json repos.${alias}: HEAD is not a revision` };
    const headSha = commitOf(repo, headRev);
    if (!headSha) return { reason: `Coverage.json repos.${alias}: HEAD ${headRev.slice(0, 8)} is not a commit of ${alias}` };
    Object.defineProperty(repos, alias, { value: { synced, head: headSha }, enumerable: true, writable: true, configurable: true });
  }

  // per repo, lazily: the renames since synced and tree listing at HEAD (blobs are streamed file-by-file, never held in RAM)
  const cache = new Map();
  const ctx = (alias) => {
    if (!cache.has(alias)) {
      const repo = own(repoPaths, alias);
      const { synced, head: h } = own(repos, alias);
      let renames = null; let treeBlobs = null;
      cache.set(alias, {
        repo, synced, head: h,
        renames: () => (renames ??= renamesBetween(repo, synced, h)),
        treeBlobs: () => (treeBlobs ??= listTreeBlobs(repo, h, alias)),
        forEachFile: (scanOpts, onFile) => forEachTreeFile(repo, h, alias, scanOpts, onFile, (treeBlobs ??= listTreeBlobs(repo, h, alias))),
        fileCache: new Map(),
      });
    }
    return cache.get(alias);
  };
  const fileAt = (c, rev, file) => {
    const key = `${rev}:${file}`;
    if (!c.fileCache.has(key)) { const t = showFile(c.repo, rev, file); c.fileCache.set(key, t); }
    return c.fileCache.get(key);
  };

  const v = validateItems(coverage, ctx, fileAt);
  if (v.reason) return { reason: v.reason };
  const { located } = v;

  const items = [];
  const pendingMovesByRepo = new Map();
  for (const { it, c, re, synced, head, candidate, renamedFrom } of located) {
    const out = { repo: it.repo, path: it.path, symbol: it.symbol, synced_sha256: null, head_sha256: null, head_path: null, head_line: null, drift: null };

    if (it.pending) {
      Object.assign(out, { head_sha256: rangeHash(head.lines, head.at, head.length), head_path: it.path, head_line: head.at, drift: "pending", length: head.length });
      items.push(out);
      continue;
    }

    out.synced_sha256 = rangeHash(synced.lines, synced.at, synced.length);

    // at HEAD: a restated range (head_lines) was located above; otherwise the definition's first match in the candidate file,
    // covering the synced length. A range that no longer fits in the file at HEAD is a change, never a truncated hash.
    const headLines = head ? head.lines : fileAt(c, c.head, candidate);
    const hAt = head ? head.at : (headLines ? findDefinition(headLines, re) : 0);
    if (hAt) {
      const headLength = head ? head.length : synced.length;
      const fits = hAt - 1 + headLength <= headLines.length;
      out.head_sha256 = fits ? rangeHash(headLines, hAt, headLength) : null;
      out.head_path = candidate;
      out.head_line = hAt;
      out.length = fits ? headLength : headLines.length - hAt + 1;
      const changed = !fits || out.head_sha256 !== out.synced_sha256;
      if (renamedFrom) {
        out.drift = changed ? "changed" : "renamed";
        if (changed) out.renamed_from = renamedFrom;
      } else out.drift = changed ? "changed" : null;
      items.push(out);
      continue;
    }

    // not in its file (or the file's rename): queue for one streaming MOVE_SCAN pass per repo
    items.push(out);
    if (!pendingMovesByRepo.has(it.repo)) pendingMovesByRepo.set(it.repo, { c, list: [] });
    pendingMovesByRepo.get(it.repo).list.push({ out, re, synced, candidate, headLines, found: null });
  }

  for (const { c, list } of pendingMovesByRepo.values()) {
    let remaining = list.length;
    const scan = c.forEachFile(MOVE_SCAN, (filePath, body) => {
      if (remaining === 0) return;
      const active = list.filter((m) => !m.found && !(filePath === m.candidate && m.headLines));
      if (active.length === 0) return;
      let fileLines = null;
      forEachBlobLine(body, (line, lineNum) => {
        if (remaining === 0) return;
        for (const m of active) {
          if (m.found || !m.re.test(line)) continue;
          if (m.synced.length === 1) {
            if (sha256(line) === m.out.synced_sha256) {
              m.found = { path: filePath, line: lineNum };
              remaining -= 1;
            }
            continue;
          }
          fileLines ??= blobLines(body);
          if (lineNum - 1 + m.synced.length > fileLines.length) continue;
          if (rangeHash(fileLines, lineNum, m.synced.length) === m.out.synced_sha256) {
            m.found = { path: filePath, line: lineNum };
            remaining -= 1;
          }
        }
      });
    });
    if (scan.reason) return { reason: scan.reason };
    for (const m of list) {
      if (m.found) Object.assign(m.out, { head_sha256: m.out.synced_sha256, head_path: m.found.path, head_line: m.found.line, drift: "moved", length: m.synced.length });
      else m.out.drift = "unlocated";
    }
  }

  // the covered range length is internal: kept off the returned items
  const ranges = items.filter((i) => i.head_path).map((i) => ({ repo: i.repo, path: i.head_path, first: i.head_line, last: i.head_line + i.length - 1 }));
  for (const i of items) delete i.length;
  const state = { repos, items };
  INTERNAL.set(state, { coverage, ranges, forEachWriterFile: (alias, onFile) => ctx(alias).forEachFile(WRITER_SCAN, onFile) });
  return state;
}

// ---- driftReport ----

export function driftReport(input, repoPaths, options = {}) {
  const state = coverageState(input, repoPaths, options);
  if (state.reason) return { reason: state.reason };
  const lines = [];
  for (const i of state.items) {
    if (i.drift === "renamed") lines.push(`renamed ${i.path} -> ${i.head_path}`);
    else if (i.drift === "moved") lines.push(`moved ${i.symbol} -> ${i.head_path}:${i.head_line}`);
    else if (i.drift === "unlocated") lines.push(`unlocated ${i.symbol}`);
    else if (i.drift === "changed") {
      if (i.renamed_from) lines.push(`renamed ${i.renamed_from} -> ${i.head_path}`);
      lines.push(`changed ${i.symbol} ${i.head_path}:${i.head_line}`);
    } else if (i.drift === "pending") lines.push(`pending ${i.symbol} ${i.head_path}:${i.head_line}`);
  }

  const { coverage, ranges, forEachWriterFile } = INTERNAL.get(state);
  const excluded = coverage.excluded_writers ?? [];
  const writersSpec = coverage.writers ?? [];
  const writers = [];
  if (writersSpec.length > 0) {
    const rangesByFile = new Map();
    for (const r of ranges) {
      const k = `${r.repo}\0${r.path}`;
      let arr = rangesByFile.get(k);
      if (!arr) { arr = []; rangesByFile.set(k, arr); }
      arr.push(r);
    }
    const excludedByFile = new Map();
    for (const x of excluded) {
      const k = `${x.repo}\0${x.path}`;
      let set = excludedByFile.get(k);
      if (!set) { set = new Set(); excludedByFile.set(k, set); }
      set.add(x.text.trim());
    }
    // Group writers by repo (preserving first-seen repo order for error ordering) and stream each repo once.
    const byRepo = new Map();
    const matchesByWriter = writersSpec.map(() => []);
    for (const [idx, w] of writersSpec.entries()) {
      let group = byRepo.get(w.repo);
      if (!group) { group = []; byRepo.set(w.repo, group); }
      group.push({ idx, repo: w.repo, re: new RegExp(w.pattern) });
    }
    for (const [repoAlias, group] of byRepo) {
      const scan = forEachWriterFile(repoAlias, (filePath, body) => {
        const key = `${repoAlias}\0${filePath}`;
        const fileRanges = rangesByFile.get(key);
        const fileExcluded = excludedByFile.get(key);
        forEachBlobLine(body, (text, n) => {
          let trimmed = null;
          for (const g of group) {
            if (!g.re.test(text)) continue;
            if (fileRanges && fileRanges.some((r) => n >= r.first && n <= r.last)) continue;
            if (fileExcluded) {
              trimmed ??= text.trim();
              if (fileExcluded.has(trimmed)) continue;
            }
            matchesByWriter[g.idx].push({ repo: repoAlias, path: filePath, line: n });
          }
        });
      });
      if (scan.reason) return { reason: scan.reason };
    }
    const seen = new Set();
    for (const list of matchesByWriter) {
      for (const m of list) {
        const key = `${m.repo}\0${m.path}\0${m.line}`;
        if (seen.has(key)) continue;
        seen.add(key);
        writers.push(m);
        lines.push(`new writer ${m.path}:${m.line}`);
      }
    }
  }
  return { lines, findings: lines.length, writers, state };
}

// ---- CLI ----

function isMain() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

const USAGE = "usage: guard-maintain.mjs (report | resync) <model-dir> [--repo <alias>=<path>]...\n"
  + "       guard-maintain.mjs entries <specs-dir> <slug>\n";

class UsageError extends Error {}

// the alias -> absolute path map of the --repo flags, or { repo: <toplevel of the model dir> } without any
function repoPathsOf(modelDir, flags) {
  const paths = {};
  if (flags.length === 0) {
    const r = git(modelDir, ["rev-parse", "--show-toplevel"]);
    if (r.status !== 0 || r.error) throw new UsageError(`${modelDir} is not inside a git repo; name the repos with --repo <alias>=<path>`);
    Object.defineProperty(paths, "repo", { value: r.stdout.replace(/\n$/, ""), enumerable: true });
    return paths;
  }
  for (const f of flags) {
    const eq = f.indexOf("=");
    const alias = eq > 0 ? f.slice(0, eq) : "";
    const p = eq > 0 ? f.slice(eq + 1) : "";
    if (alias === "" || p === "") throw new UsageError(`--repo needs <alias>=<path>, got ${f}`);
    if (!ALIAS_RE.test(alias)) throw new UsageError(`--repo alias ${alias} must be letters, digits, . _ - (starting with a letter or digit)`);
    if (Object.hasOwn(paths, alias)) throw new UsageError(`--repo ${alias} given twice`);
    Object.defineProperty(paths, alias, { value: path.resolve(p), enumerable: true });
  }
  return paths;
}

// report and resync arguments: { modelDir, repoPaths }
function parseModelArgs(args) {
  let modelDir = null; const flags = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--repo") {
      if (i + 1 >= args.length) throw new UsageError("--repo needs <alias>=<path>");
      flags.push(args[i += 1]);
    } else if (a.startsWith("--repo=")) flags.push(a.slice("--repo=".length));
    else if (a.startsWith("--")) throw new UsageError(`unknown option ${a}`);
    else if (a === "") throw new UsageError("<model-dir> is empty");
    else if (modelDir === null) modelDir = a;
    else throw new UsageError(`unexpected argument ${a}`);
  }
  if (modelDir === null) throw new UsageError("missing <model-dir>");
  modelDir = path.resolve(modelDir);
  if (!fs.statSync(modelDir, { throwIfNoEntry: false })?.isDirectory()) throw new UsageError(`${modelDir} is not a directory`);
  return { modelDir, repoPaths: repoPathsOf(modelDir, flags) };
}

// the raw text and parsed Coverage.json of the model dir, checked (a reason is thrown as a UsageError: exit 2)
function loadCoverage(modelDir) {
  const r = readCoverage(modelDir);
  if (r.absent) throw new UsageError(`no Coverage.json in ${modelDir}`);
  if (r.reason) throw new UsageError(r.reason);
  // the raw parse, so resync keeps every key as it was written
  const text = fs.readFileSync(path.join(modelDir, "Coverage.json"), "utf8");
  return { text, raw: JSON.parse(text) };
}

// Coverage.json parsed with every number kept as its source text (JSON.rawJSON), so a key resync does not rewrite is
// written back exactly as it was, an integer above 2^53 included
function parseKeepingNumbers(text) {
  return JSON.parse(text, (key, value, context) => (typeof value === "number" ? JSON.rawJSON(context.source) : value));
}

function cmdReport(args, out) {
  const { modelDir, repoPaths } = parseModelArgs(args);
  const { raw } = loadCoverage(modelDir);
  const rep = driftReport(raw, repoPaths);
  if (rep.reason) throw new UsageError(rep.reason);
  for (const l of rep.lines) out(l);
  out(`drift: ${rep.findings} finding(s)`);
  return rep.findings === 0 ? 0 : 1;
}

function cmdResync(args, out) {
  const { modelDir, repoPaths } = parseModelArgs(args);
  const { text, raw } = loadCoverage(modelDir);
  const rep = driftReport(raw, repoPaths);
  if (rep.reason) throw new UsageError(rep.reason);
  const { state } = rep;

  // what blocks a resync: an unlocated item, a changed item whose range was not restated, an unacknowledged new writer
  const blocking = [];
  state.items.forEach((i, n) => {
    if (i.drift === "unlocated") blocking.push(`unlocated ${i.symbol}`);
    else if (i.drift === "changed" && raw.items[n].head_lines === undefined) {
      if (i.renamed_from) blocking.push(`renamed ${i.renamed_from} -> ${i.head_path}`);
      blocking.push(`changed ${i.symbol} ${i.head_path}:${i.head_line}`);
    }
  });
  for (const w of rep.writers) blocking.push(`new writer ${w.path}:${w.line}`);
  if (blocking.length > 0) {
    for (const l of blocking) out(l);
    out("resync refused: resolve these in Coverage.json first");
    return 1;
  }

  const keep = parseKeepingNumbers(text);
  const next = { ...keep, repos: {}, items: [] };
  for (const [alias, r] of Object.entries(keep.repos)) {
    Object.defineProperty(next.repos, alias, { value: { ...r, synced: own(state.repos, alias).head }, enumerable: true, writable: true, configurable: true });
  }
  next.items = raw.items.map((it, n) => {
    const s = state.items[n];
    const o = { ...keep.items[n] };
    if (s.drift === "renamed" || s.drift === "moved" || (s.drift === "changed" && s.renamed_from)) o.path = s.head_path;
    if (it.head_lines !== undefined) o.lines = [...keep.items[n].head_lines];
    else if (!it.pending) o.lines = [s.head_line, s.head_line + lengthOf(it.lines) - 1];
    delete o.pending;
    delete o.head_lines;
    return o;
  });

  // the new coverage must validate at the commits it is now synced to; a moved item found at a later definition match of its
  // file would not (a range starts on the definition's first match), so it is refused rather than written
  const heads = {};
  for (const [alias, r] of Object.entries(state.repos)) Object.defineProperty(heads, alias, { value: r.head, enumerable: true });
  const written = `${JSON.stringify(next, null, 2)}\n`;
  const check = coverageState(JSON.parse(written), repoPaths, { head: heads });
  if (check.reason) throw new UsageError(`resync refused: the resynced Coverage.json would not validate: ${check.reason}`);

  const file = path.join(modelDir, "Coverage.json");
  // the file must still hold what was checked: a concurrent edit is never overwritten
  if (fs.readFileSync(file, "utf8") !== text) throw new UsageError("Coverage.json changed during the resync; run it again");
  const tmp = path.join(modelDir, `.Coverage.json.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(tmp, written, { flag: "wx" });
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* not created */ }
    throw err;
  }
  for (const [alias, r] of Object.entries(state.repos)) out(`resynced ${alias} ${r.synced.slice(0, 8)} -> ${r.head.slice(0, 8)}`);
  return 0;
}

function cmdEntries(args, out) {
  if (args.length !== 2 || args.some((a) => a.startsWith("--"))) throw new UsageError("entries needs <specs-dir> <slug>");
  const [specsDir, slug] = args;
  if (!fs.statSync(specsDir, { throwIfNoEntry: false })?.isDirectory()) throw new UsageError(`${specsDir} is not a directory`);
  if (!SLUG_RE.test(slug)) throw new UsageError(`not a slug: ${slug}`);
  const KI = /^KI-(\d+)$/;
  const dirsIn = (dir) => {
    try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && KI.test(d.name)).map((d) => d.name); } catch { return []; }
  };
  const found = new Set();
  const guards = path.join(specsDir, `${slug}.guards`);
  for (const ki of dirsIn(guards)) {
    if (fs.statSync(path.join(guards, ki, "Coverage.json"), { throwIfNoEntry: false })?.isFile()) found.add(ki);
  }
  const evidence = path.join(specsDir, `${slug}.guards.evidence`);
  for (const ki of dirsIn(evidence)) {
    if (found.has(ki)) continue;
    let attempts = [];
    try { attempts = fs.readdirSync(path.join(evidence, ki), { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { /* unreadable */ }
    for (const a of attempts) {
      let r;
      try { r = JSON.parse(fs.readFileSync(path.join(evidence, ki, a.name, "result.json"), "utf8")); } catch { continue; }
      if (isObj(r) && r.coverage !== undefined && r.coverage !== null) { found.add(ki); break; }
    }
  }
  // by KI number exactly (BigInt, never a float), then by name, so KI-01 and KI-1 keep one order
  const byNumber = (a, b) => {
    const x = BigInt(KI.exec(a)[1]); const y = BigInt(KI.exec(b)[1]);
    if (x !== y) return x < y ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  };
  for (const ki of [...found].sort(byNumber)) out(ki);
  return 0;
}

function main(argv) {
  const out = (l) => process.stdout.write(`${l}\n`);
  const [cmd, ...args] = argv;
  const run = { report: cmdReport, resync: cmdResync, entries: cmdEntries }[cmd];
  if (!Object.hasOwn({ report: 1, resync: 1, entries: 1 }, cmd ?? "")) {
    process.stderr.write(USAGE);
    return 2;
  }
  try { return run(args, out); } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`${err.message}\n`);
      return 2;
    }
    process.stderr.write(`guard-maintain: ${err?.stack ?? err}\n`);
    return 2;
  }
}

if (isMain()) process.exitCode = main(process.argv.slice(2));
