# Counterexample review
| Step | Action | Code | Verdict | Note |
|---|---|---|---|---|
| 1 | Iterate | `plugins/spec-workflow/review-tracker/server/impl.mjs:6689` | Real bug | The lane records an iteration; the integrity pass flags a test edit on the new head (J-1). The task has no agreed review rule. |
| 2 | AssignAttest | `plugins/spec-workflow/review-tracker/server/impl.mjs:7019` | Real bug | The attestation is assigned with flag_misses 0. |
| 3 | FirstMiss | `plugins/spec-workflow/review-tracker/server/impl.mjs:7077` | Real bug | The attester leaves J-1 unanswered; nothing is recorded and the lane must re-attest. |
| 4 | AssignAttest | `plugins/spec-workflow/review-tracker/server/impl.mjs:6845` | Real bug | The re-attestation on the same head carries flag_misses 1. |
| 5 | Record | `plugins/spec-workflow/review-tracker/server/impl.mjs:7100` | Real bug | The attester says FIXED and leaves J-1 unanswered again. The demotion to PARTIAL needs task.review_rule, which this task lacks, so FIXED stands and line 7248 sets the task done with the flag unanswered. |
Not modeled: reproduction storage and container credit (the container check at impl.mjs:7111 demotes FIXED only for a verified reproduction without credit, not for an unanswered flag), runtime claims, resolve_task, KI-20 R-2 and R-3.
Bounds: one task, one lane, up to 2 iterations, one test-integrity flag per head, answers OK, PROBLEM or none, verdicts FIXED, PARTIAL, NOT-FIXED, with or without an agreed review rule.
