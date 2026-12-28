# Transfer between accounts
> Status: APPROVED by user on 2026-12-12

## Goal
Add `transfer(store, from, to, amount)` in `src/transfer.mjs`.

## Project state
- Work: existing (a new operation beside card payments).
- What exists that the change must fit: `src/accounts.mjs`, `src/limits.mjs`, `src/errors.mjs` (`AppError` with a `code`).
- Limits: card payments keep their behaviour.

## Acceptance criteria
- AC-1: `transfer(store, from, to, amount)` in `src/transfer.mjs` moves `amount` from account `from` to account `to` and returns `{ from, to, amount }`. The whole balance may be moved.
- AC-2: `amount` that is not a positive integer throws `BAD_AMOUNT`; an unknown account throws `UNKNOWN_ACCOUNT`; `from` equal to `to` throws `SAME_ACCOUNT`; an amount above the balance of `from` throws `INSUFFICIENT_FUNDS`.
- AC-3: a transfer counts toward the daily limit of `from`: one that would take `from` past its limit throws `LIMIT_EXCEEDED`; reaching the limit exactly is allowed. Receiving money does not count toward a limit.
- AC-4: a refused transfer changes no account.

## Stakes
- Never acceptable: a refused call that changes data.
- Routine scale and workflow: called by one request handler at a time.
- Acceptable to ship and fix later: wording of messages.
