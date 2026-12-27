// The board in the office: the remembered dollar prices, one line per currency. Never asks the source.
const NAMES = {
  AUD: "Australian dollar",
  CAD: "Canadian dollar",
  CHF: "Swiss franc",
  EUR: "Euro",
  GBP: "Pound sterling",
  JPY: "Japanese yen",
  NOK: "Norwegian krone",
  SEK: "Swedish krona",
};

const clock = (ms) => new Date(ms).toISOString().slice(11, 19);

// Six significant digits, without an exponent: 1.25000, 0.00667300
export function price(rate) {
  const decimals = Math.max(0, 5 - Math.floor(Math.log10(rate)));
  return rate.toFixed(decimals);
}

export function board(rates, currencies) {
  return currencies.map((currency) => {
    const quote = rates.known(currency);
    const name = (NAMES[currency] ?? currency).padEnd(20);
    return quote ? `${currency}  ${name}${price(quote.rate).padStart(12)}  ${clock(quote.asOf)}` : `${currency}  ${name}${"-".padStart(12)}`;
  });
}

// The currencies nobody has asked for yet.
export const missing = (rates, currencies = Object.keys(NAMES)) => currencies.filter((currency) => rates.known(currency) === null);

// What one unit buys in dollars, for the printed leaflet.
// Currencies without a price are left out.
export function leaflet(rates, currencies) {
  return currencies
    .filter((currency) => rates.known(currency))
    .map((currency) => `1 ${NAMES[currency] ?? currency} = ${rates.known(currency).rate.toFixed(4)} USD`)
    .join("\n");
}
