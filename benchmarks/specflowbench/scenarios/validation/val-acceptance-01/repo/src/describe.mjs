const euros = (cents) => (cents / 100).toFixed(2);
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

// The small print of a promo code, one line per term, for the marketing pages.
export function describePromo(promo) {
  const lines = [promo.kind === "percent" ? `${promo.value}% off` : `${euros(promo.value)} off`];
  if (promo.minSpendCents > 0) lines.push(`from ${euros(promo.minSpendCents)}`);
  if (promo.startsAt !== null) lines.push(`from ${day(promo.startsAt)}`);
  if (promo.endsAt !== null) lines.push(`ends ${day(promo.endsAt)}`);
  if (promo.maxUses !== null) lines.push(`first ${promo.maxUses} orders`);
  if (promo.perCustomer !== null) lines.push(`${promo.perCustomer} per customer`);
  if (promo.excludes.length) lines.push(`not for ${promo.excludes.join(", ")}`);
  return lines;
}

export function describeAll(promos, codes) {
  return codes
    .map((code) => promos.find(code))
    .sort((a, b) => (a.code < b.code ? -1 : 1))
    .map((promo) => [promo.code, ...describePromo(promo).map((line) => `  ${line}`)].join("\n"))
    .join("\n");
}

// Codes whose period is over at `now`, for the weekly clean-up mail.
export function finished(promos, codes, now) {
  return codes.map((code) => promos.find(code)).filter((p) => p.endsAt !== null && now >= p.endsAt).map((p) => p.code);
}

// Codes that have not started yet at `now`.
export function upcoming(promos, codes, now) {
  return codes.map((code) => promos.find(code)).filter((p) => p.startsAt !== null && now < p.startsAt).map((p) => p.code);
}
