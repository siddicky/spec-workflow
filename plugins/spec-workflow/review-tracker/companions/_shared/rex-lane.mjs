// rex-lane.mjs — run a lane's CLI as a live interactive session in a Rex block (spec-workflow inside Rex).
//
// The companion stays the launch chokepoint: when rexLaneContext() finds a usable Rex and the tracker's lane metadata
// (SPEC_LANE_META), runInRex() starts the CLI's TUI in a block of the run's tab, waits for the end of its first turn,
// and hands the answer back so the companion prints it and exits exactly as the headless path does. The session stays
// open in the block afterwards. Anything that fails before the block starts throws RexUnavailable, and the companion
// falls back to its headless path; outside Rex nothing here runs.
//
// Files (all beside the lane's output file, from the tracker's lane metadata):
//   <sidecar>               {session_id, window_id, block_id, label, cli, cli_session_id, started_at} — read by record_*
//   <work>/turn-end.ndjson  one line per turn-end hook call (rex-turn-end.mjs)
//   <work>/child.pid        "<pid> <pgid> <lstart>" of the CLI (rex-exec.mjs)
//   <work>/exit.json        the CLI's exit, once it has exited
//   <tab_dir>/tab.json      the run tab's window and its lane blocks, under <tab_dir>/lock

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REX_EXEC = path.join(HERE, "rex-exec.mjs");
export const REX_TURN_END = path.join(HERE, "rex-turn-end.mjs");
const KILL_GRACE_MS = 5000;

export class RexUnavailable extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function shq(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function rexBin(env) {
  return env.REX_BIN || "rex";
}

// one rex CLI call; {ok, out, json}. Never throws.
export function rex(env, args, { timeoutMs = 10000 } = {}) {
  const r = spawnSync(rexBin(env), args, { encoding: "utf8", env, timeout: timeoutMs });
  const out = (r.stdout || "").trim();
  let json = null;
  try { json = out ? JSON.parse(out) : null; } catch {}
  return { ok: r.status === 0 && !r.error, out, err: [(r.stderr || "").trim(), r.error?.message].filter(Boolean).join(" "), json };
}

// The lane's Rex context, or null for the headless path: lane metadata from the tracker, REVIEW_TRACKER_REX not "0",
// and a REX_SESSION the server confirms (an injected one can be stale).
export function rexLaneContext(env = process.env) {
  if (!env.SPEC_LANE_META || env.REVIEW_TRACKER_REX === "0" || !env.REX_SESSION) return null;
  let meta;
  try { meta = JSON.parse(fs.readFileSync(env.SPEC_LANE_META, "utf8")); } catch { return null; }
  if (!meta || typeof meta.sidecar !== "string" || typeof meta.tab_dir !== "string") return null;
  if (!rex(env, ["session", "inspect", env.REX_SESSION, "--json"], { timeoutMs: 5000 }).ok) return null;
  return { meta, session: env.REX_SESSION, env };
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp-${process.pid}`, text, { mode: 0o600 });
  fs.renameSync(`${file}.tmp-${process.pid}`, file);
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

// mkdir is atomic: the lanes of one run that start together take turns placing their blocks in the shared tab
async function withLock(dir, fn) {
  const lock = path.join(dir, "lock");
  fs.mkdirSync(dir, { recursive: true });
  for (const end = Date.now() + 30000; ; ) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== "EEXIST") throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 60000) fs.rmSync(lock, { recursive: true, force: true }); } catch {}
      if (Date.now() > end) throw new RexUnavailable("timed out waiting for the run tab lock");
      await sleep(150);
    }
  }
  try { return await fn(); } finally { fs.rmSync(lock, { recursive: true, force: true }); }
}

function blockAlive(ctx, id) {
  return Boolean(id) && rex(ctx.env, ["block", "inspect", id, "-s", ctx.session, "--json"], { timeoutMs: 5000 }).ok;
}
function windowAlive(ctx, id) {
  return Boolean(id) && rex(ctx.env, ["window", "inspect", id, "-s", ctx.session, "--json"], { timeoutMs: 5000 }).ok;
}

// Place the block: the run's first lane opens the tab (a new window, focus kept where it is); later lanes split it into
// two columns stacked alternately; a lane key already in the tab (a retry, the next cycle) replaces its old pane.
async function placeBlock(ctx, { label, cwd, command }) {
  const { meta } = ctx;
  return withLock(meta.tab_dir, async () => {
    const tabFile = path.join(meta.tab_dir, "tab.json");
    let tab = readJson(tabFile);
    if (!tab || !windowAlive(ctx, tab.window_id)) tab = { window_id: null, label: meta.tab, blocks: [] };
    tab.blocks = tab.blocks.filter((b) => blockAlive(ctx, b.block_id));
    const common = ["-s", ctx.session, "--focus=false", "--json", "--keep-open", "--shell=none", "--label", label, "-c", cwd, "--", ...command];
    let res, windowId = tab.window_id;
    const prev = tab.blocks.find((b) => b.key === meta.lane_key);
    if (!windowId) {
      res = rex(ctx.env, ["run", ...common]);
      if (!res.ok || !res.json?.window_id) throw new RexUnavailable(`rex run failed: ${res.err || res.out}`);
      windowId = res.json.window_id;
      if (meta.tab) rex(ctx.env, ["window", "rename", windowId, meta.tab, "-s", ctx.session]);
    } else {
      const k = tab.blocks.length;
      const anchor = prev ? prev.block_id : k === 1 ? tab.blocks[0].block_id : tab.blocks[k - 2].block_id;
      const dir = prev || k === 1 ? "right" : "below";
      res = rex(ctx.env, ["split", "-b", anchor, "--split", dir, ...common]);
      if (!res.ok) throw new RexUnavailable(`rex split failed: ${res.err || res.out}`);
    }
    const blockId = res.json?.block_ids?.[0];
    if (!blockId) throw new RexUnavailable(`rex returned no block id: ${res.out}`);
    if (prev) {
      rex(ctx.env, ["block", "close", prev.block_id, "-s", ctx.session]);
      tab.blocks = tab.blocks.map((b) => (b === prev ? { key: meta.lane_key, block_id: blockId } : b));
    } else tab.blocks.push({ key: meta.lane_key, block_id: blockId });
    tab.window_id = windowId;
    writeAtomic(tabFile, JSON.stringify(tab, null, 2) + "\n");
    return { windowId, blockId };
  });
}

// Each CLI's first-run "trust this folder?" dialog, as it reads on screen, and the keys that accept it.
export const TRUST_PROMPTS = {
  claude: { re: /Is this a project you created or one you trust/, keys: ["down", "enter"] },
  codex: { re: /Trust this folder\?/, keys: ["enter"] },
  grok: { re: /Do you trust the contents of this directory\?/, keys: ["y"] },
  muse: { re: /Do you trust this workspace\?/, keys: ["1", "enter"] },
};
const compact = (s) => String(s).replace(/\s+/g, "");

// Accept the trust dialog for the lane's own folder only: the screen must name the lane's cwd.
function answerTrust(ctx, blockId, cli, cwd, state) {
  const t = TRUST_PROMPTS[cli];
  if (!t || state.answered >= 3) return;
  const cap = rex(ctx.env, ["capture", "-b", blockId, "-s", ctx.session], { timeoutMs: 5000 });
  if (!cap.ok || !t.re.test(cap.out)) return;
  const screen = compact(cap.out);
  let real = cwd;
  try { real = fs.realpathSync(cwd); } catch {}
  if (!screen.includes(compact(cwd)) && !screen.includes(compact(real))) return;
  rex(ctx.env, ["send-key", "-b", blockId, "-s", ctx.session, ...t.keys]);
  state.answered += 1;
  process.stderr.write(`${cli}-companion: rex: accepted the ${cli} trust prompt for ${real}\n`);
}

function programState(ctx, blockId) {
  const r = rex(ctx.env, ["block", "call", "-b", blockId, "-s", ctx.session, "program_status"], { timeoutMs: 5000 });
  return r.json?.records?.[0]?.state ?? null;
}

function readEvents(file) {
  try {
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l).payload]; } catch { return []; } });
  } catch { return []; }
}

function readPid(file) {
  try {
    const [pid, pgid] = fs.readFileSync(file, "utf8").trim().split(/\s+/).map(Number);
    return pid > 0 ? { pid, pgid: pgid > 0 ? pgid : pid } : null;
  } catch { return null; }
}

async function killSession(pidFile) {
  const rec = readPid(pidFile);
  if (!rec) return;
  const sig = (s) => { try { process.kill(-rec.pgid, s); } catch { try { process.kill(rec.pid, s); } catch {} } };
  sig("SIGTERM");
  const alive = () => { try { process.kill(rec.pid, 0); return true; } catch { return false; } };
  for (const end = Date.now() + KILL_GRACE_MS; alive() && Date.now() < end; ) await sleep(100);
  if (alive()) sig("SIGKILL");
}

// runInRex: start {cmd, args} as a live session in a block and wait for its first turn to end.
//   pick(events, wait) -> answer | null    the adapter's reading of the turn-end hook payloads
//   fallback(wait)     -> answer | null    called once Rex reports the program done/idle and no hook answer came
//   keepAlive          false: stop the session after the answer (write-capable runs no supervisor will stop)
// Resolves {answer, timedOut, failure, exit, rex} — answer null on timeout or failure. Throws RexUnavailable before
// the block exists (caller falls back to headless).
// where a lane's working files go (the turn-end hook needs the events path before the CLI's argv is built)
export function laneFiles(meta) {
  const work = meta.work_dir || `${meta.sidecar.replace(/\.rex\.json$/, "")}.rex.d`;
  return { work, events: path.join(work, "turn-end.ndjson"), pidfile: path.join(work, "child.pid"), exitfile: path.join(work, "exit.json") };
}

export async function runInRex(ctx, { cli, cmd, args, env, cwd, timeoutSec, idleTimeoutSec = 0, pick, fallback, keepAlive = true, resumeHint = null, cliSessionId = null }) {
  const { meta } = ctx;
  const files = laneFiles(meta);
  const work = files.work;
  // the hook's log is left alone: the CLI's argv already names it
  for (const f of [files.pidfile, files.exitfile]) fs.rmSync(f, { force: true });
  fs.mkdirSync(work, { recursive: true });
  try { fs.writeFileSync(files.events, ""); } catch {}
  const w = { ...files, startedAt: Date.now(), cwd };
  const specFile = path.join(work, "spec.json");
  writeAtomic(specFile, JSON.stringify({ cmd, args, env, cwd, pidfile: w.pidfile, exitfile: w.exitfile, resume_hint: resumeHint }));
  const label = meta.label || `${cli} lane`;
  let placed;
  try {
    placed = await placeBlock(ctx, { label, cwd, command: [process.execPath, REX_EXEC, specFile] });
  } catch (e) {
    fs.rmSync(work, { recursive: true, force: true });
    throw e instanceof RexUnavailable ? e : new RexUnavailable(e.message);
  }
  const info = { session_id: ctx.session, window_id: placed.windowId, block_id: placed.blockId, label, tab: meta.tab ?? null, cli, cli_session_id: cliSessionId, started_at: new Date(w.startedAt).toISOString() };
  const sidecar = (patch) => { Object.assign(info, patch); try { writeAtomic(meta.sidecar, JSON.stringify(info, null, 2) + "\n"); } catch {} };
  sidecar({});
  process.stderr.write(`${cli}-companion: rex: live session in block ${placed.blockId} (${label})${meta.tab ? ` of tab "${meta.tab}"` : ""}\n`);

  let stopping = null;
  const onSig = (s) => { stopping = s; };
  const sigs = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const s of sigs) process.on(s, onSig);
  const trust = { answered: 0 };
  const deadline = w.startedAt + timeoutSec * 1000;
  let lastActive = Date.now(), lastBlockCheck = 0, doneSince = null, warnedBlocked = false, n = 0;
  const result = { answer: null, timedOut: false, failure: null, exit: null, rex: info };
  try {
    for (;;) {
      n += 1;
      const ans = pick(readEvents(w.events), w);
      if (ans) { result.answer = ans; break; }
      if (stopping) { result.failure = `stopped by ${stopping}`; result.exit = { code: null, signal: stopping }; await killSession(w.pidfile); break; }
      const ex = readJson(w.exitfile);
      if (ex) {
        // a last hook write can land just after the exit
        const late = pick(readEvents(w.events), w);
        if (late) { result.answer = late; break; }
        result.exit = ex;
        result.failure = `the ${cli} session exited (${ex.signal ?? `code ${ex.code}`}) before it answered`;
        break;
      }
      if (Date.now() > deadline) { result.timedOut = true; await killSession(w.pidfile); break; }
      if (Date.now() - w.startedAt < 60000 && n % 2 === 0) answerTrust(ctx, placed.blockId, cli, cwd, trust);
      if (n % 4 === 0) {
        const st = programState(ctx, placed.blockId);
        if (st === "working") { lastActive = Date.now(); doneSince = null; }
        if (st === "blocked" && !warnedBlocked) { warnedBlocked = true; process.stderr.write(`${cli}-companion: rex: block ${placed.blockId} reports the session is waiting for input\n`); }
        if ((st === "done" || st === "idle") && fallback) {
          doneSince ??= Date.now();
          if (Date.now() - doneSince > 3000) {
            const fb = fallback(w);
            if (fb) { result.answer = fb; break; }
          }
        }
        if (idleTimeoutSec > 0 && Date.now() - lastActive > idleTimeoutSec * 1000) {
          process.stderr.write(`${cli}-companion: rex: no activity for ${idleTimeoutSec}s — stopping the session\n`);
          result.timedOut = true;
          await killSession(w.pidfile);
          break;
        }
      }
      if (Date.now() - lastBlockCheck > 5000) {
        lastBlockCheck = Date.now();
        if (!blockAlive(ctx, placed.blockId)) {
          const late = pick(readEvents(w.events), w);
          if (late) { result.answer = late; break; }
          result.failure = `the lane's Rex block ${placed.blockId} was closed before the ${cli} session answered`;
          await killSession(w.pidfile);
          break;
        }
      }
      await sleep(500);
    }
  } finally {
    for (const s of sigs) process.removeListener(s, onSig);
  }
  if (result.answer?.sessionId) sidecar({ cli_session_id: result.answer.sessionId });
  sidecar({ finished_at: new Date().toISOString(), outcome: result.answer ? "answered" : result.timedOut ? "timed_out" : "failed" });
  if (result.answer && !keepAlive) await killSession(w.pidfile);
  return result;
}
