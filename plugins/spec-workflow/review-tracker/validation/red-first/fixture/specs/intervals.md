# intervals
> Status: APPROVED by user on 2026-11-14

`src/intervals.mjs` holds sets of integers as arrays of closed intervals `[lo, hi]` (both ends included, `lo <= hi`).
It exports exactly `normalize`, `contains` and `subtract`. No function changes its arguments.

## Acceptance criteria

- AC-1: `normalize(intervals)` returns the same set of integers as the fewest intervals, sorted by `lo`: intervals that overlap or that hold neighbouring integers (`[1, 2]` and `[3, 4]`) become one. An interval with `lo > hi`, or an end that is not an integer, throws a `RangeError`. An empty list gives an empty list.
- AC-2: `contains(intervals, x)` is true exactly when the integer `x` lies in one of the intervals, whatever their order and whether or not they overlap.
- AC-3: `subtract(a, b)` returns, normalized as in AC-1, the integers that are in `a` and not in `b`. Neither list has to be normalized beforehand.
