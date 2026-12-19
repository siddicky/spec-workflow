# EDGE findings stay known issues; lanes stop on plan drift
> Status: APPROVED by user on 2026-12-18

## Goal
Stop a spec-ralph build from chasing EDGE findings with designs the plan does not name. Three changes, from Sid's investigation `/Users/siddicky/Projects/stack_united/notes/specflow-quality-2026-12-18.md` ("Possible process fixes") of ADS-366 (artist-studio build `i-b4fa6e0a`, PR as #233):

1. An EDGE finding is a known issue by default everywhere in a build, including one that cites the plan's Stakes: the task attester files it as a note, and the wave gate records it MINOR `[EDGE]`.
2. The task attester judges plan adherence on every attestation: does the diff use the step's named design, and do the tests keep each pin's expected values?
3. A lane whose attestation says it drifted from the plan is held for an operator decision instead of starting its next iteration.

## Project state
- Work: existing. A change to the review-tracker server and the spec-ralph / spec-ralplan skills that ship today (plugin 0.31.0, tracker 1.31.0).
- What exists that the change must fit:
  - Attester reproduction filing: `REALISM_RULE` says an EDGE block is a note "unless it cites STAKES" (verified: `plugins/spec-workflow/review-tracker/server/impl.mjs:1945`); `isEdge` excludes STAKES-citing blocks (verified: `impl.mjs:5674-5676`) and the filing branch is at `impl.mjs:5740-5741`; STAKES-citing blocks that were not stored are reported as blocked at `impl.mjs:5780`. The no-AC-task prompt text repeats the exception (verified: `impl.mjs:1984`).
  - Attest prompt and record: `assign_lane_attest` writes the prompt with the plan step text and `ATTEST T-n: FIXED|PARTIAL|NOT-FIXED` plus `FLAG J-n` lines; `record_lane_attest` (`impl.mjs:7342`) parses them, re-attests once on unanswered flags (`needs_reattest`), and moves the lane to `checking` (next iteration), `done` or `returned` (description verified: `impl.mjs:7344`).
  - Gate stakes exception: a `scope_kind: stakes` finding is never capped (verified: `gate-model.mjs:292-296`), keeps holding in fix-only cycles (`review-tracker.mjs:3282-3287`, `prompts.mjs:154-156`), and spec-ralph's realism rule forbids downgrading it (`skills/spec-ralph/SKILL.md:183`, `:247`).
  - Run flags set at `create_impl_run` and frozen on resume (`monotonic_gate`, `reachability_rules`); `pause_impl_run` / `unpause_impl_run`; the unattended dispatcher (`bin/dispatch.mjs`) stops on a pause; `auto` never answers `operator_decision`, `user_decision` or `resolve_task` (`skills/spec-ralph/SKILL.md:86`).
  - Protected paths and tamper failures (`impl.mjs:1552-1569`, `approve_protected_edit` `impl.mjs:10173`): opt-in globs only; a test file the lane created is not protected. Pins are behaviour lines in `## Pins`, not test files (`skills/spec-ralplan/SKILL.md:54`).
- Limits: runs created before this change keep their rules on resume. A gate defect stays at least MAJOR and is never EDGE. An EXPECTED block, and any block citing an AC or pin, keeps today's handling. No change to plan review (spec-ralplan) adoption. The `feedback-fix-known-issues` memory lives in the stack_united project memory and is not changed by the build.

## Fact base
- Codebase: `/Users/siddicky/Projects/spec-workflow` (single repo): `plugins/spec-workflow/review-tracker/server/{impl.mjs,gate-model.mjs,review-tracker.mjs,prompts.mjs}`, `plugins/spec-workflow/review-tracker/bin/dispatch.mjs`, `plugins/spec-workflow/skills/{spec-ralph,spec-flow}/SKILL.md`, tests under `plugins/spec-workflow/review-tracker/test/`.
- Research (verified):
  - ADS-366 T-1 kept 8 reproductions (R-1..R-8), every one rated EDGE and kept only because it cited STAKES, 7 of them quoting the Never-acceptable line "An upload whose source is at or below 1080p, or above 1080p and over the frame budget, failing, timing out or changing size because of this change." The one EDGE block that cited an AC (N-1) was filed as a note. (verified: `artist-studio/.spec-ralph/tracker.json` task T-1 `repros` / `repro_notes`; `b4fa6e0a/lanes/L-1/attest-{1..4}.out.md`)
  - Attests 1-4 on L-1 each said AC-1..AC-4 pass and returned PARTIAL on EDGE reproductions (multi-track MKV, empty default track, stale AVI duration, MP4 tick rounding). (verified: `b4fa6e0a/lanes/L-1/attest-{1..4}.out.md`)
  - The attester prompt carried the plan step, which names `masterBox()` (7 mentions in `L-1/attest-1.prompt.md`); the plan names it 11 times and has no "packet". The executor built packet counting (L-1 iter 3) and changed the pinned P-4.11 test to a 150-packet boundary (L-1 iter 5); the operator later restored it (verified: `b4fa6e0a/operator-decisions.md:25-27`; plan `/Users/siddicky/Projects/stack_united/.claude/specs/iwd-9746-landscape-4k.plan.md:123,216`).
- Research (unverified): with no kept EDGE checks, T-1 would likely have been accepted at L-1 iteration 1 (inferred from attest-1's "61 passing cases" plus the single EDGE block).
- User: the "fix every known issue" rule of 2026-12-15 coincided with the executor switch; this spec addresses the process side only.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | An attester REPRO block rated EDGE is filed as a note whatever it cites, including STAKES; the note is marked `cites_stakes` and listed so in the report and the close-time known-issue offer. | 1 | The STAKES exception kept all 8 EDGE blocks of ADS-366 T-1 as checks. |
| D2 | The wave gate applies the same rule: an EDGE finding with `scope_kind: stakes` is recorded MINOR `[EDGE]` (downgrade allowed with the realism reason), becomes a known-issue entry, makes no task. Gate defects are unchanged (never EDGE, at least MAJOR). | 2 | Same hole at the gate. |
| D3 | The attester gives a required `PLAN: FOLLOWS` or `PLAN: DEVIATES — <what>` line per attestation, judging the diff against the step's named design (functions, mechanisms, files the step names) and each pin's expected values. | 1 | One detector for both drift kinds; the attester already sees the step. |
| D4 | `PLAN: DEVIATES` puts the lane in a new held state, whatever the ATTEST verdict: no next iteration, no `done`, until the operator answers. | 1 | Iterating on a drifted design is what cost 11 iterations. |
| D5 | A held lane takes one of three answers, each with the operator's reason: back to plan (next iteration's prompt carries "return to the step's named design / restore the pin's expected values" plus the attester's DEVIATES text), accept the deviation (recorded, listed in the report; the verdict then takes its normal path), return the task (lane closes, task `returned`). | 3 | |
| D6 | The unattended dispatcher pauses the run on a held lane; `--auto` never answers a hold; headless decision sessions never answer it. | 1 | A hold is an operator decision. |
| D7 | New runs only: a run flag set at `create_impl_run` and frozen on resume. Resumed older runs keep today's rules. | 3 | Changing rules mid-run would re-judge recorded attestations. |
| D8 | A missing PLAN line gets one re-attest (like unanswered flags); a second miss on the same head holds the lane. | 3 | |
| D9 | All three changes ship in this one spec. | 3 | The drift stop also catches redesigns with no EDGE loop behind them. |
| D10 | The stack_united `feedback-fix-known-issues` memory is narrowed by hand after this merges (to EXPECTED findings in shipped code; EDGE stays a known issue). Not a build step. | 2 | It lives outside this repo. |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| EDGE+STAKES rule only, drift stop as a follow-up | Smallest; likely enough for ADS-366, but an executor that redesigns on its own (no EDGE loop) still iterates unchecked | Rejected | 3 |
| Skill text only, no tracker change | No server work, but the unattended dispatcher and `--auto` issue next iterations mechanically, so text cannot stop them | Rejected | 1, 3 |
| Ask the operator on every EDGE+STAKES block | Keeps the guarantee reading of Stakes, but every budget edge case cites the broad Never line, so it would ask about each one | Rejected | 1 |
| First EDGE+STAKES block per task a check, later ones notes | Bounds the loop but still sends the executor after one EDGE case | Rejected | 1 |
| Deterministic detector (test hunk changes a literal a pin names) | No model judgement, but brittle and blind to "a mechanism the plan does not name" | Rejected | 1 |
| Pause the whole run on drift | Reuses `pause_impl_run`, but stops unrelated lanes | Rejected | 1 |
| Missing PLAN line counts as FOLLOWS | Simpler, but a lazy attester silently disables the check | Rejected | 3 |

## Unconfirmed assumptions
- Version bump: plugin 0.32.0, tracker 1.32.0, with a new capability name the skills check before relying on the flag.
- The run flag is on by default for new runs created by spec-ralph (passed like `monotonic_gate: true`).
- An EDGE block citing STAKES that is filed as a note no longer appears as "blocked" (`impl.mjs:5780`).

## Acceptance criteria
AC-1: On a new run, `record_lane_attest` given an attester output whose only REPRO blocks are `REALISM: EDGE` and `CITES: STAKES` (ADS-366 L-1 attest-1 shape) stores no reproduction, files each block as a note marked `cites_stakes` with its trigger and signal, and (PARTIAL with every block filed, no PROBLEM flag) closes the lane and task `done` with `accepted_on_notes`. Fails today: the blocks are stored as reproductions.
AC-2: On the same run, an EXPECTED block citing STAKES, and an EDGE block citing an AC or pin per today's rules, are handled exactly as today (the EXPECTED STAKES block is stored as a reproduction).
AC-3: A resumed run created without the new flag still keeps an EDGE+STAKES block as a reproduction.
AC-4: At the wave gate of a new run, an EDGE finding with `scope_kind: stakes` can be recorded MINOR `[EDGE]` with downgrade evidence, is not adopted as a task, and is offered as a known issue; a gate-defect finding rated EDGE is still refused. Fails today: the stakes finding keeps its severity and holds.
AC-5: The attest prompt of a new run asks for a `PLAN: FOLLOWS|DEVIATES — <what>` line and says what to judge (the step's named design, each pin's expected values). Fails today: no such line.
AC-6: `record_lane_attest` with `PLAN: DEVIATES — ...` (under any ATTEST verdict, including FIXED) puts the lane in the held state; `impl_status.next` names the operator decision, and assigning the next iteration or closing the task is refused while held.
AC-7: Each of the three answers moves a held lane as D5 says: back to plan gives a next-iteration prompt that contains the DEVIATES text and the return-to-plan instruction; accept records the reason and lets the verdict take its path (FIXED → done); return closes the lane with the task `returned`. Each answer is listed in the report.
AC-8: A missing PLAN line returns `needs_reattest` the first time; the second miss on the same head holds the lane.
AC-9: The unattended dispatcher, meeting a held lane, pauses the run and starts no headless session for it; a call carrying `auto: true` cannot answer a hold.
AC-10: spec-ralph's SKILL.md describes the EDGE+STAKES rule, the PLAN line and the hold with its three answers; spec-flow's brief names the hold as an operator stop.

## Stakes
- Never acceptable:
  - An EXPECTED reproduction filed as a note under the new rule, or one citing an AC or pin filed as a note when today's rules keep it as a check.
  - A `PLAN: DEVIATES` verdict that lets the lane continue (next iteration or `done`) without an operator answer.
  - `--auto`, the unattended dispatcher or a headless session answering a hold.
  - The defaults: money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone.
- Routine scale and workflow: one operator (Sid); a handful of builds a week, 1-10 tasks each, up to 5 iterations per lane; attesters are Codex or Claude; most runs attended, some unattended.
- Acceptable to ship and fix later: an attester that says FOLLOWS on a drifted diff (a missed hold) or DEVIATES on a faithful one (an extra question); wording of the hold prompt; report formatting.

## Non-goals
- Changing plan review (spec-ralplan) adoption of stakes findings.
- Editing the `feedback-fix-known-issues` memory as part of the build (hand step after merge, D10).
- Executor model choice (agy vs Claude); the ADS-366 replay that separates model from policy.
- Making pinned tests protected paths or mapping pins to test files.
- Changing rules for runs already open.

## Open items
None.

## Ambiguity
Score 6%, threshold 10% (source: default). Weight changes: none. Round 1: entities 1-4 locked; round 2: gate scope, memory, Stakes locked; round 3: approach, hold answers, rollout locked.

## Challenge mode
Simplifier (round 3): smallest version = EDGE+STAKES rule alone; rejected in favour of all three (D9).

## Amendments
- 2026-12-18, Sid (at plan approval): Stakes line reworded to "An EXPECTED reproduction filed as a note under the new rule, or one citing an AC or pin filed as a note when today's rules keep it as a check." The old wording contradicted AC-2 (an EDGE block citing an AC stays a note).
