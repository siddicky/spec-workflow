// rex.mjs — the tracker's side of running lanes as live CLI sessions in Rex blocks (companions/_shared/rex-lane.mjs).
//
// Only when the server itself runs inside a live Rex (REVIEW_TRACKER_REX not "0", REX_SESSION, or else REX_BLOCK, set and confirmed by the
// Rex server, cached for a minute) does an assignment write lane metadata (<output>.lane.json) and prefix its command
// with SPEC_LANE_META=… . Outside Rex nothing here writes a file or changes a command. The companion writes
// <output>.rex.json once its block starts; record_* copies it onto the result, close_run closes the run's tabs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { readTagFile, collectTargets, pidAlive, groupAlive } from "../companions/_shared/process-tree.mjs";

const CACHE_MS = 60000;
let cache = null;

function rex(args, timeout = 5000) {
  const r = spawnSync(process.env.REX_BIN || "rex", args, { encoding: "utf8", timeout });
  return r.status === 0 && !r.error;
}

// The Rex target: REX_SESSION, else the pane's REX_BLOCK. A Rex terminal exports only REX_BLOCK, and rex resolves a
// block id anywhere a session id goes (to the session that holds the block).
export function rexTarget(env = process.env) {
  return env.REX_SESSION || env.REX_BLOCK || null;
}

export function rexLive() {
  const target = rexTarget();
  if (process.env.REVIEW_TRACKER_REX === "0" || !target) return false;
  const key = `${process.env.REX_BIN ?? ""}|${target}`;
  if (cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache.live;
  const live = rex(["session", "inspect", target, "--json"]);
  cache = { key, at: Date.now(), live };
  return live;
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "tab";
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export function sidecarPath(outputFile) {
  return `${outputFile}.rex.json`;
}

// The lane metadata for one assignment; null (and nothing written) outside Rex.
//   tabsRoot: the run's directory of tab state; tab: the tab label; label: the block label; key: replaced in place on reuse
export function writeLaneMeta({ metaFile, outputFile, tabsRoot, tab, label, key, run_id, lane, kind }) {
  if (!rexLive()) return null;
  // The lane's work directory (turn-end events, pid and exit files) sits under the temp dir, not next to the output:
  // the read-only sandboxes of Grok and Muse deny writes under the repo, so their turn-end hooks wrote nothing there.
  const work_dir = path.join(os.tmpdir(), "review-tracker-lanes", slug(run_id ?? "run"), `${slug(lane ?? "lane")}-${crypto.createHash("sha256").update(path.resolve(outputFile)).digest("hex").slice(0, 12)}.rex.d`);
  const meta = { label, tab, tab_dir: path.join(tabsRoot, slug(tab)), lane_key: key, sidecar: sidecarPath(outputFile), work_dir, run_id, lane, kind };
  fs.mkdirSync(path.dirname(metaFile), { recursive: true });
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + "\n");
  return metaFile;
}

// command prefix for a companion command string ("" outside Rex)
export function laneMetaPrefix(opts) {
  const file = writeLaneMeta({ metaFile: `${opts.outputFile}.lane.json`, ...opts });
  return file ? `SPEC_LANE_META=${shq(file)} ` : "";
}

// what the companion recorded about its block, or null (headless run, or not started yet)
export function readRexSidecar(outputFile) {
  if (!outputFile) return null;
  try {
    const j = JSON.parse(fs.readFileSync(sidecarPath(outputFile), "utf8"));
    return j && typeof j.block_id === "string" ? j : null;
  } catch {
    return null;
  }
}

// { rex } for spreading into a stored result, {} when there is none (so headless records are unchanged)
export function rexField(outputFile) {
  const r = readRexSidecar(outputFile);
  return r ? { rex: r } : {};
}

function readBlockPid(file) {
  if (!file) return null;
  try {
    const [pid, pgid] = fs.readFileSync(file, "utf8").trim().split(/\s+/).map(Number);
    return pid > 0 ? { pid, pgid: pgid > 0 ? pgid : pid } : null;
  } catch { return null; }
}

function signalAll(pids, pgids, sig) {
  for (const g of pgids) { try { process.kill(-g, sig); } catch {} }
  for (const p of pids) { try { process.kill(p, sig); } catch {} }
}

function anyLive(pids, pgids) {
  for (const g of pgids) if (groupAlive(g)) return true;
  for (const p of pids) if (pidAlive(p)) return true;
  return false;
}

// Close every tab the run opened (unless REVIEW_TRACKER_REX_KEEP=1). Batches process-tree reaping across
// all tabs/blocks (SIGTERM all live trees, wait once up to 500ms if any survive, then SIGKILL survivors)
// before closing the windows so setsid/setpgid tool subprocesses cannot outlive the run without serial sleeps.
// Returns the window ids closed.
export function closeRunTabs(tabsRoot) {
  if (process.env.REVIEW_TRACKER_REX_KEEP === "1" || !tabsRoot) return [];
  let dirs = [];
  try { dirs = fs.readdirSync(tabsRoot, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return []; }
  const windowIds = [];
  const specs = [];
  for (const d of dirs) {
    try {
      const tab = JSON.parse(fs.readFileSync(path.join(tabsRoot, d.name, "tab.json"), "utf8"));
      for (const b of Array.isArray(tab.blocks) ? tab.blocks : []) {
        const rec = readBlockPid(b?.pidfile);
        const tag = b?.tag || readTagFile(b?.pidfile);
        if (rec || tag) specs.push({ pid: rec?.pid ?? null, pgid: rec?.pgid ?? null, tag });
      }
      if (tab.window_id) windowIds.push(tab.window_id);
    } catch {}
  }

  if (specs.length) {
    const allPids = new Set();
    const allPgids = new Set();
    for (const spec of specs) {
      const t = collectTargets(spec);
      for (const p of t.pids) allPids.add(p);
      for (const g of t.pgids) allPgids.add(g);
    }
    if (anyLive(allPids, allPgids)) {
      signalAll(allPids, allPgids, "SIGTERM");
      const sab = new Int32Array(new SharedArrayBuffer(4));
      for (const end = Date.now() + 500; anyLive(allPids, allPgids) && Date.now() < end; ) {
        try { Atomics.wait(sab, 0, 0, Math.min(50, Math.max(1, end - Date.now()))); } catch { break; }
      }
      for (const spec of specs) {
        const rem = collectTargets(spec);
        for (const p of rem.pids) allPids.add(p);
        for (const g of rem.pgids) allPgids.add(g);
      }
      if (anyLive(allPids, allPgids)) signalAll(allPids, allPgids, "SIGKILL");
    }
  }

  const closed = [];
  for (const wid of windowIds) {
    if (rex(["window", "close", wid])) closed.push(wid);
  }
  return closed;
}
