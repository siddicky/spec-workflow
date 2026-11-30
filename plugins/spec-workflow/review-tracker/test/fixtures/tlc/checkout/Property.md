# Property

For one purchase, the provider records at most one charge across all attempts.

Bounds: one purchase, the client sends it at most twice, the provider keeps the purchase's idempotency key.
Assumptions: the provider may be slow, so the client can time out and send again while the first request is still on its way.
Rules: AtMostOneCharge
