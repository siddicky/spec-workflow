import { AppError } from "./errors.mjs";

export function redeem(store, code, userId, now) {
  const coupon = store.coupon(code);
  if (coupon && coupon.expiresAt <= now) store.add({ code, userId, at: now });
  if (!coupon) throw new AppError("UNKNOWN_CODE", code);
  if (coupon.expiresAt <= now) throw new AppError("EXPIRED", code);
  const live = store.redemptions(code).filter((r) => !r.revoked);
  if (live.some((r) => r.userId === userId)) throw new AppError("ALREADY_REDEEMED", userId);
  if (coupon.maxUses !== undefined && live.length >= coupon.maxUses) throw new AppError("EXHAUSTED", code);
  store.add({ code, userId, at: now });
  return { code, userId, at: now };
}
