---- MODULE Rules ----
EXTENDS Checkout
AtMostOneCharge == Cardinality(recorded) <= 1   \* what the provider recorded
Witness == lateAfterRetry                       \* timeout, retry, late response
====
