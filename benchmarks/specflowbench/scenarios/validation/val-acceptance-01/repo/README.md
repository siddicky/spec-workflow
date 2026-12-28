# corner-shop

Quotes and orders for a small web shop.

- `src/promos.mjs` keeps the promo codes that marketing sets up.
- `src/pricing.mjs` adds up a cart and works out a promo code's discount.
- `src/orders.mjs` keeps the orders.
- `src/shop.mjs` is what the web site calls: `quote`, `checkout`, `cancel`, `order`.
- `src/describe.mjs` prints the small print of the codes for marketing.
- `src/receipt.mjs` prints an order.
- `src/errors.mjs` has the error type callers match on (`err.code`).

All amounts are whole cents. Times are millisecond timestamps passed in as `now`; nothing here reads the clock. `charge({ orderId, customer, cents })` is the payment provider: it resolves when the money is taken and rejects when it is not. It is not called for a total of 0.

A cart is a list of items `{ sku, category, priceCents, qty }`.

Run the tests with `npm test`. No dependencies.
