# Reserve stock for an order
> Status: APPROVED by user on 2026-12-12

## Goal
Add `reserve(store, sku, qty, orderId)` in `src/reserve.mjs`.

## Project state
- Work: existing (a new operation on the store).
- What exists that the change must fit: `src/store.mjs`, `src/errors.mjs` (`AppError` with a `code`).
- Limits: the store keeps its behaviour for existing callers.

## Acceptance criteria
- AC-1: `reserve(store, sku, qty, orderId)` in `src/reserve.mjs` lowers the item's `available` by `qty`, keeps the reservation and returns `{ orderId, sku, qty }`. Reserving everything that is available is allowed.
- AC-2: `qty` that is not a positive integer throws `AppError` with code `BAD_QUANTITY`; an unknown `sku` throws `UNKNOWN_SKU`; `qty` above what is available throws `OUT_OF_STOCK`.
- AC-3: A second call with an `orderId` that already has a reservation returns the kept reservation and reserves nothing more when `sku` and `qty` are the same, even if nothing is left; with a different `sku` or `qty` it throws `ORDER_CONFLICT`.
- AC-4: A refused call changes neither stock nor reservations.

## Stakes
- Never acceptable: a refused call that changes data.
- Routine scale and workflow: called by one request handler at a time.
- Acceptable to ship and fix later: wording of messages.
