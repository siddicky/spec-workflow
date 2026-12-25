// gate-model — the plan-review gate's model of defects. Pure: plain state in, plain data out, no file or process
// access, so every rule here can be tested in-process (test/test-gate-model.sh).
//
// Why this module exists. A defect reaches the ledger by several paths: an original finding, an independent
// re-report (ledger_add duplicate_of), a merge of one finding into another (link_duplicate), a carry from an earlier
// run. Decisions that read fields off the surviving finding see a report or not depending on the path it took. So
// nothing decides from a raw finding any more. Three rules, each in one place:
//
//  1. One total order of ledger events (state.event_seq, stamped on every report, adjudication, fix, attestation,
//     merge, review-target declaration and review assignment), and ONE derived view per defect (defectViews): the
//     flat list of every report of it, whatever path it took, and its state derived from those reports plus the
//     adjudication, fix and attestation events of every finding merged into it. The gate, the convergence count,
//     late findings and next_action read only that view.
//  2. A fix is confirmed only by a returned review that was pointed at a revision declared after the fix
//     (review targets; gateHolds.uncovered).
//  3. next_action is total (the server's last-resort branch reads gateHolds).
//
// Vocabulary
//  - member: a finding in a defect's merge tree (the live root and everything merged into it, recursively).
//  - report: an original finding's own report, or an independent_reports entry. Entries with from_finding are copies
//    link_duplicate keeps for the consensus rules; the merged finding itself is a member, so they are skipped here.
//  - answer of a report: the latest adjudication that speaks for it: one made after the report, on the finding that
//    carries it or on a finding it had already been merged into at that time. A report answered ADJUDICATED-INVALID
//    or STALE is rejected (it says nothing); every other report is live.
//  - a defect is ADOPTED when a live report is answered ADOPTED; unadjudicated when it has live reports and none is;
//    dismissed when it has no live report. So merging in either direction, or re-reporting a dismissed finding,
//    can never hide a report: an unanswered report always leaves the defect at least unadjudicated.

export const SEV_RANK = { CRITICAL: 3, MAJOR: 2, MINOR: 1, NOTE: 0 };
const FIX_STANCES = new Set(["FIXED", "PARTIAL", "NOT-FIXED"]);
const DISMISSALS = new Set(["ADJUDICATED-INVALID", "STALE"]);
const VOTING_ROLES = new Set(["verify", "discover", "adversary"]);
// The lane name of an operator's acceptance of a landed fix (tools.accept_fix): it stands in for a FIXED attestation
// and is told apart by this name wherever a verdict is read.
export const OPERATOR_LANE = "operator";
const isOperatorFix = (a) => a.lane === OPERATOR_LANE && a.stance === "FIXED";
const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
const LATE = Number.MAX_SAFE_INTEGER; // "after everything on record" for a legacy adjudication with no stamp

// ---------- the event order ----------

export function nextSeq(state) {
  state.event_seq = num(state.event_seq) + 1;
  return state.event_seq;
}

// State written before sequence numbers: derive the order once, from cycle plus timestamp, and stamp it. Within a
// cycle the old cycle-granular rules are reproduced exactly: review assignments, then reports, then fixes, then
// attestations (a report reopened a fix only from a later cycle; an attestation counted from the fix's cycle on; a
// review confirmed only fixes of earlier cycles). Adjudications carry no cycle, so they go last: an adjudication
// answered everything then on record. Merged members: an ADOPTED one before its root (the root spoke for it), a
// rejected one after (a rejected report never reopened anything). Returns true when it stamped.
export function stampLegacyOrder(state) {
  if (Number.isFinite(state.event_seq)) return false;
  const ev = [];
  let n = 0;
  const add = (cycle, rank, ts, set) => ev.push({ cycle: num(cycle), rank, ts: typeof ts === "string" ? ts : "", n: n++, set });
  const diffOf = (c) => state.cycle_diffs?.[String(c)] ?? null;
  const targetOf = (c, s) => ({ snapshot: diffOf(c)?.to ?? state.snapshots?.[String(c)] ?? null, from: diffOf(c)?.from ?? null, to: diffOf(c)?.to ?? null, seq: s });
  state.review_targets ??= {};
  if (Number.isInteger(state.cycle)) add(state.cycle, -1, "", (s) => (state.review_targets[String(state.cycle)] ??= targetOf(state.cycle, s)));
  const lanes = state.lanes && !Array.isArray(state.lanes) ? Object.values(state.lanes) : [];
  for (const l of lanes) {
    for (const r of l.results ?? [])
      add(r.cycle, 0, r.returned_at, (s) => {
        r.assigned_seq ??= s;
        r.target ??= targetOf(r.cycle, s);
      });
    if (l.task)
      add(state.cycle, 0, l.task.assigned_at, (s) => {
        l.task.seq ??= s;
        l.task.target ??= targetOf(state.cycle, s);
      });
  }
  for (const f of state.findings ?? []) {
    add(f.cycle_added, 1, "", (s) => (f.seq ??= s));
    for (const r of f.independent_reports ?? []) add(r.cycle, 1, r.ts, (s) => (r.seq ??= s));
    if (f.proposal) add(f.proposal.cycle, 1, f.proposal.ts, (s) => (f.proposal.seq ??= s));
    const log = [];
    let lastSet = null;
    for (const h of f.adjudication_history ?? [])
      if (Number.isInteger(h.cycle_fixed)) {
        lastSet = h.cycle_fixed;
        add(h.cycle_fixed, 2, `0${h.ts ?? ""}`, (s) => log.push({ seq: s, cycle: h.cycle_fixed }));
      }
    if (Number.isInteger(f.cycle_fixed)) add(f.cycle_fixed, 2, "1", (s) => log.push({ seq: s, cycle: f.cycle_fixed }));
    else if (lastSet !== null) add(lastSet, 2, "2", (s) => log.push({ seq: s, cycle: null })); // an earlier fix, cleared since
    if (!Array.isArray(f.fix_log)) f.fix_log = log;
    for (const a of f.attestations ?? []) add(a.cycle, 3, a.ts, (s) => (a.seq ??= s));
    if (f.merged_into) f.merged_seq ??= 0;
    if (f.disposition) add(LATE, !f.merged_into ? 5 : DISMISSALS.has(f.disposition) ? 6 : 4, "", (s) => (f.adjudicated_seq ??= s));
  }
  ev.sort((a, b) => a.cycle - b.cycle || a.rank - b.rank || (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0) || a.n - b.n);
  ev.forEach((e, i) => e.set(i + 1));
  for (const f of state.findings ?? []) f.fix_log.sort((a, b) => a.seq - b.seq);
  state.event_seq = ev.length;
  return true;
}

// create_run carry_from: every cycle number of a carried finding moves below this run's cycle 1 and every sequence
// number below this run's first event, order kept. ONE function rebases them all; a new cycle- or seq-numbered
// field on a finding goes here too. The source's own cycle numbers stay as metadata (carried_cycles, source_cycle,
// source_cycle_fixed).
export function rebaseCarried(f, cycleShift, seqShift) {
  const shc = (c) => (Number.isInteger(c) ? c + cycleShift : c);
  const shs = (s) => (Number.isFinite(s) ? s + seqShift : s);
  f.carried_cycles = { cycle_added: f.cycle_added ?? null, cycle_fixed: f.cycle_fixed ?? null };
  f.cycle_added = shc(f.cycle_added);
  f.cycle_fixed = shc(f.cycle_fixed);
  f.seq = shs(f.seq);
  f.adjudicated_seq = shs(f.adjudicated_seq);
  f.merged_seq = shs(f.merged_seq);
  for (const rec of [...(f.attestations ?? []), ...(f.independent_reports ?? []), ...(f.reopens ?? []), ...(f.proposal ? [f.proposal] : [])]) {
    rec.source_cycle = rec.cycle;
    rec.cycle = shc(rec.cycle);
    rec.seq = shs(rec.seq);
  }
  for (const h of f.adjudication_history ?? []) {
    h.source_cycle_fixed = h.cycle_fixed ?? null;
    h.cycle_fixed = shc(h.cycle_fixed);
  }
  for (const e of f.fix_log ?? []) {
    e.cycle = shc(e.cycle);
    e.seq = shs(e.seq);
  }
  return f;
}

// ---------- recording events (the only writers of the ordered fields) ----------

export function newFinding(state, fields) {
  const f = {
    cycle_added: state.cycle,
    scope: null,
    lane: null,
    ref: null,
    fix: null,
    repro: null,
    adoption_evidence: null,
    disposition: null,
    disposition_note: null,
    cycle_fixed: null,
    adjudication_history: [],
    attestations: [],
    independent_reports: [],
    merged_into: null,
    proposed_by: null,
    proposal: null,
    variant_id: null,
    carried_from: null,
    reopens: [],
    fix_log: [],
    ...fields,
    seq: nextSeq(state),
  };
  state.findings.push(f);
  return f;
}

export function recordReport(state, root, report) {
  const rec = { ...report, seq: nextSeq(state) };
  root.independent_reports.push(rec);
  return rec;
}

// Every adjudication is an event: it answers the reports then on record, and it states the fix (cycle_fixed, or
// null: no fix landed).
export function recordAdjudication(state, f, disposition, cycleFixed = null) {
  f.disposition = disposition;
  f.adjudicated_seq = nextSeq(state);
  f.cycle_fixed = Number.isInteger(cycleFixed) ? cycleFixed : null;
  (f.fix_log ??= []).push({ seq: nextSeq(state), cycle: f.cycle_fixed });
  return f;
}

export function recordAttestation(state, f, att) {
  const rec = { ...att, seq: nextSeq(state) };
  f.attestations.push(rec);
  return rec;
}

export function recordMerge(state, f, into) {
  f.merged_into = into.id;
  f.merged_seq = nextSeq(state);
  return f;
}

// The revision a cycle's lanes are pointed at. A diff-scoped cycle freezes it when it is declared (next_cycle, or
// gate_status before any lane is out): the lanes diff stored copies. A cycle that reviews the whole artifact has no
// frozen copy: a lane reads the artifact when it is dispatched (assignmentTarget).
export function declareReviewTarget(state, cycle, { snapshot = null, from = null, to = null } = {}) {
  state.review_targets ??= {};
  state.review_targets[String(cycle)] = { snapshot, from, to, seq: nextSeq(state) };
  return state.review_targets[String(cycle)];
}

// What a review assigned now is pointed at, and since when: stored on the task and copied to its result.
export function assignmentTarget(state, { diffScoped, snapshot = null }) {
  const assigned = nextSeq(state);
  const t = state.review_targets?.[String(state.cycle)] ?? null;
  if (diffScoped && t) return { assigned_seq: assigned, target: { snapshot: t.snapshot, from: t.from, to: t.to, seq: t.seq } };
  return { assigned_seq: assigned, target: { snapshot, from: null, to: null, seq: assigned } };
}

// ---------- the derived view ----------

function treeOf(findings) {
  const byId = new Map(findings.map((f) => [f.id, f]));
  const chains = new Map(); // id -> [member, parent, ..., live root]
  for (const f of findings) {
    const chain = [f];
    const seen = new Set([f.id]);
    let x = f;
    while (x.merged_into && byId.has(x.merged_into) && !seen.has(x.merged_into)) {
      x = byId.get(x.merged_into);
      seen.add(x.id);
      chain.push(x);
    }
    chains.set(f.id, chain);
  }
  return { byId, chains };
}

// Follow merged_into to the surviving finding. Every ledger operation that targets a finding resolves here first.
export function liveRoot(findings, id) {
  const byId = new Map(findings.map((f) => [f.id, f]));
  let x = byId.get(id);
  if (!x) return null;
  const seen = new Set([x.id]);
  while (x.merged_into && byId.has(x.merged_into) && !seen.has(x.merged_into)) {
    x = byId.get(x.merged_into);
    seen.add(x.id);
  }
  return x;
}

// The latest adjudication that speaks for a report made at `seq` on chain[0]: on that finding, or on an ancestor it
// had already been merged into when the ancestor was adjudicated.
function answerOf(seq, chain) {
  let best = null;
  let joined = -Infinity;
  for (let i = 0; i < chain.length; i++) {
    const m = chain[i];
    if (i > 0) joined = Math.max(joined, num(chain[i - 1].merged_seq));
    if (!m.disposition) continue;
    const at = num(m.adjudicated_seq, LATE);
    if (at > seq && (i === 0 || joined < at) && (!best || at >= best.seq)) best = { disposition: m.disposition, seq: at, by: m.id };
  }
  return best;
}

function reportsOfMember(m, chain, state) {
  const out = [];
  const push = (rep) => {
    const ans = answerOf(rep.seq, chain);
    rep.answer = ans ? ans.disposition : null;
    rep.live = !(ans && DISMISSALS.has(ans.disposition));
    rep.carried = !(rep.cycle >= 1);
    // A scope tag counts only against the diff it was given for: not from an earlier run, and not from before the
    // cycle's review target was last declared (gate_status may move a cycle's diff until a lane is out).
    const tgt = state.review_targets?.[String(rep.cycle)];
    rep.outside = rep.scope === "outside_diff" && !rep.carried && !(tgt && rep.seq < num(tgt.seq, -Infinity));
    out.push(rep);
  };
  const kinds = (x) => state.monotonic_gate === true
    ? { gate_defect: Boolean(x.gate_defect), coverage: Boolean(x.coverage), test_hardening: Boolean(x.test_hardening), scope_kind: x.claim?.scope_kind ?? x.scope_kind ?? null }
    : {};
  push({ on: m.id, kind: "original", lane: m.lane ?? null, severity: m.severity, scope: m.scope ?? null, cycle: m.cycle_added, seq: num(m.seq), blind: true, ...kinds(m) });
  for (const r of m.independent_reports ?? [])
    if (!r.from_finding) push({ on: m.id, kind: "re-report", lane: r.lane ?? null, severity: r.severity, scope: r.scope ?? null, cycle: r.cycle, seq: num(r.seq), blind: r.blind !== false, ...kinds(r) });
  return out;
}

// Every report of the defect whose live root is `root`, whatever path it took.
export function reportsOf(state, root) {
  const { chains } = treeOf(state.findings);
  return state.findings.filter((m) => chains.get(m.id).at(-1) === root).flatMap((m) => reportsOfMember(m, chains.get(m.id), state));
}

const maxSev = (reports) => reports.reduce((best, r) => ((SEV_RANK[r.severity] ?? -1) > (SEV_RANK[best] ?? -1) ? r.severity : best), null);
const isMustFixSev = (s) => s === "CRITICAL" || s === "MAJOR";

/** The identity of one report of a defect, as `capped_settled.settled_report_keys` records it at settlement. */
export const reportKey = (r) => `${r.cycle}:${r.lane}:${r.finding_id ?? r.seq ?? ""}:${r.severity}`;

const settlementsOf = (root, members) => [root, ...members.filter((m) => m !== root)].map((m) => m.capped_settled).filter(Boolean);

const isCappableReport = (r) => r.test_hardening || r.severity === "MINOR" || r.severity === "NOTE";

function capOf(state, root, members, reports, live, severity) {
  const isGateDefect = live.some((r) => r.gate_defect) || members.some((m) => m.gate_defect === true);
  const isStakes = live.some((r) => r.scope_kind === "stakes") || members.some((m) => (m.claim?.scope_kind ?? m.scope_kind) === "stakes");
  const hasCarried = reports.some((r) => r.carried);
  const none = { fixLockCapped: false, testHardeningOnly: false, settledCap: false, settlement: null, reason: null };
  if (!live.length || isGateDefect || isStakes || hasCarried || severity === "CRITICAL") return none;
  const currentCycleLocked = Boolean(state.fix_lock_cycles?.[String(state.cycle)]);
  const fixLockCapped = currentCycleLocked && severity === "MAJOR" &&
    reports.every((r) => r.cycle === state.cycle) &&
    live.every((r) => r.coverage || r.test_hardening || r.outside);
  const testHardeningOnly = live.every((r) => r.test_hardening);
  const covers = (settlement) => {
    const keys = Array.isArray(settlement.settled_report_keys) ? settlement.settled_report_keys : [];
    const cycle = num(settlement.cycle, Infinity);
    return reports.every((r) => (r.cycle <= cycle ? keys.includes(reportKey(r)) : isCappableReport(r)));
  };
  const settlement = settlementsOf(root, members).find(covers) ?? null;
  const settledCap = settlement !== null;
  const reason = fixLockCapped ? "fix_lock" : testHardeningOnly ? "test_hardening" : settledCap ? (settlement.reason ?? "fix_lock") : null;
  return { fixLockCapped, testHardeningOnly, settledCap, settlement, reason };
}

// Returned reviews by voting lanes, with what each was pointed at and since when.
export function reviewsOf(state) {
  const out = [];
  if (!state.lanes || Array.isArray(state.lanes)) return out;
  for (const [lane, l] of Object.entries(state.lanes)) {
    if (!VOTING_ROLES.has(l.role)) continue;
    for (const r of l.results ?? []) {
      if (r.dead || r.abandoned || r.failed === true) continue;
      out.push({ lane, cycle: r.cycle, assigned_seq: num(r.assigned_seq, null), target_seq: r.target ? num(r.target.seq, null) : null, snapshot: r.target?.snapshot ?? null, from: r.target?.from ?? null, to: r.target?.to ?? null });
    }
  }
  return out;
}

function newIn(reports, firstFix, c) {
  if (!reports.length) return false;
  if (reports.reduce((lo, r) => Math.min(lo, num(r.cycle, 0)), Infinity) === c) return true; // found in c (a carried defect never is)
  return firstFix !== null && reports.some((r) => r.cycle === c && r.seq > firstFix); // reported again in c after a fix had landed
}

function buildDefect(state, root, members, chains, reviews) {
  const reports = members.flatMap((m) => reportsOfMember(m, chains.get(m.id), state));
  const live = reports.filter((r) => r.live);
  const adopted = live.some((r) => r.answer === "ADOPTED");
  const dismissed = !live.length;
  // a dismissed defect shows the dismissal that answered it (the root's, else the last one given)
  const dismissedAs = DISMISSALS.has(root.disposition) ? root.disposition : (reports.map((r) => r.answer).filter((a) => DISMISSALS.has(a)).at(-1) ?? null);
  const disposition = adopted ? "ADOPTED" : dismissed ? dismissedAs : null;
  const monotonic = state.monotonic_gate === true;
  const severityUncapped = maxSev(live);
  const cap = monotonic ? capOf(state, root, members, reports, live, severityUncapped) : null;
  const capped = cap?.reason ?? null;
  const severity = capped && severityUncapped === "MAJOR" ? "MINOR" : severityUncapped;
  const severityReported = maxSev(reports);
  const scoped = live.length ? live : reports;
  const scope = scoped.every((r) => r.outside) ? "outside_diff" : "in_diff";
  // fix and attestation events: every member the adjudicator did not reject (a rejected member contributes nothing).
  // Operations after a merge land on the live root whatever its own adjudication was, so a root that was itself
  // dismissed before the merge still carries the defect's attestations made since that dismissal.
  const accepted = members.filter((m) => !DISMISSALS.has(m.disposition));
  const attSources = [...accepted.map((m) => ({ m, after: -Infinity })), ...(accepted.includes(root) ? [] : [{ m: root, after: num(root.adjudicated_seq, LATE) }])];
  const fixLog = accepted
    .flatMap((m) => (Array.isArray(m.fix_log) && m.fix_log.length ? m.fix_log : Number.isInteger(m.cycle_fixed) ? [{ seq: 0, cycle: m.cycle_fixed }] : []).map((e) => ({ seq: num(e.seq), cycle: e.cycle ?? null, on: m.id })))
    .sort((a, b) => a.seq - b.seq);
  const lastFix = fixLog.at(-1) ?? null;
  const fix = adopted && lastFix && Number.isInteger(lastFix.cycle) ? lastFix : null;
  const sets = fixLog.filter((e) => Number.isInteger(e.cycle));
  const firstFix = sets.length ? sets[0].seq : null;
  const rereported = fix ? live.filter((r) => r.seq > fix.seq) : [];
  const fixLanded = Boolean(fix) && !rereported.length;
  const authors = [...new Set(members.map((m) => m.proposed_by).filter(Boolean))];
  const fixVerdicts = attSources
    .flatMap(({ m, after }) => (m.attestations ?? []).filter((a) => FIX_STANCES.has(a.stance) && num(a.seq) > after).map((a) => ({ ...a, on: m.id })))
    .sort((a, b) => num(a.seq) - num(b.seq));
  const defectAtts = members.flatMap((m) => m.attestations ?? []);
  const fixedReplacedByLane = (a) => a.stance === "FIXED" && defectAtts.some((b) => b.lane === a.lane && b.cycle === a.cycle && num(b.seq) > num(a.seq));
  const fixAtts = fix ? fixVerdicts.filter((a) => !a.superseded && !fixedReplacedByLane(a) && !authors.includes(a.lane) && num(a.seq) > fix.seq) : [];
  const latestVerdict = fixAtts.at(-1) ?? null;
  const mustFix = isMustFixSev(severity);
  const lostVerdict = (mustFix ? fixVerdicts : fixAtts.slice(-1)).findLast((a) => a.plan_lines_gone) ?? null;
  const fixAttestation = latestVerdict && (!lostVerdict || num(latestVerdict.seq) > num(lostVerdict.seq)) ? latestVerdict : null;
  const awaitsNewVerdict = adopted && mustFix && Boolean(lostVerdict) && !fixAttestation;
  const resolved = adopted && fixLanded && fixAttestation?.stance === "FIXED";
  const late = state.confirmation_scope === "diff" && severity === "MAJOR" && resolved && scope === "outside_diff";
  const confirmedBy = fix ? (reviews.find((r) => r.target_seq !== null && r.target_seq > fix.seq) ?? null) : null;
  return {
    id: root.id,
    root,
    members: members.map((m) => m.id),
    reports,
    severity, // highest over live reports (null: dismissed)
    severity_reported: severityReported, // highest over every report (the convergence count: what surfaced)
    must_fix: mustFix,
    reported_must_fix: isMustFixSev(severityReported),
    scope, // strictest: outside_diff only if every (live) report says so against the diff it was given for
    scope_recorded: scoped.some((r) => r.scope),
    disposition, // ADOPTED | null (unadjudicated: a live report nobody accepted) | the dismissal
    dismissed,
    reported_again: !dismissed && !adopted && Boolean(root.disposition), // adjudicated once, then reported again: adjudicate again
    carried: reports.some((r) => r.carried),
    authors,
    fix, // {cycle, seq, on} | null: the latest fix event of an ADOPTED defect
    rereported, // live reports later than the fix: it did not hold
    fix_landed: fixLanded,
    fix_attestation: fixAttestation, // latest FIXED|PARTIAL|NOT-FIXED after the fix by a lane that authored no proposal for it; a FIXED only if that lane attested no member again in that cycle; null unless it was recorded after lost_verdict
    lost_verdict: lostVerdict, // must-fix: the last fix verdict, by any lane and withdrawn or not, that cites plan lines that are gone; otherwise the latest verdict when it does
    awaits_new_verdict: awaitsNewVerdict, // must-fix with a lost_verdict and no verdict that counts after it
    resolved,
    accepted_by_operator: resolved && isOperatorFix(fixAttestation), // resolved on the operator's acceptance, not a lane's FIXED
    late,
    needs_confirmation: mustFix && adopted && !late,
    confirmed_by: confirmedBy,
    new_in: (c) => newIn(live, firstFix, c),
    surfaced_in: (c) => newIn(reports, firstFix, c),
    ...(monotonic
      ? {
          severity_uncapped: severityUncapped,
          test_hardening_only: cap.testHardeningOnly,
          fix_lock_capped: cap.fixLockCapped,
          capped_settled: cap.settlement,
          capped_reason: capped,
        }
      : {}),
  };
}

// One view per live root, in ledger order. THE input of every gate, convergence and next-step decision.
export function defectViews(state) {
  const findings = state.findings ?? [];
  const { chains } = treeOf(findings);
  const groups = new Map();
  for (const f of findings) {
    const root = chains.get(f.id).at(-1);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(f);
  }
  const reviews = reviewsOf(state);
  return findings.filter((f) => groups.has(f)).map((root) => buildDefect(state, root, groups.get(root), chains, reviews));
}

export function defectOf(state, id) {
  const findings = state.findings ?? [];
  const { byId, chains } = treeOf(findings);
  if (!byId.has(id)) return null;
  const root = chains.get(id).at(-1);
  const members = [];
  for (const f of findings) {
    if (chains.get(f.id).at(-1) === root) members.push(f);
  }
  return buildDefect(state, root, members, chains, reviewsOf(state));
}

// Every rating a lane's structured finding gave, keyed by the finding its resolution names: the ratings carried onto
// a finding by create_run carry_from first, then this run's reconciled reviews. -> [{ finding_id, lane, severity, realism }]
export function reconciledRatings(state) {
  const out = [];
  for (const f of state.findings ?? []) {
    for (const r of f.carried_ratings ?? []) out.push({ finding_id: f.id, ...r });
  }
  for (const [lane, l] of Object.entries(state.lanes ?? {})) {
    for (const r of l.results ?? []) {
      const receipt = r.review_reconciliation;
      if (r.abandoned || r.dead || !receipt || receipt.error) continue;
      for (const [localId, resolution] of Object.entries(receipt.resolutions ?? {})) {
        if (!["new", "duplicate"].includes(resolution.disposition)) continue;
        const reported = (receipt.findings ?? []).find((x) => x.local_id === localId);
        if (reported) out.push({ finding_id: resolution.finding_id, lane, severity: reported.severity, realism: reported.realism ?? null });
      }
    }
  }
  return out;
}

function reconciledOnto(state, d) {
  return reconciledRatings(state)
    .filter((r) => liveRoot(state.findings, r.finding_id)?.id === d.id)
    .map(({ lane, severity, realism }) => ({ lane, severity, realism }));
}

// Every rating the defect was given, one row per ledger report (in ledger order, dismissed or not: a later
// adjudication never erases a lower rating) and one per reconciled structured finding no ledger report of its lane
// stands for. A lane's ledger report stands for its structured finding only when both carry the same severity, so an
// orchestrator's re-rating never hides either rating.
export function ratingReports(state, d) {
  const rows = [...d.reports].sort((a, b) => a.seq - b.seq).map((r) => ({ lane: r.lane, severity: r.severity, realism: null }));
  const extra = [];
  for (const s of reconciledOnto(state, d)) {
    const row = rows.find((x) => x.lane === s.lane && x.severity === s.severity && x.realism === null);
    if (row) row.realism = s.realism;
    else extra.push({ ...s });
  }
  return [...rows, ...extra];
}

const isLowerRated = (row) => !isMustFixSev(row.severity) || row.realism === "EDGE";
const lanesOf = (rows) => [...new Set(rows.map((r) => r.lane ?? OPERATOR_LANE))];

// Lanes whose report rates a must-fix defect MINOR/NOTE or EDGE: they never corroborate it, disagreement or not.
export function lowerRatedLanes(state, d) {
  if (!isMustFixSev(d.severity ?? d.severity_reported)) return [];
  return lanesOf(ratingReports(state, d).filter(isLowerRated));
}

// The defect's rating disagreement: some report rates it CRITICAL/MAJOR and another MINOR/NOTE, or one reconciled
// structured finding calls it EXPECTED and another EDGE. -> { reports, lower_rated_by } | null
export function ratingDisagreement(state, d) {
  const reports = ratingReports(state, d);
  const severity = reports.some((r) => isMustFixSev(r.severity)) && reports.some((r) => !isMustFixSev(r.severity));
  const realism = reports.some((r) => r.realism === "EXPECTED") && reports.some((r) => r.realism === "EDGE");
  if (!severity && !realism) return null;
  return { reports, lower_rated_by: lanesOf(reports.filter(isLowerRated)) };
}

// Only adopted findings without a required obligation are eligible for discretionary work.
export function discretionaryFindings(state, limit, owned = new Set(), unavailable = new Set()) {
  const eligible = defectViews(state).filter((finding) =>
    finding.disposition === "ADOPTED" && !finding.resolved && !finding.must_fix &&
    !owned.has(finding.id) && !finding.root.gate_defect &&
    !["requirement", "stakes"].includes(finding.root.scope_kind));
  eligible.sort((a, b) => {
    const severity = Number(b.severity === "MINOR") - Number(a.severity === "MINOR");
    return severity || Number(a.id.slice(2)) - Number(b.id.slice(2));
  });
  let remaining = limit;
  return eligible.map(({ id, root }) => {
    const scheduled = remaining > 0 && !unavailable.has(id);
    if (scheduled) remaining--;
    const reason = scheduled ? "within the discretionary wave budget" :
      unavailable.has(id) ? "no bounded check and repo for this finding" : "discretionary wave budget exhausted";
    return { finding_id: id, disposition: scheduled ? "scheduled" : "deferred", reason,
      trigger: root.trigger ?? null, consequence: root.consequence ?? null };
  });
}

export const gatedSnapshotOf = (state) => state.gated_snapshots?.[String(state.cycle)] ?? state.snapshots?.[String(state.cycle)] ?? null;

// Open = still needs work before the gate can pass: unadjudicated, or an ADOPTED must-fix not attested FIXED.
export const defectOpen = (d) => d.disposition === null || (d.disposition === "ADOPTED" && d.must_fix && !d.resolved);

// The finding-level gate decision, over the view only. Every list holds defect views.
//  unadjudicated   live must-fix nobody accepted or rejected (every mode)
//  not_fixed       ADOPTED, no fix landed, or reported again after it
//  not_attested    fix landed, no FIXED|PARTIAL|NOT-FIXED attestation after it by a non-author lane
//  fix_rejected    the latest such attestation is not FIXED
//  stale_critical  fixed this cycle, attested FIXED on a revision other than the gated one (stale_major: a warning)
//  fresh           ADOPTED and new this cycle (found, or reported again after a fix)
//  late            diff runs: MAJOR, every report outside the diff, fixed and attested FIXED (listed at approval)
//  holding         fresh minus late: the cycle's new must-fixes hold for a confirmation cycle
//  uncovered       ADOPTED, not late, fix landed, and no returned review was pointed at a revision declared after it
// `confirmation` is false for runs created with convergence_check=false (spec-ralph wave gates): holding and
// uncovered do not hold there.
// Versioned review receipts keep model allegations separate from adjudicated ledger defects. A v0 run created with
// reachability_rules stores a receipt for every review it is handed, and that receipt holds the gate like a v1 one.
export function reviewIssues(state) {
  const receiptRequired = state.review_contract_version === 1;
  if (!receiptRequired && state.reachability_rules !== true && state.monotonic_gate !== true) return [];
  return Object.entries(state.lanes ?? {}).flatMap(([lane, l]) => (l.results ?? [])
    .filter((r) => r.cycle === state.cycle && !r.abandoned && !r.dead && !r.failed && !r.sat_out)
    .flatMap((r) => {
      const receipt = r.review_reconciliation;
      if (!receipt && !receiptRequired) return [];
      if (!receipt || receipt.error) return [{ lane, attempt_id: r.task?.attempt_id, reason: receipt?.error ?? "structured review result required" }];
      return receipt.findings.filter((f) => !Object.hasOwn(receipt.resolutions ?? {}, f.local_id)).map((f) => ({ lane, attempt_id: r.task?.attempt_id, local_id: f.local_id, reason: "finding awaits reconciliation" }));
    }));
}

// The counter that cycle_cap bounds: whole-run cycles, or review rounds within the current variant.
export function capCounter(state) {
  return state.cycle_scope === "variant" && state.current_variant
    ? { n: state.variant_round, label: `round ${state.variant_round} of variant ${state.current_variant}` }
    : { n: state.cycle, label: `cycle ${state.cycle}` };
}

export function gateHolds(state, precomputedViews = null) {
  const cycle = state.cycle;
  const unreconciled = reviewIssues(state);
  const gated = gatedSnapshotOf(state);
  const inScope = (d) => state.cycle_scope !== "variant" || d.root.variant_id === state.current_variant;
  const defects = (precomputedViews ?? defectViews(state)).filter(inScope);
  const mustFix = defects.filter((d) => d.must_fix);
  const unadjudicated = mustFix.filter((d) => d.disposition === null);
  const adopted = mustFix.filter((d) => d.disposition === "ADOPTED");
  const notFixed = adopted.filter((d) => !d.fix_landed);
  const notAttested = adopted.filter((d) => d.fix_landed && !d.fix_attestation);
  const fixRejected = adopted.filter((d) => d.fix_landed && d.fix_attestation && d.fix_attestation.stance !== "FIXED");
  const staleAtt = adopted.filter((d) => d.resolved && gated && d.fix.cycle === cycle && (d.fix_attestation.snapshot ?? null) !== gated);
  const staleCritical = staleAtt.filter((d) => d.severity === "CRITICAL");
  const staleMajor = staleAtt.filter((d) => d.severity !== "CRITICAL");
  const fresh = adopted.filter((d) => d.new_in(cycle));
  const late = adopted.filter((d) => d.late);
  const confirmation = state.convergence_check !== false;
  // A diff-scoped review that reaches the last cycle its cap allows (cycle 2 or later) cannot run another blind
  // review: a defect new in that cycle, fixed and attested FIXED by a non-author lane, is released from the
  // unreviewed-fix holds and listed for the approval record instead.
  const endsOpen = state.confirmation_scope === "diff" && confirmation && cycle >= 2 && capCounter(state).n >= state.cycle_cap;
  const releasable = (d) => endsOpen && d.new_in(cycle) && d.resolved;
  const holdingAll = fresh.filter((d) => !d.late);
  const uncoveredAll = adopted.filter((d) => !d.late && d.fix_landed && !d.confirmed_by);
  const holding = holdingAll.filter((d) => !releasable(d));
  const uncovered = uncoveredAll.filter((d) => !releasable(d));
  const notBlindReviewed = [...new Set([...holdingAll, ...uncoveredAll])].filter(releasable);
  const resolvedOk = !notFixed.length && !notAttested.length && !fixRejected.length && !staleCritical.length;
  return {
    cycle,
    gated,
    confirmation,
    unreconciled,
    defects,
    must_fix: mustFix,
    unadjudicated,
    adopted,
    not_fixed: notFixed,
    not_attested: notAttested,
    fix_rejected: fixRejected,
    stale_critical: staleCritical,
    stale_major: staleMajor,
    fresh,
    late,
    holding,
    uncovered,
    not_blind_reviewed: notBlindReviewed,
    ...(state.monotonic_gate === true
      ? { fix_lock_cycle: Boolean(state.fix_lock_cycles?.[String(cycle)]), capped_non_blocking: defects.filter((d) => d.capped_reason) }
      : {}),
    // the consensus rule's finding-level verdict (lane quorum and mode rules are the server's)
    open: !unreconciled.length && !unadjudicated.length && resolvedOk && (!confirmation || (!holding.length && !uncovered.length)),
  };
}

// New CRITICAL/MAJOR defects surfaced in `cycle`: distinct defects (a merged re-report counts with its root; one
// reported again after a fix counts again), carried ones never. Diff runs count outside-diff ones apart: a late find
// in old text is not a sign the edits are diverging.
export function convergenceCount(state, cycle) {
  const surfaced = defectViews(state).filter((d) => d.reported_must_fix && d.surfaced_in(cycle));
  const outside = state.confirmation_scope === "diff" ? surfaced.filter((d) => d.scope === "outside_diff").length : 0;
  return { new_must_fix: surfaced.length - outside, outside_diff: outside };
}

// The latest fix event on record (any finding): a review target declared before it does not contain that fix.
export function latestFixSeq(state) {
  let best = null;
  for (const f of state.findings ?? []) for (const e of f.fix_log ?? []) if (Number.isInteger(e.cycle) && (best === null || e.seq > best)) best = e.seq;
  return best;
}
