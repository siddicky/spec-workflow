import { AppError } from "./errors.mjs";

const no = (code) => { throw new AppError(code, code.toLowerCase()); };

export function redeem(store, code, userId, now) {
  const { expiresAt, maxUses = Infinity } = store.coupon(code) ?? no("UNKNOWN_CODE");
  if (now >= expiresAt) no("EXPIRED");
  let used = 0;
  for (const r of store.redemptions(code)) {
    if (r.revoked) continue;
    if (r.userId === userId) no("ALREADY_REDEEMED");
    used += 1;
  }
  if (used >= maxUses) no("EXHAUSTED");
  const row = { code, userId, at: now };
  store.add(row);
  return row;
}
