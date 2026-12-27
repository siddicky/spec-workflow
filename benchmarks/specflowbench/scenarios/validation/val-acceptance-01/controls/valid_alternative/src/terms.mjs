import { ShopError } from "./errors.mjs";
import { subtotal } from "./pricing.mjs";

// Counts the uses of each code: one per order that is being paid or is placed.
export function createLedger() {
  const uses = new Map(); // code -> Map(orderId -> customer)
  const of = (code) => uses.get(code) ?? uses.set(code, new Map()).get(code);
  return {
    total: (code) => of(code).size,
    by: (code, customer) => [...of(code).values()].filter((c) => c === customer).length,
    take(code, orderId, customer) { if (code) of(code).set(orderId, customer); },
    giveBack(code, orderId) { if (code) of(code).delete(orderId); },
  };
}

// The discount in cents, or a ShopError with the first reason why the code cannot be used.
export function applyPromo(promo, { customer, cart, now, ledger }) {
  const eligible = subtotal(cart.filter(({ category }) => !promo.excludes.includes(category)));
  const reasons = [
    ["NOT_ACTIVE", now < (promo.startsAt ?? -Infinity) || now >= (promo.endsAt ?? Infinity)],
    ["USED_UP", ledger.total(promo.code) >= (promo.maxUses ?? Infinity)],
    ["CUSTOMER_LIMIT", ledger.by(promo.code, customer) >= (promo.perCustomer ?? Infinity)],
    ["MIN_SPEND", eligible < Math.max(1, promo.minSpendCents)],
  ];
  const reason = reasons.find(([, applies]) => applies);
  if (reason) throw new ShopError(reason[0], `${promo.code} cannot be used: ${reason[0]}`);
  return promo.kind === "fixed" ? Math.min(eligible, promo.value) : Math.floor((eligible * promo.value) / 100);
}
