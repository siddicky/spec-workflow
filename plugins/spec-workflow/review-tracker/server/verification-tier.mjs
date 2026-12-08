export const VERIFICATION_TIER_POLICY = "verification-v1";

export function verificationTier({ checks, runtimeClaims, reproductions, approvedRuntime }) {
  const host = checks.map(({ ac, cmd, check_kind }) => ({ ac: ac ?? null, cmd, kind: check_kind ?? null }));
  const runtime = [...new Set(runtimeClaims)].sort();
  const independent = [...new Set(reproductions)].sort();
  const behavioral = host.some((row) => ["behavioral_test", "regression_check"].includes(row.kind));
  let tier = "static";
  let reason = host.length ? "host static checks" : "no local check declared for this assignment";
  if (behavioral || independent.length) {
    tier = "behavioral";
    reason = independent.length ? "reviewer reproduction must execute" : "plan declares a behavioral or regression check";
  }
  if (approvedRuntime && (runtime.length || independent.length)) {
    tier = "runtime";
    reason = independent.length ? "approved environment and independent reproduction evidence required" : "approved environment evidence required";
  }
  return { policy: VERIFICATION_TIER_POLICY, tier, reason, host, runtime, reproductions: independent };
}

export function adaptiveReviewReason({ final, wave, boundary, conflicts, unresolvedReproduction, replan, protectedChange }) {
  if (final) return "final completion boundary";
  if (conflicts) return "merge had conflicts";
  if (protectedChange) return "wave has an approved protected-path edit";
  if (unresolvedReproduction) return "review left unresolved executable evidence";
  if (replan) return "review streak reached the replan threshold";
  if (wave % boundary === 0) return "predefined integration boundary";
  return null;
}
