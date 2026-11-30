// The run-once cache of the ordinary suite (S01 step 8). Every P-5.x, P-8.1, AC-5 and AC-8 check of clean-controls.test.mjs runs in the same
// container on the same snapshot, so the first one that needs the suite runs the whole driver and saves its output directory under
//   <cache root>/<tree hash>/
// and every later check loads that saved run and asserts only its own pin against it.
//
//  - <tree hash> is the sha256 of the sorted relative paths plus the file contents (a symlink: its target) under plugins/ of the checkout:
//    contents, never mtime. A saved run is read only when its directory is named by the hash of the tree now, its COMPLETE marker exists
//    and names that same hash, and the saved run is complete (summary.json, bundle.json and driver-result.json, and every file bundle.json lists, non-empty).
//  - The save is atomic: the run is copied into a temp directory in the same parent, renamed into place, and the COMPLETE marker is written last.
//  - Two checks that start at once do not both run it: the one that makes the lock directory <cache root>/<tree hash>.lock runs; the others
//    poll for the marker. A lock whose owner's pid is dead, or that is older than the age limit, is stale and is taken over.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const CACHE_ROOT = "/tmp/s01-ordinary-cache";
export const MARKER = "COMPLETE";
const STALE_MS = 60 * 60 * 1000; // the suite takes minutes; an hour-old lock is a dead one
const NO_PID_GRACE_MS = 15_000; // a lock directory whose pid file is not written yet is a lock being made

// sha256 of the sorted relative paths plus contents under <repo>/plugins
export function treeHash(repo) {
  const root = path.join(repo, "plugins");
  const hash = crypto.createHash("sha256");
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const f = path.join(dir, e.name);
      const rel = path.relative(root, f).split(path.sep).join("/");
      if (e.isSymbolicLink()) hash.update(`${rel}\0link\0${fs.readlinkSync(f)}\n`);
      else if (e.isDirectory()) { hash.update(`${rel}\0dir\n`); walk(f); }
      else if (e.isFile()) hash.update(`${rel}\0file\0${crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex")}\n`);
    }
  };
  walk(root);
  return hash.digest("hex");
}

const size = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };

// The artifacts every saved run must hold, fixed here in code and not read from the run's own bundle.json (a run that lost an artifact
// from both the disk and its manifest is still incomplete). One entry per run of the driver's CANON list (15 runs), each with its
// required outputs, plus the driver's four top-level files.
const SHARDS = ["impl-seq", "mutants", "reliability", "orchestration", "state-dir", "experiment"];
const PROPERTY_SUITES = ["zero-test-property", "preflight-generation-model"];
const PROPERTY_SEEDS = [101, 202];
const NODE_TESTS_RUNS = ["node-tests-root", "node-tests-testdir"];
export const EXPECTED_RUN_IDS = Object.freeze([
  ...SHARDS.map((s) => `shard-${s}`),
  ...NODE_TESTS_RUNS, "node-test-glob-root",
  ...PROPERTY_SUITES.flatMap((suite) => PROPERTY_SEEDS.map((seed) => `property-${suite}-seed-${seed}`)),
  "impl-seq-gen1", "impl-seq-gen2",
]);
export const EXPECTED_ARTIFACTS = Object.freeze([
  "summary.json", "bundle.json", "driver-result.json", "driver-output.log",
  ...EXPECTED_RUN_IDS.flatMap((id) => [
    `${id}.log`, `${id}.rc`, `${id}.sec`, `${id}.receipt.json`,
    ...(id.startsWith("shard-") ? [`logs/${id}/${id.slice("shard-".length)}.log`] : []),
    ...(NODE_TESTS_RUNS.includes(id) ? [`logs/${id}/node-tests.log`, `${id}.tap`] : []),
  ]),
]);

// the problems of a saved run directory: empty when it is a complete run of this tree
export function runProblems(dir, hash) {
  const marker = readJson(path.join(dir, MARKER));
  if (!marker) return ["no completion marker"];
  if (marker.tree !== hash) return [`the marker names the tree ${marker.tree}, not ${hash}`];
  if (typeof marker.run_id !== "string" || !marker.run_id) return ["the marker names no run"];
  const problems = [];
  for (const f of EXPECTED_ARTIFACTS) if (size(path.join(dir, f)) === 0) problems.push(`${f} is missing or empty`);
  const bundle = readJson(path.join(dir, "bundle.json"));
  const listed = Array.isArray(bundle?.files) ? bundle.files : null;
  if (!listed || listed.length === 0) problems.push("bundle.json lists no files");
  else for (const f of listed) {
    if (typeof f !== "string" || path.isAbsolute(f) || f.split("/").includes("..")) problems.push(`bundle.json lists an unsafe path ${JSON.stringify(f)}`);
    else if (size(path.join(dir, f)) === 0) problems.push(`${f} is listed in bundle.json but is missing or empty`);
  }
  return problems;
}

// the saved run for `hash`, or null (no directory, no marker, another tree, an incomplete run)
export function loadSaved(root, hash) {
  const dir = path.join(root, hash);
  return runProblems(dir, hash).length === 0 ? { dir, run_id: readJson(path.join(dir, MARKER)).run_id } : null;
}

// save `outDir` as the run of `hash`: copy into a temp directory beside the target, rename it in, write the marker last
export function save(root, hash, outDir, runId) {
  fs.mkdirSync(root, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(root, `.tmp-${hash.slice(0, 12)}-`));
  const final = path.join(root, hash);
  try {
    fs.cpSync(outDir, path.join(tmp, "run"), { recursive: true });
    if (fs.existsSync(final)) { // an earlier, incomplete save: move it away before the rename
      const dead = fs.mkdtempSync(path.join(root, ".dead-"));
      fs.renameSync(final, path.join(dead, "old"));
      fs.rmSync(dead, { recursive: true, force: true });
    }
    fs.renameSync(path.join(tmp, "run"), final);
    const marker = path.join(final, `.${MARKER}.tmp`);
    fs.writeFileSync(marker, `${JSON.stringify({ run_id: runId, tree: hash, saved: new Date().toISOString() })}\n`);
    fs.renameSync(marker, path.join(final, MARKER));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

// is the lock directory stale: its owner is dead, or it is older than the limit
export function lockIsStale(lock, staleMs = STALE_MS, now = Date.now()) {
  let st;
  try { st = fs.statSync(lock); } catch { return false; }
  const owner = (() => { try { return fs.readFileSync(path.join(lock, "pid"), "utf8").trim().split(/\s+/); } catch { return null; } })();
  if (now - st.mtimeMs > staleMs) return true;
  if (!owner) return now - st.mtimeMs > NO_PID_GRACE_MS;
  const pid = Number(owner[0]);
  return !Number.isInteger(pid) || pid <= 0 || !pidAlive(pid);
}

function acquire(lock) {
  try { fs.mkdirSync(lock); } catch (e) { if (e.code === "EEXIST") return false; throw e; }
  fs.writeFileSync(path.join(lock, "pid"), `${process.pid} ${Date.now()}\n`);
  return true;
}

// move a stale lock out of the way (only one of several breakers wins the rename)
function breakStale(root, lock) {
  const before = (() => { try { return fs.readFileSync(path.join(lock, "pid"), "utf8"); } catch { return null; } })();
  const away = path.join(root, `.stale-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
  try { fs.renameSync(lock, away); } catch { return; }
  const moved = (() => { try { return fs.readFileSync(path.join(away, "pid"), "utf8"); } catch { return null; } })();
  if (moved !== before) { try { fs.renameSync(away, lock); return; } catch { /* another lock took its place */ } } // we moved a lock a live owner had just made
  fs.rmSync(away, { recursive: true, force: true });
}

// obtain the run for `hash`: { mode: "reused", dir, run_id } for a saved run, or { mode: "ran", run_id } after `produce(runId)` ran it
// (the caller's produce makes the run's output directory; `finish(runId)` saves it). Options: staleMs, pollMs.
export async function obtain({ root = CACHE_ROOT, hash, produce, staleMs = STALE_MS, pollMs = 1000 }) {
  fs.mkdirSync(root, { recursive: true });
  const lock = path.join(root, `${hash}.lock`);
  for (;;) {
    const saved = loadSaved(root, hash);
    if (saved) return { mode: "reused", ...saved };
    if (acquire(lock)) {
      try {
        const again = loadSaved(root, hash); // another check may have saved it between the look and the lock
        if (again) return { mode: "reused", ...again };
        const runId = `run-${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${crypto.randomBytes(3).toString("hex")}`;
        await produce(runId);
        return { mode: "ran", run_id: runId };
      } finally { fs.rmSync(lock, { recursive: true, force: true }); }
    }
    if (lockIsStale(lock, staleMs)) { breakStale(root, lock); continue; }
    await sleep(pollMs);
  }
}
