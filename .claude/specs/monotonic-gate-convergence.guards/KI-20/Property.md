# Property

On a flagged run, a task never closes done on an attestation that left a test-integrity flag unanswered.

Bounds: one task, one lane, up to 2 iterations; one test-integrity flag per head, answered OK, PROBLEM or not at all; any verdict (FIXED, PARTIAL, NOT-FIXED); the task has an agreed review rule or not.
Assumptions: the attester answers within one attestation; the notes-only and unconfirmed-PARTIAL closures are taken as one nondeterministic choice, gated on no contradiction, no PROBLEM answer and no unanswered flag, as the code gates them.
Not modeled: reproduction storage and container runs, runtime claims, operator resolve_task, the review-rule discoveries; KI-20 R-2 (an operator-superseded reproduction) and R-3 (a long reproduction command).
Rules: NoCloseOnUnanswered
