// Compares the Lean gate (.lake/build/bin/gate, the function the theorems are about) with the JavaScript gate.
//   node compare.mjs states [N] [seed]   N random ledger states, most of them states no tool sequence reaches
//   node compare.mjs tools  [N] [seed]   N random sequences of calls to the real tools; compared after every accepted call
//   --server=<review-tracker dir>        compare another copy of the tracker (mutate.mjs)   --stop=<K>  stop after K differences
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=")));
const [mode = "states", count = "10000", seedArg = "1"] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const TRACKER = path.resolve(flags.server ?? path.join(HERE, "../.."));
const LEAN = path.join(HERE, ".lake/build/bin/gate");
const STOP = Number(flags.stop ?? 5);

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gate-lean-")));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
Object.assign(process.env, { HOME: path.join(root, "home"), REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_NO_FSYNC: "1", REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER, "companions"), SPEC_ROUTING: "off" });
for (const k of ["TYPESAFE_API_KEY", "NODE_TEST_CONTEXT"]) delete process.env[k];
for (const d of ["home", "state", "base"]) fs.mkdirSync(path.join(root, d));
const { tools, computeGate, ToolError } = await import(pathToFileURL(path.join(TRACKER, "server/review-tracker.mjs")));
const GM = await import(pathToFileURL(path.join(TRACKER, "server/gate-model.mjs")));

// ---------- a small seeded generator ----------
let rs = Number(seedArg) >>> 0;
const rnd = () => { rs = (rs + 0x6d2b79f5) >>> 0; let t = rs; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
const p = (x) => rnd() < x;
const pick = (xs) => xs[int(0, xs.length - 1)];
const maybe = (x, f) => (p(x) ? f() : null);

// ---------- tracker state -> Lean state ----------
const SNAP = new Map(), LANE = new Map([["operator", 0]]), VAR = new Map();
const intern = (m) => (x) => { if (x === null || x === undefined) return null; if (!m.has(x)) m.set(x, m.size); return m.get(x); };
const snap = intern(SNAP), laneN = intern(LANE), varN = intern(VAR);
const fid = (id) => (id ? Number(String(id).slice(2)) : null);
const fin = (x) => (Number.isFinite(x) ? x : null);
const kinds = (r) => ({ gate_defect: r.gate_defect === true, coverage: r.coverage === true, test_hardening: r.test_hardening === true, stakes: (r.claim?.scope_kind ?? r.scope_kind) === "stakes" });
const report = (r, cycle) => ({ lane: laneN(r.lane), severity: r.severity, outside: r.scope === "outside_diff", cycle, seq: fin(r.seq) ?? 0, ...kinds(r) });
const cfgOf = (s) => ({ consensus: s.gate_rule === "consensus", advisory: s.mode === "advisory", monotonic: s.monotonic_gate === true, convergence: s.convergence_check !== false,
  diff: s.confirmation_scope === "diff", variant_scope: s.cycle_scope === "variant", cycle_cap: s.cycle_cap });
const voting = (role) => ["verify", "discover", "adversary"].includes(role);
const key = (k) => { const [cycle, lane, seq, severity] = k.split(":"); return { cycle: Number(cycle), lane: lane === "null" ? null : laneN(lane), seq: Number(seq), severity }; };
const toLean = (s) => ({
  cfg: cfgOf(s), cycle: s.cycle, variant_round: s.variant_round, variant: varN(s.current_variant), event_seq: s.event_seq, finding_seq: s.finding_seq,
  findings: s.findings.map((f) => ({ id: fid(f.id), variant: varN(f.variant_id), own: report(f, f.cycle_added), rereports: f.independent_reports.filter((r) => !r.from_finding).map((r) => ({ ...report(r, r.cycle), variant: varN(r.variant_id) })),
    disposition: f.disposition, adjudicated_seq: fin(f.adjudicated_seq), fix_log: f.fix_log.map((e) => ({ ...e, recorded: e.recorded ?? e.cycle })), atts: f.attestations.map((a) => ({ ...a, lane: laneN(a.lane), snapshot: snap(a.snapshot), superseded: a.superseded === true })),
    merged_into: fid(f.merged_into), merged_seq: fin(f.merged_seq), proposed_by: laneN(f.proposed_by), has_proposal: Boolean(f.proposal),
    settled: f.capped_settled ? { cycle: f.capped_settled.cycle, reason: f.capped_settled.reason, keys: f.capped_settled.settled_report_keys.map(key) } : null })),
  lanes: Object.entries(s.lanes).map(([name, l]) => ({ name: laneN(name), voting: voting(l.role), status: l.status, task: fin(l.task?.target?.seq),
    results: l.results.map((r) => ({ cycle: r.cycle, dead: r.dead === true, abandoned: r.abandoned === true, failed: r.failed === true, verdict: r.verdict, must_fix: r.must_fix, target_seq: fin(r.target?.seq) })) })),
  targets: Object.entries(s.review_targets).map(([c, t]) => ({ cycle: Number(c), seq: t.seq })), cycle_diff: Boolean(s.cycle_diffs[String(s.cycle)]), fix_lock: Boolean(s.fix_lock_cycles?.[String(s.cycle)]),
  snapshot: snap(s.snapshots[String(s.cycle)]), gated_snapshot: snap(s.gated_snapshots[String(s.cycle)]),
});

// ---------- what the JavaScript gate says, in the shape Lean answers ----------
const TAGS = [[/^voting lanes not final/, "pending"], [/^no live voting lanes/, "no_lane"], [/^ship rule not met/, "ship_rule"], [/unadjudicated CRITICAL\/MAJOR/, "unadjudicated"],
  [/not verified fixed/, "unresolved"], [/adopted \d+ new CRITICAL/, "holding"], [/not covered by a review/, "uncovered"]];
const jsGate = (s) => {
  const g = computeGate(s);
  // combo reasons (attack lanes) are the `extra` of the Lean gate: they may only hold. The rest is compared.
  const reasons = g.reasons.filter((r) => !/^combo:/.test(r));
  if (g.gate === "OPEN" && g.reasons.length) throw new Error(`OPEN with reasons: ${g.reasons}`);
  return {
    open: s.mode !== "advisory" && (g.gate === "OPEN" || (g.reasons.length > 0 && !reasons.length)),
    holds: s.mode === "advisory" ? null : reasons.map((r) => TAGS.find(([re]) => re.test(r))?.[1] ?? `other: ${r}`).sort(),
    event_seq: s.event_seq,
    views: GM.defectViews(s).map((d) => ({ id: fid(d.id), severity: d.severity, uncapped: d.severity_uncapped === undefined ? d.severity : d.severity_uncapped, capped: d.capped_reason ?? null,
      state: d.disposition === "ADOPTED" ? "adopted" : d.dismissed ? "dismissed" : "open", fix: d.fix?.seq ?? null, rereported: d.rereported.map((r) => r.seq), att: d.fix_attestation?.seq ?? null,
      resolved: d.resolved, late: d.late, confirmed: Boolean(d.confirmed_by), new: d.new_in(s.cycle) })),
  };
};
const canon = (o) => JSON.stringify({ open: o.open, holds: o.holds && [...o.holds].sort(), event_seq: o.event_seq, views: o.views.map((v) => Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))) });

const lean = (lines) => {
  const r = spawnSync(LEAN, { input: lines.map((l) => JSON.stringify(l) + "\n").join(""), encoding: "utf8", maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`lean gate failed: ${r.stderr || r.error}`);
  return r.stdout.trim().split("\n").map((l) => JSON.parse(l));
};

const SEV = ["CRITICAL", "MAJOR", "MAJOR", "MINOR", "NOTE"], DISP = ["ADOPTED", "ADOPTED", "ADJUDICATED-INVALID", "STALE"];
const STANCE = ["FIXED", "FIXED", "FIXED", "PARTIAL", "NOT-FIXED", "CONFIRM", "REFUTE", "CANNOT-VERIFY"];
const S = ["s0", "s1"], L = ["claude", "codex", "muse", "grok"];

// ---------- random states ----------
function randomState() {
  const cycle = int(1, 4), n = int(0, 5), top = pick([6, 14, 40]);
  const seq = () => int(-3, top), cyc = () => (p(0.12) ? -int(1, 2) : int(1, cycle));
  const tidy = p(0.6); // events in their natural order: reports, adjudication, fix, attestation, review
  const at = (lo, hi) => (tidy && p(0.93) ? int(lo, hi) : seq());
  const mono = p(0.5), diff = p(0.5), th = mono && p(0.4);
  const kindsJ = () => (mono ? { ...(p(0.05) ? { gate_defect: true } : {}), ...(p(0.3) ? { coverage: true } : {}), ...(p(th ? 0.8 : 0.2) ? { test_hardening: true } : {}), ...(p(0.05) ? { scope_kind: "stakes" } : {}) } : {});
  const rep = (extra) => ({ lane: maybe(0.9, () => pick(L)), severity: pick(SEV), scope: maybe(0.6, () => pick(["in_diff", "outside_diff", "outside_diff"])), seq: at(1, 3), ...kindsJ(), ...extra });
  const ids = Array.from({ length: n }, (_, i) => `F-${String(i + 1).padStart(3, "0")}`);
  const findings = ids.map((id) => {
    const disposition = maybe(tidy ? 0.97 : 0.75, () => pick(DISP));
    const f = { id, ...rep({ cycle_added: cyc() }), independent_reports: Array.from({ length: pick([0, 0, 1, 2]) }, () => ({ ...rep({ cycle: cyc() }), ...(p(0.6) ? { variant_id: pick(["v1", "v2"]) } : {}), ...(p(0.15) ? { from_finding: "F-001" } : {}) })),
      disposition, ...(disposition ? { adjudicated_seq: at(4, 5) } : {}), cycle_fixed: null, fix_log: disposition ? Array.from({ length: int(1, 3) }, () => ({ seq: at(5, 6), cycle: maybe(tidy ? 0.95 : 0.7, cyc), ...(p(0.6) ? { recorded: cyc() } : {}) })) : [],
      attestations: Array.from({ length: int(tidy ? 1 : 0, 3) }, () => ({ lane: pick([...L, "operator"]), stance: tidy && p(0.7) ? "FIXED" : pick(STANCE), seq: at(7, 9), cycle: cyc(), snapshot: maybe(0.8, () => pick(S)), superseded: p(0.15) })),
      merged_into: maybe(0.35, () => pick([...ids, "F-009"])), proposed_by: maybe(0.2, () => pick(L)), proposal: null, variant_id: maybe(0.8, () => pick(["v1", "v2"])), description: id, reopens: [] };
    if (f.merged_into) f.merged_seq = seq();
    return f;
  });
  const targets = {};
  for (let c = 1; c <= cycle; c++) if (p(0.9)) targets[c] = { snapshot: "s0", from: null, to: null, seq: tidy ? int(-1, 2) : seq() };
  const lanes = Object.fromEntries(L.slice(0, int(1, 4)).map((name) => [name, { role: pick(["verify", "discover", "adversary", "attack"]), status: tidy && p(0.9) ? "returned" : pick(["returned", "returned", "returned", "returned", "dead", "assigned", "violated", "unassigned"]), task: null, aux_tasks: [],
    results: Array.from({ length: int(tidy ? 1 : 0, 3) }, () => ({ cycle: p(0.6) ? cycle : int(1, cycle), verdict: pick(["SHIP", "SHIP", "FIX-FIRST", null]), must_fix: int(0, 1), dead: p(0.08), failed: p(0.05), abandoned: p(0.05), target: maybe(0.95, () => ({ snapshot: "s0", seq: at(4, 9) })) })) }]));
  const s = { run_id: "r", status: "open", mode: p(0.05) ? "advisory" : p(0.2) ? "combo" : "adversary", gate_rule: p(0.9) ? "consensus" : "verdict", confirmation_scope: diff ? "diff" : "full", convergence_check: p(0.85), ...(mono ? { monotonic_gate: true } : {}),
    cycle_scope: p(0.12) ? "variant" : "run", current_variant: maybe(0.8, () => pick(["v1", "v2"])), variant_round: int(0, 3), cycle, cycle_cap: int(1, 5), event_seq: top, finding_seq: n, findings, lanes, review_targets: targets,
    cycle_diffs: diff && cycle > 1 ? { [cycle]: { from: "s0", to: "s1" } } : {}, fix_lock_cycles: mono && p(0.5) ? { [cycle]: {} } : {}, snapshots: p(0.8) ? { [cycle]: pick(S) } : {}, gated_snapshots: p(0.6) ? { [cycle]: pick(S) } : {}, review_contract_version: 0 };
  if (mono) for (const d of GM.defectViews(s)) if (p(0.4)) {
    const keys = d.reports.filter(() => p(0.85)).map(GM.reportKey);
    pick(d.members.map((id) => findings.find((f) => f.id === id))).capped_settled = { cycle: int(0, cycle), reason: pick(["fix_lock", "test_hardening"]), settled_report_keys: keys };
  }
  return s;
}

// ---------- random tool sequences ----------
const sha = (t) => crypto.createHash("sha256").update(t).digest("hex");
const git = (...a) => spawnSync("git", ["-C", path.join(root, "base"), "-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", ...a]);
git("init", "-q", "-b", "main"); fs.writeFileSync(path.join(root, "base/a.md"), "a\n"); git("add", "."); git("commit", "-qm", "init");
const refusals = {}, accepted = {};

async function toolTrace(i) {
  const base = path.join(root, "base", `t${i}`);
  fs.mkdirSync(base);
  const plan = path.join(base, "plan.md");
  let prompts = 0;
  const prompt = () => { const f = path.join(base, `p${prompts++}.md`); fs.writeFileSync(f, "review"); return f; };
  let text = 0;
  const edit = () => { fs.writeFileSync(plan, `plan ${text++}\n`); return sha(fs.readFileSync(plan)); };
  const steps = []; // {events, out}
  let runId = null, state = null, over = false;
  const load = () => JSON.parse(fs.readFileSync(path.join(base, "review-run/tracker.json"), "utf8"));
  const commit = (name, events) => { state = load(); accepted[name] = (accepted[name] ?? 0) + 1; steps.push({ name, events, out: jsGate(state) }); return true; };
  const call = async (name, args) => {
    try { return await tools[name].run({ run_id: runId, ...args }); } catch (e) {
      if (!(e instanceof ToolError)) throw e;
      const k = `${name}: ${e.message.replace(/F-\d+|r-[0-9a-f-]+|\/\S+|\b(claude|codex|muse|grok)\b/g, "_").slice(0, 60)}`;
      refusals[k] = (refusals[k] ?? 0) + 1;
      return null;
    }
  };
  const variant = p(0.08), gateRule = p(0.93) ? "consensus" : "verdict", attack = p(0.25), mode = p(0.03) ? "advisory" : attack ? "combo" : "adversary", convergence = p(0.88);
  const mono = p(0.4), full = variant || p(0.35);
  const create = async (carry) => {
    const hash = edit();
    const lanes = mode === "advisory" ? ["claude", "codex"] : [{ lane: "claude", role: "verify" }, { lane: "codex", role: "discover" }, ...(p(0.3) ? [{ lane: "muse", role: "discover" }] : []), ...(mode === "combo" ? [{ lane: "grok", role: "attack" }] : [])];
    const r = await call("create_run", { run_id: undefined, name: `t${i}`, mode, lanes, base_dir: base, ephemeral: true, gate_rule: gateRule, cycle_cap: int(1, 5), convergence_check: convergence, monotonic_gate: mono, review_contract_version: 0,
      snapshot: hash, artifact_path: plan, ...(full ? { confirmation_scope: "full" } : {}), ...(variant ? { cycle_scope: "variant" } : {}), ...(carry ? { carry_from: carry, continue_confirmation: p(0.5) } : {}) });
    if (!r) return false;
    runId = r.run_id;
    state = load();
    return commit(carry ? "create_run carry_from" : "create_run", [{ ev: "create", cfg: cfgOf(state), lanes: Object.entries(state.lanes).map(([n, l]) => ({ name: laneN(n), voting: voting(l.role) })), diff: Boolean(state.cycle_diffs["1"]), snapshot: snap(state.snapshots["1"]) }]);
  };
  if (!(await create(null))) throw new Error(`create_run refused: ${JSON.stringify(refusals)}`);
  const anyId = () => (state.findings.length ? pick(state.findings).id : null);
  const lane = () => pick(Object.keys(state.lanes));
  const scopeArg = (c) => (state.cycle_diffs[String(c)] || (state.monotonic_gate && state.fix_lock_cycles?.[String(c)] && p(0.5)) ? { scope: pick(["in_diff", "outside_diff", "outside_diff"]) } : {});
  const kindArgs = () => (mono ? { ...(p(0.05) ? { gate_defect: true } : {}), ...(p(0.3) ? { coverage: true } : {}), ...(p(0.4) ? { test_hardening: true } : {}), ...(p(0.05) ? { scope_kind: "stakes" } : {}) } : {});
  const kindEv = (k) => ({ gate_defect: k.gate_defect === true, coverage: k.coverage === true, test_hardening: k.test_hardening === true, stakes: mono && k.scope_kind === "stakes" });
  const ops = {
    report: async () => {
      if (state.findings.length >= 6) return;
      const severity = pick(SEV), l = p(0.85) ? lane() : undefined, c = p(0.85) ? state.cycle : int(1, state.cycle), k = kindArgs(), sc = scopeArg(c);
      if (await call("ledger_add", { severity, description: "d", evidence: "e", ...(l ? { lane: l } : {}), cycle_added: c, ...k, ...sc })) commit("ledger_add", [{ ev: "report", lane: laneN(l), severity, outside: sc.scope === "outside_diff", cycle: c, ...kindEv(k) }]);
    },
    rereport: async () => {
      const id = anyId(); if (!id) return;
      const severity = pick(SEV), l = lane(), k = kindArgs(), sc = scopeArg(state.cycle);
      if (await call("ledger_add", { severity, description: "d", evidence: "e", lane: l, duplicate_of: id, ...k, ...sc })) commit("ledger_add duplicate_of", [{ ev: "rereport", target: fid(id), lane: laneN(l), severity, outside: sc.scope === "outside_diff", ...kindEv(k) }]);
    },
    merge: async () => {
      const a = anyId(), b = anyId(); if (!a || a === b) return;
      if (await call("link_duplicate", { finding_id: a, duplicate_of: b, ...(p(0.8) ? { force: true } : {}) })) commit("link_duplicate", [{ ev: "merge", target: fid(a), into: fid(b) }]);
    },
    adjudicate: async (id = anyId(), disposition = pick(DISP)) => {
      if (!id) return;
      const c = p(disposition === "ADOPTED" ? 0.75 : 0.15) ? (p(0.9) ? state.cycle : int(1, state.cycle + 1)) : null;
      if (c !== null && p(0.5)) edit();
      if (await call("adjudicate", { finding_id: id, disposition, note: "n", evidence: "e", force: true, ...(c !== null ? { cycle_fixed: c } : {}) })) commit("adjudicate", [{ ev: "adjudicate", target: fid(id), disposition, cycle_fixed: c }]);
    },
    attest: async (id = anyId(), stance = pick(STANCE)) => {
      if (!id) return;
      const l = lane(), sn = p(0.3) ? sha(fs.readFileSync(plan)) : undefined;
      if (await call("attest", { lane: l, attestations: [{ finding_id: id, stance, evidence: "e", ...(sn ? { snapshot: sn } : {}) }], ...(p(0.5) ? { force: true } : {}) })) commit("attest", [{ ev: "attest", target: fid(id), lane: laneN(l), stance, snapshot: snap(sn) }]);
    },
    accept: async () => { const id = anyId(); if (id && (await call("accept_fix", { finding_id: id, operator_decision: "ok" }))) commit("accept_fix", [{ ev: "accept_fix", target: fid(id) }]); },
    propose: async () => {
      const id = anyId(), l = lane(); if (!id) return;
      if (await call("assign_task", { lane: l, kind: "propose", finding_ids: [id], prompt_file: prompt() })) commit("assign_task propose", [{ ev: "propose", target: fid(id), lane: laneN(l) }]);
    },
    proposal: async () => {
      const open = Object.entries(state.lanes).flatMap(([n, l]) => l.aux_tasks.filter((t) => t.kind === "propose").map((t) => [n, t])); if (!open.length) return;
      const [l, t] = pick(open);
      fs.writeFileSync(t.output_file, "patch");
      if (await call("record_result", { lane: l, kind: "propose", task_id: t.id, exit_code: 0 })) commit("record_result propose", [{ ev: "proposal", target: fid(t.finding_ids[0]), lane: laneN(l) }]);
    },
    assign: async (l = lane()) => { if (await call("assign_task", { lane: l, prompt_file: prompt(), ...(p(0.3) ? { force: true } : {}) })) commit("assign_task", [{ ev: "assign", lane: laneN(l) }]); },
    result: async (l = lane()) => {
      const task = state.lanes[l].task; if (!task) return;
      const dead = p(0.08);
      if (!dead && !p(0.05)) { fs.mkdirSync(path.dirname(task.output_file), { recursive: true }); fs.writeFileSync(task.output_file, `text\n${pick(["VERDICT: SHIP", "VERDICT: SHIP", "VERDICT: FIX-FIRST (1 must-fix)", "VERDICT: FIX-FIRST (0 must-fix)", "no verdict"])}\n`); }
      if (!(await call("record_result", { lane: l, exit_code: dead ? 1 : 0, ...(dead ? { dead: true } : {}) }))) return;
      const r = load().lanes[l].results.at(-1);
      commit("record_result", [{ ev: "returned", lane: laneN(l), dead: r.dead === true, failed: r.failed === true, verdict: r.verdict, must_fix: r.must_fix }]);
    },
    round: async () => { for (const l of Object.keys(state.lanes)) if (state.lanes[l].status !== "returned") { await ops.assign(l); await ops.result(l); } },
    fix: async () => { // the honest path: adopt with a fix, attest
      const d = GM.defectViews(state).find((x) => x.disposition === null || (x.disposition === "ADOPTED" && !x.resolved)); if (!d) return;
      await ops.adjudicate(d.id, "ADOPTED"); if (p(0.8)) await ops.attest(d.id, "FIXED");
    },
    cycle: async () => {
      const before = state.lanes, give = p(0.8), hash = give ? edit() : null;
      if (!(await call("next_cycle", { ...(give ? { snapshot: hash, artifact_path: plan } : {}), ...(p(0.6) ? { force: true } : {}) }))) return;
      const s = load(), c = String(s.cycle);
      const satOut = Object.keys(before).filter((n) => s.lanes[n].results.some((r) => r.cycle === s.cycle && r.sat_out));
      commit("next_cycle", [{ ev: "next_cycle", snapshot: snap(s.snapshots[c]), diff: Boolean(s.cycle_diffs[c]) }, ...satOut.map((n) => ({ ev: "retire", lane: laneN(n) }))]);
    },
    gate: async () => {
      const hash = p(0.5) ? edit() : sha(fs.readFileSync(plan)), seq = state.event_seq;
      if (await call("gate_status", { snapshot: hash, artifact_path: plan })) commit("gate_status", [{ ev: "gate_snapshot", snapshot: snap(hash), redeclare: load().event_seq !== seq }]);
    },
    consensus: async () => {
      const r = await call("apply_consensus", {}); if (!r) return;
      const s = load(), was = new Map(state.findings.map((f) => [f.id, f.adjudicated_seq]));
      const done = s.findings.filter((f) => f.adjudicated_seq !== was.get(f.id)).sort((a, b) => a.adjudicated_seq - b.adjudicated_seq);
      if (done.length) commit("apply_consensus", done.map((f) => ({ ev: "adjudicate", target: fid(f.id), disposition: f.disposition, cycle_fixed: null })));
    },
    abandon: async () => { const l = lane(); if (await call("abandon_lane", { lane: l, note: "n" })) commit("abandon_lane", [{ ev: "retire", lane: laneN(l) }]); },
    addLane: async () => { const l = pick(["claude-b", "codex-b"]); if (await call("add_lane", { lane: l, role: "discover" })) commit("add_lane", [{ ev: "add_lane", lane: laneN(l), voting: true }]); },
    variant: async () => {
      if (!variant) return;
      const id = `v${int(1, 9)}`, hash = p(0.5) ? edit() : undefined;
      if (await call("register_variant", { variant_id: id, mechanism: `m${id}`, falsifier: { observable: "o", kills_after: 1 }, payload: `payload ${id}`, force: true, ...(hash ? { snapshot: hash } : {}) })) commit("register_variant", [{ ev: "new_variant", variant: varN(id), snapshot: snap(hash) }]);
    },
    // the build does these two to its gate run (impl.mjs open_wave_gate and settleCapped); same writes, on the saved run
    lock: async () => {
      if (!mono) return;
      const s = load(), on = p(0.7);
      if (on) (s.fix_lock_cycles ??= {})[String(s.cycle)] = { scope: "light", fix_only: true }; else if (s.fix_lock_cycles) delete s.fix_lock_cycles[String(s.cycle)];
      fs.writeFileSync(path.join(base, "review-run/tracker.json"), JSON.stringify(s)); commit("(fix lock)", [{ ev: "fix_lock", on }]);
    },
    settle: async () => {
      if (!mono) return;
      const s = load();
      for (const d of GM.defectViews(s)) {
        if (d.capped_reason === null || (d.disposition && d.disposition !== "ADOPTED")) continue;
        if (!d.capped_settled) d.root.capped_settled = { cycle: s.cycle, reason: d.capped_reason, settled_report_keys: d.reports.map(GM.reportKey) };
      }
      fs.writeFileSync(path.join(base, "review-run/tracker.json"), JSON.stringify(s)); commit("(settle capped)", [{ ev: "settle" }]);
    },
    restart: async () => { if (variant || !p(0.3)) return; if (await call("close_run", { reason: "restart" })) { const src = runId; if (!(await create(src))) over = true; } },
  };
  const bag = Object.entries({ report: 5, rereport: 3, merge: 3, adjudicate: 5, attest: 5, accept: 1, propose: 1, proposal: 1, assign: 2, result: 2, round: 5, fix: 8, cycle: 4, gate: 2, consensus: 1, abandon: 1, addLane: 0.3, variant: 3, lock: 1, settle: 1, restart: 1 });
  const total = bag.reduce((n, [, w]) => n + w, 0);
  if (variant) await ops.variant();
  for (let k = int(10, 45); k > 0 && !over; k--) {
    let x = rnd() * total;
    await ops[bag.find(([, w]) => (x -= w) < 0)?.[0] ?? "round"]();
  }
  fs.rmSync(base, { recursive: true, force: true });
  return steps;
}

// ---------- run ----------
const t0 = Date.now();
const N = Number(count);
let compared = 0, open = 0, differ = 0;
const holdsSeen = {};
const seen = (o) => { compared++; if (o.open) open++; for (const h of o.holds ?? []) holdsSeen[h] = (holdsSeen[h] ?? 0) + 1; for (const v of o.views) for (const f of ["capped", "late", "resolved", "confirmed"]) if (v[f]) holdsSeen[`view.${f}`] = (holdsSeen[`view.${f}`] ?? 0) + 1; };
const bad = (what, js, ln) => { differ++; if (differ <= STOP) console.log(`DIFFERENCE ${what}\n  js   ${js}\n  lean ${ln}`); };
if (mode === "states") {
  for (let done = 0; done < N && differ < STOP; done += 2000) {
    const batch = Array.from({ length: Math.min(2000, N - done) }, randomState);
    const js = batch.map(jsGate), ln = lean(batch.map((s) => ({ state: toLean(s) })));
    js.forEach((o, i) => { seen(o); if (canon(o) !== canon(ln[i])) bad(`state ${done + i}`, canon(o), canon(ln[i])); });
  }
} else {
  let calls = 0, traces = 0;
  for (let done = 0; done < N && differ < STOP; done += 200) {
    const batch = [];
    for (let i = 0; i < Math.min(200, N - done); i++) batch.push(await toolTrace(done + i));
    const ln = lean(batch.map((steps) => ({ events: steps.flatMap((s) => s.events) })));
    batch.forEach((steps, i) => {
      traces++;
      let at = -1;
      for (const [k, s] of steps.entries()) {
        at += s.events.length; calls++; seen(s.out);
        if (canon(s.out) !== canon(ln[i][at])) { bad(`sequence ${done + i}, call ${k} (${s.name})\n  ${steps.slice(0, k + 1).map((x) => JSON.stringify(x.events)).join("\n  ")}`, canon(s.out), canon(ln[i][at])); break; }
      }
    });
  }
  console.log(`accepted calls: ${JSON.stringify(accepted)}`);
  if (flags.refusals) console.log(Object.entries(refusals).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, n]) => `${n}  ${k}`).join("\n"));
  console.log(`${traces} sequences, ${calls} accepted tool calls`);
}
console.log(`${mode}: ${compared} gate evaluations compared, ${open} OPEN, ${differ} differences, seed ${seedArg}, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log(`seen: ${JSON.stringify(holdsSeen)}`);
process.exit(differ ? 1 : 0);
