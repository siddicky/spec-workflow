import { RateError } from "./errors.mjs";
import { createQuotes } from "./quotes.mjs";

const PIVOT = "USD";

function checkCurrency(currency) {
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) throw new RateError("BAD_CURRENCY", `not a currency: ${currency}`);
}

export function createRates({ source, maxAgeMs, graceMs = 0 }) {
  const quotes = createQuotes();

  // Asks the source and remembers a sensible answer. Resolves to why there was none, or null.
  async function refresh(currency, now) {
    try {
      const { rate, asOf } = await source.fetch(currency);
      if (!Number.isFinite(rate) || rate <= 0 || !(asOf <= now)) return "the source gave a bad quote";
      quotes.put(currency, { rate, asOf });
      return null;
    } catch (error) {
      return error.message;
    }
  }

  // The dollar price of one unit of the currency: { rate, asOf, stale }
  async function dollarPrice(currency, now, allowStale) {
    if (currency === PIVOT) return { rate: 1, asOf: now, stale: false };
    const before = quotes.get(currency);
    const best = () => {
      const last = quotes.get(currency);
      return before && before.asOf > last.asOf ? before : last;
    };
    const age = () => now - (best()?.asOf ?? -Infinity);
    const problem = age() <= maxAgeMs ? null : await refresh(currency, now);
    const quote = best();
    if (!quote) throw new RateError("NO_RATE", `no rate for ${currency}: ${problem}`);
    const stale = age() > maxAgeMs;
    if (stale && !(allowStale && age() <= maxAgeMs + graceMs)) throw new RateError("STALE_RATE", `the rate for ${currency} is too old`);
    return { ...quote, stale };
  }

  return {
    // Resolves to { rate, asOf, stale }.
    async getRate(from, to, { now, allowStale = false }) {
      checkCurrency(from);
      checkCurrency(to);
      if (from === to) return { rate: 1, asOf: now, stale: false };
      const a = await dollarPrice(from, now, allowStale);
      const b = await dollarPrice(to, now, allowStale);
      return { rate: a.rate / b.rate, asOf: Math.min(a.asOf, b.asOf), stale: a.stale || b.stale };
    },

    // The remembered dollar price of a currency, { rate, asOf }, or null. Does not ask the source.
    known(currency) {
      checkCurrency(currency);
      const quote = quotes.get(currency);
      return quote && { rate: quote.rate, asOf: quote.asOf };
    },
  };
}
