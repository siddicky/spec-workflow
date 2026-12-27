import { convert } from "./convert.mjs";

// entries: [{ label, cents, currency }]
// Resolves to { currency, lines: [{ label, cents }], totalCents, asOf, stale }, everything in `currency`.
export async function statement(rates, { entries, currency, now, allowStale = false }) {
  const lines = [];
  let totalCents = 0;
  let asOf = now; // of the oldest rate
  let stale = false;
  for (const entry of entries) {
    const converted = await convert(rates, { cents: entry.cents, from: entry.currency, to: currency, now, allowStale });
    lines.push({ label: entry.label, cents: converted.cents });
    totalCents += converted.cents;
    asOf = Math.min(asOf, converted.asOf);
    stale ||= converted.stale;
  }
  return { currency, lines, totalCents, asOf, stale };
}
