import { RateError } from "./errors.mjs";

// Half a cent rounds away from zero.
export const roundCents = (value) => Math.sign(value) * Math.round(Math.abs(value)) || 0;

// Resolves to { cents, asOf }.
export async function convert(rates, { cents, from, to, now }) {
  if (!Number.isInteger(cents)) throw new RateError("BAD_AMOUNT", `not whole cents: ${cents}`);
  const { rate, asOf } = await rates.getRate(from, to, { now });
  return { cents: roundCents(cents * rate), asOf };
}
