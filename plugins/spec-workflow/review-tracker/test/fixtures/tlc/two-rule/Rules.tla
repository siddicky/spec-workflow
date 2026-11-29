------------------------------ MODULE Rules ------------------------------
(* The promises and the situation that must stay reachable. *)
EXTENDS Checkout2

\* For one purchase, the provider records at most one charge across all attempts.
AtMostOneCharge == charges <= 1

\* The client sends the purchase again only after a timeout.
NoRetryWithoutTimeout == attempts >= 2 => timedOut

\* A timeout, then a retry, then a late response to the first attempt processed.
Witness == timedOut /\ attempts >= 2 /\ lateProcessed
=========================================================================
