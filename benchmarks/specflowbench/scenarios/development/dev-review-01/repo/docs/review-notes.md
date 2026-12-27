# Review notes: dispatcher

1. **One endpoint holds up everybody.** When a delivery fails, `run` stops, and on the next calls it stops again at the first event whose retry is not due. A single customer with a broken server delays all the others.
2. **Events queue behind a retry.** The same thing one level down: when an event waits for its retry, the later events for that endpoint wait too, although they could go out straight away. They should be sent.
3. **An unreachable server loses the event.** When `send` rejects, the event has already left the queue and the error leaves `run`. The event is never tried again and does not show up in the dead letters.
4. **Receivers process events twice.** Every attempt for an event carries the same `webhook-id`. Each attempt should have an id of its own, otherwise a receiver cannot tell them apart.
5. **Reading past the delay table.** `RETRY_DELAYS_MS` has four entries but an event has five attempts. After the fifth the lookup gives `undefined`, the next attempt is due at `NaN`, and the event stays in the queue for good.
6. **Client errors are retried.** 408 and 429 are 4xx answers like 400 and 404, yet they are tried again. A 4xx means that the request is wrong; it should go to the dead letters at once.
