import { TABLE } from "./generated/rates.mjs";
import { RateError } from "./errors.mjs";

export const regions = () => Object.keys(TABLE).sort();

export function ratesFor(region) {
  if (!Object.hasOwn(TABLE, region)) throw new RateError("UNKNOWN_REGION", `no rates for region ${region}`);
  return TABLE[region];
}

// The first band the parcel fits in; a band's upper weight still belongs to it.
export function bandFor(rates, grams) {
  const band = rates.bands.find((b) => grams <= b.upToGrams);
  if (!band) throw new RateError("TOO_HEAVY", `${grams} g is over the limit for ${rates.region}`);
  return band;
}

// Half a cent rounds up.
export const taxOn = (cents, bps) => Math.floor((cents * bps + 5000) / 10000);
