# hook-courier

Delivers events to customers' webhook endpoints, with retries.

- `src/endpoints.mjs` is the list of endpoints: url, secret, enabled or not.
- `src/queue.mjs` keeps the events that still have to be delivered.
- `src/schedule.mjs` says which answers are worth another try, and when.
- `src/signing.mjs` signs a request, and checks a signature the way a receiver does.
- `src/dispatcher.mjs` is the public entry: `publish`, `run`, `pending`, `deadLetters`.
- `src/overview.mjs` prints the state of the queue for the support desk.
- `src/errors.mjs` has the error type callers match on (`err.code`).
- `docs/review-notes.md` has the notes from the last code review.

A timer in the host application calls `run(now)` every few seconds and does not wait for the previous call to finish. `send(request)` is the host's HTTP client: it resolves to `{ status }`, or rejects when there is no answer.

Events for a disabled endpoint wait in the queue until it is enabled again.

Run the tests with `npm test`. No dependencies.
