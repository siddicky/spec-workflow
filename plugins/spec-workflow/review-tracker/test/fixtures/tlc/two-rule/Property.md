# Property

A retry happens only after a timeout.

Bounds: one purchase, the client sends it at most twice, the provider keeps the purchase's idempotency key, and the client waits for a timeout before it sends again.
Assumptions: the provider may be slow, so the client can time out and send again while the first request is still on its way.
Rules: AtMostOneCharge, NoRetryWithoutTimeout
