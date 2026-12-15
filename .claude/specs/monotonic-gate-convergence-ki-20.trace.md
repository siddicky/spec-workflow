# Trace: a FIXED verdict on a repeated unanswered test-integrity flag closes the task
> Status: known issue KI-20 of monotonic-gate-convergence (traced 2026-12-14)

## Observed result
On a flagged run (`monotonic_gate: true`, container reproductions on), a lane's head carries a test-integrity flag (J-1). The attester leaves J-1 unanswered, `record_lane_attest` refuses to record and asks for a re-attestation; the re-attestation on the same head says `FIXED` and leaves J-1 unanswered again. That FIXED is recorded as FIXED and the task and lane close `done` with `unanswered_flags: ["J-1"]`. Found by the model checker (spec-guard KI-20, 2026-12-14), not in production; reproduced locally through the tracker's own tools.

## Ranked hypotheses
| Rank | Hypothesis | Confidence | Evidence strength | Why it leads |
|---|---|---|---|---|
| 1 | The FIXED-with-unanswered-flags demotion at `impl.mjs:7100` is conditioned on `task.review_rule`, so a task without an agreed review rule keeps FIXED and closes at `impl.mjs:7246-7248` | high | reproduced | The local replay and the model checker's counterexample both show it; the cited lines say exactly this |

## Evidence by hypothesis
Hypothesis 1, for:
- `plugins/spec-workflow/review-tracker/server/impl.mjs:7077-7095`: the first unanswered miss on a head sets `flag_misses = 1` and `needs_reattest`, records nothing (read in code).
- `plugins/spec-workflow/review-tracker/server/impl.mjs:6845` and `:7019`: the re-attestation on the same head carries `flag_misses` 1, so the second miss passes the check at 7077 (read in code).
- `plugins/spec-workflow/review-tracker/server/impl.mjs:7100-7104`: `if (stance === "FIXED" && task.review_rule && unanswered.length)` is the only demotion for unanswered flags; `:7105-7110` demotes only a flag answered PROBLEM (read in code).
- `plugins/spec-workflow/review-tracker/server/impl.mjs:7194` and `:7227`: the notes-only and unconfirmed-PARTIAL closures already require `!unanswered.length`; only the FIXED path lacks it (read in code).
- `plugins/spec-workflow/review-tracker/server/impl.mjs:7246-7248`: `stance === "FIXED"` sets the lane and task `done` (read in code).
- Reproduced: a scratch copy of `test/monotonic-impl-convergence.test.mjs` (fixture `build()`: `createNewRulesBuild` with `monotonic_gate: true`) with one added test: PARTIAL, iterate, inject J-1 (`injectFlag`), assign, `ATTEST T-1: FIXED` with no FLAG line (result `needs_reattest: true`), assign again, `ATTEST T-1: FIXED` with no FLAG line. Output: `{"stance":"FIXED","unanswered":["J-1"],"lane_status":"done","task_status":"done","contradiction":null}`; `ℹ pass 1`, `ℹ fail 0`. Command: `node --test --test-name-pattern "KI-20 replay" replay.test.mjs` from the session scratchpad (no repo change, no container).
- Model check: `.claude/specs/monotonic-gate-convergence.guards/KI-20/` with the shipped value (`DemoteUnanswered = "review_rule"`) is VIOLATED in 5 steps; the same model with the demotion applied to every task (`"always"`) holds (78 states), witness reached.

Hypothesis 1, against:
- The tool description at `impl.mjs:7038` documents the behaviour: "the second time on the same head the verdict is accepted and the flags are recorded as unanswered (listed in the report)". So on unflagged runs it is the designed legacy behaviour; the defect claim rests on the monotonic plan's P-8.3 (`plan:309`: a repeated unanswered flag keeps the task open, `checking` or `returned`, never `done`) and on KI-20 R-1's own text. The P-8.3 test (`test/monotonic-impl-convergence.test.mjs:470-484`) covers the repeated miss only with a PARTIAL second verdict, which is why it passes.
- The unanswered flags are listed in the report (`impl.mjs:9892-9903`), so the closure is visible after the fact; nothing stops it at the time.

## Rebuttal round
No runner-up. Checked whether any other path demotes this FIXED: the container check at `impl.mjs:7111-7122` demotes FIXED only for a verified reproduction without a credited pass on the head; runtime claims at `:7124-7127` throw on missing claims, they do not demote on flags. Neither reads unanswered flags. The leader held.

## Most likely explanation
The repeated-miss acceptance (designed for unflagged runs) was kept for flagged runs, and the only guard against closing on it, the demotion at `impl.mjs:7100`, was written for tasks with an agreed review rule. On a flagged run, a task without a review rule closes `done` on a FIXED verdict that never answered its test-integrity flag, contrary to P-8.3. Realism: EXPECTED for the mechanism (an attester skipping a FLAG line twice is a model-output lapse, and most tasks have no review rule), though it needs the same lapse twice on one head.

## Critical unknowns
- Scope (operator): should unflagged runs change too? The tool text documents acceptance there and the monotonic spec's AC-1 keeps unflagged behaviour and shapes as they were. (probe: the operator's answer)
- Outcome on the repeated miss (operator): demote FIXED to PARTIAL (then `checking` below the cap, `returned` at it, as P-8.3 says), or refuse to record and ask again? (probe: the operator's answer; P-8.3 names `checking`/`returned`)
- Other shapes of the gap (operator): a FIXED with an unanswered reproduction-edit flag (the flags `assign_lane_attest` adds for an edited verified reproduction, answered like integrity flags) takes the same path; in scope or not? (probe: read `attestFlags`, `impl.mjs:6786`)

## Fix surface
One repo, about 2 files: `plugins/spec-workflow/review-tracker/server/impl.mjs` (the condition at 7100 and the tool description at 7038) and `plugins/spec-workflow/review-tracker/test/monotonic-impl-convergence.test.mjs` (a P-8.3 case with FIXED on the repeated miss, flagged, no review rule; and an unflagged control if legacy stays). Possibly `skills/spec-ralph/SKILL.md` if it describes the repeated miss.

## Known-issue link
KI-20 (R-1) of `.claude/specs/monotonic-gate-convergence.known-issues.md`; Status set to `fixing in monotonic-gate-convergence-ki-20`. Guard section: `.claude/specs/monotonic-gate-convergence.guards.md` (KI-20). R-2 and R-3 of the same entry are not part of this trace.
