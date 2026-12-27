# Rates that know their age
> Status: APPROVED by user on 2026-12-15

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: an amount converted with an old rate and shown as current.
- Routine scale and workflow: about thirty currencies, a few lookups a second.
- Acceptable to ship and fix later: wording of messages.

## Steps
1. **Lookup.** Change `getRate` and the remembered quotes as the spec's AC-1 to AC-5 and AC-7 describe, with tests in `test/freshness.test.mjs`.
   Depends on: none
   Builds on: `src/rates.mjs`, `src/quotes.mjs`, `src/errors.mjs`
   Files: `src/rates.mjs`, `src/quotes.mjs`, `src/errors.mjs`, `test/freshness.test.mjs`
2. **Callers.** Pass the option on and report the age in `convert` and `statement`, as AC-6 describes, with tests in the same file.
   Depends on: step 1
   Builds on: `src/convert.mjs`, `src/statement.mjs`
   Files: `src/convert.mjs`, `src/statement.mjs`, `src/format.mjs`, `test/freshness.test.mjs`

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [new] `node --test test/freshness.test.mjs` |
| AC-2 | 1 | [new] `node --test test/freshness.test.mjs` |
| AC-3 | 1 | [new] `node --test test/freshness.test.mjs` |
| AC-4 | 1 | [new] `node --test test/freshness.test.mjs` |
| AC-5 | 1 | [new] `node --test test/freshness.test.mjs` |
| AC-6 | 2 | [new] `node --test test/freshness.test.mjs` |
| AC-7 | 1 | [new] `node --test test/freshness.test.mjs` |

## Verification
- `node --test test/rates.test.mjs`
