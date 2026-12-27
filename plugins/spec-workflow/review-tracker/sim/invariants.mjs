// What must hold after every call, judged from the state file, git and the stand-ins' own knowledge, without calling the tracker's
// code: its functions are what is under test.
import fs from "node:fs";
import path from "node:path";
import { gitOk } from "./world.mjs";

const byId = (rows) => new Map((rows ?? []).map((r) => [r.id, r]));
const MUST = new Set(["CRITICAL", "MAJOR"]);

export function gateRunOf(w, s) {
  if (!s?.gate_run_id) return null;
  try {
    const index = JSON.parse(fs.readFileSync(path.join(w.stateDir, "runs-index.json"), "utf8"));
    const row = index[s.gate_run_id];
    return JSON.parse(fs.readFileSync(row.state_path, "utf8"));
  } catch { return null; }
}

// -> [what is broken]
export function checkInvariants(w, before, s, { tool, ok }) {
  const bad = [];
  if (!s) return ["the tracker's state file cannot be read"];
  // P3: closed is final
  if (before?.status === "closed" && JSON.stringify(core(before)) !== JSON.stringify(core(s))) bad.push(`P3: ${tool} changed a closed run`);
  // a refused call changes no status
  if (!ok && before && tool !== "impl_status" && JSON.stringify(statuses(before)) !== JSON.stringify(statuses(s))) bad.push(`a refused ${tool} changed a status`);
  if (before && s.wave < before.wave) bad.push("the wave number went back");
  if (s.wave > s.wave_cap) bad.push(`wave ${s.wave} is past the cap ${s.wave_cap}`);
  const was = byId(before?.tasks);
  const lanes = s.lanes ?? [];
  for (const t of s.tasks) {
    if (t.status === "done" && was.get(t.id)?.status !== "done") {
      const lane = lanes.filter((l) => l.task_id === t.id && l.status === "done").at(-1);
      const why = doneWhy(t, lane);
      if (why) bad.push(`P2: ${t.id} is done ${why}`);
    }
    if (t.status === "skipped" && was.get(t.id)?.status !== "skipped" && !t.resolution?.kind) bad.push(`P2: ${t.id} is skipped with no recorded resolution`);
  }
  // P2: a merged lane is on the integration branch
  const wasLane = byId(before?.lanes);
  for (const l of lanes) {
    if (l.merged === true && wasLane.get(l.id)?.merged !== true) {
      const repo = s.layout >= 3 ? s.repos[l.repo]?.path : s.repo;
      const branch = s.layout >= 3 ? s.repos[l.repo]?.integration_branch : s.integration_branch;
      if (l.last_head_sha && gitOk(repo, "merge-base", "--is-ancestor", l.last_head_sha, branch) === null) bad.push(`P2: ${l.id} is recorded as merged but its head is not on ${branch}`);
    }
  }
  // P2: an OPEN gate has its evidence
  const wave = s.waves?.at(-1);
  const wasWave = before?.waves?.find((x) => x.n === wave?.n);
  if (wave?.gate?.status === "OPEN" && wasWave?.gate?.status !== "OPEN") bad.push(...openGate(w, s, wave));
  // the end
  if (s.status === "closed" && before?.status !== "closed" && s.outcome === "complete") {
    if (s.waves.at(-1)?.gate?.status !== "OPEN") bad.push("P2: complete with a gate that is not OPEN");
    if (s.tasks.some((t) => !["done", "skipped"].includes(t.status))) bad.push("P2: complete with an open task");
    for (const x of w.truth()) bad.push(`truth: complete, but ${x}`);
  }
  return bad;
}
// why a done task has no evidence, or null
function doneWhy(t, lane) {
  if (t.resolution?.kind) return null; // a ruling, on record with its reason
  if (!lane) return "with no done lane and no resolution";
  if (lane.accepted) return null;
  const a = lane.attest;
  if (!a) return "with no attestation";
  if (a.snapshot !== lane.last_head_sha) return `on an attestation of ${String(a.snapshot).slice(0, 8)}, not of its head ${String(lane.last_head_sha).slice(0, 8)}`;
  const run = (lane.history ?? []).filter((h) => Number.isInteger(h.iter) && h.attest === undefined && h.attest_unrecorded === undefined).at(-1);
  if (!run || run.head_sha !== lane.last_head_sha) return "with no recorded iteration on its head";
  if (run.all_passed !== true) return "though its last iteration failed a check";
  if (a.stance === "FIXED") return a.plan && a.plan.verdict !== "FOLLOWS" && !(t.accepted_deviations ?? []).length ? `though the attester said ${a.plan.verdict}` : null;
  if (a.accepted_on_notes?.length || (t.accepted_deviations ?? []).length) return null;
  return `on the verdict ${a.stance}`;
}
function openGate(w, s, wave) {
  const bad = [];
  if (!wave.merge) return ["P2: gate OPEN with no recorded merge"];
  if (wave.gate.no_review) {
    if ((wave.merge.merged ?? []).length && wave.merge.merged.some((id) => gitOk(s.layout >= 3 ? s.repos[s.lanes.find((l) => l.id === id)?.repo]?.path : s.repo, "rev-parse", "HEAD") && s.lanes.find((l) => l.id === id)?.merge_sha && s.lanes.find((l) => l.id === id).merge_sha !== wave.merge.base_sha && wave.merge.head_sha !== wave.merge.base_sha))
      bad.push("P2: gate OPEN without a review although the wave landed work");
    return bad;
  }
  const g = gateRunOf(w, s);
  if (!g) return ["P2: gate OPEN with no readable gate run"];
  const snap = g.snapshots?.[String(g.cycle)];
  if (snap !== wave.merge.head_sha) bad.push("P2: gate OPEN on another revision than the merged head");
  const reviewed = Object.values(g.lanes).filter((l) => l.role !== "attack" && (l.results ?? []).some((r) => r.cycle === g.cycle && !r.sat_out && !r.dead && !r.failed && !r.abandoned));
  if (!reviewed.length) bad.push("P2: gate OPEN and no lane returned a review this cycle");
  for (const f of g.findings) {
    if (f.merged_into || !MUST.has(f.severity)) continue;
    if (!f.disposition && !f.test_hardening && !f.coverage) bad.push(`P2: gate OPEN with ${f.id} (${f.severity}) undecided`);
    if (f.disposition === "ADOPTED" && !f.test_hardening && !f.coverage && !(f.attestations ?? []).some((a) => a.stance === "FIXED" && !a.superseded)) bad.push(`P2: gate OPEN with ${f.id} adopted and not attested FIXED`);
  }
  return bad;
}
const statuses = (s) => ({ status: s.status, tasks: s.tasks.map((t) => [t.id, t.status]), lanes: s.lanes.map((l) => [l.id, l.status, l.merged]), gate: s.waves.map((w) => w.gate?.status ?? null) });
const core = (s) => ({ ...statuses(s), outcome: s.outcome });

// ---- the shape of a state, for coverage

export function abstractState(s) {
  if (!s) return "none";
  const count = (rows) => [...new Set(rows)].sort().join("+") || "-";
  const w = s.waves.at(-1);
  const phase = !w ? "before" : w.gate ? `gate:${w.gate.status}` : w.gate_cycle ? "gate-open" : w.merge ? (w.merge.all_checks_passed ? "merged" : "merge-failed") : w.merge_assigned ? "merging" : "lanes";
  const holds = (s.remote_incidents ?? []).some((r) => !r.resolution && r.classification !== "external_movement") ? "!remote" : "";
  return `${s.status}${s.pause ? "!paused" : ""}${holds}/${phase}/T:${count(s.tasks.map((t) => t.status))}/L:${count(s.lanes.map((l) => (l.merged ? `${l.status}*` : l.status)))}${w?.verification_retry ? "/retry" : ""}`;
}
// status changes between two states: what a transition table must list
export function transitionsBetween(a, b) {
  if (!b) return [];
  const out = [];
  const diff = (kind, x, y) => { if (x !== y) out.push(`${kind} ${x ?? "(new)"} -> ${y ?? "(gone)"}`); };
  diff("run", a?.status, b.status);
  for (const [kind, rows] of [["task", "tasks"], ["lane", "lanes"]]) {
    const old = byId(a?.[rows]);
    for (const r of b[rows] ?? []) diff(kind, old.get(r.id)?.status, r.status);
  }
  for (const w of b.waves ?? []) { const o = a?.waves?.find((x) => x.n === w.n); const st = (x) => (!x ? undefined : x.gate ? `gate ${x.gate.status}` : x.gate_cycle ? "gate open" : x.merge ? "merged" : x.merge_assigned ? "merge assigned" : "routed"); diff("wave", st(o), st(w)); }
  return [...new Set(out)];
}
