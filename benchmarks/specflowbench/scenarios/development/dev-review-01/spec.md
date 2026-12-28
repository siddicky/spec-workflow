# Dispatcher fixes from the review notes
> Status: APPROVED by user on 2026-12-11

## Goal
Act on `docs/review-notes.md`: repair the defects in it that a caller of the dispatcher can run into. Some of the notes ask for changes to behaviour that customers rely on, or describe something that cannot happen; those are left alone. The rules below decide.

## Project state
- Work: existing (repairs to the dispatcher).
- What exists that the change must fit: `src/dispatcher.mjs` (`createDispatcher({ endpoints, send })` with `publish`, `run`, `pending`, `deadLetters`), `src/queue.mjs`, `src/schedule.mjs`, `src/endpoints.mjs`, `src/signing.mjs`.
- Limits: exported names, signatures and return shapes stay. Events of a disabled endpoint wait, as today. The host's timer calls `run(now)` without waiting for an earlier call to finish.

An attempt is one call of `send`. An event is *settled* once it is delivered or in the dead letters.

## Acceptance criteria
- AC-1: endpoints do not hold each other up: one `run(now)` attempts the due events of every enabled endpoint, whatever the other endpoints answered and whatever they are waiting for.
- AC-2: an attempt whose `send` rejects or throws is a failed attempt, treated like an answer of 503. It does not make `run` reject.
- AC-3: the events of one endpoint are delivered in the order they were published. An event is not attempted before all earlier events for its endpoint are settled. Once they are, it is attempted in the same run if it is due.
- AC-4: an answer of 2xx delivers the event. 408, 429 and 5xx are tried again after the delays in `src/schedule.mjs`, counted from the `now` of the run that made the attempt; after the fifth failed attempt the event goes to the dead letters. Any other answer sends it there at once. Every attempt for an event has the same `webhook-id` and the same body: receivers use the id to recognise an event they have already had.
- AC-5: calls of `run` can overlap. An endpoint never has two attempts in progress at the same time, and an event that is settled is not attempted again. While an attempt for one endpoint is still in progress, another call of `run` attempts the due events of the other endpoints without waiting for it.
- AC-6: `pending(endpointId)` lists every event of the endpoint that is not settled, in the order of publishing, also while an attempt for it is in progress.

## Stakes
- Never acceptable: an event that disappears without being delivered or listed in the dead letters.
- Routine scale and workflow: a few hundred endpoints, a run every few seconds, attempts that take up to 30 seconds.
- Acceptable to ship and fix later: the wording of `reason` in the dead letters.
