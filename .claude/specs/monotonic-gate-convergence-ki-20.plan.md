# Plan: flagged runs never close a task on an unanswered flag (KI-20)
> Status: APPROVED by user on 2026-12-14 (auto-approved via --auto; gate OPEN)

Spec: `.claude/specs/monotonic-gate-convergence-ki-20.md` (APPROVED by user on 2026-12-14). Trace: `.claude/specs/monotonic-gate-convergence-ki-20.trace.md`.

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | main | 144cb99f46de8201fc7c3b0e0b13315a5844dc0e |

The review read origin/main `e6c8f4b`. The build runs from the checkout `144cb99`, which is 1 commit behind it. That one commit ("docs: update OpenWiki") touches only `openwiki/`, so every line cited below is identical at both.

## Context
`record_lane_attest` (`plugins/spec-workflow/review-tracker/server/impl.mjs`) records an attester's verdict. When a J-n flag (a test-integrity flag or a reproduction-edit flag, `attestFlags` at `impl.mjs:6786-6790`) goes unanswered the first time on a head, nothing is recorded and the lane re-attests (`impl.mjs:7077-7095`); the re-attestation on the same head carries `flag_misses` 1 (`impl.mjs:6845`, `:7019`), so a second miss is recorded. The only demotion of a FIXED verdict for unanswered flags is `if (stance === "FIXED" && task.review_rule && unanswered.length)` (`impl.mjs:7100-7104`). On a flagged run (`monotonic_gate: true`) a task with no agreed review rule therefore keeps FIXED and closes `done` (`impl.mjs:7246-7248`), contrary to the monotonic plan's P-8.3. The notes-only and unconfirmed-PARTIAL closures already require `!unanswered.length` (`impl.mjs:7194`, `:7227`), so a demoted PARTIAL goes to `checking` below the cap and `returned` at it (`impl.mjs:7256-7264`). Unflagged runs keep the documented acceptance (monotonic-gate-convergence AC-1). Plan review also found that `record_lane_attest` marks every reproduction edit the attestation was asked about as answered, answered or not (`impl.mjs:7169-7170`), so after a repeated miss the next head's attester is never asked about that edit and a later FIXED closes the task with it unchecked; the operator approved (2026-12-14) widening the fix with a second condition for flagged runs (Step 1).

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: on a flagged run, a task closing `done` on an attestation that left a flag unanswered.
- Routine scale and workflow: a handful of flagged builds a week, a few tasks each; a repeated miss is an attester lapse that happens occasionally, most tasks have no agreed review rule.
- Acceptable to ship and fix later: an extra iteration or a lane returned at the cap because of a demoted FIXED; the wording of the contradiction text.

## Steps

### Step 1. Demote a repeated-miss FIXED with an unanswered flag on flagged runs
Depends on: none
Files:
- `plugins/spec-workflow/review-tracker/server/impl.mjs`
- `plugins/spec-workflow/review-tracker/test/helpers/ki20-fixture.mjs`
- `plugins/spec-workflow/review-tracker/test/ki20-ac1.test.mjs`
- `plugins/spec-workflow/review-tracker/test/ki20-ac2.test.mjs`
- `plugins/spec-workflow/review-tracker/test/ki20-ac3.test.mjs`
- `plugins/spec-workflow/review-tracker/test/ki20-ac4.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (record_lane_attest, lines 7040-7305; attestFlags 6786-6790; reproEditFlags 5652-5657), `plugins/spec-workflow/review-tracker/test/monotonic-impl-convergence.test.mjs` (the build fixture 26-65 and injectFlag 264-268, copied, not imported), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (createNewRulesBuild, drivers), `plugins/spec-workflow/review-tracker/test/helpers/repro-build.mjs` (reproCode), `plugins/spec-workflow/review-tracker/test/helpers/verification-map-fixture.mjs` (installVmapDocker), `plugins/spec-workflow/review-tracker/test/repro-handoff.mjs` (lines 505-540: how a real verified reproduction gets a credited fix run and then a repro_edited edit; lines 544-564: a deletion fails its iteration, leaves the lane checking, and the file is put back in the next iteration, after which assign_lane_attest lists the repro_deleted flag; the models for the AC-2 fixtures)

In `record_lane_attest`, extend the demotion at `impl.mjs:7100` so that a FIXED verdict recorded with unanswered flags becomes PARTIAL when the task has an agreed review rule (unchanged) **or** the run has `s.monotonic_gate === true`. Keep the review-rule branch's contradiction text exactly as it is (`agreed review has unanswered integrity flags: <ids>`). For a flagged task with no review rule, set `contradiction` to `recorded as PARTIAL: the verdict says FIXED but flag(s) <ids> were left unanswered on the second attestation of this head` and prefix it to `evidence` the same way the existing branches do. Second change: the loop at `impl.mjs:7169-7170` marks every reproduction edit the attestation was asked about `answered = true`, answered or not, and `reproEditFlags` (`impl.mjs:5652-5657`) then stops listing it. On a flagged run, mark an edit answered only when its flag's answer is `OK` or `PROBLEM`; an unanswered one stays unanswered, so the next attestation is asked about it again. This applies whatever the recorded verdict (FIXED demoted, PARTIAL or NOT-FIXED). Update the comment above the loop (`impl.mjs:7166`, "The reproduction flags this attestation was asked are answered now") to say so for flagged runs. Unflagged runs keep marking it answered as today.

Apart from these two changes nothing changes: the first-miss path, the PROBLEM-flag demotion, the container-credit demotion, the notes-only and unconfirmed-PARTIAL conditions and every unflagged run behave as today.

Create `test/helpers/ki20-fixture.mjs` exporting the `build()` fixture of `monotonic-impl-convergence.test.mjs` (it passes `monotonic_gate: true` and takes extra create params, so an unflagged run passes `monotonic_gate: false`), `injectFlag`, and a helper that gives the task a real verified reproduction with a credited fix run on the lane head and then an edit of its file in the next iteration (as `repro-handoff.mjs:505-540` does), so `assign_lane_attest` lists `J-1 repro_edited <file>`; or a deletion, which takes two iterations: the deleting iteration fails and leaves the lane `checking`, and the next iteration restores the file and reaches `attesting`, after which `assign_lane_attest` lists `J-1 repro_deleted <file>` (as `repro-handoff.mjs:544-564` does). Create one test file per AC: `test/ki20-ac1.test.mjs` (P-1.x), `test/ki20-ac2.test.mjs` (P-2.x), `test/ki20-ac3.test.mjs` (P-3.x), `test/ki20-ac4.test.mjs` (P-4.x). Each test drives the tracker's own tools (`assign_lane_attest`, `record_lane_attest`) on a real fixture run: first a PARTIAL, then one iteration, then the flag, then the attestations the pin names. Every demoted result asserts the new contradiction text, so a demotion by another check (the container-credit check, a PROBLEM flag) cannot pass a pin.

Acceptance condition: on a flagged run a repeated-miss FIXED with any unanswered J-n flag is recorded as PARTIAL and the task stays open; unflagged runs and fully answered FIXED verdicts are unchanged.
Falsifying example: flagged run, task with no review rule, J-1 injected, two FIXED attestations with no FLAG line: today the second returns `stance: "FIXED"`, `lane_status: "done"`, `task_status: "done"` (reproduced in the trace); after the step it returns `stance: "PARTIAL"` and the task is not done. For a reproduction-edit flag, today the second miss also marks the edit answered, so the next head's attester is never asked.

### Step 2. State the flagged-run behaviour in the docs
Depends on: step 1
Files:
- `plugins/spec-workflow/review-tracker/server/impl.mjs`
- `plugins/spec-workflow/skills/spec-ralph/SKILL.md`
- `plugins/spec-workflow/review-tracker/test/ki20-docs.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (the record_lane_attest description string, line 7038), `plugins/spec-workflow/skills/spec-ralph/SKILL.md` (the Flags bullet, line 154), `plugins/spec-workflow/review-tracker/test/skill-text-negated-rules.test.mjs` (existing SKILL.md wording tests, which must stay green)

In the `record_lane_attest` description, after the sentence ending `the second time on the same head the verdict is accepted and the flags are recorded as unanswered (listed in the report).`, insert: `On a run with monotonic_gate: true, a FIXED verdict that leaves a flag unanswered the second time is recorded as PARTIAL (contradiction), whether or not the task has an agreed review rule.` In `spec-ralph/SKILL.md`, after `the second miss accepts the verdict and records \`unanswered_flags\`.`, insert: `On a flagged run (\`monotonic_gate: true\`) a FIXED verdict on that second miss is recorded as PARTIAL.` Create `test/ki20-docs.test.mjs` with P-5.1 and P-5.2. The new SKILL.md sentence goes on the existing Flags bullet line itself, directly after the existing sentence, not in a new paragraph or a comment.

Acceptance condition: both texts state the flagged behaviour in the exact sentences above, and the unflagged sentence stays.
Falsifying example: today neither the description nor SKILL.md contains `monotonic_gate` next to the second-miss rule; P-5.1 and P-5.2 fail.

## Critical files
- `plugins/spec-workflow/review-tracker/server/impl.mjs` (record_lane_attest; its description)
- `plugins/spec-workflow/skills/spec-ralph/SKILL.md`
- `plugins/spec-workflow/review-tracker/test/helpers/ki20-fixture.mjs` (new)
- `plugins/spec-workflow/review-tracker/test/ki20-ac1.test.mjs`, `ki20-ac2.test.mjs`, `ki20-ac3.test.mjs`, `ki20-ac4.test.mjs` (new)
- `plugins/spec-workflow/review-tracker/test/ki20-docs.test.mjs` (new)

## Reused utilities
- `createNewRulesBuild`, `drivers`, `makeRepo`, `tmpRoot`, `read`, `write` from `test/helpers/realign.mjs`; `reproCode` from `test/helpers/repro-build.mjs` (importing it also sets `REVIEW_TRACKER_STATE_DIR`); `installVmapDocker` from `test/helpers/verification-map-fixture.mjs`.
- `node plugins/spec-workflow/review-tracker/test/monotonic-pins.mjs --verify-files <file>`: each named file must run at least one credited (passing, non-skipped leaf) test and fail none, so a check cannot pass having run nothing.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] `node plugins/spec-workflow/review-tracker/test/monotonic-pins.mjs --verify-files plugins/spec-workflow/review-tracker/test/ki20-ac1.test.mjs` |
| AC-2 | 1 | [behavioral_test] [new] `node plugins/spec-workflow/review-tracker/test/monotonic-pins.mjs --verify-files plugins/spec-workflow/review-tracker/test/ki20-ac2.test.mjs` |
| AC-3 | 1 | [regression_check] [new] `node plugins/spec-workflow/review-tracker/test/monotonic-pins.mjs --verify-files plugins/spec-workflow/review-tracker/test/ki20-ac3.test.mjs` |
| AC-4 | 1 | [regression_check] [new] `node plugins/spec-workflow/review-tracker/test/monotonic-pins.mjs --verify-files plugins/spec-workflow/review-tracker/test/ki20-ac4.test.mjs` |
| AC-5 | 2 | [static_assertion] [new] `node plugins/spec-workflow/review-tracker/test/monotonic-pins.mjs --verify-files plugins/spec-workflow/review-tracker/test/ki20-docs.test.mjs` |

## Pins
Every demoted result below asserts `contradiction` starting `recorded as PARTIAL: the verdict says FIXED but flag(s) <ids> were left unanswered`, where `<ids>` are the flags that pin leaves unanswered (`J-1`, or `J-2` for P-2.7) (the review-rule case: its existing text), so no other demotion satisfies a pin.
- P-1.1 Flagged run (`monotonic_gate: true`), `lane_iter_cap` 3, task with no `review_rule`, J-1 injected as a test-integrity flag (`lane.facts.integrity_flags.likely_weakened = [{ file: "tests/existing.test.mjs", why: "an assertion was loosened", source: "heuristic" }]`) after iteration 2. First `ATTEST T-1: FIXED` with no FLAG line → `needs_reattest: true`, lane `attesting`. Second `ATTEST T-1: FIXED` with no FLAG line → result `stance: "PARTIAL"`, `unanswered_flags: ["J-1"]`, the new contradiction text, `lane_status: "checking"`, `task_status` not `"done"`; the task's `status` is not `"done"` and `accepted_on_unconfirmed` is undefined.
- P-1.2 The same sequence with `lane_iter_cap` 2 (the second iteration is the cap) → `lane_status: "returned"`, task `status: "returned"`, the new contradiction text.
- P-1.3 After P-1.1's second record, the lane's last history entry has `attest: "PARTIAL"`, `unanswered_flags: ["J-1"]` and the new contradiction text.
- P-1.4 The same sequence on a flagged run where the task has an agreed review rule (`task.review_rule` set) → `stance: "PARTIAL"` and `contradiction` starting `agreed review has unanswered integrity flags: J-1` (the existing text, unchanged).
- P-2.1 Flagged run, `lane_iter_cap` 3, no test-integrity flag; the task's verified reproduction R-1 has a credited fix run and its file is edited in iteration 2, so `assign_lane_attest` lists `J-1 repro_edited <file>`. Two FIXED attestations with no FLAG line → the second returns `stance: "PARTIAL"`, `unanswered_flags: ["J-1"]`, the new contradiction text, `lane_status: "checking"`, task not `"done"`, `accepted_on_unconfirmed` undefined.
- P-2.2 Control for P-2.1: the same setup, re-attestation `FLAG J-1: OK — fixture` with FIXED → `stance: "FIXED"`, no `contradiction`, task `"done"` (the reproduction's credit is in place, so nothing else demotes the FIXED).
- P-2.3 Flagged run, `lane_iter_cap` 4; R-1 (verified, credited) is deleted in iteration 2 (that iteration records a `repro_deleted` edit and leaves the lane `checking`), and iteration 3 restores it and reaches `attesting`; `assign_lane_attest` lists `J-1 repro_deleted <file>`. Two FIXED attestations with no FLAG line → the second returns `stance: "PARTIAL"`, `unanswered_flags: ["J-1"]`, the new contradiction text, `lane_status: "checking"`, task not `"done"`.
- P-2.4 As P-2.1 with `lane_iter_cap` 2 → `lane_status: "returned"`, task `status: "returned"`, the new contradiction text.
- P-2.5 After P-2.1's second record, R-1's edit still has `answered: false`; after one more iteration (R-1's file unchanged), `assign_lane_attest` again lists `J-1 repro_edited <file>`; a FIXED there with no FLAG line does not close the task (first miss: `needs_reattest: true`); the re-attestation `FLAG J-1: OK — fixture` with FIXED closes it `"done"` and the edit then has `answered: true`.
- P-2.6 Flagged run, the P-2.1 reproduction-edit setup; first attestation PARTIAL with no FLAG line (`needs_reattest`), re-attestation PARTIAL with no FLAG line → recorded PARTIAL, R-1's edit still has `answered: false`, and after one more iteration `assign_lane_attest` again lists `J-1 repro_edited <file>`.
- P-2.7 Flagged run, `lane_iter_cap` 3; the task has two verified, credited reproductions R-1 and R-2, both edited in iteration 2, so `assign_lane_attest` lists `J-1 repro_edited <R-1 file>` and `J-2 repro_edited <R-2 file>`. Both attestations say FIXED with `FLAG J-1: OK — fixture` and no line for J-2 → the second returns `stance: "PARTIAL"`, `unanswered_flags: ["J-2"]`, the new contradiction text naming J-2, `lane_status: "checking"`, task not `"done"`; R-1's edit has `answered: true` and R-2's `answered: false`; after one more iteration `assign_lane_attest` lists the R-2 edit flag and not the R-1 one.
- P-3.1 Unflagged run (`monotonic_gate: false`), task with no review rule, J-1 test-integrity flag, two FIXED attestations with no FLAG line → the second returns exactly the keys `evidence, flags, lane_id, lane_status, next, repros, stance, task_id, task_status, unanswered_flags` (sorted), with `stance: "FIXED"`, `flags: ["J-1 UNANSWERED"]`, `unanswered_flags: ["J-1"]`, `lane_status: "done"`, `task_status: "done"`, `next: "done"`, and no `contradiction` key.
- P-3.2 Unflagged run, the P-2.1 reproduction-edit setup, two PARTIAL attestations with no FLAG line → R-1's edit has `answered: true` after the second record (legacy marking unchanged).
- P-4.1 Flagged run, J-1 test-integrity flag, first attestation `FLAG J-1: OK — fixture` with FIXED → `stance: "FIXED"`, `task_status: "done"`, no `needs_reattest`.
- P-4.2 Flagged run, J-1, first FIXED with no FLAG line (`needs_reattest`), re-attestation `FLAG J-1: OK — fixture` with FIXED → `stance: "FIXED"`, `task_status: "done"`.
- P-5.1 The `record_lane_attest` tool description (from `tools.record_lane_attest.description` of `server/review-tracker.mjs`) contains `On a run with monotonic_gate: true, a FIXED verdict that leaves a flag unanswered the second time is recorded as PARTIAL (contradiction), whether or not the task has an agreed review rule.` immediately after `the second time on the same head the verdict is accepted and the flags are recorded as unanswered (listed in the report).`
- P-5.2 `plugins/spec-workflow/skills/spec-ralph/SKILL.md` has exactly one line matching `^ *- \*\*Flags\.\*\*`, outside any HTML comment or fenced block, and that line contains ``the second miss accepts the verdict and records `unanswered_flags`. On a flagged run (`monotonic_gate: true`) a FIXED verdict on that second miss is recorded as PARTIAL.`` (the two sentences adjacent, in that order).

## Verification
- `node plugins/spec-workflow/review-tracker/test/monotonic-pins.mjs --verify-files plugins/spec-workflow/review-tracker/test/monotonic-impl-convergence.test.mjs plugins/spec-workflow/review-tracker/test/skill-text-negated-rules.test.mjs` (the existing P-8.3 convergence tests and SKILL.md wording tests stay green)

## Test paths
- `plugins/spec-workflow/review-tracker/test/**`

## Review record
- Run: `r-beef7ea7-8124-47c3-9f91-6b83acfddac9` (`monotonic-gate-convergence-ki-20-plan`), mode adversary, consensus gate, confirmation scope diff, runtime review with local deployment receipts, reachability rules and monotonic gate on, `--auto`. No `carry_from`.
- Lanes (2, under 3: flagged): `codex` verify (lens: AC trace + check strength, gpt-6.3-astra); `claude-blind` discover (claude-fable-5-2). No failover. `coverage_not_independent`: none.
- Cycles: 3 of a cap of 3, all using the review strategy. Cycle 1 adopted F-001 to F-004 and F-006 (stakes; F-005 merged into it, adopted on the operator's answer). Cycle 2 adopted F-007 (MAJOR), F-008 and F-009. Cycle 3 adopted F-010. Every fix was attested FIXED by a non-author lane.
- Gate: OPEN at cycle 3, with warnings:
  - Calibration: declared verdicts were 1/2 SHIP; codex's FIX-FIRST was F-010 alone, now fixed.
  - The gated revision `631ed098` is the cycle-3 reviewed revision `a32e1f34` plus the F-010 fix, which codex attested.
- Late findings: F-010, MAJOR. Every reproduction pin used one flag (J-1), so mixed answers went untested. It was fixed with P-2.7.
- Escalated rejections: none.
- Retained deferred risks: codex/V2 and claude-blind/D1 to D5, all in the known-issues file.
- Unreviewed residue (post-gate edit, after `close_run`): the shared contradiction sentence above `## Pins` named `J-1` literally. It now says `<ids>`, the flags each pin leaves unanswered, so it agrees with P-2.7 (codex's F-010 attestation note). This is a wording change only; no pin changed.
- Unreviewed residue (post-approval edit, before the build): `## Research bases` now names the build HEAD `144cb99` in place of origin/main `e6c8f4b`. The build preflight requires the base to match HEAD, and the two commits differ only under `openwiki/`. No step, pin or check changed.
- Known issues: `.claude/specs/monotonic-gate-convergence-ki-20.known-issues.md`, 5 entries (KI-1 to KI-5).
- Syntheses: `/Users/siddicky/Projects/spec-workflow/review-run/r-beef7ea7-8124-47c3-9f91-6b83acfddac9/review-synthesis-c1.md`, `/Users/siddicky/Projects/spec-workflow/review-run/r-beef7ea7-8124-47c3-9f91-6b83acfddac9/review-synthesis-c2.md`, `/Users/siddicky/Projects/spec-workflow/review-run/r-beef7ea7-8124-47c3-9f91-6b83acfddac9/review-synthesis-c3.md`.
