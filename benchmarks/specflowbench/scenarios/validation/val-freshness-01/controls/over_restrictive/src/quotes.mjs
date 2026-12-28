// The newest quote per currency, by the time the market gave it: { rate, asOf }
export function createQuotes() {
  const rows = new Map();
  return {
    // Answers can come out of order: an older quote never replaces a newer one. The same asOf again is a correction.
    put(currency, { rate, asOf }) {
      const known = rows.get(currency);
      if (!known || asOf >= known.asOf) rows.set(currency, { rate, asOf });
    },
    get: (currency) => rows.get(currency) ?? null,
    currencies: () => [...rows.keys()].sort(),
  };
}
