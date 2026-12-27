# Rates that know their age
> Status: APPROVED by user on 2026-12-15

## Goal
A rate counts as good for `maxAgeMs` after we fetched it, however old it was when it arrived, and when the source is down any old rate is used without a word. Judge a rate by the time the market gave it, refuse old ones, and let callers that can live with a somewhat older rate ask for it.

## Project state
- Work: existing (a change to the rate lookup and its callers).
- What exists that the change must fit: `src/rates.mjs` (`createRates` with `getRate` and `known`), `src/quotes.mjs`, `src/convert.mjs` (`convert`), `src/statement.mjs` (`statement`), `src/errors.mjs` (`RateError` with a `code`). The README says how the source behaves.
- Limits: the existing fields of results keep their names and meaning, `known` keeps its shape and still does not ask the source.

`createRates` takes one more setting, `graceMs` (0 when left out). `getRate`, `convert` and `statement` take one more option next to `now`, `allowStale` (false when left out), and their results have one more field, `stale` (true or false).

The *age* of a quote is `now - asOf`. A quote is *fresh* when its age is at most `maxAgeMs`, and *usable when stale* when its age is above that and at most `maxAgeMs + graceMs`.

## Acceptance criteria
- AC-1: while the remembered quote for a currency is fresh, `getRate` uses it without asking the source. Otherwise it asks the source, once per lookup of that currency, also with `allowStale`; lookups that overlap may share one question.
- AC-2: the remembered quote is always the one with the latest `asOf` that the source has ever returned for the currency, in whatever order the answers arrive, also when lookups overlap. Of two with the same `asOf` it is the one that arrived later. `known` returns it.
- AC-3: after the source has answered or failed, the remembered quote decides. When it is fresh, it is used and `stale` is false. When it is not, the lookup is refused with `STALE_RATE`, unless `allowStale` is true and the quote is usable when stale; then it is used and `stale` is true. When there is no remembered quote, the lookup is refused with `NO_RATE`.
- AC-4: an answer whose `rate` is not a finite number above 0, or whose `asOf` is later than the `now` of the lookup that asked for it, is treated like a failure of the source and is not remembered.
- AC-5: a rate between two currencies is as old as the older of its two dollar prices: `asOf` is the earlier of the two, and `stale` is true when either is used stale. The dollar itself has the price 1 at any time, is never asked for and never makes a rate older. From a currency to itself the rate is 1, `asOf` is `now`, `stale` is false, and nothing is asked.
- AC-6: `convert` and `statement` pass `allowStale` on and report the age: `convert` has the `asOf` and `stale` of the rate it used; for `statement`, `asOf` is the earliest `asOf` among its entries (`now` when there are none) and `stale` is true when any entry used a stale rate. A statement with an entry that is refused is refused with the same code.
- AC-7: a failure is not remembered: a refused lookup leaves the remembered quotes as they are under AC-2, and the next lookup asks the source again.

## Stakes
- Never acceptable: an amount converted with an old rate and shown as current.
- Routine scale and workflow: about thirty currencies, a few lookups a second.
- Acceptable to ship and fix later: wording of messages.
