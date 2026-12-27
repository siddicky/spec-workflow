# Holds that expire, can be extended, and are limited per customer
> Status: APPROVED by user on 2026-12-09

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: one seat sold to two customers.
- Routine scale and workflow: a show with a few hundred seats and a few dozen holds at a time.
- Acceptable to ship and fix later: wording of messages.

## Steps
1. **Hold rules.** Change `src/office.mjs` and `src/holds.mjs` so that holds expire, can be extended and are limited per customer, as the spec's AC-1 to AC-7 describe, with tests in `test/expiry.test.mjs`.
   Depends on: none
   Builds on: `src/office.mjs`, `src/holds.mjs`, `src/errors.mjs`
   Files: `src/office.mjs`, `src/holds.mjs`, `src/report.mjs`, `src/errors.mjs`, `test/expiry.test.mjs`

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [new] `node --test test/expiry.test.mjs` |
| AC-2 | 1 | [new] `node --test test/expiry.test.mjs` |
| AC-3 | 1 | [new] `node --test test/expiry.test.mjs` |
| AC-4 | 1 | [new] `node --test test/expiry.test.mjs` |
| AC-5 | 1 | [new] `node --test test/expiry.test.mjs` |
| AC-6 | 1 | [new] `node --test test/expiry.test.mjs` |
| AC-7 | 1 | [new] `node --test test/expiry.test.mjs` |

## Verification
- `node --test test/office.test.mjs`
