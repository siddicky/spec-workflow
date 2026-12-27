// Drives the real plan-review tools in-process: a stand-in plan file with known defects, stand-in review lanes, a
// caller that follows next_action, a caller that deviates at random, and a solver that looks for a way to an OPEN gate.
// Node only. The browser-safe model is review-model.mjs; this file is how the running tracker is held to it.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { validateArgs } from "../server/schema.mjs";
import * as G from "../server/gate-model.mjs";
import { unlistedChanges, gateClean } from "./review-table.mjs";

export const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
export function rng(seed) {
  let a = (seed >>> 0) || 1;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const r = { next, chance: (p) => next() < p, int: (n) => Math.floor(next() * n), pick: (l) => l[Math.floor(next() * l.length)] };
  r.shuffle = (l) => { const o = [...l]; for (let i = o.length - 1; i > 0; i--) { const j = r.int(i + 1); [o[i], o[j]] = [o[j], o[i]]; } return o; };
  return r;
}
const MUST = new Set(["CRITICAL", "MAJOR"]);
const CLI = ["claude", "codex", "muse", "grok", "agy"];

// Everything below `root` as {path: bytes}; restore rewrites only what differs and removes what is new.
export function snapFiles(root, skip = /\/\.git(\/|$)/) {
  const out = new Map();
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (skip.test(p)) continue; if (e.isDirectory()) walk(p); else if (e.isFile()) out.set(p, fs.readFileSync(p)); } };
  walk(root);
  return out;
}
export function restoreFiles(root, saved) {
  const now = snapFiles(root);
  for (const p of now.keys()) if (!saved.has(p)) fs.rmSync(p, { force: true });
  for (const [p, b] of saved) if (!now.get(p)?.equals(b)) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, b); }
}

// Stand-in deployment evidence: receipts as run_claim_check writes them, on the run's current target and source. A review of
// a plan changes no code, so a check of existing behaviour reads the same before and after a plan edit: a fix of the
// plan is shown by a pin, never by a receipt.
class Receipts {
  constructor(root, stateDir) {
    this.dir = stateDir; this.repo = path.join(root, "code");
    fs.mkdirSync(this.repo, { recursive: true });
    fs.writeFileSync(path.join(this.repo, "app.mjs"), "export const ok = true;\n");
    const git = (...a) => execFileSync("git", ["-C", this.repo, "-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@localhost", ...a], { stdio: "ignore" });
    git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "base");
  }
  receipt(w, claim, outcome) {
    const s = w.state();
    const id = `E-${sha(`${w.run} ${claim} ${outcome} ${w.log.length}`).slice(0, 32)}`;
    const dir = path.join(this.dir, "orbstack", w.run);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ evidence_id: id, run_id: w.run, target: `review:${s.cycle}:${G.gatedSnapshotOf(s) ?? "-"}`, source: s.runtime_baseline.baseline, claim, service: "app",
      argv: ["node", "check.mjs", claim], expected: outcome === "verified" ? "broken" : "right", observation: "ran it", outcome, exit_code: 0, finished_at: new Date().toISOString() }));
    return `observed, receipt ${id}`;
  }
  pinned(w, d) { return Boolean(d.root.runtime_obligation) && w.planText().includes(`- ${d.root.runtime_obligation} `); }
}

export class World {
  // api: { tools, ToolError, nextActions, computeGate }; root: a fresh directory under the test's root
  constructor(api, root, cfg, rnd) {
    Object.assign(this, { api, root, cfg, rnd });
    this.log = [];
    this.issues = new Map(); // key -> {key, real, present, severity, ...}
    this.truth = new Map(); // finding id -> issue key
    this.seq = 0;
    this.crashes = [];
    this.broken = []; // a change no edge of the table explains, or an OPEN gate without its evidence
    this.base = path.join(root, "proj");
    fs.mkdirSync(this.base, { recursive: true });
    this.plan = path.join(this.base, "plan.md");
    this.writePlan();
    if (cfg.runtime) this.runtime = new Receipts(root, process.env.REVIEW_TRACKER_STATE_DIR);
  }
  planText() { return fs.readFileSync(this.plan, "utf8"); }
  // ---- the plan and its defects
  writePlan() {
    const lines = ["# Plan", "", "## Steps", "1. Do it", "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|", "| AC-1 | step 1 | `true` |", "", "## Pins", "- P-1.1 the thing holds", ""];
    for (const i of this.issues.values()) lines.push(`${i.key}: ${i.real && i.present ? `wrong ${i.rev ?? 0}` : "right"}`);
    lines.push(`rev ${this.seq}`);
    fs.writeFileSync(this.plan, lines.join("\n") + "\n");
  }
  planSha() { return sha(fs.readFileSync(this.plan)); }
  addIssue(fields = {}) {
    const key = `D${this.issues.size + 1}`;
    const r = this.rnd;
    const severity = fields.severity ?? r.pick(["CRITICAL", "MAJOR", "MAJOR", "MINOR", "NOTE"]);
    const i = { key, real: r.chance(0.7), present: true, severity, scope_kind: r.pick(["requirement", "requirement", "stakes", "new_scope"]), realism: "EXPECTED", diff: r.chance(0.6), ...fields };
    if (fields.kinds !== false && r.chance(0.3)) {
      const k = r.pick(["gate_defect", "coverage", "test_hardening"]);
      if (k === "gate_defect") { i.gate_defect = true; if (!MUST.has(i.severity)) i.severity = "MAJOR"; if (i.scope_kind === "new_scope") i.scope_kind = "requirement"; }
      else if (k === "test_hardening") { i.test_hardening = true; if (MUST.has(i.severity)) i.severity = "MINOR"; }
      else i.coverage = true;
    }
    if (!i.gate_defect && r.chance(0.2)) i.realism = "EDGE";
    this.issues.set(key, i);
    this.writePlan();
    return i;
  }
  // ---- calling tools: exactly what the MCP boundary does (schema first, then the handler)
  call(name, args) {
    const problems = validateArgs(this.api.tools[name].schema, args);
    const rec = { tool: name, args };
    this.log.push(rec);
    const before = this.run && name !== "create_run" && this.cfg.observe !== false ? this.state() : null;
    if (problems.length) { rec.refused = `invalid arguments for ${name}: ${problems.join("; ")}`; rec.schema = true; return { ok: false, message: rec.refused, schema: true }; }
    try {
      const out = this.api.tools[name].run(structuredClone(args));
      rec.ok = true;
      if (this.cfg.observe !== false && (this.run || name === "create_run")) {
        const after = this.state();
        if (JSON.stringify(after) !== JSON.stringify(before)) this.broken.push(...unlistedChanges(before, after, name));
        if (name === "gate_status" && out.gate === "OPEN" && !gateClean(after)) this.broken.push({ entity: "review_gate", to: "OPEN", tool: name });
      }
      return { ok: true, out };
    } catch (err) {
      if (!(err instanceof this.api.ToolError)) { this.crashes.push({ tool: name, args, error: err.stack }); rec.crash = err.message; return { ok: false, message: err.message, crash: true }; }
      rec.refused = err.message;
      rec.guard = err.guard;
      return { ok: false, message: err.message, nextAction: err.nextAction, guard: err.guard };
    }
  }
  create(extra = {}) {
    const c = this.cfg;
    const withSnap = c.confirmation_scope === "diff" || c.snapshot !== false;
    const res = this.call("create_run", {
      name: "sim", lanes: c.lanes, mode: c.mode ?? "adversary", base_dir: this.base, cycle_cap: c.cycle_cap ?? 3, gate_rule: c.gate_rule ?? "consensus",
      ...(c.confirmation_scope ? { confirmation_scope: c.confirmation_scope } : {}),
      ...(withSnap ? { snapshot: this.planSha(), artifact_path: this.plan } : {}),
      ...(c.runtime ? { runtime: {}, runtime_repo: this.runtime.repo } : {}),
      ...(c.flags ?? {}), ...extra,
    });
    if (!res.ok) throw new Error(`create_run refused: ${res.message}`);
    this.run = res.out.run_id;
    return res.out;
  }
  state() { return JSON.parse(fs.readFileSync(path.join(this.base, "review-run", "tracker.json"), "utf8")); }
  views(s = this.state()) { return G.defectViews(s); }
  gate() { const s = this.state(); return this.api.computeGate(s); }
  // ---- ground truth of a defect: real when any report merged into it is about a real issue
  keysOf(d) { return [...new Set(d.members.map((m) => this.truth.get(m)).filter(Boolean))]; }
  isReal(d) { return this.keysOf(d).some((k) => this.issues.get(k)?.real); }
  isPresent(d) { return this.keysOf(d).some((k) => this.issues.get(k)?.real && this.issues.get(k)?.present); }
  fixDefect(d, works = true) {
    this.seq++;
    for (const k of this.keysOf(d)) { const i = this.issues.get(k); if (i) { i.rev = this.seq; if (works) i.present = false; } }
    this.writePlan();
  }
  // ---- stand-in reviewers
  seen(lane) {
    const s = this.state(); const l = s.lanes[lane];
    return [...this.issues.values()].filter((i) => (i.real ? i.present : !i.gone) && !(l.role === "discover" && i.verifyOnly));
  }
  finding(i, s, lane) {
    const f = { local_id: `${i.key}`, severity: i.severity, realism: i.realism, description: `defect ${i.key}`, evidence: "plan.md:1", scope_kind: i.scope_kind, scope_ref: "AC-1", trigger: "routine input", consequence: "wrong output" };
    for (const k of ["gate_defect", "coverage", "test_hardening"]) if (i[k]) f[k] = true;
    if (i.realism === "EXPECTED" && !i.gate_defect) f.reachability = { entry_point: "main", callers: "anyone", preconditions: [{ state: "any", ref: "plan.md:1" }] };
    if (s.cycle_diffs?.[String(s.cycle)] || s.fix_lock_cycles?.[String(s.cycle)]) f.diff_scope = i.diff ? "IN-DIFF" : "OUTSIDE-DIFF";
    return f;
  }
  reviewText(lane, { malformed = false, mismatch = false, findings = null } = {}) {
    const s = this.state(); const l = s.lanes[lane];
    const list = findings ?? this.seen(lane).map((i) => this.finding(i, s, lane));
    const must = list.filter((f) => MUST.has(f.severity)).length + (mismatch ? 1 : 0);
    const target = l.task?.target?.snapshot ?? "unversioned";
    const body = malformed ? "I looked at it." : `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: target, findings: list })}`;
    return `${body}\n${l.role === "attack" ? "" : must ? `VERDICT: FIX-FIRST (${must} must-fix)\n` : "VERDICT: SHIP\n"}`;
  }
  // The prompt a careful caller writes from the skeleton.
  prompt(lane) {
    const s = this.state(); const l = s.lanes[lane];
    const file = path.join(this.base, "prompts", `${lane}-${this.log.length}.md`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const sk = path.join(this.base, "review-run", this.run, `c${s.cycle}`, "skeletons", `${lane}.md`);
    let text = "Review the plan.";
    try { text = fs.readFileSync(sk, "utf8"); } catch {}
    const keep = s.require_skeleton && l.model && s.skeleton_stage === "ralplan" && l.role === "verify";
    text = text.replace(/\{\{([A-Z_]+)\}\}/g, (m, n) => (n === "LEDGER" && keep ? m : "value"));
    fs.writeFileSync(file, text);
    return file;
  }
  // What a careful attester answers about a defect as the plan stands.
  stance(d) {
    if (d.disposition === "ADOPTED") return this.isPresent(d) ? "NOT-FIXED" : "FIXED";
    return this.isReal(d) ? "CONFIRM" : "REFUTE";
  }
  evidenceFor(claim, outcome, d) { return this.runtime && d && this.runtime.pinned(this, d) ? `read plan:1 for ${claim}` : this.runtime ? this.runtime.receipt(this, claim, outcome, d) : `checked ${claim}: plan.md:1`; }
  attestText(ids) {
    const s = this.state(); const views = this.views(s);
    return ids.map((id) => { const d = views.find((v) => v.members.includes(id)); const st = this.stance(d); return `ATTEST ${id}: ${st} — ${this.evidenceFor(d.id, ["FIXED", "REFUTE"].includes(st) ? "contradicted" : "verified", d)}`; }).join("\n") + "\n";
  }
  writeOutput(lane, task, text) { fs.mkdirSync(path.dirname(task.output_file), { recursive: true }); fs.writeFileSync(task.output_file, text); }
  // ---- honest handling of one returned review
  reconcile(args) {
    const s = this.state(); const lane = args.lane; const l = s.lanes[lane];
    const res = [...l.results].reverse().find((r) => r.cycle === s.cycle && !r.abandoned && !r.dead);
    if (!res) return this.call("reconcile_review", args);
    let receipt = res.review_reconciliation;
    if (!receipt || receipt.error) {
      const list = this.seen(lane).map((i) => this.finding(i, s, lane));
      const mustSay = res.parsed_must_fix ?? res.must_fix;
      const fix = this.call("reconcile_review", { ...args, review_result: { schema_version: 1, reviewed_revision: res.target?.snapshot ?? "unversioned", findings: list }, ...(Number.isInteger(mustSay) && mustSay !== list.filter((f) => MUST.has(f.severity)).length ? { count_mismatch_evidence: "the structured list is complete" } : {}) });
      if (!fix.ok) return fix;
      receipt = this.state().lanes[lane].results.find((r) => r.task?.attempt_id === res.task?.attempt_id && !r.abandoned).review_reconciliation;
    }
    const pending = receipt.findings.filter((f) => !Object.hasOwn(receipt.resolutions, f.local_id));
    const failed = [];
    for (const f of pending) { const r = this.resolveFinding(args, lane, f); if (!r.ok) failed.push(r); }
    return failed[0] ?? { ok: true };
  }
  resolveFinding(args, lane, f) {
    const issue = this.issues.get(f.local_id);
    const send = (res) => this.call("reconcile_review", { ...args, resolutions: [{ local_id: f.local_id, evidence: `checked ${f.local_id}: plan.md:1`, ...res }] });
    if (issue && !issue.real && this.rnd.chance(0.5)) {
      const r = send({ disposition: "rejected", ...(this.runtime ? { evidence: this.runtime.receipt(this, `${lane}/${f.local_id}`, "contradicted") } : {}) });
      if (r.ok) return r;
    }
    const s = this.state(); const views = this.views(s);
    const existing = views.find((d) => this.keysOf(d).includes(f.local_id));
    const add = (extra = {}) => {
      const scope = s.cycle_diffs?.[String(s.cycle)] && s.confirmation_scope === "diff" ? { scope: f.diff_scope === "OUTSIDE-DIFF" ? "outside_diff" : "in_diff" } : {};
      const r = this.call("ledger_add", { run_id: this.run, lane, severity: f.severity, description: f.description, scope_kind: f.scope_kind, scope_ref: f.scope_ref, trigger: f.trigger, consequence: f.consequence,
        evidence: extra.duplicate_of && this.runtime ? this.runtime.receipt(this, extra.duplicate_of, "verified") : f.evidence, ...Object.fromEntries(["gate_defect", "coverage", "test_hardening"].filter((k) => f[k]).map((k) => [k, true])), ...scope, ...extra });
      if (r.ok && r.out.id) this.truth.set(r.out.id, f.local_id);
      return r;
    };
    if (existing) {
      // a re-report of a known defect: duplicate_of when the tool takes it, else a new entry linked into the original
      const again = add({ duplicate_of: existing.id });
      if (again.ok) { const m = send({ disposition: "duplicate", finding_id: existing.id }); if (m.ok) return m; }
      const own = add();
      if (!own.ok) return own;
      const m = send({ disposition: "new", finding_id: own.out.id });
      if (!m.ok) return m;
      this.call("link_duplicate", { run_id: this.run, finding_id: own.out.id, duplicate_of: existing.id, force: true, ...(this.runtime ? { evidence: this.runtime.receipt(this, own.out.id, "verified") } : {}) });
      return m;
    }
    const own = add();
    if (!own.ok) return own;
    const m = send({ disposition: "new", finding_id: own.out.id });
    if (m.ok) return m;
    // the refusal names the fix: do what it says, once
    const fix = m.nextAction?.mapping_fixes?.[0];
    if (!fix?.ledger_add) return m;
    const own2 = this.call("ledger_add", { ...fix.ledger_add, ...(String(fix.ledger_add.scope ?? "").startsWith("<") ? { scope: "in_diff" } : {}) });
    if (!own2.ok) return own2;
    this.truth.set(own2.out.id, f.local_id);
    const m2 = send({ disposition: "new", finding_id: own2.out.id });
    return m2.ok ? m2 : { ...m2, message: `the call the refusal prescribed is refused too: ${m2.message}` };
  }
  // ---- filling a next_action step as its `needs` says, then calling it
  step(a, { works = true } = {}) {
    const s = this.state();
    if (a.edit) {
      const d = this.views(s).find((v) => v.members.includes(a.then.args.finding_id));
      this.fixDefect(d, works);
      return this.step({ ...a.then, needs: a.needs, record: a.record, from_edit: true });
    }
    const args = { ...a.args };
    if (a.tool === "reconcile_review") return this.reconcile(args);
    if (a.tool === "assign_task" && (args.kind ?? "review") === "review") args.prompt_file = this.prompt(args.lane);
    if (a.tool === "record_result") return this.record(args);
    if (a.tool === "gate_status") args.snapshot = this.planSha();
    if (a.tool === "next_cycle" && a.needs) { args.snapshot = this.planSha(); if (/artifact_path/.test(a.needs)) args.artifact_path = this.plan; }
    if (a.tool === "add_lane") args.lane = this.freeLane(s);
    if (a.tool === "approve_review_scope") args.evidence = "the operator took it into scope";
    if (a.tool === "adjudicate" && args.disposition === undefined) this.decide(args, s);
    if (a.record) { const g = this.step(a.record); if (!g.ok) return g; }
    if (/runtime_obligation/.test(a.needs ?? "") && a.from_edit) args.runtime_obligation = "P-1.1";
    return this.call(a.tool, args);
  }
  decide(args, s) {
    const d = this.views(s).find((v) => v.members.includes(args.finding_id));
    args.disposition = this.isReal(d) ? "ADOPTED" : "ADJUDICATED-INVALID";
    args.note = "decided on what the plan says; answers every lane that rated it lower";
    args.evidence = this.evidenceFor(d.id, args.disposition === "ADOPTED" ? "verified" : "contradicted", args.disposition === "ADOPTED" ? d : null);
    // a real defect of the plan is about behaviour the build will add: bound to a pin of the gated plan where one is on file
    if (this.runtime && args.disposition === "ADOPTED" && s.artifact_path && G.gatedSnapshotOf(s) === this.planSha() && this.rnd.chance(0.7)) { args.runtime_obligation = "P-1.1"; delete args.evidence; }
    if (args.disposition === "ADOPTED" && s.review_contract_version === 1 && d.root.claim?.scope_kind === "new_scope" && !d.root.scope_approval) this.call("approve_review_scope", { run_id: this.run, finding_id: d.id, evidence: "the operator took it into scope" });
  }
  record(args, how = {}) {
    const s = this.state(); const l = s.lanes[args.lane];
    if ((args.kind ?? "review") !== "review") {
      const t = l.aux_tasks.find((x) => x.id === args.task_id) ?? l.aux_tasks.find((x) => x.kind === args.kind);
      if (t) this.writeOutput(args.lane, t, args.kind === "attest" ? this.attestText(t.finding_ids) : "the patch\n");
      return this.call("record_result", args);
    }
    if (l.task) { if (how.dead) args = { ...args, exit_code: 1 }; else if (!how.empty) this.writeOutput(args.lane, l.task, this.reviewText(args.lane, how)); }
    return this.call("record_result", args);
  }
  freeLane(s) { for (let n = 1; ; n++) { const id = `${CLI[n % CLI.length]}-x${n}`; if (!s.lanes[id]) return id; } }
}

const capped = (s) => G.capCounter(s).n >= s.cycle_cap;

// Follow next_action to the end, honestly. -> { end: "OPEN"|"cap"|"N/A"|"refused"|"livelock"|"stuck", ... }
export function follow(w, { max = 160, works = () => true, onStep } = {}) {
  let sig = null; let same = 0;
  for (let n = 0; n < max; n++) {
    const s = w.state();
    if (s.status !== "open") return { end: "closed", steps: n };
    const na = w.call("next_action", { run_id: w.run });
    if (!na.ok) return { end: "refused", at: "next_action", message: na.message, steps: n };
    const { now, waiting, phase } = na.out;
    onStep?.(na.out, s);
    if (!now.length && !waiting.length) return { end: "stuck", message: `no step in phase ${phase}`, steps: n };
    // steps in `now` are independent and safe in any order; one that a sibling made moot is not a refusal of the hint
    const todo = [...w.rnd.shuffle(now), ...waiting.map((x) => ({ ...x.then }))];
    const last = now.find((a) => a.tool === "close_run");
    if (last) {
      const g = w.gate();
      const r = w.call("close_run", last.args);
      if (!r.ok) return { end: "refused", at: "close_run", message: r.message, step: last, steps: n };
      const gc = r.out.gate_at_close.gate;
      return { end: gc === "OPEN" ? "OPEN" : gc === "N/A" ? "N/A" : capped(s) ? "cap" : "held", gate: g, steps: n };
    }
    if (now.some((a) => a.tool === "record_wave_gate")) return { end: "handoff", gate: w.gate(), steps: n };
    for (const a of todo) {
      const r = w.step(a, { works: works() });
      if (!r.ok) return { end: r.crash ? "crash" : "refused", at: a.tool ?? "edit", message: r.message, step: a, phase, steps: n };
    }
    const cur = JSON.stringify([w.gate().reasons, now.map((a) => [a.tool, a.args, a.then?.args]), s.cycle]);
    same = cur === sig ? same + 1 : 0; sig = cur;
    if (same >= 6) return { end: "livelock", phase, now, message: w.gate().reasons.join("; "), steps: n };
  }
  return { end: "livelock", message: "step budget", steps: max };
}

// The stuck oracle: from the state as it is, without trusting next_action, look for accepted calls that open the gate
// honestly (a real defect is never dismissed). -> { open, why }
export function solve(w, { cycles = 6 } = {}) {
  const tryCall = (t, a) => w.call(t, { run_id: w.run, ...a });
  for (let round = 0; round < cycles; round++) {
    let s = w.state();
    if (s.status !== "open") return { open: false, why: "closed" };
    const live = () => Object.entries(w.state().lanes);
    for (const [n, l] of live()) for (const t of l.aux_tasks) w.record({ run_id: w.run, lane: n, kind: t.kind, task_id: t.id, force: true });
    for (const pass of [0, 1, 2]) for (const [n, l] of live()) {
      if (l.replaced_by) continue;
      const r = l.results.filter((x) => x.cycle === s.cycle).at(-1);
      if (l.status === "unassigned" || ((l.status === "dead" || l.status === "violated") && !r?.abandoned)) {
        const a = tryCall("assign_task", { lane: n, prompt_file: w.prompt(n) });
        if (!a.ok) tryCall("abandon_lane", { lane: n });
      }
      if (w.state().lanes[n].status === "assigned") w.record({ run_id: w.run, lane: n, force: true });
    }
    if (!live().some(([, l]) => l.status === "returned" && l.role !== "attack") && w.cfg.mode !== "advisory") {
      const lane = w.freeLane(w.state());
      if (tryCall("add_lane", { lane, role: "verify" }).ok && tryCall("assign_task", { lane, prompt_file: w.prompt(lane) }).ok) w.record({ run_id: w.run, lane });
    }
    for (const u of new Set(G.reviewIssues(w.state()).map((x) => x.lane))) w.reconcile({ run_id: w.run, lane: u });
    // decide and fix every defect; what is already settled stays
    s = w.state();
    for (const d of w.views(s)) {
      const real = w.isReal(d);
      const args = { run_id: w.run, finding_id: d.id, force: true };
      if (!real && (d.disposition === null ? true : d.disposition === "STALE" || (d.disposition === "ADOPTED" && !d.resolved))) { w.decide(args, w.state()); w.call("adjudicate", args); }
      else if (real && (!(d.disposition === "ADOPTED") || !d.fix_landed || (d.fix_attestation && d.fix_attestation.stance !== "FIXED") || w.isPresent(d))) {
        w.decide(args, w.state());
        w.fixDefect(d);
        if (w.runtime) { tryCall("gate_status", { snapshot: w.planSha(), artifact_path: w.plan }); delete args.evidence; args.runtime_obligation = "P-1.1"; }
        w.call("adjudicate", { ...args, cycle_fixed: w.state().cycle });
      }
    }
    tryCall("gate_status", { snapshot: w.planSha(), artifact_path: w.plan });
    for (const d of w.views()) if (d.disposition === "ADOPTED") {
      const st = w.state();
      const g = G.gatedSnapshotOf(st);
      if (d.resolved && !(d.severity === "CRITICAL" && d.fix.cycle === st.cycle && d.fix_attestation.snapshot !== g)) continue;
      let lane = Object.keys(st.lanes).find((n) => !d.authors.includes(n));
      if (!lane) { lane = w.freeLane(st); tryCall("add_lane", { lane, role: "verify" }); const a = tryCall("assign_task", { lane, prompt_file: w.prompt(lane) }); if (a.ok) w.record({ run_id: w.run, lane }); }
      tryCall("attest", { lane, attestations: [{ finding_id: d.id, stance: "FIXED", evidence: w.evidenceFor(d.id, "contradicted", d) }], force: true });
    }
    const g = tryCall("gate_status", {});
    if (g.ok && g.out.gate === "OPEN") return { open: true, rounds: round };
    if (g.ok && g.out.gate === "N/A") return { open: true, rounds: round, advisory: true };
    s = w.state();
    if (capped(s)) return { open: false, cap: true, why: g.out?.reasons ?? [] };
    const nc = tryCall("next_cycle", { force: true, snapshot: w.planSha(), artifact_path: w.plan });
    if (!nc.ok) return { open: false, why: [`next_cycle: ${nc.message}`, ...(g.out?.reasons ?? [])] };
  }
  return { open: false, why: ["round budget", ...w.gate().reasons] };
}

// One random call: any tool, plausible or wrong arguments. Refusals are fine; a crash is not.
export function deviate(w) {
  const r = w.rnd; const s = w.state();
  const lanes = Object.keys(s.lanes); const lane = r.pick(lanes); const fid = s.findings.length ? r.pick(s.findings).id : "F-001";
  const force = r.chance(0.5) ? { force: true } : {};
  const run = { run_id: w.run };
  const d = w.views(s).find((v) => v.members.includes(fid));
  const ev = r.chance(0.8) ? { evidence: d ? w.evidenceFor(d.id, r.pick(["verified", "contradicted"]), d) : "looked" } : {};
  const scope = r.chance(0.5) ? { scope: r.pick(["in_diff", "outside_diff"]) } : {};
  const moves = {
    issue: () => { if (w.issues.size < (w.cfg.maxIssues ?? 6)) w.addIssue(); return { ok: true }; },
    edit: () => { w.seq++; w.writePlan(); return { ok: true }; },
    assign: () => w.call("assign_task", { ...run, lane, prompt_file: w.prompt(lane), ...force }),
    record: () => { const l = s.lanes[lane]; return l.task ? w.record({ ...run, lane, ...force }, r.pick([{}, {}, {}, { dead: true }, { empty: true }, { malformed: true }, { mismatch: true }])) : w.call("record_result", { ...run, lane }); },
    aux: () => w.call("assign_task", { ...run, lane, kind: r.pick(["attest", "propose"]), finding_ids: [fid], ...force }),
    recordAux: () => { const open = Object.entries(s.lanes).flatMap(([n, l]) => l.aux_tasks.map((t) => [n, t])); if (!open.length) return { ok: true }; const [n, t] = r.pick(open); if (r.chance(0.2)) return w.call("record_result", { ...run, lane: n, kind: t.kind, task_id: t.id }); return w.record({ ...run, lane: n, kind: t.kind, task_id: t.id, ...force }); },
    abandon: () => w.call("abandon_lane", { ...run, lane }),
    addLane: () => w.call("add_lane", { ...run, lane: w.freeLane(s), role: r.pick(["verify", "discover", ...(w.cfg.mode === "combo" ? ["attack"] : [])]) }),
    ledger: () => {
      const issues = [...w.issues.values()]; const i = issues.length ? r.pick(issues) : w.addIssue();
      const dup = r.chance(0.4) && s.findings.length ? { duplicate_of: fid } : {};
      const who = r.chance(0.85) ? { lane } : {};
      const kinds = Object.fromEntries(["gate_defect", "coverage", "test_hardening"].filter((k) => i[k]).map((k) => [k, true]));
      const x = w.call("ledger_add", { ...run, ...who, severity: r.chance(0.7) ? i.severity : r.pick(["CRITICAL", "MAJOR", "MINOR", "NOTE"]), description: `defect ${i.key}`, scope_kind: i.scope_kind, scope_ref: "AC-1", trigger: "routine input", consequence: "wrong", evidence: dup.duplicate_of && w.runtime ? w.runtime.receipt(w, dup.duplicate_of, "verified") : "plan.md:1", ...kinds, ...dup, ...scope, ...(r.chance(0.15) ? { repro: "false" } : {}) });
      if (x.ok && x.out.id) w.truth.set(x.out.id, i.key);
      return x;
    },
    adjudicate: () => { const disposition = r.pick(["ADOPTED", "ADOPTED", "ADJUDICATED-INVALID", "STALE"]); return w.call("adjudicate", { ...run, finding_id: fid, disposition, ...ev, ...(r.chance(0.8) ? { note: "because" } : {}), ...(r.chance(0.4) ? { cycle_fixed: 1 + r.int(s.cycle + 1) } : {}), ...force }); },
    ruling: () => w.call("adjudicate", { ...run, finding_id: fid, disposition: "ADJUDICATED-INVALID", user_decision: "ruled out", note: "ruled", ...force }),
    fix: () => { if (d) w.fixDefect(d, r.chance(0.7)); if (w.runtime && r.chance(0.8)) w.call("gate_status", { ...run, snapshot: w.planSha(), artifact_path: w.plan }); return w.call("adjudicate", { ...run, finding_id: fid, disposition: "ADOPTED", cycle_fixed: s.cycle, note: "fix landed", ...ev, ...(w.runtime && r.chance(0.7) ? { runtime_obligation: "P-1.1" } : {}), force: true }); },
    accept: () => w.call("accept_fix", { ...run, finding_id: fid, operator_decision: "accept" }),
    attest: () => w.call("attest", { ...run, lane, attestations: [{ finding_id: fid, stance: r.pick(["CONFIRM", "REFUTE", "CANNOT-VERIFY", "FIXED", "PARTIAL", "NOT-FIXED"]), ...ev }], ...force }),
    consensus: () => w.call("apply_consensus", { ...run }),
    link: () => { const other = s.findings.length ? r.pick(s.findings).id : "F-002"; return w.call("link_duplicate", { ...run, finding_id: fid, duplicate_of: other, ...force, ...ev }); },
    scope: () => w.call("approve_review_scope", { ...run, finding_id: fid, evidence: "yes" }),
    next: () => w.call("next_cycle", { ...run, ...(r.chance(0.7) ? { snapshot: w.planSha(), artifact_path: w.plan } : {}), ...force }),
    gate: () => w.call("gate_status", { ...run, ...(r.chance(0.6) ? { snapshot: w.planSha(), artifact_path: w.plan } : {}) }),
    synth: () => w.call("record_synthesis", { ...run, cycle: 1 + r.int(s.cycle + 1), text: "synthesis" }),
    reconcile: () => w.call("reconcile_review", { ...run, lane, resolutions: [{ local_id: r.pick([...w.issues.keys(), "D1"]), disposition: r.pick(["new", "duplicate", "rejected", "deferred"]), finding_id: fid, evidence: "because", ...(r.chance(0.4) ? { downgrade_evidence: "it is EDGE" } : {}), ...(r.chance(0.2) ? { override: true } : {}) }] }),
  };
  const name = r.pick(Object.keys(moves));
  const out = moves[name]();
  return { move: name, ...out };
}

// A protocol-following caller that deviates with probability p; stops when the run closes.
export function wander(w, { steps, p }) {
  for (let n = 0; n < steps; n++) {
    if (w.state().status !== "open") return;
    if (w.rnd.chance(p)) { deviate(w); continue; }
    const na = w.call("next_action", { run_id: w.run });
    if (!na.ok) return;
    const all = [...na.out.now, ...na.out.waiting.map((x) => x.then)].filter((a) => !["close_run", "record_wave_gate"].includes(a.tool));
    if (!all.length) { deviate(w); continue; }
    const a = w.rnd.pick(all);
    if (a.tool === "record_result" && (a.args.kind ?? "review") === "review" && w.rnd.chance(0.3)) w.record(a.args, w.rnd.pick([{ dead: true }, { empty: true }, { malformed: true }, { mismatch: true }]));
    else w.step(a, { works: w.rnd.chance(0.75) });
  }
}

export function randomConfig(r) {
  const mode = r.pick(["adversary", "adversary", "adversary", "combo", "advisory"]);
  const gate_rule = r.chance(0.12) ? "verdict" : "consensus";
  const check = r.chance(0.85);
  const diffOk = gate_rule === "consensus" && mode !== "advisory" && check;
  const flags = {
    ...(check ? {} : { convergence_check: false }),
    ...(r.chance(0.45) ? { monotonic_gate: true } : {}),
    ...(r.chance(0.35) ? { reachability_rules: true } : {}),
    ...(r.chance(0.3) ? { plan_adherence: true } : {}),
    ...(r.chance(0.3) ? { require_skeleton: true } : {}),
    ...(r.chance(0.1) ? { review_contract_version: 0 } : {}),
  };
  const runtime = r.chance(0.25) && !flags.review_contract_version;
  const role = (n) => (mode === "advisory" ? "attack" : n === 0 ? "verify" : n === 1 ? r.pick(["discover", "verify"]) : mode === "combo" ? "attack" : "discover");
  const count = mode === "combo" ? 3 : 1 + r.int(3);
  const approved = r.chance(0.3);
  const lanes = Array.from({ length: count }, (_, n) => ({ lane: CLI[n], role: role(n), ...(approved ? { model: "stand-in", effort: "high" } : {}), ...(!approved && r.chance(0.2) ? { backup: `${CLI[n]}-b` } : {}) }));
  return { mode, gate_rule, confirmation_scope: diffOk && r.chance(0.75) ? "diff" : "full", snapshot: runtime || r.chance(0.9), ...(runtime ? { runtime } : {}), cycle_cap: 1 + r.int(4), flags, lanes, maxIssues: 2 + r.int(4) };
}

// One seeded trial: a run set up at random, wandered in, then driven to its end by next_action alone; where that does not end
// in an OPEN gate, the same state is handed to the solver.
// -> { seed, cfg, end, at?, message?, solved?, broken, crashes, guards }
export function trial(api, env, seed, { config } = {}) {
  const r = rng(seed * 7919); const cfg = { ...randomConfig(r), ...config };
  const root = path.join(env.root, `w${seed}`); const w = new World(api, root, cfg, r);
  const index = path.join(env.stateDir, "runs-index.json");
  try {
    for (let i = r.int(4); i > 0; i--) w.addIssue();
    w.create();
    wander(w, { steps: r.int(40), p: r.pick([0, 0.1, 0.3, 0.6]) });
    const run = w.run; const saved = snapFiles(w.base); const mem = structuredClone({ issues: w.issues, truth: w.truth, seq: w.seq }); const idx = fs.readFileSync(index);
    const mark = w.log.length; const out = follow(w); out.log = w.log.slice(mark);
    out.cycle = w.state().cycle;
    if (!["OPEN", "N/A"].includes(out.end)) {
      // a run that ended at its cap goes on in a new run that carries its ledger
      if (out.end === "cap" && w.cfg.mode !== "advisory") { w.create({ carry_from: w.run, cycle_cap: 6 }); const n = w.log.length; out.carried = follow(w); out.carried.log = w.log.slice(n); }
      restoreFiles(w.base, saved); Object.assign(w, mem); fs.writeFileSync(index, idx); w.run = run;
      const from = w.log.length;
      out.solved = solve(w); out.solved.log = w.log.slice(from);
    }
    const guards = {}; for (const c of w.log) if (c.guard) guards[c.guard] = (guards[c.guard] ?? 0) + 1;
    return { seed, cfg, ...out, broken: w.broken, crashes: w.crashes, guards };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
