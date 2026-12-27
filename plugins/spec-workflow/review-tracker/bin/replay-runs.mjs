#!/usr/bin/env node
// replay-runs — checks every recorded run on this computer against the tracker of this checkout. Recorded files are only
// read: each run is copied into a temp dir and checked there by a process of its own that may write nowhere else, start no
// program but read-only git commands, and use no network.
//
//   replay-runs.mjs [--redact] [--out <file.json>]
//     --state-dir <dir>     tracker state dir, repeatable (default ${XDG_STATE_HOME:-~/.local/state}/review-tracker)
//     --transcripts <dir>   session files with the tool calls, repeatable (default ~/.claude/projects, ~/.codex/sessions, ~/.codex/archived_sessions)
//     --no-transcripts      use the saved states only
//     --scan <dir>          also look for tracker files below this dir, repeatable (runs no index names)
//     --out <file.json>     full report (default ./replay-report.json); with --redact also <file>.redacted.json, safe to share
//     --redact              print and write the version without names, paths, prose and code
//     --tracker <dir>       replay on another checkout's review-tracker dir, to tell a new refusal from an old one
//     --run <run_id>        only this run, repeatable
//     --jobs <n>            runs checked at a time (default 2)
//
// Exit: 0 no mismatch, 1 at least one mismatch (or a run that could not be checked because the checker failed), 2 usage error.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline";
import childProcess, { spawn, spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), "..");
const list = (v) => (Array.isArray(v) ? v : []);
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (p, dir) => { const r = path.relative(dir, p); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };

// ---------- the checker process of one run ----------

// Read-only git, each as it is asked; everything else the tracker would start is answered as not installed.
const GIT_READS = new Set(["rev-parse", "rev-list", "cat-file", "show", "diff", "log", "merge-base", "ls-tree", "ls-files", "for-each-ref", "check-ignore", "show-ref", "name-rev", "diff-tree"]);
const GIT_SAFE = ["-c", "core.fsmonitor=false", "-c", "diff.external=", "-c", "core.pager=cat", "-c", "core.hooksPath=/dev/null"];
export function gitVerb(args) {
  let i = 0;
  while (i < args.length && String(args[i]).startsWith("-")) {
    if (args[i] === "-c") return null; // a setting can name a program to run
    i += args[i] === "-C" ? 2 : 1;
  }
  const verb = args[i];
  if (!GIT_READS.has(verb) || args.some((a) => /^--(?:output|ext-diff|textconv|open-files-in-pager|exec)/.test(String(a)))) return null;
  return { verb, at: i, rest: args.slice(i + 1) };
}
function guardProcesses(pins) {
  const lost = [], refused = [];
  const orig = childProcess.spawnSync;
  const none = (cmd, text) => {
    const r = { pid: 0, status: null, signal: null, stdout: text ? "" : Buffer.alloc(0), stderr: text ? "" : Buffer.alloc(0), error: Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: "ENOENT" }) };
    return { ...r, output: [null, r.stdout, r.stderr] };
  };
  const guarded = (cmd, args = [], opts = {}) => {
    if (!Array.isArray(args)) { opts = args ?? {}; args = []; }
    const text = Boolean(opts.encoding && opts.encoding !== "buffer");
    if (cmd === "/bin/sh" && args[0] === "-n") return orig(cmd, args, opts); // parses, runs nothing
    if (cmd === "/bin/sh" && args[1] === 'command -v "$1" >/dev/null 2>&1') return orig(cmd, args, opts);
    if (cmd === "git") {
      const g = gitVerb(args);
      if (g) {
        const dir = args[args.indexOf("-C") + 1];
        const pin = g.verb === "rev-parse" && g.rest.length ? pins[`${dir}\0${g.rest.at(-1).replace(/^refs\/heads\//, "").replace(/\^\{commit\}$/, "")}`] : null;
        if (pin) { const out = `${pin}\n`; return { pid: 0, status: 0, signal: null, stdout: text ? out : Buffer.from(out), stderr: text ? "" : Buffer.alloc(0), output: [] }; }
        const r = orig("git", [...GIT_SAFE, ...args], { ...opts, env: { ...(opts.env ?? process.env), GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" } });
        if (/not a git repository|cannot change to|bad object|unknown revision|invalid object name|bad revision/i.test(String(r.stderr))) lost.push(`git ${g.verb}`);
        return r;
      }
    }
    refused.push(cmd === "git" ? `git ${args.find((a) => /^[a-z]/.test(a)) ?? ""}` : path.basename(String(cmd)));
    return none(cmd, text);
  };
  const sync = (cmd, args, opts) => {
    if (!Array.isArray(args)) { opts = args; args = []; }
    const r = guarded(cmd, args, opts);
    if (r.error || r.status !== 0) throw Object.assign(r.error ?? new Error(`Command failed: ${cmd}`), { status: r.status, stdout: r.stdout, stderr: r.stderr });
    return r.stdout;
  };
  const never = (cmd) => { refused.push(path.basename(String(cmd))); throw Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: "ENOENT" }); };
  Object.assign(childProcess, { spawnSync: guarded, execFileSync: sync, execSync: never, spawn: never, exec: never, execFile: never, fork: never });
  syncBuiltinESMExports();
  const kill = process.kill.bind(process);
  process.kill = (pid, sig) => { if (sig === 0) return kill(pid, 0); throw Object.assign(new Error("kill EPERM"), { code: "EPERM" }); };
  globalThis.fetch = async () => { throw new Error("no network in a replay"); };
  return { lost, refused };
}

async function worker(jobFile) {
  const job = readJson(jobFile);
  const { dir } = job;
  const raw = readJson(job.tracker) ?? list(job.snapshots).map(readJson).filter(Boolean).map((r) => r.state).at(-1);
  // a branch is answered with the head recorded at the close, so later work in the repository does not count against the run
  const pins = {};
  if (raw?.kind === "implement") {
    if (raw.final_head) pins[`${raw.repo}\0${raw.integration_branch}`] = raw.final_head;
    for (const [id, h] of Object.entries(raw.final_heads ?? {})) { const r = raw.repos?.[id] ?? list(raw.repos).find((x) => x.id === id || x.alias === id); if (r && h) pins[`${r.path}\0${r.integration_branch}`] = h; }
  }
  const guard = guardProcesses(pins);
  const R = await import("../machine/replay.mjs");
  const load = async (f) => (fs.existsSync(path.join(ROOT, "machine", f)) ? import(pathToFileURL(path.join(ROOT, "machine", f)).href) : null);
  const [table, reviewTable, abstract, model] = [await load("table.mjs"), await load("review-table.mjs"), await load("abstract.mjs"), await load("model.mjs")];
  const index = R.tableIndex(...[table, reviewTable].filter(Boolean));
  const server = await import(pathToFileURL(path.join(job.tracker_root, "server", "review-tracker.mjs")).href);
  const schema = path.join(job.tracker_root, "server", "schema.mjs");
  const { validateArgs } = fs.existsSync(schema) ? await import(pathToFileURL(schema).href) : { validateArgs: () => [] }; // older servers checked no schema
  const { tools, ToolError, TRACKER_FORMAT = 1 } = server;
  const stateDir = process.env.REVIEW_TRACKER_STATE_DIR;
  const items = [], coverage = {}, notes = [];
  const add = (r) => { items.push(...r); };
  const attempt = async (check, fn) => {
    try { await fn(); }
    catch (err) { items.push({ check, verdict: "undecidable", code: "checker_failed", detail: `the checker itself failed, which says nothing about the run: ${err?.message}`, stack: String(err?.stack).split("\n").slice(1, 4).join(" ").trim() }); }
  };
  // a state goes where the tracker finds it, with its own file name for it and with this server's format mark where asked
  const indexFile = path.join(stateDir, "runs-index.json");
  const put = (state, stamp = false) => {
    const f = path.join(dir, "runs", state.run_id, "tracker.json");
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ ...state, tracker_file: f, ...(stamp ? { tracker_format: TRACKER_FORMAT } : {}) }));
    const ix = readJson(indexFile) ?? {};
    ix[state.run_id] = { name: state.name, mode: state.mode, base_dir: state.base_dir, state_path: f, created_at: state.created_at, status: state.status, ...(state.kind ? { kind: state.kind } : {}) };
    fs.writeFileSync(indexFile, JSON.stringify(ix));
    return f;
  };
  const companions = list(job.companions).map((p) => readJson(p)).filter(R.isTracker);
  for (const c of companions) put(c, true);
  const spill = list(job.spill).flatMap((p) => { try { return fs.readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } });
  let walk = null;
  if (raw) {
    const gate = companions.find((c) => c.run_id === raw.gate_run_id) ?? null;
    await attempt("evidence", () => add(R.auditEvidence(raw, { gate })));
    await attempt("events", () => { walk = R.walkEvents(raw, { spill, table: index }); add(walk.items); coverage.events = walk.coverage; });
    if (raw.kind === "implement" && abstract?.abstractState && model?.checkProps) await attempt("model", () => {
      const a = abstract.abstractState(raw, { gateRun: gate });
      const why = list(a?.undecidable);
      if (why.length) { add([{ check: "model", verdict: "undecidable", code: "no_abstract_state", detail: why.join("; ") }]); return; }
      const bad = list(model.checkProps(a));
      // the model reads less of a run than the evidence check: where only the model objects, that is a question, not a finding
      const known = ["mismatch", "refused"].find((v) => items.some((x) => x.check === "evidence" && x.verdict === v));
      add(bad.length ? bad.map((x) => ({ check: "model", verdict: known ?? "undecidable", code: known ? String(x.prop) : "only_the_model_objects", detail: `${x.prop}: ${x.detail}` })) : [{ check: "model", verdict: "pass", code: "properties_hold" }]);
    });
    if (list(job.snapshots).length > 1) await attempt("snapshots", () => {
      const states = job.snapshots.map(readJson).map((r) => r?.state).filter(R.isTracker).sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0));
      add(R.walkSnapshots(states, { table: index }));
      coverage.snapshots = { compared: states.length };
    });
    await attempt("live", async () => {
      add(await R.auditLive(raw, { tools, ToolError, TRACKER_FORMAT, validateArgs, write: (s) => { guard.lost.length = 0; put(s); }, lost: () => [...new Set(guard.lost)] }));
      put(raw, true); // the companions of the replay below find the recorded state again
    });
  }
  const calls = job.calls ? readJson(job.calls) : null;
  const build = (raw?.run_id ?? job.run_id).startsWith("i-");
  if (build && calls) await attempt("build_calls", () => { const r = R.judgeBuildCalls(calls.calls, { tools, validateArgs, saved: raw, walk, table: index }); add(r.items); coverage.build_calls = r.coverage; });
  if (!build) {
    const ctx = (name) => { const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true }); return { tools, ToolError, validateArgs, unlistedChanges: reviewTable?.unlistedChanges, dir: d, stateDir }; };
    const known = companions.map((c) => c.run_id);
    if (calls) await attempt("replay_from_transcript", async () => { const r = await R.replayReview({ calls: R.withBuildCalls(calls.calls, raw), writes: calls.writes, saved: raw ?? null, source: "transcript", companions: known }, ctx("transcript")); add(r.items); coverage.replay_from_transcript = r.coverage; notes.push(...r.notes); });
    if (raw) await attempt("replay_from_state", async () => { const c = R.reconstructCalls(raw, { spill }); const r = await R.replayReview({ ...c, writes: calls?.writes ?? [], saved: raw, source: "state", companions: known }, ctx("state-replay")); add(r.items); coverage.replay_from_state = r.coverage; notes.push(...r.notes); });
  }
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({
    table: Boolean(table), review_table: Boolean(reviewTable), model: Boolean(abstract && model), items, coverage, notes: [...new Set(notes)], refused_programs: [...new Set(guard.refused)],
    facts: raw ? { kind: build ? "implement" : "review", name: raw.name ?? null, version: raw.server_version ?? null, format: raw.tracker_format ?? null, status: raw.status, outcome: raw.outcome ?? null, gate: raw.gate_at_close?.gate ?? list(raw.gate_evaluations).at(-1)?.gate ?? null } : { kind: build ? "implement" : "review", version: null, format: null, status: null },
  }));
}

// ---------- discovery ----------

const walkFiles = (dir, keep, { depth = 12, skip = new Set(["node_modules", ".git"]) } = {}) => {
  const out = [];
  const go = (d, left) => {
    let rows;
    try { rows = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of rows) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && left > 0 && !skip.has(e.name)) go(p, left - 1);
      else if (e.isFile() && keep(p, e.name)) out.push(p);
    }
  };
  go(dir, depth);
  return out;
};
const TRACKER_NAME = /^tracker(?:-[ri]-?[0-9a-f-]+)?\.json$/;

async function discover(opts, R) {
  const runs = new Map(); // run_id -> {run_id, tracker, stateDir, spill, snapshots, indexed}
  const entry = (id) => { if (!runs.has(id)) runs.set(id, { run_id: id, tracker: null, stateDir: null, spill: [], snapshots: [], indexed: false }); return runs.get(id); };
  const counts = { state_dirs: 0, indexed_runs: 0, unindexed_runs: 0, saved_states: 0, missing_states: 0, snapshots: 0, transcript_files: 0, transcript_calls: 0 };
  const seenDirs = new Set(), take = (file) => {
    const s = readJson(file);
    if (!R.isTracker(s)) return;
    const e = entry(s.run_id);
    if (!e.tracker || (readJson(e.tracker)?.revision ?? 0) < (s.revision ?? 0)) e.tracker = file;
  };
  const lookIn = (dir) => {
    if (seenDirs.has(dir)) return;
    seenDirs.add(dir);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const n of names) if (/^tracker.*\.json$/.test(n)) take(path.join(dir, n));
  };
  for (const sd of opts.stateDirs) {
    if (!fs.existsSync(sd)) continue;
    counts.state_dirs++;
    for (const f of fs.readdirSync(sd).filter((n) => n === "runs-index.json" || n.startsWith("runs-index.json.corrupt"))) {
      for (const [id, x] of Object.entries(readJson(path.join(sd, f)) ?? {})) {
        if (!/^[ri]-/.test(id) || !x || typeof x !== "object") continue;
        const e = entry(id);
        e.indexed = true;
        e.stateDir ??= sd;
        if (typeof x.state_path === "string") { if (fs.existsSync(x.state_path)) take(x.state_path); lookIn(path.dirname(x.state_path)); }
      }
    }
    for (const f of walkFiles(path.join(sd, "experiments"), (p, n) => n.endsWith(".json") && /\/runs\/[ri]-[0-9a-f-]+\/[^/]+\.json$/.test(p))) {
      const e = entry(path.basename(path.dirname(f)));
      e.stateDir ??= sd;
      e.snapshots.push(f);
      counts.snapshots++;
    }
  }
  for (const d of opts.scan) for (const f of walkFiles(d, (p, n) => TRACKER_NAME.test(n))) lookIn(path.dirname(f));
  for (const e of runs.values()) {
    e.snapshots.sort((a, b) => Number(/^(\d+)/.exec(path.basename(a))?.[1] ?? 0) - Number(/^(\d+)/.exec(path.basename(b))?.[1] ?? 0));
    if (e.tracker) { const s = path.join(path.dirname(e.tracker), "tracker-events-spill.jsonl"); if (fs.existsSync(s)) e.spill.push(s); }
  }
  // session files
  const calls = [], writes = [];
  for (const dir of opts.transcripts) for (const f of walkFiles(dir, (p, n) => n.endsWith(".jsonl"))) {
    counts.transcript_files++;
    const r = R.transcriptReader();
    try { for await (const line of readline.createInterface({ input: fs.createReadStream(f, "utf8"), crlfDelay: Infinity })) r.feed(line); } catch { counts.unreadable_transcripts = (counts.unreadable_transcripts ?? 0) + 1; continue; }
    const got = r.done();
    for (const c of got.calls) if (c.result?.cut) { // a long result was moved to a file of its own
      const text = c.result.file ? (() => { try { return fs.readFileSync(c.result.file, "utf8"); } catch { return null; } })() : null;
      if (text !== null) { c.result.text = text; try { c.result.value = JSON.parse(text); } catch {} }
    }
    calls.push(...got.calls);
    writes.push(...got.writes);
  }
  const grouped = R.groupCalls(calls);
  counts.transcript_calls = [...grouped.runs.values()].reduce((n, x) => n + x.length, 0) + grouped.loose.length;
  for (const [id] of grouped.runs) if (/^[ri]-[0-9a-f-]{8,}$/.test(id)) entry(id); // a run whose state is gone still has calls
  for (const e of runs.values()) { counts[e.indexed ? "indexed_runs" : "unindexed_runs"]++; counts[e.tracker || e.snapshots.length ? "saved_states" : "missing_states"]++; }
  writes.sort((a, b) => String(a.ts ?? "").localeCompare(String(b.ts ?? "")));
  return { runs, calls: grouped, writes, counts };
}

// ---------- report ----------

const CHECKS = {
  opens: "opens in the tracker as saved", evidence: "OPEN gates and done tasks have their evidence", events: "event log follows the transition table",
  snapshots: "saved snapshots follow the transition table", model: "model properties hold on the state", hints: "status and next steps compute",
  still_complete: "completed run is still complete", can_go_on: "run that did not complete has a next step", replay_from_transcript: "recorded review calls run again",
  replay_from_state: "review calls rebuilt from the saved state run again", build_calls: "recorded build calls, on paper only",
};
const sum = (runs, check, key) => runs.reduce((n, r) => n + (r.coverage?.[check]?.[key] ?? 0), 0);

export function renderReport(rep, { limit = 6 } = {}) {
  const L = [];
  const { runs, sources: c } = rep;
  const worst = (r, k, V) => V.find((v) => r.items.some((x) => x.check === k && x.verdict === v));
  const V = ["mismatch", "refused", "undecidable", "pass"];
  const with_ = (code) => runs.filter((r) => r.items.some((x) => x.code === code)).length;
  L.push(`Recorded runs: ${runs.length} (${c.indexed_runs ?? 0} in the index, ${c.unindexed_runs ?? 0} found elsewhere); ${c.saved_states ?? 0} with a saved state, ${c.missing_states ?? 0} without.`);
  L.push(`Session files read: ${c.transcript_files ?? 0}, holding ${c.transcript_calls ?? 0} tracker calls${rep.unmatched?.calls ? ` (${rep.unmatched.calls} name no run)` : ""}.`, "");
  L.push("How much was really checked");
  const t = "replay_from_transcript", s = "replay_from_state", b = "build_calls";
  L.push(`  Run again on the real tracker: ${sum(runs, t, "run")} of ${sum(runs, t, "calls")} recorded review calls (${sum(runs, t, "stand_in_inputs")} with stand-in files), and ${sum(runs, s, "run")} of ${sum(runs, s, "calls")} calls rebuilt from saved states (${sum(runs, s, "stand_in_inputs")} with stand-in files).`);
  L.push(`  Compared on paper, not run: ${sum(runs, b, "matched_to_log")} of ${sum(runs, b, "calls")} recorded build calls. Their git, worker and container evidence was not checked.`);
  L.push(`  Logged transitions compared with the table: ${sum(runs, "events", "transitions")} (${sum(runs, "events", "through_unlogged_steps")} pass through a step the log has no line for).${rep.checkout.review_table ? "" : " Review runs have no table in this checkout."}`);
  const undecided = runs.flatMap((r) => r.items).filter((x) => x.verdict === "undecidable").length;
  L.push(`  Left undecided: ${undecided} item(s). They count as unchecked, not as passed.`, "");
  L.push("Answers");
  const done = runs.filter((r) => r.items.some((x) => x.check === "still_complete"));
  const stuck = runs.filter((r) => r.items.some((x) => /_is_stuck$/.test(x.code)));
  L.push(`  Completed runs that become stuck: ${with_("completed_run_is_stuck")} of ${done.length} (${with_("complete_under_new_rules") + with_("complete_as_of_its_close")} still complete${with_("complete_as_of_its_close") ? `, ${with_("complete_as_of_its_close")} of them as of their close: the tools or approvals on this computer have changed since or could not be compared` : ""}, ${with_("not_complete_under_new_rules")} would need more steps, ${done.filter((r) => worst(r, "still_complete", V) === "undecidable").length} undecidable${with_("world_moved") ? `, ${with_("world_moved")} of these because a repository or commit is no longer here` : ""}). Runs without a next step in all: ${stuck.length}.`);
  const refused = sum(runs, t, "refused_new") + sum(runs, b, "refused_new");
  L.push(`  Recorded calls accepted then and refused now: ${refused}, each with its reason in the report. Rebuilt calls refused now: ${sum(runs, s, "refused_new")}.`);
  if (with_("state_format")) L.push(`  ${with_("state_format")} run(s) cannot be opened as saved: another version wrote their files and the tracker reads only its own format. All other checks of them ran on a copy carrying the current format mark.`);
  L.push("", "Runs per check                                         mismatch  refused  undecided  pass");
  for (const [k, label] of Object.entries(CHECKS)) {
    const n = Object.fromEntries(V.map((v) => [v, runs.filter((r) => worst(r, k, V) === v).length]));
    if (V.some((v) => n[v])) L.push(`  ${label.padEnd(52)} ${String(n.mismatch).padStart(8)} ${String(n.refused).padStart(8)} ${String(n.undecidable).padStart(10)} ${String(n.pass).padStart(5)}`);
  }
  L.push("", "Runs");
  for (const r of runs) L.push(`  ${String(r.verdict).padEnd(11)} ${r.run_id ?? r.run}  ${r.kind} ${r.version ?? "no version"} ${r.outcome ?? r.gate ?? r.status ?? "no saved state"}`);
  for (const v of ["mismatch", "refused", "undecidable"]) {
    const by = new Map();
    for (const r of runs) for (const x of r.items) if (x.verdict === v) { const k = `${x.check}: ${x.code}`; if (!by.has(k)) by.set(k, []); by.get(k).push([r.run_id ?? r.run, x]); }
    if (!by.size) continue;
    L.push("", { mismatch: "Mismatches", refused: "Refused by the new tracker, with the reason", undecidable: "Undecided, with the reason" }[v]);
    for (const [k, rows] of [...by].sort((a, b2) => b2[1].length - a[1].length)) {
      L.push(`  ${k} (${rows.length})`);
      for (const [id, x] of rows.slice(0, v === "mismatch" ? 50 : limit === Infinity ? rows.length : 2)) L.push(`    ${id}${x.tool ? ` ${x.tool}` : ""}${x.call !== undefined ? ` #${x.call}` : ""}${x.detail ? `: ${String(x.detail).replace(/\s+/g, " ").slice(0, 260)}` : ""}`);
    }
  }
  L.push("", rep.sandbox.write_barrier ? "The checks ran in processes that could write only to a temp dir." : "This node version has no permission flag: the checks wrote to a temp dir by design, without a barrier around them.");
  L.push(rep.sandbox.originals_changed ? `WARNING: ${rep.sandbox.originals_changed} recorded file(s) changed during the check. Another tracker may be running.` : `Recorded files: ${rep.sandbox.originals} hashed before and after, none changed.`);
  return L.join("\n");
}

// ---------- main ----------

function parseArgs(argv) {
  const o = { stateDirs: [], transcripts: [], scan: [], runs: [], tracker: null, out: null, redact: false, noTranscripts: false, jobs: 2 };
  const many = { "--state-dir": "stateDirs", "--transcripts": "transcripts", "--scan": "scan", "--run": "runs" };
  const bad = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => { if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) { bad.push(`${a} needs a value`); return ""; } return argv[++i]; };
    if (many[a]) o[many[a]].push(value());
    else if (a === "--out") o.out = value();
    else if (a === "--tracker") o.tracker = path.resolve(value());
    else if (a === "--jobs") { o.jobs = Number(value()); if (!Number.isInteger(o.jobs) || o.jobs < 1) bad.push("--jobs needs a whole number above 0"); }
    else if (a === "--redact") o.redact = true;
    else if (a === "--no-transcripts") o.noTranscripts = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else bad.push(`unknown argument ${a}`);
  }
  const home = os.homedir();
  if (!o.stateDirs.length) o.stateDirs = [path.join(process.env.XDG_STATE_HOME || path.join(home, ".local", "state"), "review-tracker"), ...(process.env.REVIEW_TRACKER_STATE_DIR ? [process.env.REVIEW_TRACKER_STATE_DIR] : [])];
  else for (const d of o.stateDirs) if (d && !fs.existsSync(d)) bad.push(`no such dir: ${d}`);
  for (const d of [...o.transcripts, ...o.scan]) if (d && !fs.existsSync(d)) bad.push(`no such dir: ${d}`);
  o.tracker ??= ROOT;
  if (!fs.existsSync(path.join(o.tracker, "server", "review-tracker.mjs"))) bad.push(`${o.tracker} is not a review-tracker dir`);
  if (o.noTranscripts) o.transcripts = [];
  else if (!o.transcripts.length) o.transcripts = [path.join(home, ".claude", "projects"), path.join(home, ".codex", "sessions"), path.join(home, ".codex", "archived_sessions")].filter((d) => fs.existsSync(d));
  for (const k of ["stateDirs", "transcripts", "scan"]) o[k] = [...new Set(o[k].map(real))];
  o.out = path.resolve(o.out ?? "replay-report.json");
  if ([...o.stateDirs, ...o.transcripts].some((d) => inside(path.join(real(path.dirname(o.out)), path.basename(o.out)), d))) bad.push("--out is inside a dir of recorded files: name a file elsewhere");
  for (const f of [o.out, redactedName(o.out)]) if (fs.existsSync(f) && readJson(f)?.tool !== "replay-runs") bad.push(`${f} exists and is not a report of this command: name another --out`);
  return { o, bad };
}
const redactedName = (f) => f.replace(/(\.json)?$/, ".redacted.json");
const hashOf = (f) => { try { return crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex"); } catch { return null; } };

function runWorker(job, barrier) {
  const env = { PATH: process.env.PATH, HOME: path.join(job.dir, "home"), TMPDIR: job.dir, LANG: "C", REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_NO_FSYNC: "1", REVIEW_TRACKER_NO_PORT_PROBE: "1", REVIEW_TRACKER_STATE_DIR: path.join(job.dir, "state"), REVIEW_TRACKER_COMPANION_ROOT: path.join(job.tracker_root, "companions"), SPEC_ROUTING: "off" };
  return new Promise((done) => {
    const p = spawn(process.execPath, ["--no-warnings", ...barrier(job.dir), SELF, "--worker", path.join(job.dir, "job.json")], { env, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
    const t = setTimeout(() => p.kill("SIGKILL"), 180000);
    p.on("error", (e) => { err += e.message; });
    p.on("close", (code) => { clearTimeout(t); done(readJson(path.join(job.dir, "result.json")) ?? { failed: `the checker process ended with ${code ?? "a timeout"}: ${err.trim().split("\n").slice(-3).join(" ")}` }); });
  });
}

async function main(argv) {
  const { o, bad } = parseArgs(argv);
  if (o.help) { console.log(fs.readFileSync(SELF, "utf8").split("\n").slice(1, 17).map((l) => l.replace(/^\/\/ ?/, "")).join("\n")); return 0; }
  if (bad.length) { console.error(bad.join("\n")); return 2; }
  const R = await import("../machine/replay.mjs");
  const say = (t) => { if (process.stderr.isTTY) process.stderr.write(`\r\x1b[K${t}`); };
  say("reading states and session files...");
  const found = await discover(o, R);
  const all = [...found.runs.values()].filter((e) => !o.runs.length || o.runs.includes(e.run_id));
  if (!all.length) { say(""); console.error(`no recorded runs found in ${[...o.stateDirs, ...o.scan].join(", ")}${o.runs.length ? " with that id" : ""}: pass --state-dir or --scan`); return 2; }
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "replay-runs-")));
  try {
    const flag = ["--permission", "--experimental-permission"].find((f) => process.allowedNodeEnvironmentFlags.has(f));
    const barrier = (dir) => (flag ? [flag, "--allow-fs-read=*", `--allow-fs-write=${dir}${path.sep}*`, "--allow-child-process"] : []);
    const originals = new Map();
    for (const e of all) for (const f of [e.tracker, ...e.spill, ...e.snapshots]) if (f) originals.set(f, hashOf(f));
    for (const d of o.stateDirs) { const f = path.join(d, "runs-index.json"); if (fs.existsSync(f)) originals.set(f, hashOf(f)); }
    const trackerOf = (id) => found.runs.get(id)?.tracker ?? null;
    const results = new Array(all.length);
    let next = 0, finished = 0, checkout = {};
    const one = async (i) => {
      const e = all[i];
      const dir = path.join(top, String(i));
      for (const d of ["", "home", "state"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
      const saved = e.tracker ? readJson(e.tracker) : null;
      const calls = found.calls.runs.get(e.run_id);
      const companions = [saved?.gate_run_id, saved?.gate_for, saved?.carried_from, ...list(calls).filter((c) => c.tool === "create_run").map((c) => c.args.carry_from)].filter((x) => typeof x === "string").map(trackerOf).filter(Boolean);
      const job = { dir, tracker_root: o.tracker, run_id: e.run_id, tracker: e.tracker, snapshots: e.snapshots, spill: e.spill, companions: [...new Set(companions)] };
      if (calls) {
        const text = JSON.stringify(calls.map((c) => c.args));
        job.calls = path.join(dir, "calls.json");
        fs.writeFileSync(job.calls, JSON.stringify({ calls, writes: found.writes.filter((w) => text.includes(JSON.stringify(path.basename(w.path)).slice(1, -1))) }));
      }
      // the container receipts the state names, and the approvals of the recipes they were made with
      for (const rel of [...[e.run_id, saved?.gate_run_id, saved?.gate_for].filter(Boolean).map((id) => path.join("orbstack", id)), "environments"]) {
        const from = e.stateDir ? path.join(e.stateDir, rel) : null;
        if (from && fs.existsSync(from)) for (const f of walkFiles(from, (p, n) => n.endsWith(".json"))) { const to = path.join(dir, "state", rel, path.relative(from, f)); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(f, to); }
      }
      fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify(job));
      const r = await runWorker(job, barrier);
      const plain = (x) => (x.detail ? { ...x, detail: x.detail.split(`${dir}${path.sep}`).join("<copy>/") } : x);
      const items = r.failed ? [{ check: "checker", verdict: "undecidable", code: "checker_failed", detail: r.failed }] : r.items.map(plain);
      if (!e.tracker && !e.snapshots.length) items.push({ check: "evidence", verdict: "undecidable", code: "state_file_gone", detail: "the index or a session names this run, and its saved state is not there" });
      if (!r.failed) checkout = { table: r.table, review_table: r.review_table, model: r.model };
      results[i] = { run_id: e.run_id, path: e.tracker, ...(r.facts ?? { kind: e.run_id.startsWith("i-") ? "implement" : "review" }), verdict: R.verdictOf(items), checker_failed: items.some((x) => x.code === "checker_failed"), items, coverage: r.coverage ?? {}, notes: r.notes ?? [] };
      fs.rmSync(dir, { recursive: true, force: true });
      say(`checked ${++finished} of ${all.length} runs`);
    };
    await Promise.all(Array.from({ length: Math.min(o.jobs, all.length) }, async () => { while (next < all.length) await one(next++); }));
    say("");
    const rev = spawnSync("git", ["-C", o.tracker, "rev-parse", "HEAD"], { encoding: "utf8" });
    const report = {
      tool: "replay-runs", checkout: { revision: rev.status === 0 ? rev.stdout.trim() : null, ...checkout }, sources: { ...found.counts, state_dir_paths: o.stateDirs, transcript_paths: o.transcripts },
      totals: Object.fromEntries(R.VERDICTS.map((v) => [v, results.filter((r) => r.verdict === v).length])), unmatched: { calls: found.calls.loose.length },
      sandbox: { write_barrier: Boolean(flag), originals: originals.size, originals_changed: [...originals].filter(([f, h]) => hashOf(f) !== h).length },
      runs: results.sort((a, b) => R.VERDICTS.indexOf(a.verdict) - R.VERDICTS.indexOf(b.verdict) || a.run_id.localeCompare(b.run_id)),
    };
    fs.writeFileSync(o.out, `${JSON.stringify(report, null, 1)}\n`);
    let shown = report;
    if (o.redact) {
      const sources = [path.join(ROOT, "server"), path.join(ROOT, "machine")].flatMap((d) => walkFiles(d, (p, n) => n.endsWith(".mjs"), { depth: 0 })).concat(SELF).map((f) => fs.readFileSync(f, "utf8"));
      shown = { tool: "replay-runs", ...R.redactReport(report, R.messagePieces(sources)) };
      fs.writeFileSync(redactedName(o.out), `${JSON.stringify(shown, null, 1)}\n`);
    }
    console.log(renderReport(shown));
    console.log(`\nFull report, with names and paths: ${o.out}`);
    if (o.redact) console.log(`Safe to share: ${redactedName(o.out)}`);
    return report.totals.mismatch || results.some((r) => r.checker_failed) ? 1 : 0;
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
}

if (process.argv[1] && real(process.argv[1]) === real(SELF)) {
  if (process.argv[2] === "--worker") { await worker(process.argv[3]); process.exit(0); }
  process.exitCode = await main(process.argv.slice(2));
}
