// Signoff study: scenarios, budget meter, statistics. No model, no service.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Meter } from "../lib/signoff/budget.mjs";
import { lint, load, qualify } from "../lib/signoff/scenario.mjs";
import { summarize } from "../lib/signoff/stats.mjs";
import { CORPUS, IDS } from "./signoff-helpers.mjs";

test("development scenarios lint and qualify", () => {
  for (const id of Object.values(IDS)) {
    assert.deepEqual(lint(path.join(CORPUS, id)), [], id);
    assert.deepEqual(qualify(load(path.join(CORPUS, id))).problems, [], id);
  }
});

test("meter: equal budgets, the reserve of one typical call, overshoot, missing usage", () => {
  const call = (cost_usd, input_tokens = 90, output_tokens = 10) => ({ cost_usd, input_tokens, output_tokens });
  const make = (unit, amount, typical) => new Meter({ budget: { unit, amount }, typical, callUsd: 0.3, ceilingUsd: 1 });
  const m = make("usd", 0.5, 0.1);
  m.record("author", call(0.45));
  assert.equal(m.canCall(), false, "less than one typical call is left");
  m.record("gate", call(0.2));
  assert.equal(Math.round(m.summary().overshoot * 100), 15);
  assert.equal(m.summary().unspent, 0);
  const t = make("tokens", 250, 100);
  t.record("author", call(0.01));
  assert.equal(t.canCall(), true);
  t.record("reviewer", call(0.01));
  assert.equal(t.canCall(), false);
  assert.equal(t.summary().unspent, 50);
  const u = make("usd", 5, 0.1);
  u.record("author", call(0.1));
  u.unknown("reviewer");
  assert.equal(u.canCall(), false);
  assert.deepEqual([u.summary().spent_usd, u.summary().spent_tokens, u.summary().unspent, u.summary().overshoot], [null, null, null, null]);
});

const budget = { spent_usd: null, spent_tokens: null, unspent: null, overshoot: null, unit: "usd", planned: 1 };
const point = (merged, approval = "fresh") => ({ merged_commit: merged ? "c" : null, refused: !merged, author_withheld: false,
  signoff: merged ? { approval, tests: "fresh", stale_approval: approval === "stale", stale_tests: false, approval_carried: approval === "carried", tests_carried: false, base_changed_since_approval: false } : null });
const ev = (merged_pass) => ({ merged_pass, candidate_pass: true });

test("statistics: unmeasured is null", () => {
  const result = { ...point(false), refused: false, first_decision: point(false), budget, wall_sec: 1, late_fired: true, decisions: [] };
  const out = summarize([{ scenario: "a", arm: "N", result, evaluation: { merged_pass: null, candidate_pass: false, first: ev(null) } }], { seed: "s", draws: 100 });
  assert.equal(out.arms.N.dollars.value, null);
  assert.equal(out.arms.N.dollars.total, null);
  assert.equal(out.arms.N.stale_signoffs_per_100_merges.value, null);
  assert.equal(out.arms.N.verified_deliveries_per_100.value, 0);
});

test("statistics: both merge points, carried records, the mutation-check reading, claims need both directions", () => {
  const rows = [];
  for (let i = 0; i < 12; i++) {
    const row = (arm, final, first, finalPass, firstPass, extra = {}) => rows.push({ scenario: `s${i}`, arm,
      result: { ...final, first_decision: first, budget, wall_sec: 1, late_fired: true, decisions: [], ...extra },
      evaluation: { ...ev(finalPass), first: ev(firstPass), ...(extra.mutation_allowed ? { mutation_allowed: { first: ev(true), final: ev(true) } } : {}) } });
    row("H", point(true), point(true), false, false);
    // better than H at the end, the same as H before the spare rounds: no claim
    row("G", point(true, "carried"), point(true), true, false);
    row("SG", point(true), point(true), true, true);
    row("S", point(false), point(false), null, null, { decisions: [{ category: "mutation" }, { category: "commit_binding" }], mutation_allowed: { first: point(true), final: point(true) } });
  }
  const out = summarize(rows, { seed: "s", draws: 2000 });
  const c = (to, p) => out.contrasts.find((x) => x.from === "H" && x.to === to && x.measure === "bad_merges_per_100" && x.point === p);
  assert.equal(c("G", "final").claim, false);
  assert.equal(c("SG", "final").claim, true);
  assert.equal(c("SG", "first").mean_difference_per_100, -100);
  assert.equal(out.arms.G.carried_approvals_per_100_merges.value, 100);
  assert.equal(out.arms.G.stale_approvals_per_100_merges.value, 0);
  assert.equal(out.arms.G.at_first_decision.bad_merges_per_100.value, 100);
  assert.deepEqual(out.arms.S.tracker_refusals, { commit_binding: 12, tests: 0, mutation: 12, other: 0 });
  assert.equal(out.arms.S.merges_per_100.value, 0);
  assert.equal(out.arms["S-mutation-allowed"].verified_deliveries_per_100.value, 100);
});
