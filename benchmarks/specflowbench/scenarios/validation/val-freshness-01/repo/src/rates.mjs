import { RateError } from "./errors.mjs";
import { createQuotes } from "./quotes.mjs";

const PIVOT = "USD";

function checkCurrency(currency) {
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) throw new RateError("BAD_CURRENCY", `not a currency: ${currency}`);
}

export function createRates({ source, maxAgeMs }) {
  const quotes = createQuotes();

  // The dollar price of one unit of the currency: { rate, asOf }
  async function dollarPrice(currency, now) {
    if (currency === PIVOT) return { rate: 1, asOf: now };
    const known = quotes.get(currency);
    if (known && now - known.fetchedAt <= maxAgeMs) return known;
    let quote;
    try {
      quote = await source.fetch(currency);
    } catch (error) {
      if (known) return known;
      throw new RateError("NO_RATE", `no rate for ${currency}: ${error.message}`);
    }
    quotes.put(currency, quote, now);
    return quote;
  }

  return {
    // Resolves to { rate, asOf }.
    async getRate(from, to, { now }) {
      checkCurrency(from);
      checkCurrency(to);
      if (from === to) return { rate: 1, asOf: now };
      const a = await dollarPrice(from, now);
      const b = await dollarPrice(to, now);
      return { rate: a.rate / b.rate, asOf: b.asOf };
    },

    // The remembered dollar price of a currency, { rate, asOf }, or null. Does not ask the source.
    known(currency) {
      checkCurrency(currency);
      const quote = quotes.get(currency);
      return quote && { rate: quote.rate, asOf: quote.asOf };
    },
  };
}
