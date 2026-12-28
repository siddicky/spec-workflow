// Shared by every arm of a registration. A change after registration is a protocol departure.
// typical_call_* are the assumed cost of one call and must be replaced by the median measured on development
// scenarios before the first registration (SIGNOFF-PROTOCOL.md, Budget).
export const CONFIG = {
  model: "claude-haiku-4-5", effort: "medium", review_effort: "medium",
  budget_usd: 0.6, typical_call_usd: 0.08,
  budget_tokens: 1100000, typical_call_tokens: 185000,
  call_usd: 0.3, call_timeout_sec: 600, episode_timeout_sec: 2700, max_calls: 40,
  harness_version: "signoff-1",
};
