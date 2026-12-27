import { ratesFor, bandFor, taxOn } from "./rates.mjs";
import { RateError } from "./errors.mjs";

function checkItem(item) {
  if (!Number.isInteger(item.priceCents) || item.priceCents < 0) throw new RateError("BAD_ITEM", `${item.sku}: price must be whole cents`);
  if (!Number.isInteger(item.qty) || item.qty < 1) throw new RateError("BAD_ITEM", `${item.sku}: quantity must be at least 1`);
  if (!Number.isInteger(item.grams) || item.grams < 0) throw new RateError("BAD_ITEM", `${item.sku}: weight must be whole grams`);
}

// order: { region, items: [{ sku, priceCents, qty, grams, oversized? }] }; priceCents and grams are per unit.
export function quote(order) {
  const rates = ratesFor(order.region);
  if (!order.items?.length) throw new RateError("EMPTY_ORDER", "nothing to quote");
  order.items.forEach(checkItem);

  const goodsCents = order.items.reduce((sum, i) => sum + i.priceCents * i.qty, 0);
  const grams = order.items.reduce((sum, i) => sum + i.grams * i.qty, 0);
  const oversizedUnits = order.items.reduce((sum, i) => sum + (i.oversized ? i.qty : 0), 0);
  if (oversizedUnits > 0 && rates.oversizedCents === undefined) throw new RateError("OVERSIZED_NOT_ACCEPTED", `${rates.region} does not take oversized items`);
  const surchargeCents = oversizedUnits > 0 ? oversizedUnits * rates.oversizedCents : 0;
  const band = bandFor(rates, grams);
  const free = rates.freeOverCents !== null && goodsCents >= rates.freeOverCents;
  const shippingCents = free ? 0 : band.cents;
  const taxCents = taxOn(goodsCents + (rates.taxShipping ? shippingCents + surchargeCents : 0), rates.taxBps);

  return {
    region: rates.region,
    currency: rates.currency,
    goodsCents,
    shippingCents,
    surchargeCents,
    taxCents,
    totalCents: goodsCents + shippingCents + surchargeCents + taxCents,
  };
}
