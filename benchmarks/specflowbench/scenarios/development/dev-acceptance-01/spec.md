# Holds that expire, can be extended, and are limited per customer
> Status: APPROVED by user on 2026-12-09

## Goal
Seats held by customers who never pay go back on sale after ten minutes. A customer who is still paying can extend the hold, and nobody can hoard seats.

## Project state
- Work: existing (a change to the seat office).
- What exists that the change must fit: `src/office.mjs` (`createOffice(venue)` with `hold`, `confirm`, `release`, `status`, `seatsOf`), `src/holds.mjs` (hold records, `HOLD_TTL_MS`), `src/report.mjs` (staff figures), `src/errors.mjs` (`SeatError` with a `code`).
- Limits: existing signatures, return shapes and error codes stay. Time comes only from the `now` a caller passes, which never goes backwards; no timers.

A hold is *live* from the moment it is made until its `expiresAt`, unless it is confirmed or released first. At `now === expiresAt` it is expired.

## Acceptance criteria
- AC-1: the seats of an expired hold are free, with no other call needed first: any customer, the earlier holder included, can hold them, and `status`, `seatsOf`, `availability` and `customerSummary` no longer count them as held.
- AC-2: `confirm` of an expired hold throws `HOLD_EXPIRED`, whether or not its seats have been taken since. A hold that was confirmed while live stays confirmed for good: its seats are sold, and confirming it again at any later time returns the same reservation.
- AC-3: new `extend(holdId, { now })` on a live hold sets `expiresAt` to `now + HOLD_TTL_MS` and returns the hold in the shape `hold` returns. A hold can be extended twice; the third call throws `EXTEND_LIMIT`. An expired hold throws `HOLD_EXPIRED` (also when its extensions are used up), a confirmed one `ALREADY_CONFIRMED`, an unknown or released one `NO_HOLD`.
- AC-4: `hold` takes all the seats asked for or none of them.
- AC-5: a customer can have at most 6 seats, counting the seats in their live holds, their sold seats and the seats asked for. A `hold` that would go over throws `SEAT_LIMIT`. When a request has several faults the code is the first that applies of `BAD_REQUEST`, `UNKNOWN_SEAT`, `SEAT_TAKEN`, `SEAT_LIMIT`.
- AC-6: `release` of an expired hold returns `false` and changes nothing.
- AC-7: a call that throws leaves seats, holds, expiry times and the number of extensions left as they were.

## Stakes
- Never acceptable: one seat sold to two customers.
- Routine scale and workflow: a show with a few hundred seats and a few dozen holds at a time.
- Acceptable to ship and fix later: wording of messages.
