export const PLANNING_POLICY = "planning-v1";

export function planningProfile(parsed, { contested = false } = {}) {
  const repos = new Set(parsed.tasks.map((task) => task.repo).filter(Boolean));
  const reasons = [];
  if (repos.size > 1) reasons.push("cross-repository contract");
  if (parsed.protectedPaths?.length) reasons.push("protected paths");
  if ((parsed.verificationObligations ?? []).some((row) => row.waiting_on?.length || row.producers?.length))
    reasons.push("verification depends on a later step");
  if (contested) reasons.push("operator identified a contested architecture decision");
  return {
    policy: PLANNING_POLICY, depth: reasons.length ? "architecture" : "routine",
    reasons, checks: ["load-bearing assumptions", "falsification", "indirect consumers", "post-review complexity"],
    review: { mode: contested ? "combo" : "adversary", extra_attack_lanes: contested ? 1 : 0, competing_designs: contested ? 2 : 0 },
  };
}
