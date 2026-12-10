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
import { PROC_TAG_ENV, newProcTag, readTagFile, tagFileFor, stopTree, reapTaggedOrphans } from "./process-tree.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REX_EXEC = path.join(HERE, "rex-exec.mjs");
export const REX_TURN_END = path.join(HERE, "rex-turn-end.mjs");
const KILL_GRACE_MS = 5000;

export class RexUnavailable extends Error {}
// the launch may have started a session: the lane must fail, not fall back to headless
export class RexLaunchUncertain extends Error {}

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
  const err = [(r.stderr || "").trim(), r.error?.message].filter(Boolean).join(" ");
  // gone: Rex answered that the target does not exist (exit 3 / "not found"), as opposed to a timeout or a lost connection
  return { ok: r.status === 0 && !r.error, out, err, json, gone: !r.error && r.status !== 0 && (r.status === 3 || /not found/i.test(err)) };
}

// The lane's Rex context, or null for the headless path: lane metadata from the tracker, REVIEW_TRACKER_REX not "0",
// and a Rex target the server confirms (an injected one can be stale): REX_SESSION, else the pane's REX_BLOCK (a Rex
// terminal exports only REX_BLOCK; rex resolves a block id to the session that holds it).
export function rexLaneContext(env = process.env) {
  const target = env.REX_SESSION || env.REX_BLOCK;
  if (!env.SPEC_LANE_META || env.REVIEW_TRACKER_REX === "0" || !target) return null;
  let meta;
  try { meta = JSON.parse(fs.readFileSync(env.SPEC_LANE_META, "utf8")); } catch { return null; }
  if (!meta || typeof meta.sidecar !== "string" || typeof meta.tab_dir !== "string") return null;
  const live = rex(env, ["session", "inspect", target, "--json"], { timeoutMs: 5000 });
  if (!live.ok) return null;
  const session = typeof live.json?.session_id === "string" && live.json.session_id ? live.json.session_id : target;
  return { meta, session, env };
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

// only a block Rex says does not exist is gone; a failed call (timeout, lost connection) proves nothing
function blockGone(ctx, id) {
  return !id || rex(ctx.env, ["block", "inspect", id, "-s", ctx.session, "--json"], { timeoutMs: 5000 }).gone;
}
function windowAlive(ctx, id) {
  return Boolean(id) && rex(ctx.env, ["window", "inspect", id, "-s", ctx.session, "--json"], { timeoutMs: 5000 }).ok;
}

// Place the block: the run's first lane opens the tab (a new window, focus kept where it is); later lanes split it into
// two columns stacked alternately; a lane key already in the tab (a retry, the next cycle) replaces its old pane.
async function placeBlock(ctx, { label, cwd, command, specFile, pidfile, tag, prior, priorStopped = false }) {
  const { meta } = ctx;
  const outcome = await withLock(meta.tab_dir, async () => {
    const tabFile = path.join(meta.tab_dir, "tab.json");
    let tab = readJson(tabFile);
    if (!tab || !windowAlive(ctx, tab.window_id)) tab = { window_id: null, label: meta.tab, blocks: [] };
    tab.blocks = tab.blocks.filter((b) => !blockGone(ctx, b.block_id));
    const common = ["-s", ctx.session, "--focus=false", "--json", "--keep-open", "--shell=none", "--label", label, "-c", cwd, "--", ...command];
    let res, windowId = tab.window_id;
    const prev = tab.blocks.find((b) => b.key === meta.lane_key);
    if (!windowId) {
      res = rex(ctx.env, ["run", ...common]);
      if (!res.ok || !res.json?.window_id || !res.json?.block_ids?.[0]) return { failed: { what: "rex run", res } };
      windowId = res.json.window_id;
    } else {
      const k = tab.blocks.length;
      const anchor = prev ? prev.block_id : k === 1 ? tab.blocks[0].block_id : tab.blocks[k - 2].block_id;
      const dir = prev || k === 1 ? "right" : "below";
      res = rex(ctx.env, ["split", "-b", anchor, "--split", dir, ...common]);
      if (!res.ok || !res.json?.block_ids?.[0]) return { failed: { what: "rex split", res } };
    }
    const blockId = res.json.block_ids[0];
    const renameTab = !tab.window_id && meta.tab ? meta.tab : null;
    let prevCleanup = null;
    // the block exists: nothing below may fail the launch (bookkeeping is best-effort)
    try {
      const nextEntry = { key: meta.lane_key, block_id: blockId, pidfile, tag };
      if (prev) {
        const samePidfile = Boolean(prev.pidfile && prev.pidfile === pidfile);
        const prevPid = samePidfile ? prior?.pid : (prev.pidfile ? readPid(prev.pidfile) : null);
        const prevTag = prev.tag || (samePidfile ? prior?.tag : (prev.pidfile ? readTagFile(prev.pidfile) : null));
        // If samePidfile was already stopped before placeBlock, only stop again if tab.json recorded a distinct tag
        const needStop = samePidfile && priorStopped
          ? Boolean(prevTag && prevTag !== prior?.tag)
          : Boolean(prevPid || prevTag);
        prevCleanup = {
          blockId: prev.block_id,
          stopArgs: needStop
            ? (samePidfile && priorStopped
                ? { pid: null, pgid: null, tag: prevTag }
                : { pid: prevPid?.pid ?? null, pgid: prevPid?.pgid ?? null, tag: prevTag })
            : null,
        };
        tab.blocks = tab.blocks.map((b) => (b === prev ? nextEntry : b));
      } else tab.blocks.push(nextEntry);
      tab.window_id = windowId;
      writeAtomic(tabFile, JSON.stringify(tab, null, 2) + "\n");
    } catch (e) {
      process.stderr.write(`rex-lane: tab bookkeeping failed (${e.message}); the lane runs on\n`);
    }
    return { windowId, blockId, renameTab, prevCleanup };
  });

  // A failed rex run/split may still have started the block (a reply lost to a timeout). The trampoline deletes
  // spec.json as it starts, so: spec.json gone = the session is running somewhere, never fall back to headless
  // (that would put two writers in one worktree); still there = nothing started, remove it so a late start
  // cannot run, and fall back. Done outside withLock so sibling lanes are not stalled for 2s.
  if (outcome.failed) {
    const { what, res: r } = outcome.failed;
    await sleep(2000);
    if (!fs.existsSync(specFile)) throw new RexLaunchUncertain(`${what} reported failure (${r.err || r.out || "no reply"}) but the lane's session started; its block is unknown`);
    fs.rmSync(specFile, { force: true });
    throw new RexUnavailable(`${what} failed: ${r.err || r.out}`);
  }

  // Best-effort post-placement cleanup and window rename outside the tab lock.
  try {
    if (outcome.renameTab) rex(ctx.env, ["window", "rename", outcome.windowId, outcome.renameTab, "-s", ctx.session]);
    if (outcome.prevCleanup) {
      if (outcome.prevCleanup.stopArgs) {
        await stopTree({ ...outcome.prevCleanup.stopArgs, graceMs: KILL_GRACE_MS });
      }
      rex(ctx.env, ["block", "close", outcome.prevCleanup.blockId, "-s", ctx.session]);
    }
  } catch (e) {
    process.stderr.write(`rex-lane: tab bookkeeping failed (${e.message}); the lane runs on\n`);
  }
  return { windowId: outcome.windowId, blockId: outcome.blockId };
}

// Each CLI's first-run "trust this folder?" dialog, as it reads on screen, and the keys that accept it.
// after: the text the dialog shows right after the folder path, so the path must match exactly (not as a prefix)
export const TRUST_PROMPTS = {
  claude: { re: /Is this a project you created or one you trust/, after: "Quick safety check", keys: ["down", "enter"] },
  codex: { re: /Trust this folder\?/, after: "Trust this folder?", keys: ["enter"] },
  grok: { re: /Do you trust the contents of this directory\?/, after: "Grok Build may", keys: ["y"] },
  muse: { re: /Do you trust this workspace\?/, after: "Trusting allows", keys: ["1", "enter"] },
};
const SCREEN_LINES = 60; // the dialog on screen now, not one left in scrollback
const compact = (s) => String(s).replace(/\s+/g, "");

// Accept the trust dialog once, for the lane's own folder only: the dialog on screen must name exactly the lane's cwd
// (the path immediately followed by the dialog's next words). After one answer the dialog stays in the scrollback,
// so it is never answered again.
function answerTrust(ctx, blockId, cli, state) {
  const t = TRUST_PROMPTS[cli];
  if (!t || state.skip || state.answered >= 1) return;
  const cap = rex(ctx.env, ["capture", "-b", blockId, "-s", ctx.session, "--trim"], { timeoutMs: 5000 });
  if (!cap.ok) return;
  const visible = cap.out.split("\n").slice(-SCREEN_LINES).join("\n");
  if (!t.re.test(visible)) return;
  const screen = compact(visible);
  const tail = compact(t.after);
  if (!screen.includes(state.compactCwd + tail) && !screen.includes(state.compactRealCwd + tail)) return;
  rex(ctx.env, ["send-key", "-b", blockId, "-s", ctx.session, ...t.keys]);
  state.answered += 1;
  process.stderr.write(`${cli}-companion: rex: accepted the ${cli} trust prompt for ${state.realCwd}\n`);
}

function programState(ctx, blockId) {
  const r = rex(ctx.env, ["block", "call", "-b", blockId, "-s", ctx.session, "program_status"], { timeoutMs: 5000 });
  return { state: r.json?.records?.[0]?.state ?? null, ok: r.ok, gone: r.gone };
}

// Incremental byte-offset reader for turn-end.ndjson: avoids re-reading and re-parsing the whole file every 500ms.
export function createEventReader(file) {
  let offset = 0;
  const events = [];
  return function readEvents() {
    let st;
    try { st = fs.statSync(file); } catch { return events; }
    if (st.size < offset) {
      offset = 0;
      events.length = 0;
    }
    if (st.size === offset) return events;
    const len = st.size - offset;
    const buf = Buffer.allocUnsafe(len);
    let fd;
    let bytesRead = 0;
    try {
      fd = fs.openSync(file, "r");
      while (bytesRead < len) {
        const n = fs.readSync(fd, buf, bytesRead, len - bytesRead, offset + bytesRead);
        if (n <= 0) break;
        bytesRead += n;
      }
    } catch {
      return events;
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
    }
    if (bytesRead === 0) return events;
    const slice = buf.subarray(0, bytesRead);
    const lastNl = slice.lastIndexOf(0x0a);
    let consumed = 0;
    if (lastNl >= 0) {
      consumed = lastNl + 1;
      const text = slice.subarray(0, lastNl).toString("utf8");
      for (const l of text.split("\n")) {
        if (!l) continue;
        try { events.push(JSON.parse(l).payload); } catch {}
      }
    }
    if (consumed < bytesRead) {
      const tail = slice.subarray(consumed).toString("utf8");
      try {
        events.push(JSON.parse(tail).payload);
        consumed = bytesRead;
      } catch {
        // Incomplete line mid-append; leave offset before tail so the next poll retries cleanly.
      }
    }
    offset += consumed;
    return events;
  };
}

function readPid(file) {
  try {
    const [pid, pgid] = fs.readFileSync(file, "utf8").trim().split(/\s+/).map(Number);
    return pid > 0 ? { pid, pgid: pgid > 0 ? pgid : pid } : null;
  } catch { return null; }
}

// Stop the session's whole process group, escaped setsid/setpgid descendants, and tagged orphans.
async function killSession(pidFile, tag = null) {
  const rec = readPid(pidFile);
  const resolvedTag = tag || readTagFile(pidFile);
  if (!rec && !resolvedTag) return;
  await stopTree({ pid: rec?.pid ?? null, pgid: rec?.pgid ?? null, tag: resolvedTag, graceMs: KILL_GRACE_MS });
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

export async function runInRex(ctx, { cli, cmd, args, env, cwd, timeoutSec, idleTimeoutSec = 0, pick, fallback, keepAlive = true, resumeHint = null, cliSessionId = null, trustHandled = false }) {
  const { meta } = ctx;
  const files = laneFiles(meta);
  const work = files.work;
  const w = { ...files, startedAt: Date.now(), cwd };
  const specFile = path.join(work, "spec.json");
  const label = meta.label || `${cli} lane`;
  const tag = newProcTag();
  const blockEnv = { ...(env ?? process.env), [PROC_TAG_ENV]: tag };
  const prior = { pid: readPid(files.pidfile), tag: readTagFile(files.pidfile) };
  // If this work_dir still has a live process from a previous attempt, stop it before clearing exitfile/pidfile
  // so its exit handler cannot overwrite the new attempt's exitfile.
  const priorStopped = Boolean(prior.pid || prior.tag);
  if (priorStopped) {
    await stopTree({ pid: prior.pid?.pid ?? null, pgid: prior.pid?.pgid ?? null, tag: prior.tag, graceMs: KILL_GRACE_MS });
  }
  let placed;
  try {
    // the hook's log is emptied, not removed: the CLI's argv already names it
    for (const f of [files.pidfile, tagFileFor(files.pidfile), files.exitfile]) if (f) fs.rmSync(f, { force: true });
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(files.events, "");
    writeAtomic(specFile, JSON.stringify({ cmd, args, env: blockEnv, cwd, pidfile: w.pidfile, exitfile: w.exitfile, resume_hint: resumeHint }));
    placed = await placeBlock(ctx, { label, cwd, specFile, pidfile: w.pidfile, tag, prior, priorStopped, command: [process.execPath, REX_EXEC, specFile] });
  } catch (e) {
    if (e instanceof RexLaunchUncertain) throw e;
    fs.rmSync(specFile, { force: true });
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
  let realCwd = cwd;
  try { realCwd = fs.realpathSync(cwd); } catch {}
  const trust = {
    answered: 0,
    skip: Boolean(trustHandled),
    realCwd,
    compactCwd: compact(cwd),
    compactRealCwd: compact(realCwd),
  };
  const readEvents = createEventReader(w.events);
  const deadline = w.startedAt + timeoutSec * 1000;
  let lastActive = Date.now(), lastBlockCheck = 0, doneSince = null, warnedBlocked = false, n = 0;
  const result = { answer: null, timedOut: false, failure: null, exit: null, rex: info };
  try {
    for (;;) {
      n += 1;
      const ans = pick(readEvents(), w);
      if (ans) { result.answer = ans; break; }
      if (stopping) { result.failure = `stopped by ${stopping}`; result.exit = { code: null, signal: stopping }; await killSession(w.pidfile, tag); break; }
      const ex = readJson(w.exitfile);
      if (ex && (!ex.tag || ex.tag === tag)) {
        // a last hook write can land just after the exit
        const late = pick(readEvents(), w);
        if (late) { result.answer = late; break; }
        result.exit = ex;
        result.failure = `the ${cli} session exited (${ex.signal ?? `code ${ex.code}`}) before it answered`;
        await killSession(w.pidfile, tag);
        break;
      }
      if (Date.now() > deadline) { result.timedOut = true; await killSession(w.pidfile, tag); break; }
      if (!trust.skip && trust.answered < 1 && Date.now() - w.startedAt < 60000 && n % 2 === 0) answerTrust(ctx, placed.blockId, cli, trust);
      if (n % 4 === 0) {
        const ps = programState(ctx, placed.blockId);
        const st = ps.state;
        if (ps.gone) {
          lastBlockCheck = Date.now();
          if (await sleep(1000), blockGone(ctx, placed.blockId)) {
            const late = pick(readEvents(), w);
            if (late) { result.answer = late; break; }
            result.failure = `the lane's Rex block ${placed.blockId} was closed before the ${cli} session answered`;
            await killSession(w.pidfile, tag);
            break;
          }
        } else if (ps.ok && st !== null) {
          // program_status returned a live state for this block, so no redundant blockGone CLI is needed
          lastBlockCheck = Date.now();
        }
        if (st === "working") { lastActive = Date.now(); doneSince = null; trust.skip = true; }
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
          await killSession(w.pidfile, tag);
          break;
        }
      }
      if (Date.now() - lastBlockCheck > 5000) {
        lastBlockCheck = Date.now();
        // twice in a row, a second apart: one confirmed answer can still race the pane's creation
        if (blockGone(ctx, placed.blockId) && (await sleep(1000), blockGone(ctx, placed.blockId))) {
          const late = pick(readEvents(), w);
          if (late) { result.answer = late; break; }
          result.failure = `the lane's Rex block ${placed.blockId} was closed before the ${cli} session answered`;
          await killSession(w.pidfile, tag);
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
  if (result.answer && !keepAlive) await killSession(w.pidfile, tag);
  else if (result.answer && keepAlive) {
    // Keep the live CLI (and its child MCP servers) running, but reap any detached PPID=1 tool orphans left by the turn.
    const rec = readPid(w.pidfile);
    await reapTaggedOrphans(tag, { keepPid: rec?.pid ?? null, keepPgid: rec?.pgid ?? null });
  }
  return result;
}
