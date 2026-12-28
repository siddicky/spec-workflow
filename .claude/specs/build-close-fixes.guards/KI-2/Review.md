# Counterexample review
| Step | Action | Code | Verdict | Note |
|---|---|---|---|---|
| 1 | Ask | `plugins/spec-workflow/review-tracker/server/impl.mjs:9158` | Real bug | A later lane changes the flagged file, so its review is asked about the open flag. |
| 2 | Review | `plugins/spec-workflow/review-tracker/server/impl.mjs:1938` | Real bug | The review gives no answer of its own and quotes an OK line in a code span over several lines inside an image description. Only the code spans outside image descriptions are looked at, so the quoted line is stored as the answer OK. The real parser gave the same answer for such a review on 2026-12-28. |
| 3 | Land | `plugins/spec-workflow/review-tracker/server/impl.mjs:3645` | Real bug | The lane lands, the stored OK is the newest answer, and the flag is cleared: it holds no clause any more. |
Not modeled: the operator's accept_test_flags, a lane that landed only through a conflict lane (KI-5), a stray backtick (KI-4), an OK line behind the ATTEST line, a flag that the task's own review answered.
Bounds: one flag, up to two later reviews of one lane or of two, any answer, a quote in a code span, a fence, an image description or nowhere, one or two waves.
