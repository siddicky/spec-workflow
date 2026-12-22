#!/usr/bin/env node
// import-environment <repo> --from <source> — copy the environment recipe (<source>/.spec-ralph/environment.json) of another
// checkout of the same repository (one that shares a root commit) into <repo>, changing only its `base_branch` to the branch
// <repo> is on. The copy is never approved: the operator approves it afterwards with /spec-environment (a full-pass trial) or
// bin/approve-environment.mjs. Secret files are never read, stat'ed or copied from the source; the source checkout is never
// written. Nothing is overwritten: an existing or tracked recipe, an approval record for the target or a detached HEAD refuses.
//
//   import-environment.mjs <repo> --from <source>
//   REVIEW_TRACKER_STATE_DIR            state dir (default ${XDG_STATE_HOME:-~/.local/state}/review-tracker)
//
// Every file access goes through the synchronous functions of the default `fs` object and every process through `git()`
// below, which hands each query to environment.mjs gitExact: the one place in either file that starts a process
// (cp.spawnSync on the default child_process object), so a test can observe all of them.
//
// Exit: 0 imported, 1 refused (nothing written, or what was written removed again), 2 usage error.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import {
  RECIPE_DIR, RECIPE_FILE, stateDirFor, recipeRoot, recipeRootInfo, recipeTracked, excludeRecipeDir, planExcludeRecipeDir, secretFilesOf,
  approvalFile, importFile, writeImportRecord, readApprovalRecord, AmbiguousGitOutput, GitFailed, gitExact, gitValue, isGitAbsent,
} from "../server/environment.mjs";
import { nativePath, readIfExists } from "../server/native-fs.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// This command's one git helper. It starts no process itself: every query goes to environment.mjs gitExact, the single git
// spawn site, with its exit contract: the exact stdout bytes on exit 0, a GitAbsent only for a status listed in okExits, and a
// GitFailed throw (with git's stderr) on any other exit, a signal or a spawn error. Its output stays bytes: a value is decoded
// only by exactText below, which refuses what it cannot keep exactly.
const git = (dir, args, okExits = []) => gitExact(args, { cwd: dir, okExits });

// bytes -> the string they spell in UTF-8, or null when they are not valid UTF-8 (never a replacement character)
const exactText = (bytes) => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes ?? Buffer.alloc(0));
  } catch {
    return null;
  }
};

// git output of one value followed by exactly one "\n" -> that value, untrimmed; anything else (no newline, a second line, a
// "\r", bytes that are not UTF-8) -> null
const oneLine = (bytes) => {
  const text = exactText(bytes);
  if (text === null || !text.endsWith("\n")) return null;
  const value = text.slice(0, -1);
  return /[\n\r]/.test(value) ? null : value;
};

// the root commits of a checkout's HEAD: each line of `git rev-list` must be exactly one object id. A failing rev-list (no
// HEAD, a corrupt repository) throws GitFailed and output that is not one id per line throws AmbiguousGitOutput: neither is
// read as "no root commits". An empty list never matches.
export function rootCommits(dir) {
  const query = ["rev-list", "--max-parents=0", "HEAD"];
  const text = exactText(git(dir, query));
  if (text === "") return [];
  if (text === null || !text.endsWith("\n")) throw new AmbiguousGitOutput(dir, query.join(" "));
  const ids = text.slice(0, -1).split("\n");
  if (!ids.every((id) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id))) throw new AmbiguousGitOutput(dir, query.join(" "));
  return ids;
}

// The branch HEAD names, exactly as git stores it, or null. `symbolic-ref --short` is the detached-HEAD check; the name itself
// comes from the full ref minus "refs/heads/", because git shortens a name that is ambiguous with another ref (a tag of the
// same name) to "heads/<name>", which is not the branch.
// `symbolic-ref -q` exits 1, silently, when HEAD is not a symbolic ref (detached), as git documents; any other non-zero
// status is a failure (GitFailed), not "detached".
function currentBranch(dir) {
  const short = git(dir, ["symbolic-ref", "--short", "-q", "HEAD"], [1]);
  if (isGitAbsent(short)) return null;
  if (oneLine(short) === null) return null;
  const ref = oneLine(git(dir, ["symbolic-ref", "-q", "HEAD"]));
  if (ref === null || !ref.startsWith("refs/heads/") || ref === "refs/heads/") return null;
  return ref.slice("refs/heads/".length);
}

// a path git reports on one line each (recipeRoot reads rev-parse output by lines) cannot hold a line break or other control
// character and still be read back exactly
const hasControl = (s) => /[\u0000-\u001f\u007f]/.test(s);

function parseArgs(argv) {
  const problems = [];
  let repo = null;
  let from = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--from") {
      if (i + 1 >= argv.length) problems.push("--from needs a value");
      else from = argv[++i];
    } else if (a.startsWith("--from=")) from = a.slice("--from=".length);
    else if (a.startsWith("--")) problems.push(`unknown argument ${a}`);
    else if (repo === null) repo = a;
    else problems.push(`unexpected argument ${a}`);
  }
  if (!problems.length && repo === null) problems.push("missing the repo path");
  if (!problems.length && (from === null || from === "")) problems.push("missing --from <path to another checkout of this repository>");
  return { repo, from, problems };
}

// ---- the top-level "base_branch" value, found by a depth-tracking scan of the JSON text

// -> index just past the string literal that starts at text[i] (a '"'), or -1
function stringEnd(text, i) {
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === "\\") { j++; continue; }
    if (text[j] === '"') return j + 1;
  }
  return -1;
}
const isWs = (c) => c === " " || c === "\t" || c === "\n" || c === "\r";

// -> { keys: [{ start, end, isString }] } for each top-level key spelled "base_branch" (after JSON decoding), or { problem }
export function findTopLevelBaseBranch(text) {
  let i = 0;
  while (i < text.length && (isWs(text[i]) || text[i] === "﻿")) i++;
  if (text[i] !== "{") return { problem: "the recipe's top level is not a JSON object" };
  const keys = [];
  let depth = 0;
  // at depth 1: "key" (expecting a key), "colon", "value" (expecting a value), "after" (after a value)
  let state = "key";
  let currentKey = null;
  for (; i < text.length; i++) {
    const c = text[i];
    if (isWs(c)) continue;
    if (c === '"') {
      const end = stringEnd(text, i);
      if (end < 0) return { problem: "the recipe has an unterminated string" };
      if (depth === 1) {
        if (state === "key") {
          try { currentKey = JSON.parse(text.slice(i, end)); } catch { return { problem: "the recipe has an invalid key" }; }
          state = "colon";
        } else if (state === "value") {
          if (currentKey === "base_branch") keys.push({ start: i, end, isString: true });
          state = "after";
        }
      }
      i = end - 1;
      continue;
    }
    if (c === "{" || c === "[") {
      if (depth === 1 && state === "value") {
        if (currentKey === "base_branch") keys.push({ start: i, end: i, isString: false });
        state = "after";
      }
      depth++;
      continue;
    }
    if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) break;
      continue;
    }
    if (depth !== 1) continue;
    if (c === ":") { state = "value"; continue; }
    if (c === ",") { state = "key"; currentKey = null; continue; }
    // a literal (number, true, false, null) as a top-level value
    if (state === "value") {
      if (currentKey === "base_branch") keys.push({ start: i, end: i, isString: false });
      state = "after";
    }
  }
  return { keys };
}

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
// before the write: only ENOENT means absent; any other error (EACCES, ELOOP, EIO) throws, and the import refuses
const lstatOrNull = (p) => {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if (e?.code === "ENOENT") return null;
    throw e;
  }
};

// Is the secret entry (a normalized relative path) present under root without leaving it? Each component is lstat'ed from root
// down and a symlink anywhere along the path, the last component included, counts as "not present": it is never followed, so
// no call can reach a file outside the checkout (the source's secret through a symlinked directory). root is a resolved
// checkout, so the first lstat is of a real directory's child. An lstat error other than ENOENT throws, and the import refuses.
function presentUnder(root, entry) {
  const parts = entry.split("/");
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    const st = lstatOrNull(cur);
    if (!st || st.isSymbolicLink()) return false;
    if (i < parts.length - 1 && !st.isDirectory()) return false;
  }
  return true;
}

const within = (dir, p) => {
  const rel = path.relative(dir, p);
  // outside only when the relative path is ".." itself, begins with the ".." component, or is on another root; a name that
  // merely starts with two dots ("..cache") is a child
  return rel === "" || !(rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel));
};

// The rule: the import never changes the source checkout's git state. Every path it will create, replace or remove is compared,
// by identity and not by spelling, with the paths the source's git reads: its info/exclude (as git names it, followed through
// every symlink hop, a dangling one included), its git directory and its common directory.
//
// A path's identity is the device and inode of its nearest existing ancestor (resolved through every symlink) plus the
// components below it, which do not exist. Only those remaining components are compared after Unicode NFC normalization and
// toLowerCase (`.git/INFO/exclude` with `.git/info` absent is `.git/info/exclude`); existing components are matched by device and
// inode alone, so on a case-sensitive volume a directory spelled `TARGET` that does not exist is not the existing `target`.
// A refusal that was not needed (a missing name that differs only by case) is acceptable; a write into the source is not.
const MAX_LINK_HOPS = 40;
const fold = (s) => s.normalize("NFC").toLowerCase();
const idOf = (st) => `${st.dev}:${st.ino}`;
const idOfOrRoot = (p) => {
  try {
    return idOf(fs.statSync(p));
  } catch (e) {
    if (e?.code === "ENOENT") return p;
    throw e;
  }
};

// -> { chain: [{ id, name }], rest: [name] } for an absolute path. Walks it component by component like the OS: a symlink is
// read with fs.readlinkSync and followed (the last component included, and when its target does not exist), ".." leaves the
// resolved directory, never a spelled one. At most 40 hops: a loop or a longer chain throws ELOOP (a refusal). Any error but
// ENOENT is thrown. A ".." after a component that does not exist throws ENOENT, as the OS answers.
export function resolveIdentity(p) {
  let hops = 0;
  let chain = [{ id: idOfOrRoot(path.sep), name: "" }];
  let cur = path.sep;
  const rest = [];
  let todo = String(p).split(path.sep).filter((c) => c !== "");
  while (todo.length) {
    const c = todo.shift();
    if (c === ".") continue;
    if (c === "..") {
      if (rest.length) throw Object.assign(new Error(`${JSON.stringify(p)} has a ".." after a directory that does not exist`), { code: "ENOENT" });
      if (chain.length > 1) {
        chain = chain.slice(0, -1);
        cur = path.dirname(cur);
      }
      continue;
    }
    if (rest.length) {
      rest.push(c);
      continue;
    }
    const next = path.join(cur, c);
    // readlink tells a symlink (whatever it points at, a missing target included) from a name that exists and is not one (EINVAL)
    // and from one that does not exist (ENOENT); an existing name's identity is then its own stat. Nothing else is read or lstat'ed.
    let link = null;
    try {
      link = fs.readlinkSync(next);
    } catch (e) {
      if (e?.code === "ENOENT") {
        rest.push(c);
        continue;
      }
      if (e?.code !== "EINVAL") throw e;
    }
    if (link !== null) {
      if (++hops > MAX_LINK_HOPS) throw Object.assign(new Error(`${p} passes more than ${MAX_LINK_HOPS} symbolic links`), { code: "ELOOP" });
      if (path.isAbsolute(link)) {
        chain = chain.slice(0, 1);
        cur = path.sep;
      }
      todo = link.split(path.sep).filter((x) => x !== "").concat(todo);
      continue;
    }
    // readlink answered EINVAL: the name is not a symlink, so its own lstat is its identity and nothing it names is followed
    chain = [...chain, { id: idOf(fs.lstatSync(next)), name: c }];
    cur = next;
  }
  return { chain, rest };
}

// Identity is the device and inode of the nearest existing ancestor (the last chain element) plus the components below it, which
// do not exist; only those remaining components are folded (NFC + toLowerCase). Existing components are matched by device and
// inode alone, so `TARGET` and `target` are one directory only when the volume resolves them to the same inode.
const lastOf = (r) => r.chain[r.chain.length - 1];
const foldedRest = (r) => r.rest.map(fold);
const sameIdentity = (a, b) => {
  if (lastOf(a).id !== lastOf(b).id) return false;
  const u = foldedRest(a);
  const v = foldedRest(b);
  return u.length === v.length && u.every((n, k) => n === v[k]);
};
// a lies inside dir (or is it): dir's nearest existing ancestor is on a's chain and nothing of dir's missing rest is left over,
// or both end at the same existing ancestor and dir's folded rest starts a's folded rest
const insideIdentity = (a, dir) => {
  const d = lastOf(dir);
  if (dir.rest.length === 0) return a.chain.some((x) => x.id === d.id);
  if (lastOf(a).id !== d.id) return false;
  const u = foldedRest(a);
  const v = foldedRest(dir);
  return v.length <= u.length && v.every((n, k) => n === u[k]);
};

// Every entry the write step creates, replaces or removes, as { path, label }: the one list the pre-write guard checks and the
// writers follow. The recipe directory is listed whether or not it exists (a write lands inside it); each directory the writers
// will create (recipeDirs, excludePlan.dirs) is listed by itself, because creating a directory can make a path that was dangling
// resolve (a source exclude symlink pointing at a missing directory of the target).
function writtenEntries({ dir, recipeDirs, targetRecipe, tmp, excludePlan, importRecord, importTmp, importDirs = [] }) {
  const entries = [{ path: dir, label: "the recipe directory" }];
  for (const d of recipeDirs) if (d !== dir) entries.push({ path: d, label: "a directory the import creates" });
  entries.push({ path: targetRecipe, label: "the recipe" }, { path: tmp, label: "the recipe's temp file" });
  for (const d of importDirs) entries.push({ path: d, label: "a directory the import creates for the provenance record" });
  entries.push(
    { path: path.dirname(importRecord), label: "the import record directory" },
    { path: importRecord, label: "the import record" },
    { path: importTmp, label: "the import record's temp file" },
  );
  if (excludePlan !== null) {
    for (const d of excludePlan.dirs) entries.push({ path: d, label: "a directory the import creates for the git exclude file of the target" });
    entries.push(
      { path: excludePlan.file, label: "the git exclude file of the target" },
      { path: excludePlan.tmp, label: "the exclude file's temp file" },
    );
  }
  return entries;
}

// -> a description of why one of the `written` paths ({ path, label }) is a path the source's git reads, or null when none is.
// Also: a written path inside the source checkout is refused unless it lies inside a target checkout nested in the source (that
// target keeps its own paths, which are neither of the others); a source checkout nested in the target is never written under.
function sourceWriteConflict(written, source, target, { gitDir, common }) {
  const gitPath = (name) => {
    const r = gitValue(source, ["rev-parse", "--path-format=absolute", "--git-path", name]);
    if (r.ambiguous) throw new AmbiguousGitOutput(source, `rev-parse --git-path ${name}`);
    if (!path.isAbsolute(r.value)) throw new AmbiguousGitOutput(source, `rev-parse --git-path ${name} (not an absolute path)`);
    return r.value;
  };
  // the source's git dir and common dir exactly as git names them (rev-parse --git-dir, --git-common-dir: asked once, with the
  // root resolution), never derived from the location of a file inside them, which an environment variable can move
  const gitDirs = [...new Set([gitDir, common].filter((d) => d !== null))]
    .map((d) => ({ path: d, what: d === common ? "common directory" : "git directory", id: resolveIdentity(d) }));
  const excludePath = gitPath("info/exclude");
  const exclude = { path: excludePath, id: resolveIdentity(excludePath) };
  // git follows a symlinked exclude and names its target; the file the source's git dir holds under that name is named too
  const excludeName = path.join(common ?? gitDir, "info", "exclude");
  const excludeShown = excludeName === excludePath ? excludePath : `${excludeName} (git reads ${excludePath})`;
  // git names the file a symlinked exclude points at, so the reason also names the source's git directory it protects
  const protects = `; the source's git directory is ${gitDirs.map((d) => d.path).join(" and ")}`;
  for (const w of written) {
    const id = resolveIdentity(w.path);
    if (sameIdentity(id, exclude.id)) return `${w.label} ${w.path} lies inside the source: it is the source's own exclude file ${excludeShown}${protects}`;
    // the source's exclude lies at or below a written path: creating or replacing that path could make it resolve
    if (insideIdentity(exclude.id, id)) return `${w.label} ${w.path} is, or holds, the source's exclude file ${excludeShown}${protects}`;
    for (const d of gitDirs) {
      if (insideIdentity(id, d.id)) return `${w.label} ${w.path} lies inside the source's ${d.what} ${d.path}${protects}`;
    }
    const real = nativePath(w.path);
    // only a TARGET checkout nested in the source keeps its own paths; a source nested in the target is still the source
    if (within(source, real) && !(within(target, real) && within(source, target))) {
      return `${w.label} ${w.path} lies inside the source checkout ${source}${within(target, real) ? " (a source checkout nested in the target is still the source)" : " but outside the target"}${protects}`;
    }
  }
  return null;
}

// -> why `parent`, the already resolved directory of a path the import reads or writes in the target, is a directory of the
// source (naming both the directory and the source), or null. Decided by the directory alone: nothing is asked of the path's
// final component, so a file of the source under another name (a declared secret) is never resolved, stat'ed or read. A directory
// of a target checkout nested in the source keeps its own paths; a source checkout nested in the target is still the source.
function sourceDirectoryConflict(parent, source, target, { gitDir, common }) {
  const protects = `; the source's git directory is ${[...new Set([gitDir, common].filter((d) => d !== null && d !== undefined))].join(" and ")}`;
  if (within(source, parent) && !(within(target, parent) && within(source, target))) {
    return `lies inside the source checkout ${source} (its directory ${parent}${within(target, parent) ? ", a source checkout nested in the target" : ", outside the target"})${protects}`;
  }
  const id = resolveIdentity(parent);
  for (const d of [...new Set([gitDir, common].filter((x) => x !== null && x !== undefined))]) {
    if (insideIdentity(id, resolveIdentity(d))) return `lies inside the source's git directory ${d} (its directory ${parent})${protects}`;
  }
  return null;
}

// -> why the planned exclude update (planExcludeRecipeDir, which read the file once) cannot be written, or null. An existing
// file (a regular file: the plan refuses a symlink) must be writable in a writable directory; an absent one needs its nearest
// existing ancestor to be a writable directory (mkdir -p creates the rest). Nothing here reads the file's bytes again.
function excludeProblem({ file, existing }) {
  if (existing !== null) {
    try {
      fs.accessSync(file, fs.constants.W_OK);
    } catch (e) {
      return `${file} is not readable and writable (${e.code ?? e.message})`;
    }
    // the update writes a temp file beside it and renames it over it
    try {
      fs.accessSync(path.dirname(file), fs.constants.W_OK | fs.constants.X_OK);
    } catch (e) {
      return `${path.dirname(file)} is not writable (${e.code ?? e.message})`;
    }
    return null;
  }
  for (let up = path.dirname(file); ; up = path.dirname(up)) {
    const a = lstatOrNull(up);
    if (a) {
      let isDir = a.isDirectory();
      if (a.isSymbolicLink()) isDir = fs.statSync(up).isDirectory(); // an error other than ENOENT refuses (thrown)
      if (!isDir) return `${up} is not a directory`;
      try {
        fs.accessSync(up, fs.constants.W_OK | fs.constants.X_OK);
      } catch (e) {
        return `${up} is not writable (${e.code ?? e.message})`;
      }
      return null;
    }
    if (path.dirname(up) === up) return `no directory of ${file} exists`;
  }
}

// The command's logic; the streams and environment are arguments so a test can drive it. Synchronous throughout. -> the exit code
export function importEnvironment({ argv, stdout, stderr, env = process.env }) {
  const say = (s) => stdout.write(`${s}\n`);
  const err = (s) => stderr.write(`${s}\n`);
  const { repo, from, problems: usage } = parseArgs(argv);
  if (usage.length) {
    for (const p of usage) err(`import-environment: ${p}`);
    err("usage: import-environment.mjs <repo> --from <source>");
    return 2;
  }
  const refuse = (reason) => {
    err(`import-environment: refused: ${reason}; nothing was written`);
    return 1;
  };

  if (hasControl(repo) || hasControl(from)) {
    err("import-environment: refused: a checkout path holds a line break or control character, which git's line output cannot carry exactly; nothing was written");
    return 1;
  }
  // 1. the two checkouts and the state dir
  // recipeRoot throws when git's answer cannot be read exactly (a newline in a main checkout's path): never guess a directory
  // each argument as the OS resolves it (realpath(3)), never lexically: "link/.." names the symlink target's parent, as it
  // does for every syscall, so the checkout git answers for and the checkout the recipe is written to are one directory
  const realArg = (p, what) => {
    try {
      return { r: nativePath(p, { mustExist: true }) };
    } catch (e) {
      if (!e.code) throw e;
      return { problem: `the ${what} ${p} cannot be resolved (${e.code ?? e.message})` };
    }
  };
  // Steps 1-5 and the exclude precheck decide; nothing is written until they all pass. An fs error there that is not ENOENT
  // (EACCES, ELOOP, EIO) is a refusal, never read as "absent".
  let decided;
  try {
    decided = decide();
  } catch (e) {
    if (e instanceof AmbiguousGitOutput || e instanceof GitFailed) return refuse(e.message);
    if (e?.code) return refuse(`${e.message} (${e.code})`);
    throw e;
  }
  if (typeof decided === "string") return refuse(decided);
  const { target, source, stateDir, sourceBytes, importRecord, importTmp, importDirs, sourceApproval, targetRecipe, sourceRecipe, branch, out, fromBranch, dir, recipeDirs, tmp, excludePlan, missingSecrets } = decided;

  // 6. write: a temp file beside the recipe, then a hard link that fails when the recipe appeared meanwhile
  return write();

  // -> the decided values, or a refusal reason (a string)
  function decide() {
  const refuse = (reason) => reason;
  const repoReal = realArg(repo, "target");
  if (repoReal.problem) return refuse(repoReal.problem);
  const fromReal = realArg(from, "source");
  if (fromReal.problem) return refuse(fromReal.problem);
  let target;
  let source;
  let sourceInfo;
  try {
    target = recipeRoot(repoReal.r);
    sourceInfo = recipeRootInfo(fromReal.r);
    source = sourceInfo.root;
  } catch (e) {
    if (e instanceof AmbiguousGitOutput || e instanceof GitFailed) return refuse(e.message);
    throw e;
  }
  // the state dir as the OS resolves it (stateDirFor, native-fs.mjs nativePath); an unresolvable one refuses
  let stateDir;
  try {
    stateDir = stateDirFor(env);
  } catch (e) {
    if (!e?.code) throw e;
    return refuse(`the state dir cannot be resolved (${e.code}: ${e.message})`);
  }
  const targetRecipe = path.join(target, RECIPE_DIR, RECIPE_FILE);
  const sourceDir = path.join(source, RECIPE_DIR);
  const sourceRecipe = path.join(sourceDir, RECIPE_FILE);

  // 2. refusals, in order, before anything is written
  if (hasControl(target) || hasControl(source)) return refuse("a resolved checkout path holds a line break or control character, which git's line output cannot carry exactly");
  if (source === target) return refuse(`the source and the target are the same checkout (${target})`);
  // target, source and stateDir are resolved once, above; every helper below is handed the resolved value and resolves nothing again
  if (recipeTracked(target, { resolved: true })) return refuse(`git tracks ${RECIPE_DIR}/${RECIPE_FILE} in ${target} (the path is in the index); an approved recipe must not be tracked`);
  // the target's recipe directory first: a symlinked one could lead the recipe lstat below out of the target (into the source)
  const dir = path.join(target, RECIPE_DIR);
  const dirNow = lstatOrNull(dir);
  if (dirNow && (dirNow.isSymbolicLink() || !dirNow.isDirectory())) return refuse(`the target's ${dir} is not a real directory`);
  if (lstatOrNull(targetRecipe)) return refuse(`the target already has a recipe at ${targetRecipe}; it is never overwritten`);
  const record = approvalFile(stateDir, target, { resolved: true });
  // the plan's existence check; a false from it is confirmed by resolving the record's path natively, which throws on any
  // error but ENOENT (an unreadable environments/ dir would make existsSync answer false for a record that is there)
  const recordExists = fs.existsSync(record);
  if (!recordExists) nativePath(record);
  if (recordExists) {
    return refuse(
      `an approval record exists for this checkout at ${record}, and the import will not proceed while a record exists for this checkout: ` +
      `delete ${record} if that earlier approval should not stand, or create a recipe with /spec-environment ${target}`,
    );
  }
  const branch = currentBranch(target);
  if (branch === null) return refuse(`${target} is not on a branch git can name exactly (detached HEAD, or a name that is not UTF-8 or is ambiguous with another ref); check out the branch the builds start from`);
  const dirStat = lstatOrNull(sourceDir);
  if (!dirStat) return refuse(`the source has no recipe: ${sourceDir} does not exist`);
  if (dirStat.isSymbolicLink()) return refuse(`the source's ${RECIPE_DIR} is a symlink (${sourceDir}); only a real directory is read`);
  if (!dirStat.isDirectory()) return refuse(`the source's ${sourceDir} is not a directory`);
  const fileStat = lstatOrNull(sourceRecipe);
  if (!fileStat) return refuse(`the source has no recipe at ${sourceRecipe}`);
  if (fileStat.isSymbolicLink()) return refuse(`the source recipe is a symlink (${sourceRecipe}); only a regular file is read`);
  if (!fileStat.isFile()) return refuse(`the source recipe ${sourceRecipe} is not a regular file`);
  if (fileStat.nlink > 1) return refuse(`the source recipe ${sourceRecipe} has ${fileStat.nlink} hard links; only a file with one link is read`);

  // 3. the source recipe's bytes, read once (O_NOFOLLOW: a symlink swapped in after the lstat is not followed)
  let bytes;
  try {
    bytes = readIfExists(sourceRecipe, { flag: fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) });
  } catch (e) {
    return refuse(`the source recipe ${sourceRecipe} cannot be read (${e.code ?? e.message})`);
  }
  if (bytes === null) return refuse(`the source recipe ${sourceRecipe} disappeared before it was read`);
  const text = exactText(bytes);
  if (text === null || !Buffer.from(text, "utf8").equals(bytes)) {
    return refuse(`the source recipe ${sourceRecipe} is not valid UTF-8; it is copied byte for byte or not at all`);
  }
  let parsedSource;
  try {
    parsedSource = JSON.parse(text);
  } catch (e) {
    return refuse(`the source recipe ${sourceRecipe} is not valid JSON (${e.message})`);
  }
  // the source's approval record, read now (before any write) as the source recipe is: lstat first, a link is never opened
  // The record's parent directory is resolved first (it is not a secret path): one inside the source checkout may hold a link to
  // a source secret, so the record path is then never resolved, opened or stat'ed.
  const sourceRecordPath = approvalFile(stateDir, source, { resolved: true });
  const recordDir = nativePath(path.dirname(sourceRecordPath));
  if (within(source, recordDir)) {
    return refuse(`the source's approval record would be read at ${sourceRecordPath}, but its directory ${recordDir} lies inside the source checkout ${source}; the import never reads a path the source can link to a secret`);
  }
  let sourceApproval;
  try {
    sourceApproval = readApprovalRecord(stateDir, source, { resolved: true });
  } catch (e) {
    if (e?.code === "EUNSAFE") return refuse(e.message);
    throw e;
  }
  const targetRoots = rootCommits(target);
  const sourceRoots = new Set(rootCommits(source));
  if (!targetRoots.some((c) => sourceRoots.has(c))) {
    return refuse(`${source} and ${target} share no root commit: they are not checkouts of the same repository`);
  }

  // 4. replace only the string literal of the single top-level base_branch
  // a host mount's path means something else beside another checkout, and opting in is per checkout
  if (parsedSource !== null && typeof parsedSource === "object" && Object.hasOwn(parsedSource, "host_mounts")) {
    return refuse("the source recipe has host_mounts, which are not imported; create the recipe with /spec-environment in the target");
  }
  const found = findTopLevelBaseBranch(text);
  if (found.problem) return refuse(found.problem);
  if (found.keys.length === 0) return refuse("the source recipe has no top-level base_branch");
  if (found.keys.length > 1) return refuse(`the source recipe has ${found.keys.length} top-level base_branch keys; it must have one`);
  const [slot] = found.keys;
  if (!slot.isString) return refuse("the source recipe's top-level base_branch is not a string");
  const result = text.slice(0, slot.start) + JSON.stringify(branch) + text.slice(slot.end);

  // 5. verify: only base_branch changed
  let parsedResult;
  try {
    parsedResult = JSON.parse(result);
  } catch (e) {
    return refuse(`the edited recipe is not valid JSON (${e.message})`);
  }
  const fromBranch = parsedSource?.base_branch;
  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (!isObj(parsedSource) || !isObj(parsedResult) || parsedResult.base_branch !== branch) {
    return refuse("the edited recipe's base_branch is not the target branch");
  }
  const a = { ...parsedSource };
  const b = { ...parsedResult };
  delete a.base_branch;
  delete b.base_branch;
  if (!isDeepStrictEqual(a, b)) return refuse("the edit changed more than base_branch");

  // the bytes before and after the literal are the source's own bytes, unchanged
  const out = Buffer.from(result, "utf8");
  const head = Buffer.byteLength(text.slice(0, slot.start), "utf8");
  const tail = Buffer.byteLength(text.slice(slot.end), "utf8");
  if (!out.subarray(0, head).equals(bytes.subarray(0, head)) || !out.subarray(out.length - tail).equals(bytes.subarray(bytes.length - tail))) {
    return refuse("the edit changed bytes outside the base_branch literal");
  }

  // the exclude update, decided now from one read of the exclude file (planExcludeRecipeDir, strict: every git status checked,
  // only ENOENT read as absent); the write step applies exactly these bytes and reads nothing again
  let excludePlan;
  try {
    excludePlan = planExcludeRecipeDir(target, {
      strict: true,
      // the exclude file's parent directory as the OS resolves it (excludeFileOf resolved it; the final component is untouched
      // so far): a directory of the source (a symlinked .git/info into the source) is refused before the final component is
      // lstat'ed, stat'ed, resolved, read or named to git, and no declared secret is compared, resolved or stat'ed
      beforeParent: (parent) => {
        const reason = sourceDirectoryConflict(parent, source, target, sourceInfo);
        if (reason) throw Object.assign(new Error(`the git exclude file of the target ${path.join(parent, "exclude")} ${reason}; the import reads nothing of the source's files through the target's exclude`), { code: "ESOURCEEXCLUDE" });
      },
      // the exclude file as the OS resolves it, before git or Node reads it: a file of the source is refused unread
      beforeRead: (file) => {
        const conflict = sourceWriteConflict([{ path: file, label: "the git exclude file of the target" }], source, target, sourceInfo);
        if (conflict) throw Object.assign(new Error(`${conflict}; the import reads nothing of the source's files through the target's exclude`), { code: "ESOURCEEXCLUDE" });
      },
    });
  } catch (e) {
    if (e?.code === "ESOURCEEXCLUDE") return refuse(e.message);
    // a multiply linked exclude may be a source file (a secret): refused before it is read, naming the source's git directory
    if (e?.code !== "EMLINK") throw e;
    const gd = [...new Set([sourceInfo.gitDir, sourceInfo.common].filter((d) => d !== null && d !== undefined))];
    return refuse(`${e.message}; the source's git directory is ${gd.join(" and ")}`);
  }
  if (excludePlan !== null) {
    const problem = excludeProblem(excludePlan);
    if (problem) return refuse(`the git exclude file of ${target} cannot be updated: ${problem}`);
  }

  // Before the first write: every filesystem entry the import creates, replaces or removes against the source's git state paths.
  // The list comes from the plan the writers execute (writtenEntries): the files, their staging files, and every directory a
  // writer creates (the recipe directory, each missing ancestor of the exclude file). The writers create nothing else.
  const tmp = path.join(dir, `.${RECIPE_FILE}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`);
  const recipeDirs = dirNow ? [] : [dir];
  const importRecord = importFile(stateDir, target, { resolved: true });
  const importTmp = `${importRecord}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  // every missing ancestor of the provenance directory, top-down: each is guarded, and the writer creates only these
  const importDirs = [];
  // (an ancestor of the source or the target exists: both were resolved above with mustExist)
  const holdsCheckout = (d) => [source, target].some((c) => !/^\.\.(\/|$)/.test(path.relative(d, c)));
  for (let up = path.dirname(importRecord); !holdsCheckout(up) && !lstatOrNull(up); up = path.dirname(up)) {
    importDirs.unshift(up);
  }
  const written = writtenEntries({ dir, recipeDirs, targetRecipe, tmp, excludePlan, importRecord, importTmp, importDirs });
  const conflict = sourceWriteConflict(written, source, target, sourceInfo);
  if (conflict) return refuse(`${conflict}; the import never writes into the source`);

  // the missing-secret-file report, decided here: an entry is present only when it is under the target without leaving it
  const missingSecrets = secretFilesOf(parsedResult).filter((entry) => !presentUnder(target, entry));

  return { target, source, stateDir, sourceBytes: bytes, importRecord, importTmp, importDirs, sourceApproval, targetRecipe, sourceRecipe, branch, out, fromBranch, dir, recipeDirs, tmp, excludePlan, missingSecrets };
  }

  function write() {
  // Every cleanup step checks its result: only ENOENT counts as "already gone". Any other failure leaves a path behind, and
  // the command then exits 1 naming each leftover path; it never reports success over one.
  // -> null when the path is gone, or "<path> could not be removed (<code>)" when it is still there
  const removeFile = (p) => {
    try {
      fs.unlinkSync(p);
      return null;
    } catch (u) {
      return u?.code === "ENOENT" ? null : `${p} could not be removed (${u?.code ?? u?.message})`;
    }
  };
  // Whether this run created the directory is learned from the mkdir call itself (a recursive mkdir returns the first directory
  // it created, undefined when the path already existed), never from the preflight's lstat: another writer may create the
  // directory in between, and that directory is not this run's to remove.
  let createdDir = false;
  const removeCreatedDir = () => {
    if (!createdDir) return null;
    try {
      fs.rmdirSync(dir);
      return null;
    } catch (u) {
      return u?.code === "ENOENT" ? null : `${dir} could not be removed (${u?.code ?? u?.message})`;
    }
  };
  // undo what this run wrote, in order (the recipe when it was published, the temp, the directory it created); a step that
  // fails stops the undo, so a directory that still holds a file is not removed. -> the paths left behind
  const undo = ({ recipe, temp }) => {
    for (const step of [recipe && (() => removeFile(targetRecipe)), temp && (() => removeFile(tmp)), removeCreatedDir]) {
      if (!step) continue;
      const left = step();
      if (left) return [left];
    }
    return [];
  };
  // removed: what the message says was undone when every cleanup step succeeded
  const fail = (why, leftovers, removed = "what this run wrote was removed") => {
    if (!leftovers.length) return refuse(`${why}; ${removed}`);
    err(`import-environment: refused: ${why}; the import is not done: ${leftovers.join("; ")}: remove what is left before importing again`);
    return 1;
  };
  let wroteTemp = false;
  try {
    // only the directories decided (and guarded) above are created, one call each; EEXIST means another writer made it first,
    // and it is then not this run's to remove
    for (const d of recipeDirs) {
      try {
        fs.mkdirSync(d);
        if (d === dir) createdDir = true;
      } catch (e) {
        if (e?.code !== "EEXIST") throw e;
      }
    }
    // the exclusive create is its own call: only its success makes the temp this run's (a failure of it, or of the mkdir before
    // it, leaves the path alone); the bytes follow in a second call
    fs.writeFileSync(tmp, Buffer.alloc(0), { flag: "wx" });
    wroteTemp = true;
    fs.writeFileSync(tmp, out, { flag: "r+" });
    fs.linkSync(tmp, targetRecipe);
  } catch (e) {
    // the temp is removed only when this run's exclusive create of it succeeded
    const leftovers = undo({ recipe: false, temp: wroteTemp });
    if (e.code === "EEXIST" && wroteTemp) return fail(`a recipe appeared at ${targetRecipe} during the import; it is never overwritten`, leftovers);
    return fail(`the recipe could not be written to ${targetRecipe} (${e.code ?? e.message})`, leftovers);
  }
  // the recipe is published (linked); the staging temp is removed now, and a failure to remove it is a failure of the import:
  // the published recipe is rolled back, and every path that cannot be removed is named
  const tempLeft = removeFile(tmp);
  if (tempLeft) {
    const leftovers = [tempLeft];
    const recipeLeft = removeFile(targetRecipe);
    if (recipeLeft) leftovers.push(recipeLeft);
    return fail("the staging file could not be removed after the recipe was linked", leftovers);
  }
  let excluded;
  try {
    excluded = excludeRecipeDir(target, excludePlan);
  } catch (e) {
    // a failing exit leaves the target as it was: remove the recipe this run wrote. The name is this run's (linkSync refuses
    // an existing file), so it is removed by name; nothing is stat'ed to decide. A removal that fails is reported as such, and
    // so is an exclude temp file the exclude update could not remove (e.leftover).
    const why = `the git exclude file of ${target} could not be updated (${e.code ?? e.message})`;
    const leftovers = undo({ recipe: true, temp: false });
    if (e?.leftover) leftovers.push(`${e.leftover} could not be removed (${e.leftoverError})`);
    return fail(why, leftovers, "the recipe written was removed");
  }

  // 7. the provenance record, in the state dir (never in the recipe, never for the source), only after the recipe is written and
  // excluded. It is part of a successful import: when it cannot be written the recipe is removed (undo) and the import exits 1
  // naming the record path and the error. The exclude edit is not rolled back (known issue KI-27).
  const hash = sha256(out);
  try {
    writeImportRecord(stateDir, target, {
      target,
      source,
      source_sha256: sha256(sourceBytes),
      source_approval: sourceApproval,
      imported_sha256: hash,
      base_branch_from: fromBranch,
      base_branch_to: branch,
      imported_at: new Date().toISOString(),
    }, { resolved: true, tmp: importTmp, dirs: importDirs });
  } catch (e) {
    const why = `the import record ${importRecord} could not be written (${e.code ?? e.message})`;
    const leftovers = undo({ recipe: true, temp: false });
    // the writer removes exactly the entries it created (its staging file only when its exclusive create succeeded, the record
    // only when its link succeeded, the directories its mkdir made); this command removes none of those paths, since one it
    // found already present is not this run's. What the writer could not remove is named here.
    for (const left of e?.leftovers ?? []) if (!leftovers.includes(left)) leftovers.push(left);
    return fail(why, leftovers, "the recipe written was removed");
  }

  // 8. report
  say(`Imported ${targetRecipe}`);
  say(`from ${sourceRecipe}`);
  say(`sha256 ${hash} (${hash.slice(0, 8)})`);
  say(`base_branch ${fromBranch} -> ${branch}`);
  if (excluded) say(`Added /${RECIPE_DIR}/ to the git exclude file of ${target}`);
  for (const entry of missingSecrets) say(`missing secret file: ${entry} (supply it before the trial; it is never copied)`);
  say(`The recipe is not approved. Next: approve it with /spec-environment ${target} (trial) or node ${path.join(HERE, "approve-environment.mjs")} ${target}`);
  return 0;
  }
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  process.exitCode = importEnvironment({ argv: process.argv.slice(2), stdout: process.stdout, stderr: process.stderr, env: process.env });
}
