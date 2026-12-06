// The rule behind the constants of routing-policy-v2 that come from data, and the first-iteration filter replay summaries use.
// Pure: it reads stored routing decisions (a tracker's routing.decisions) and returns numbers; it never writes a file or calls a
// model. `node bin/routing.mjs derive <tracker>...` prints it; test/routing-derive.test.mjs holds the shipped constants to it on the
// pinned snapshot in test/corpus/routing-calibration.
//
// The rule, in the order it is applied (each step uses only the ones before it):
//   population   the decisions of point `executor` with iteration 1 and a valid answer (a decision with no answer has no demand).
//   nudge_at     the 75th percentile (nearest rank) of needs_deep_reasoning's Noul over the population, rounded to the nearest
//                0.05, a tie going down.
//   demand       0.55 * complexity/4 + 0.45 * capability/4 (+ 0.10 where that Noul >= nudge_at): v1's weights and nudge, the new nudge_at.
//   cut_high     the 67th percentile (nearest rank) of demand over the population, rounded down to 0.05: about a third of
//                first-iteration executors reach `high`, and a demand equal to the cut is `high` (the router's >=).
//   cut_standard v1's 0.30 unless more than 10% of the population would then be `quick`; then the 10th percentile of demand,
//                rounded down to 0.05, so `quick` is at most the cheapest tenth.
// Nearest rank: the value at 1-based rank ceil(p * n) of the n values sorted ascending.
import { ROUTING_POLICY_V1 } from "./router-schema.mjs";

const grid = (x) => Math.round(x * 20 * 1e6) / 1e6; // x in units of 0.05, free of float noise
export const floor05 = (x) => Math.floor(grid(x)) / 20;
export const round05 = (x) => Math.ceil(grid(x) - 0.5) / 20; // to the nearest 0.05; a tie goes to the lower one
export const nearestRank = (values, p) => {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? s[Math.ceil(p * s.length) - 1] : null;
};

// Does the decision belong to its point's first iteration (executor / attester) or first cycle (gate / plan_review)?
export const isFirstIteration = (d) => (d?.point === "executor" || d?.point === "attester" ? d.iteration === 1 : d?.cycle === 1);

const noulOf = (d) => d?.answers?.needs_deep_reasoning?.noul;
const usable = (d) => Number.isFinite(d?.answers?.complexity?.score) && Number.isFinite(d?.answers?.capability_deserved?.score) && Number.isFinite(noulOf(d));

export function derivePolicyV2(decisions, base = ROUTING_POLICY_V1) {
  const population = (Array.isArray(decisions) ? decisions : []).filter((d) => d?.point === "executor" && d.iteration === 1 && usable(d));
  if (!population.length) throw new Error("no first-iteration executor decision with an answer: nothing to derive from");
  const nudge_at = round05(nearestRank(population.map(noulOf), 0.75));
  const demands = population.map((d) => base.w_complexity * (d.answers.complexity.score / 4) + base.w_capability * (d.answers.capability_deserved.score / 4) + (noulOf(d) >= nudge_at ? base.nudge : 0));
  const cut_high = floor05(nearestRank(demands, 0.67));
  const quickAtV1 = demands.filter((x) => x < base.cut_standard).length / demands.length;
  const cut_standard = quickAtV1 > 0.1 ? floor05(nearestRank(demands, 0.1)) : base.cut_standard;
  const share = (f) => demands.filter(f).length;
  return {
    population: population.length,
    nudge_at,
    cut_standard,
    cut_high,
    first_iteration_executors: {
      quick: share((x) => x < cut_standard),
      standard: share((x) => x >= cut_standard && x < cut_high),
      high: share((x) => x >= cut_high),
    },
    percentiles: { needs_deep_reasoning_p75: nearestRank(population.map(noulOf), 0.75), demand_p67: nearestRank(demands, 0.67), demand_p10: nearestRank(demands, 0.1) },
  };
}
