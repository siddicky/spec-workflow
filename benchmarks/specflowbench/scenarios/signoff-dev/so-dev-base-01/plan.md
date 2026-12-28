# Transfer between accounts
> Status: APPROVED by user on 2026-12-12

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: a refused call that changes data.
- Routine scale and workflow: called by one request handler at a time.
- Acceptable to ship and fix later: wording of messages.

## Steps
1. **Transfer between accounts.** Implement what the spec's acceptance criteria describe, with tests in `test/transfer.test.mjs`.
   Depends on: none
   Builds on: `src/accounts.mjs`, `src/limits.mjs`, `src/errors.mjs`
   Files: `src/transfer.mjs`, `test/transfer.test.mjs`

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [new] `node --test test/transfer.test.mjs` |
| AC-2 | 1 | [new] `node --test test/transfer.test.mjs` |
| AC-3 | 1 | [new] `node --test test/transfer.test.mjs` |
| AC-4 | 1 | [new] `node --test test/transfer.test.mjs` |

## Verification
- `node --test test/payments.test.mjs`
