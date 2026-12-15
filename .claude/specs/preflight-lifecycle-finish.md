# Finish lifecycle-aware verification (follow-up to build i-96bfa22d)
> Status: APPROVED by user on 2026-12-07

## Goal
Finish the work build i-96bfa22d (spec `preflight-lifecycle.md`, plan `preflight-lifecycle.plan.md`) left open when it closed `wave_cap` on 2026-12-07 at e051584, so the combined work can close `complete` and go to main:
1. Parent plan step 11 (task T-11): the integrated incident scenario, an ordinary plan, and baseline binding. AC-1's merge check waits on it.
2. Gate findings F-028 and F-030: when a fix task is written, its last-output text is redacted for every unsuccessful row, including an activated row that exits 0 but is refused. A behavioral test is the standing check, replacing the source grep.
3. Gate findings F-032 and F-033: the live smoke harness binds its revision before it runs, and P-19.4 tests a change to a receipt's reason alone.
4. The by-hand real-Docker smoke receipt, taken on the final head.

## Project state
- Work: existing. This changes code on the local branch `spec-ralph/preflight-lifecycle-96bfa22d/integration` (head e051584), which is not yet on main.
- What exists that the change must fit:
  - Step 11's three test files are absent at e051584 (`test/verification-incident-e2e.test.mjs`, `test/verification-ordinary-plan.test.mjs`, `test/verification-baseline-binding-property.test.mjs`). verified: `git cat-file -e` on e051584.
  - Step 11 builds on the test helpers `realign.mjs` (createNewRulesBuild, installFakeDocker, drivers) and `pbt.mjs` (runProperty). verified: `preflight-lifecycle.plan.md:195-206`.
  - The F-028/F-030 fix exists as commit a149848 on branch `spec-ralph/preflight-lifecycle-96bfa22d/T-23-l20`. It is a one-line change to the secret-loading guard in `server/impl.mjs`, plus a 32-line test in `test/verification-deferred-lifecycle.test.mjs`. Its base, 6a131e4, is an ancestor of e051584. verified: `git diff --stat e051584...a149848`.
  - The live harness reads `git rev-parse HEAD` only after the scenarios and `store.cleanup` have run. verified: `test/verification-live.mjs` at e051584, the `runLive` tail (`LIVE harness` print).
  - The repo's environment recipe has `base_branch: main`. verified: `.spec-ralph/environment.json`.
- Limits:
  - Reuse the parent's pin text verbatim where this spec cites it.
  - Do not touch the parent's protected paths (`test/fixtures/tlc/captured/**`, `test/helpers/require-pins.mjs`, `test/helpers/pbt.mjs`).
  - The parent's 27 known issues ship as-is.

## Fact base
- Codebase: `/Users/siddicky/Projects/spec-workflow` (single repo), plugin `plugins/spec-workflow/review-tracker`.
- Research (verified):
  - Parent step 11 text and pins P-1.4, P-1.5, P-16.1, P-16.2 and P-17.1 to P-17.4. verified: `preflight-lifecycle.plan.md:195-206, 248-325`.
  - Parent step 10's live-script contract and P-19.4. verified: same file, lines 182-193 and 248-325.
  - Gate-run records for F-028, F-030, F-032 and F-033 hold each finding's fix text and repro receipt (run r-f7ccc55a, cycles 8 and 10).
- Research (unverified): None.
- User: Sid chose "Close wave_cap, follow-up build" and "Good to go" (2026-12-07). Earlier, on T-23, he chose "Waive T-23, re-task", with the re-task told to reuse a149848.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| 1 | Reuse the parent pins verbatim for step 11 (P-1.4, P-1.5, P-16.1, P-16.2, P-17.1 to P-17.4), and add one AC per gate finding | 1 | That wording already went through three review cycles |
| 2 | Point the recipe's `base_branch` at `spec-ralph/preflight-lifecycle-96bfa22d/integration`, re-approve it, and revert it after the merge to main | 1 | The work only makes sense on top of e051584 |
| 3 | The real-Docker smoke run is a by-hand receipt after the build closes, never a Verification command | 1 | The build's deployment has no Docker inside it |
| 4 | The secret leak (F-028/F-030) is not a stake. It stays in scope as routine work, and a leftover leak ships as a known issue | 2 | Sid: "I dont care about the secret leak" |
| 5 | Ship all three tasks in one build | 2 | AC-1's merge check needs T-11 |
| 6 | The F-028/F-030 task starts from a149848, not from scratch | prior ruling (T-23) | The commit works and was confirmed by receipts on both heads |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Merge e051584 to main first, then build from main | Main would carry the unfinished, HELD-gate work | Rejected | 1 |
| Rewrite the ACs fresh | Cleaner on its own, but repeats review of wording already reviewed | Rejected | 1 |
| Ship the fixes first and do T-11 later | Smaller build, but AC-1 stays deferred and the parent can't close complete | Rejected | 2 |
| Re-implement F-028/F-030 instead of reusing a149848 | No gain: the diff is 33 lines and already proven | Rejected | prior |

## Unconfirmed assumptions
None.

## Acceptance criteria
- **AC-1 (parent P-1.4, P-1.5):** the incident shape builds end to end and closes `complete` with preflight on. The pin text is verbatim from the parent plan. Fails today because `verification-incident-e2e.test.mjs` is absent.
- **AC-2 (parent P-16.1, P-16.2):** no baseline is ever captured at a revision other than the run's base. A command first runnable after wave 2 is judged absolute and carries no `baseline_digest`. Fails today because `verification-baseline-binding-property.test.mjs` is absent.
- **AC-3 (parent P-17.1 to P-17.4):** ordinary plans are unchanged apart from the `Preflight verification: qualified` report line. Fails today because `verification-ordinary-plan.test.mjs` is absent.
- **AC-4 (F-028):** an activated host check that exits 0 but is refused for Git absence produces a fix task with a synthetic configured secret masked in its last output. A test named `zero-exit activated host check refused for Git absence` in `verification-deferred-lifecycle.test.mjs` passes. Fails today: the test is absent and the guard skips these rows.
- **AC-5 (F-030):** the standing check that guards against a leak in fix-task text is the behavioral redaction test in `verification-host-secret-state.test.mjs`, not a grep of the source. A version of the code changed to leak the secret makes it fail. Fails today because the F-025 check only greps.
- **AC-6 (F-032):** `verification-live.mjs` reads the harness checkout's HEAD before any scenario runs. If HEAD differs at the end, it exits 1 and prints no `LIVE summary` line. A P-19.x test covers both. Fails today because the HEAD is read after cleanup.
- **AC-7 (F-033):** `verifyLiveReceipt` rejects a receipt whose only change is its reason, with the reason-mismatch diagnostic, for both the git and compiler scenarios. Fails today because no test changes the reason alone.
- **AC-8 (receipt, by hand):** after close, `verification-live.sh` runs on the final head with real Docker, and `verification-live.mjs --verify <transcript> <final head>` exits 0. The transcript goes in the report and the PR.

## Stakes
- Never acceptable: the parent's two never-acceptable items, unchanged:
  - a host check runs that the plan did not declare;
  - a preflight bypass is indistinguishable from a qualified preflight, or waives a completion obligation.
- Routine scale and workflow: one operator, a handful of waves, local runs.
- Acceptable to ship and fix later: any residual secret-leak shape in fix-task text (Sid, round 2), and the parent's 27 known issues.

## Non-goals
- Fixing the parent's known issues.
- Changing the comparator, preflight or parsing beyond what AC-4 to AC-7 need.
- Pushing or opening a PR; Sid does those.

## Open items
- Revert the recipe's `base_branch` to `main` after the work merges to main.

## Ambiguity
Score 0%, threshold 10% (source: default). Weight changes: none.

## Challenge mode
Simplifier: the smallest version that meets the goal is the three tasks plus the receipt, with no new scope. Ran in round 2 through the slice question.
