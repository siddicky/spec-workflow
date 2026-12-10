// Workspaces: a directory that holds several git repos (it need not be one itself), so that one spec, one plan and
// one spec-ralph build can change more than one repo.
//
// The root is marked by a JSON file, <root>/.spec-workspace.json:
//   {"id": "stackunited", "repos": {"api": "services/api"}}
// `id` names the workspace. Every immediate child directory that is a git repo is a repo of the workspace under its
// directory name (the alias); `repos` adds or overrides aliases with paths relative to the root (a repo deeper down,
// or a shorter name). The root is found by walking up from a plan or the cwd.
//
// Workspace state lives in <root>/.spec-ralph/:
//   state.json            the index spec-flow reads: builds, plan reviews and which repos an open build holds
//   runs/<run8>/           one build's own files (tracker.json, report.md, worktrees/, lanes/, waves/, gate/, qa/)
//   reviews/<slug>/        one plan review (review-run/ beneath it)
// state.json is an index, never the truth: each run's tracker.json is. It is written under a lock file, through a
// temp file and a rename, so a reader never sees half of it.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const MARKER = ".spec-workspace.json";
export const STATE_DIR = ".spec-ralph";
export const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const STATE_VERSION = 1;
const LOCK_STALE_MS = 30000;
const LOCK_WAIT_MS = 10000;

export class WorkspaceError extends Error {}

const gitTop = (dir) => {
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  return r.status === 0 ? r.stdout.trim() : null;
};
const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

// The workspace root above `start` (a file or a directory), or null: the nearest directory holding the marker.
export function findWorkspace(start) {
  let dir = path.resolve(start);
  try {
    if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir);
  } catch {
    dir = path.dirname(dir);
  }
  for (;;) {
    if (fs.existsSync(path.join(dir, MARKER))) return real(dir);
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

export function readMarker(root) {
  const file = path.join(root, MARKER);
  let m;
  try {
    m = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new WorkspaceError(`${file} is not readable JSON (${err.code ?? err.message})`);
  }
  if (!m || typeof m !== "object" || Array.isArray(m)) throw new WorkspaceError(`${file} must hold a JSON object like {"id": "<name>"}`);
  if (m.id !== undefined && (typeof m.id !== "string" || !m.id.trim())) throw new WorkspaceError(`${file}: "id" must be a non-empty string`);
  if (m.repos !== undefined && (!m.repos || typeof m.repos !== "object" || Array.isArray(m.repos))) throw new WorkspaceError(`${file}: "repos" must be an object of alias -> path relative to the workspace`);
  return { id: m.id ?? path.basename(root), repos: m.repos ?? {} };
}

// {alias: absolute repo root} for every repo of the workspace. A child directory counts when it is the root of its
// own git repo (not merely inside the workspace's, if the workspace is one). An override must stay inside the root
// and be a repository root.
export function workspaceRepos(root) {
  const marker = readMarker(root);
  const out = {};
  const rootReal = real(root);
  const gitTopCache = new Map();
  const topOf = (dir) => {
    if (!gitTopCache.has(dir)) gitTopCache.set(dir, gitTop(dir));
    return gitTopCache.get(dir);
  };
  let entries = [];
  try {
    entries = fs.readdirSync(rootReal, { withFileTypes: true });
  } catch {}
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".") || !ALIAS_RE.test(e.name)) continue;
    const dir = path.join(rootReal, e.name);
    if (!fs.existsSync(path.join(dir, ".git"))) continue;
    const top = topOf(dir);
    if (top && real(top) === dir) out[e.name] = dir;
  }
  for (const [alias, rel] of Object.entries(marker.repos)) {
    if (!ALIAS_RE.test(alias)) throw new WorkspaceError(`${MARKER}: repo alias "${alias}" must be letters, digits, . _ - (starting with a letter or digit)`);
    if (typeof rel !== "string" || !rel.trim()) throw new WorkspaceError(`${MARKER}: repos.${alias} must be a path relative to the workspace`);
    const dir = real(path.resolve(rootReal, rel));
    if (dir !== rootReal && !dir.startsWith(rootReal + path.sep)) throw new WorkspaceError(`${MARKER}: repos.${alias} (${rel}) is outside the workspace`);
    const top = topOf(dir);
    if (!top || real(top) !== dir) throw new WorkspaceError(`${MARKER}: repos.${alias} (${rel}) is not the root of a git repository`);
    out[alias] = dir;
  }
  return out;
}

// Two declared repos where one lies inside the other: their worktrees and diffs would overlap.
export function nestedRepos(repos) {
  const list = Object.entries(repos);
  const out = [];
  for (const [a, pa] of list) for (const [b, pb] of list) if (a !== b && pa !== pb && pb.startsWith(pa + path.sep)) out.push([a, b]);
  return out;
}

export const statePath = (root, ...p) => path.join(root, STATE_DIR, ...p);
export const stateFile = (root) => statePath(root, "state.json");
export const runDir = (root, run8) => statePath(root, "runs", run8);
export const reviewDir = (root, slug) => statePath(root, "reviews", slug);

const emptyState = (root) => ({ version: STATE_VERSION, workspace: root, builds: {}, reviews: {}, claims: {} });

export function readState(root) {
  const file = stateFile(root);
  let s;
  try {
    s = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return emptyState(root);
    throw new WorkspaceError(`${file} is unreadable (${err.message}); inspect it, or delete it: it is rebuilt from the runs' trackers as they are touched`);
  }
  return { ...emptyState(root), ...s, builds: s.builds ?? {}, reviews: s.reviews ?? {}, claims: s.claims ?? {} };
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Run fn while holding the lock file `lock`. The lock holds a random token, so a holder only ever releases its own lock.
// A lock older than staleMs is a crashed writer's: it is broken by rename-then-unlink, so at most one waiter wins the break
// (a plain rm could delete a lock another waiter has just taken). opts: { waitMs, staleMs, busy: () => Error }.
export function withFileLock(lock, fn, opts = {}) {
  const waitMs = opts.waitMs ?? LOCK_WAIT_MS;
  const staleMs = opts.staleMs ?? LOCK_STALE_MS;
  const token = `${process.pid} ${Math.random().toString(36).slice(2)} ${new Date().toISOString()}\n`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      fs.writeFileSync(lock, token, { flag: "wx" });
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > staleMs) {
          const broken = `${lock}.broken-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
          fs.renameSync(lock, broken);
          fs.rmSync(broken, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() > deadline)
        throw opts.busy ? opts.busy() : new WorkspaceError(`${lock} is held by another writer; retry, or remove it if no tracker server is running`);
      sleepSync(50);
    }
  }
  try {
    return fn();
  } finally {
    try {
      if (fs.readFileSync(lock, "utf8") === token) fs.rmSync(lock, { force: true });
    } catch {}
  }
}

// Run fn under <root>/.spec-ralph/state.json.lock.
export function withStateLock(root, fn) {
  fs.mkdirSync(statePath(root), { recursive: true });
  return withFileLock(`${stateFile(root)}.lock`, fn);
}

// Read, change and write state.json in one locked step; fn mutates the state it is given and may return a value.
export function updateState(root, fn) {
  return withStateLock(root, () => {
    const s = readState(root);
    const out = fn(s);
    s.updated_at = new Date().toISOString();
    const file = stateFile(root);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n");
    fs.renameSync(tmp, file);
    return out;
  });
}

const trackerStatus = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")).status ?? null;
  } catch {
    return null;
  }
};

const fileExists = (f) => {
  try {
    fs.statSync(f);
    return true;
  } catch {
    return false;
  }
};
// A claim whose run has not written its tracker yet (a create in progress) stays live this long.
const CLAIM_GRACE_MS = 5 * 60 * 1000;

// The open runs holding any of `aliases`, as [{alias, run_id, slug, tracker, path}]. A claim is stale when its tracker
// is closed, or missing past the grace period of a create in progress: it is dropped (from `s`, which the caller writes back).
export function liveClaims(s, aliases) {
  const out = [];
  for (const a of aliases) {
    const c = s.claims[a];
    if (!c) continue;
    const creating = !fileExists(c.tracker) && Date.now() - Date.parse(c.at ?? 0) < CLAIM_GRACE_MS;
    if (!creating && trackerStatus(c.tracker) !== "open") {
      delete s.claims[a];
      continue;
    }
    out.push({ alias: a, ...c });
  }
  return out;
}
