#!/usr/bin/env node
// How long did work sit ready and unclaimed? Reads an implement run's tracker.json (never writes) and prints the
// ready-time summary: node bin/ready-time.mjs <tracker.json | run-dir> [--json] [--now <iso>]
// An open run is measured up to now (or --now); a closed run up to its close.
import fs from "node:fs";
import path from "node:path";
import { readySummary } from "../server/ready-time.mjs";

const args = process.argv.slice(2);
const json = args.includes("--json");
const nowAt = args.indexOf("--now");
const nowArg = nowAt >= 0 ? args[nowAt + 1] : undefined;
const file = args.find((a, i) => !a.startsWith("--") && !(nowAt >= 0 && i === nowAt + 1));
if (!file || (nowAt >= 0 && !nowArg)) {
  console.error("usage: node bin/ready-time.mjs <tracker.json | run-dir> [--json] [--now <iso>]");
  process.exit(2);
}

let target = file;
try {
  if (fs.statSync(target).isDirectory()) target = path.join(target, "tracker.json");
} catch (err) {
  console.error(`ready-time: cannot read ${file}: ${err.code ?? err.message}`);
  process.exit(2);
}
let state;
try {
  state = JSON.parse(fs.readFileSync(target, "utf8"));
} catch (err) {
  console.error(`ready-time: ${target} is not readable JSON: ${err.code ?? err.message}`);
  process.exit(2);
}
if (state?.kind && state.kind !== "implement") {
  console.error(`ready-time: ${target} is a ${state.kind} run; only implement runs have ready time`);
  process.exit(2);
}

const now = nowArg ?? Date.now();
const s = readySummary(state, { now });
if (json) {
  console.log(JSON.stringify(s, null, 2));
  process.exit(0);
}

const fmt = (m) => {
  if (m >= 120) return `${(m / 60).toFixed(1)} h`;
  return `${m.toFixed(1)} min`;
};
const pct = (m) => (s.total_wall_minutes > 0 ? ` (${Math.round((100 * m) / s.total_wall_minutes)}%)` : "");
const ready = s.ready_minutes.orchestrator + s.ready_minutes.paused + s.ready_minutes.decision;
const pad = (v, n) => String(v ?? "").padEnd(n);
const rpad = (v, n) => String(v ?? "").padStart(n);
const short = (t) => (t ? t.replace(/\.\d+Z$/, "Z") : "now");

const out = [];
out.push(`run ${s.run_id ?? "?"} (${s.status ?? "?"}, ${s.source})`);
out.push(`  ${short(s.start)} -> ${short(s.end)}`);
out.push("");
out.push(`wall            ${rpad(fmt(s.total_wall_minutes), 10)}`);
out.push(`worker          ${rpad(fmt(s.worker_minutes), 10)}${pct(s.worker_minutes)}`);
out.push(`ready           ${rpad(fmt(ready), 10)}${pct(ready)}`);
out.push(`  orchestrator  ${rpad(fmt(s.ready_minutes.orchestrator), 10)}${pct(s.ready_minutes.orchestrator)}`);
out.push(`  decision      ${rpad(fmt(s.ready_minutes.decision), 10)}${pct(s.ready_minutes.decision)}`);
out.push(`  paused        ${rpad(fmt(s.ready_minutes.paused), 10)}${pct(s.ready_minutes.paused)}`);
if (s.other_minutes > 0.05) out.push(`other           ${rpad(fmt(s.other_minutes), 10)}${pct(s.other_minutes)}`);

if (s.longest.length) {
  out.push("", "longest waits", `  ${rpad("min", 8)}  ${pad("waiting_on", 12)} ${pad("ready as", 24)} ${pad("claimed by", 20)} ${pad("lane", 5)} ${pad("wave", 4)} from`);
  for (const r of s.longest)
    out.push(`  ${rpad(r.minutes.toFixed(1), 8)}  ${pad(r.waiting_on, 12)} ${pad(r.ready_kind, 24)} ${pad(r.claim_kind ?? "(open)", 20)} ${pad(r.lane, 5)} ${pad(r.wave, 4)} ${short(r.ready_at)}${r.stale ? "  [assignment never recorded]" : ""}`);
}

const kinds = Object.entries(s.by_kind).sort((a, b) => b[1].idle_minutes - a[1].idle_minutes).slice(0, 6);
if (kinds.length) {
  out.push("", "idle time by kind", `  ${pad("kind", 26)} ${rpad("count", 5)} ${rpad("idle min", 9)} ${rpad("max min", 8)}`);
  for (const [k, v] of kinds) out.push(`  ${pad(k, 26)} ${rpad(v.count, 5)} ${rpad(v.idle_minutes.toFixed(1), 9)} ${rpad(v.max_minutes.toFixed(1), 8)}`);
}

const lanes = Object.entries(s.by_lane).sort((a, b) => b[1].minutes - a[1].minutes).slice(0, 5);
if (lanes.length) {
  out.push("", "lane ready time (a lane can wait while a sibling runs; not added to the totals)");
  for (const [k, v] of lanes) out.push(`  ${pad(k, 6)} ${rpad(v.minutes.toFixed(1), 8)} min over ${v.count} wait(s), longest ${v.max_minutes.toFixed(1)}`);
}

if (s.open) out.push("", `open: ${s.open.ready_kind}${s.open.lane ? ` ${s.open.lane}` : ""}${s.open.wave !== undefined ? ` wave ${s.open.wave}` : ""} ready since ${short(s.open.since)} (${fmt(s.open.minutes)}, waiting on ${s.open.waiting_on}${s.open.idle ? "" : ", a worker is running"})`);
for (const w of s.running) out.push(`running: ${w.kind}${w.lane ? ` ${w.lane}` : ""}${w.wave !== undefined ? ` wave ${w.wave}` : ""} since ${short(w.since)}`);
if (s.unclassified.count) out.push("", `${s.unclassified.count} event(s) not recognised, e.g. ${JSON.stringify(s.unclassified.samples[0])}`);
console.log(out.join("\n"));
