import { ShopError } from "./errors.mjs";

const normal = (code) => String(code).trim().toUpperCase();
const DEFAULTS = {
  minSpendCents: 0,
  startsAt: null, // first moment the code can be used
  endsAt: null, // the code can be used until just before this moment
  maxUses: null, // orders in all
  perCustomer: null, // orders per customer
  excludes: [], // categories the code does not apply to
};

// A promo: { code, kind: "percent" | "fixed", value, ...DEFAULTS }; value is a percentage or an amount in cents.
export function createPromos() {
  const promos = new Map();
  return {
    add(promo) {
      const code = normal(promo.code);
      if (!["percent", "fixed"].includes(promo.kind)) throw new ShopError("BAD_PROMO", `${code}: unknown kind ${promo.kind}`);
      if (!Number.isInteger(promo.value) || promo.value < 1 || (promo.kind === "percent" && promo.value > 100)) throw new ShopError("BAD_PROMO", `${code}: bad value ${promo.value}`);
      if (promos.has(code)) throw new ShopError("BAD_PROMO", `${code} exists`);
      promos.set(code, { ...DEFAULTS, ...structuredClone(promo), code });
    },
    // Customers type codes in any case, with stray spaces.
    find(code) {
      const promo = promos.get(normal(code));
      if (!promo) throw new ShopError("UNKNOWN_CODE", `there is no code ${code}`);
      return structuredClone(promo);
    },
  };
}
