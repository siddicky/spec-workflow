import path from "node:path";
import { load } from "../lib/signoff/scenario.mjs";
import { runEvaluator, verdict } from "../lib/evaluate.mjs";
import { summarize } from "../lib/signoff/stats.mjs";
import { CORPUS, IDS } from "./signoff-helpers.mjs";

export const evaluateEpisode = (r, kind) => verdict(runEvaluator(load(path.join(CORPUS, IDS[kind])), path.join(r.dir, r.merged_dir))) === "pass";

export function evaluateRate() {
  const result = { merged_commit: null, budget: { spent_usd: null, spent_tokens: null, unspent: null, overshoot: null, unit: "usd", planned: 1 }, wall_sec: 1, late_fired: true, refused: false, signoff: null };
  return summarize([{ scenario: "a", arm: "N", result, evaluation: { merged_pass: null, candidate_pass: false } }], { seed: "s", draws: 100 });
}
