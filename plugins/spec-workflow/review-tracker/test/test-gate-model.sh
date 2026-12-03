#!/bin/zsh
# Contract test: the plan-review gate model (server/gate-model.mjs) and the three invariants built on it.
#   1. ONE derived view of a defect: every decision is the same whatever path a report took (original,
#      ledger_add duplicate_of, link_duplicate in either direction, before or after a fix) and whatever order the
#      ledger operations arrived in.
#   2. A fix is confirmed only by a returned review pointed at a revision declared after it.
#   3. next_action always has a step while the run is open and the gate is not OPEN.
# Parts:
#   A. property test, in-process over the pure functions: generated report sets x arrival orders x paths; every
#      realisation must give the same gate decision, late findings and convergence counts, and the value computed
#      straight from the case.
#   B. model unit checks: dismissal and re-report, the order derived for state written before sequence numbers,
#      carried findings.
#   C. invariant check after every step of generated operation sequences, through the real tool handlers
#      (in-process: REVIEW_TRACKER_NO_STDIO=1), against an oracle that keeps its OWN event log and shares no code
#      with the server; then each run is driven to its end by doing only what next_action says.
#   D. a sample of the property cases through the real server over stdio.
#   E. a tracker file written by the 1.9.0 server before sequence numbers (fixtures/tracker-1.9.0-legacy.json)
#      loads, gates as that server gated it, and advances.
# Deterministic: every generator runs on fixed seeds (mulberry32); no Math.random.
# Usage: zsh test-gate-model.sh      (isolated under /tmp/rt-gate-model; lives OUTSIDE it)
set -u
TD=${RT_TD:-${0:A:h}}
export SPEC_ROUTING=${SPEC_ROUTING:-off}   # routing tests must never reach TypeSafe (model-routing plan step 2)
export REVIEW_TRACKER_COMPANION_ROOT=${REVIEW_TRACKER_COMPANION_ROOT:-$TD/../companions}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
export SERVER=${SERVER:-$TD/../server}
export T=/tmp/rt-gate-model
rm -rf $T && mkdir -p $T/legacy
RT_GOT_W=1500
source $TD/rt-persist.zsh
rt_use_server $T   # the packaged server in place; its run index is $RT_INDEX, REVIEW_TRACKER_STATE_DIR=$T/state

pass=0; fail=0
js() { "$NODE" --input-type=module 2>&1; }   # script on stdin; imports via process.env.SERVER / process.env.T

# ---------- shared by the generators: seeded PRNG, the report-set generator, the value straight from a case ----------
cat > $T/lib.mjs <<'EOF'
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
export function shuffle(r, arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const RANK = { CRITICAL: 3, MAJOR: 2, MINOR: 1, NOTE: 0 };

// One defect: 2-4 reports (severity, scope, cycle, lane), some before the fix and some after, a fix or none, and
// whether a review was pointed at a revision declared after the fix. `cycles` = [low, fixCycle, high] the reports may
// use: before the fix low..fixCycle, after it fixCycle..high.
// One case in five is shaped like a late finding (found after cycle 1, every report outside the diff, nothing above
// MAJOR, no report after the fix), so that outcome is well covered too.
export function genCase(r, opt = {}) {
  const lateLike = r() < 0.2;
  const fixCycle = opt.fixCycle ?? (lateLike ? 2 : 1 + Math.floor(r() * 2));
  const low = opt.low ?? (lateLike ? 2 : 1);
  const high = opt.high ?? fixCycle + 1;
  const k = 2 + Math.floor(r() * 3);
  const hasFix = lateLike || r() < 0.85;
  const nBefore = !hasFix || (lateLike && r() < 0.8) ? k : 1 + Math.floor(r() * k);
  const reports = [];
  for (let i = 0; i < k; i++) {
    const before = i < nBefore;
    const cycle = before ? low + Math.floor(r() * (fixCycle - low + 1)) : fixCycle + Math.floor(r() * (high - fixCycle + 1));
    const severity = lateLike ? pick(r, ["MAJOR", "MAJOR", "MINOR", "CRITICAL"].slice(0, r() < 0.85 ? 3 : 4)) : pick(r, ["CRITICAL", "MAJOR", "MAJOR", "MINOR"]);
    const scope = cycle === 1 ? null : lateLike && r() < 0.9 ? "outside_diff" : pick(r, ["in_diff", "outside_diff", "outside_diff"]);
    reports.push({ key: i, before, cycle, severity, scope, lane: pick(r, ["muse", "grok", "codex"]) });
  }
  return { reports, hasFix, fixCycle, review: pick(r, ["none", "before_fix", "after_all"]) };
}

// What the gate must decide for the case, computed from the case alone (no ledger, no model): the reference value.
// cycleNow = the cycle the gate is evaluated in; covered = a returned review was pointed at a revision declared after the fix.
// The convergence entry of a cycle: over the whole ledger (the pure function), or, asRecorded, as next_cycle stores it
// when the cycle is left (only the reports made by then exist).
export function expected(c, cycleNow, covered, cycles, { asRecorded = false } = {}) {
  const sev = c.reports.reduce((b, x) => (RANK[x.severity] > RANK[b] ? x.severity : b), "NOTE");
  const mustFix = RANK[sev] >= 2;
  const adopted = c.hasFix;
  const rereported = c.hasFix && c.reports.some((x) => !x.before);
  const resolved = c.hasFix && !rereported; // the fix is attested FIXED right after it lands
  const outside = c.reports.every((x) => x.scope === "outside_diff");
  const late = mustFix && sev === "MAJOR" && resolved && outside;
  const first = Math.min(...c.reports.map((x) => x.cycle));
  const newIn = (cy) => first === cy || (c.hasFix && c.reports.some((x) => !x.before && x.cycle === cy));
  const holding = mustFix && adopted && newIn(cycleNow) && !late;
  const uncovered = mustFix && adopted && !late && resolved && !covered;
  return {
    severity: sev,
    scope: outside ? "outside_diff" : "in_diff",
    unadjudicated: mustFix && !adopted ? 1 : 0,
    not_fixed: mustFix && adopted && rereported ? 1 : 0,
    late: late ? 1 : 0,
    holding: holding ? 1 : 0,
    uncovered: uncovered ? 1 : 0,
    open: !mustFix || (adopted && resolved && !holding && !uncovered),
    conv: cycles.map((cy) => {
      const seen = asRecorded ? c.reports.filter((x) => x.cycle <= cy) : c.reports;
      if (!seen.some((x) => RANK[x.severity] >= 2) || !newIn(cy)) return { n: 0, o: 0 };
      return seen.every((x) => x.scope === "outside_diff") ? { n: 0, o: 1 } : { n: 1, o: 0 };
    }),
  };
}
EOF

print "== A. order- and path-independence, in-process over the pure functions =="
OUT=$(js <<'EOF'
const G = await import(process.env.SERVER + "/gate-model.mjs");
const { rng, pick, shuffle, genCase, expected } = await import(process.env.T + "/lib.mjs");
const CASES = 100, REALISATIONS = 8;
const paths = { dup: 0, link_in: 0, link_out: 0, deferred: 0, tree_merge: 0 };
const bad = [];
let outcomes = { open: 0, held: 0, late: 0, rereported: 0, uncovered: 0, unadjudicated: 0 };

// One realisation of a case: the same reports and the same fix, arriving in an order and by paths chosen by `r`.
function realise(c, r) {
  const state = { cycle: 1, cycle_scope: "run", confirmation_scope: "diff", convergence_check: true, findings: [], event_seq: 0, snapshots: {}, gated_snapshots: {}, review_targets: {}, lanes: { claude: { role: "verify", results: [] }, muse: { role: "discover", results: [] } } };
  let seq = 0;
  let firstId = null;
  const deferred = [];
  const root = () => G.liveRoot(state.findings, firstId);
  const fresh = (rep) => G.newFinding(state, { id: `F-${String(++seq).padStart(3, "0")}`, cycle_added: rep.cycle, severity: rep.severity, scope: rep.scope, lane: rep.lane, description: "d" });
  const arrive = (rep) => {
    if (!firstId) return void (firstId = fresh(rep).id);
    const path = pick(r, ["dup", "link_in", "link_out"]);
    paths[path]++;
    if (path === "dup") return void G.recordReport(state, root(), { lane: rep.lane, cycle: rep.cycle, severity: rep.severity, scope: rep.scope, blind: true, description: "d" });
    const f = fresh(rep);
    const link = () => {
      const a = G.liveRoot(state.findings, f.id);
      const b = root();
      if (a === b) return;
      if (state.findings.some((x) => x.merged_into === a.id || x.merged_into === b.id)) paths.tree_merge++;
      if (path === "link_in") G.recordMerge(state, a, b);
      else G.recordMerge(state, b, a); // the other direction: the defect's root so far is merged into the new finding
    };
    if (r() < 0.5) link();
    else (paths.deferred++, deferred.push(link));
  };
  const review = (cycle) => {
    const was = state.cycle;
    state.cycle = cycle;
    G.declareReviewTarget(state, cycle, { snapshot: `s${cycle}`, from: `s${cycle - 1}`, to: `s${cycle}` });
    const at = G.assignmentTarget(state, { diffScoped: true });
    state.lanes.muse.results.push({ cycle, verdict: "SHIP", dead: false, assigned_seq: at.assigned_seq, target: at.target });
    state.cycle = was;
  };
  if (c.review === "before_fix") review(0); // a returned review pointed at a revision from before every report and the fix
  for (const rep of shuffle(r, c.reports.filter((x) => x.before))) arrive(rep);
  if (c.hasFix) {
    const f = root();
    G.recordAdjudication(state, f, "ADOPTED", c.fixCycle);
    G.recordAttestation(state, f, { lane: "claude", stance: "FIXED", evidence: "e", cycle: c.fixCycle, snapshot: null });
  }
  for (const rep of shuffle(r, c.reports.filter((x) => !x.before))) arrive(rep);
  for (const link of shuffle(r, deferred)) link();
  state.cycle = c.review === "after_all" ? 4 : 3;
  if (c.review === "after_all") review(4);
  const h = G.gateHolds(state);
  const d = h.defects[0];
  return {
    defects: h.defects.length,
    severity: d.severity ?? d.severity_reported,
    scope: d.scope,
    unadjudicated: h.unadjudicated.length,
    not_fixed: h.not_fixed.length,
    late: h.late.length,
    holding: h.holding.length,
    uncovered: h.uncovered.length,
    open: h.open,
    conv: [1, 2, 3].map((cy) => G.convergenceCount(state, cy)).map((x) => ({ n: x.new_must_fix, o: x.outside_diff })),
  };
}

for (let i = 0; i < CASES; i++) {
  const c = genCase(rng(7000 + i));
  const want = { defects: 1, ...expected(c, c.review === "after_all" ? 4 : 3, c.hasFix && c.review === "after_all", [1, 2, 3]) };
  const key = JSON.stringify(Object.fromEntries(Object.keys(want).sort().map((k) => [k, want[k]])));
  for (let j = 0; j < REALISATIONS; j++) {
    const got = realise(c, rng(900000 + i * 131 + j));
    const gk = JSON.stringify(Object.fromEntries(Object.keys(got).sort().map((k) => [k, got[k]])));
    if (gk !== key) bad.push(`case ${i} realisation ${j}: want ${key} got ${gk} :: ${JSON.stringify(c)}`);
  }
  outcomes[want.open ? "open" : "held"]++;
  for (const k of ["late", "uncovered", "unadjudicated"]) if (want[k]) outcomes[k]++;
  if (want.not_fixed) outcomes.rereported++;
}
console.log(`cases=${CASES} realisations=${CASES * REALISATIONS} mismatches=${bad.length}`);
console.log(`paths=${JSON.stringify(paths)}`);
console.log(`outcomes=${JSON.stringify(outcomes)}`);
for (const b of bad.slice(0, 5)) console.log("MISMATCH " + b);
console.log("variety=" + (Object.values(paths).every((n) => n > 12) && Object.values(outcomes).every((n) => n > 3)));
EOF
)
check "100 generated report sets x 8 arrival orders and paths (a confirming review after everything, one from before the fix, or none): every one gives the same gate decision, late findings and convergence counts, equal to the value computed from the case" "cases=100 realisations=800 mismatches=0" "$OUT"
check "…the realisations really vary (duplicate_of, links in both directions, deferred past the fix, merges of trees) and the cases cover open, held, late, re-reported, unconfirmed and unadjudicated" "variety=true" "$OUT"
print -r -- "$OUT" | grep -E '^(paths|outcomes)='

print "== B. the model: dismissal and re-report, the order derived for older state, carried findings =="
OUT=$(js <<'EOF'
const G = await import(process.env.SERVER + "/gate-model.mjs");
const base = () => ({ cycle: 2, cycle_scope: "run", confirmation_scope: "full", convergence_check: true, findings: [], event_seq: 0, snapshots: {}, gated_snapshots: {}, review_targets: {}, lanes: { muse: { role: "discover", results: [] } } });
const F = (s, id, sev, extra = {}) => G.newFinding(s, { id, severity: sev, lane: "muse", description: id, ...extra });
const view = (s, id) => G.defectOf(s, id);
// a report later than a dismissal re-opens the defect; one before it stays answered
let s = base();
let a = F(s, "F-001", "CRITICAL");
G.recordAdjudication(s, a, "ADJUDICATED-INVALID");
console.log("dismissed=" + JSON.stringify([view(s, "F-001").dismissed, view(s, "F-001").must_fix, G.gateHolds(s).open]));
G.recordReport(s, a, { lane: "grok", cycle: 2, severity: "CRITICAL", blind: true });
console.log("reported_again=" + JSON.stringify([view(s, "F-001").disposition, view(s, "F-001").reported_again, G.gateHolds(s).unadjudicated.map((d) => d.id), G.gateHolds(s).open]));
// merging an unanswered report into a dismissed finding does not hide it; a rejected report merged into an adopted one says nothing
s = base();
a = F(s, "F-001", "MAJOR");
G.recordAdjudication(s, a, "STALE");
let b = F(s, "F-002", "CRITICAL");
G.recordMerge(s, b, a);
console.log("merge_into_dismissed=" + JSON.stringify([view(s, "F-001").disposition, view(s, "F-001").severity, G.gateHolds(s).open]));
G.recordAdjudication(s, a, "ADJUDICATED-INVALID"); // the operator rules on the merged defect: now it is dismissed
console.log("ruled_again=" + JSON.stringify([view(s, "F-001").dismissed, G.gateHolds(s).open]));
s = base();
a = F(s, "F-001", "MAJOR");
G.recordAdjudication(s, a, "ADOPTED", 1);
G.recordAttestation(s, a, { lane: "grok", stance: "FIXED", cycle: 1 });
b = F(s, "F-002", "CRITICAL");
G.recordAdjudication(s, b, "ADJUDICATED-INVALID");
G.recordMerge(s, b, a);
console.log("rejected_member=" + JSON.stringify([view(s, "F-001").severity, view(s, "F-001").rereported.length, view(s, "F-001").resolved]));
// either direction of a merge: the adjudication, fix and attestation of the merged finding are the defect's
for (const dir of ["in", "out"]) {
  s = base();
  a = F(s, "F-001", "MAJOR");
  b = F(s, "F-002", "MAJOR", { lane: "grok" });
  G.recordAdjudication(s, a, "ADOPTED", 1);
  G.recordAttestation(s, a, { lane: "codex", stance: "FIXED", cycle: 1 });
  if (dir === "in") G.recordMerge(s, b, a);
  else G.recordMerge(s, a, b);
  const d = G.defectViews(s)[0];
  console.log(`direction_${dir}=` + JSON.stringify([d.disposition, d.fix?.cycle, d.resolved, d.rereported.length, d.members.length]));
}
// liveRoot follows chains; a self-referencing chain cannot loop
s = base();
a = F(s, "F-001", "MAJOR"); b = F(s, "F-002", "MAJOR"); const c = F(s, "F-003", "MAJOR");
G.recordMerge(s, c, b); G.recordMerge(s, b, a);
console.log("live_root=" + [G.liveRoot(s.findings, "F-003").id, G.liveRoot(s.findings, "F-001").id, G.liveRoot(s.findings, "F-009")].join(","));
// state from before sequence numbers: the order is derived from cycle + timestamp, the old cycle rules reproduced
const legacy = (over) => ({
  cycle: 3, cycle_scope: "run", confirmation_scope: "full", convergence_check: true, snapshots: {}, gated_snapshots: {},
  lanes: { muse: { role: "discover", results: [{ cycle: 1, verdict: "SHIP", returned_at: "2026-01-01T00:00:01Z" }, { cycle: 2, verdict: "SHIP", returned_at: "2026-01-02T00:00:01Z" }] } },
  findings: [{ id: "F-001", cycle_added: 1, severity: "CRITICAL", lane: "muse", disposition: "ADOPTED", cycle_fixed: 1, adjudication_history: [], attestations: [{ lane: "grok", stance: "FIXED", cycle: 1, ts: "2026-01-01T01:00:00Z" }], independent_reports: [], merged_into: null, proposed_by: null, ...over }],
});
let L = legacy({});
console.log("stamped=" + JSON.stringify([G.stampLegacyOrder(L), G.stampLegacyOrder(L), Number.isFinite(L.event_seq)]));
let d = G.defectViews(L)[0];
console.log("legacy_fixed=" + JSON.stringify([d.resolved, d.rereported.length, Boolean(d.confirmed_by), d.confirmed_by?.cycle]));
L = legacy({ independent_reports: [{ lane: "codex", cycle: 1, severity: "CRITICAL", ts: "2026-01-01T02:00:00Z" }] });
G.stampLegacyOrder(L);
console.log("legacy_same_cycle_report=" + JSON.stringify([G.defectViews(L)[0].rereported.length, G.defectViews(L)[0].resolved]));
L = legacy({ independent_reports: [{ lane: "codex", cycle: 2, severity: "CRITICAL", ts: "2026-01-02T02:00:00Z" }] });
G.stampLegacyOrder(L);
console.log("legacy_later_report=" + JSON.stringify([G.defectViews(L)[0].rereported.length, G.defectViews(L)[0].resolved, G.defectViews(L)[0].new_in(2)]));
L = legacy({ cycle_fixed: 2, attestations: [{ lane: "grok", stance: "FIXED", cycle: 2, ts: "2026-01-02T03:00:00Z" }] });
G.stampLegacyOrder(L);
console.log("legacy_fix_in_last_reviewed_cycle=" + JSON.stringify([G.defectViews(L)[0].resolved, Boolean(G.defectViews(L)[0].confirmed_by), G.gateHolds(L).uncovered.map((x) => x.id)]));
// the 1.9 reopen record: cycle_fixed cleared, the earlier fix in the history
L = legacy({ cycle_fixed: null, adjudication_history: [{ ts: "2026-01-02T02:00:01Z", disposition: "ADOPTED", cycle_fixed: 1, reopened_by: "codex (re-report)" }], reopens: [{ cycle: 2, by: "codex (re-report)" }], independent_reports: [{ lane: "codex", cycle: 2, severity: "CRITICAL", ts: "2026-01-02T02:00:00Z" }] });
G.stampLegacyOrder(L);
d = G.defectViews(L)[0];
console.log("legacy_reopened=" + JSON.stringify([d.fix, d.fix_landed, d.new_in(2), d.new_in(3), d.root.fix_log.map((e) => e.cycle)]));
// carried: cycles below 1, sequence numbers below the new run's first event, order kept
L = legacy({ independent_reports: [{ lane: "codex", cycle: 2, severity: "CRITICAL", ts: "2026-01-02T02:00:00Z" }] });
G.stampLegacyOrder(L);
const before = [L.findings[0].seq, L.findings[0].fix_log[0].seq, L.findings[0].attestations[0].seq, L.findings[0].independent_reports[0].seq];
const f = G.rebaseCarried(structuredClone(L.findings[0]), -(L.cycle + 1), -(L.event_seq + 1));
const after = [f.seq, f.fix_log[0].seq, f.attestations[0].seq, f.independent_reports[0].seq];
const sameOrder = before.map((x, i) => before.map((y) => x < y).join()).join("|") === after.map((x, i) => after.map((y) => x < y).join()).join("|");
console.log("carried=" + JSON.stringify([f.cycle_added, f.cycle_fixed, f.independent_reports[0].cycle, after.every((x) => x < 0), sameOrder, f.carried_cycles]));
const N = { ...base(), cycle: 1, confirmation_scope: "diff", findings: [f] };
d = G.defectViews(N)[0];
console.log("carried_view=" + JSON.stringify([d.carried, d.new_in(1), d.rereported.length, d.scope, G.convergenceCount(N, 1)]));
EOF
)
check "a dismissed CRITICAL does not hold the gate" 'dismissed=[true,false,true]' "$OUT"
check "…a report later than the dismissal re-opens it: unadjudicated again, the gate holds" 'reported_again=[null,true,["F-001"],false]' "$OUT"
check "merging an unanswered report into a dismissed finding does not hide it (and the defect takes its severity)" 'merge_into_dismissed=[null,"CRITICAL",false]' "$OUT"
check "…until the adjudicator rules on the merged defect" 'ruled_again=[true,true]' "$OUT"
check "a rejected report merged into a fixed original says nothing: no severity, no reopen" 'rejected_member=["MAJOR",0,true]' "$OUT"
check "merge direction 1: the original's adjudication, fix and attestation stand" 'direction_in=["ADOPTED",1,true,0,2]' "$OUT"
check "merge direction 2 (the fixed finding merged into the other): the same defect state" 'direction_out=["ADOPTED",1,true,0,2]' "$OUT"
check "liveRoot follows merge chains; an unknown id is null" 'live_root=F-001,F-001,' "$OUT"
check "older state is stamped once" 'stamped=[true,false,true]' "$OUT"
check "…a fix attested in its own cycle is resolved, confirmed by the next cycle's review" 'legacy_fixed=[true,0,true,2]' "$OUT"
check "…a report from the fix's own cycle predates the fix (the old rule)" 'legacy_same_cycle_report=[0,true]' "$OUT"
check "…a report from a later cycle says the fix did not hold" 'legacy_later_report=[1,false,true]' "$OUT"
check "…a fix in the last reviewed cycle is not covered by that cycle's review" 'legacy_fix_in_last_reviewed_cycle=[true,false,["F-001"]]' "$OUT"
check "…a 1.9 reopen (cycle_fixed cleared, the fix in the history) reads as: no fix now, new in the reopening cycle only" 'legacy_reopened=[null,false,true,false,[1,null]]' "$OUT"
check "carried findings: cycles and sequence numbers below this run's, order kept, source numbers kept" 'carried=[-3,-3,-2,true,true,{"cycle_added":1,"cycle_fixed":1}]' "$OUT"
check "…carried reports are never new, never outside the diff, and still say when a fix did not hold" 'carried_view=[true,false,1,"in_diff",{"new_must_fix":0,"outside_diff":0}]' "$OUT"

print "== C. invariants after every step of generated operation sequences (real tool handlers), then next_action drives each run to its end =="
OUT=$(REVIEW_TRACKER_NO_STDIO=1 js <<'EOF'
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
const S = await import(process.env.SERVER + "/review-tracker.mjs");
const { rng, pick } = await import(process.env.T + "/lib.mjs");
const T = process.env.T;
// five of the 60 sequences the full generator ran green (seeds 424200 + n): between them every operation at least twice,
// carry_from, propose cycles, a lane added when nobody may attest, gates that open and close (the rest is the same
// generator and oracle; the trim was chosen from a full 60-sequence run, 0 failures)
const PICKED = [7, 13, 14, 23, 54];
const SEQUENCES = PICKED.length;
const ALL_LANES = [{ lane: "claude", role: "verify" }, { lane: "muse", role: "discover" }, { lane: "grok", role: "discover" }, { lane: "codex", role: "discover" }];
const RANK = { CRITICAL: 3, MAJOR: 2, MINOR: 1, NOTE: 0 };
const DISMISS = new Set(["ADJUDICATED-INVALID", "STALE"]);
const CYCLE_CAP = 5; // the cycle_cap every generated run is created with
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const failures = [];
const stat = { steps: 0, ops: {}, refused: 0, open_seen: 0, oracle_holds: 0, closed_open: 0, closed_held: 0, last_resort: 0, last_resort_asked: 0, add_lane: 0, carries: 0, propose_cycles: 0, driver_steps: 0 };
let LANES = ALL_LANES;
let NAMES = LANES.map((l) => l.lane);

async function call(tool, args) {
  if (tool === "create_run") args = { review_contract_version: 0, ...args };
  try {
    return { ok: true, res: await S.tools[tool].run(args) };
  } catch (err) {
    if (err instanceof S.ToolError) return { ok: false, err: err.message };
    throw err;
  }
}

// ---------- the oracle: its own log of what the test did, in the order it did it. No server code, no server state. ----------
class Oracle {
  constructor(diff) {
    this.diff = diff;
    this.t = 0;
    this.F = new Map();
    this.newRun(null);
  }
  newRun(hash) {
    this.cycle = 1;
    this.reviews = [];
    this.pending = new Map();
    this.target = { 1: { t: ++this.t, hash } };
    this.laneOut = false;
  }
  scoped() {
    return this.diff && this.cycle >= 2;
  }
  chain(id) {
    const out = [];
    for (let x = this.F.get(id); x; x = x.parent ? this.F.get(x.parent) : null) out.push(x);
    return out;
  }
  root(id) {
    return this.chain(id).at(-1);
  }
  add(id, rep) {
    this.F.set(id, { id, parent: null, mergedAt: null, reports: [{ ...rep, t: ++this.t, cycle: this.cycle, carried: false }], adj: [], fixes: [], atts: [], proposer: null, hasProposal: false });
  }
  dup(target, rep) {
    this.root(target).reports.push({ ...rep, t: ++this.t, cycle: this.cycle, carried: false });
  }
  link(fid, oid) {
    const f = this.F.get(fid);
    f.parent = this.root(oid).id;
    f.mergedAt = ++this.t;
  }
  adjudicate(target, disp, cycleFixed) {
    const r = this.root(target);
    r.adj.push({ t: ++this.t, disp });
    r.fixes.push({ t: ++this.t, cycle: cycleFixed ?? null });
  }
  attest(target, lane, stance) {
    this.root(target).atts.push({ t: ++this.t, lane, stance });
  }
  lastFix() {
    let best = 0;
    for (const f of this.F.values()) for (const e of f.fixes) if (e.cycle !== null && e.t > best) best = e.t;
    return best;
  }
  // gate_status with a hash-checked revision: the cycle's diff target is declared again while no review lane is out
  gated(hash) {
    const cur = this.target[this.cycle];
    if (this.scoped() && !this.laneOut && (hash !== cur.hash || this.lastFix() > cur.t)) this.target[this.cycle] = { t: ++this.t, hash };
  }
  nextCycle(hash) {
    this.cycle += 1;
    this.laneOut = false;
    this.pending = new Map();
    this.target[this.cycle] = { t: ++this.t, hash };
  }
  assigned(lane) {
    this.laneOut = true;
    const at = ++this.t;
    this.pending.set(lane, this.scoped() ? this.target[this.cycle].t : at); // a diff-scoped lane reads the frozen diff; any other the artifact as dispatched
  }
  returned(lane) {
    if (this.pending.has(lane)) this.reviews.push({ lane, target: this.pending.get(lane) });
    this.pending.delete(lane);
  }
  carry(hash) {
    for (const f of this.F.values()) {
      for (const r of f.reports) r.carried = true;
      if (!f.hasProposal) f.proposer = null;
    }
    this.newRun(hash);
  }
  // the latest adjudication that speaks for a report: made after it, on the finding carrying it or on one it was already merged into
  answer(rep, memberId) {
    const chain = this.chain(memberId);
    let best = null;
    let joined = -Infinity;
    chain.forEach((m, i) => {
      if (i > 0) joined = Math.max(joined, chain[i - 1].mergedAt);
      for (const a of m.adj) if (a.t > rep.t && (i === 0 || joined < a.t) && (!best || a.t > best.t)) best = a;
    });
    return best ? best.disp : null;
  }
  defects() {
    const groups = new Map();
    for (const f of this.F.values()) {
      const r = this.root(f.id).id;
      groups.set(r, [...(groups.get(r) ?? []), f]);
    }
    return [...groups].map(([id, members]) => {
      const reports = members.flatMap((m) => m.reports.map((r) => ({ ...r, answer: this.answer(r, m.id) })));
      const live = reports.filter((r) => !DISMISS.has(r.answer));
      return { id, members, live, adopted: live.some((r) => r.answer === "ADOPTED"), sev: live.reduce((b, r) => Math.max(b, RANK[r.sev]), -1) };
    });
  }
  adopted(id) {
    const rootId = this.root(id).id;
    return this.defects().find((d) => d.id === rootId).adopted;
  }
  // (a): every defect whose highest live report is CRITICAL or MAJOR must be adopted, fixed after its last report,
  // attested FIXED after that fix by a lane that proposed no fix for it, and (unless it is a late finding: a MAJOR
  // every report of which is outside the diff) covered by a returned review pointed at a revision declared after the fix.
  holds() {
    const out = [];
    for (const d of this.defects()) {
      if (!d.live.length || d.sev < RANK.MAJOR) continue;
      if (!d.adopted) {
        out.push({ id: d.id, why: "unadjudicated" });
        continue;
      }
      // fixes and attestations of every member the adjudicator did not reject; plus what was attested on the root
      // since its own dismissal (operations on a merged defect land on its root)
      const rejected = (m) => DISMISS.has(m.adj.at(-1)?.disp);
      const accepted = d.members.filter((m) => !rejected(m));
      const rootF = this.F.get(d.id);
      const atts = [...accepted.flatMap((m) => m.atts), ...(rejected(rootF) ? rootF.atts.filter((a) => a.t > rootF.adj.at(-1).t) : [])];
      const fix = accepted.flatMap((m) => m.fixes).sort((a, b) => a.t - b.t).at(-1);
      if (!fix || fix.cycle === null) {
        out.push({ id: d.id, why: "unresolved: no fix" });
        continue;
      }
      if (d.live.some((r) => r.t > fix.t)) {
        out.push({ id: d.id, why: "unresolved: a report later than the fix" });
        continue;
      }
      const authors = d.members.map((m) => m.proposer).filter(Boolean);
      const att = atts.filter((a) => !authors.includes(a.lane) && a.t > fix.t).sort((a, b) => a.t - b.t).at(-1);
      if (!att || att.stance !== "FIXED") {
        out.push({ id: d.id, why: "unresolved: no FIXED attestation after the fix" });
        continue;
      }
      const outside = d.live.every((r) => r.scope === "outside_diff" && !r.carried && r.t > this.target[r.cycle].t);
      if (this.diff && d.sev === RANK.MAJOR && outside) continue;
      // a diff-scoped review on the last cycle its cap allows (cycle 2 or later) cannot run another blind review: a defect
      // new in this cycle (found in it, or reported again in it after a first fix; a carried one never) and resolved
      // (checked above) is released from the unconfirmed hold and listed as not blind-reviewed
      const firstFix = accepted.flatMap((m) => m.fixes).filter((e) => e.cycle !== null).sort((a, b) => a.t - b.t)[0];
      const newHere = d.live.reduce((lo, r) => Math.min(lo, r.carried ? -Infinity : r.cycle), Infinity) === this.cycle || (firstFix !== undefined && d.live.some((r) => !r.carried && r.cycle === this.cycle && r.t > firstFix.t));
      if (this.diff && this.cycle >= 2 && this.cycle >= CYCLE_CAP && newHere) continue;
      if (!this.reviews.some((rv) => rv.target > fix.t)) out.push({ id: d.id, why: "unconfirmed: no review pointed at a revision declared after the fix" });
    }
    return out;
  }
}

// ---------- one generated run ----------
class Seq {
  constructor(n, r, diff) {
    this.n = n;
    this.r = r;
    this.diff = diff;
    this.dir = path.join(T, "seq", String(n));
    fs.mkdirSync(this.dir, { recursive: true });
    this.plan = path.join(this.dir, "plan.md");
    fs.writeFileSync(this.plan, "# plan\n");
    this.edits = 0;
    this.files = 0;
    this.ids = [];
    this.trace = [];
    this.o = new Oracle(diff);
  }
  edit() {
    fs.appendFileSync(this.plan, `edit ${++this.edits}\n`);
  }
  snap() {
    return this.diff ? { snapshot: sha(this.plan), artifact_path: this.plan } : {};
  }
  fail(msg) {
    failures.push(`seq ${this.n} (${this.diff ? "diff" : "full"}): ${msg} :: last steps ${this.trace.slice(-8).join(" > ")}`);
  }
  async create(carryFrom) {
    const res = await call("create_run", { name: `seq${this.n}`, lanes: LANES, base_dir: this.dir, cycle_cap: CYCLE_CAP, confirmation_scope: this.diff ? "diff" : "full", ...this.snap(), ...(carryFrom ? { carry_from: carryFrom } : {}) });
    if (!res.ok) throw new Error(`create_run: ${res.err}`);
    this.run = res.res.run_id;
  }
  scope() {
    return this.o.scoped() ? { scope: pick(this.r, ["in_diff", "outside_diff", "outside_diff"]) } : {};
  }
  async add(fixed = null) {
    const sev = fixed?.sev ?? pick(this.r, ["CRITICAL", "MAJOR", "MAJOR", "MAJOR", "MINOR", "NOTE"]);
    const lane = fixed ? fixed.lane : this.r() < 0.1 ? null : pick(this.r, NAMES);
    const sc = this.scope();
    const res = await call("ledger_add", { run_id: this.run, severity: sev, description: `defect ${this.ids.length + 1}`, ...(lane ? { lane } : {}), ...sc, ...(fixed || this.r() < 0.5 ? { repro: "r" } : {}) });
    if (res.ok) {
      this.ids.push(res.res.id);
      this.o.add(res.res.id, { sev, scope: sc.scope ?? null, lane });
    }
    return res;
  }
  async dup() {
    const target = pick(this.r, this.ids); // any id: merged findings included
    const sev = pick(this.r, ["CRITICAL", "MAJOR", "MAJOR", "MINOR"]);
    const lane = pick(this.r, NAMES);
    const sc = this.scope();
    const res = await call("ledger_add", { run_id: this.run, severity: sev, description: "again", lane, duplicate_of: target, ...sc });
    if (res.ok) this.o.dup(target, { sev, scope: sc.scope ?? null, lane });
    return res;
  }
  async link(a = pick(this.r, this.ids), b = pick(this.r, this.ids)) {
    const res = await call("link_duplicate", { run_id: this.run, finding_id: a, duplicate_of: b, force: true });
    if (res.ok) this.o.link(a, b);
    return res;
  }
  async adjudicate(args) {
    const res = await call("adjudicate", { run_id: this.run, note: "n", ...(args.disposition === "ADOPTED" ? { evidence: "checked" } : {}), ...args });
    if (res.ok) this.o.adjudicate(args.finding_id, args.disposition, args.cycle_fixed ?? null);
    return res;
  }
  async attest(target, lane, stance) {
    const res = await call("attest", { run_id: this.run, lane, attestations: [{ finding_id: target, stance, evidence: "e" }], force: true });
    if (res.ok) this.o.attest(target, lane, stance);
    return res;
  }
  async gateSnap(args = {}) {
    const s = this.snap();
    const res = await call("gate_status", { run_id: this.run, ...args, ...s });
    if (res.ok && this.diff) this.o.gated(s.snapshot);
    return res;
  }
  promptFile() {
    const p = path.join(this.dir, `prompt-${++this.files}.md`);
    fs.writeFileSync(p, "prompt\n");
    return p;
  }
  async review(lane) {
    const res = await call("assign_task", { run_id: this.run, lane, prompt_file: this.promptFile() });
    if (!res.ok) return res;
    this.o.assigned(lane);
    fs.writeFileSync(res.res.output_file, "ok\nVERDICT: SHIP\n");
    const rr = await call("record_result", { run_id: this.run, lane });
    if (rr.ok && rr.res.status === "returned") this.o.returned(lane);
    return rr;
  }
  async nextCycle(force) {
    const s = this.snap();
    const res = await call("next_cycle", { run_id: this.run, ...(force ? { force: true } : {}), ...s });
    if (res.ok) {
      this.o.nextCycle(s.snapshot ?? null);
      if (res.res.strategy === "propose") stat.propose_cycles++;
    }
    return res;
  }
  async consensus() {
    const res = await call("apply_consensus", { run_id: this.run });
    if (res.ok) {
      for (const id of res.res.adopted) this.o.adjudicate(id, "ADOPTED", null);
      for (const id of res.res.adjudicated_invalid) this.o.adjudicate(id, "ADJUDICATED-INVALID", null);
    }
    return res;
  }
  async carry() {
    const c = await call("close_run", { run_id: this.run, reason: "restart", force: true });
    if (!c.ok) return c;
    await this.create(this.run);
    this.o.carry(this.diff ? sha(this.plan) : null);
    stat.carries++;
    return c;
  }
  // an aux task as next_action asks for it: assign, write the output, record with the args next_action gives
  async auxTask(args, step, withOutput = this.r() > 0.2) {
    const res = await call("assign_task", { ...args, prompt_file: this.promptFile() });
    if (!res.ok) return res;
    const ids = res.res.finding_ids;
    if (args.kind === "propose") {
      for (const id of ids) Object.assign(this.o.root(id), { proposer: args.lane, hasProposal: false });
      if (withOutput) fs.writeFileSync(res.res.output_file, "patch\n"); // one in five comes back empty
    } else {
      const lines = ids.map((id) => `ATTEST ${id}: ${this.o.adopted(id) ? (step < 60 && this.r() < 0.12 ? pick(this.r, ["NOT-FIXED", "PARTIAL"]) : "FIXED") : this.r() < 0.85 ? "CONFIRM" : "REFUTE"} — evidence ${step}`);
      fs.writeFileSync(res.res.output_file, lines.join("\n") + "\n");
    }
    const state = (await call("get_run", { run_id: this.run })).res;
    const w = S.nextActions(state).waiting.find((x) => x.task_id === res.res.task_id);
    if (!w) return { ok: false, err: `next_action does not list aux task ${res.res.task_id} as waiting` };
    const rr = await call("record_result", w.then.args);
    if (rr.ok && args.kind === "propose") for (const id of rr.res.applied) this.o.root(id).hasProposal = true;
    if (rr.ok && args.kind === "attest")
      for (const a of rr.res.applied) {
        const [id, stance] = a.split(":");
        if (["FIXED", "PARTIAL", "NOT-FIXED"].includes(stance)) this.o.attest(id, args.lane, stance);
      }
    return rr;
  }
  // Two-lane runs start with one defect found by both lanes, each lane the author of a proposed fix for it, in a
  // propose cycle: once its fix lands nobody in the run may attest it, and next_action has to ask for a new lane.
  async bothLanesAuthors() {
    const steps = [];
    const a = (await this.add({ sev: "MAJOR", lane: "muse" })).res.id;
    steps.push("add");
    const b = (await this.add({ sev: "MAJOR", lane: "claude" })).res.id;
    steps.push("add", `consensus${(await this.consensus()).ok ? "" : "(refused)"}`);
    for (const [lane, id] of [["claude", a], ["muse", b]]) steps.push(`propose${(await this.auxTask({ run_id: this.run, lane, kind: "propose", finding_ids: [id] }, 0, true)).ok ? "" : "(refused)"}`);
    steps.push(`link${(await this.link(b, a)).ok ? "" : "(refused)"}`, `next_cycle${(await this.nextCycle(true)).ok ? "" : "(refused)"}`);
    await this.add({ sev: "MAJOR", lane: "muse" });
    steps.push("add", `consensus${(await this.consensus()).ok ? "" : "(refused)"}`, `next_cycle${(await this.nextCycle(true)).ok ? "" : "(refused)"}`);
    return steps;
  }
  async randomOp() {
    const r = this.r;
    const x = r();
    const id = () => pick(r, this.ids);
    let name;
    let res;
    if (!this.ids.length || x < 0.2) (name = "add"), (res = await this.add());
    else if (x < 0.32) (name = "duplicate_of"), (res = await this.dup());
    else if (x < 0.4) (name = "link"), (res = await this.link());
    else if (x < 0.46) (name = "adopt"), (res = await this.adjudicate({ finding_id: id(), disposition: "ADOPTED", force: true }));
    else if (x < 0.6) (name = "fix"), this.edit(), (res = await this.adjudicate({ finding_id: id(), disposition: "ADOPTED", force: true, cycle_fixed: this.o.cycle }));
    else if (x < 0.65) (name = "dismiss"), (res = await this.adjudicate({ finding_id: id(), disposition: pick(r, ["ADJUDICATED-INVALID", "STALE"]), force: true }));
    else if (x < 0.79) (name = "attest"), (res = await this.attest(id(), pick(r, NAMES), pick(r, ["FIXED", "FIXED", "FIXED", "FIXED", "PARTIAL", "NOT-FIXED"])));
    else if (x < 0.84) (name = "gate_status"), (res = await this.gateSnap());
    else if (x < 0.93) (name = "review"), (res = await this.review(pick(r, NAMES)));
    else if (x < 0.955) (name = "consensus"), (res = await this.consensus());
    else if (x < 0.975) (name = "propose"), (res = await this.auxTask({ run_id: this.run, lane: pick(r, NAMES), kind: "propose", finding_ids: [id()], force: true }, 0));
    else if (x < 0.99) (name = "next_cycle"), (res = await this.nextCycle(true));
    else (name = "carry_from"), (res = await this.carry());
    stat.ops[name] = (stat.ops[name] ?? 0) + 1;
    if (!res.ok) stat.refused++;
    return `${name}${res.ok ? "" : "(refused)"}`;
  }
  // after every step: (a) the gate against the oracle, per defect and as a whole; (b) next_action is never empty
  async check(label) {
    this.trace.push(label);
    stat.steps++;
    const state = (await call("get_run", { run_id: this.run })).res;
    const g = S.computeGate(state);
    const na = S.nextActions(state);
    const holds = this.o.holds();
    if (holds.length) stat.oracle_holds++;
    if (g.gate === "OPEN") {
      stat.open_seen++;
      if (holds.length) this.fail(`gate OPEN after ${label} while ${holds.map((h) => `${h.id} ${h.why}`).join("; ")}`);
    }
    for (const h of holds) {
      const named = h.why === "unadjudicated" ? g.unadjudicated_must_fix.includes(h.id) : h.why.startsWith("unresolved") ? g.unresolved_must_fix.some((x) => x.startsWith(`${h.id}(`)) : g.unconfirmed_must_fix.includes(h.id);
      if (!named) this.fail(`after ${label} the gate does not hold ${h.id} for "${h.why}" (gate ${g.gate}; unadjudicated ${g.unadjudicated_must_fix}; unresolved ${g.unresolved_must_fix}; unconfirmed ${g.unconfirmed_must_fix})`);
    }
    if (state.status === "open" && g.gate !== "OPEN" && na.now.length + na.waiting.length === 0) this.fail(`next_action is empty after ${label} with the gate ${g.gate}: ${g.reasons.join("; ").slice(0, 300)}`);
    if (na.last_resort) stat.last_resort++;
    // the last-resort branch itself, asked directly in every state where the gate is not OPEN: it always has a well-formed step
    if (state.status === "open" && g.gate !== "OPEN") {
      const lr = S.lastResort(state, g);
      stat.last_resort_asked++;
      if (!lr.length || !lr.every((x) => (x.tool && x.args?.run_id === state.run_id && x.why) || (x.edit && x.then?.tool))) this.fail(`the last-resort branch has no well-formed step after ${label}: ${JSON.stringify(lr).slice(0, 300)}`);
    }
    return { state, g, na };
  }
  // do only what next_action says, until it says close_run
  async drive(max) {
    for (let i = 0; i < max; i++) {
      const { state, g, na } = await this.check(`drive${i}`);
      if (state.status !== "open") return "closed";
      const step = na.now[0];
      if (!step) return na.waiting.length ? "waiting on a task nobody started" : "stuck";
      stat.driver_steps++;
      let res;
      if (step.edit) this.edit(), (res = await this.adjudicate(step.then.args));
      else if (step.tool === "assign_task" && !step.args.kind) res = await this.review(step.args.lane);
      else if (step.tool === "assign_task") res = await this.auxTask(step.args, i);
      else if (step.tool === "apply_consensus") res = await this.consensus();
      else if (step.tool === "adjudicate") res = await this.adjudicate({ ...step.args, disposition: this.r() < 0.8 ? "ADOPTED" : "ADJUDICATED-INVALID" });
      else if (step.tool === "gate_status") res = await this.gateSnap();
      else if (step.tool === "next_cycle") res = await this.nextCycle(false);
      else if (step.tool === "abandon_lane") (res = await call("abandon_lane", step.args)), res.ok && (this.o.laneOut = true);
      else if (step.tool === "add_lane") (res = await call("add_lane", { ...step.args, lane: `codex-x${++stat.add_lane}` }));
      else if (step.tool === "close_run") {
        res = await call("close_run", step.args);
        if (res.ok) {
          stat[g.gate === "OPEN" ? "closed_open" : "closed_held"]++;
          if (g.gate === "OPEN" && this.o.holds().length) this.fail("closed with the gate OPEN while the oracle holds a defect");
          return "closed";
        }
      } else return `unknown step ${JSON.stringify(step).slice(0, 120)}`;
      this.trace.push(`${step.edit ? "edit+adjudicate" : step.tool}${step.args?.kind ? `:${step.args.kind}` : ""}${res.ok ? "" : "(refused)"}`);
      if (!res.ok) return `a step next_action gave was refused: ${JSON.stringify(step).slice(0, 160)} -> ${res.err.slice(0, 200)}`;
    }
    return "no end after " + max + " steps";
  }
}

for (const n of PICKED) {
  const r = rng(424200 + n);
  LANES = n % 5 === 4 ? ALL_LANES.slice(0, 2) : ALL_LANES; // one run in five has two lanes: both can end up as authors of a fix
  NAMES = LANES.map((l) => l.lane);
  const seq = new Seq(n, r, n % 3 !== 2);
  await seq.create(null);
  await seq.check("create");
  if (LANES.length === 2) for (const label of await seq.bothLanesAuthors()) await seq.check(label);
  const ops = (LANES.length === 2 ? 2 : 6) + Math.floor(r() * (LANES.length === 2 ? 8 : 26));
  for (let i = 0; i < ops; i++) await seq.check(await seq.randomOp());
  const end = await seq.drive(160);
  if (end !== "closed") seq.fail(`the driver did not reach close_run: ${end}`);
}
console.log(`sequences=${SEQUENCES} failures=${failures.length}`);
console.log(`stat=${JSON.stringify(stat)}`);
for (const f of failures.slice(0, 6)) console.log("FAILURE " + f);
console.log("meaningful=" + (stat.open_seen > 3 && stat.closed_open > 3 && stat.oracle_holds > 100 && stat.carries >= 2 && stat.propose_cycles >= 3 && stat.add_lane > 0 && stat.last_resort_asked > 100 && ["add", "duplicate_of", "link", "adopt", "fix", "dismiss", "attest", "gate_status", "review", "consensus", "propose", "next_cycle", "carry_from"].every((k) => stat.ops[k] >= 2)));
EOF
)
check "5 generated sequences (picked from a full 60): after every step the gate holds every defect the oracle's own event log says is unresolved or unconfirmed, is never OPEN while one is, and next_action is never empty; every run is driven to close_run by next_action alone" "sequences=5 failures=0" "$OUT"
check "…the sequences exercise every operation, carry_from, propose cycles and a fix nobody in the run may attest, the last-resort branch answers in every state, and many runs do reach an OPEN gate" "meaningful=true" "$OUT"
print -r -- "$OUT" | grep -E '^(stat)=' | cut -c1-600
print -r -- "$OUT" | grep -E '^FAILURE' | cut -c1-900

print "== D. a sample of the property cases through the real server over stdio =="
OUT=$(js <<'EOF'
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
const { rng, pick, shuffle, genCase, expected } = await import(process.env.T + "/lib.mjs");
const T = process.env.T;
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
// a real MCP client: one server process, newline-delimited JSON-RPC over its stdin/stdout
const proc = spawn(process.execPath, [process.env.RT_SERVER], { stdio: ["pipe", "pipe", "pipe"] });
let buf = "";
let stderr = "";
let nextId = 1;
const waiters = new Map();
proc.stderr.on("data", (d) => (stderr += d));
proc.stdout.on("data", (d) => {
  buf += d;
  for (let i; (i = buf.indexOf("\n")) >= 0; ) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    waiters.get(m.id)?.(m);
    waiters.delete(m.id);
  }
});
const rpc = (method, params) => new Promise((resolve) => (waiters.set(nextId, resolve), proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }) + "\n")));
await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } });
let calls = 0;
const call = async (tool, args) => {
  if (tool === "create_run") args = { review_contract_version: 0, ...args };
  calls++;
  const m = await rpc("tools/call", { name: tool, arguments: args });
  if (m.error) throw new Error(`${tool}: ${m.error.message}`);
  const text = m.result.content[0].text;
  return m.result.isError ? { ok: false, err: text } : { ok: true, res: JSON.parse(text) };
};
const must = async (tool, args) => {
  const r = await call(tool, args);
  if (!r.ok) throw new Error(`${tool} refused: ${r.err}`);
  return r.res;
};
const LANES = [{ lane: "claude", role: "verify" }, { lane: "muse", role: "discover" }, { lane: "grok", role: "discover" }, { lane: "codex", role: "discover" }];
const CASES = 2, REALISATIONS = 3;
const bad = [];
const paths = { dup: 0, link_in: 0, link_out: 0, fallback: 0, deferred: 0 };
let dirs = 0;

async function realise(c, r) {
  const dir = path.join(T, "stdio", String(++dirs));
  fs.mkdirSync(dir, { recursive: true });
  const plan = path.join(dir, "plan.md");
  let edits = 0;
  const edit = () => fs.appendFileSync(plan, `edit ${++edits}\n`);
  fs.writeFileSync(plan, "# plan\n");
  const snap = () => ({ snapshot: sha(plan), artifact_path: plan });
  const run = (await must("create_run", { name: "p", lanes: LANES, base_dir: dir, cycle_cap: 8, ...snap() })).run_id;
  let cycle = 1;
  const deferred = [];
  // a link put off past the fix is still made before its cycle is left: the convergence entry is taken at next_cycle
  const flush = async () => {
    for (const link of shuffle(r, deferred.splice(0))) await link();
  };
  const next = async () => (await flush(), edit(), await must("next_cycle", { run_id: run, force: true, ...snap() }), cycle++);
  const lanes = async () => {
    for (const { lane } of LANES) {
      const p = path.join(dir, `p-${lane}-${cycle}.md`);
      fs.writeFileSync(p, "prompt\n");
      const a = await must("assign_task", { run_id: run, lane, prompt_file: p });
      fs.writeFileSync(a.output_file, "ok\nVERDICT: SHIP\n");
      await must("record_result", { run_id: run, lane });
    }
  };
  let first = null;
  const rootOf = async (id) => {
    const fs_ = (await must("get_run", { run_id: run })).findings;
    let x = fs_.find((f) => f.id === id);
    while (x.merged_into) x = fs_.find((f) => f.id === x.merged_into);
    return x.id;
  };
  const fresh = async (rep) => (await must("ledger_add", { run_id: run, severity: rep.severity, description: `report ${rep.key}`, lane: rep.lane, scope: rep.scope })).id;
  const arrive = async (rep) => {
    if (!first) return void (first = await fresh(rep));
    let p = pick(r, ["dup", "link_in", "link_out"]);
    if (p === "dup") {
      const d = await call("ledger_add", { run_id: run, severity: rep.severity, description: `report ${rep.key}`, lane: rep.lane, scope: rep.scope, duplicate_of: pick(r, [first, await rootOf(first)]) });
      if (d.ok) return void paths.dup++;
      (p = "link_in"), paths.fallback++; // the lane already has a report on it: the same report as a finding of its own, linked
    }
    const id = await fresh(rep);
    const link = async () => {
      const a = await rootOf(id);
      const b = await rootOf(first);
      if (a === b) return;
      if (p === "link_out" && (await call("link_duplicate", { run_id: run, finding_id: b, duplicate_of: a, force: true })).ok) return void paths.link_out++;
      if ((await call("link_duplicate", { run_id: run, finding_id: a, duplicate_of: b, force: true })).ok) return void paths.link_in++;
      await must("link_duplicate", { run_id: run, finding_id: b, duplicate_of: a, force: true }); // a already carries merged findings: the other direction
      paths.link_out++;
    };
    if (r() < 0.5) await link();
    else (paths.deferred++, deferred.push(link));
  };
  await lanes(); // cycle 1: a clean blind review
  await next(); // cycle 2: diff-scoped
  for (const rep of shuffle(r, c.reports.filter((x) => x.before))) await arrive(rep);
  if (c.hasFix) {
    edit();
    await must("adjudicate", { run_id: run, finding_id: first, disposition: "ADOPTED", evidence: "checked", force: true, note: "fixed", cycle_fixed: cycle });
    await must("attest", { run_id: run, lane: "claude", attestations: [{ finding_id: first, stance: "FIXED", evidence: "e" }] });
  }
  for (const rep of shuffle(r, c.reports.filter((x) => !x.before && x.cycle === 2))) await arrive(rep);
  if (c.reports.some((x) => x.cycle === 3)) {
    await next();
    for (const rep of shuffle(r, c.reports.filter((x) => !x.before && x.cycle === 3))) await arrive(rep);
  }
  await flush();
  const reportCycles = cycle;
  if (c.review === "after_all") await next();
  await lanes(); // every lane returns in the final cycle, so the gate depends on the ledger alone
  const g = await must("gate_status", { run_id: run });
  const conv = (await must("next_cycle", { run_id: run, force: true, ...snap() })).convergence;
  return {
    cycleNow: cycle,
    got: {
      open: g.gate === "OPEN",
      unadjudicated: g.unadjudicated_must_fix.length,
      not_fixed: g.unresolved_must_fix.filter((x) => x.includes("fix not landed")).length,
      late: g.late_findings.length,
      holding: g.reasons.some((x) => x.includes("their fixes have had no blind review")) ? 1 : 0,
      uncovered: g.unconfirmed_must_fix.length,
      conv: conv.slice(0, reportCycles).map((x) => ({ n: x.new_must_fix_findings, o: x.outside_diff_must_fix ?? 0 })),
    },
    reportCycles,
  };
}

for (let i = 0; i < CASES; i++) {
  // through the tools a re-report belongs to the cycle it is made in: all reports before the fix in cycle 2, later ones in 2 or 3
  const c = genCase(rng(5100 + i), { low: 2, fixCycle: 2, high: 3 });
  for (let j = 0; j < REALISATIONS; j++) {
    const { got, cycleNow, reportCycles } = await realise(c, rng(660000 + i * 17 + j));
    const covered = c.hasFix && (c.review === "after_all" || cycleNow > 2);
    const e = expected(c, cycleNow, covered, Array.from({ length: reportCycles }, (_, k) => k + 1), { asRecorded: true });
    const want = { open: e.open, unadjudicated: e.unadjudicated, not_fixed: e.not_fixed, late: e.late, holding: e.holding, uncovered: e.uncovered, conv: e.conv };
    if (JSON.stringify(want) !== JSON.stringify(got)) bad.push(`case ${i} realisation ${j}: want ${JSON.stringify(want)} got ${JSON.stringify(got)} :: ${JSON.stringify(c)}`);
  }
}
proc.stdin.end();
console.log(`cases=${CASES} realisations=${CASES * REALISATIONS} mismatches=${bad.length} calls=${calls}`);
console.log(`paths=${JSON.stringify(paths)}`);
for (const b of bad.slice(0, 5)) console.log("MISMATCH " + b);
console.log("stderr=" + JSON.stringify(stderr.slice(0, 300)));
EOF
)
check "2 generated cases x 3 arrival orders and paths through the real tools: the gate, late_findings, the hold lists and the convergence entries all equal the value computed from the case" "cases=2 realisations=6 mismatches=0" "$OUT"
check "…with nothing on the server's stderr" 'stderr=""' "$OUT"
print -r -- "$OUT" | grep -E '^(paths|MISMATCH)' | cut -c1-900

print "== E. a tracker written by the 1.9.0 server (no sequence numbers, no review targets) loads, gates and advances =="
rt_start $RT_SERVER $T/stderr.log
trap rt_stop EXIT
sha() { shasum -a 256 "$1" | cut -d' ' -f1; }
# the fixture: a diff-scoped plan review at rest in cycle 2, driven on the 1.9.0 server (lane/c 9493848): a cycle-1 fix
# reopened by a cycle-2 re-report (1.9 cleared cycle_fixed and kept a reopens[] record), a late finding, a merged
# duplicate with an independent report, all lanes returned. Its paths point at /tmp/rt-gate-model/legacy.
L=$T/legacy
mkdir -p $L/review-run/snapshots $L/review-run/c3
# the fixture names the directory it was recorded in; point it at this run's (the pattern is built so the harness's path rewriting leaves it alone)
FIXDIR=/tmp; FIXDIR+=/rt-gate-model
sed "s#$FIXDIR/legacy#$L#g" $TD/fixtures/tracker-1.9.0-legacy.json > $L/review-run/tracker.json
LR=$(jq -r .run_id $L/review-run/tracker.json)
print "# plan\n1. add the table\n2. backfill rows\n3. switch reads\n" > $L/plan.md; cp $L/plan.md $L/review-run/snapshots/$(sha $L/plan.md).md
print "# plan\n1. add the table\n2. backfill rows in batches of 500\n3. wait for the backfill, then switch reads\n" > $L/plan.md; cp $L/plan.md $L/review-run/snapshots/$(sha $L/plan.md).md
print "# plan\n1. add the table with an index on user_id\n2. backfill rows in batches of 100\n3. wait for the backfill, then switch reads\n" > $L/plan.md; H3=$(sha $L/plan.md); cp $L/plan.md $L/review-run/snapshots/$H3.md
jq --arg r $LR --arg p $L/review-run/tracker.json --arg b $L '. + {($r): {name:"legacy", mode:"adversary", base_dir:$b, state_path:$p, created_at:"2026-11-10T04:19:05.683Z", status:"open"}}' $RT_INDEX > $T/state/idx.tmp && mv $T/state/idx.tmp $RT_INDEX
checkeq "the fixture is what the 1.9.0 server wrote: no event order, no review targets, no fix log" '["1.9.0",null,null,null,null]' "$(jq -c '[.server_version,.event_seq,.review_targets,.findings[0].seq,.findings[0].fix_log]' $L/review-run/tracker.json)"
checkeq "…and its recorded plan revisions are on disk" "$H3" "$(jq -r '.gated_snapshots["2"]' $L/review-run/tracker.json)"
OUT=$(rt get_run "{\"run_id\":\"$LR\"}")
checkeq "it loads: every event has a place in the order" '[true,true,true,true,true]' "$(print -r -- "$OUT" | jq -c '[(.event_seq > 0), ([.findings[].seq] | all(. > 0)), ([.findings[].attestations[].seq] | all(. > 0)), ([.lanes[].results[].target.seq] | all(. > 0)), (.review_targets["2"].seq > 0)]')"
OUT=$(rt gate_status "{\"run_id\":\"$LR\"}")
# golden: what the 1.9.0 server itself answered for this file (recorded when the fixture was written)
checkeq "it gates exactly as the 1.9.0 server gated it" '{"gate":"HELD","reasons":["cycle 2 adopted 2 new CRITICAL/MAJOR (F-001, F-005): their fixes have had no blind review — next_cycle for a confirmation round","1 ADOPTED CRITICAL/MAJOR not verified fixed: F-001(adopted, fix not landed)"],"unresolved_must_fix":["F-001(adopted, fix not landed)"],"new_must_fix_this_cycle":["F-001","F-004","F-005"],"late":["F-004"]}' "$(print -r -- "$OUT" | jq -c '{gate,reasons,unresolved_must_fix,new_must_fix_this_cycle,late:[.late_findings[].id]}')"
checkeq "…the cycle-1 CRITICAL is confirmed by the cycle-2 review; the cycle-2 fix is not yet" '["F-005"]' "$(print -r -- "$OUT" | jq -c .unconfirmed_must_fix)"
checkeq "next_action has the step: fix the reopened finding" '["fix","F-001"]' "$(rt next_action "{\"run_id\":\"$LR\"}" | jq -c '[.phase,.now[0].then.args.finding_id]')"
rt adjudicate "{\"run_id\":\"$LR\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":2,\"note\":\"batch size on the retry path\"}" >/dev/null
checkeq "the first write stores the derived order; new events continue it" 'true' "$(jq -c '(.findings[0].fix_log[-1].seq == .event_seq) and (.findings[0].fix_log[-1].seq > ([.findings[].seq] | max))' $L/review-run/tracker.json)"
rt attest "{\"run_id\":\"$LR\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"checked\"}],\"force\":true}" >/dev/null
check "fixed and attested: only the confirmation hold is left" '"reasons":["cycle 2 adopted 2 new CRITICAL/MAJOR (F-001, F-005): their fixes have had no blind review — next_cycle for a confirmation round"]' "$(rt gate_status "{\"run_id\":\"$LR\"}" | jq -c '{reasons}')"
checkeq "a re-report aimed at the merged finding lands on its original (F-006 was merged into F-005 by the 1.9.0 server)" '["F-005","F-006"]' "$(rt ledger_add "{\"run_id\":\"$LR\",\"severity\":\"MAJOR\",\"description\":\"the lock timeout again\",\"lane\":\"claude\",\"duplicate_of\":\"F-006\",\"scope\":\"in_diff\"}" | jq -c '[.finding_id,.resolved_from]')"
rt adjudicate "{\"run_id\":\"$LR\",\"finding_id\":\"F-005\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":2,\"note\":\"timeout raised\"}" >/dev/null
rt attest "{\"run_id\":\"$LR\",\"lane\":\"muse\",\"attestations\":[{\"finding_id\":\"F-005\",\"stance\":\"FIXED\",\"evidence\":\"checked\"}]}" >/dev/null
OUT=$(rt next_cycle "{\"run_id\":\"$LR\",\"snapshot\":\"$H3\",\"artifact_path\":\"$L/plan.md\"}")
# golden: the 1.9.0 server's own next_cycle on this state gave cycle 3, strategy propose and these convergence entries
checkeq "it advances, with the convergence entries the 1.9.0 server computed" '{"cycle":3,"strategy":"propose","convergence":[{"cycle":1,"new_must_fix_findings":2},{"cycle":2,"new_must_fix_findings":2,"outside_diff_must_fix":1}]}' "$(print -r -- "$OUT" | jq -c '{cycle,strategy,convergence:[.convergence[] | {cycle,new_must_fix_findings} + (if .outside_diff_must_fix then {outside_diff_must_fix} else {} end)]}')"
for l in claude muse; do print x > $L/$l-3.md; rt assign_task "{\"run_id\":\"$LR\",\"lane\":\"$l\",\"prompt_file\":\"$L/$l-3.md\"}" >/dev/null; print "ok\nVERDICT: SHIP" > $L/review-run/c3/$l-a1.md; rt record_result "{\"run_id\":\"$LR\",\"lane\":\"$l\"}" >/dev/null; done
OUT=$(rt gate_status "{\"run_id\":\"$LR\"}")
checkeq "the confirmation cycle's review covers the fixes: the gate opens, the late finding listed" '["OPEN",[],["F-004"]]' "$(print -r -- "$OUT" | jq -c '[.gate,.unconfirmed_must_fix,[.late_findings[].id]]')"
checkeq "next_action closes the run" 'close_run' "$(rt next_action "{\"run_id\":\"$LR\"}" | jq -r '.now[0].tool')"
check "no server stderr" '0' "$(grep -vc '^$' $T/stderr.log 2>/dev/null || echo 0)"

print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
