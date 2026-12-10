// process-tree.mjs — stop a supervised process, its whole process group, any descendants that moved
// into their own process group (setsid/setpgid), and any already-orphaned (PPID=1) subprocesses
// tagged with SPEC_RALPH_PG_TAG.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";

export const PROC_TAG_ENV = "SPEC_RALPH_PG_TAG";
const TAG_RE = /^[A-Za-z0-9._-]{8,128}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sleepSync = (ms) => {
  if (ms <= 0) return;
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {}
};

export function newProcTag() {
  return `sr-${crypto.randomBytes(8).toString("hex")}`;
}

export function tagFileFor(pidfile) {
  return pidfile ? `${pidfile}.tag` : null;
}

export function writeTagFile(pidfile, tag) {
  const file = tagFileFor(pidfile);
  if (!file || !tag) return;
  try {
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${tag}\n`);
    fs.renameSync(tmp, file);
  } catch {}
}

export function readTagFile(pidfile) {
  const file = tagFileFor(pidfile);
  if (!file) return null;
  try {
    const t = fs.readFileSync(file, "utf8").trim();
    return TAG_RE.test(t) ? t : null;
  } catch {
    return null;
  }
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

export function groupAlive(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 1) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

// Parse `ps -axo pid=,ppid=,pgid=,uid=,etime=` -> [{ pid, ppid, pgid, uid, etimeSec }]. Degrades to [] if ps is unavailable.
function parseEtimeSec(raw) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(raw);
  if (!m) return null;
  const days = m[1] ? Number(m[1]) : 0;
  const hours = m[2] ? Number(m[2]) : 0;
  const mins = Number(m[3]);
  const secs = Number(m[4]);
  return ((days * 24 + hours) * 60 + mins) * 60 + secs;
}

export function listProcesses() {
  const r = spawnSync("ps", ["-axo", "pid=,ppid=,pgid=,uid=,etime="], {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, LC_ALL: "C" },
  });
  if (r.status !== 0 || r.error || !r.stdout) return [];
  const out = [];
  for (const line of r.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
    if (m) {
      out.push({
        pid: Number(m[1]),
        ppid: Number(m[2]),
        pgid: Number(m[3]),
        uid: Number(m[4]),
        etimeSec: parseEtimeSec(m[5]),
      });
    }
  }
  return out;
}

// Select PIDs from `procs` whose environment is worth reading for the tag: owned by the current user when non-root, not
// protected or already targeted, and (when startedAt is known) no older than the session that could have spawned them.
export function candidateTaggedPids(procs, { excludePids = null, protPids = null, maxAgeSec = null } = {}) {
  if (!Array.isArray(procs) || !procs.length) return [];
  const myUid = typeof process.getuid === "function" ? process.getuid() : null;
  const out = [];
  for (const p of procs) {
    if (!p || p.pid <= 1) continue;
    if (protPids?.has(p.pid) || excludePids?.has(p.pid)) continue;
    if (myUid !== null && myUid > 0 && p.uid !== undefined && p.uid !== myUid) continue;
    if (maxAgeSec !== null && p.etimeSec != null && p.etimeSec > maxAgeSec) continue;
    out.push(p.pid);
  }
  return out;
}

// Find PIDs whose environment contains SPEC_RALPH_PG_TAG=<tag>.
// On Linux reads /proc/<pid>/environ; on macOS/BSD parses `ps eww -p <candidates>` when `procs` is supplied (skipping
// `ps eww` completely when 0 candidates qualify) or `ps axxeww` when called standalone without `procs`.
export function findTaggedPids(tag, opts = null) {
  if (typeof tag !== "string" || !TAG_RE.test(tag)) return [];
  const needle = `${PROC_TAG_ENV}=${tag}`;
  const hasProcs = opts && Array.isArray(opts.procs);
  const candidates = hasProcs ? candidateTaggedPids(opts.procs, opts) : null;
  if (candidates && candidates.length === 0) return [];
  if (process.platform === "linux") {
    const pids = [];
    const list = candidates ? candidates.map(String) : (() => { try { return fs.readdirSync("/proc"); } catch { return []; } })();
    for (const name of list) {
      if (!/^\d+$/.test(name)) continue;
      const pid = Number(name);
      if (pid <= 1) continue;
      try {
        const buf = fs.readFileSync(`/proc/${name}/environ`, "utf8");
        if (buf.split("\0").includes(needle)) pids.push(pid);
      } catch {}
    }
    return pids;
  }
  const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matchRe = new RegExp(`(?:^|\\s)${esc}(?:\\s|$)`);
  const parsePsOut = (stdout, pids) => {
    for (const line of stdout.split("\n")) {
      if (!line.includes(needle) || !matchRe.test(line)) continue;
      const m = /^\s*(\d+)\s+/.exec(line);
      if (m) {
        const pid = Number(m[1]);
        if (pid > 1) pids.push(pid);
      }
    }
  };
  const pids = [];
  if (candidates) {
    const CHUNK = 200;
    for (let i = 0; i < candidates.length; i += CHUNK) {
      const r = spawnSync("ps", ["eww", "-p", candidates.slice(i, i + CHUNK).join(",")], {
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, LC_ALL: "C" },
      });
      if (r.status === 0 && !r.error && r.stdout) parsePsOut(r.stdout, pids);
    }
    return pids;
  }
  const r = spawnSync("ps", ["axxeww"], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, LC_ALL: "C" },
  });
  if (r.status !== 0 || r.error || !r.stdout) return [];
  parsePsOut(r.stdout, pids);
  return pids;
}

function buildIndex(procs) {
  const byPid = new Map();
  const childrenOf = new Map();
  const byPgid = new Map();
  for (const p of procs) {
    byPid.set(p.pid, p);
    if (!childrenOf.has(p.ppid)) childrenOf.set(p.ppid, []);
    childrenOf.get(p.ppid).push(p.pid);
    if (!byPgid.has(p.pgid)) byPgid.set(p.pgid, []);
    byPgid.get(p.pgid).push(p.pid);
  }
  return { byPid, childrenOf, byPgid };
}

function expandDescendants(seeds, childrenOf) {
  const seen = new Set();
  const queue = [];
  for (const pid of seeds) {
    if (Number.isInteger(pid) && pid > 1 && !seen.has(pid)) {
      seen.add(pid);
      queue.push(pid);
    }
  }
  while (queue.length) {
    const cur = queue.shift();
    for (const child of childrenOf.get(cur) ?? []) {
      if (child > 1 && !seen.has(child)) {
        seen.add(child);
        queue.push(child);
      }
    }
  }
  return seen;
}

function selfProtected(byPid) {
  const pids = new Set([0, 1, process.pid, process.ppid]);
  const pgids = new Set([0, 1]);
  let cur = process.pid;
  for (let i = 0; i < 64 && cur > 1; i++) {
    pids.add(cur);
    const info = byPid.get(cur);
    if (!info) break;
    if (info.pgid > 1) pgids.add(info.pgid);
    if (info.ppid === cur) break;
    cur = info.ppid;
  }
  const parentInfo = byPid.get(process.ppid);
  if (parentInfo?.pgid > 1) pgids.add(parentInfo.pgid);
  return { pids, pgids };
}

// Compute the exact PIDs and PGIDs to signal, excluding our own ancestor chain and PGIDs.
export function collectTargets({ pid = null, pgid = null, tag = null, orphanOnly = false, keepPid = null, keepPgid = null, startedAt = null } = {}) {
  const procs = listProcesses();
  const { byPid, childrenOf, byPgid } = buildIndex(procs);
  const { pids: protPids, pgids: protPgids } = selfProtected(byPid);
  const maxAgeSec = Number.isFinite(startedAt) ? Math.max(0, Math.ceil((Date.now() - startedAt) / 1000)) + 15 : null;

  if (orphanOnly) {
    if (!tag) return { pids: [], pgids: [] };
    const keepSeeds = [];
    if (Number.isInteger(keepPid) && keepPid > 1) keepSeeds.push(keepPid);
    if (Number.isInteger(keepPgid) && keepPgid > 1) {
      protPgids.add(keepPgid);
      for (const m of byPgid.get(keepPgid) ?? []) keepSeeds.push(m);
    }
    const kept = expandDescendants(keepSeeds, childrenOf);
    for (const k of kept) {
      protPids.add(k);
      const info = byPid.get(k);
      if (info?.pgid > 1) protPgids.add(info.pgid);
    }
    const tagged = findTaggedPids(tag, { procs, protPids, protPgids, maxAgeSec }).filter((p) => !protPids.has(p));
    if (!tagged.length) return { pids: [], pgids: [] };
    const targetPids = expandDescendants(tagged, childrenOf);
    const targetPgids = new Set();
    for (const p of targetPids) {
      const info = byPid.get(p);
      if (info?.pgid > 1 && !protPgids.has(info.pgid)) {
        targetPgids.add(info.pgid);
        for (const m of byPgid.get(info.pgid) ?? []) {
          if (!protPids.has(m)) targetPids.add(m);
        }
      }
    }
    for (const p of protPids) targetPids.delete(p);
    return { pids: [...targetPids], pgids: [...targetPgids] };
  }

  const seeds = [];
  if (Number.isInteger(pid) && pid > 1) seeds.push(pid);
  if (Number.isInteger(pgid) && pgid > 1) {
    for (const m of byPgid.get(pgid) ?? []) seeds.push(m);
  }
  let targetPids = expandDescendants(seeds, childrenOf);
  if (tag) {
    const tagged = findTaggedPids(tag, { procs, excludePids: targetPids, protPids, protPgids, maxAgeSec });
    if (tagged.length) {
      for (const t of tagged) seeds.push(t);
      targetPids = expandDescendants(seeds, childrenOf);
    }
  }
  const targetPgids = new Set();
  if (Number.isInteger(pgid) && pgid > 1 && !protPgids.has(pgid)) targetPgids.add(pgid);
  for (const p of targetPids) {
    const info = byPid.get(p);
    if (info?.pgid > 1 && !protPgids.has(info.pgid)) {
      targetPgids.add(info.pgid);
      // Include group peers (e.g. a SIP /bin/zsh group leader whose Homebrew php child matched tag)
      for (const m of byPgid.get(info.pgid) ?? []) {
        if (!protPids.has(m)) targetPids.add(m);
      }
    }
  }
  // Re-expand once in case group peers had additional children
  const expanded = expandDescendants(targetPids, childrenOf);
  for (const p of expanded) {
    const info = byPid.get(p);
    if (info?.pgid > 1 && !protPgids.has(info.pgid)) targetPgids.add(info.pgid);
  }
  for (const p of protPids) expanded.delete(p);
  return { pids: [...expanded], pgids: [...targetPgids] };
}

function signalTargets({ pids, pgids }, sig) {
  for (const g of pgids) {
    try { process.kill(-g, sig); } catch {}
  }
  for (const p of pids) {
    try { process.kill(p, sig); } catch {}
  }
}

function anyAlive({ pids, pgids }) {
  return pgids.some(groupAlive) || pids.some(pidAlive);
}

// Stop the process group, all descendants (including setsid/setpgid tool shells), and any tagged orphans.
export async function stopTree({ pid = null, pgid = null, tag = null, graceMs = 5000, sigkillOnly = false, startedAt = null } = {}) {
  const initial = collectTargets({ pid, pgid, tag, startedAt });
  if (!anyAlive(initial)) return;
  if (sigkillOnly) {
    signalTargets(initial, "SIGKILL");
    return;
  }
  signalTargets(initial, "SIGTERM");
  for (const end = Date.now() + graceMs; anyAlive(initial) && Date.now() < end; ) await sleep(100);
  const remaining = collectTargets({ pid, pgid, tag, startedAt });
  const merged = {
    pids: [...new Set([...initial.pids, ...remaining.pids])],
    pgids: [...new Set([...initial.pgids, ...remaining.pgids])],
  };
  if (anyAlive(merged)) signalTargets(merged, "SIGKILL");
}

// Reap only orphaned subprocesses carrying SPEC_RALPH_PG_TAG=<tag> that are no longer under keepPid/keepPgid.
// Safe to call when a keepAlive Rex session finishes its turn: the live CLI and its MCP servers stay untouched.
export async function reapTaggedOrphans(tag, { keepPid = null, keepPgid = null, graceMs = 2000 } = {}) {
  if (!tag) return;
  const initial = collectTargets({ tag, orphanOnly: true, keepPid, keepPgid });
  if (!anyAlive(initial)) return;
  signalTargets(initial, "SIGTERM");
  for (const end = Date.now() + graceMs; anyAlive(initial) && Date.now() < end; ) await sleep(100);
  const remaining = collectTargets({ tag, orphanOnly: true, keepPid, keepPgid });
  const merged = {
    pids: [...new Set([...initial.pids, ...remaining.pids])],
    pgids: [...new Set([...initial.pgids, ...remaining.pgids])],
  };
  if (anyAlive(merged)) signalTargets(merged, "SIGKILL");
}

// Synchronous variant for closeRunTabs (which is called synchronously by close_run).
export function stopTreeSync({ pid = null, pgid = null, tag = null, graceMs = 500 } = {}) {
  const initial = collectTargets({ pid, pgid, tag });
  if (!anyAlive(initial)) return;
  signalTargets(initial, "SIGTERM");
  for (const end = Date.now() + graceMs; anyAlive(initial) && Date.now() < end; ) sleepSync(50);
  const remaining = collectTargets({ pid, pgid, tag });
  const merged = {
    pids: [...new Set([...initial.pids, ...remaining.pids])],
    pgids: [...new Set([...initial.pgids, ...remaining.pgids])],
  };
  if (anyAlive(merged)) signalTargets(merged, "SIGKILL");
}
