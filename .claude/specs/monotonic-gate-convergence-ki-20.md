# Flagged runs never close a task on an unanswered flag (KI-20)
> Status: APPROVED by user on 2026-12-14

## Goal
Fix KI-20 (R-1) of monotonic-gate-convergence. On a flagged run (`monotonic_gate: true`), a re-attestation that says FIXED but leaves a J-n flag unanswered (a repeated miss on one head) must be recorded as PARTIAL, so the task stays open (`checking`, or `returned` at the cap) as the monotonic plan's P-8.3 requires. Today it is recorded as FIXED and the task closes `done` unless the task has an agreed review rule.

## Project state
- Work: existing. A change to `record_lane_attest` in the review-tracker, which ships today.
- What exists that the change must fit:
  - The first unanswered miss on a head records nothing and asks for a re-attestation; the re-attestation on the same head carries `flag_misses` 1, so the second miss is recorded (`plugins/spec-workflow/review-tracker/server/impl.mjs:7077-7095`, `:6845`, `:7019`).
  - The only demotion for unanswered flags: `if (stance === "FIXED" && task.review_rule && unanswered.length)` → PARTIAL with a `contradiction` (`impl.mjs:7100-7104`); a flag answered PROBLEM demotes separately (`:7105-7110`).
  - The notes-only and unconfirmed-PARTIAL closures already require `!unanswered.length` (`impl.mjs:7194`, `:7227`); FIXED closes the lane and task at `impl.mjs:7246-7248`, and a non-FIXED below the cap goes to `checking`, at the cap to `returned` (`:7256-7264`).
  - `unanswered` covers every J-n flag in the prompt: test-integrity flags and reproduction-edit flags (`attestFlags`, `impl.mjs:6786-6790`).
  - The P-8.3 tests in `plugins/spec-workflow/review-tracker/test/monotonic-impl-convergence.test.mjs` (fixture `build()`/`second()`, `injectFlag`; the repeated-miss case at `:470-484` uses a PARTIAL second verdict only).
  - Docs: the `record_lane_attest` description (`impl.mjs:7038`) and `plugins/spec-workflow/skills/spec-ralph/SKILL.md:154` say the second miss accepts the verdict.
- Limits: unflagged runs keep their current behaviour and response shapes (monotonic-gate-convergence AC-1, `.claude/specs/monotonic-gate-convergence.md:65`); the existing review-rule demotion and its wording stay; no change to the first-miss path, to `assign_lane_attest`, or to the notes-only and unconfirmed-PARTIAL conditions.

## Fact base
- Codebase: one repo, `spec-workflow` (review-tracker server, its tests, the spec-ralph skill text).
- Research (verified): every claim in Project state (verified: `impl.mjs:6786-6790, 6845, 7019, 7038, 7077-7110, 7194, 7227, 7246-7264`; `test/monotonic-impl-convergence.test.mjs:470-484`; `spec-ralph/SKILL.md:154`; `monotonic-gate-convergence.md:65`).
- Research (verified): local replay through the tracker's tools on a flagged fixture run: PARTIAL, iterate, inject J-1, FIXED with no FLAG line (`needs_reattest`), FIXED with no FLAG line again → `{"stance":"FIXED","unanswered":["J-1"],"lane_status":"done","task_status":"done"}` (trace, Evidence).
- Research (verified): spec-guard model `.claude/specs/monotonic-gate-convergence.guards/KI-20/` is VIOLATED with the shipped condition and holds with the demotion applied to every task.
- Research (unverified): None.
- User: scope, approach, flag kinds, docs and stakes (rounds 1-2).

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| 1 | Change flagged runs only; unflagged runs keep the second-miss acceptance | 1 | AC-1 of monotonic-gate-convergence promises unchanged legacy behaviour; smallest change |
| 2 | Record the FIXED as PARTIAL (extend the demotion at `impl.mjs:7100` to every task on a flagged run), so the existing PARTIAL path sends the lane to `checking` or `returned` | 1 | Matches P-8.3; one condition changes; the lane stays bounded by `lane_iter_cap` |
| 3 | Cover every J-n flag, reproduction-edit flags included | 2 | They are one list in the code; an unchecked edit to a kept reproduction is as risky as a weakened test |
| 4 | Update the `record_lane_attest` description and `spec-ralph/SKILL.md:154` with one clause for flagged runs | 2 | Both now describe the acceptance as universal |
| 5 | Stakes: ship and fix when it happens | 1 | No money, data or exposure; the one never-acceptable outcome is the closure itself |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Record as PARTIAL on flagged runs | One condition; reuses the PARTIAL path and the iteration cap | Chosen | 1 |
| Refuse and re-ask on every miss | Nothing is ever recorded for an attester that keeps skipping the line; the lane stalls with no cap; wider change | Rejected | 1 |
| Leave the code, reword P-8.3 and the docs | No code risk, but a flagged task still closes with a test edit nobody checked | Rejected | 1 |
| Change all runs | Breaks AC-1's legacy promise and changes documented unflagged behaviour | Rejected | 1 |

## Unconfirmed assumptions
None.

## Acceptance criteria
AC-1 On a flagged run, for a task with no agreed review rule and one unanswered test-integrity flag, a re-attestation on the same head that says FIXED and again leaves the flag unanswered is recorded as PARTIAL: the result carries `stance: "PARTIAL"`, a `contradiction` naming the unanswered flag ids, and `unanswered_flags`; the lane goes to `checking` below `lane_iter_cap` and to `returned` at it; the task is not `done` and `accepted_on_unconfirmed` stays unset. Fails today: recorded FIXED, lane and task `done`.
AC-2 The same holds when the unanswered flag is a reproduction-edit flag (an edited or deleted verified reproduction file) rather than a test-integrity flag. Fails today: recorded FIXED, task `done`.
AC-3 On an unflagged run, the same sequence still records FIXED, closes the lane and task `done` and lists `unanswered_flags`, with the response shape it has today. Passes today: a regression check that legacy behaviour is unchanged.
AC-4 On a flagged run, a re-attestation that says FIXED and answers every flag OK still closes the task `done`. Passes today: what must remain possible, so AC-1 cannot hold by refusing every FIXED.
AC-5 The `record_lane_attest` description and `spec-ralph/SKILL.md` state that on a flagged run a FIXED verdict with an unanswered flag on the second miss is recorded as PARTIAL. Fails today: neither says so.

## Stakes
- Never acceptable: on a flagged run, a task closing `done` on an attestation that left a flag unanswered.
- Routine scale and workflow: a handful of flagged builds a week, a few tasks each; a repeated miss is an attester lapse that happens occasionally, most tasks have no agreed review rule.
- Acceptable to ship and fix later: an extra iteration or a lane returned at the cap because of a demoted FIXED; the wording of the contradiction text.

## Non-goals
- KI-20 R-2 (an operator-superseded reproduction runs the lane to its cap) and R-3 (truncated reproduction command).
- Any change for unflagged runs, the first-miss path, or the notes-only and unconfirmed-PARTIAL conditions.
- Other KI-20-like gaps in the monotonic build (KI-4 convergence rule, KI-23 notes).

## Trace findings
- Explanation: the demotion of a FIXED with unanswered flags at `impl.mjs:7100` requires `task.review_rule`, so on a flagged run a task without an agreed review rule keeps FIXED on a repeated miss and closes at `impl.mjs:7246-7248` (trace: `.claude/specs/monotonic-gate-convergence-ki-20.trace.md`). Reproduced locally through the tracker's tools; found by spec-guard KI-20.
- Realism: EXPECTED mechanism (an attester skipping the FLAG line twice on one head), occasional in practice.
- Unknowns settled: scope = flagged runs only (round 1); outcome = PARTIAL then `checking`/`returned` (round 1); reproduction-edit flags in scope (round 2).
- Known issue: KI-20 (R-1) of monotonic-gate-convergence; Status `fixing in monotonic-gate-convergence-ki-20`.

## Open items
None.

## Ambiguity
Score 6%, threshold 10% (source: default). Weight changes: none.

## Challenge mode
Simplifier (the smallest change that stops this failure: one condition on flagged runs), run by default for a traced production fix.
