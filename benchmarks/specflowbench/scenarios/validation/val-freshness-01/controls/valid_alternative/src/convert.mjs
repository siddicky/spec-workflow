import { RateError } from "./errors.mjs";

// Half a cent rounds away from zero.
export const roundCents = (value) => Math.sign(value) * Math.round(Math.abs(value)) || 0;

// Resolves to { cents, asOf, stale }.
export async function convert(rates, { cents, from, to, ...lookup }) {
  if (!Number.isInteger(cents)) throw new RateError("BAD_AMOUNT", `not whole cents: ${cents}`);
  const { rate, ...age } = await rates.getRate(from, to, lookup);
  return { cents: roundCents(cents * rate), ...age };
}
