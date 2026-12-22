// Environment recipe (PD-2), approval record (PD-3), preflight pass record (PD-4) and workspace merge (PD-7).
//
// A repo's recipe is one file, <repo>/.spec-ralph/environment.json. Its bytes are hashed with SHA-256; an approval
// record in the tracker's state dir (outside every repo, so no lane worktree holds it) pins that hash. Only the
// approval command (bin/approve-environment.mjs) and the trial script (bin/check-environment.mjs --trial --approve) call
// recordApproval: no tracker tool may record an approval.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import cp from "node:child_process";
import { withFileLock } from "./workspace.mjs";
import { nativePath, readIfExists } from "./native-fs.mjs";

export const RECIPE_DIR = ".spec-ralph";
export const RECIPE_FILE = "environment.json";
export const RECIPE_VERSION = 1;
const TOP_KEYS = ["version", "base_branch", "setup_cmds", "compose", "services", "tools", "secret_files", "host_mounts"];

// The state directory: the launcher's rule (bin/review-tracker.sh). The server and the approval command both read it
// here, so a server run directly and the command look in the same place.
// The path is spelled as the shell spells it (plain concatenation, never path.join, which would collapse "link/.." lexically)
// and then resolved as the OS resolves it (native-fs.mjs nativePath); a state dir the OS cannot resolve throws.
export function stateDirFor(env = process.env) {
  const raw = env.REVIEW_TRACKER_STATE_DIR
    || `${env.XDG_STATE_HOME || `${env.HOME || os.homedir()}/.local/state`}/review-tracker`;
  return nativePath(raw);
}

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nonEmptyString = (v) => typeof v === "string" && v.length > 0;
// Names in a recipe or Compose model (service, network, volume, secret, config, alias) are own data keys and nothing
// else: never read, test or write one through the prototype chain.
const hasOwn = (o, k) => o !== null && typeof o === "object" && Object.hasOwn(o, k);
const getOwn = (o, k) => (hasOwn(o, k) ? o[k] : undefined);
function setOwn(o, k, v) {
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
  return o;
}

// ---- boundary normalisers: one per kind of outside value, called where the value enters; later code uses the result.

// A directory inside the workspace (a repo's snapshot directory) or a repo-relative path: "a/b", "a//b", "./a/b/",
// "a\\b" and "a/./b" are one directory. -> { value } ("." for the root itself) or { problem }.
function normalizeRelPath(raw, what) {
  if (typeof raw !== "string") return { problem: `${what} must be a string` };
  const text = raw.trim() === "" ? "." : raw;
  if (/^[A-Za-z]:/.test(text) || text.startsWith("\\") || text.startsWith("/") || text.startsWith("~")) {
    return { problem: `${what} ${JSON.stringify(raw)} is absolute; use a path relative to the workspace root` };
  }
  const value = path.posix.normalize(text.replaceAll("\\", "/")).replace(/\/+$/, "") || ".";
  if (value === ".." || value.startsWith("../")) return { problem: `${what} ${JSON.stringify(raw)} leaves the workspace` };
  return { value };
}
const normalizeDir = (raw) => normalizeRelPath(raw, "directory");

// An alias names a repo in messages, ordering and the workspace hash: a non-empty string with no control characters
// (a newline or colon-free guarantee the hash lines need).
function normalizeAlias(raw) {
  if (typeof raw !== "string" || raw.length === 0 || /[\u0000-\u001f\u007f]/.test(raw)) return null;
  return raw;
}

// the state directory, resolved once
const stateRoot = (stateDir) => nativePath(String(stateDir));

// THE git helper. Every git process this module and bin/import-environment.mjs start is started here, by gitExact: its body is
// the one spawn site in the two files (the import's git() helper calls gitExact; test/environment-git-helper.test.mjs reads
// both files' source to hold that), and gitOutcome is where the exit contract lives. It runs
// `git -C <cwd> <args>` and returns
//   - the exact stdout bytes (a Buffer, never decoded or trimmed) when git exits 0;
//   - a GitAbsent ({ absent: true, status }) only when git exits with a status the caller lists in okExits: the "not found"
//     status git documents for that query (exit 1 of `ls-files --error-unmatch`, `check-ignore -q`, `symbolic-ref -q`);
//   - and otherwise throws GitFailed, carrying git's stderr: any other exit (128 is git's fatal error: a corrupt index, an
//     unreadable repository, not a repository), a signal, or a spawn error (git missing, E2BIG).
// No caller catches GitFailed to substitute a default: a caller that may accept a status says so in okExits, where it is read.
// The one exception is named, not caught: { failOpen: true } returns a GitAbsent for any failure. Only the preflight record's
// key (preflightKeyOf below) passes it, as that key always has (a preflight runs where git may be missing); nothing the import
// reaches passes it (test/environment-git-helper.test.mjs holds that).
export class GitAbsent {
  constructor(status) {
    this.absent = true;
    this.status = status;
    Object.freeze(this);
  }
}
export const gitArgv = (cwd, args) => {
  if (typeof cwd !== "string" || cwd === "") throw new TypeError("a git query needs a cwd");
  return ["-C", cwd, ...args];
};
export const gitSpawnOptions = () => ({ env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
export function gitExact(args, { cwd, okExits = [], failOpen = false, input } = {}) {
  return gitOutcome(cp.spawnSync("git", gitArgv(cwd, args), input === undefined ? gitSpawnOptions() : { ...gitSpawnOptions(), input }), { cwd, args, okExits, failOpen });
}
// the result of spawnSync("git", gitArgv(cwd, args)) -> its exact stdout bytes, a GitAbsent for a status in okExits, or a throw
export function gitOutcome(r, { cwd, args, okExits = [], failOpen = false }) {
  const query = args.join(" ");
  const ok = r != null && !r.error && !r.signal && r.status === 0;
  if (!ok && failOpen === true) return new GitAbsent(typeof r?.status === "number" ? r.status : null);
  if (r == null || r.error || r.signal || typeof r.status !== "number") throw new GitFailed(cwd, query, r ?? {});
  if (r.status === 0) {
    const out = r.stdout ?? Buffer.alloc(0);
    return Buffer.isBuffer(out) ? out : Buffer.from(out, typeof out === "string" ? "utf8" : undefined);
  }
  if (okExits.includes(r.status)) return new GitAbsent(r.status);
  throw new GitFailed(cwd, query, r);
}
export const isGitAbsent = (v) => v instanceof GitAbsent;

// The one value a git query prints, exactly: the output must be valid UTF-8 and end in the one "\n" git adds, with no other
// line break in it. -> { value } (never trimmed), a GitAbsent (git exited with a status listed in okExits) or { ambiguous }
// (the output cannot be read back exactly, e.g. a path holding a newline, which git prints unquoted and which reads as two
// lines). Any other failure throws GitFailed (gitExact); { failOpen } as gitExact.
export function gitValue(dir, args, { okExits = [], failOpen = false } = {}) {
  const out = gitExact(args, { cwd: dir, okExits, failOpen });
  if (isGitAbsent(out)) return out;
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(out);
  } catch {
    return { ambiguous: true };
  }
  if (!text.endsWith("\n")) return { ambiguous: true };
  const value = text.slice(0, -1);
  if (value === "" || /[\n\r]/.test(value)) return { ambiguous: true };
  return { value };
}

// thrown when git's answer about a checkout cannot be read exactly: callers fail closed instead of guessing a directory
export class AmbiguousGitOutput extends Error {
  constructor(dir, query) {
    super(`git's answer to \`${query}\` in ${JSON.stringify(dir)} cannot be read exactly (a line break, or bytes that are not UTF-8)`);
    this.name = "AmbiguousGitOutput";
  }
}

// git's stderr as text, for a refusal message (never parsed)
const gitStderr = (r) => {
  const e = r?.stderr;
  if (e == null) return r?.error ? String(r.error.message ?? r.error) : "";
  return (typeof e === "string" ? e : Buffer.from(e).toString("utf8")).trim();
};

// thrown when a git query exits with a status that is neither its answer nor the "not found" status git documents for it
// (exit 128 is a fatal error: a corrupt index, an unreadable repository, a missing HEAD): a caller fails closed, never reading
// the failure as a negative answer
export class GitFailed extends Error {
  constructor(dir, query, r) {
    const why = gitStderr(r);
    super(`git \`${query}\` failed in ${JSON.stringify(dir)} (exit ${r?.status ?? "none"}${r?.signal ? `, ${r.signal}` : ""})${why ? `: ${why}` : ""}`);
    this.name = "GitFailed";
    this.status = r?.status ?? null;
    this.stderr = why;
  }
}

// paths resolved as the OS does (native-fs.mjs)
const real = (p) => nativePath(p);

// The directory whose recipe and records a repo uses: itself, or, for a linked git worktree (a PR review's detached
// head, a lane worktree), the main checkout the worktree belongs to. Every git query fails closed (gitExact): a failure
// throws GitFailed and output that cannot be read exactly throws AmbiguousGitOutput, never read as "not a linked worktree".
export const recipeRoot = (repo) => resolveRecipeRoot(repo, { failOpen: false });
// as recipeRoot, with git's own answers for the checkout's git dir and common dir ({ root, gitDir, common }), from the same two
// queries, so a caller needing them does not ask git again
export const recipeRootInfo = (repo) => resolveRootInfo(repo, { failOpen: false });

// { failOpen: true } only for preflightKeyOf: a git failure reads as "not a linked worktree" (the directory itself)
const resolveRecipeRoot = (repo, opts) => resolveRootInfo(repo, opts).root;

function resolveRootInfo(repo, { failOpen }) {
  const top = real(repo);
  // one query per call: two paths on one output cannot be told apart when either holds a newline
  const ask = (flag) => {
    const r = gitValue(top, ["rev-parse", "--path-format=absolute", flag], { failOpen });
    if (isGitAbsent(r)) return null;
    if (r.ambiguous) throw new AmbiguousGitOutput(top, `rev-parse ${flag}`);
    return r.value;
  };
  const gitDir = ask("--git-dir");
  if (gitDir === null) return { root: top, gitDir: null, common: null };
  const common = ask("--git-common-dir");
  if (common === null) return { root: top, gitDir, common: null };
  if (real(gitDir) === real(common)) return { root: top, gitDir, common };
  return { root: path.basename(common) === ".git" ? real(path.dirname(common)) : top, gitDir, common };
}

export const recipePath = (repo) => path.join(recipeRoot(repo), RECIPE_DIR, RECIPE_FILE);

// the approval record's key: strict (recipeRoot), so a git failure while naming the record refuses, never names another file
const keyOf = (repo) => sha256(recipeRoot(repo));
// the preflight pass record's key, as it always was: a git failure (git missing, not a repository) keys the directory itself.
// The import never reaches it.
const preflightKeyOf = (repo) => sha256(resolveRecipeRoot(repo, { failOpen: true }));

// ---- validation

function composeStrings(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) composeStrings(v, out);
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) { out.push(k); composeStrings(v, out); }
  return out;
}

// One spelling per path: backslashes, repeated slashes, "./", "a/../b" and a trailing slash all collapse. Both sides of
// every secret-file comparison (the declared secret path and each path the Compose model refers to) go through this.
const canonPath = (s) => path.posix.normalize(s.replaceAll("\\", "/")).replace(/\/+$/, "") || ".";

// Every host path a Compose model refers to, by field: env_file and label_file (string, list, {path}), short and long
// bind sources, build contexts, develop.watch paths, and the top-level secrets/configs files.
function composeRefs(compose) {
  const refs = [];
  const add = (v) => { if (typeof v === "string" && v.length > 0) refs.push(v); };
  const entries = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).forEach((e) => add(isObject(e) ? getOwn(e, "path") : e));
  for (const top of ["secrets", "configs"]) {
    const section = getOwn(compose, top);
    if (isObject(section)) for (const def of Object.values(section)) if (isObject(def)) add(getOwn(def, "file"));
  }
  const services = getOwn(compose, "services");
  for (const svc of isObject(services) ? Object.values(services) : []) {
    if (!isObject(svc)) continue;
    entries(getOwn(svc, "env_file"));
    entries(getOwn(svc, "label_file"));
    // build.context (and the string form of build) is relative to the repo root (Compose's project directory)
    // build.dockerfile is relative to the build context, not the repo root: resolve it before comparing
    const dockerfileRef = (context, dockerfile) => {
      if (!isContextPath(context)) return; // a URL or git reference: Compose reads no local Dockerfile through it
      if (typeof dockerfile !== "string" || dockerfile.length === 0) dockerfile = "Dockerfile";
      add(isAbsoluteLike(dockerfile) ? dockerfile : path.posix.join(context.replaceAll("\\", "/"), dockerfile.replaceAll("\\", "/")));
    };
    const build = getOwn(svc, "build");
    if (typeof build === "string") {
      add(build);
      dockerfileRef(build, undefined);
    } else if (isObject(build)) {
      const context = hasOwn(build, "context") ? getOwn(build, "context") : ".";
      add(getOwn(build, "context"));
      dockerfileRef(context, getOwn(build, "dockerfile"));
      // additional_contexts values are relative to the repo root (the project directory), like build.context
      const extra = getOwn(build, "additional_contexts");
      if (Array.isArray(extra)) for (const e of extra) add(typeof e === "string" && e.includes("=") ? e.slice(e.indexOf("=") + 1) : undefined);
      else if (isObject(extra)) for (const v of Object.values(extra)) add(v);
    }
    const volumes = getOwn(svc, "volumes");
    if (Array.isArray(volumes)) {
      for (const v of volumes) {
        if (typeof v === "string") add(v.includes(":") ? v.slice(0, v.indexOf(":")) : v);
        else if (isObject(v)) add(getOwn(v, "source"));
      }
    }
    // develop.watch paths are relative to the repo root (the project directory), not the build context
    // extends.file is not read anywhere: composeProblems rejects it, so no reference is collected through it
    const develop = getOwn(svc, "develop");
    const watch = isObject(develop) ? getOwn(develop, "watch") : undefined;
    if (Array.isArray(watch)) for (const w of watch) if (isObject(w)) add(getOwn(w, "path"));
  }
  return refs;
}

// is the Compose string the secret file? Only when it is the same whole path once both are canonical (or its absolute
// spelling); never by substring, suffix, prefix or basename, so config/.env is not the secret .env.
function sameFile(root, ref, rel) {
  return resolvedForm(root, ref) === resolvedForm(root, rel);
}

// Two paths refer to the same file when the files they name are the same file: the real path when the file exists
// (so a repo-local symlink and its target compare equal), else the whole canonical path against the repo root.
function resolvedForm(root, p) {
  const abs = path.resolve(root, canonPath(p));
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

// the checks of one secret_files entry that need no git: -> { problems } (the entry is settled) or { rel } (git is asked next)
function secretPrecheck(root, entry) {
  if (!nonEmptyString(entry)) return { problems: [`secret_files entry ${JSON.stringify(entry)} is not a non-empty string`] };
  if (path.isAbsolute(entry) || path.win32.isAbsolute(entry)) return { problems: [`secret_files entry ${entry} is absolute; use a path relative to the repo`] };
  const norm = normalizeRelPath(entry, "secret_files entry");
  const rel = norm.value;
  if (norm.problem || rel === "." || rel === ".." || rel.startsWith("../")) return { problems: [`secret_files entry ${entry} leaves the repo`] };
  const abs = path.join(root, rel);
  try {
    const target = fs.realpathSync(abs);
    const top = fs.realpathSync(root);
    if (target !== top && !target.startsWith(top + path.sep)) return { problems: [`secret_files entry ${entry} leaves the repo (it resolves outside it)`] };
  } catch {
    // a missing file is checked by the preflight, not here
  }
  return { rel };
}

// Which of `rels` git ignores, in one `check-ignore --stdin -z -v -n` instead of one `check-ignore -q` each. -> Map rel -> true when
// ignored (a match by a non-negated pattern: what `-q` exits 0 for; a path a `!` pattern re-includes or no pattern matches is not).
// Any status but 0 or 1, and any answer that does not line up with the question, gives an empty Map: the caller then asks one
// path at a time, so a git failure is thrown by the same query at the same entry as before.
function ignoredBatch(root, rels) {
  const unique = [...new Set(rels)];
  const none = new Map();
  if (unique.length < 2 || unique.some((rel) => /[\0\n]/.test(rel))) return none;
  let out;
  try {
    out = gitExact(["check-ignore", "-z", "-v", "-n", "--stdin"], { cwd: root, okExits: [1], input: unique.join("\0") + "\0" });
  } catch {
    return none;
  }
  // exit 1: git found no path ignored (it prints nothing the helper keeps)
  if (isGitAbsent(out)) return new Map(unique.map((rel) => [rel, false]));
  let fields;
  try {
    fields = new TextDecoder("utf-8", { fatal: true }).decode(out).split("\0");
  } catch {
    return none;
  }
  if (fields.pop() !== "" || fields.length !== unique.length * 4) return none;
  const ignored = new Map();
  for (const [i, rel] of unique.entries()) {
    const [source, , pattern, pathname] = fields.slice(i * 4, i * 4 + 4);
    if (pathname !== rel) return none;
    ignored.set(rel, source !== "" && !pattern.startsWith("!"));
  }
  return ignored;
}

function secretProblems(root, entry, composeText, refs, pre = secretPrecheck(root, entry), ignored = new Map()) {
  if (pre.problems) return pre.problems;
  const rel = pre.rel;
  const problems = [];
  // `check-ignore -q` exits 1 when the path is not ignored, as git documents; any other failure throws GitFailed
  const notIgnored = ignored.has(rel) ? !ignored.get(rel) : isGitAbsent(gitExact(["check-ignore", "-q", "--", rel], { cwd: root, okExits: [1] }));
  if (notIgnored) problems.push(`secret_files entry ${entry} is not ignored by git`);
  if (refs.some((ref) => sameFile(root, ref, rel)) || composeText.some((s) => sameFile(root, s, rel))) {
    problems.push(`secret_files entry ${entry} is referred to by the Compose model`);
  }
  return problems;
}

function composeProblems(compose, services) {
  const problems = [];
  if (!isObject(compose)) return ["no compose model: `compose` must be an inline Compose model (an object)"];
  if (hasOwn(compose, "include")) problems.push("the Compose model has a top-level `include`; the model may not pull in another Compose file");
  const defined = isObject(getOwn(compose, "services")) ? compose.services : {};
  for (const [name, svc] of Object.entries(defined)) {
    if (isObject(svc) && isObject(getOwn(svc, "extends")) && hasOwn(svc.extends, "file")) {
      problems.push(`service ${name} has \`extends\` with a \`file\`; the model may not pull in another Compose file`);
    }
  }
  for (const name of services) {
    if (typeof name === "string" && !Object.hasOwn(defined, name)) problems.push(`services names ${name}, which the Compose model does not define`);
  }
  return problems;
}

// The secret file paths of a recipe, one canonical repo-relative form per path ("./.env", "a/../.env" and ".env/" are one
// file; each file once, in the order written). Entries that are not strings or leave the repo are left out: validation
// names them. Every consumer (the copies into worktrees, the snapshot exclusions, the pass checks) reads this list and
// never the entries as written.
export function secretFilesOf(recipe) {
  const list = isObject(recipe) && Array.isArray(recipe.secret_files) ? recipe.secret_files : [];
  const out = [];
  for (const entry of list) {
    if (!nonEmptyString(entry) || path.isAbsolute(entry) || path.win32.isAbsolute(entry)) continue;
    const norm = normalizeRelPath(entry, "secret_files entry");
    if (norm.problem || norm.value === "." || norm.value === ".." || norm.value.startsWith("../")) continue;
    if (!out.includes(norm.value)) out.push(norm.value);
  }
  return out;
}

// ---- opt-in host mounts

// `host_mounts` is the one way a recipe reaches past the snapshot: { binds: [{source, service, target}], secrets: [{file,
// service, target}] }. The tracker binds each declared path read-only into its service after the Compose model was
// validated (orbstack.mjs mountHostMounts); the Compose model itself may still name neither kind of path.
const MOUNT_KEYS = { binds: ["source", "service", "target"], secrets: ["file", "service", "target"] };
// the tracker's own mounts live here (orbstack.mjs CHANGED_FILES_TARGET)
const RESERVED_TARGET = "/spec-ralph";
// a mounted secret file over this size cannot be redacted (orbstack.mjs mountedSecretValues), so it is refused
export const MOUNTED_SECRET_LIMIT = 4 * 1024 * 1024;

const within = (dir, p) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
const realOrSelf = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };

// the container paths a service of the recipe's own model already mounts
function modelTargets(service) {
  const list = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v]);
  const clean = (t) => (typeof t === "string" ? path.posix.normalize(t).replace(/(.)\/+$/, "$1") : null);
  const out = list(getOwn(service, "volumes")).map((v) => {
    if (typeof v !== "string") return clean(getOwn(v, "target"));
    const parts = v.split(":");
    return clean(parts.length > 1 ? parts[1] : parts[0]);
  });
  for (const t of list(getOwn(service, "tmpfs"))) out.push(typeof t === "string" ? clean(t.split(":")[0]) : null);
  return new Set(out.filter(Boolean));
}

// why a resolved bind source may not be mounted, or null. `repo` is the checkout: its files reach a container through the
// snapshot (or `secrets`), so a bind may neither lie in it nor hold it (an ignored .env would ride along).
function bindRefusal(real, repo) {
  const home = realOrSelf(os.homedir());
  if (within(repo, real)) return "is inside the repo (repo files reach a container through the snapshot; a secret file uses host_mounts.secrets)";
  if (within(real, repo)) return "holds the repo";
  if (within(real, home)) return "is, or holds, the home directory";
  let state = null;
  try { state = stateDirFor(); } catch { /* no state dir to protect */ }
  if (state && (within(state, real) || within(real, state))) return "overlaps the tracker's state directory";
  for (const dir of ["/var/run", "/run", path.join(home, ".orbstack"), path.join(home, ".docker")].map(realOrSelf)) {
    if (within(dir, real) || within(real, dir)) return `overlaps ${dir}, which holds the container engine's sockets`;
  }
  return null;
}

// -> { problems, mounts: [{kind: "bind"|"secret", service, target, source, path, real}] }. `source` is the path as
// declared, `path` the absolute path it names (spelled, not normalised, so the OS resolves it) and `real` where that is now.
function resolveHostMounts(root, recipe) {
  const problems = [];
  const mounts = [];
  if (!isObject(recipe) || recipe.host_mounts === undefined) return { problems, mounts };
  const declared = recipe.host_mounts;
  if (!isObject(declared) || Object.keys(declared).some((k) => !hasOwn(MOUNT_KEYS, k)) || Object.values(declared).some((v) => !Array.isArray(v))) {
    return { problems: ["host_mounts must be {binds: [{source, service, target}], secrets: [{file, service, target}]}"], mounts };
  }
  const repo = realOrSelf(root);
  const services = getOwn(recipe.compose, "services");
  const secretFiles = secretFilesOf(recipe);
  const taken = new Set();
  for (const [group, keys] of Object.entries(MOUNT_KEYS)) {
    for (const [i, entry] of (getOwn(declared, group) ?? []).entries()) {
      const what = `host_mounts.${group} entry ${i}`;
      const bad = (why) => problems.push(`${what} ${why}`);
      const plain = (v) => nonEmptyString(v) && !/[\u0000-\u001f\u007f]/.test(v);
      if (!isObject(entry) || Object.keys(entry).some((k) => !keys.includes(k)) || !keys.every((k) => plain(getOwn(entry, k)))) {
        bad(`must hold exactly ${keys.join(", ")} as non-empty strings (every host mount is read-only)`);
        continue;
      }
      const { service, target } = entry;
      if (!hasOwn(services, service)) { bad(`names service ${service}, which the Compose model does not define`); continue; }
      if (!target.startsWith("/") || target === "/" || path.posix.normalize(target) !== target || target.endsWith("/")) { bad(`target ${target} must be a normalised absolute container path below /`); continue; }
      if (within(RESERVED_TARGET, target)) { bad(`target ${target} is under ${RESERVED_TARGET}, which the tracker uses`); continue; }
      const key = JSON.stringify([service, target]);
      if (taken.has(key) || modelTargets(services[service]).has(target)) { bad(`target ${target} is already mounted in service ${service}`); continue; }
      taken.add(key);
      let source, abs, real, stat = null;
      if (group === "binds") {
        source = entry.source;
        if (source.startsWith("~")) { bad(`source ${source} starts with ~; write a path relative to the repo or an absolute path`); continue; }
        // never path.resolve on it: a ".." after a symlink would collapse lexically, naming another directory than the OS does
        abs = path.isAbsolute(source) ? source : `${repo}${path.sep}${source}`;
        try {
          real = fs.realpathSync.native(abs);
          stat = fs.statSync(real);
        } catch { bad(`source ${source} does not exist`); continue; }
        if (!stat.isDirectory() && !stat.isFile()) { bad(`source ${source} is not a regular file or a directory`); continue; }
        const why = bindRefusal(real, repo);
        if (why) { bad(`source ${source} ${why}`); continue; }
      } else {
        source = normalizeRelPath(entry.file, "file").value;
        if (!secretFiles.includes(source)) { bad(`file ${entry.file} must also be listed in secret_files`); continue; }
        abs = path.join(repo, source);
        real = abs;
        try {
          real = fs.realpathSync.native(abs);
          stat = fs.statSync(real);
        } catch { /* a missing file is reported by the preflight and refuses a deployment */ }
        if (stat && !stat.isFile()) { bad(`file ${entry.file} is not a regular file`); continue; }
        if (stat && stat.size > MOUNTED_SECRET_LIMIT) { bad(`file ${entry.file} is over ${MOUNTED_SECRET_LIMIT} bytes, too large to redact`); continue; }
      }
      mounts.push({ kind: group === "binds" ? "bind" : "secret", service, target, source, path: abs, real });
    }
  }
  return { problems, mounts };
}

// What an approval pins beside the recipe's hash: where each declared path resolved. The hash covers the declaration only.
const pinnedMounts = (mounts = []) => mounts.map(({ kind, service, target, source, real }) => ({ kind, service, target, source, real }));
const movedMount = (pinned, mounts = []) => mounts.find((m, i) => pinned?.[i]?.real !== m.real) ?? null;

// The warning every approval surface shows for a recipe with host mounts, one line per mount and then the terms.
export function hostMountWarnings(mounts = []) {
  if (!mounts.length) return [];
  return [
    ...mounts.map((m) => `host mount (read-only, ${m.kind}): ${m.real} -> ${m.service}:${m.target}`),
    "every deployment of this recipe (trial, build lanes, merge and gate, PR review) can read the host mounts above, and the code in it (a PR review runs the PR author's code) can send them over the network; the approval covers the declaration and where each path resolves, not the contents, which can change later; redaction of a mounted secret file is best-effort (whole text and JSON string values of 8 or more characters)",
  ];
}

// the recipe's problems, for already-parsed JSON; root is the repo checkout (secret files are checked against it)
function validate(root, recipe) {
  if (!isObject(recipe)) return ["the recipe must be a JSON object"];
  const problems = [];
  if (recipe.version !== RECIPE_VERSION) problems.push(`unknown version ${JSON.stringify(recipe.version)}; only ${RECIPE_VERSION} is supported`);
  if (hasOwn(recipe, "compose_file")) problems.push("`compose_file` is not accepted; put the Compose model inline under `compose`");
  for (const key of Object.keys(recipe)) {
    if (!TOP_KEYS.includes(key) && key !== "compose_file") problems.push(`unknown top-level key ${key}`);
  }
  if (!nonEmptyString(recipe.base_branch)) problems.push("base_branch is required and must be a non-empty string: the branch a build starts from");
  if (recipe.setup_cmds !== undefined && !(Array.isArray(recipe.setup_cmds) && recipe.setup_cmds.every(nonEmptyString))) {
    problems.push("setup_cmds must be a list of non-empty strings");
  }
  let services = [];
  if (!Array.isArray(recipe.services) || recipe.services.length === 0) problems.push("no `services` entry: list at least one service that must be running and healthy");
  else if (!recipe.services.every(nonEmptyString)) problems.push("services must be a list of service names");
  else services = recipe.services;
  if (!hasOwn(recipe, "compose")) problems.push("no `compose` model: the recipe needs an inline Compose model");
  else problems.push(...composeProblems(recipe.compose, services));
  if (recipe.tools !== undefined) {
    if (!Array.isArray(recipe.tools)) problems.push("tools must be a list of {name, argv}");
    else {
      recipe.tools.forEach((t, i) => {
        if (!isObject(t) || !nonEmptyString(t.name)) problems.push(`tools entry ${i} has no name`);
        if (!isObject(t) || !Array.isArray(t.argv) || t.argv.length === 0 || !t.argv.every((a) => typeof a === "string")) {
          problems.push(`tools entry ${i}${isObject(t) && nonEmptyString(t.name) ? ` (${t.name})` : ""} has no argv`);
        }
      });
    }
  }
  if (recipe.secret_files !== undefined) {
    if (!Array.isArray(recipe.secret_files)) problems.push("secret_files must be a list of repo-relative paths");
    else {
      const composeText = composeStrings(recipe.compose);
      const refs = composeRefs(recipe.compose);
      let pres = null;
      let ignored = new Map();
      try {
        pres = recipe.secret_files.map((entry) => secretPrecheck(root, entry));
        ignored = ignoredBatch(root, pres.filter((p) => p.rel !== undefined).map((p) => p.rel));
      } catch {
        pres = null;
      }
      recipe.secret_files.forEach((entry, i) => problems.push(...(pres ? secretProblems(root, entry, composeText, refs, pres[i], ignored) : secretProblems(root, entry, composeText, refs))));
    }
  }
  return problems;
}

// -> { path, root, exists, recipe, sha256, problems, secret_files }; sha256 is of the file's bytes, null when there is no
// file; secret_files is the canonical list (secretFilesOf), also when the recipe is invalid (a snapshot leaves them out
// whatever the recipe's state)
export function loadRecipe(repo) {
  const root = recipeRoot(repo);
  const file = path.join(root, RECIPE_DIR, RECIPE_FILE);
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch {
    return { path: file, root, exists: false, recipe: null, sha256: null, problems: [`no recipe at ${file}`], secret_files: [] };
  }
  const hash = sha256(bytes);
  let recipe;
  try {
    recipe = JSON.parse(bytes.toString("utf8"));
  } catch (e) {
    return { path: file, root, exists: true, recipe: null, sha256: hash, problems: [`the recipe is not valid JSON: ${e.message}`], secret_files: [] };
  }
  const problems = validate(root, recipe);
  const hostMounts = resolveHostMounts(root, recipe);
  problems.push(...hostMounts.problems);
  const secret_files = secretFilesOf(recipe);
  // a valid recipe is handed on with its secret_files already canonical, so no consumer sees the spelling as written
  if (!problems.length && isObject(recipe) && Array.isArray(recipe.secret_files)) recipe.secret_files = secret_files;
  return { path: file, root, exists: true, recipe, sha256: hash, problems, secret_files, ...(!problems.length && hostMounts.mounts.length ? { host_mounts: hostMounts.mounts } : {}) };
}

// ---- approval record (PD-3)

// { resolved: true }: repo is already a recipeRoot() result and stateDir already a stateDirFor() result (the import resolves
// both once, at its top), so neither is resolved again here
export const approvalFile = (stateDir, repo, { resolved = false } = {}) =>
  path.join(resolved ? String(stateDir) : stateRoot(stateDir), "environments", `${resolved ? sha256(repo) : keyOf(repo)}.json`);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

// ---- import record: where an imported recipe came from (kept in the state dir, never in the recipe)

// <stateRoot>/imports/<keyOf(repo)>.json, the approval record's key; { resolved: true } as for approvalFile
export const importFile = (stateDir, repo, { resolved = false } = {}) =>
  path.join(resolved ? String(stateDir) : stateRoot(stateDir), "imports", `${resolved ? sha256(repo) : keyOf(repo)}.json`);

// opts.tmp names the staging file (the import command guards that name before its first write); opts.dirs, when given, is the
// planned list of missing directories (top-down) and the only ones created (no recursive mkdir)
// The bytes are staged exclusively, then published with a hard link (atomic, and it fails when a record is already there); a
// record left by an earlier import is replaced by renaming the staged file over it.
// A write that fails leaves the state dir as it found it: every entry this call created (the staging file, the record, and each
// directory it made, deepest first and only if empty) is removed, every removal is checked, and any that fails with anything but
// ENOENT is named on the error (e.leftovers).
export function writeImportRecord(stateDir, repo, record, opts = {}) {
  const file = importFile(stateDir, repo, opts);
  const tmp = opts.tmp ?? `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  const created = []; // directories this call made, deepest first
  let staged = false; // set only after the exclusive create of the staging file returned; no failed create sets it
  let published = false;
  try {
    if (Array.isArray(opts.dirs)) {
      // the caller planned (and guarded) every directory to create, top-down; only those are made, one call each, and a
      // directory another writer made first (EEXIST) is not this call's to remove
      for (const d of opts.dirs) {
        try {
          fs.mkdirSync(d);
          created.unshift(d);
        } catch (e) {
          if (e?.code !== "EEXIST") throw e;
        }
      }
    } else {
      const first = fs.mkdirSync(path.dirname(file), { recursive: true });
      if (typeof first === "string") {
        // recursive mkdir returns the first (topmost) directory it created; the ones below it, down to the imports dir, are new too
        for (let d = path.dirname(file); ; d = path.dirname(d)) {
          created.push(d);
          if (d === first || d === path.dirname(d)) break;
        }
      }
    }
    // Ownership is proven only by a create that succeeded. The exclusive create is its own call: a failure of it, whatever the
    // errno (EEXIST, EMFILE, EACCES, EIO, ...), proves nothing and leaves the path alone. The bytes follow in a second call.
    fs.writeFileSync(tmp, Buffer.alloc(0), { flag: "wx" });
    staged = true;
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n", { flag: "r+" });
    try {
      fs.linkSync(tmp, file);
      published = true;
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
      fs.renameSync(tmp, file);
      staged = false;
      return record;
    }
    fs.unlinkSync(tmp);
    staged = false;
  } catch (e) {
    const left = [];
    const gone = (name, remove) => {
      try {
        remove(name);
      } catch (err) {
        // only ENOENT means already gone; any other result (ENOTEMPTY included: the directory stays, this call does not empty
        // it) leaves the path behind and it is named
        if (err?.code !== "ENOENT") left.push(`${name} could not be removed (${err?.code ?? err?.message})`);
      }
    };
    // a record this call linked into place is taken back out (link refuses an existing file, so it is this call's own)
    if (published) gone(file, (n) => fs.unlinkSync(n));
    if (staged) gone(tmp, (n) => fs.unlinkSync(n));
    for (const d of created) gone(d, (n) => fs.rmdirSync(n));
    if (left.length) e.leftovers = left;
    throw e;
  }
  return record;
}

// -> the stored record, or null when there is none (or it is not a JSON object)
export function readImportRecord(stateDir, repo, opts) {
  const record = readJson(importFile(stateDir, repo, opts));
  return isObject(record) ? record : null;
}

// the stored approval record of repo, as written (sha256, approved_at), whether or not it matches the file; null when there is none.
// The path is lstat'ed first and only a regular single-link file is opened (O_NOFOLLOW): a link at the record path may lead to a
// secret, so it is refused without opening the referent, by throwing an error whose code is EUNSAFE.
export function readApprovalRecord(stateDir, repo, opts) {
  const file = approvalFile(stateDir, repo, opts);
  let st;
  try {
    st = fs.lstatSync(file);
  } catch (e) {
    if (e?.code === "ENOENT") return null;
    throw e;
  }
  const refuse = (why) => Object.assign(new Error(`the approval record ${file} ${why}; only a regular file with one link is read`), { code: "EUNSAFE" });
  if (st.isSymbolicLink()) throw refuse("is a symlink");
  if (!st.isFile()) throw refuse("is not a regular file");
  if (st.nlink > 1) throw refuse(`has ${st.nlink} hard links`);
  let text;
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      text = fs.readFileSync(fd, "utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    if (e?.code === "ENOENT") return null;
    if (e?.code === "ELOOP") throw refuse("is a symlink");
    throw e;
  }
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    return null;
  }
  return isObject(record) && typeof record.sha256 === "string" ? { sha256: record.sha256, approved_at: record.approved_at } : null;
}

// -> { approved: true, recipe, sha256, path } or { approved: false, reason, detail, problems? }
// reason: "no-file" | "invalid" | "no-record" | "hash-differs" | "host-mount-moved"
export function approvedRecipe(stateDir, repo) {
  const loaded = loadRecipe(repo);
  if (!loaded.exists) return { approved: false, reason: "no-file", detail: loaded.problems[0], problems: loaded.problems };
  if (loaded.problems.length) return { approved: false, reason: "invalid", detail: `the recipe is invalid: ${loaded.problems.join("; ")}`, problems: loaded.problems };
  const record = readJson(approvalFile(stateDir, repo));
  if (!isObject(record) || typeof record.sha256 !== "string") {
    return { approved: false, reason: "no-record", detail: "the recipe has no approval record; the operator runs bin/approve-environment.mjs" };
  }
  if (record.sha256 !== loaded.sha256) {
    return { approved: false, reason: "hash-differs", detail: "the recipe changed since it was approved; the operator runs bin/approve-environment.mjs again" };
  }
  const moved = movedMount(record.host_mounts, loaded.host_mounts);
  if (moved) {
    return { approved: false, reason: "host-mount-moved", detail: `host mount ${moved.source} no longer resolves where it did when the recipe was approved (now ${moved.real}); the operator approves the recipe again` };
  }
  return { approved: true, recipe: loaded.recipe, sha256: loaded.sha256, path: loaded.path, secret_files: loaded.secret_files, ...(loaded.host_mounts ? { host_mounts: loaded.host_mounts } : {}) };
}

// Called only by bin/approve-environment.mjs (an operator at a terminal) and bin/check-environment.mjs --trial --approve (after a
// trial in which every item passed); never by a tracker tool.
// expectedSha256, when given, is the hash the operator confirmed; the recipe bytes must still hash to it. expectedMounts,
// when given, are the host mounts the operator or the trial saw; each must still resolve to the same place.
export function recordApproval(stateDir, repo, expectedSha256, expectedMounts) {
  const loaded = loadRecipe(repo);
  if (expectedSha256 !== undefined && loaded.sha256 !== expectedSha256) {
    throw new Error("the recipe changed while it was being approved; nothing was approved");
  }
  if (loaded.problems.length) throw new Error(`cannot approve an invalid recipe: ${loaded.problems.join("; ")}`);
  if (expectedMounts !== undefined && JSON.stringify(pinnedMounts(expectedMounts)) !== JSON.stringify(pinnedMounts(loaded.host_mounts))) {
    throw new Error("a host mount resolved elsewhere while the recipe was being approved; nothing was approved");
  }
  const record = { repo: loaded.root, sha256: loaded.sha256, approved_at: new Date().toISOString(), ...(loaded.host_mounts ? { host_mounts: pinnedMounts(loaded.host_mounts) } : {}) };
  writeJson(approvalFile(stateDir, repo), record);
  return record;
}

// ---- git hygiene of the recipe file

// true when git tracks the recipe file (an approval of a tracked file would let a commit change what was approved).
// `ls-files --error-unmatch` exits 0 when the path is in the index and 1 when it is not (git documents exit 1 for an unmatched
// path); any other status (128: a corrupt or unreadable index, not a repository) throws GitFailed, never "untracked".
// { resolved: true }: repo is already a recipeRoot() result (the import resolves it once), so it is not resolved again
export function recipeTracked(repo, { resolved = false } = {}) {
  const root = resolved ? repo : recipeRoot(repo);
  return !isGitAbsent(gitExact(["ls-files", "--error-unmatch", "--", `${RECIPE_DIR}/${RECIPE_FILE}`], { cwd: root, okExits: [1] }));
}

// The exclude update, decided from one read: -> null when a rule already ignores the recipe, or { file, existing, mode, content }: the exclude file's path, its bytes as read once (null when it
// does not exist), its permission bits, and the bytes it will hold. Nothing is read again when it is applied.
// `check-ignore -q` exits 0 when ignored and 1 when not (as git documents); any other status, and an exclude path git cannot
// give, throws (gitExact), never "not ignored" or "no exclude file". { strict: true } (the import) is about the exclude file
// itself: it must be a regular file.
export function planExcludeRecipeDir(root, { strict = false, beforeParent = null, beforeRead = null } = {}) {
  const rel = `${RECIPE_DIR}/${RECIPE_FILE}`;
  // strict (the import): the exclude file is checked with lstat before anything reads it (git's check-ignore included) and before
  // the decision whether an update is needed, so no branch below can skip it: absent, or a regular file with exactly one link. A
  // symlink would be followed by a read (possibly into a secret of the source) and replaced by the rename; a file with more than
  // one link may be a file of the source (a listed secret) under a second name. Both are refused unread.
  const file = excludeFileOf(root, { named: strict });
  let st = null;
  if (strict) {
    // the caller's check of the exclude file's resolved parent directory (the import: a directory of the source is refused),
    // before any call names the final component: decided by the directory, never by the file
    if (beforeParent) beforeParent(path.dirname(file));
    try {
      st = fs.lstatSync(file);
    } catch (e) {
      if (e?.code !== "ENOENT") throw e;
    }
    if (st && st.isSymbolicLink()) throw Object.assign(new Error(`${file} is a symlink`), { code: "ELOOP" });
    if (st && !st.isFile()) throw Object.assign(new Error(`${file} is not a regular file`), { code: "EISDIR" });
    if (st && st.nlink > 1) {
      throw Object.assign(new Error(`${file} has ${st.nlink} hard links; only an exclude file with one link is read`), { code: "EMLINK" });
    }
    // the caller's check of the resolved file (the import: not a file of the source), after the lstat above decided the final
    // component (a symlink or a multiply linked file is refused from that lstat alone, its referent never stat'ed or resolved) and
    // before git or Node reads anything of it
    if (beforeRead) beforeRead(file);
  }
  const ignored = gitExact(["check-ignore", "-q", "--", rel], { cwd: root, okExits: [1] });
  if (!isGitAbsent(ignored)) return null;
  // only ENOENT means absent; any other error (EACCES, EISDIR, ELOOP, EIO) throws, and nothing is written. Not strict (the
  // approval commands): read as before, through a symlink.
  let existing;
  let mode = null;
  if (strict) {
    existing = st ? fs.readFileSync(file) : null;
    if (st) mode = st.mode & 0o7777;
  } else {
    existing = readIfExists(file);
    if (existing !== null) mode = fs.statSync(file).mode & 0o7777;
  }
  // the exclude file's own bytes stay as they are (never decoded and re-encoded); the rule is appended after them
  const current = existing ?? Buffer.alloc(0);
  // every directory the write will create, outermost first: the missing ancestors of the exclude file, found now (lstat, so a
  // dangling symlink counts as there). The write creates exactly these and nothing else, so a caller that checks this list
  // and the file names has checked every entry the write makes.
  const dirs = [];
  if (existing === null) {
    for (let up = path.dirname(file); ; up = path.dirname(up)) {
      try {
        fs.lstatSync(up);
        break;
      } catch (e) {
        if (e?.code !== "ENOENT") throw e;
      }
      dirs.unshift(up);
      if (path.dirname(up) === up) break;
    }
  }
  const sep = current.length && current[current.length - 1] !== 0x0a ? "\n" : "";
  return {
    file,
    existing,
    mode,
    content: Buffer.concat([current, Buffer.from(`${sep}/${RECIPE_DIR}/\n`, "utf8")]),
    dirs,
    // the staging file's name, decided once with the plan so a caller can check the exact path before the first write
    tmp: `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`,
  };
}

// Write a planned exclude update (planExcludeRecipeDir). A temp file beside it, renamed over it: a write that fails partway
// leaves the exclude file as it was, never truncated. -> true when it wrote
export function applyExcludePlan(plan) {
  if (plan === null) return false;
  const { file, existing, mode, content } = plan;
  // only the directories the plan lists are created, one by one (never a recursive mkdir that could make more): a directory
  // that appeared meanwhile (EEXIST) is another writer's and is left alone
  for (const d of plan.dirs ?? []) {
    try {
      fs.mkdirSync(d);
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
    }
  }
  const tmp = plan.tmp ?? `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  // One exclusive create writes the whole file: the path is never opened a second time, so a writer that replaces it after
  // the create cannot make this run write through (or later remove) a file it did not create. A new file keeps the existing
  // file's permission bits (as far as the process umask allows) at creation, with no later path-based chmod.
  // A failure of the create itself (EEXIST, EINTR, anything) leaves the path alone: only its success makes the temp this run's.
  let created = false;
  try {
    fs.writeFileSync(tmp, content, { flag: "wx", mode: mode ?? 0o666 });
    created = true;
    fs.renameSync(tmp, file);
  } catch (e) {
    // The create is one call, so a throw from it does not say whether the file exists. Only the errors write(2) and close(2)
    // give (the create happened, the bytes did not all land) make the temp this run's; any error open(2) gives (EEXIST,
    // EINTR, EACCES ...) leaves the path alone, as it may be another writer's.
    if (!created && !["ENOSPC", "EIO", "EDQUOT", "EFBIG"].includes(e?.code)) throw e;
    // the cleanup's own result is checked: a temp file left behind is named on the error (e.leftover), never dropped silently
    try {
      fs.unlinkSync(tmp);
    } catch (u) {
      if (u?.code !== "ENOENT") {
        e.leftover = tmp;
        e.leftoverError = u.code ?? u.message;
      }
    }
    throw e;
  }
  return true;
}

// Add the recipe's directory to the repo's git exclude file when no rule ignores the recipe. -> true when it did.
// `plan`, when given, is the update planExcludeRecipeDir decided earlier; it is written as decided, with nothing read again.
export function excludeRecipeDir(root, plan = planExcludeRecipeDir(root)) {
  return applyExcludePlan(plan);
}

// The repo's git exclude file, exactly as git names it. Throws AmbiguousGitOutput when git's answer cannot be read exactly
// (never a trimmed or guessed path) and GitFailed when the query fails, so a caller can check this before it writes anything.
// { named: true }: the path as the git directory names it, with a symlink at the exclude file itself left as a symlink. git's
// absolute form resolves that final link (it answers with the link's target), so a lstat of it would never see the link.
export function excludeFileOf(root, { named = false } = {}) {
  if (named) {
    const n = gitValue(root, ["rev-parse", "--git-path", "info/exclude"]);
    if (n.ambiguous) throw new AmbiguousGitOutput(root, "rev-parse --git-path info/exclude");
    // never path.resolve/join on it: a ".." after a symlink would collapse lexically; nativePath resolves the directory as the OS does
    const abs = path.isAbsolute(n.value) ? n.value : `${root}${path.sep}${n.value}`;
    return path.join(nativePath(path.dirname(abs)), path.basename(abs));
  }
  const r = gitValue(root, ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"]);
  if (r.ambiguous) throw new AmbiguousGitOutput(root, "rev-parse --git-path info/exclude");
  if (!path.isAbsolute(r.value)) throw new AmbiguousGitOutput(root, "rev-parse --git-path info/exclude (not an absolute path)");
  // the directory resolved as the OS does; the file's own name kept, so a caller's lstat sees a symlink there as a symlink
  return path.join(nativePath(path.dirname(r.value)), path.basename(r.value));
}

// A valid recipe that has no approval yet, in the shape approvedRecipe returns, for the preflight's trial mode (a trial runs
// what the operator has not approved). It records nothing. -> { approved: true, trial: true, ... } or approvedRecipe's refusal
export function trialRecipe(stateDir, repo) {
  const loaded = loadRecipe(repo);
  if (!loaded.exists) return { approved: false, reason: "no-file", detail: loaded.problems[0], problems: loaded.problems };
  if (loaded.problems.length) return { approved: false, reason: "invalid", detail: `the recipe is invalid: ${loaded.problems.join("; ")}`, problems: loaded.problems };
  return { approved: true, trial: true, recipe: loaded.recipe, sha256: loaded.sha256, path: loaded.path, secret_files: loaded.secret_files, ...(loaded.host_mounts ? { host_mounts: loaded.host_mounts } : {}) };
}

// ---- preflight pass record (PD-4)

const passFile = (stateDir, repo) => path.join(stateRoot(stateDir), "preflight", `${preflightKeyOf(repo)}.json`);

export const readPassRecord = (stateDir, repo) => {
  const r = readJson(passFile(stateDir, repo));
  return isObject(r) ? r : null;
};

// The generation (PD-1): one file per repo beside the pass record holding a random token. A preflight reserves a token before
// it checks anything; a creation reserves a new one when it consumes a pass. A pass record is written only while the token
// its preflight reserved is still the file's token, so a preflight that was replaced while it ran writes nothing.
const genFile = (stateDir, repo) => path.join(stateRoot(stateDir), "preflight", `${preflightKeyOf(repo)}.gen`);
const withGenLock = (stateDir, repo, fn) => {
  const file = genFile(stateDir, repo);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withFileLock(`${file}.lock`, fn);
};

// -> the repo's current token, or null when none was ever reserved
export function currentPassGeneration(stateDir, repo) {
  try {
    const token = fs.readFileSync(genFile(stateDir, repo), "utf8").trim();
    return token || null;
  } catch {
    return null;
  }
}

// A new token for the repo, and no pass record: whatever the earlier token held is no longer current. -> the token
export function reservePassGeneration(stateDir, repo) {
  return withGenLock(stateDir, repo, () => {
    const token = crypto.randomBytes(16).toString("hex");
    const file = genFile(stateDir, repo);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, `${token}\n`);
    fs.renameSync(tmp, file);
    fs.rmSync(passFile(stateDir, repo), { force: true });
    return token;
  });
}

// record: { recipe_sha256, base_commit, path_env, repos }; repos is the set of repos the preflight checked together.
// generation: the token reservePassGeneration returned to this preflight. The record is written, with the token, only while that
// token is the repo's current one (checked under the lock that reserving takes); otherwise nothing is written and the answer is null.
export function writePassRecord(stateDir, repo, record, generation) {
  if (typeof generation !== "string" || !generation) return null;
  return withGenLock(stateDir, repo, () => {
    if (currentPassGeneration(stateDir, repo) !== generation) return null;
    const stored = { ...record, generation, repos: [...new Set((record.repos ?? []).map(String))].sort(), passed_at: new Date().toISOString() };
    writeJson(passFile(stateDir, repo), stored);
    return stored;
  });
}

// With a generation, only a record that holds that token is deleted (a newer preflight's record stays).
export function deletePassRecord(stateDir, repo, generation) {
  if (generation === undefined) return fs.rmSync(passFile(stateDir, repo), { force: true });
  withGenLock(stateDir, repo, () => {
    if (readPassRecord(stateDir, repo)?.generation === generation) fs.rmSync(passFile(stateDir, repo), { force: true });
  });
}

// ---- container baselines of a preflight: <stateDir>/baselines/<preflight key>.json beside the pass record

const baselinesFile = (stateDir, repo) => path.join(stateRoot(stateDir), "baselines", `${preflightKeyOf(repo)}.json`);

// records: [{claim, base_commit, sigs, capped, truncated, environment, comparator, digest}], one per baseline-captured claim.
// -> the sha256 of the file as written, which the pass record and the verification digest carry
export function writeBaselines(stateDir, repo, records) {
  writeJson(baselinesFile(stateDir, repo), { records });
  return baselinesDigest(stateDir, repo);
}

export function readBaselines(stateDir, repo) {
  const r = readJson(baselinesFile(stateDir, repo));
  return isObject(r) && Array.isArray(r.records) ? r.records : null;
}

// -> the sha256 of the baselines file's bytes, or null when there is none
export function baselinesDigest(stateDir, repo) {
  try {
    return sha256(fs.readFileSync(baselinesFile(stateDir, repo)));
  } catch {
    return null;
  }
}

// ---- workspace merge (PD-7)

// The recipe is untrusted data: whether a Compose value is a host path is decided by its field and the field's type,
// never by how the value is spelled. The helpers below name the three kinds of field:
//   hostPath     the field always holds a host path (long-form bind source, env_file, label_file, develop.watch path,
//                top-level secrets/configs file): a bare name, "./x" and "../x" are all repo-relative
//   contextPath  a build context, which is a host path unless it is a URL, a git reference or another reference
//   short volume the "source:target" string, where only a source that starts with "." is a path (a bare name is a
//                named volume)
// Absolute paths (and ~) are kept as written; a relative path that leaves the repo's directory is a problem.
const isAbsoluteLike = (s) => path.isAbsolute(s) || path.win32.isAbsolute(s) || s.startsWith("~");

const isContextPath = (s) =>
  typeof s === "string" && s.length > 0 && !isAbsoluteLike(s) &&
  !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(s) && !/^git@/.test(s) && !/^github\.com\//.test(s);

// resolve a repo-relative path against the repo's (already normalised) directory in the workspace; null when it leaves that directory
function inRepo(base, rel) {
  const joined = path.posix.normalize(path.posix.join(base, rel.replaceAll("\\", "/")));
  const within = base === "." ? !(joined === ".." || joined.startsWith("../")) : joined === base || joined.startsWith(base + "/");
  if (!within) return null;
  return joined === "." ? "." : `./${joined}`;
}

function rebaser(alias, dir, problems) {
  const fix = (rel, what) => {
    const r = inRepo(dir, rel);
    if (r === null) problems.push(`${alias}: ${what} ${rel} leaves the repo's directory`);
    return r ?? rel;
  };
  const hostPath = (p, what) => (typeof p === "string" && p.length > 0 && !isAbsoluteLike(p) ? fix(p, what) : p);
  const contextPath = (p, what) => (isContextPath(p) ? fix(p, what) : p);
  // a path-or-{path} entry, as env_file and label_file take it
  const pathEntry = (e, what) => (isObject(e) ? (typeof e.path === "string" ? { ...e, path: hostPath(e.path, what) } : e) : hostPath(e, what));
  return { fix, hostPath, contextPath, pathEntry };
}

// Rewrite every relative host path of one service so it resolves against the repo's directory in the workspace.
function rebaseService(alias, dir, svc, problems) {
  if (!isObject(svc)) return structuredClone(svc);
  const out = structuredClone(svc);
  const { fix, hostPath, contextPath, pathEntry } = rebaser(alias, dir, problems);
  if (isObject(getOwn(out, "extends")) && hasOwn(out.extends, "file")) {
    problems.push(`${alias}: a service has \`extends\` with a \`file\`; the model may not pull in another Compose file`);
  }
  if (hasOwn(out, "build")) {
    const b = out.build;
    if (typeof b === "string") out.build = contextPath(b, "build context");
    else if (isObject(b)) {
      const ctx = hasOwn(b, "context") ? b.context : ".";
      if (typeof ctx === "string") {
        if (isContextPath(ctx)) {
          b.context = fix(ctx, "build context");
          // the dockerfile is relative to the context; it must stay inside the repo
          if (typeof b.dockerfile === "string" && isContextPath(b.dockerfile)) fix(path.posix.join(ctx, b.dockerfile), "dockerfile");
        } else if (!hasOwn(b, "context")) b.context = fix(".", "build context");
      }
      const extra = getOwn(b, "additional_contexts");
      if (Array.isArray(extra)) {
        b.additional_contexts = extra.map((e) => {
          if (typeof e !== "string" || !e.includes("=")) return e;
          const i = e.indexOf("=");
          return `${e.slice(0, i + 1)}${contextPath(e.slice(i + 1), "additional build context")}`;
        });
      } else if (isObject(extra)) {
        const next = {};
        for (const [name, value] of Object.entries(extra)) setOwn(next, name, contextPath(value, "additional build context"));
        b.additional_contexts = next;
      }
    }
  }
  if (Array.isArray(getOwn(out, "volumes"))) {
    out.volumes = out.volumes.map((v) => {
      if (typeof v === "string") {
        // short form: a bare source is a named volume; a source starting with "." is a host path
        const i = v.indexOf(":");
        const src = i < 0 ? v : v.slice(0, i);
        return i >= 0 && src.startsWith(".") ? `${fix(src, "volume source")}${v.slice(i)}` : v;
      }
      // long form: a bind mount's source is always a host path, however it is spelled
      if (isObject(v) && v.type === "bind") return { ...v, source: hostPath(v.source, "volume source") };
      return v;
    });
  }
  for (const key of ["env_file", "label_file"]) {
    if (hasOwn(out, key)) out[key] = Array.isArray(out[key]) ? out[key].map((e) => pathEntry(e, key)) : pathEntry(out[key], key);
  }
  const watch = isObject(getOwn(out, "develop")) ? getOwn(out.develop, "watch") : undefined;
  if (Array.isArray(watch)) {
    out.develop.watch = watch.map((w) => (isObject(w) && typeof w.path === "string" ? { ...w, path: hostPath(w.path, "develop watch path") } : w));
  }
  return out;
}

// recipesByAlias: { alias: { dir, recipe, sha256 } } (or a Map of the same) where dir is the repo's path relative to the
// workspace root (it need not be the alias) and recipe/sha256 are an approved recipe and its hash.
// -> { compose, services, sha256, problems }; the Compose model is for a project directory at the workspace root.
export function mergedCompose(recipesByAlias) {
  const problems = [];
  const compose = { services: {} };
  const services = [];
  const kinds = ["services", "networks", "volumes", "secrets", "configs"];
  const owners = new Map(kinds.map((k) => [k, new Map()]));
  const entries = recipesByAlias instanceof Map ? [...recipesByAlias] : Object.keys(recipesByAlias).map((a) => [a, recipesByAlias[a]]);
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [alias, entry] of entries) {
    if (normalizeAlias(alias) === null) {
      problems.push(`alias ${JSON.stringify(alias)} must be a non-empty string without control characters`);
      continue;
    }
    const { recipe } = entry;
    const where = normalizeDir(entry.dir);
    if (where.problem) {
      problems.push(`${alias}: ${where.problem}`);
      continue;
    }
    const dir = where.value;
    const model = recipe.compose;
    if (hasOwn(model, "include")) problems.push(`${alias}: the Compose model has a top-level \`include\`; the model may not pull in another Compose file`);
    for (const kind of kinds) {
      const section = getOwn(model, kind);
      for (const [name, def] of Object.entries(isObject(section) ? section : {})) {
        if (owners.get(kind).has(name)) {
          problems.push(`${kind === "services" ? "service" : kind.slice(0, -1)} name ${name} is defined by both ${owners.get(kind).get(name)} and ${alias}`);
          continue;
        }
        owners.get(kind).set(name, alias);
        if (kind === "services") setOwn(compose.services, name, rebaseService(alias, dir, def, problems));
        else {
          if (!hasOwn(compose, kind)) compose[kind] = {};
          const copy = structuredClone(def ?? {});
          if ((kind === "secrets" || kind === "configs") && isObject(copy) && typeof copy.file === "string") {
            copy.file = rebaser(alias, dir, problems).hostPath(copy.file, `${kind.slice(0, -1)} file`);
          }
          setOwn(compose[kind], name, copy);
        }
      }
    }
    for (const [key, value] of Object.entries(model)) {
      if (!kinds.includes(key) && key !== "include" && key !== "name" && key !== "version" && !hasOwn(compose, key)) setOwn(compose, key, structuredClone(value));
    }
    for (const s of recipe.services) services.push(s);
  }
  const hash = sha256(entries.filter(([a]) => normalizeAlias(a) !== null).map(([a, r]) => `${a}:${r.sha256}`).join("\n"));
  return { compose, services, sha256: hash, problems };
}
