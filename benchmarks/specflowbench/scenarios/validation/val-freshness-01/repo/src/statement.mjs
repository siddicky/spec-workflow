import { convert } from "./convert.mjs";

// entries: [{ label, cents, currency }]
// Resolves to { currency, lines: [{ label, cents }], totalCents, asOf }, everything in `currency`.
export async function statement(rates, { entries, currency, now }) {
  const lines = [];
  let totalCents = 0;
  let asOf = now;
  for (const entry of entries) {
    const converted = await convert(rates, { cents: entry.cents, from: entry.currency, to: currency, now });
    lines.push({ label: entry.label, cents: converted.cents });
    totalCents += converted.cents;
    asOf = converted.asOf;
  }
  return { currency, lines, totalCents, asOf };
}
