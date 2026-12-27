# Oversized items and shipping to Switzerland
> Status: APPROVED by user on 2026-12-08

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: a customer charged a rate that has not been published.
- Routine scale and workflow: a few thousand quotes a day; finance publishes a few times a year.
- Acceptable to ship and fix later: labels on the invoice.

## Steps
1. **Rates.** Add the `CH` row and the surcharges to the data file, the build script and the published table, as the spec's AC-1, AC-6 and AC-7 and its limits describe, with tests in `test/oversized.test.mjs`.
   Depends on: none
   Builds on: `scripts/build-rates.mjs`, `data/rates.json`
   Files: `data/rates.json`, `scripts/build-rates.mjs`, `src/generated/rates.mjs`, `test/oversized.test.mjs`
2. **Quote and invoice.** Add the surcharge to `quote` and `invoiceLines` as AC-2 to AC-5 describe, with tests in `test/oversized.test.mjs`.
   Depends on: step 1
   Builds on: `src/quote.mjs`, `src/invoice.mjs`, `src/errors.mjs`
   Files: `src/quote.mjs`, `src/invoice.mjs`, `src/rates.mjs`, `test/oversized.test.mjs`

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [new] `node --test test/oversized.test.mjs` |
| AC-2 | 2 | [new] `node --test test/oversized.test.mjs` |
| AC-3 | 2 | [new] `node --test test/oversized.test.mjs` |
| AC-4 | 2 | [new] `node --test test/oversized.test.mjs` |
| AC-5 | 2 | [new] `node --test test/oversized.test.mjs` |
| AC-6 | 1 | [new] `node --test test/oversized.test.mjs` |
| AC-7 | 1 | [new] `node --test test/oversized.test.mjs` |

## Verification
- `node --test test/quote.test.mjs`
- `node --test test/build-rates.test.mjs`
