// Lane ports, reserved across runs.
//
// Every lane gets a block of ten ports for its dev servers ($SPEC_RALPH_PORT is the first). The block used to be
// 41000 + 10n with n counted per run, so two runs open at once handed their lanes the same ports. The blocks are now
// taken from one registry, <state dir>/ports.json, shared by every run this tracker server knows (workspace runs and
// single-repo runs alike), read and written under a lock file.
//
// An entry is never released by hand: whether it still holds its port is read from the run's tracker each time a port
// is reserved. It holds while the tracker is open and the lane is active; a lane the tracker does not show yet (the
// reserving call has not saved) holds for a grace period. A port some other process is listening on is skipped too,
// so a dev server left behind by a dead lane, or a run under another state dir, is not handed out again.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { withFileLock } from "./workspace.mjs";

export const PORT_BASE = 41000;
export const PORT_STEP = 10;
const PORT_MAX = 65000;
const GRACE_MS = 5 * 60 * 1000;
const PROBE_BATCH = 8;
const LANE_HOLDS = new Set(["running", "checking", "attesting", "interrupted"]);

export const portsFile = (stateDir) => path.join(stateDir, "ports.json");
// what a run got before the registry, and still gets when the registry cannot be used
export const legacyPort = (n) => PORT_BASE + n * PORT_STEP;

function readRegistry(file) {
  try {
    const r = JSON.parse(fs.readFileSync(file, "utf8"));
    if (r && typeof r === "object" && r.ports && typeof r.ports === "object" && !Array.isArray(r.ports)) return r;
  } catch {}
  return { version: 1, ports: {} };
}

function holds(entry, now, trackerFormat, trackerCache = null) {
  const young = now - Date.parse(entry.at ?? 0) < GRACE_MS;
  let cached;
  if (trackerCache && trackerCache.has(entry.tracker)) {
    cached = trackerCache.get(entry.tracker);
  } else {
    try {
      const t = JSON.parse(fs.readFileSync(entry.tracker, "utf8"));
      cached = { tracker: t, lanesById: new Map((t?.lanes ?? []).map((l) => [l.id, l])) };
    } catch {
      cached = null;
    }
    trackerCache?.set(entry.tracker, cached);
  }
  if (!cached) return young;
  const { tracker: t, lanesById } = cached;
  // a tracker another state format wrote is not read: its lanes are unknown, so only the grace window holds the port
  if (trackerFormat !== undefined && t?.tracker_format !== trackerFormat) return young;
  if (t.status !== "open") return false;
  const lane = lanesById.get(entry.lane_id);
  return lane ? LANE_HOLDS.has(lane.status) : young;
}

// The ports of `candidates` nothing is listening on. If the probe itself cannot run, every candidate is returned:
// the registry alone then decides.
const PROBE = `
const net = require("node:net");
const ports = process.argv.slice(1).map(Number);
const free = [];
const next = (i) => {
  if (i === ports.length) return process.stdout.write(JSON.stringify(free));
  const srv = net.createServer();
  srv.once("error", () => next(i + 1));
  srv.listen(ports[i], () => srv.close(() => { free.push(ports[i]); next(i + 1); }));
};
next(0);
`;
export function freePorts(candidates) {
  if (process.env.REVIEW_TRACKER_NO_PORT_PROBE === "1") return candidates;
  const r = spawnSync(process.execPath, ["-e", PROBE, ...candidates.map(String)], { encoding: "utf8", timeout: 5000 });
  if (r.status !== 0) return candidates;
  try {
    const free = JSON.parse(r.stdout);
    return Array.isArray(free) ? free : candidates;
  } catch {
    return candidates;
  }
}

// Reserve the lowest free port block for a lane and return its first port. Throws when the registry cannot be
// locked or written, or no block is left; the caller falls back to legacyPort.
export function reservePort(stateDir, { run_id, lane_id, tracker, trackerFormat }) {
  const file = portsFile(stateDir);
  fs.mkdirSync(stateDir, { recursive: true });
  return withFileLock(`${file}.lock`, () => {
    const reg = readRegistry(file);
    const now = Date.now();
    const trackerCache = new Map();
    for (const [port, e] of Object.entries(reg.ports)) if (!holds(e, now, trackerFormat, trackerCache)) delete reg.ports[port];
    let port = null;
    for (let p = PORT_BASE + PORT_STEP; port === null && p <= PORT_MAX; ) {
      const batch = [];
      for (; batch.length < PROBE_BATCH && p <= PORT_MAX; p += PORT_STEP) if (!reg.ports[p]) batch.push(p);
      if (!batch.length) break;
      const free = new Set(freePorts(batch));
      port = batch.find((x) => free.has(x)) ?? null;
    }
    if (port === null) throw new Error(`no free lane port between ${PORT_BASE + PORT_STEP} and ${PORT_MAX}`);
    reg.ports[port] = { run_id, lane_id, tracker, at: new Date(now).toISOString() };
    reg.updated_at = new Date(now).toISOString();
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(reg, null, 2) + "\n");
    fs.renameSync(tmp, file);
    return port;
  });
}
