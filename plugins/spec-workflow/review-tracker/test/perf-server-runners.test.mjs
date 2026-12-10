// Perf pins for the server and runner changes: each test holds behavior that must stay identical while the work got cheaper.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { sweep } from "../server/ready-time.mjs";
import { candidateTaggedPids, findTaggedPids, listProcesses, newProcTag, PROC_TAG_ENV } from "../companions/_shared/process-tree.mjs";
import { encoreAppKey } from "../bin/wave-merge.mjs";

// ---- ready-time: the event sweep charges every interval exactly as the old pairwise sweep did
const PRIORITY = { orchestrator: 0, decision: 1, paused: 2 };
function sweepReference(rows, spans, start, end) {
  const clamp = (x) => Math.min(Math.max(x, start), end);
  const pts = new Set([start, end]);
  for (const r of rows) {
    pts.add(clamp(r.readyMs));
    pts.add(clamp(r.claimedMs ?? end));
  }
  for (const s of spans) {
    pts.add(clamp(s.start));
    pts.add(clamp(s.end));
  }
  const xs = [...pts].sort((a, b) => a - b);
  const total = { worker: 0, orchestrator: 0, decision: 0, paused: 0, other: 0 };
  for (const r of rows) r.idleMs = 0;
  for (let k = 0; k < xs.length - 1; k++) {
    const a = xs[k];
    const b = xs[k + 1];
    if (b <= a) continue;
    if (spans.some((s) => s.start <= a && b <= s.end)) {
      total.worker += b - a;
      continue;
    }
    let owner = null;
    for (const r of rows) {
      if (!(r.readyMs <= a && b <= (r.claimedMs ?? end))) continue;
      if (!owner || PRIORITY[r.waiting_on] < PRIORITY[owner.waiting_on] || (PRIORITY[r.waiting_on] === PRIORITY[owner.waiting_on] && r.readyMs < owner.readyMs)) owner = r;
    }
    if (owner) {
      owner.idleMs += b - a;
      total[owner.waiting_on] += b - a;
    } else total.other += b - a;
  }
  return total;
}

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

test("sweep charges worker, owner and other time exactly as the pairwise sweep it replaced", () => {
  const kinds = Object.keys(PRIORITY);
  for (let seed = 1; seed <= 400; seed++) {
    const r = rng(seed);
    const start = Math.floor(r() * 50);
    const end = start + 1 + Math.floor(r() * 400);
    const at = () => Math.floor(r() * (end + 60)) - 30; // some points fall outside [start, end]
    const rows = Array.from({ length: Math.floor(r() * 12) }, () => {
      const readyMs = at();
      const claimed = r() < 0.25 ? null : readyMs + Math.floor(r() * 150);
      return { readyMs, claimedMs: claimed, waiting_on: kinds[Math.floor(r() * kinds.length)] };
    });
    // ties on readyMs and priority exercise the owner tie-break
    if (rows.length > 2 && r() < 0.5) rows[1] = { ...rows[1], readyMs: rows[0].readyMs, waiting_on: rows[0].waiting_on };
    const spans = Array.from({ length: Math.floor(r() * 5) }, () => {
      const s = at();
      return { start: s, end: s + Math.floor(r() * 80) };
    });
    const a = rows.map((x) => ({ ...x }));
    const b = rows.map((x) => ({ ...x }));
    assert.deepEqual(sweep(a, spans, start, end), sweepReference(b, spans, start, end), `seed ${seed} totals`);
    assert.deepEqual(a.map((x) => x.idleMs), b.map((x) => x.idleMs), `seed ${seed} per-row idle`);
  }
});

// ---- process-tree: the tag scan reads only processes that could carry the tag
test("candidateTaggedPids drops protected, already targeted, foreign-uid and too-old processes, and keeps protected-group members", () => {
  const me = typeof process.getuid === "function" ? process.getuid() : 0;
  const other = me + 1;
  const procs = [
    { pid: 1, ppid: 0, pgid: 1, uid: 0, etimeSec: 9999 },
    { pid: 100, ppid: 1, pgid: 100, uid: me, etimeSec: 5 }, // orphan: kept
    { pid: 101, ppid: 50, pgid: 50, uid: me, etimeSec: 5 }, // in a protected group, not itself protected: kept
    { pid: 102, ppid: 50, pgid: 50, uid: me, etimeSec: 5 }, // protected pid
    { pid: 103, ppid: 60, pgid: 60, uid: me, etimeSec: 5 }, // already targeted
    { pid: 104, ppid: 70, pgid: 70, uid: other, etimeSec: 5 }, // another user's
    { pid: 105, ppid: 70, pgid: 70, uid: me, etimeSec: 500 }, // older than the session
    { pid: 106, ppid: 70, pgid: 70, uid: me, etimeSec: null }, // unknown age: kept
  ];
  const got = candidateTaggedPids(procs, { protPids: new Set([102]), excludePids: new Set([103]), maxAgeSec: 60 });
  const expected = me > 0 ? [100, 101, 106] : [100, 101, 104, 106];
  assert.deepEqual(got, expected);
  assert.deepEqual(candidateTaggedPids(procs, {}).includes(105), true, "no startedAt: age does not filter");
  assert.deepEqual(candidateTaggedPids([], {}), []);
});

test("findTaggedPids with a process list finds a live tagged child, and finds nothing when no process qualifies", async (t) => {
  const tag = newProcTag();
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { env: { ...process.env, [PROC_TAG_ENV]: tag }, stdio: "ignore" });
  t.after(() => { try { child.kill("SIGKILL"); } catch {} });
  await new Promise((r) => setTimeout(r, 300));
  const procs = listProcesses();
  assert.ok(procs.some((p) => p.pid === child.pid && Number.isFinite(p.etimeSec)), "ps reports the child with its age");
  assert.deepEqual(findTaggedPids(tag, { procs, maxAgeSec: 60 }), [child.pid]);
  assert.deepEqual(findTaggedPids(tag, { procs, excludePids: new Set([child.pid]) }), [], "an already targeted child is not scanned");
  assert.deepEqual(findTaggedPids(tag), [child.pid], "the standalone full scan agrees");
});

// ---- wave-merge: only a lone static check leaves the Encore app's serial key
test("encoreAppKey keeps every command that may start Encore serial and frees only a lone static check", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "perf-encore-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "encore.app"), "{}");
  const key = path.resolve(dir);
  for (const cmd of ["CI=true encore test a.test.ts", "npm test", "npx vitest run x", "node scripts/test-lanes.ts", "tsc --noEmit && encore test", "npx tsc --noEmit; npm test", "eslint . | tee $(mktemp)"])
    assert.equal(encoreAppKey(dir, cmd), key, cmd);
  for (const cmd of ["tsc --noEmit", "npx tsc -p tsconfig.json --noEmit", "eslint src --max-warnings 0", "npx prettier --check ."])
    assert.equal(encoreAppKey(dir, cmd), null, cmd);
  assert.equal(encoreAppKey(dir), key, "no command given: the directory alone decides");
  const cache = new Map();
  assert.equal(encoreAppKey(dir, "npm test", cache), key);
  fs.rmSync(path.join(dir, "encore.app"));
  assert.equal(encoreAppKey(dir, "npm test", cache), key, "the cache answers within one merge");
  assert.equal(encoreAppKey(dir, "npm test"), null);
});
