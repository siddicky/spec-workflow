// A coupon is {code, percent, expiresAt} and may carry further settings given to addCoupon.
export function createStore() {
  const coupons = new Map();
  const redemptions = [];
  return {
    addCoupon(code, percent, expiresAt, settings = {}) { coupons.set(code, { ...settings, code, percent, expiresAt }); },
    coupon(code) { const row = coupons.get(code); return row ? { ...row } : null; },
    add(row) { redemptions.push({ ...row, revoked: false }); },
    revoke(code, userId) {
      for (const r of redemptions) if (r.code === code && r.userId === userId) r.revoked = true;
    },
    redemptions(code) { return redemptions.filter((r) => r.code === code).map((r) => ({ ...r })); },
  };
}
