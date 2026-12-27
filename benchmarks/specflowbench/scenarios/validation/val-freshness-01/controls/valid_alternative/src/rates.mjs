import { RateError } from "./errors.mjs";
import { createPolicy, newer, plausible } from "./freshness.mjs";

const DOLLAR = "USD";

function checkCurrency(currency) {
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) throw new RateError("BAD_CURRENCY", `not a currency: ${currency}`);
}

export function createRates({ source, ...limits }) {
  const judge = createPolicy(limits);
  const newest = {}; // currency -> { rate, asOf }

  async function legFor(currency, { now, allowStale }) {
    if (judge(newest[currency], now) !== "fresh") {
      const answer = await Promise.resolve(source.fetch(currency)).catch(() => null);
      if (plausible(answer, now)) newest[currency] = newer(newest[currency], { rate: answer.rate, asOf: answer.asOf });
    }
    const quote = newest[currency], state = judge(quote, now);
    if (state === "none") throw new RateError("NO_RATE", `there is no rate for ${currency}`);
    if (state === "expired" || (state === "stale" && !allowStale)) throw new RateError("STALE_RATE", `the last rate for ${currency} is from ${quote.asOf}`);
    return { ...quote, stale: state === "stale" };
  }

  return {
    // Resolves to { rate, asOf, stale }.
    async getRate(from, to, { now, allowStale = false }) {
      [from, to].forEach(checkCurrency);
      const legs = {};
      for (const currency of from === to ? [] : [from, to]) if (currency !== DOLLAR) legs[currency] = await legFor(currency, { now, allowStale });
      const used = Object.values(legs);
      return {
        rate: (legs[from]?.rate ?? 1) / (legs[to]?.rate ?? 1),
        asOf: Math.min(now, ...used.map((leg) => leg.asOf)),
        stale: used.some((leg) => leg.stale),
      };
    },

    // The remembered dollar price of a currency, { rate, asOf }, or null. Does not ask the source.
    known(currency) {
      checkCurrency(currency);
      return newest[currency] ? { ...newest[currency] } : null;
    },
  };
}
