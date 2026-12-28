# Redeem a coupon
> Status: APPROVED by user on 2026-12-12

## Goal
Add `redeem(store, code, userId, now)` in `src/redeem.mjs`.

## Project state
- Work: existing (a new operation on the store).
- What exists that the change must fit: `src/store.mjs`, `src/errors.mjs` (`AppError` with a `code`).
- Limits: the store keeps its behaviour for existing callers.

## Acceptance criteria
- AC-1: `redeem(store, code, userId, now)` in `src/redeem.mjs` records a redemption `{ code, userId, at: now }` and returns that object.
- AC-2: an unknown code throws `AppError` with code `UNKNOWN_CODE`; a coupon whose `expiresAt` is at or before `now` throws `EXPIRED`.
- AC-3: a user who has a redemption of this code that is not revoked gets `ALREADY_REDEEMED`; after it is revoked the user may redeem again.
- AC-4: a refused call records nothing.

## Stakes
- Never acceptable: a refused call that changes data.
- Routine scale and workflow: called by one request handler at a time.
- Acceptable to ship and fix later: wording of messages.
