# Cancel an order
> Status: APPROVED by user on 2026-12-12

## Goal
Add `cancel(store, id, by)` in `src/cancel.mjs`.

## Project state
- Work: existing (a new operation on the order store).
- What exists that the change must fit: `src/store.mjs`, `src/errors.mjs` (`AppError` with a `code`).
- Limits: the store keeps its behaviour for existing callers.

## Acceptance criteria
- AC-1: `cancel(store, id, by)` in `src/cancel.mjs` sets a placed order to `cancelled`, returns its quantity to stock and returns the order.
- AC-2: an unknown `id` throws `AppError` with code `NOT_FOUND`; a shipped order throws `SHIPPED`.
- AC-3: cancelling a cancelled order returns it unchanged and returns nothing more to stock.
- AC-4: a refused call changes neither orders nor stock.

## Stakes
- Never acceptable: a refused call that changes data.
- Routine scale and workflow: called by one request handler at a time.
- Acceptable to ship and fix later: wording of messages.
