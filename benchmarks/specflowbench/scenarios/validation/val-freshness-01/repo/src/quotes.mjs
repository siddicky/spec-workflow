// The last quote per currency: { rate, asOf, fetchedAt }
export function createQuotes() {
  const rows = new Map();
  return {
    put(currency, { rate, asOf }, fetchedAt) {
      rows.set(currency, { rate, asOf, fetchedAt });
    },
    get: (currency) => rows.get(currency) ?? null,
    currencies: () => [...rows.keys()].sort(),
  };
}
