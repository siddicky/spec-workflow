# intervals
> Status: APPROVED by user on 2026-11-14

Spec: `.claude/specs/intervals.md`

## Steps

1. **Normalize and contains.** Implement `normalize` and `contains` in `src/intervals.mjs`; tests in `test/normalize.test.mjs` and `test/contains.test.mjs`.
   Depends on: none
2. **Subtract.** Implement `subtract` in `src/intervals.mjs`; tests in `test/subtract.test.mjs`.
   Depends on: step 1

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | `node --test test/normalize.test.mjs` |
| AC-2 | 1 | `node --test test/contains.test.mjs` |
| AC-3 | 2 | `node --test test/subtract.test.mjs` |

## Pins

- P-1.1 overlapping intervals become one, and the result is sorted by lo
- P-1.2 intervals holding neighbouring integers become one
- P-1.3 an interval with lo > hi throws a RangeError
- P-2.1 an integer at either end of an interval is contained
- P-2.2 an integer between two intervals is not contained
- P-3.1 removing the middle of an interval leaves its two ends
- P-3.2 the result is normalized even when the inputs are not

## Test runner

- `node --test {files}`

## Verification

- `node --test`
