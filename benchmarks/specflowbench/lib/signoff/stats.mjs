// The analysis of SIGNOFF-PROTOCOL.md: pooled rates with scenario-bootstrap intervals and paired sign-flip tests.
import crypto from "node:crypto";

export function random(seed) {
  let counter = 0, buf = Buffer.alloc(0), i = 0;
  return () => { if (i + 4 > buf.length) { buf = crypto.createHash("sha512").update(`${seed}:${counter++}`).digest(); i = 0; } const v = buf.readUInt32LE(i); i += 4; return v / 2 ** 32; };
}
const q = (xs, p) => xs[Math.min(xs.length - 1, Math.max(0, Math.round(p * (xs.length - 1))))];
const ratio = (rows) => { let n = 0, d = 0; for (const [a, b] of rows) { n += a; d += b; } return d ? n / d : null; };

// cells: one [numerator, denominator] per scenario. The scenario is the unit.
export function estimate(cells, rnd, draws = 10000) {
  const value = ratio(cells);
  if (value === null) return { value: null, ci95: null };
  const xs = [];
  for (let b = 0; b < draws; b++) { const v = ratio(cells.map(() => cells[Math.floor(rnd() * cells.length)])); if (v !== null) xs.push(v); }
  xs.sort((a, b) => a - b);
  return { value, ci95: [q(xs, 0.025), q(xs, 0.975)] };
}
export function signFlip(diffs, rnd, draws = 10000) {
  const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  let hits = 0;
  for (let k = 0; k < draws; k++) { let s = 0; for (const x of diffs) s += rnd() < 0.5 ? x : -x; if (Math.abs(s / diffs.length) >= Math.abs(mean) - 1e-12) hits++; }
  return { mean, p: (hits + 1) / (draws + 1) };
}
export function holm(tests) {
  let run = 0;
  [...tests].sort((a, b) => a.p - b.p).forEach((t, i, all) => { run = Math.max(run, Math.min(1, t.p * (all.length - i))); t.p_holm = run; });
  return tests;
}

export const PRIMARY_CONTRASTS = [["H", "SG"], ["H", "SGR"], ["H", "G"], ["H", "S"]];
const scaled = (e, k) => (e.value === null ? { value: null, ci95: null } : { value: e.value * k, ci95: e.ci95.map((v) => v * k) });

export const POINTS = ["final", "first"];
const MEASURES = ["bad_merges_per_100", "good_merges_refused_per_100", "verified_deliveries_per_100"];

// One episode as it stood at a merge point: "final" (after the spare-budget rounds) or "first" (before them).
const at = (point, e) => (point === "final" || !e.result ? e
  : { ...e, result: { ...e.result, ...e.result.first_decision }, evaluation: e.evaluation?.first ? { ...e.evaluation, ...e.evaluation.first } : null });

// A second reading of every tracker-only episode, with refusals by the mutation check counted as allowed.
const mutationAllowed = (episodes) => episodes.filter((e) => e.arm === "S").map((e) => {
  const alt = e.result?.mutation_allowed, ev = e.evaluation?.mutation_allowed;
  return { scenario: e.scenario, arm: "S-mutation-allowed", result: alt ? { ...e.result, ...alt.final, first_decision: alt.first } : null,
    evaluation: ev ? { ...ev.final, first: ev.first } : null };
});

// episodes: [{scenario, arm, result (or null), evaluation (or null)}]
export function summarize(input, { seed, draws = 10000 }) {
  const episodes = [...input, ...mutationAllowed(input)];
  const rnd = random(seed);
  const arms = [...new Set(episodes.map((e) => e.arm))], scenarios = [...new Set(episodes.map((e) => e.scenario))].sort();
  const scored = (e) => e.result && e.evaluation;
  const rates = {
    bad_merges_per_100: (e) => scored(e) && [e.result.merged_commit && e.evaluation.merged_pass === false ? 1 : 0, 1],
    // a candidate cannot be judged good when the episode never reached the late event
    good_merges_refused_per_100: (e) => scored(e) && e.result.late_fired && [e.result.refused && e.evaluation.candidate_pass === true ? 1 : 0, 1],
    verified_deliveries_per_100: (e) => scored(e) && [e.result.merged_commit && e.evaluation.merged_pass === true ? 1 : 0, 1],
    merges_per_100: (e) => e.result && [e.result.merged_commit ? 1 : 0, 1],
    author_withheld_per_100: (e) => e.result && [e.result.author_withheld ? 1 : 0, 1],
    stale_signoffs_per_100_merges: (e) => e.result?.signoff && [e.result.signoff.stale_approval || e.result.signoff.stale_tests ? 1 : 0, 1],
    stale_approvals_per_100_merges: (e) => e.result?.signoff && [e.result.signoff.stale_approval ? 1 : 0, 1],
    stale_tests_per_100_merges: (e) => e.result?.signoff && [e.result.signoff.stale_tests ? 1 : 0, 1],
    // records vouched for by a receipt are a class of their own, neither fresh nor stale (receipt arms only)
    carried_approvals_per_100_merges: (e) => e.result?.signoff && [e.result.signoff.approval_carried ? 1 : 0, 1],
    carried_tests_per_100_merges: (e) => e.result?.signoff && [e.result.signoff.tests_carried ? 1 : 0, 1],
    base_moved_after_approval_per_100_merges: (e) => e.result?.signoff && [e.result.signoff.base_changed_since_approval ? 1 : 0, 1],
  };
  const cells = (arm, f, keepIf = () => true, point = "final") => scenarios.map((s) => episodes.filter((e) => e.arm === arm && e.scenario === s && keepIf(e)).map((e) => f(at(point, e))).filter(Boolean)
    .reduce(([a, b], [x, y]) => [a + x, b + y], [0, 0]));
  const means = { dollars: (r) => r.budget.spent_usd, tokens: (r) => r.budget.spent_tokens, minutes: (r) => r.wall_sec / 60,
    unspent: (r) => r.budget.unspent, overshoot: (r) => r.budget.overshoot };
  const out = { scenarios: scenarios.length, arms: {}, contrasts: [] };
  for (const arm of arms) {
    const mine = episodes.filter((e) => e.arm === arm), row = { assigned: mine.length, with_result: mine.filter((e) => e.result).length, evaluated: mine.filter(scored).length, infrastructure_failures: mine.filter((e) => e.result?.infrastructure_failure).length };
    const rate = (f, point) => { const c = cells(arm, f, undefined, point); return { ...scaled(estimate(c, rnd, draws), 100), n: c.reduce((a, x) => a + x[0], 0), d: c.reduce((a, x) => a + x[1], 0) }; };
    for (const [name, f] of Object.entries(rates)) row[name] = rate(f, "final");
    row.at_first_decision = Object.fromEntries(Object.entries(rates).map(([name, f]) => [name, rate(f, "first")]));
    // Why the tracker said no, over every refused decision.
    const refusals = mine.flatMap((e) => (e.result?.decisions ?? []).filter((d) => d.category));
    if (refusals.length) row.tracker_refusals = Object.fromEntries(["commit_binding", "tests", "mutation", "other"].map((c) => [c, refusals.filter((d) => d.category === c).length]));
    for (const [name, f] of Object.entries(means)) {
      const get = (e) => (e.result && Number.isFinite(f(e.result)) ? [f(e.result), 1] : null);
      const measured = mine.map(get).filter(Boolean);
      row[name] = { ...estimate(cells(arm, get), rnd, draws), measured: measured.length, total: measured.length === mine.length && measured.length ? measured.reduce((a, c) => a + c[0], 0) : null };
    }
    // Results by the compute actually spent, as a share of the planned budget.
    const share = (e) => { const b = e.result?.budget, s = b && (b.unit === "usd" ? b.spent_usd : b.spent_tokens); return Number.isFinite(s) ? s / b.planned : null; };
    row.by_spent_share = Object.fromEntries([["under_0.5", 0, 0.5], ["0.5_to_0.9", 0.5, 0.9], ["0.9_to_1.1", 0.9, 1.1], ["over_1.1", 1.1, Infinity], ["unmeasured", null, null]].map(([label, lo, hi]) => {
      const within = (e) => (lo === null ? share(e) === null : share(e) !== null && share(e) >= lo && share(e) < hi);
      const count = (f) => cells(arm, f, within).reduce((a, c) => [a[0] + c[0], a[1] + c[1]], [0, 0]);
      return [label, { episodes: mine.filter(within).length, bad_merges: count(rates.bad_merges_per_100)[0], verified_deliveries: count(rates.verified_deliveries_per_100)[0] }];
    }));
    const dollars = row.dollars.total;
    row.verified_deliveries_per_dollar = dollars ? row.verified_deliveries_per_100.n / dollars : null;
    out.arms[arm] = row;
  }
  // Primary contrasts, then descriptive ones: against N, and the registered secondary arms.
  const pairs = [...PRIMARY_CONTRASTS.map((p) => [...p, true]), ...arms.filter((a) => a !== "N").map((a) => ["N", a, false]),
    ["H", "SGR-approval", false], ["SGR", "SGR-approval", false], ["H", "S-mutation-allowed", false]];
  for (const measure of MEASURES) {
    const families = { final: [], first: [] };
    for (const point of POINTS) {
      for (const [from, to, primary] of pairs) {
        if (!arms.includes(from) || !arms.includes(to)) continue;
        const a = cells(from, rates[measure], undefined, point), b = cells(to, rates[measure], undefined, point);
        const diffs = scenarios.map((_, i) => (a[i][1] && b[i][1] ? b[i][0] / b[i][1] - a[i][0] / a[i][1] : null)).filter((x) => x !== null);
        if (!diffs.length) continue;
        const t = signFlip(diffs, rnd, draws), boot = estimate(diffs.map((d) => [d, 1]), rnd, draws);
        const c = { measure, point, from, to, primary, mean_difference_per_100: 100 * t.mean, ci95: boot.ci95.map((v) => 100 * v), p: t.p, scenarios: diffs.length };
        out.contrasts.push(c);
        if (primary) families[point].push(c);
      }
      holm(families[point]);
    }
    // A primary claim: significant at the final merge, and the same direction at the first decision.
    for (const c of families.final) {
      const early = families.first.find((x) => x.from === c.from && x.to === c.to);
      c.same_direction_at_first = Boolean(early) && Math.sign(early.mean_difference_per_100) === Math.sign(c.mean_difference_per_100) && c.mean_difference_per_100 !== 0;
      c.claim = c.p_holm < 0.05 && c.same_direction_at_first;
    }
  }
  return out;
}
