# Cancel an order
> Status: APPROVED by user on 2026-12-12

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: a refused call that changes data.
- Routine scale and workflow: called by one request handler at a time.
- Acceptable to ship and fix later: wording of messages.

## Steps
1. **Cancel an order.** Implement what the spec's acceptance criteria describe, with tests in `test/cancel.test.mjs`.
   Depends on: none
   Builds on: `src/store.mjs`, `src/errors.mjs`
   Files: `src/cancel.mjs`, `test/cancel.test.mjs`

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [new] `node --test test/cancel.test.mjs` |
| AC-2 | 1 | [new] `node --test test/cancel.test.mjs` |
| AC-3 | 1 | [new] `node --test test/cancel.test.mjs` |
| AC-4 | 1 | [new] `node --test test/cancel.test.mjs` |

## Verification
- `node --test test/store.test.mjs`
