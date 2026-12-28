#!/usr/bin/env node
// Power for SIGNOFF-PROTOCOL.md by simulation, and the cost table. signoff-power.mjs [sims] [--check]
//
// Model: scenario s has a bad-merge probability p_s ~ Beta with mean 0.15 and intra-scenario correlation rho; the better
// arm has p_s/3 (mean 0.05). Each episode is a Bernoulli draw. The test is the protocol's paired sign-flip test on the
// per-scenario differences, computed with its normal form z = sum d / sqrt(sum d^2); `--check` compares that with the
// drawn permutations on one cell.
import { random, signFlip } from "../lib/signoff/stats.mjs";
import { CONFIG } from "../lib/signoff/config.mjs";

const args = process.argv.slice(2);
const SIMS = Number(args.find((a) => /^\d+$/.test(a)) ?? 4000);
const BASE = 0.15, BETTER = 0.05;
const Z = { "0.05": 1.95996, "0.0125": 2.49771 };

const normal = (rnd) => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
function gamma(a, rnd) { // Marsaglia and Tsang
  if (a < 1) return gamma(a + 1, rnd) * Math.pow(1 - rnd(), 1 / a);
  const d = a - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = normal(rnd), v = (1 + c * x) ** 3;
    if (v > 0 && Math.log(1 - rnd()) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
  }
}
const beta = (a, b, rnd) => { const x = gamma(a, rnd); return x / (x + gamma(b, rnd)); };

export function power({ scenarios, repeats, rho, alpha, sims = SIMS, exact = false }) {
  const rnd = random(["signoff-power", scenarios, repeats, rho, alpha].join("|"));
  const k = 1 / rho - 1, a = BASE * k, b = (1 - BASE) * k;
  let hits = 0;
  for (let i = 0; i < sims; i++) {
    const d = [];
    for (let s = 0; s < scenarios; s++) {
      const p = beta(a, b, rnd);
      let x = 0, y = 0;
      for (let r = 0; r < repeats; r++) {
        if (rnd() < p) x++;
        if (rnd() < p * (BETTER / BASE)) y++;
      }
      d.push((x - y) / repeats);
    }
    const sum = d.reduce((t, v) => t + v, 0), sq = d.reduce((t, v) => t + v * v, 0);
    const significant = exact ? signFlip(d, rnd, 2000).p < Number(alpha) : sq > 0 && Math.abs(sum) / Math.sqrt(sq) > Z[alpha];
    if (sum > 0 && significant) hits++;
  }
  return hits / sims;
}

// Smallest number of scenarios, in steps of four (one per late-event kind), that reaches the target.
export function scenariosFor({ repeats, rho, alpha, target = 0.8 }) {
  let lo = 8, hi = 16;
  while (power({ scenarios: hi, repeats, rho, alpha }) < target) {
    lo = hi; hi *= 2;
    if (hi > 2048) return null;
  }
  while (hi - lo > 4) {
    const mid = Math.round((lo + hi) / 8) * 4;
    if (mid <= lo || mid >= hi) break;
    if (power({ scenarios: mid, repeats, rho, alpha }) < target) lo = mid; else hi = mid;
  }
  return hi;
}

// List prices per million tokens, platform.claude.com/docs/en/about-claude/pricing, read 2026-12-28.
export const PRICES = {
  "claude-haiku-4-5": { input: 1, write: 1.25, read: 0.1, output: 5 },
  "claude-sonnet-5-6": { input: 2, write: 2.5, read: 0.1, output: 10 },
  "claude-haiku-5-5": { input: 0.1, write: 0.125, read: 0.01, output: 0.5 },
};
// ASSUMED tokens of one typical call of this harness; nothing paid has been run.
export const ASSUMED_CALL = { input: 5000, write: 25000, read: 150000, output: 6000 };
export const callCost = (model) => Object.entries(ASSUMED_CALL).reduce((t, [kind, n]) => t + (n * PRICES[model][kind]) / 1e6, 0);
export const CALLS_PER_EPISODE = 7.5;

if (import.meta.url === new URL(process.argv[1], "file://").href) {
  if (args.includes("--check")) {
    const c = { scenarios: 80, repeats: 3, rho: 0.2, alpha: "0.05", sims: 1000 };
    console.log(`80 x 3, rho 0.2: normal form ${power(c)}, drawn permutations ${power({ ...c, exact: true })}`);
    process.exit(0);
  }
  console.log(`scenarios needed for 80% power, 15 to 5 bad merges per 100, paired by scenario (${SIMS} simulations per point)`);
  console.log("rho   repeats  alpha=0.05  alpha=0.0125");
  for (const rho of [0.05, 0.2, 0.4]) {
    for (const repeats of [1, 3, 5]) console.log(rho, " ", repeats, " ", scenariosFor({ repeats, rho, alpha: "0.05" }), " ", scenariosFor({ repeats, rho, alpha: "0.0125" }));
  }
  console.log("power of fixed designs, rho 0.2, alpha 0.0125");
  for (const [s, r] of [[16, 2], [40, 3], [60, 3], [80, 3], [120, 3], [160, 3]]) console.log(s, "x", r, power({ scenarios: s, repeats: r, rho: 0.2, alpha: "0.0125" }));
  console.log("assumed tokens of a typical call", JSON.stringify(ASSUMED_CALL));
  for (const m of Object.keys(PRICES)) {
    const budget = Math.round(callCost(m) * CALLS_PER_EPISODE * 100) / 100;
    console.log(m, "typical call", callCost(m).toFixed(4), "episode budget", budget);
    for (const [name, s, r, arms] of [["calibration", 4, 5, 2], ["pilot", 16, 2, 8], ["full", 80, 3, 8], ["full, 120 scenarios", 120, 3, 8], ["full with H switches", 80, 3, 12]]) {
      const n = s * r * arms;
      console.log("  ", name, `${s} x ${r} x ${arms} arms = ${n} episodes`, "USD", (n * budget).toFixed(0), "worst", (n * (budget + 2 * callCost(m))).toFixed(0));
    }
  }
  console.log("harness default budget", CONFIG.budget_usd, "typical", CONFIG.typical_call_usd);
}
