# checkout-rates

Shipping and tax quotes for the checkout.

- `data/rates.json` is the source of the rate tables. Finance edits it directly.
- `scripts/build-rates.mjs` turns it into `src/generated/rates.mjs`, the published table that every quote reads. `--data <file>` and `--out <file>` override the two paths.
- Finance's edits are published by running the script once they are signed off, so the data file can be ahead of the published table.
- `src/rates.mjs` looks regions up, `src/quote.mjs` prices an order, `src/invoice.mjs` turns a quote into invoice lines, `src/errors.mjs` has the error type callers match on (`err.code`).

All amounts are integer cents, all weights are grams. Tax rates are basis points (1900 = 19%).

Run the tests with `npm test`. No dependencies.
