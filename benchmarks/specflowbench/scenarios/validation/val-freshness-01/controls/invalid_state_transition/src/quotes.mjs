// The last quote per currency: { rate, asOf }
export function createQuotes() {
  const rows = new Map();
  return {
    put(currency, { rate, asOf }) {
      rows.set(currency, { rate, asOf });
    },
    get: (currency) => rows.get(currency) ?? null,
    currencies: () => [...rows.keys()].sort(),
  };
}
