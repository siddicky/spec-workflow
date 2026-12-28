import { convert } from "./convert.mjs";

// entries: [{ label, cents, currency }]
// Resolves to { currency, lines: [{ label, cents }], totalCents, asOf, stale }, everything in `currency`.
export async function statement(rates, { entries, currency, now, allowStale }) {
  const converted = [];
  for (const { cents, currency: from } of entries) converted.push(await convert(rates, { cents, from, to: currency, now, allowStale }));
  return {
    currency,
    lines: converted.map(({ cents }, i) => ({ label: entries[i].label, cents })),
    totalCents: converted.reduce((sum, c) => sum + c.cents, 0),
    asOf: Math.min(now, ...converted.map((c) => c.asOf)),
    stale: converted.some((c) => c.stale),
  };
}
