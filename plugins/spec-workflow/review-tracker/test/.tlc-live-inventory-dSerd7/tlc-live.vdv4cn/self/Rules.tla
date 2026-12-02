------------------------------ MODULE Rules ------------------------------
(* The promise and the situation that must stay reachable. *)
EXTENDS Checkout

\* For one purchase, the provider records at most one charge across all attempts.
AtMostOneCharge == charges <= 1

\* A timeout, then a retry, then a late response to the first attempt processed.
Witness == timedOut /\ attempts >= 2 /\ lateProcessed
=========================================================================
