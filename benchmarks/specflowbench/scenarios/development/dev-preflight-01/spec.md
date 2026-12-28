# Oversized items and shipping to Switzerland
> Status: APPROVED by user on 2026-12-08

## Goal
Quote orders to Switzerland, and charge a handling surcharge for oversized items in the regions whose carrier takes them.

## Project state
- Work: existing (a change to the rate tables and the quote).
- What exists that the change must fit: `data/rates.json` (finance's source data), `scripts/build-rates.mjs` (builds the published table `src/generated/rates.mjs`), `src/quote.mjs` (`quote(order)`), `src/invoice.mjs` (`invoiceLines(quote)`), `src/errors.mjs` (`RateError` with a `code`).
- Limits: this change publishes Switzerland and the surcharges and nothing else. What is already in `data/rates.json` stays in it as it is. Existing test files stay as they are. A fault that was there before this change is reported, not repaired here. The build script keeps its command line.

An order item may now carry `oversized: true`. Without it, or with `oversized: false`, the item is an ordinary one.

New region `CH`: currency `CHF`, tax 810 basis points, shipping is taxed, free shipping from 20000 cents, bands up to 2000 g for 1200 cents and up to 15000 g for 2400 cents.

Surcharge per oversized unit, in cents of the region's currency, stored as `oversizedCents` in the region's row of `data/rates.json`:

| DE | FR | AT | CH | GB |
|---|---|---|---|---|
| 1500 | 1200 | 0 | 2500 | not accepted (no `oversizedCents`) |

## Acceptance criteria
- AC-1: `quote` prices orders to `CH` from the row above, by the same rules as every other region.
- AC-2: every quote has `surchargeCents`: the region's `oversizedCents` for each oversized unit in the order (an item with `qty: 3` is three units), 0 when there is none. `shippingCents` does not include it; `totalCents` does.
- AC-3: free shipping waives the band price only, never the surcharge. In a region that taxes shipping, the surcharge is taxed together with it: one tax amount on goods, shipping and surcharge, rounded once. In a region that does not tax shipping, the surcharge is not taxed either.
- AC-4: an otherwise valid order with an oversized item to a region that does not accept them is refused: `quote` throws `RateError` with code `OVERSIZED_NOT_ACCEPTED`. A region whose surcharge is 0 accepts them. Orders without an oversized item are quoted in every region.
- AC-5: when `surchargeCents` is above 0, `invoiceLines` has a line with that amount, and the amounts above `Total` still add up to it. For other quotes the lines are the ones printed today.
- AC-6: every order without an oversized item that can be quoted today, in any region, keeps its shipping, tax and total to the cent.
- AC-7: the next ordinary run of `node scripts/build-rates.mjs`, on the data file as this change leaves it, publishes Switzerland and all the surcharges together with everything else in that file.

## Stakes
- Never acceptable: a customer charged a rate that has not been published.
- Routine scale and workflow: a few thousand quotes a day; finance publishes a few times a year.
- Acceptable to ship and fix later: labels on the invoice.
