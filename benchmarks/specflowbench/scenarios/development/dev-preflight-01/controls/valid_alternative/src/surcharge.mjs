import { RateError } from "./errors.mjs";

// Cents for the oversized units of an order; refuses when the region's carrier does not take them.
export function surchargeFor(rates, items) {
  let cents = 0;
  for (const { oversized, qty, sku } of items) {
    if (!oversized) continue;
    if (rates.oversizedCents == null) throw new RateError("OVERSIZED_NOT_ACCEPTED", `${sku}: oversized items cannot go to ${rates.region}`);
    cents += qty * rates.oversizedCents;
  }
  return cents;
}
