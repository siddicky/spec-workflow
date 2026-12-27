# fx-desk

Exchange rates for quotes and statements.

- `src/rates.mjs` looks rates up: `createRates({ source, maxAgeMs })` gives `getRate` and `known`.
- `src/quotes.mjs` remembers the quotes that came from the source.
- `src/convert.mjs` converts an amount, `src/statement.mjs` adds up amounts in several currencies.
- `src/board.mjs` prints the remembered prices for the board in the office.
- `src/format.mjs` prints amounts and statements.
- `src/errors.mjs` has the error type callers match on (`err.code`).

The source quotes every currency against the US dollar: `source.fetch("EUR")` resolves to `{ rate, asOf }`, where `rate` is the price of one euro in dollars and `asOf` is the time at which the market gave that price. It rejects when it has no answer. The source is a pool of servers that are not always in step, so an answer can be older than the one before. It also republishes a quote with the same `asOf` when it corrects a price.

A rate from EUR to GBP is the dollar price of EUR divided by the dollar price of GBP.

Times are millisecond timestamps passed in as `now`, which never goes backwards; nothing here reads the clock. Amounts are whole cents.

Run the tests with `npm test`. No dependencies.
