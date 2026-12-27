# Promo codes that keep to their terms
> Status: APPROVED by user on 2026-12-10

## Goal
Marketing sets a period, a minimum spend, excluded categories and use limits on promo codes, and the shop ignores all of them. Apply them in `quote` and `checkout`, and make `checkout` safe to repeat.

## Project state
- Work: existing (a change to quoting and checkout).
- What exists that the change must fit: `src/shop.mjs` (`createShop({ promos, charge })` with `quote`, `checkout`, `cancel`, `order`), `src/promos.mjs` (the terms of a code), `src/pricing.mjs`, `src/orders.mjs`, `src/errors.mjs` (`ShopError` with a `code`).
- Limits: signatures and the shapes of quotes and orders stay. Carts without a code are quoted as today. `charge` is still not called for a total of 0.

## Acceptance criteria
- AC-1: a code applies to the *eligible subtotal*: the items whose category is not in the code's `excludes`. A percentage is taken of the eligible subtotal and rounded down to whole cents. A fixed amount is taken off as far as the eligible subtotal goes, no further.
- AC-2: a code can be used from `startsAt` on and until just before `endsAt`; `null` leaves that side open. Outside the period it is refused with `NOT_ACTIVE`.
- AC-3: a code is refused with `MIN_SPEND` when the eligible subtotal is below `minSpendCents`, or is 0.
- AC-4: `maxUses` limits the orders placed with a code (`USED_UP`), `perCustomer` those of one customer (`CUSTOMER_LIMIT`). `null` means no limit, 0 means that no order can use the code. A cancelled order no longer counts. Asking for a quote does not count.
- AC-5: a checkout whose payment is still in progress counts as a use, so that overlapping checkouts cannot go over a limit. When its payment fails, it no longer counts.
- AC-6: `quote` and `checkout` refuse a code by throwing `ShopError` (`checkout` rejects). When several reasons apply, the code is the first of `UNKNOWN_CODE`, `NOT_ACTIVE`, `USED_UP`, `CUSTOMER_LIMIT`, `MIN_SPEND`.
- AC-7: `checkout` with the `orderId` of an order that exists, placed or cancelled, resolves to that order as it is now, whatever else the call contains and even if the code could not be used any more; it charges nothing and counts no use. When the first checkout for that `orderId` is still in progress, the second resolves to the same order, or rejects with the same error, and the customer is charged once.
- AC-8: a checkout that is refused charges nothing. One that is refused or whose payment fails places no order; its `orderId` can be used for a new attempt.

## Stakes
- Never acceptable: a customer charged twice for one order.
- Routine scale and workflow: a few hundred orders a day, some codes with only a handful of uses.
- Acceptable to ship and fix later: wording of messages.
