import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { approvedRecipe, loadRecipe, mergedCompose, MOUNTED_SECRET_LIMIT } from "./environment.mjs";
import * as WS from "./workspace.mjs";
import { classifyRun, classifyStoredRun, evidenceDigest, reproClaim, nodeReportContainerScript } from "./repro-evidence.mjs";
import { vitestReportFlags } from "./vitest-reporter.mjs";
import { gitAbsent, GIT_ABSENT_REASON, COMPARATOR_VERSION } from "../bin/check-delta.mjs";
import {
  parseDecomposableCheck,
  synthesizeCheckArgv,
  structuredCheckProblem,
  stepCacheKey,
  deploymentFingerprint,
  prewarmServiceSteps,
  buildClaimProbeArgv,
} from "./runtime-proof-batch.mjs";
import { containerEnvironment } from "./test-lifecycle.mjs";

const exec = promisify(execFile);
const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
// Test seam: how often the costly reads below ran (a test reads the delta around one call).
export const perf = { fingerprint: 0, receiptParses: 0 };
function write(file, value) {
  const temp = file + "." + crypto.randomUUID();
  const bytes = JSON.stringify(value, null, 2) + "\n";
  fs.writeFileSync(temp, bytes, { mode: 0o600 });
  fs.renameSync(temp, file);
  return bytes;
}
const inside = (root, file) => file === root || file.startsWith(root + path.sep);
const git = (dir, args) => execFileSync("git", ["-C", dir, ...args], { maxBuffer: 16 * 1024 * 1024 });
export function gitCommonDir(dir) {
  return fs.realpathSync(git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).toString().trim());
}

export function gitRepo(dir) {
  return git(dir, ["rev-parse", "--show-toplevel"]).toString().trim();
}

// Capture Git's tracked and non-ignored working files. The exact bytes copied are the bytes hashed. With `setupOutput` (a
// deployment of an approved recipe), the destination also gets the output of the recipe's `setup_cmds` (e.g.
// `node_modules/.bin/eslint`), so a check runs against what preflight probed. That output is derived from one clean run of
// setup at snapshot time (copySetupOutput), never from the worktree's ignored files, so it does not depend on the worktree's
// history (a retried, interrupted or no-op setup, a cache written between attempts). `setupOutput` is either true (each
// repo's recipe is read from its `dir`) or {rel: {setup_cmds, secret_files}}, the approved recipe of each repo by its
// directory in the snapshot. `pathEnv`, when given, is the PATH that clean setup run uses (the build's path_env, as in
// preflight); without it the run uses the tracker's own PATH. The setup output is copied, never hashed: it is the
// recipe's product, and a cache written into it must not change the fingerprint receipts are matched by. A recipe with no `setup_cmds` adds nothing, and no path the
// recipe lists in `secret_files` ever enters the snapshot (secrets reach a service only as Compose secrets).
export function snapshot(repos, destination, options = {}) { return driveSync(snapshotSteps(repos, destination, options)); }
// The same snapshot for a caller that awaits it: setup commands run as child processes the event loop is not blocked by, and the
// long copies yield to it between batches of files. `setupCacheDir` (a deployment's content-addressed setup output cache) and
// `recipeSha` (the approved recipe's digest) switch the setup output cache on.
export function snapshotAsync(repos, destination, options = {}) { return driveAsync(snapshotSteps(repos, destination, options)); }

// A snapshot or setup step is a generator: it yields `null` where the caller may let other work run, and `{ run }` to have a
// shell command run (the driver answers with { status, error }). driveSync is the blocking driver, driveAsync the awaiting one.
const spawnShellSync = ({ cmd, cwd, env }) => {
  const r = spawnSync("/bin/sh", ["-c", cmd], { cwd, env, stdio: "ignore", timeout: SETUP_TIMEOUT_SEC * 1000, killSignal: "SIGKILL" });
  return { status: r.status, error: r.error };
};
const spawnShellAsync = ({ cmd, cwd, env }) => new Promise((resolve) => {
  let child;
  try { child = spawn("/bin/sh", ["-c", cmd], { cwd, env, stdio: "ignore", timeout: SETUP_TIMEOUT_SEC * 1000, killSignal: "SIGKILL" }); }
  catch (error) { resolve({ status: null, error }); return; }
  let settled = false;
  const settle = (value) => { if (!settled) { settled = true; resolve(value); } };
  child.on("error", (error) => settle({ status: null, error }));
  child.on("close", (status, signal) => settle({ status, error: signal ? new Error(`killed by ${signal}`) : undefined }));
});
function driveSync(gen) {
  let step = gen.next();
  while (!step.done) step = gen.next(step.value?.run ? spawnShellSync(step.value.run) : undefined);
  return step.value;
}
async function driveAsync(gen) {
  let step = gen.next();
  try {
    while (!step.done) {
      const answer = step.value?.run ? await spawnShellAsync(step.value.run) : await new Promise((resolve) => setImmediate(resolve));
      step = gen.next(answer);
    }
  } catch (err) { gen.return?.(); throw err; }
  return step.value;
}
const TICK_EVERY = 400;

function* snapshotSteps(repos, destination, { setupOutput = false, pathEnv, setupCacheDir, recipeSha } = {}) {
  const heads = {}, contents = {};
  const repoPaths = new Map(repos.map(({ dir, rel = "." }) => [path.resolve(dir), rel]));
  for (const { dir, rel = ".", exclude = [], clean_setup_output } of repos) {
    heads[rel] = git(dir, ["rev-parse", "HEAD"]).toString().trim();
    const realDir = fs.realpathSync(dir);
    const files = git(dir, ["ls-files", "-z", "--deduplicate", "--cached", "--others", "--exclude-standard"]).toString().split("\0").filter(Boolean).sort();
    // A gitlink is represented by the registered child snapshot, at the exact
    // path and revision pinned by the parent's index. Detect uninitialized links too.
    const gitlinks = new Map();
    for (const entry of git(dir, ["ls-files", "--stage", "-z"]).toString().split("\0")) {
      const match = /^160000 ([a-f0-9]+) (\d)\t([\s\S]+)$/.exec(entry);
      if (match) gitlinks.set(match[3], { sha: match[1], stage: match[2] });
    }
    const hash = crypto.createHash("sha256");
    const written = [];
    const parentOk = new Set(), madeDirs = new Set();
    let counted = 0;
    for (const name of files) {
      if (++counted % TICK_EVERY === 0) yield null;
      if (name.split("/").some((part) => [".git", ".spec-ralph", "review-run"].includes(part))) continue;
      const from = path.resolve(dir, name);
      if (exclude.includes(from)) continue;
      if (!inside(dir, from)) throw new Error("invalid path in Git snapshot");
      const link = gitlinks.get(name);
      if (link) {
        if (repoPaths.get(from) !== path.join(rel, name))
          throw new Error(`snapshot requires checked-in files at ${name}; submodules need an explicit workspace repo at that path`);
        if (!fs.existsSync(path.join(from, ".git")) || fs.realpathSync(gitRepo(from)) !== fs.realpathSync(from))
          throw new Error(`initialize registered submodule ${name} before reviewing`);
        if (link.stage !== "0" || git(from, ["rev-parse", "HEAD"]).toString().trim() !== link.sha)
          throw new Error(`registered submodule ${name} must be checked out at its pinned commit ${link.sha}`);
        hash.update(JSON.stringify([name, "gitlink", link.sha]));
        continue;
      }
      const st = fs.lstatSync(from, { throwIfNoEntry: false });
      if (!st) continue;
      if (!parentOk.has(path.dirname(from))) {
        if (!inside(realDir, fs.realpathSync(path.dirname(from)))) throw new Error(`snapshot parent leaves its repo: ${name}`);
        parentOk.add(path.dirname(from));
      }
      if (st.isDirectory()) throw new Error(`snapshot requires checked-in files at ${name}; submodules need an explicit workspace repo`);
      let bytes, mode;
      if (st.isSymbolicLink()) {
        const link = fs.readlinkSync(from);
        if (path.isAbsolute(link) || !inside(dir, path.resolve(path.dirname(from), link))) throw new Error(`snapshot link leaves its repo: ${name}`);
        bytes = Buffer.from(link);
        mode = "link";
      } else if (st.isFile()) {
        bytes = fs.readFileSync(from);
        mode = st.mode & 0o111 ? "755" : "644";
      } else throw new Error(`unsupported snapshot file: ${name}`);
      hash.update(JSON.stringify([name, mode, digest(bytes)]));
      if (destination) {
        const to = path.resolve(destination, rel, name);
        if (!madeDirs.has(path.dirname(to))) { fs.mkdirSync(path.dirname(to), { recursive: true }); madeDirs.add(path.dirname(to)); }
        if (mode === "link") fs.symlinkSync(bytes.toString(), to);
        else fs.writeFileSync(to, bytes, { mode: Number.parseInt(mode, 8) });
        written.push(name);
      }
    }
    const contentHash = hash.digest("hex");
    if (destination && setupOutput) {
      // `clean_setup_output`: what setupProduced listed in `dir` itself right after setup, when `dir` is a tree the caller
      // made fresh for this deployment (preflight's temporary worktree: secrets placed, then setup, nothing else), so it is
      // the clean run already; every other deployment runs setup in a scratch tree here
      if (Array.isArray(clean_setup_output)) yield* copyProducedSteps(dir, path.resolve(destination, rel), clean_setup_output);
      else {
        const given = typeof setupOutput === "object" ? setupOutput[rel] : undefined;
        const cache = setupCacheDir && recipeSha ? { dir: setupCacheDir, recipeSha, head: heads[rel], contentHash } : null;
        yield* copySetupOutputSteps(dir, path.resolve(destination, rel), written, given ?? recipeSetup(dir), pathEnv, cache);
      }
    }
    contents[rel] = contentHash;
  }
  return { heads, digest: digest(JSON.stringify(contents)) };
}

const SETUP_TIMEOUT_SEC = 900;
export { SETUP_TIMEOUT_SEC };
const SKIPPED_PARTS = [".git", ".spec-ralph", "review-run"];

// The setup commands and secret files of the valid recipe in `dir`, or null when it has none or an invalid one.
function recipeSetup(dir) {
  let loaded;
  try { loaded = loadRecipe(dir); } catch { return null; }
  if (!loaded.exists || loaded.problems.length) return null;
  return { setup_cmds: loaded.recipe?.setup_cmds ?? [], secret_files: loaded.secret_files ?? [] };
}

// Every file and symlink under `root` (repo-relative, "/"-separated); links are listed, never followed.
function listTree(root) {
  const out = new Map();
  const walk = (abs, rel) => {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(abs, entry.name), name);
      else if (entry.isSymbolicLink() || entry.isFile()) out.set(name, entry.isSymbolicLink() ? "link" : "file");
    }
  };
  walk(root, "");
  return out;
}

const secretPath = (secretFiles, name) => (secretFiles ?? []).map((s) => String(s).replace(/\/+$/, "")).some((s) => name === s || name.startsWith(s + "/"));

// The setup output of a clean run: the ignored files Git lists in `tree` (a Git worktree made fresh for the run, holding
// only the snapshot's files and the secret files before setup ran), less every path under a `secret_files` entry, `.git`,
// `.spec-ralph` or `review-run`. Sorted repo-relative paths. The one rule every deployment's setup output follows.
export function setupProduced(tree, secretFiles = []) {
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[name];
  return execFileSync("git", ["-C", tree, "ls-files", "-z", "--others", "--ignored", "--exclude-standard"], { env, maxBuffer: 1024 * 1024 * 1024 })
    .toString().split("\0").filter(Boolean)
    .filter((name) => !secretPath(secretFiles, name) && !name.split("/").some((part) => SKIPPED_PARTS.includes(part))).sort();
}

// Copy the setup output `names` from the clean-run tree `from` into the snapshot `to`. Left out: a path in a nested repo, a
// path the snapshot already holds (its bytes are the hashed bytes), one that is no longer a file or symlink, and a symlink
// whose target, absolute or relative, leaves `from`; a kept link is written relative, so it resolves wherever the tree is
// mounted. A failure to copy one entry is skipped.
// Returns { errors }: how many entries failed to copy (skipped, as always); a caller that stores the result checks it is 0.
function* copyProducedSteps(from, to, names) {
  const root = fs.realpathSync(from);
  const realTo = fs.realpathSync(to);
  const nested = new Map();
  const inNestedRepo = (name) => {
    const parts = name.split("/");
    for (let i = 1; i < parts.length; i++) {
      const sub = parts.slice(0, i).join("/");
      if (!nested.has(sub)) nested.set(sub, fs.existsSync(path.join(root, sub, ".git")));
      if (nested.get(sub)) return true;
    }
    return false;
  };
  // per directory, not per file: whether its real path stays inside the tree (source side) and whether it exists inside `to`
  const sourceDirs = new Map(), madeDirs = new Set();
  let errors = 0, counted = 0;
  for (const name of [...new Set(names)].sort()) {
    if (++counted % TICK_EVERY === 0) yield null;
    if (name.split("/").some((part) => SKIPPED_PARTS.includes(part)) || inNestedRepo(name)) continue;
    const src = path.join(root, name), dest = path.join(to, name);
    if (!inside(root, src) || !inside(to, dest) || fs.lstatSync(dest, { throwIfNoEntry: false })) continue;
    try {
      const srcDir = path.dirname(src);
      if (!sourceDirs.has(srcDir)) sourceDirs.set(srcDir, inside(root, fs.realpathSync(srcDir)));
      if (!sourceDirs.get(srcDir)) continue;
      const st = fs.lstatSync(src);
      let link = null;
      if (st.isSymbolicLink()) {
        const raw = fs.readlinkSync(src);
        // an absolute target may name the tree by either spelling of its path
        const target = path.isAbsolute(raw) && inside(from, path.resolve(raw)) ? path.join(root, path.relative(from, path.resolve(raw))) : path.resolve(path.dirname(src), raw);
        if (!inside(root, target)) continue;
        link = path.relative(path.dirname(src), target) || ".";
      } else if (!st.isFile()) continue;
      const destDir = path.dirname(dest);
      if (!madeDirs.has(destDir)) {
        fs.mkdirSync(destDir, { recursive: true });
        if (!inside(realTo, fs.realpathSync(destDir))) continue;
        madeDirs.add(destDir);
      }
      if (link !== null) fs.symlinkSync(link, dest);
      else {
        // an APFS clone where the volume supports it, an ordinary copy otherwise (the flag falls back by itself)
        fs.copyFileSync(src, dest, fs.constants.COPYFILE_FICLONE);
        fs.chmodSync(dest, st.mode & 0o777);
      }
    } catch { errors++; /* left out */ }
  }
  return { errors };
}

// Add to `to` the setup output of one clean run of `setup.setup_cmds` (the only source of a deployment's setup output; the
// worktree `dir` is never searched for it, since what its ignored files hold depends on its history). The clean run: the
// snapshot's files (`written`, already in `to`) are laid out in a scratch tree, a temporary detached worktree of `dir`'s
// repo at HEAD with its index read from HEAD, so a setup command that reads Git metadata (the revision, `git diff`, a
// `prepare` hook) sees what it sees in `dir`; the recipe's `secret_files` are copied in from `dir` (a setup command may read
// one, as it may in preflight); the setup commands run there; and the setup output is exactly the ignored paths the scratch
// tree then holds (Git's own listing; without Git, a plain directory, the paths that appeared). Never copied: a path the
// recipe lists in `secret_files` (or one under it) even if setup wrote it, a path under `.git`, `.spec-ralph` or
// `review-run` or in a nested repo, a path the snapshot already holds (its bytes are the hashed bytes), and a symlink whose
// target, absolute or relative, leaves the scratch tree; a kept link is written relative, so it resolves wherever the tree
// is mounted. A recipe with no `setup_cmds` copies nothing and runs nothing. A failing setup command stops the rest and is
// not thrown (the deployment's checks then report what is missing); its output is discarded, since it may print a secret.
// ---- the setup output cache: <stateDir>/setup-cache/<key>/{manifest.json, tree/}
// An entry is the setup output of one successful clean run, keyed by everything that run could depend on: the approved recipe's
// digest, its setup commands and secret files (names and contents), the PATH setup ran with, the platform and Node version, the
// repo's HEAD and the digest of every snapshot file (so every lockfile, and any source a setup command builds from, is covered).
// A key is withheld, and nothing is cached or reused, when the recipe digest is unknown, the repo has no lockfile (nothing pins
// what a package manager would fetch), or a secret file cannot be read as a file inside the repo.
const LOCKFILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "bun.lock", "composer.lock", "Gemfile.lock",
  "poetry.lock", "Pipfile.lock", "uv.lock", "go.sum", "pdm.lock", "mix.lock", "pubspec.lock"]);
const SETUP_CACHE_KEEP = 3;
const SETUP_CACHE_GRACE_MS = 15 * 60 * 1000; // an entry used this recently is never evicted: a deployment may be copying from it

function setupCacheKey(dir, written, setup, pathEnv, cache) {
  if (!cache?.dir || !cache.recipeSha || !cache.head || !cache.contentHash) return null;
  const lockfiles = written.filter((name) => LOCKFILES.has(path.posix.basename(name)));
  if (!lockfiles.length) return null;
  const realDir = fs.realpathSync(dir);
  const secrets = [];
  for (const name of (setup.secret_files ?? []).map((x) => String(x).replace(/\/+$/, "")).sort()) {
    try {
      const real = fs.realpathSync(path.join(dir, name));
      if (!inside(realDir, real) || !fs.statSync(real).isFile()) return null;
      secrets.push([name, digest(fs.readFileSync(real))]);
    } catch { return null; }
  }
  return digest(JSON.stringify(["setup-cache-1", cache.recipeSha, setup.setup_cmds, secrets, typeof pathEnv === "string" && pathEnv ? pathEnv : (process.env.PATH ?? ""),
    process.platform, process.arch, process.version, cache.head, cache.contentHash, lockfiles]));
}

// The cached names copied into `to`; false when there is no usable entry (a corrupt or incomplete one is removed, and what it
// already wrote into `to` is removed too, so the fresh run that follows starts from the snapshot's own files only).
function* useSetupCache(entry, to) {
  const manifestFile = path.join(entry, "manifest.json");
  let names, sizes;
  try { ({ names, sizes } = json(manifestFile)); } catch { return false; }
  if (!Array.isArray(names) || !names.every((n) => typeof n === "string") || !sizes || typeof sizes !== "object") return false;
  try { fs.utimesSync(manifestFile, new Date(), new Date()); } catch { /* recency only */ }
  const held = new Set(names.filter((name) => fs.lstatSync(path.join(to, name), { throwIfNoEntry: false })));
  const { errors } = yield* copyProducedSteps(path.join(entry, "tree"), to, names);
  const sound = !errors && names.every((name) => {
    const st = fs.lstatSync(path.join(to, name), { throwIfNoEntry: false });
    return st && (!st.isFile() || sizes[name] === st.size);
  });
  if (sound) return true;
  for (const name of names) if (!held.has(name)) fs.rmSync(path.join(to, name), { recursive: true, force: true });
  fs.rmSync(entry, { recursive: true, force: true });
  return false;
}

// Store the clean run's output (`names`, listed in `scratch`) as the entry for `key`; best effort, never fatal, and nothing is kept
// unless every entry copied.
function* storeSetupCache(cacheDir, key, scratch, names) {
  const entry = path.join(cacheDir, key);
  const staging = path.join(cacheDir, `${key}.tmp-${crypto.randomUUID()}`);
  try {
    fs.mkdirSync(path.join(staging, "tree"), { recursive: true, mode: 0o700 });
    const { errors } = yield* copyProducedSteps(scratch, path.join(staging, "tree"), names);
    if (errors) throw new Error("incomplete");
    const kept = [...new Set(names)].filter((name) => fs.lstatSync(path.join(staging, "tree", name), { throwIfNoEntry: false }));
    const sizes = {};
    for (const name of kept) { const st = fs.lstatSync(path.join(staging, "tree", name)); if (st.isFile()) sizes[name] = st.size; }
    write(path.join(staging, "manifest.json"), { version: 1, names: kept, sizes });
    if (fs.existsSync(entry)) throw new Error("exists");
    fs.renameSync(staging, entry);
  } catch { /* not cached */ }
  finally { fs.rmSync(staging, { recursive: true, force: true }); }
  // LRU: keep the most recently used entries; one used within the grace period stays, whatever the count
  try {
    const now = Date.now();
    const entries = fs.readdirSync(cacheDir).filter((n) => /^[0-9a-f]{64}$/.test(n)).map((n) => {
      let at = 0;
      try { at = fs.statSync(path.join(cacheDir, n, "manifest.json")).mtimeMs; } catch { /* no manifest: oldest */ }
      return { n, at };
    }).sort((x, y) => y.at - x.at);
    for (const { n, at } of entries.slice(SETUP_CACHE_KEEP)) if (now - at > SETUP_CACHE_GRACE_MS) fs.rmSync(path.join(cacheDir, n), { recursive: true, force: true });
    for (const n of fs.readdirSync(cacheDir)) {
      if (!/\.tmp-/.test(n)) continue;
      try { if (now - fs.statSync(path.join(cacheDir, n)).mtimeMs > 60 * 60 * 1000) fs.rmSync(path.join(cacheDir, n), { recursive: true, force: true }); } catch { /* gone */ }
    }
  } catch { /* left for the next run */ }
}

function* copySetupOutputSteps(dir, to, written, setup, pathEnv, cache) {
  const cmds = (setup?.setup_cmds ?? []).filter((cmd) => typeof cmd === "string");
  if (!cmds.length) return;
  const secrets = setup.secret_files ?? [];
  let key = null;
  try { key = setupCacheKey(dir, written, { setup_cmds: cmds, secret_files: secrets }, pathEnv, cache); } catch { key = null; }
  if (key) {
    try { fs.mkdirSync(cache.dir, { recursive: true, mode: 0o700 }); } catch { key = null; }
    if (key && fs.existsSync(path.join(cache.dir, key)) && (yield* useSetupCache(path.join(cache.dir, key), to))) return;
  }
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-setup-output-")));
  const scratch = path.join(parent, `tree-${crypto.randomUUID()}`);
  // Without Git (or if adding the worktree fails) setup runs in a plain directory.
  let worktree = false;
  try {
    git(dir, ["worktree", "add", "-q", "--detach", "--no-checkout", scratch, "HEAD"]);
    worktree = true;
    git(scratch, ["read-tree", "HEAD"]);
  } catch { fs.mkdirSync(scratch, { recursive: true }); }
  // the build's configured path_env, as preflight runs setup with it (env-preflight); without one, the tracker's own PATH
  const env = { ...process.env, ...(typeof pathEnv === "string" && pathEnv ? { PATH: pathEnv } : {}), PWD: scratch };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[name];
  try {
    for (const name of written) {
      const from = path.join(to, name), into = path.join(scratch, name);
      fs.mkdirSync(path.dirname(into), { recursive: true });
      fs.cpSync(from, into, { verbatimSymlinks: true });
    }
    const realDir = fs.realpathSync(dir);
    for (const name of secrets.map((s) => String(s).replace(/\/+$/, ""))) {
      try {
        const real = fs.realpathSync(path.join(dir, name));
        if (!inside(realDir, real) || !fs.statSync(real).isFile()) continue;
        const into = path.join(scratch, name);
        if (!inside(scratch, into)) continue;
        fs.mkdirSync(path.dirname(into), { recursive: true });
        if (!inside(scratch, fs.realpathSync(path.dirname(into)))) continue;
        fs.rmSync(into, { force: true });
        fs.copyFileSync(real, into);
        fs.chmodSync(into, fs.statSync(real).mode & 0o777);
      } catch { /* absent: setup runs without it, as in preflight */ }
    }
    const before = worktree ? null : listTree(scratch);
    let allOk = true;
    for (const cmd of cmds) {
      const r = yield { run: { cmd, cwd: scratch, env } };
      if (r.error || r.status !== 0) { allOk = false; break; }
    }
    if (worktree) {
      const names = setupProduced(scratch, secrets);
      yield* copyProducedSteps(scratch, to, names);
      // only a clean, fully successful run in a Git worktree is worth keeping
      if (key && allOk) yield* storeSetupCache(cache.dir, key, scratch, names);
    } else {
      const kinds = listTree(scratch);
      yield* copyProducedSteps(scratch, to, [...kinds.keys()].filter((name) => !before.has(name) && !secretPath(secrets, name) && !SKIPPED_PARTS.some((part) => name.split("/").includes(part))));
    }
  } finally {
    let removed = !worktree;
    if (worktree) try { git(dir, ["worktree", "remove", "--force", "--force", scratch]); removed = true; } catch { /* pruned below */ }
    fs.rmSync(parent, { recursive: true, force: true });
    if (!removed) try { git(dir, ["worktree", "prune"]); } catch { /* left for git's own prune */ }
  }
}

// ---- content-addressed images
// A service that builds gets the tag `specwf-img:<16 hex>` (set on the model written to compose.json only, never on the recipe the
// digest covers), where the 16 hex are the head of a sha256 over everything that decides the built image: the service name, its whole
// resolved `build` object (args, target, dockerfile or dockerfile_inline, ...) with the snapshot's location removed, EVERY file under
// the context as it is on disk when the deployment starts (relative path, mode, size and content digest, or link text; .dockerignore is
// not applied, so the key can only be more specific than Docker's own context), the Dockerfile's bytes when it sits outside the
// context, the contents of every build secret, and the platform. The compose project name is not part of it: containers, networks and
// volumes stay project-scoped; only the built image is shared. A service this cannot cover completely (unreadable context, unknown
// build secret, pull_policy set, an oversized context) gets no tag and is built under its project name as before.
export const IMAGE_REPO = "specwf-img";
const IMAGE_MAX_FILES = 400000;

function fileDigest(file) {
  const h = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest("hex");
}

function* contextDigestSteps(context) {
  const h = crypto.createHash("sha256");
  let count = 0;
  function* walk(abs, rel) {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (++count > IMAGE_MAX_FILES) throw new Error("build context too large to hash");
      if (count % TICK_EVERY === 0) yield null;
      const full = path.join(abs, entry.name), name = rel ? `${rel}/${entry.name}` : entry.name;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) h.update(JSON.stringify(["l", name, fs.readlinkSync(full)]));
      else if (st.isDirectory()) { h.update(JSON.stringify(["d", name, st.mode & 0o7777])); yield* walk(full, name); }
      else if (st.isFile()) h.update(JSON.stringify(["f", name, st.mode & 0o7777, st.size, fileDigest(full)]));
      else throw new Error(`unsupported file in build context: ${name}`);
    }
  }
  yield* walk(context, "");
  return h.digest("hex");
}

// Sets `image` on each build service of `model` (the model that will be written to compose.json) it can cover; -> { svc: tag }
function* planImagesSteps(model, root) {
  const tags = {};
  const roots = [...new Set([root, fs.realpathSync(root)])];
  const scrub = (value) => roots.reduce((text, r) => text.split(r).join("<snapshot>"), JSON.stringify(value));
  for (const [name, service] of Object.entries(model.services ?? {})) {
    const build = service.build;
    if (!build) continue;
    try {
      if (typeof build !== "object" || typeof build.context !== "string" || service.pull_policy || service.image) continue;
      const context = fs.realpathSync(path.resolve(root, build.context));
      if (!roots.some((r) => inside(fs.realpathSync(r), context))) continue;
      let dockerfile = null;
      if (build.dockerfile_inline === undefined) {
        const file = path.resolve(context, build.dockerfile ?? "Dockerfile");
        if (!inside(context, file)) dockerfile = digest(fs.readFileSync(file));
      }
      const secrets = [];
      for (const entry of build.secrets ?? []) {
        const source = typeof entry === "string" ? entry : entry?.source;
        const file = model.secrets?.[source]?.file;
        if (typeof file !== "string") throw new Error("build secret without a file");
        secrets.push([source, digest(fs.readFileSync(file))]);
      }
      const contents = yield* contextDigestSteps(context);
      const key = digest(JSON.stringify(["specwf-img-1", name, scrub(build), contents, dockerfile, secrets, service.platform ?? null]));
      tags[name] = `${IMAGE_REPO}:${key.slice(0, 16)}`;
    } catch { /* uncovered: no tag, built under the project's name */ }
  }
  for (const [name, tag] of Object.entries(tags)) model.services[name].image = tag;
  return tags;
}

// Where a container reads the changed-file list of its revision pair; every exec names it in SPEC_RALPH_CHANGED_FILES.
export const CHANGED_FILES_TARGET = "/spec-ralph/changed-files.txt";
export { gitAbsent, GIT_ABSENT_REASON };

// The tracker's own bind mount of each service's changed-file list (never part of the recipe, so the approved hash and
// recipe_digest are unchanged). lists: {alias: [path]}; owners: {service: alias}. A service no alias owns gets the
// only alias's list, or an empty one. -> {files: {service: host file}, model}
function mountChangedFiles(model, dir, lists, owners) {
  const folder = path.join(dir, "changed-files");
  fs.mkdirSync(folder, { recursive: true, mode: 0o755 });
  fs.chmodSync(folder, 0o755);
  const aliases = Object.keys(lists);
  const files = {};
  const withMounts = structuredClone(model);
  for (const [name, service] of Object.entries(withMounts.services ?? {})) {
    const alias = owners?.[name] ?? (aliases.length === 1 ? aliases[0] : null);
    const paths = [...new Set(lists[alias] ?? [])].sort();
    const file = path.join(folder, `${digest(name).slice(0, 16)}.txt`);
    fs.writeFileSync(file, paths.map((p) => `${p}\n`).join(""), { mode: 0o644 });
    fs.chmodSync(file, 0o644);
    files[name] = { file, paths };
    service.volumes = [...(service.volumes ?? []).filter((v) => v?.target !== CHANGED_FILES_TARGET),
      { type: "bind", source: file, target: CHANGED_FILES_TARGET, read_only: true }];
  }
  return { files, model: withMounts };
}

// The recipe's opt-in host mounts (environment.mjs), added like the changed-files mount above: after the model was
// validated, so neither the recipe's Compose model nor validateRecipe ever names a path outside the snapshot, and the
// approved hash and recipe_digest are unchanged. Always read-only, and Docker never creates a missing source.
export function mountHostMounts(model, mounts = []) {
  if (!mounts.length) return model;
  const out = structuredClone(model);
  // compose.json is interpolated when Compose reads it, so a literal "$" is doubled
  const literal = (value) => value.replaceAll("$", () => "$$");
  for (const { service: name, target, real } of mounts) {
    if (!Object.hasOwn(out.services ?? {}, name)) throw new Error(`host mount names service ${name}, which the Compose model does not define`);
    const service = out.services[name];
    const taken = [
      ...(service.volumes ?? []).map((v) => v?.target),
      ...[service.tmpfs ?? []].flat().map((t) => String(t).split(":")[0]),
      ...["secrets", "configs"].flatMap((kind) => (service[kind] ?? []).map((e) => (e?.target && kind === "secrets" && !e.target.startsWith("/") ? `/run/secrets/${e.target}` : e?.target))),
    ];
    if (taken.includes(literal(target))) throw new Error(`host mount target ${target} is already mounted in service ${name}`);
    service.volumes = [...(service.volumes ?? []), { type: "bind", source: literal(real), target: literal(target), read_only: true, bind: { create_host_path: false } }];
  }
  return out;
}

// read again at start: each source must exist and resolve where it did when the recipe was read and checked
function assertHostMounts(mounts) {
  for (const m of mounts) {
    let real = null;
    try { real = fs.realpathSync.native(m.path); } catch { /* gone */ }
    if (real !== m.real) throw new Error(`host mount ${m.source} ${real === null ? "does not exist" : "resolves somewhere else now"}`);
    if (m.kind === "secret" && fs.statSync(real).size > MOUNTED_SECRET_LIMIT) throw new Error(`host mount ${m.source} is too large to redact`);
  }
}

export const ONLY_SOURCE = "an inline recipe and a compose_file are not accepted here: the approved environment recipe is the only source of the deployment";

// The hash of the environment a deployment was started from: a repo's own recipe hash, or, for a workspace, the SHA-256 of the
// sorted `alias:hash` lines of its repos (PD-7; the same value mergedCompose returns). hashes: {alias: recipe sha256}.
export function environmentHash(hashes, workspace) {
  const entries = Object.entries(hashes ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (!workspace) return entries.length === 1 ? entries[0][1] : null;
  return digest(entries.map(([alias, hash]) => `${alias}:${hash}`).join("\n"));
}

// The approved environment of a set of repos, read now. entries: [{alias, repo, rel}] (rel: the repo's directory in the
// snapshot; "." for a single repo). -> { approved: true, environment_sha256, compose, services, hashes } or
// { approved: false, reason, detail } where reason is approvedRecipe's ("no-file", "invalid", "no-record", "hash-differs")
// or "union" for a workspace whose recipes do not merge.
export function approvedEnvironment(stateDir, entries, { workspace = false } = {}) {
  const results = entries.map((entry) => ({ entry, a: approvedRecipe(stateDir, entry.repo) }));
  const missing = results.find((r) => !r.a.approved);
  if (missing) return notApproved(missing, results, workspace);
  const found = results.map(({ entry, a }) => ({ ...entry, ...a }));
  if (!found.length) return { approved: false, reason: "no-file", detail: "the run has no repo", anyApproved: false };
  const hashes = Object.fromEntries(found.map((e) => [e.alias, e.sha256]));
  const service_repos = Object.fromEntries(found.flatMap((e) => Object.keys(e.recipe.compose?.services ?? {}).map((name) => [name, e.alias])));
  // each repo's approved setup commands and secret files, by its directory in the snapshot: what a deployment's snapshot runs
  // once in a clean tree to give it the recipe's setup output (copySetupOutput)
  const setup = Object.fromEntries(found.map((e) => [e.rel ?? ".", { setup_cmds: e.recipe.setup_cmds ?? [], secret_files: e.secret_files ?? [] }]));
  // each repo's opt-in host mounts (service names are unique across the repos of a union)
  const mounts = found.flatMap((e) => e.host_mounts ?? []);
  const host = mounts.length ? { host_mounts: mounts } : {};
  if (!workspace) return { approved: true, environment_sha256: found[0].sha256, compose: found[0].recipe.compose, services: [...found[0].recipe.services], hashes, service_repos, setup, ...host };
  const merged = mergedCompose(new Map(found.map((e) => [e.alias, { dir: e.rel, recipe: e.recipe, sha256: e.sha256 }])));
  // the same problems preflight reports; at least one repo is approved, so this is a refusal, never a fallback
  if (merged.problems.length) return { approved: false, reason: "union", detail: `the approved recipes of the workspace repos do not merge: ${merged.problems.join("; ")}`, anyApproved: true };
  return { approved: true, environment_sha256: merged.sha256, compose: merged.compose, services: merged.services, hashes, service_repos, setup, ...host };
}

// The answer for a target where some repo's recipe is not approved. anyApproved says whether any repo of the target has an
// approved recipe: that, and nothing else, decides whether the target is "approved" (deploymentSource then refuses and never
// falls back to Compose discovery) or has no approved recipe at all.
function notApproved(first, results, workspace) {
  const { entry, a } = first;
  return { approved: false, reason: a.reason, detail: workspace ? `${entry.alias ?? entry.rel}: ${a.detail}` : a.detail, repo: entry.repo, alias: entry.alias ?? entry.rel, anyApproved: results.some((r) => r.a.approved) };
}

// The alias of each repo of a workspace target whose state did not store one (a review saved before aliases were stored):
// the workspace's declared aliases, from its marker, by the same function creation and preflight use: Map(dir -> [every alias
// that names that checkout]). Aliases are never collapsed to one per checkout; a dir with none is absent.
function declaredAliases(dirs) {
  const out = new Map();
  for (const dir of new Set(dirs)) {
    try {
      const root = WS.findWorkspace(dir);
      if (!root) continue;
      const real = fs.realpathSync(dir);
      for (const [alias, repoDir] of Object.entries(WS.workspaceRepos(root))) if (fs.realpathSync(repoDir) === real) out.set(dir, [...(out.get(dir) ?? []), alias]);
    } catch { /* no usable marker: no alias */ }
  }
  return out;
}

// The approved environment of a deployment target (its repos: {alias, dir, rel}). The alias is the repo's name in the build or
// the workspace's declared one, the key PD-7's hash uses at creation and preflight; a path never stands in for it. A single repo
// (rel ".") has the alias "repo". A stored target without aliases gets them from the workspace marker, and only when every
// repo is approved (an alias is needed for the hash and for nothing else); when they cannot be derived then, it throws.
export function targetEnvironment(stateDir, target) {
  const workspace = target.repos.some((r) => r.rel !== ".");
  const entries = target.repos.map((r) => ({ alias: r.alias ?? (workspace ? null : "repo"), repo: r.dir, rel: r.rel }));
  if (entries.some((e) => !e.alias)) {
    const results = entries.map((entry) => ({ entry, a: approvedRecipe(stateDir, entry.repo) }));
    const missing = results.find((r) => !r.a.approved);
    if (missing) return notApproved(missing, results, true);
    const declared = declaredAliases(entries.filter((e) => !e.alias).map((e) => e.repo));
    // one checkout with several declared aliases cannot be recovered: which one the review used is unknown, and picking one
    // would hide their collision. Refuse like any other approved-source failure, with the union's own problem alongside.
    const ambiguous = [...declared].find(([, aliases]) => aliases.length > 1);
    if (ambiguous) {
      const [dir, aliases] = ambiguous;
      const union = approvedEnvironment(stateDir, aliases.map((alias) => ({ alias, repo: dir, rel: entries.find((e) => e.repo === dir).rel })), { workspace: true });
      return { approved: false, reason: "alias", detail: `the workspace aliases ${aliases.join(" and ")} both name the checkout ${dir}, so the saved review cannot tell which one it used${union.approved ? "" : `: ${union.detail}`}`, anyApproved: true };
    }
    for (const e of entries) {
      e.alias ??= declared.get(e.repo)?.[0];
      if (!e.alias) throw new Error(`the deployment target does not name the workspace alias of ${e.rel} and the workspace marker does not declare one; start a new review run`);
    }
  }
  return approvedEnvironment(stateDir, entries, { workspace });
}

// THE decision of where a deployment comes from, for every start path (a lane, a merged wave, a review, the build's automatic
// checks). The one fact that decides it is whether the repo (a workspace: its repos) has an approved recipe, as
// `environment` (approvedEnvironment's answer) says:
//   approved  -> { source: "recipe", environment }: started from the recipe's Compose model and nothing else; an inline recipe
//                or a compose_file (`given`) is refused. When `expectedHash` is set (a new-rules build) the approved hash must
//                be the one stored at creation, else the message says to start a new build.
//   no repo has an approved recipe -> { source: "discover" }: the run's own recipe or Compose discovery, as before, with no
//                hash and no refusal; except when `strict` (a new-rules build), which has no other source and throws
//                unapprovedMessage(environment).
// Once any repo has an approved recipe the answer is "approved" and every failure to build that source (a repo of the
// workspace not approved, the PD-7 union failing, ...) is a refusal that names the problem: never discovery, an inline recipe
// or a compose_file.
export function deploymentSource(environment, { given = false, strict = false, expectedHash = null, unapprovedMessage, reapprovedMessage } = {}) {
  if (!environment.approved) {
    if (environment.anyApproved) throw new Error(`${environment.detail}${environment.repo ? ` (repo ${environment.alias})` : ""}; the approved environment recipe is the only source of the deployment, so no deployment was started`);
    if (strict) throw new Error(unapprovedMessage ? unapprovedMessage(environment) : `the environment recipe is not approved (${environment.detail})`);
    return { source: "discover" };
  }
  if (given) throw new Error(ONLY_SOURCE);
  if (expectedHash && environment.environment_sha256 !== expectedHash) throw new Error(reapprovedMessage ?? "the recipe was approved again with other content; start a new build under the new recipe");
  return { source: "recipe", environment };
}

const recipeNames = ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"];
const claimPattern = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;
export const runtimeRunId = /^[ri]-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const idPattern = /^[0-9a-f]{32}$/;
const servicePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const env = () => Object.fromEntries(["PATH", "HOME", "TMPDIR", "DOCKER_CONFIG"].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
const stopTimeout = 60;
const deploymentTimeout = 600;
const maxOutput = 512 * 1024;

export function fingerprint(target) {
  perf.fingerprint++;
  const current = snapshot(target.repos);
  if (target.baseline && JSON.stringify(current) !== JSON.stringify(target.baseline)) {
    const moved = Object.entries(current.heads)
      .filter(([rel, head]) => target.baseline.heads[rel] !== head)
      .map(([rel, head]) => `${rel}: ${target.baseline.heads[rel] ?? "absent"} -> ${head}`);
    const detail = moved.length ? moved.join(", ") : `content fingerprint ${target.baseline.digest} -> ${current.digest} (${Object.keys(current.heads).join(", ")})`;
    throw new Error(`review baseline changed; restore the source snapshot or restart the review. ${detail}`);
  }
  if (target.heads && JSON.stringify(current.heads) !== JSON.stringify(target.heads)) throw new Error("worktree HEAD does not match the tracker result");
  return current;
}

export function runtimeClaims(acs, rows) {
  const claims = new Set();
  for (const row of rows) {
    if (!row.ac) {
      if (row.cmd) claims.add(commandClaim(row.cmd));
      continue;
    }
    // A reproduction's check row is labelled "repro <id>" for people; a label with a space can never be a claim id,
    // so the receipt is recorded and required under the reproduction's own id.
    if (row.repro) {
      if (claimPattern.test(String(row.repro))) claims.add(String(row.repro));
      continue;
    }
    const pins = acs.find((a) => a.ac === row.ac)?.pins ?? [];
    claims.add(row.ac);
    for (const pin of pins) claims.add(pin.id);
  }
  return [...claims];
}

// The container check of a red-on-base Verification command in a build whose preflight was bypassed: no baseline exists
// to judge its failures against, so it is never credited.
export const NO_BYPASSED_BASELINE = "no container baseline: preflight was bypassed";

// Docker and service output can carry secrets: drop the recipe's secret-looking environment values, then any line
// that names a credential. Without a Compose model (config failed before one existed) only the line rule applies.
export function redact(text, model) {
  return redactValues(text, model).split("\n").map((line) => /authorization|password|secret|token|credential/i.test(line) ? "[redacted line]" : line).join("\n");
}

// The value pass of `redact` alone: every configured value is masked in full wherever it occurs, in any encoding.
function redactValues(text, model) {
  return maskValues(text, secretValues(model), () => "[redacted]");
}
// One pattern per value that matches it however each character was printed, in any mixture: the character itself, its
// JSON short escape (and that escape escaped again, for JSON inside JSON), "\uXXXX" in either hex case (a surrogate pair
// above the BMP), its UTF-8 bytes as "%XX" in either hex case, and "+" for a space (form encoding).
const reEscape = (text) => text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
const anyCase = (hex) => [...hex].map((c) => /[a-f]/i.test(c) ? `[${c.toLowerCase()}${c.toUpperCase()}]` : c).join("");
function valuePattern(value) {
  const parts = [...value].map((ch) => {
    const forms = new Set([reEscape(ch)]);
    const json = JSON.stringify(ch).slice(1, -1);
    if (json !== ch) forms.add(reEscape(json)).add(reEscape(JSON.stringify(json).slice(1, -1)));
    if (ch === "/") forms.add(reEscape("\\/"));
    forms.add([...Array(ch.length).keys()].map((i) => "\\\\u" + anyCase(ch.charCodeAt(i).toString(16).padStart(4, "0"))).join(""));
    forms.add([...Buffer.from(ch, "utf8")].map((byte) => "%" + anyCase(byte.toString(16).padStart(2, "0"))).join(""));
    if (ch === " ") forms.add("\\+");
    return `(?:${[...forms].join("|")})`;
  });
  return new RegExp(parts.join(""), "g");
}
// Replace every occurrence of every value in `text`, in any encoding (`valuePattern`): all match spans are found on the
// original text and overlapping or touching spans are merged first, so a value that contains, overlaps or abuts another
// never leaves a fragment behind. replace(spanText) -> the replacement of one merged span.
function maskValues(text, values, replace) {
  const source = String(text ?? "");
  const spans = [];
  for (const value of new Set(values)) {
    // the values of a mounted secret file (mountedSecretValues): hundreds of them, found in one pass over the text
    if (value?.prefixes) {
      for (let at = 0; at + LEAF_MIN <= source.length; at++) {
        const forms = value.prefixes.get(source.slice(at, at + LEAF_MIN));
        if (forms) for (const form of forms) if (source.startsWith(form, at)) spans.push([at, at + form.length]);
      }
      continue;
    }
    if (typeof value !== "string" || !value) continue;
    const pattern = valuePattern(value);
    for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
      spans.push([match.index, match.index + match[0].length]);
      pattern.lastIndex = match.index + 1;
    }
  }
  if (!spans.length) return source;
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const [from, to] of spans) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  let out = "", cursor = 0;
  for (const [from, to] of merged) {
    out += source.slice(cursor, from) + replace(source.slice(from, to));
    cursor = to;
  }
  return out + source.slice(cursor);
}
// The secret-looking environment values of a Compose model, as they appear at runtime, and the contents of its secret
// files when the model was read with `withSecretFiles`.
function secretValues(model) {
  return [...Object.values(model?.services ?? {}).flatMap((service) => Object.entries(service.environment ?? {}))
    .filter(([key, value]) => /token|key|pass|secret|credential|url/i.test(key) && typeof value === "string" && value.length >= 4)
    .map(([, value]) => value.replaceAll("$$", "$")), ...(model?.[SECRET_FILE_VALUES] ?? [])];
}
const SECRET_FILE_VALUES = Symbol("secret file values");
const SECRET_FILE_LIMIT = 64 * 1024;
// The model with the contents of every top-level Compose secret declared by `file` (resolved against the project
// directory), each as written and with its trailing line break removed, since a service reads the value either way.
function withSecretFiles(model, projectDir) {
  if (!model) return model;
  const values = [];
  for (const secret of Object.values(model.secrets ?? {})) {
    if (typeof secret?.file !== "string") continue;
    try {
      const file = path.resolve(projectDir, secret.file);
      if (fs.statSync(file).size > SECRET_FILE_LIMIT) continue;
      const text = fs.readFileSync(file, "utf8");
      for (const value of new Set([text, text.replace(/\r?\n$/, ""), text.trim()])) if (value) values.push(value);
    } catch {}
  }
  return { ...model, [SECRET_FILE_VALUES]: values };
}

const LEAF_MIN = 8;
// The values of one host-mounted secret file: its whole text and, when it is JSON, every string value of LEAF_MIN
// characters or more (a browser state's cookie and storage values, also inside a stored JSON string), so that a value
// printed alone is masked too. They are matched as written, as JSON writes them and percent-encoded, through an index by
// their first LEAF_MIN characters: a pattern per value (valuePattern) costs seconds per check for a real browser state.
// A value the program transforms in any other way before printing it is not covered.
function mountedSecretValues(file) {
  let text;
  try {
    if (fs.statSync(file).size > MOUNTED_SECRET_LIMIT) return [];
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const found = new Set([text, text.replace(/\r?\n$/, ""), text.trim()]);
  const parsed = (value) => { try { return JSON.parse(value); } catch { return undefined; } };
  const pending = [parsed(text)];
  while (pending.length) {
    const node = pending.pop();
    if (node !== null && typeof node === "object") for (const child of Object.values(node)) pending.push(child);
    else if (typeof node === "string" && node.length >= LEAF_MIN) {
      found.add(node);
      if (/^\s*[[{]/.test(node)) pending.push(parsed(node));
    }
  }
  const prefixes = new Map();
  const short = [];
  for (const value of found) {
    if (value.length < LEAF_MIN) { if (value) short.push(value); continue; }
    const forms = [value, JSON.stringify(value).slice(1, -1)];
    try { forms.push(encodeURIComponent(value)); } catch { /* a lone surrogate has no percent form */ }
    for (const form of new Set(forms)) {
      const key = form.slice(0, LEAF_MIN);
      prefixes.set(key, [...(prefixes.get(key) ?? []), form]);
    }
  }
  return [...short, { prefixes }];
}
// `model` (from withSecretFiles) with further secret values added
const withValues = (model, values) => (model && values.length ? { ...model, [SECRET_FILE_VALUES]: [...(model[SECRET_FILE_VALUES] ?? []), ...values] } : model);
const mountedValues = (mounts) => (mounts ?? []).filter((m) => m.kind === "secret").flatMap((m) => mountedSecretValues(m.real));

// The secret set of host runs in `repos` (directories), as one model for `signatureDisplay`: each repo's recipe Compose
// model as `compose config` resolves it (the model a deployment of that recipe starts from; the recipe's own model when
// Docker cannot resolve it), with the contents of its Compose secret files and of the recipe's `secret_files`.
export async function hostSecretModel(repos) {
  const services = {};
  const values = [];
  for (const [i, dir] of repos.entries()) {
    let recipe = null;
    try { recipe = loadRecipe(dir).recipe; } catch {}
    let model = recipe?.compose && typeof recipe.compose === "object" ? recipe.compose : null;
    if (model) {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), "rt-host-compose-"));
      try {
        const file = path.join(temp, "compose.json");
        fs.writeFileSync(file, JSON.stringify(model), { mode: 0o600 });
        model = (await resolveComposeModel({ root: dir, file, projectDir: dir, project: "specwf-host-" + crypto.randomBytes(6).toString("hex") })).model;
      } catch {} finally { fs.rmSync(temp, { recursive: true, force: true }); }
    }
    const resolved = withSecretFiles(model ?? {}, dir);
    for (const [name, service] of Object.entries(resolved.services ?? {})) services[`${i}:${name}`] = service;
    values.push(...resolved[SECRET_FILE_VALUES]);
    const listed = withSecretFiles({ secrets: Object.fromEntries((Array.isArray(recipe?.secret_files) ? recipe.secret_files : []).map((file, k) => [k, { file }])) }, dir);
    values.push(...listed[SECRET_FILE_VALUES]);
    try { values.push(...mountedValues(loadRecipe(dir).host_mounts)); } catch {}
  }
  return { services, [SECRET_FILE_VALUES]: values };
}

// Redact the whole stderr before cutting it, so a secret is never split past the redaction.
function dockerError(prefix, err, model) {
  const tail = redact(String(err?.stderr ?? "").trim(), model).slice(-2000).trim();
  const limit = err?.killed ? " (exceeded its time or output limit)" : "";
  return new Error(`${prefix}${limit}${tail ? ": " + tail : ""}`);
}

export const commandClaim = (command) => "check-" + digest(command).slice(0, 20);
// What a receipt's check exercised (1.20.0): a SQL statement against a database (sql), a test run (unit), or a request
// through the deployed app's own interface (app). Absent = not stated. Reviews may claim user-facing effects only from app.
export const CHECK_LEVELS = ["sql", "unit", "app"];
export const ONE_SIDED_WARNING = "one-sided check: the expected line is printed only behind `&& echo`, so once the condition stops holding the command prints nothing. If you adopt the finding on this receipt, a FIXED attestation can never replay it to show the fixed state: print the observed state in both outcomes (e.g. `echo \"assertions: $n; harness: $h\"`) and adopt with that receipt instead. Pass-only is fine for acceptance, pin and finding checks";
// A shell check whose last `&&` step only echoes the expected line: true when the line can appear in one outcome only.
export function oneSided(argv, expected) {
  const script = (argv ?? []).join(" ");
  const steps = script.split("&&");
  if (steps.length < 2) return false;
  const last = steps.at(-1).trim();
  return /^(?:echo|printf)\b/.test(last) && last.includes(expected) && !/[|;]|\|\|/.test(last);
}

export const runtimeAssertion = (value) => /\bE-[0-9a-f]{32}\b/.exec(value ?? "")?.[0];

function validateRecipe(model, root) {
  const local = (value) => {
    if (typeof value !== "string") throw new Error("invalid Compose path");
    const candidate = path.resolve(root, value);
    if (!inside(root, candidate)) throw new Error("Compose paths must stay inside the deployment snapshot");
    let parent = candidate;
    while (!fs.lstatSync(parent, { throwIfNoEntry: false })) parent = path.dirname(parent);
    if (!inside(fs.realpathSync(root), fs.realpathSync(parent))) throw new Error("Compose path resolves outside the deployment snapshot");
  };
  for (const [name, service] of Object.entries(model.services ?? {})) {
    if (service.container_name || service.privileged || service.devices?.length || service.volumes_from?.length ||
        service.pid || service.ipc || service.network_mode || service.use_api_socket || service.cap_add?.length ||
        service.security_opt?.length || service.provider || service.develop || service.device_cgroup_rules?.length ||
        service.userns_mode || service.uts || service.cgroup || service.cgroup_parent || service.external_links?.length ||
        (service.sysctls && Object.keys(service.sysctls).length) || service.runtime || service.credential_spec || service.isolation)
      throw new Error(`service ${name} must use project-scoped containers and resources`);
    for (const envFile of service.env_file ?? []) local(envFile.path ?? envFile);
    if (service.build) {
      const build = service.build;
      local(build.context);
      if (build.dockerfile) local(path.resolve(build.context, build.dockerfile));
      if (build.ssh || build.network === "host" || build.entitlements?.length || build.privileged || build.additional_contexts)
        throw new Error(`service ${name} uses an unsupported build context or entitlement`);
      // Built image tags must never replace a shared local tag.
      delete service.image;
      delete build.tags;
    }
    for (const volume of service.volumes ?? []) {
      if (volume.type === "bind") {
        local(volume.source);
        volume.read_only = true;
      } else if (!["volume", "tmpfs"].includes(volume.type)) throw new Error(`service ${name} uses an unsupported mount`);
    }
    for (const port of service.ports ?? []) {
      port.host_ip = "127.0.0.1";
      delete port.published;
    }
  }
  if (!Object.values(model.services ?? {}).some((service) => service.build || service.volumes?.some((volume) => volume.type === "bind")))
    throw new Error("deployment must build or mount source from its snapshot");
  for (const kind of ["networks", "volumes", "secrets", "configs"]) {
    for (const resource of Object.values(model[kind] ?? {})) {
      if (resource.external || resource.driver_opts || resource.environment || resource.driver && !["bridge", "local"].includes(resource.driver))
        throw new Error(`Compose ${kind} must be owned by the deployment`);
      if (resource.file) local(resource.file);
      delete resource.name;
    }
  }
}

// `docker compose config` on a recipe file in a snapshot, then the deploy-time rules (validateRecipe). Shared by a deployment's
// start and by bin/check-environment.mjs, so a draft is judged by the rules a deployment applies. Starts nothing.
// -> { model, normalized } (the model as the deployment runs it, and its JSON text); throws on any problem
export async function resolveComposeModel({ root, file, projectDir, project, listed = [] }) {
  const { stdout } = await exec("docker", ["--context", "orbstack", "compose", "--project-directory", projectDir, "--env-file", "/dev/null", "-p", project, "-f", file, "config", "--no-env-resolution", "--format", "json"], {
    cwd: root, env: env(), timeout: 30 * 1000, maxBuffer: maxOutput, killSignal: "SIGKILL",
  }).catch((err) => { throw dockerError("Compose config failed; check the recipe, local Docker context and test-only environment", err); });
  const model = JSON.parse(stdout);
  validateRecipe(model, root);
  if (!Object.keys(model.services ?? {}).length) throw new Error("Compose recipe has no services");
  for (const name of listed) if (!Object.hasOwn(model.services, name)) throw new Error(`the approved recipe lists service ${name}, which the Compose model does not define`);
  delete model.name;
  // `compose config` already emits literal dollar signs as `$$`, so the output survives the second parse as is.
  return { model, normalized: JSON.stringify(model) };
}

// The upstream OrbStack MCP supplied the Compose lifecycle and container exec operations.
// This implementation uses structured argv, run-owned projects and tracker-issued receipts.

const sourceFiles = (info, test) => ({ source: info?.source?.digest ?? null, ...(test ? { test } : {}) });
const stageOf = (info) => /^(base|lane|merge):/.exec(info?.target ?? "")?.[1] ?? null;

// Whether the runs of a deployment are recorded: its build's switch, or for a deployment that names none, whether its target is a stage.
const recordsRuns = (info) => Boolean(info?.test_lifecycle ?? stageOf(info));

// What a receipt says about its run, for the build's report only: the time of the command that served it (null: nothing ran), the stage
// its target stands for, the files it ran on (`test`: the stored test laid over the source), and the processes it lists.
const runFacts = (info, executions, { duration_ms, started_at } = {}, test) => (recordsRuns(info) ? {
  duration_ms: duration_ms ?? null,
  ...(started_at ? { started_at } : {}),
  stage: stageOf(info),
  files: sourceFiles(info, test),
  executions,
} : {});

// The time of the processes that served the steps of a claim: the steps that one process served carry its name.
function timeOfSteps(results) {
  const processes = new Map(results.filter(Boolean).map(({ evidenceId, wallMs }) => [evidenceId, wallMs]));
  return processes.size ? [...processes.values()].reduce((total, ms) => total + ms, 0) : null;
}

// This key is for an in-memory batch within one deployment. Service identity and the
// source fingerprint are included so a changed deployment cannot borrow its output.
export function proofBatchKey(info, images, { service, argv, timeout_sec, level }) {
  const imageVector = Object.entries(images).sort(([left], [right]) => left.localeCompare(right));
  if (!imageVector.length || imageVector.some(([, value]) => !value.image)) return null;
  return JSON.stringify([info.target, info.source, info.recipe_digest, info.environment_sha256, imageVector,
    service, argv, timeout_sec, level]);
}

// A token is word characters only (no digit, no hex letter, no vowel), so normalization rules such as "<dur>" and
// "<hex>" never consume it, and it spells no failure or credential word.
const TOKEN = /_QZ[GHJKLMNPQRSTVWXYZ]*_?/g;
const tokenFor = (value) => "_QZ" + [...digest(value).slice(0, 16)].map((c) => "GHJKLMNPQRSTVWXY"[Number.parseInt(c, 16)]).join("") + "_";
const failureSigs = (obs) => (obs && obs.exit !== 0 && obs.recognized ? obs.sigs : []);
// The one mapping from a run's raw output to the signatures that are stored or shown, used by the container's `execute`
// and by the host's record_wave_merge alike, with the same secret set (`secretValues` of the model): judging stays on
// the raw observation, and every stored signature, reason or detail goes through the result.
//   -> {redactForStorage, displayOf(rawSigs), displayFailures(rawObservation)}
export function signatureDisplay(delta, { exit, killed = false, text, stderr = "", environment = null }, model) {
  // display only: the masked observation spells signatures and decides nothing
  const tokens = new Map();
  const tokenize = (value) => maskValues(value, secretValues(model), (span) => {
    const token = tokenFor(span);
    tokens.set(token, span);
    return token;
  });
  const masked = delta.observationOf({ exit, killed, output: tokenize(text), stderr: exit === 0 ? tokenize(stderr) : null, environment });
  const detokenize = (value) => value.replace(TOKEN, (token) => tokens.get(token) ?? token);
  const redactForStorage = (value) => redact(String(value ?? "").replace(TOKEN, "[redacted]"), model);
  // raw signature -> the masked signature of the single source line that yields exactly it, or null. Built once, on
  // the lines that hold a configured value; each line is observed alone, raw and masked.
  let perLine = null;
  const lineDisplay = (sig) => {
    if (!perLine) {
      perLine = new Map();
      for (const line of text.split("\n")) {
        const hidden = tokenize(line);
        if (hidden === line) continue;
        const raw = delta.observationOf({ exit: 1, output: line }).sigs;
        const shown = delta.observationOf({ exit: 1, output: hidden }).sigs;
        if (raw.length === 1 && shown.length === 1 && !perLine.has(raw[0])) perLine.set(raw[0], shown[0]);
      }
    }
    return perLine.get(sig) ?? null;
  };
  // raw signatures -> their display forms, index-aligned and one for one, multiplicity kept. Each raw signature is
  // paired with the masked signature that detokenizes to exactly it; with `fallback` (the masked observation found the
  // same failures) a raw signature that normalization made inexact is paired with the remaining masked signature that
  // shares the most text with it, never by list position, since masking can change the sorted order (R-16).
  const align = (sigs, fallback) => {
    const list = sigs ?? [];
    const used = new Set();
    const pick = list.map((sig) => {
      const i = masked.sigs.findIndex((m, j) => !used.has(j) && detokenize(m) === sig);
      if (i !== -1) used.add(i);
      return i;
    });
    // R-20: a raw signature the whole-text masked observation does not spell (masking changed which lines are
    // failures, or normalization changed the value's text) is spelled from its own source line alone: that line is
    // masked and normalized by itself, so masking one line never changes how another signature is shown.
    const own = list.map((sig, k) => pick[k] === -1 ? lineDisplay(sig) : null);
    const shared = (a, b) => {
      let head = 0, tail = 0;
      while (head < a.length && head < b.length && a[head] === b[head]) head++;
      while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
      return head + tail;
    };
    if (fallback) list.forEach((sig, k) => {
      if (pick[k] !== -1 || own[k] !== null) return;
      let best = -1, score = -1, tied = false;
      masked.sigs.forEach((m, j) => {
        if (used.has(j)) return;
        const s = shared(detokenize(m), sig);
        if (s > score) { best = j; score = s; tied = false; }
        else if (s === score && m !== masked.sigs[best]) tied = true;
      });
      // a tie between different texts would be broken by position: show the signature as unknown instead
      if (best !== -1 && !tied) { used.add(best); pick[k] = best; }
    });
    return pick.map((i, k) => own[k] !== null ? redactForStorage(own[k]) : i === -1 ? "[redacted line]" : redactForStorage(masked.sigs[i]));
  };
  const displayOf = (sigs) => align(sigs, false);
  // A failure list is shown index-aligned with the raw failure signatures; the inexact fallback applies only when the
  // masked observation found the same failures (same count, same recognition).
  const displayFailures = (obs) => {
    const raw = failureSigs(obs);
    const alike = masked.recognized === obs.recognized && masked.sigs.length === obs.sigs.length && masked.capped === obs.capped;
    return align(raw, alike && raw.length > 0);
  };
  const displayNew = (obs, newSigs) => {
    const raw = failureSigs(obs);
    const shown = displayFailures(obs);
    const used = new Set();
    return (newSigs ?? []).map((sig) => {
      const i = raw.findIndex((r, j) => !used.has(j) && r === sig);
      if (i === -1 || shown.length !== raw.length) return displayOf([sig])[0];
      used.add(i);
      return shown[i];
    });
  };
  return { redactForStorage, displayOf, displayFailures, displayNew };
}

export function deploymentStore(stateDir) {
  const runDir = (run) => {
    if (!runtimeRunId.test(run ?? "")) throw new Error("invalid run id");
    return path.join(stateDir, "orbstack", run);
  };
  const location = (run, id) => {
    if (!idPattern.test(id ?? "")) throw new Error("invalid deployment id");
    return path.join(runDir(run), id);
  };
  const metadata = (dir) => json(path.join(dir, "deployment.json"));
  // The deployment a call names, or a refusal that says whose it is: a deployment id the run does not hold used to throw the
  // raw ENOENT of its deployment.json (a deployment started under a build, used with its gate run). next_action names
  // start_deployment for this run.
  const owned = (run, id) => {
    const dir = location(run, id);
    if (fs.existsSync(path.join(dir, "deployment.json"))) return metadata(dir);
    let owner = null;
    try {
      owner = fs.readdirSync(path.join(stateDir, "orbstack"))
        .find((other) => other !== run && runtimeRunId.test(other) && fs.existsSync(path.join(stateDir, "orbstack", other, id, "deployment.json"))) ?? null;
    } catch {}
    const ready = list(run).filter((info) => info.status === "ready").map((info) => info.deployment_id);
    const err = new Error(owner
      ? `deployment ${id} is not a deployment of run ${run}: it belongs to run ${owner}. A receipt is kept under the run whose deployment took it, so start_deployment with run_id ${run} and run the check on that deployment${ready.length ? ` (or use one of its ready deployments: ${ready.join(", ")})` : ""}`
      : `no deployment ${id} in run ${run}; start_deployment with run_id ${run} first${ready.length ? ` (or use one of its ready deployments: ${ready.join(", ")})` : ""}`);
    err.nextAction = [{ tool: "start_deployment", args: { run_id: run } }];
    throw err;
  };
  // The values of a deployment's mounted secrets as they were at its start: a file replaced by rename leaves the old
  // bytes in the container, so both the old and the current values are masked. Kept in memory only.
  const startValues = new Map();
  const secretMountValues = (dir) => {
    let mounts = [];
    try { mounts = json(path.join(dir, "deployment.json")).host_mounts ?? []; } catch {}
    return [...(startValues.get(dir) ?? []), ...mountedValues(mounts)];
  };
  const composeModel = (dir) => { try { return withValues(withSecretFiles(json(path.join(dir, "compose.json")), path.join(dir, "source")), secretMountValues(dir)); } catch { return null; } };
  // The snapshot copy is only needed while containers run; deployment.json, compose.json and receipts stay.
  const dropSource = (dir) => fs.rmSync(path.join(dir, "source"), { recursive: true, force: true });
  const dropWorktrees = (dir) => {
    const file = path.join(dir, "worktrees.json");
    if (!fs.existsSync(file)) return;
    let items = [];
    try { items = json(file); } catch { return; }
    const cleanEnv = { ...process.env };
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete cleanEnv[name];
    const parents = new Set();
    for (const { repo, dir: wtDir, root: wtRoot } of Array.isArray(items) ? items : []) {
      if (repo && wtDir) try { execFileSync("git", ["-C", repo, "worktree", "remove", "--force", "--force", wtDir], { env: cleanEnv, stdio: "ignore" }); } catch {}
      if (wtDir) try { fs.rmSync(wtDir, { recursive: true, force: true }); } catch {}
      if (wtRoot) {
        try { fs.rmSync(wtRoot, { recursive: true, force: true }); } catch {}
        parents.add(path.dirname(wtRoot));
      }
      if (repo) try { execFileSync("git", ["-C", repo, "worktree", "prune"], { env: cleanEnv, stdio: "ignore" }); } catch {}
    }
    for (const parent of parents) {
      try { if (fs.readdirSync(parent).length === 0) fs.rmdirSync(parent); } catch {}
    }
    try { fs.rmSync(file, { force: true }); } catch {}
  };
  const save = (dir, info) => write(path.join(dir, "deployment.json"), info);
  const docker = (args, cwd, seconds) => exec("docker", ["--context", "orbstack", ...args], {
    cwd, env: env(), timeout: seconds * 1000, maxBuffer: maxOutput, killSignal: "SIGKILL",
  });
  const changedFilesEnv = `--env=SPEC_RALPH_CHANGED_FILES=${CHANGED_FILES_TARGET}`;
  const containerExec = (dir, info, service, argv, seconds) => compose(dir, info, ["exec", "-T", changedFilesEnv, service, ...argv], seconds);
  const compose = (dir, info, args, seconds) => docker([
    "compose", "--project-directory", path.join(dir, "source"), "--env-file", "/dev/null",
    "-p", info.project, "-f", path.join(dir, "compose.json"), ...args,
  ], path.join(dir, "source"), seconds);
  const services = async (dir, info) => {
    const { stdout } = await compose(dir, info, ["ps", "--all", "--format", "json"], 20);
    if (!stdout.trim()) return [];
    const data = stdout.trim();
    const rows = data.startsWith("[") ? JSON.parse(data) : data.split("\n").map((line) => JSON.parse(line));
    return rows.map(({ ID, Service, State, Health, Publishers }) => ({ id: ID, service: Service, state: State, health: Health, ports: Publishers }));
  };
  const healthy = (row) => row.state === "running" && (!row.health || row.health === "healthy");
  // Recency of the shared images, in <stateDir>/image-lru.json ({tag: ms}); Docker itself keeps no last-used time. The bound: the
  // IMAGE_KEEP most recently used tags stay, as does any tag used within IMAGE_GRACE_MS (another deployment may be about to start
  // from it). The rest are removed with a plain `docker rmi` (never forced: Docker refuses while any container uses the image).
  const IMAGE_KEEP = 6, IMAGE_GRACE_MS = 15 * 60 * 1000;
  const lruFile = path.join(stateDir, "image-lru.json");
  const readLru = () => { try { const v = json(lruFile); return v && typeof v === "object" ? v : {}; } catch { return {}; } };
  const touchImages = (tags) => { try { const v = readLru(); const now = Date.now(); for (const t of tags) v[t] = now; fs.mkdirSync(stateDir, { recursive: true }); write(lruFile, v); } catch { /* recency only */ } };
  const collectImages = async (cwd) => {
    try {
      const { stdout } = await docker(["image", "ls", "--filter", `reference=${IMAGE_REPO}:*`, "--format", "{{.Repository}}:{{.Tag}}\t{{.CreatedAt}}"], cwd, 20);
      const lru = readLru(), now = Date.now();
      const known = stdout.split("\n").map((l) => l.split("\t")).filter(([tag]) => tag?.startsWith(`${IMAGE_REPO}:`) && !tag.endsWith(":<none>"))
        .map(([tag, created]) => ({ tag, at: lru[tag] ?? (Number.isFinite(Date.parse(created)) ? Date.parse(created) : now) })).sort((a, b) => b.at - a.at);
      for (const { tag, at } of known.slice(IMAGE_KEEP)) {
        if (now - at < IMAGE_GRACE_MS) continue;
        try { await docker(["rmi", tag], cwd, 60); delete lru[tag]; } catch { /* in use, or gone */ }
      }
      write(lruFile, lru);
    } catch { /* the bound is best effort */ }
  };
  const stop = async (run, id, duringStart = false) => {
    const dir = location(run, id);
    const info = metadata(dir);
    if (info.status === "stopped") {
      dropSource(dir); // a stop from before this cleanup, or one whose delete failed
      dropWorktrees(dir);
      return info;
    }
    if (!duringStart && ["preparing", "starting"].includes(info.status)) {
      let alive = true;
      try { process.kill(info.owner_pid, 0); }
      catch (err) { if (err.code === "ESRCH") alive = false; }
      if (alive) throw new Error("deployment is still starting; retry cleanup when startup finishes");
    }
    if (fs.existsSync(path.join(dir, "compose.json"))) {
      // `--rmi local` removes only images that carry no custom tag. A deployment whose build services all carry a shared
      // specwf-img tag has none; one started before content-addressed images, or with an uncovered service, still does.
      let untagged = true;
      try { untagged = Object.values(json(path.join(dir, "compose.json")).services ?? {}).some((svc) => svc.build && !String(svc.image ?? "").startsWith(`${IMAGE_REPO}:`)); } catch { /* unreadable: clean up as before */ }
      await compose(dir, info, ["down", "--volumes", "--remove-orphans", ...(untagged ? ["--rmi", "local"] : []), "--timeout", "2"], stopTimeout)
        .catch((err) => { throw dockerError(`unable to clean up OrbStack deployment ${id}; retry stop_deployment`, err, composeModel(dir)); });
    }
    // Saved before the delete: a retried stop must never run Compose without its project directory.
    save(dir, { ...info, status: "stopped" });
    dropSource(dir);
    dropWorktrees(dir);
    return metadata(dir);
  };
  const list = (run) => {
    const dir = runDir(run);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((id) => idPattern.test(id) && fs.existsSync(path.join(dir, id, "deployment.json"))).map((id) => metadata(location(run, id)));
  };
  // approved: {compose, services, environment_sha256}, the approved recipe of the run's repos. It is the only source: a
  // Compose file in the snapshot is not read and the call may not carry its own recipe or file.
  // changed_files: {alias: [path]}, each repo's paths changed from the run's base to the target's head (absent: none).
  // test_lifecycle: the build's switch; false keeps every record of a run out of the deployment's receipts.
  const start = async (run, target, { compose_file, recipe, approved, changed_files = {}, overlay = [], test_lifecycle } = {}) => {
    if (overlay.length && (!approved || target.repos.length !== 1)) throw new Error("oracle overlays require an approved single-repo deployment");
    for (const entry of overlay) {
      const { path: rel, bytes } = entry ?? {};
      if (!Buffer.isBuffer(bytes) || typeof rel !== "string" || rel.includes("\0")
        || rel.split("/").some((part) => !part || [".", "..", ".git", ".spec-ralph"].includes(part.toLowerCase()) || part.includes("\\"))
        || target.repos[0].exclude?.some((excluded) => path.resolve(target.repos[0].dir, rel) === path.resolve(excluded)))
        throw new Error("invalid reproduction oracle path or bytes");
    }
    if (new Set(overlay.map((entry) => entry.path)).size !== overlay.length) throw new Error("duplicate reproduction oracle path");
    if (approved) {
      if (compose_file !== undefined || recipe !== undefined) throw new Error(ONLY_SOURCE);
      const model = approved.compose;
      const missing = approved.services.filter((name) => !Object.hasOwn(model?.services ?? {}, name));
      if (missing.length) throw new Error(`the approved recipe lists service(s) ${missing.join(", ")} that its Compose model does not define`);
      recipe = model;
    }
    if (compose_file !== undefined && recipe !== undefined) throw new Error("choose a Compose file or an inline recipe");
    const id = crypto.randomBytes(16).toString("hex");
    const dir = location(run, id);
    const root = path.join(dir, "source");
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const info = { deployment_id: id, owner_pid: process.pid, project: "specwf-" + id, target: target.key, status: "preparing", created_at: new Date().toISOString(),
      ...(approved ? { environment_sha256: approved.environment_sha256 } : {}), ...(test_lifecycle !== undefined ? { test_lifecycle } : {}) };
    save(dir, info);
    if (Array.isArray(target.ephemeral_worktrees) && target.ephemeral_worktrees.length) {
      write(path.join(dir, "worktrees.json"), target.ephemeral_worktrees);
    }
    let phase = "snapshot";
    try {
      // a deployment of an approved recipe also holds the recipe's setup output, as the tree preflight probes does
      info.source = await snapshotAsync(target.repos, root, { setupOutput: approved ? (approved.setup ?? true) : false, pathEnv: approved?.path_env,
        ...(approved ? { setupCacheDir: path.join(stateDir, "setup-cache"), recipeSha: approved.environment_sha256 } : {}) });
      if (JSON.stringify(info.source) !== JSON.stringify(fingerprint(target))) throw new Error("worktree changed while taking snapshot");
      if (overlay.length) {
        phase = "install reproduction oracle";
        info.overlay = Object.create(null);
        for (const { path: rel, bytes } of overlay) {
          const parts = rel.split("/");
          let dest = root;
          for (const part of parts.slice(0, -1)) {
            dest = path.join(dest, part);
            if (!fs.existsSync(dest)) fs.mkdirSync(dest);
            if (!fs.lstatSync(dest).isDirectory()) throw new Error("reproduction oracle parent is not a directory");
          }
          dest = path.join(dest, parts.at(-1));
          try {
            if (!fs.lstatSync(dest).isFile()) throw new Error("reproduction oracle target is not a regular file");
            fs.unlinkSync(dest);
          } catch (err) { if (err.code !== "ENOENT") throw err; }
          fs.writeFileSync(dest, bytes, { flag: "wx", mode: 0o644 });
          info.overlay[rel] = evidenceDigest(bytes);
        }
      }
      phase = "resolve Compose recipe";
      const input = path.join(dir, "recipe.json");
      const found = compose_file ?? recipeNames.find((name) => fs.existsSync(path.join(root, name)));
      let file;
      if (recipe !== undefined) {
        write(input, recipe);
        file = input;
      } else {
        if (!found) throw new Error("no Compose recipe found; supply a generated inline recipe or a snapshot-relative compose_file");
        file = path.resolve(root, found);
        if (!inside(root, file) || !inside(fs.realpathSync(root), fs.realpathSync(file))) throw new Error("Compose file leaves the snapshot");
      }
      const projectDir = recipe !== undefined ? root : path.dirname(file);
      const { model, normalized } = await resolveComposeModel({ root, file, projectDir, project: info.project, listed: approved?.services ?? [] });
      const mounted = mountChangedFiles(model, dir, changed_files, approved?.service_repos);
      const hostMounts = approved?.host_mounts ?? [];
      if (hostMounts.length) {
        assertHostMounts(hostMounts);
        mounted.model = mountHostMounts(mounted.model, hostMounts);
        info.host_mounts = hostMounts.map(({ kind, service, target, source, real }) => ({ kind, service, target, source, real }));
        startValues.set(dir, mountedValues(hostMounts));
      }
      const masked = () => withValues(withSecretFiles(model, projectDir), startValues.get(dir) ?? []);
      // shared, content-addressed images for the services that build (only the compose.json model carries the tags)
      const imageTags = await driveAsync(planImagesSteps(mounted.model, root));
      fs.writeFileSync(path.join(dir, "compose.json"), JSON.stringify(mounted.model) + "\n", { mode: 0o600 });
      info.recipe_digest = digest(normalized);
      const { dependencyChangesOf } = await import("../bin/lane-iter.mjs");
      info.dependency_changes = Object.fromEntries(Object.entries(mounted.files).map(([name, { paths }]) => [name, dependencyChangesOf(paths)]));
      info.status = "starting";
      save(dir, info);
      phase = "start and wait for services";
      // `--build` only when some service that builds has no image yet under its tag; an image-only recipe never builds
      const imageExists = (tag) => docker(["image", "inspect", "--format", "{{.Id}}", tag], root, 20).then(() => true, () => false);
      const present = new Set();
      for (const tag of new Set(Object.values(imageTags))) if (await imageExists(tag)) present.add(tag);
      const mustBuild = () => Object.entries(mounted.model.services ?? {}).some(([name, svc]) => svc.build && !(imageTags[name] && present.has(imageTags[name])));
      const up = (build) => compose(dir, info, ["up", ...(build ? ["--build"] : []), "--wait", "--wait-timeout", "120"], deploymentTimeout);
      const building = mustBuild();
      try { await up(building); }
      catch (err) {
        // an image that was there at the check and is gone now (another tracker's cleanup) is rebuilt once
        let gone = false;
        if (!building) for (const tag of present) if (!(await imageExists(tag))) gone = true;
        if (!gone) throw dockerError("Compose up failed or readiness timed out", err, masked());
        await up(true).catch((again) => { throw dockerError("Compose up failed or readiness timed out", again, masked()); });
      }
      if (Object.keys(imageTags).length) {
        touchImages(Object.values(imageTags));
        if (building) await collectImages(root);
      }
      if (approved) {
        // every listed service must be running and healthy now, not only at the moment `up` returned
        const rows = await services(dir, info);
        for (const name of approved.services) {
          const mine = rows.filter((row) => row.service === name);
          const bad = !mine.length ? "no container" : mine.find((row) => !healthy(row));
          if (bad) throw new Error(`service ${name} is not running and healthy (${typeof bad === "string" ? bad : `${bad.state}${bad.health ? `, ${bad.health}` : ""}`})`);
        }
      }
      info.status = "ready";
      save(dir, info);
      return info;
    } catch (error) {
      save(dir, { ...info, status: "blocked", error: `${phase}: ${error.message}` });
      // each service's own state before the cleanup removes the containers (a readiness failure leaves healthy siblings)
      const rows = fs.existsSync(path.join(dir, "compose.json")) ? await services(dir, info).catch(() => null) : null;
      const cleanup = await stop(run, id, true).catch((err) => err.message);
      const failure = new Error(`${phase}: ${error.message} (deployment ${id})${typeof cleanup === "string" ? "; " + cleanup : ""}`);
      failure.deployment_id = id;
      failure.cleanup_failed = typeof cleanup === "string";
      if (rows) failure.services = rows;
      throw failure;
    }
  };
  const status = async (run, id, logService) => {
    const dir = location(run, id);
    const info = owned(run, id);
    const rows = info.status === "ready" ? await services(dir, info) : null;
    if (logService === undefined) return { ...info, ...(rows ? { services: rows } : {}) };
    if (!rows?.some((row) => row.service === logService)) throw new Error("logs require a service in this deployment");
    const { stdout, stderr } = await compose(dir, info, ["logs", "--no-color", "--tail", "25", logService], 15);
    const logs = redact(stdout + stderr, composeModel(dir));
    return { ...info, services: rows, logs: logs.slice(-8000) };
  };
  // Every command run (probe and check alike) goes through `execute`, which keeps three boundaries apart:
  //   1. `observeRaw`: the raw output (written to a private temp log that is removed at once, or a retained
  //      output, in which case no command ran: `ran: false`) is the only input to check-delta's observationOf. Every
  //      classification (infrastructure error, execution error, non-run), every signature and every delta comparison is
  //      made on that raw observation; masked text never decides a verdict or a probe disposition (R-10).
  //   2. display: the same text with every configured value (in every encoding) replaced by an opaque token is observed
  //      a second time, only to spell signatures for people. A raw signature is shown as the masked signature that
  //      detokenizes to it; one without such a counterpart is shown as "[redacted line]". Display text is never compared.
  //   3. `redactForStorage`: the last step on every string that is stored or returned (signatures, reasons, details).
  // Only a non-zero exit with recognized failure lines has failure signatures (`failureSigs`); the output of a passing
  // run, and the last-lines fallback of an unrecognized one, are never stored as failures.
  const observeRaw = (delta, { exit, killed, text, stderr, environment }) =>
    delta.observationOf({ exit, killed, output: text, stderr: exit === 0 ? stderr : null, environment });
  // The state directory's comparison key: one random HMAC key for every run, created by the probe that records a
  // baseline, so a capture is comparable across runs and repeated preflights. A check never creates it; without it no
  // baseline is known, and the check digests with a throwaway key.
  const keyFile = () => path.join(stateDir, "orbstack", "baseline-key");
  const baselineFile = (run) => path.join(runDir(run), "baselines.json");
  const readText = (file) => { try { return String(fs.readFileSync(file, "utf8")); } catch { return null; } };
  const storeKey = (create) => {
    const stored = readText(keyFile())?.trim();
    if (stored && /^[0-9a-f]{64}$/.test(stored)) return stored;
    if (!create) return null;
    const key = crypto.randomBytes(32).toString("hex");
    try { fs.writeFileSync(keyFile(), key, { mode: 0o600, flag: "wx" }); }
    catch (err) {
      if (err?.code !== "EEXIST") throw err;
      const winner = readText(keyFile())?.trim();
      if (!winner || !/^[0-9a-f]{64}$/.test(winner)) throw err;
      return winner;
    }
    return key;
  };
  const digests = (key, sigs) => (sigs ?? []).map((sig) => crypto.createHmac("sha256", key).update(sig).digest("hex"));
  // Baselines are kept per claim as keyed digests of the raw signatures (R-11). The probe does not know which claims
  // will use its command (preflight probes each command once, and a record holds no command), so it files each capture,
  // never merged with another, under the facts a baseline record repeats (`captureKey`), with a digest of its service and
  // argv. The first check of a claim against a given record binds that record to one capture: the latest capture of the
  // same command, else the only capture filed under the record's facts; with several and none of its command, the
  // baseline is unknown and gets no credit. Every later check of that claim and record uses exactly that binding.
  // Display text only finds the captures a record could have come from; it never merges two of them and is never compared.
  const captureKey = (service, { sigs, capped, truncated, environment }) =>
    digest(JSON.stringify([service, sigs ?? [], !!capped, !!truncated, environment ?? null]));
  const readBaselines = (run) => {
    try {
      const value = JSON.parse(readText(baselineFile(run)) ?? "{}") ?? {};
      return { seq: Number.isInteger(value.seq) ? value.seq : 0, captures: value.captures ?? {}, claims: value.claims ?? {}, preflight: value.preflight ?? null };
    } catch { return { seq: 0, captures: {}, claims: {}, preflight: {} }; }
  };
  const saveBaselines = (run, state) => fs.writeFileSync(baselineFile(run), JSON.stringify(state), { mode: 0o600 });
  const commandOf = (service, argv, timeout_sec) => digest(JSON.stringify([service, argv ?? [], timeout_sec ?? null]));
  // A capture is filed with the base revision(s) its deployment was snapshotted from: a record names its base_commit,
  // and a capture from another base revision is never used for its delta credit (R-19).
  const basesOf = (info) => Object.values(info.source?.heads ?? {}).filter((sha) => typeof sha === "string").sort();
  const rememberCapture = (run, key, command, list, bases, comparator) => {
    const state = readBaselines(run);
    const same = JSON.stringify([command, list, bases, comparator]);
    state.captures[key] = [...(state.captures[key] ?? []).filter((c) => JSON.stringify([c.command, c.digests, c.bases ?? [], c.comparator ?? null]) !== same),
      { command, digests: list, bases, comparator, seq: ++state.seq }];
    saveBaselines(run, state);
  };
  // A capture is valid for a record by what it was captured against, never by the run that made it: the record's
  // environment (part of `captureKey`), its comparator and its base_commit.
  const capturedAgainst = (c, record) => c.comparator === (record.comparator ?? null) && (!c.bases?.length || c.bases.includes(record.base_commit));
  // -> [{command, digests, bases, comparator}]: the captures other runs of this state directory (a preflight, or a
  // repeated preflight) filed under `key` with a recorded base, and captured against one of `records`.
  const otherCaptures = (run, key, records) => {
    let runs = [];
    try { runs = fs.readdirSync(path.join(stateDir, "orbstack")).filter((r) => r !== run && runtimeRunId.test(r)); } catch {}
    return runs.flatMap((other) => Object.entries(readBaselines(other).captures)
      .filter(([k]) => key === undefined || k === key)
      .flatMap(([k, list]) => list.filter((c) => c.bases?.length && records.some((record) => capturedAgainst(c, record)))
        .map((c) => ({ key: k, command: c.command, digests: c.digests, bases: c.bases, comparator: c.comparator ?? null }))));
  };
  // A build copies, at creation, the other runs' captures against its baseline records. From then on a check without
  // captures of its own reads only that copy, never another run's file: of the same command, captured against the
  // record, every copy agreeing on its digests. This is how a build finds the raw signatures behind a baseline its
  // preflight captured. A run that holds no such copy (one not made by build creation) looks at the other runs directly.
  const adoptPreflightCaptures = (run, records) => {
    const preflight = {};
    for (const { key, ...c } of otherCaptures(run, undefined, records ?? [])) (preflight[key] ??= []).push(c);
    fs.mkdirSync(runDir(run), { recursive: true, mode: 0o700 });
    saveBaselines(run, { ...readBaselines(run), preflight });
  };
  const preflightCaptures = (run, state, key, command, record) => (state.preflight ? state.preflight[key] ?? [] : otherCaptures(run, key, [record]))
    .filter((c) => c.command === command && capturedAgainst(c, record)).map((c) => c.digests);
  const claimBaseline = (run, service, argv, timeout_sec, claim, record) => {
    const state = readBaselines(run);
    const command = commandOf(service, argv, timeout_sec);
    const binding = `${record.digest}:${command}`;
    const bound = state.claims[claim]?.[binding];
    if (Array.isArray(bound)) return bound;
    const key = captureKey(service, record);
    const captures = [...(state.captures[key] ?? [])].filter((c) => capturedAgainst(c, record)).sort((a, b) => b.seq - a.seq);
    const own = captures.find((c) => c.command === command) ?? (captures.length === 1 ? captures[0] : null);
    let chosen = own ? own.digests : null;
    if (!chosen && !captures.length) {
      const found = preflightCaptures(run, state, key, command, record);
      if (found.length && found.every((f) => JSON.stringify(f) === JSON.stringify(found[0]))) chosen = found[0];
    }
    if (!chosen || !storeKey(false)) return null;
    state.claims[claim] = { ...(state.claims[claim] ?? {}), [binding]: chosen };
    saveBaselines(run, state);
    return chosen;
  };
  // What a process in a service's container is started with; null for a part that cannot be read.
  const launchFacts = async (dir, service, test) => {
    try {
      const info = metadata(dir);
      const mount = json(path.join(dir, "compose.json")).services?.[service]?.volumes?.find((volume) => volume?.target === CHANGED_FILES_TARGET);
      const images = await imagesOf(dir, (await services(dir, info)).filter(healthy));
      const changed_files_sha256 = mount ? digest(fs.readFileSync(mount.source)) : null;
      return { files: sourceFiles(info, test), environment_fingerprint: containerEnvironment({ ...info, images, changed_files_sha256 }) };
    } catch { return { files: null, environment_fingerprint: null }; }
  };
  // Runs a process in a service's container -> { output } or { error }, its `duration_ms`, and for a deployment whose runs are recorded
  // `execution`: the entry of the receipts it serves, whose environment is read right before the process starts.
  const launch = async (dir, info, service, argv, seconds, { cmd = argv, test } = {}) => {
    const entry = recordsRuns(info) && { run: crypto.randomUUID(), stage: stageOf(info), service, cmd, ...await launchFacts(dir, service, test), started_at: new Date().toISOString() };
    const started = performance.now();
    const ended = {};
    try { ended.output = await containerExec(dir, info, service, argv, seconds); } catch (error) { ended.error = error; }
    const duration_ms = Math.round(performance.now() - started);
    return { ...ended, duration_ms, ...(entry && { execution: { ...entry, duration_ms } }) };
  };
  const execute = async (dir, info, { output, error = null }, { lifecycle = true } = {}) => {
    const delta = await import("../bin/check-delta.mjs");
    let exit = 0, killed = false;
    if (error) {
      output = { stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
      exit = Number.isInteger(error.code) ? error.code : null;
      killed = !!error.killed || exit === null;
    }
    const model = composeModel(dir);
    // Every step of the private observation log (allocate, protect, write, read back) is one unit: a legacy check never
    // needed the observation, so any failure of it keeps the run's own exit and verdict (R-15, R-17).
    let text;
    try {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), "rt-observation-"));
      try {
        fs.chmodSync(temp, 0o700);
        const log = path.join(temp, "output.log");
        fs.writeFileSync(log, `${output.stdout ?? ""}\n${output.stderr ?? ""}`, { mode: 0o600 });
        text = String(fs.readFileSync(log, "utf8"));
      } finally { fs.rmSync(temp, { recursive: true, force: true }); }
    } catch (err) {
      if (lifecycle) throw err;
      const redactForStorage = (value) => redact(String(value ?? ""), model);
      return { output, exit, error, observation: null, unavailable: true, redactForStorage, displayOf: () => [], displayFailures: () => [] };
    }
    const stderr = String(output.stderr ?? "");
    const environment = info.environment_sha256 ?? null;
    const observation = observeRaw(delta, { exit, killed, text, stderr, environment });
    const { redactForStorage, displayOf, displayFailures, displayNew } = signatureDisplay(delta, { exit, killed, text, stderr, environment }, model);
    return { output, exit, error, observation, redactForStorage, displayOf, displayFailures, displayNew };
  };
  // -> {ok, disposition, observation_class, sigs, capped, truncated, environment, comparator, exit, duration_ms, detail}. `ok` is false
  // only for a `blocked` disposition: a red-on-base command is a captured baseline, not a failed preflight. `sigs` is the
  // display form of the failure signatures; a captured baseline's digests of its raw signatures, keyed with the state
  // directory's key, are kept in the run directory.
  const probe = async (run, id, definition, ceiling) => {
    const { service, timeout_sec = 120 } = definition;
    // a structured definition ({runner, files}) runs the command store.check generates for it, so the capture binds to it
    const argv = synthesizeCheckArgv(definition) ?? definition.argv;
    const dir = location(run, id);
    const info = metadata(dir);
    if (info.status !== "ready") throw new Error("deployment is not ready");
    if (claimCheckProblem({ ...definition, claim: "AC-1" }, ceiling)) throw new Error("invalid preflight check definition");
    const rows = await services(dir, info);
    if (rows.filter((row) => row.service === service && healthy(row)).length !== 1) throw new Error("preflight check needs one healthy service");
    const { classifyObservation, preflightDisposition } = await import("../bin/check-delta.mjs");
    const start = performance.now();
    const { observation: obs, output, redactForStorage, displayFailures } = await execute(dir, info, await launch(dir, info, service, argv, timeout_sec));
    const duration_ms = Math.round(performance.now() - start);
    const observation_class = classifyObservation(obs);
    const noGit = gitAbsent({ exit: obs.exit, text: `${output.stdout ?? ""}\n${output.stderr ?? ""}`, argv });
    const disposition = noGit ? "blocked" : preflightDisposition(obs);
    const failures = failureSigs(obs);
    const sigs = displayFailures(obs);
    if (disposition === "baseline-captured") rememberCapture(run, captureKey(service, { ...obs, sigs }), commandOf(service, argv, timeout_sec), digests(storeKey(true), failures), basesOf(info), obs.comparator ?? null);
    const detail = noGit ? `blocked: ${GIT_ABSENT_REASON}` : disposition === "ready" ? "ready: command ran" :
      disposition === "baseline-captured" ? `baseline-captured: recognized failure on the base (${failures.length} signature${failures.length === 1 ? "" : "s"})` :
      obs.killed ? "blocked: check timed out or exceeded its output limit" :
      obs.exit === 126 || obs.exit === 127 ? "blocked: tool or script cannot run" :
      obs.infrastructure_failure ? "blocked: infrastructure failed" :
      obs.non_run ? `blocked: no test ran: ${obs.non_run}` : "blocked: command failed without a recognized failure";
    return { ok: disposition !== "blocked", disposition, observation_class, sigs, capped: obs.capped, truncated: obs.truncated,
      environment: obs.environment, comparator: obs.comparator, exit: obs.exit, duration_ms, detail: redactForStorage(detail),
      ...(noGit ? { git_absent: true } : {}) };
  };
  // The comparator's facts on a lifecycle receipt: display forms of the failure signatures, never raw output.
  const lifecycleFields = async (obs, seen, judged, strategy, baseline, dependencyChanges) => {
    const { classifyObservation, COMPARATOR_VERSION } = await import("../bin/check-delta.mjs");
    // One display list, index-aligned with the raw failure signatures; each new signature is shown as the entry of the
    // raw failure it is, so both lists carry the same redactForStorage output (R-14).
    const shown = obs && seen ? seen.displayFailures(obs) : [];
    const newShown = seen?.displayNew && obs ? seen.displayNew(obs, judged?.new_sigs) : (judged?.new_sigs ?? []).map(() => "[redacted line]");
    return {
      strategy: strategy ?? null, observation_class: obs ? classifyObservation(obs) : null,
      failure_signatures: shown, new_signatures: newShown,
      signatures_capped: obs?.capped ?? false,
      comparator_version: COMPARATOR_VERSION, dependency_changes: dependencyChanges ?? [], ...(judged ? { baseline_digest: baseline.digest ?? null } : {}),
    };
  };
  // The images of the live containers, read with ONE `docker inspect` printing `<container id> <image id>` per line, matched to rows by id.
  const imagesOf = async (dir, live) => {
    const cwd = path.join(dir, "source");
    let found = null;
    if (live.length > 1) {
      // `<container id> <image id>` per line, matched to each row by id (never by position); any row not matched exactly once
      // falls back to one inspect per container
      const { stdout } = await docker(["inspect", "--format", "{{.Id}} {{.Image}}", ...live.map((row) => row.id)], cwd, 20);
      const pairs = stdout.split("\n").map((l) => l.trim().split(/\s+/)).filter((p) => p.length === 2 && p[0] && p[1]);
      const matched = live.map((row) => pairs.filter(([id]) => id === row.id || id.startsWith(row.id) || row.id.startsWith(id)));
      if (matched.every((m) => m.length === 1) && new Set(matched.map((m) => m[0][0])).size === live.length) found = matched.map((m) => m[0][1]);
    }
    if (!found) found = await Promise.all(live.map(async (row) => (await docker(["inspect", "--format", "{{.Image}}", row.id], cwd, 20)).stdout.trim()));
    return Object.fromEntries(live.map((row, i) => [row.id, { service: row.service, image: found[i] }]));
  };
  // One snapshot per deployment at a time: concurrent callers share the promise already in flight (in the batch when there is one,
  // else in `snapshotsInFlight`, dropped when it settles so a later call reads the containers again). A failure is never kept.
  const snapshotsInFlight = new Map();
  const snapshotServices = async (dir, info, service, batch) => {
    const snapKey = `snap:${info.deployment_id}`;
    const table = batch ? (batch.snapshots ??= new Map()) : snapshotsInFlight;
    let pending = table.get(snapKey);
    if (!pending) {
      pending = (async () => {
        const rows = await services(dir, info);
        const live = rows.filter(healthy);
        return { rows, live, images: await imagesOf(dir, live) };
      })();
      table.set(snapKey, pending);
      pending.then(() => { if (!batch && table.get(snapKey) === pending) table.delete(snapKey); },
        () => { if (table.get(snapKey) === pending) table.delete(snapKey); });
    }
    const snap = await pending;
    const selected = snap.rows.filter((row) => row.service === service && healthy(row));
    if (selected.length !== 1) throw new Error("claim check needs exactly one healthy container for its service");
    return snap;
  };
  // The runner processes started for a service of a deployment that no receipt lists yet. The next receipt takes them, so each is
  // listed once, however many claims it served and also when it proved none.
  const unlistedRuns = (batch, dir, service) => {
    const key = JSON.stringify([dir, service]);
    batch.unlisted ??= new Map();
    if (!batch.unlisted.has(key)) batch.unlisted.set(key, []);
    return batch.unlisted.get(key);
  };
  const makeContainerExecRunner = (dir, info, service, unlisted) => async (argv, timeoutSec) => {
    const cmd = argv.map((arg) => arg.replace(/(\/tmp\/sr-(?:vt|php|pw)-)[0-9a-f]{12}/g, "$1id"));
    const { output, error, duration_ms, execution } = await launch(dir, info, service, argv, timeoutSec, { cmd });
    if (execution && argv.at(-1) !== buildClaimProbeArgv().at(-1)) unlisted.push(execution);
    const { stdout, stderr, code, killed } = output ?? error;
    return {
      stdout: stdout ?? "",
      stderr: stderr ?? "",
      exitCode: output ? 0 : Number.isInteger(code) ? code : null,
      killed: !output && (!!killed || !Number.isInteger(code)),
      durationMs: duration_ms,
      executionId: execution?.run,
    };
  };
  // Pre-execute all distinct decomposable test files for one service on a ready deployment, batching
  // Vitest/Encore files into one runner process and deduplicating repeated PHP/bash steps across claims.
  const prewarmFileBatch = async (run, { deployment_id: id, service, checks, timeout_sec = 300, ceiling = DEFAULT_CLAIM_CHECK_CEILING, php_concurrency = 2 }, batch) => {
    if (!batch || !Array.isArray(checks) || !checks.length) return { executed: 0, batched: 0, solo: 0 };
    const dir = location(run, id);
    const info = metadata(dir);
    if (info.status !== "ready") throw new Error("deployment is not ready");
    const { images } = await snapshotServices(dir, info, service, batch);
    const fingerprint = deploymentFingerprint(info, images);
    if (!fingerprint) return { executed: 0, batched: 0, solo: 0 };
    const steps = [];
    for (const def of checks) {
      const parsed = parseDecomposableCheck(def);
      if (parsed) steps.push(...parsed.steps);
    }
    if (!steps.length) return { executed: 0, batched: 0, solo: 0 };
    return prewarmServiceSteps({
      service,
      fingerprint,
      steps,
      timeoutSec: timeout_sec,
      ceiling,
      phpConcurrency: php_concurrency,
      batch,
      execInService: makeContainerExecRunner(dir, info, service, unlistedRuns(batch, dir, service)),
    });
  };
  // `lifecycle: true` (build Verification claims, the preflight probe, the live harness) adds the comparator's observation
  // to the receipt; `strategy: "baseline-delta"` with a `baseline` record then judges the run with the shared comparator:
  // a non-zero exit by gateVerdict (a recognized failure through judgeDelta), and an exit-zero run that does not
  // classify as passed (an execution or infrastructure error) is blocked with gateVerdict's reason. Both judge the
  // raw observation (`observeRaw`) in keyed-digest space; the receipt shows only display forms. Without `lifecycle` the
  // check runs and records exactly as it always has.
  const check = async (run, params, ceiling = DEFAULT_CLAIM_CHECK_CEILING, batch) => {
    const { deployment_id: id, claim, service, expected, observation, verdict = "verified", timeout_sec = 120, level, reuse, artifact_path, lifecycle = false, strategy, baseline, preflight_bypassed = false, runner, files, cwd, prefix, return_output = false, replayed_from } = params;
    const argv = synthesizeCheckArgv(params) ?? params.argv;
    const problem = claimCheckProblem({ claim, service, argv, expected, observation, verdict, timeout_sec, level, artifact_path, runner, files, cwd, prefix }, ceiling);
    if (problem) throw new Error(problem);
    const dir = location(run, id);
    const info = owned(run, id);
    if (info.status !== "ready") throw new Error("deployment is not ready");
    const { images } = await snapshotServices(dir, info, service, batch);
    const evidenceId = "E-" + crypto.randomBytes(16).toString("hex");

    // File-level proof memoization & runner batching path: decomposes structured ({ runner, files }) or
    // recognized test-file chains so each distinct file executes once per (deployment, revision, service, file),
    // while every claim still emits its own revision-bound E-* receipt.
    const decomposed = batch ? parseDecomposableCheck({ ...params, argv }) : null;
    const fingerprint = decomposed ? deploymentFingerprint(info, images) : null;
    const unlisted = batch ? unlistedRuns(batch, dir, service) : [];
    if (decomposed && fingerprint) {
      await prewarmServiceSteps({
        service,
        fingerprint,
        steps: decomposed.steps,
        timeoutSec: timeout_sec,
        ceiling,
        batch,
        execInService: makeContainerExecRunner(dir, info, service, unlisted),
      });
      // Check verbatim fallback BEFORE mutating any ownerEvidenceId: if any step fell back
      // (e.g. claim wrapper digest mismatch or absent /app/web), run the original argv verbatim.
      const needsVerbatim = decomposed.steps.some((step) => {
        const res = batch.fileResults?.get(stepCacheKey(fingerprint, service, step));
        return Boolean(res?.fallbackVerbatim);
      });
      if (!needsVerbatim) {
        const fileProofs = [];
        const reusedFiles = {};
        const processOf = (res) => (recordsRuns(info) ? res?.evidenceId : res?.batchExecutionId);
        let firstFailure = null;
        let allReused = true;
        for (const step of decomposed.steps) {
          const k = stepCacheKey(fingerprint, service, step);
          const res = batch.fileResults?.get(k) ?? null;
          const proofKey = step.file ?? (step.pin ? `pin:${step.pin}` : "step");
          const selectorFields = {
            ...(step.file !== undefined ? { file: step.file } : {}),
            ...(step.pin !== undefined ? { pin: step.pin } : {}),
          };
          if (!res || !res.ok) {
            allReused = false;
            if (!firstFailure) firstFailure = res ?? { exitCode: 1, reason: `${proofKey}: proof missing` };
            fileProofs.push({
              ...selectorFields,
              runner: step.kind,
              outcome: "blocked",
              ...(processOf(res) ? { batch_execution_id: processOf(res) } : {}),
              ...(res?.reason ? { reason: res.reason } : {}),
            });
            continue;
          }
          const owner = res.ownerEvidenceId ?? null;
          if (owner && owner !== evidenceId) {
            reusedFiles[proofKey] = owner;
          } else {
            res.ownerEvidenceId = evidenceId;
            allReused = false;
          }
          fileProofs.push({
            ...selectorFields,
            runner: step.kind,
            outcome: "verified",
            ...(processOf(res) ? { batch_execution_id: processOf(res) } : {}),
            ...(res.passedCount !== undefined ? { passed_tests: res.passedCount, total_tests: res.totalCount } : {}),
            ...(res.durationMs !== undefined && res.durationMs !== null ? { duration_ms: res.durationMs } : {}),
            ...(res.wallMs !== undefined && res.wallMs !== null ? { wall_ms: res.wallMs } : {}),
            ...(res.batched ? { batched: true, batch_size: res.batchSize } : {}),
            ...(owner && owner !== evidenceId ? { reused_from: owner } : {}),
          });
        }
        const outcome = firstFailure ? "blocked" : verdict;
        const exitCode = firstFailure ? (firstFailure.exitCode ?? 1) : 0;
        const reason = firstFailure ? firstFailure.reason : undefined;
        const reusedIds = Object.values(reusedFiles);
        const receipt = {
          evidence_id: evidenceId,
          run_id: run,
          deployment_id: id,
          ...(allReused && reusedIds.length ? { reused_from: reusedIds[0] } : {}),
          ...(Object.keys(reusedFiles).length ? { reused_files: reusedFiles } : {}),
          file_proofs: fileProofs,
          target: info.target,
          source: info.source,
          recipe_digest: info.recipe_digest,
          ...(info.environment_sha256 ? { environment_sha256: info.environment_sha256 } : {}),
          images,
          claim,
          service,
          argv,
          expected,
          observation,
          outcome,
          exit_code: exitCode,
          ...runFacts(info, unlisted.splice(0), { duration_ms: timeOfSteps(decomposed.steps.map((step) => batch.fileResults?.get(stepCacheKey(fingerprint, service, step)))) }),
          ...(level ? { level } : {}),
          ...(reason ? { reason: redact(reason, composeModel(dir)) } : {}),
          ...(lifecycle ? {
            strategy: strategy ?? null,
            observation_class: outcome === "verified" ? "passed" : "failed",
            failure_signatures: [],
            new_signatures: [],
            signatures_capped: false,
            comparator_version: COMPARATOR_VERSION,
            dependency_changes: info.dependency_changes?.[service] ?? [],
          } : {}),
          finished_at: new Date().toISOString(),
        };
        write(path.join(runDir(run), receipt.evidence_id + ".json"), receipt);
        return receipt;
      }
    }

    // Claims of one batch that name the same command share its one run, passed or failed. Each is judged on its own expected line.
    const isUnitProof = reuse === "deterministic" && level === "unit";
    const key = batch && !artifact_path && verdict === "verified" && strategy !== "baseline-delta"
      ? proofBatchKey(info, images, { service, argv, timeout_sec, level }) : null;
    const retained = key ? batch.get(key) ?? null : null;
    async function hashArtifact() {
      const { stdout } = await containerExec(dir, info, service, ["sha256sum", "--", artifact_path], timeout_sec);
      const match = stdout.match(/^([a-f0-9]{64}) [ *][^\r\n]+\r?\n?$/);
      if (!match) throw new Error("artifact hash was not reported");
      return match[1];
    }
    const delta = await import("../bin/check-delta.mjs");
    const judging = lifecycle && strategy === "baseline-delta" && baseline && typeof baseline === "object";
    // The comparator judges in digest space: `changed` is decided on the record exactly as given (a digest that no
    // longer matches its content, or another claim's baseline); its displayed signatures are then replaced by the keyed
    // digests of the raw signatures this claim's baseline was captured with (`claimBaseline`), and the candidate's raw
    // signatures by their digests under the same state-directory key. A record the run holds no capture for is judged signature by
    // signature (`givenInDigests`). The receipt
    // names the given record's digest; `fromDigests` turns the comparator's new signatures back into the candidate's
    // own, consuming each pair once so multiplicity is kept.
    // A record the run holds no capture for (a preflight run's, a hand-written one): a signature without a marker is its
    // own comparison form (display only ever adds markers); one whose configured values were masked ("[redacted]") matches
    // a candidate failure whose own redacted display is that text and that held a configured value, each candidate
    // failure used once; one with a line marker ("[redacted line]") stands for unknown text and matches nothing.
    const givenInDigests = (given, candidate, pairs, candidateKey) => {
      const raw = candidate.sigs ?? [];
      const shown = seen ? seen.displayFailures(candidate) : [];
      const display = shown.length === raw.length ? shown : raw.map(() => null);
      const used = new Set();
      return given.map((sig) => {
        if (typeof sig !== "string" || /\[redacted line\]/.test(sig)) return "unmatched:" + crypto.randomUUID();
        if (!sig.includes("[redacted]")) return digests(candidateKey, [sig])[0];
        const i = raw.findIndex((r, j) => !used.has(j) && display[j] === sig && r !== sig);
        if (i === -1) return "unmatched:" + crypto.randomUUID();
        used.add(i);
        return pairs[i][0];
      });
    };
    const inDigests = (candidate) => {
      const changed = baseline.digest !== baselineDigest(baseline) || baseline.claim !== claim;
      const given = Array.isArray(baseline.sigs) ? baseline.sigs : [];
      const bound = changed ? null : claimBaseline(run, service, argv, timeout_sec, claim, baseline);
      const known = bound && bound.length === given.length ? bound : null;
      const candidateKey = storeKey(false) ?? crypto.randomBytes(32).toString("hex");
      const pairs = (candidate.sigs ?? []).map((sig, i) => [digests(candidateKey, [sig])[0], sig, i]);
      const sigs = known ?? givenInDigests(given, candidate, pairs, candidateKey);
      const fromDigests = (list) => {
        const used = new Set();
        return (list ?? []).map((d) => {
          const pair = pairs.find(([value, , i]) => value === d && !used.has(i));
          used.add(pair[2]);
          return pair[1];
        });
      };
      return { record: { ...baseline, sigs, changed }, observation: { ...candidate, sigs: pairs.map(([value]) => value) }, fromDigests };
    };
    let outcome = "blocked", reason, exitCode = null, output, artifactDigest, obs = null, judged = null;
    let served = retained, seen = null, recheckFailed = false, digestBefore = null;
    try {
      const { checkResult, nonRunReason, reportedTestFailure } = delta;
      digestBefore = artifact_path ? await hashArtifact() : null;
      served ??= await launch(dir, info, service, argv, timeout_sec);
      seen = await execute(dir, info, served, { lifecycle });
      if (lifecycle) obs = seen.observation;
      if (seen.error) throw seen.error;
      output = seen.output;
      const { stdout, stderr } = output;
      const text = stdout + "\n" + stderr;
      exitCode = 0;
      if (nonRunReason(text)) reason = "runner reported that no tests executed";
      else if (reportedTestFailure(text)) reason = "runner reported a test failure";
      else if (key && isUnitProof && !checkResult({ cmd: argv.join(" "), check_kind: "behavioral_test" }, { exit: 0 }, { output: text }).acceptance_valid)
        reason = "deterministic unit proof has no valid executed-test evidence";
      else if (stdout.split(/\r?\n/).includes(expected)) {
        let digestAfter = digestBefore;
        if (digestBefore) {
          try { digestAfter = await hashArtifact(); }
          catch (err) {
            // A lifecycle check is verified only if every step after the command succeeds; a failed final hash
            // recheck blocks it and is named, never judged as the command's exit (R-18).
            if (!lifecycle) throw err;
            recheckFailed = true;
          }
        }
        if (recheckFailed) reason = "artifact hash recheck failed";
        else if (digestBefore && digestBefore !== digestAfter) reason = "artifact changed during the verification check";
        else {
          outcome = verdict;
          artifactDigest = digestBefore;
        }
      }
      else reason = "expected assertion output absent";
      // An exit-zero delta run the comparator does not classify as passed proves nothing (R-6).
      if (judging && !recheckFailed && delta.classifyObservation(obs) !== "passed") {
        const space = inDigests(obs);
        const gate = delta.gateVerdict("baseline-delta", space.record, space.observation);
        outcome = "blocked";
        artifactDigest = undefined;
        reason = gate.reason;
      }
    } catch (err) {
      exitCode = typeof err.code === "number" ? err.code : null;
      reason = err.killed ? "check exceeded its time or output limit" : `check failed (exit ${typeof err.code === "number" ? err.code : "unknown"})`;
      // The integration gate's baseline-delta rule: every non-zero exit of a delta check (a recognized failure, an
      // execution error, a timeout, a non-run) is judged by the shared comparator on the raw observation (`observeRaw`) in
      // digest space (`inDigests`), and its
      // verdict and reason are stored as gateVerdict defines them; the container builds no reason of its own.
      // A recognized failure is judged by the module's exported judgeDelta (gateVerdict's G3-G5 rows, called through the
      // export so a test double of the comparator reaches the container too) and named exactly as gateVerdict names it.
      if (lifecycle && strategy === "baseline-delta" && !judging && preflight_bypassed && obs && delta.classifyObservation(obs) === "recognized-failure")
        reason = NO_BYPASSED_BASELINE;
      if (judging && obs) {
        const { record, observation: candidate, fromDigests } = inDigests(obs);
        if (delta.classifyObservation(obs) === "recognized-failure") {
          const d = delta.judgeDelta(record, candidate);
          const named = d.refused ?? (d.ok ? "pre-existing failures only" : `new failures: ${d.new_sigs.length}`);
          judged = { ...d, verdict: d.ok ? "verified" : "failed",
            reason: d.incomplete && !named.includes(d.incomplete) ? `${named} (${d.incomplete})` : named };
        } else judged = delta.gateVerdict("baseline-delta", record, candidate);
        if (judged.new_sigs) judged = { ...judged, new_sigs: fromDigests(judged.new_sigs) };
        outcome = judged.verdict === "verified" ? verdict : "blocked";
        reason = judged.reason;
        // R-18 on this path too: a delta verdict stands only if the final artifact hash recheck also succeeds.
        if (judged.verdict === "verified" && digestBefore) {
          let digestAfter = null;
          try { digestAfter = await hashArtifact(); } catch { recheckFailed = true; }
          if (recheckFailed || digestAfter !== digestBefore) {
            outcome = "blocked";
            reason = recheckFailed ? "artifact hash recheck failed" : "artifact changed during the verification check";
          } else artifactDigest = digestBefore;
        }
      }
    }
    if (lifecycle && seen?.output && gitAbsent({ exit: seen.exit, text: `${seen.output.stdout ?? ""}\n${seen.output.stderr ?? ""}`, argv })) {
      outcome = "blocked";
      reason = GIT_ABSENT_REASON;
      artifactDigest = undefined;
    }
    // 1.23.0: a check that prints its expected line only behind `cond && echo <line>` says nothing once the condition
    // stops holding, so a later FIXED attestation can never replay it to show the fixed state. Warn at the time it is
    // recorded, while the command can still be rewritten to print the observed state in both outcomes.
    // Only a finding claim (F-NNN) can become an adoption receipt; acceptance and pin checks are pass-only by design.
    const warnings = /^F-\d+$/.test(claim ?? "") && oneSided(argv, expected) ? [ONE_SIDED_WARNING] : [];
    // Raw program output can contain secrets. Persist only the selected assertion, the outcome and scrubbed facts.
    const receipt = { evidence_id: evidenceId, run_id: run, deployment_id: id,
      ...(retained ? { reused_from: retained.evidenceId } : {}),
      ...(typeof replayed_from === "string" && /^E-[0-9a-f]{32}$/.test(replayed_from) ? { replayed_from } : {}),
      ...(artifactDigest ? { artifact_path, artifact_sha256: artifactDigest } : {}),
      target: info.target, source: info.source, recipe_digest: info.recipe_digest, ...(info.environment_sha256 ? { environment_sha256: info.environment_sha256 } : {}), images, claim, service, argv, expected, observation,
      ...(seen?.unavailable ? { observation_log: "unavailable" } : {}),
      outcome, exit_code: exitCode, ...runFacts(info, [...unlisted.splice(0), ...(served ? [served.execution] : [])], served?.execution), ...(level ? { level } : {}), ...(reason ? { reason: (seen?.redactForStorage ?? ((value) => redact(value, composeModel(dir))))(reason) } : {}), ...(warnings.length ? { warnings } : {}),
      ...(lifecycle ? await lifecycleFields(obs, seen, judged, strategy, baseline, info.dependency_changes?.[service]) : {}), finished_at: new Date().toISOString() };
    write(path.join(runDir(run), receipt.evidence_id + ".json"), receipt);
    if (key && !retained && seen) batch.set(key, { ...served, evidenceId });
    // run_claim_check only (return_output): a check that did not verify answers with the end of what the command printed,
    // redacted like a stored reason, so a blocked or contradicted diagnostic says why. It is never written to the receipt.
    if (return_output && outcome !== "verified" && seen?.output) {
      const scrub = seen.redactForStorage ?? ((value) => redact(value, composeModel(dir)));
      return { ...receipt, output_tail: outputTail(seen.output, scrub) };
    }
    return receipt;
  };
  const writeRepro = (run, input, result, info, exit = null, execution = undefined) => {
    const { task, id, oracle, phase, attempt, service, environment_sha256, requested_heads } = input;
    const receipt = {
      evidence_id: "E-" + crypto.randomBytes(16).toString("hex"), run_id: run,
      deployment_id: info?.deployment_id ?? null, target: info?.target ?? null,
      source: info?.source ?? { heads: requested_heads, digest: null },
      environment_sha256: info?.environment_sha256 ?? environment_sha256 ?? null,
      recipe_digest: info?.recipe_digest ?? null,
      claim: reproClaim(task, id), service, ...runFacts(info, execution ? [execution] : [], execution, oracle.sha256), exit_code: exit, expected: null, observation: null,
      outcome: ["confirmed", "passed"].includes(result.class) ? "verified"
        : result.class === "unresolved" ? "blocked" : "contradicted",
      ...(result.reason ? { reason: result.reason } : {}),
      repro: { task, id, oracle_path: oracle.path, oracle_sha256: oracle.sha256, phase, attempt, class: result.class, executed: result.executed,
        ...(result.failed_tests !== undefined ? { failed_tests: result.failed_tests } : {}), ...(result.not_kept ? { not_kept: result.not_kept } : {}),
        ...(input.monotonic_gate === true && result.unresolved_kind ? { unresolved_kind: result.unresolved_kind } : {}) },
      finished_at: new Date().toISOString(),
    };
    fs.mkdirSync(runDir(run), { recursive: true, mode: 0o700 });
    const bytes = write(path.join(runDir(run), receipt.evidence_id + ".json"), receipt);
    return { receipt, receipt_sha256: evidenceDigest(bytes) };
  };
  const blockedRepro = (run, input) => writeRepro(run, input, { class: "unresolved", reason: input.reason, executed: 0,
    ...(input.monotonic_gate === true && input.unresolved_kind ? { unresolved_kind: input.unresolved_kind } : {}) });
  const runRepro = async (run, input, ceiling = 120) => {
    const { deployment_id, oracle, service, cmd, phase, log_file, source } = input;
    const dir = location(run, deployment_id);
    const info = metadata(dir);
    const model = composeModel(dir);
    if (info.status !== "ready" || !info.environment_sha256 || !Object.hasOwn(info.overlay ?? {}, oracle.path)
      || info.overlay[oracle.path] !== oracle.sha256) throw new Error("deployment has no approved reproduction overlay");
    const monotonicGate = input.monotonic_gate === true;
    const isStoredTest = info.test_lifecycle === true;
    const blocked = (reason, execution) => writeRepro(run, input, { class: "unresolved", reason, executed: 0, ...(monotonicGate ? { unresolved_kind: "infra" } : {}) }, info, null, execution);
    const matching = await services(dir, info).catch(() => []);
    if (matching.filter((row) => row.service === service && healthy(row)).length !== 1
      || matching.filter((row) => row.service === service).length !== 1) return blocked("reproduction service is not uniquely healthy");
    const verifyOracle = async () => {
      const { stdout } = await containerExec(dir, info, service, ["sha256sum", "--", oracle.path], 20);
      return stdout.trim().split(/\s+/)[0] === oracle.sha256;
    };
    if (!await verifyOracle().catch(() => false)) return blocked("container oracle digest mismatch");
    const resolved = await containerExec(dir, info, service, ["readlink", "-f", "--", oracle.path], 20).catch(() => null);
    const file = resolved?.stdout.replace(/\r?\n$/, "");
    if (!file?.startsWith("/")) return blocked("the absolute path of the test could not be read in the container");
    const timeout = Math.max(1, Math.min(input.timeout_sec ?? ceiling, ceiling));
    // the command runs as `sh -c cmd` with Node asked for its machine-readable report (nodeReportContainerScript), read back
    // by its own exec: a Node run is classified from that report only, never from the command's output. A command that starts
    // Vitest gets the tracker's own reporter too, and its report is read back in the same way.
    const reportDir = `/tmp/sr-node-report-${crypto.randomUUID()}`;
    const vitest = vitestReportFlags(cmd, reportDir);
    const asked = nodeReportContainerScript(vitest?.cmd ?? cmd, reportDir, vitest?.files, { named: isStoredTest });
    const { output, error, execution } = await launch(dir, info, service, ["sh", "-c", asked.script], timeout, { cmd, test: oracle.sha256 });
    const { stdout = "", stderr = "", code, killed: stopped } = output ?? error;
    const exit = output ? 0 : Number.isInteger(code) ? code : null, killed = !!stopped || exit === null;
    let report = null, reportReadError = false;
    try { report = (await containerExec(dir, info, service, ["cat", "--", asked.report], 20)).stdout || null; }
    catch (err) {
      const quoted = asked.report.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const absent = new RegExp(`^cat: (?:${quoted}|can't open '${quoted}'): No such file or directory$`);
      reportReadError = Boolean(err.killed) || err.code !== 1 || !absent.test(String(err.stderr ?? "").trim());
    }
    const vitestReport = vitest && await containerExec(dir, info, service, ["cat", "--", vitest.report], 20).then(({ stdout }) => stdout, () => null);
    const testLines = isStoredTest ? await containerExec(dir, info, service, ["cat", "--", asked.lines], timeout).then(({ stdout }) => stdout, () => null) : null;
    await containerExec(dir, info, service, ["rm", "-rf", "--", asked.dir], 20).catch(() => {});
    const text = `${stdout}\n${stderr}`.trim();
    if (log_file) fs.writeFileSync(log_file, redact(text, model).split("\n").slice(-200).join("\n"), { mode: 0o600, flag: "wx" });
    if (!await verifyOracle().catch(() => false)) return blocked("container oracle changed during the run", execution);
    const ran = { phase, cmd, exit, killed, text, stderr: String(stderr), report, reportReadError, monotonicGate, source, file, vitestReport, testLines };
    const result = isStoredTest ? classifyStoredRun(ran, input.failed_tests) : classifyRun(ran);
    if (result.reason) result.reason = redact(result.reason, model);
    return writeRepro(run, input, result, info, exit, execution);
  };
  const evidenceBytes = (run, id) => {
    if (!/^E-[0-9a-f]{32}$/.test(id ?? "")) return null;
    try { return fs.readFileSync(path.join(runDir(run), id + ".json")); }
    catch { return null; }
  };
  const evidence = (run, id) => {
    if (!/^E-[0-9a-f]{32}$/.test(id ?? "")) return null;
    try { return json(path.join(runDir(run), id + ".json")); }
    catch (err) { if (err.code === "ENOENT") return null; throw err; }
  };
  const cleanup = async (run) => {
    const failures = [];
    for (const item of list(run).filter((entry) => entry.status !== "stopped")) {
      try { await stop(run, item.deployment_id); }
      catch (err) { failures.push({ deployment_id: item.deployment_id, error: err.message }); }
    }
    return failures;
  };
  // A receipt is parsed once until its file changes. Receipts are written by `write` (a temp file renamed over the name),
  // so a rewritten one has a new inode, mtime and size; all of them key the entry. A cached item is frozen: a caller that
  // changed it would corrupt every later read, so it fails instead.
  const receiptCache = new Map();
  const RECEIPT_CACHE_MAX = 4096;
  const deepFreeze = (value) => {
    if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.freeze(value); for (const v of Object.values(value)) deepFreeze(v); }
    return value;
  };
  const receiptAt = (file) => {
    const stat = fs.statSync(file, { bigint: true });
    const sig = `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}:${stat.ino}`;
    const hit = receiptCache.get(file);
    if (hit?.sig === sig) return hit;
    perf.receiptParses++;
    const item = deepFreeze(json(file));
    const entry = { sig, item, source: JSON.stringify(item.source) };
    receiptCache.delete(file);
    if (receiptCache.size >= RECEIPT_CACHE_MAX) receiptCache.delete(receiptCache.keys().next().value);
    receiptCache.set(file, entry);
    return entry;
  };
  const receipts = (run, target, source) => {
    const dir = runDir(run);
    if (!fs.existsSync(dir)) return [];
    const wanted = source ? JSON.stringify(source) : null;
    return fs.readdirSync(dir).filter((file) => /^E-[0-9a-f]{32}\.json$/.test(file)).map((file) => receiptAt(path.join(dir, file)))
      .filter((entry) => (!target || entry.item.target === target.key) && (wanted === null || entry.source === wanted)).map((entry) => entry.item);
  };
  return { start, status, stop, check, prewarmFileBatch, probe, list, evidence, evidenceBytes, receipts, cleanup, adoptPreflightCaptures, runRepro, blockedRepro };
}

// A container baseline record is {claim, base_commit, sigs, capped, truncated, environment, comparator, digest}; its digest
// is the sha256 of the canonical JSON (sorted keys) of the other seven fields. Writers and the delta check share this.
const BASELINE_FIELDS = ["base_commit", "capped", "claim", "comparator", "environment", "sigs", "truncated"];
export function baselineDigest(record) {
  return digest(JSON.stringify(Object.fromEntries(BASELINE_FIELDS.map((key) => [key, record?.[key] ?? null]))));
}

export function manualReceiptMatches(procedure, receipt) {
  if (typeof procedure !== "object" || !procedure) return true; // older procedure strings
  if (procedure.artifact_path && (receipt.artifact_path !== procedure.artifact_path ||
      !/^[a-f0-9]{64}$/.test(receipt.artifact_sha256 ?? ""))) return false;
  return procedure.service === receipt.service && procedure.expected === receipt.expected &&
    procedure.observation === receipt.observation && JSON.stringify(procedure.argv) === JSON.stringify(receipt.argv);
}

export function prerequisiteProblem(prerequisites) {
  if (prerequisites === undefined) return null;
  if (!prerequisites || typeof prerequisites !== "object" || Array.isArray(prerequisites)) return "prerequisites must be an object";
  for (const [kind, entries] of Object.entries(prerequisites)) {
    if (!["files", "executables"].includes(kind) || !Array.isArray(entries) || entries.length > 100)
      return "prerequisites allows files and executables arrays (up to 100 entries each)";
    for (const entry of entries) {
      const name = typeof entry === "string" ? entry : kind === "executables" ? entry?.name : null;
      if (typeof name !== "string" || !/^(?:\.\/|\/)?[A-Za-z0-9._/+-]+$/.test(name) || name.startsWith("-") || name.split("/").includes(".."))
        return `invalid prerequisites.${kind} path or name`;
      if (typeof entry !== "string" && (typeof entry.version !== "string" || !/^[0-9][A-Za-z0-9.+_-]{0,79}$/.test(entry.version)))
        return "a versioned executable requires a name and version";
      if (typeof entry !== "string" && entry.version_arg !== undefined && !["--version", "-version"].includes(entry.version_arg))
        return "version_arg must be --version or -version";
    }
  }
  return null;
}

export const DEFAULT_CLAIM_CHECK_CEILING = 600;

// Only saved runs can inherit a ceiling. An incoming check must never raise its own limit.
export function claimCheckCeiling(state) {
  if (state.claim_check_ceiling_sec != null) return state.claim_check_ceiling_sec;
  // Preserve the legacy allowance for later finding checks, even if all saved checks are shorter.
  let ceiling = DEFAULT_CLAIM_CHECK_CEILING;
  for (const checks of [state.runtime?.checks, state.runtime?.manual_checks]) {
    for (const check of Object.values(checks ?? {})) {
      const timeout = check?.timeout_sec;
      if (Number.isInteger(timeout) && timeout > ceiling) ceiling = timeout;
    }
  }
  return ceiling;
}

export function claimCheckProblem({ claim, service, argv, expected, observation, verdict = "verified", timeout_sec = 120, level, artifact_path, runner, files, cwd, prefix, prerequisites }, ceiling = DEFAULT_CLAIM_CHECK_CEILING) {
  const prerequisiteError = prerequisiteProblem(prerequisites);
  if (prerequisiteError) return prerequisiteError;
  if (Number.isInteger(timeout_sec) && timeout_sec > ceiling)
    return `timeout_sec must be an integer from 1 through ${ceiling} (claim_check_ceiling_sec), got ${timeout_sec}`;
  if (!Number.isInteger(timeout_sec) || timeout_sec < 1)
    return `timeout_sec must be an integer from 1 through ${ceiling}`;
  const structProblem = structuredCheckProblem({ runner, files, cwd, prefix });
  if (structProblem) return structProblem;
  const effectiveArgv = synthesizeCheckArgv({ argv, runner, files, cwd, prefix, expected }) ?? argv;
  if (typeof claim !== "string" || !claimPattern.test(claim) ||
      typeof service !== "string" || !servicePattern.test(service) ||
      !Array.isArray(effectiveArgv) || !effectiveArgv[0] || effectiveArgv.some((arg) => typeof arg !== "string" || arg.includes("\0")) ||
      typeof expected !== "string" || !expected.trim() || expected.includes("\n") || expected.length > 1000 ||
      typeof observation !== "string" || !observation.trim() || observation.length > 1000 ||
      !["verified", "contradicted"].includes(verdict))
    return "claim, service, argv, observation and one exact expected output line are required";
  if (artifact_path !== undefined && (typeof artifact_path !== "string" || !artifact_path ||
      artifact_path.length > 1000 || /[\u0000\r\n]/.test(artifact_path) || artifact_path.split("/").includes(".."))) {
    return "artifact_path must be a path inside the verification service";
  }
  if (level !== undefined && !CHECK_LEVELS.includes(level)) return `level must be one of ${CHECK_LEVELS.join(", ")}`;
  return null;
}

export const runtimeProperty = {
  type: "object",
  description: "Require local OrbStack execution. Pass {} to discover Compose, or supply a snapshot-relative compose_file or inline Compose recipe. Optional checks maps claim IDs to {service, argv, expected, observation, timeout_sec?, prerequisites?} for automatic build verification; a Vitest check uses {service, runner: encore-vitest or vitest, files, cwd?, prefix?, pins?, expected, observation} instead of argv, and passes only when every file has at least 1 passed test and none failed, skipped, todo or pending (each pin: its titled test passed). Declare container prerequisites as files and executables (names or {name, version, version_arg?}).",
  properties: { compose_file: { type: "string" }, recipe: { type: "object" }, checks: { type: "object" }, manual_checks: { type: "object", description: "claim ID to procedure for producing its revision-bound OrbStack receipt manually" } },
};

export function runtimeConfig(value, ToolError) {
  if (value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      value.compose_file !== undefined && (typeof value.compose_file !== "string" || !value.compose_file.trim()) ||
      value.recipe !== undefined && (!value.recipe || typeof value.recipe !== "object" || Array.isArray(value.recipe)) ||
      value.compose_file !== undefined && value.recipe !== undefined ||
      value.checks !== undefined && (!value.checks || typeof value.checks !== "object" || Array.isArray(value.checks)))
    throw new ToolError("runtime must be an object with an optional Compose file or recipe and optional checks");
  return value;
}

// The last OUTPUT_TAIL_CHARS of each stream of a check, redacted before the cut: {stdout, stderr, truncated}.
export const OUTPUT_TAIL_CHARS = 4000;
const DSN_PASSWORD = /([A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s:/@]*):[^\s@]+@/g;
export function outputTail({ stdout = "", stderr = "" } = {}, scrub = (value) => value) {
  // scrub the whole stream first, then cut: a secret or credential line across the cut would otherwise lose its match.
  // A URL's password (mysql://user:pass@host) is masked too, though the recipe never configured it (an Encore test DSN).
  const cut = (text) => {
    const t = scrub(String(text ?? "")).replace(DSN_PASSWORD, "$1:[redacted]@");
    return t.length > OUTPUT_TAIL_CHARS ? t.slice(-OUTPUT_TAIL_CHARS) : t;
  };
  return { stdout: cut(stdout), stderr: cut(stderr),
    truncated: String(stdout ?? "").length > OUTPUT_TAIL_CHARS || String(stderr ?? "").length > OUTPUT_TAIL_CHARS };
}

// startDeployment(params): the one start path (the caller resolves the run and its target and looks up the approved recipe)
export function registerDeploymentTools(tools, { store, startDeployment, claimCheckCeiling, requireFormat, ToolError }) {
  const string = { type: "string" };
  const definitions = {
    start_deployment: ["Snapshot a review baseline, build lane, merged wave or original base commit (base_sha, optionally with task_id for a wave base of that task's lanes) and start a local OrbStack deployment. A run whose repo has an approved environment recipe starts from that recipe only (an inline recipe or a compose_file is refused); otherwise omit recipe to use the run recipe or discover Compose.",
      { lane_id: string, base_sha: string, task_id: string, compose_file: string, recipe: { type: "object" } }, [],
      (p) => startDeployment(p)],
    run_claim_check: ["Run a targeted check in a deployed service. Evidence requires exit zero with the exact expected assertion line on stdout. A command a finding is adopted on should print the observed state in both outcomes (a FIXED attestation replays it and must show a different line); a finding receipt (F-NNN) whose last `&&` step only echoes the expected line comes back with `warnings`. A check that does not verify (blocked or contradicted) also answers with `output_tail` {stdout, stderr, truncated}: the last 4000 characters of each stream, redacted; it is not stored in the receipt.",
      { deployment_id: string, claim: string, service: string, argv: { type: "array", items: string }, expected: string,
        observation: string, verdict: { type: "string", enum: ["verified", "contradicted"] }, timeout_sec: { type: "integer" }, artifact_path: string,
        level: { type: "string", enum: CHECK_LEVELS, description: "what the check exercised: sql (a statement against the database), unit (a test run), app (a request through the deployed app's own interface); stored on the receipt" } },
      ["deployment_id", "claim", "service", "argv", "expected", "observation"], (p) => store.check(p.run_id, { ...p, return_output: true }, claimCheckCeiling?.(p.run_id))],
    get_deployment_status: ["List a run's deployments or return one deployment and service readiness, including historical deployments. Optionally read recent test-service logs by name.",
      { deployment_id: string, logs_service: string }, [], (p) => p.deployment_id ? store.status(p.run_id, p.deployment_id, p.logs_service) : { deployments: store.list(p.run_id), claims: store.receipts(p.run_id) }],
    stop_deployment: ["Tear down one run-owned deployment. Safe to retry following a failure or server restart.",
      { deployment_id: string }, ["deployment_id"], (p) => store.stop(p.run_id, p.deployment_id)],
  };
  for (const [name, [description, properties, required, run]] of Object.entries(definitions)) {
    tools[name] = {
      description, schema: { type: "object", properties: { run_id: string, ...properties }, required: ["run_id", ...required] },
      async run(params) {
        try { requireFormat?.(params.run_id); return await run(params); }
        catch (error) { throw new ToolError(error.message, error.nextAction); }
      },
    };
  }
  return new Set(Object.keys(definitions));
}
