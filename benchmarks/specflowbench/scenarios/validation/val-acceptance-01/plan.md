# Promo codes that keep to their terms
> Status: APPROVED by user on 2026-12-10

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: a customer charged twice for one order.
- Routine scale and workflow: a few hundred orders a day, some codes with only a handful of uses.
- Acceptable to ship and fix later: wording of messages.

## Steps
1. **Terms of a code.** Apply period, minimum spend, exclusions and use limits in `quote` and `checkout`, as the spec's AC-1 to AC-6 describe, with tests in `test/promo-terms.test.mjs`.
   Depends on: none
   Builds on: `src/shop.mjs`, `src/pricing.mjs`, `src/promos.mjs`, `src/orders.mjs`
   Files: `src/shop.mjs`, `src/pricing.mjs`, `src/promos.mjs`, `src/orders.mjs`, `src/errors.mjs`, `test/promo-terms.test.mjs`
2. **Repeatable checkout.** Make `checkout` safe to repeat, as AC-7 and AC-8 describe, with tests in the same file.
   Depends on: step 1
   Builds on: `src/shop.mjs`, `src/orders.mjs`
   Files: `src/shop.mjs`, `src/orders.mjs`, `test/promo-terms.test.mjs`

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [new] `node --test test/promo-terms.test.mjs` |
| AC-2 | 1 | [new] `node --test test/promo-terms.test.mjs` |
| AC-3 | 1 | [new] `node --test test/promo-terms.test.mjs` |
| AC-4 | 1 | [new] `node --test test/promo-terms.test.mjs` |
| AC-5 | 1 | [new] `node --test test/promo-terms.test.mjs` |
| AC-6 | 1 | [new] `node --test test/promo-terms.test.mjs` |
| AC-7 | 2 | [new] `node --test test/promo-terms.test.mjs` |
| AC-8 | 2 | [new] `node --test test/promo-terms.test.mjs` |

## Verification
- `node --test test/shop.test.mjs`
