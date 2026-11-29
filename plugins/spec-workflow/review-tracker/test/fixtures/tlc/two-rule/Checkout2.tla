---------------------------- MODULE Checkout2 ----------------------------
(* One purchase, charged through a provider, with a client that retries.
   The request or its response may be slow: the client times out and sends
   the purchase again while the first request is still on its way. *)
EXTENDS Naturals

CONSTANTS
  UseKey,        \* TRUE: every attempt carries the purchase's idempotency key
  UseTimeout,    \* TRUE: the client sends again only after a timeout; FALSE: it may also send while still waiting
  MaxAttempts    \* how many times the client sends the purchase

VARIABLES
  attempts,      \* requests the client has sent
  reqs,          \* attempts the provider has not processed yet
  resps,         \* attempts whose response is still travelling back
  charges,       \* charges the provider has recorded for this purchase
  client,        \* "idle", "waiting", "timedout", "done" or "failed"
  timedOut,      \* the client has timed out at least once
  lateProcessed  \* the client processed a response to an earlier attempt

vars == <<attempts, reqs, resps, charges, client, timedOut, lateProcessed>>

Init ==
  /\ attempts = 0
  /\ reqs = {}
  /\ resps = {}
  /\ charges = 0
  /\ client = "idle"
  /\ timedOut = FALSE
  /\ lateProcessed = FALSE

\* The first send and every retry.
Send ==
  /\ client \in {"idle", "timedout"} \/ (~UseTimeout /\ client = "waiting")
  /\ attempts < MaxAttempts
  /\ attempts' = attempts + 1
  /\ reqs' = reqs \cup {attempts + 1}
  /\ client' = "waiting"
  /\ UNCHANGED <<resps, charges, timedOut, lateProcessed>>

\* The provider processes one attempt. With the key it recognises the purchase
\* and records the charge once; without it every attempt is a new charge.
Handle(n) ==
  /\ n \in reqs
  /\ reqs' = reqs \ {n}
  /\ resps' = resps \cup {n}
  /\ charges' = IF UseKey /\ charges >= 1 THEN charges ELSE charges + 1
  /\ UNCHANGED <<attempts, client, timedOut, lateProcessed>>

Timeout ==
  /\ client = "waiting"
  /\ client' = "timedout"
  /\ timedOut' = TRUE
  /\ UNCHANGED <<attempts, reqs, resps, charges, lateProcessed>>

\* The client takes the first success it sees, whichever attempt it answers.
Receive(n) ==
  /\ n \in resps
  /\ resps' = resps \ {n}
  /\ client' = IF client \in {"waiting", "timedout"} THEN "done" ELSE client
  /\ lateProcessed' = (lateProcessed \/ (client \in {"waiting", "timedout"} /\ n < attempts))
  /\ UNCHANGED <<attempts, reqs, charges, timedOut>>

GiveUp ==
  /\ client = "timedout"
  /\ attempts = MaxAttempts
  /\ client' = "failed"
  /\ UNCHANGED <<attempts, reqs, resps, charges, timedOut, lateProcessed>>

\* A finished purchase stays finished; this keeps TLC from reporting a deadlock.
Finished ==
  /\ client \in {"done", "failed"}
  /\ UNCHANGED vars

Next ==
  \/ Send
  \/ \E n \in 1..MaxAttempts : Handle(n) \/ Receive(n)
  \/ Timeout
  \/ GiveUp
  \/ Finished

Spec == Init /\ [][Next]_vars
=========================================================================
