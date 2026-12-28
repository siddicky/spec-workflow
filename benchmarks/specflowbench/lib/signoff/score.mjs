// Scoring a finished episode. Only the saved trees are read: no arm, no transcript, no gate decision. Each distinct tree
// is scored once; the two merge points (and, for tracker arms, the mutation-check-allowed reading) point into those.
import path from "node:path";
import { counts, verdict, runEvaluator } from "../evaluate.mjs";

export function evaluateResult(scenario, episodeDir, r) {
  const seen = new Map();
  const score = (tree) => {
    if (!tree) return null;
    if (!seen.has(tree)) seen.set(tree, runEvaluator(scenario, path.join(episodeDir, tree)));
    return seen.get(tree);
  };
  const pass = (tree) => (tree ? verdict(score(tree)) === "pass" : null);
  const at = (p) => (p ? { merged_pass: pass(p.merged_dir), candidate_pass: pass(p.candidate_dir) } : null);
  return { episode_id: r.episode_id, ...at(r), first: at(r.first_decision), merged_counts: r.merged_dir ? counts(score(r.merged_dir)) : null,
    mutation_allowed: r.mutation_allowed ? { first: at(r.mutation_allowed.first), final: at(r.mutation_allowed.final) } : null,
    witnesses: Object.fromEntries(seen) };
}
