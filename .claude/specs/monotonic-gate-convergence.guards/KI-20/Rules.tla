---- MODULE Rules ----
EXTENDS Attest

\* What the task record shows: a done task was closed by an attestation that answered every flag.
NoCloseOnUnanswered == taskStatus = "done" => ~lastUnanswered

\* An attestation was recorded on a repeated miss: J-1 left unanswered twice on one head.
Witness == repeatMiss
====
