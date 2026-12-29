// Who answers a lane held by a PLAN: DEVIATES line. Shared by the tracker, the dispatcher and spec-settings.
//   ask          the operator answers, however long it takes
//   ask_timeout  the operator is asked; back_to_plan is taken when no answer comes within hold_timeout_sec
//   auto_policy  the tracker answers at once: rule 5, else back to the plan while iterations are left, then accept or return
//   always_back  the tracker answers at once: rule 5, else back to the plan while iterations are left, then return
//   rule 5       accept: the task would close without the deviation, the DEFECT-FILES line is a usable file list, every
//                file on it is test or helper code, and nothing the tracker measured speaks against the close
export const HOLD_POLICIES = ["ask", "ask_timeout", "auto_policy", "always_back"];
export const HOLD_TIMEOUT_DEFAULT_SEC = 15;
export const HOLD_TIMEOUT_MIN_SEC = 5;
export const HOLD_TIMEOUT_MAX_SEC = 3600;

export const holdPolicyOf = (s) => (HOLD_POLICIES.includes(s?.hold_policy) ? s.hold_policy : "ask");
export const holdTimeoutOf = (s) => (holdPolicyOf(s) === "ask_timeout" ? s.hold_timeout_sec ?? HOLD_TIMEOUT_DEFAULT_SEC : null);
// the policies whose hold stays open for an operator; the others are answered inside record_lane_attest
export const holdAsks = (s) => ["ask", "ask_timeout"].includes(holdPolicyOf(s));
export const holdPolicyLabel = (policy, timeoutSec) => (policy === "ask_timeout" ? `ask_timeout (${timeoutSec ?? HOLD_TIMEOUT_DEFAULT_SEC} s)` : policy);
export const holdPolicyFields = (policy, timeoutSec) => ({ hold_policy: policy, ...(policy === "ask_timeout" ? { hold_timeout_sec: timeoutSec ?? HOLD_TIMEOUT_DEFAULT_SEC } : {}) });

// why {hold_policy, hold_timeout_sec} as a caller passed them is refused, or null
export function holdPolicyError({ hold_policy, hold_timeout_sec } = {}) {
  if (hold_policy !== undefined && !HOLD_POLICIES.includes(hold_policy)) return `hold_policy must be one of ${HOLD_POLICIES.join("|")}`;
  if (hold_timeout_sec === undefined) return null;
  if (hold_policy !== "ask_timeout") return "hold_timeout_sec needs hold_policy ask_timeout";
  if (!Number.isInteger(hold_timeout_sec) || hold_timeout_sec < HOLD_TIMEOUT_MIN_SEC || hold_timeout_sec > HOLD_TIMEOUT_MAX_SEC)
    return `hold_timeout_sec must be a whole number from ${HOLD_TIMEOUT_MIN_SEC} to ${HOLD_TIMEOUT_MAX_SEC}`;
  return null;
}
