# Property

On a flagged run with container reproductions, a task never closes done while a reproduction verified in an earlier attestation has no credited passing run on the lane's current head.

Bounds: one task, one lane, up to 3 iterations; one reproduction, verified in an earlier attestation, whose container run on each new head passes, fails or does not run; verdicts FIXED, PARTIAL, NOT-FIXED with no blocks, notes only, a stored reproduction the container confirms or one that stays unconfirmed; every path to done (FIXED, notes-only PARTIAL, unconfirmed PARTIAL).
Assumptions: the run is flagged (monotonic_gate) with container reproductions on; the other closure conditions (runtime claims, carried reproductions, the PRIOR streak, blocked convergence) are one nondeterministic choice; credit read from the lane's current head is the credit of the closing head.
Not modeled: unflagged or non-container runs (the notes-only closure there has no credit check: legacy behaviour, outside this rule), test-integrity flags (KI-20), operator resolve_task, more than one reproduction or lane.
Rules: NoCloseWithoutCredit
