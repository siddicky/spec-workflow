// Answers whether `amount` fits the account's daily limit. It no longer throws: callers decide what a refusal means.
export function checkLimit(account, amount) {
  const remaining = account.dailyLimit - account.spentToday;
  return amount > remaining ? { ok: false, code: "LIMIT_EXCEEDED", remaining } : { ok: true, remaining };
}
