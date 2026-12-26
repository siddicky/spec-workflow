# A confirmed failing test is never lost, and an agreed review rule runs
> Status: APPROVED by user on 2026-12-26

## Goal
A reviewer in a build can attach a failing test to a rejected step. The tracker confirms it, and the step may only close once the test passes. Today such a test can move to another step that closes without ever running it, and the build then ends as `complete`. After this change no step closes that way. Two more defects on the same path are fixed: a step with an agreed review rule cannot run at all, and a failing test that is the only one in its run is counted as "no test ran" for pytest, PHPUnit and Jest.

This is the follow-up fix for KI-4, KI-5, KI-6 and KI-35 of `pdd-trace-replay`.

## Project state
- Work: existing. Six changes to the shipped review tracker (1.45.0 on `feat/pdd-guards`, not released).
- What exists that the change must fit:
  - `resolve_task` and `closeTask` move a closed step's tests to the step that replaces it (`plugins/spec-workflow/review-tracker/server/impl.mjs:4691`, `:4829-4845`, `:12740-12796`). There is already a refusal of the same kind for must-fail twins (`:4876-4887`, `:12792-12794`).
  - A step's tests run again on each new head: in the container when the build has one (`:8467-8468`), else by the lane's own runner from a file written at launch (`:7405-7416`). A `FIXED` verdict is lowered when a confirmed test has no pass, but only in a build with container tests (`:9190-9201`). Workspace builds have none (`:5647`).
  - A plan hold is answered by the operator or by `hold_policy` (`:12279-12330`); its rule 2 closes the step whatever the verdict and files the open tests as notes (`:12302-12310`, `:12340-12353`).
  - At a wave gate the tracker closes a finding's step by itself when the gate has seen the finding fixed (`:10845-10861`).
  - `assign_lane_iteration` passes `--review-rule-file` (`:8319`); `bin/lane-iter.mjs` reads it in two places (`:1597`, `:1657-1669`) but does not list it (`:46-70`).
  - `classifyRun` counts executed tests with `checkResult` (`server/repro-evidence.mjs:368`, `bin/check-delta.mjs:1463-1487`).
  - The guards KI-2, KI-14 and KI-20 of `monotonic-gate-convergence` name lines of `impl.mjs`; KI-14's model and driver describe taking a test over.
- Limits:
  - Never edit `~/Projects/spec-workflow`: live builds load the tracker from there. The work is on `feat/handover-fixes`, from `feat/pdd-guards`.
  - The state file's format does not change. A build that is open during the update goes on.
  - No rule, bound or description of a guard changes: `Rules.tla`, `Property.md` and `Normal.cfg` stay as they are. KI-14's new description is applied when the operator records the guard, after this lands.
  - The full test suite is never run. New tests are lean, and each file takes less than 2 minutes.
  - Nothing is pushed.

## Fact base
- Codebase: the review tracker (`server/impl.mjs`, `server/repro-evidence.mjs`, `bin/lane-iter.mjs`, `bin/check-delta.mjs`), the guard KI-14 with its driver, the two guard guides and the README.
- Research (verified):
  - A step that is done takes over a confirmed test with `landed_by` or `superseded_by`; no merge runs it and `open_risks` is empty. Run on 2026-12-26 with the real tracker.
  - The same with `superseded_by` a step whose lane is held, once the operator accepts the deviation. Run on 2026-12-26.
  - The same with rule 2 of `hold_policy: auto_policy` on the last try. Run on 2026-12-26. Here `open_risks` names the test as a note.
  - A lane with a review rule ends at once with `unknown argument --review-rule-file`. With the argument listed, one try works from start to finish, and any try after the agreed check has passed ends with `agreed check did not fail on the pre-executor head`. Both run on 2026-12-26.
  - The same with a test that passed on the other step's second try, when that lane was then given back with `reset_lane`: the merge has no row for it, and `open_risks` is empty. Run on 2026-12-26, after the approval.
  - `classifyRun` gives `unresolved`, `no executed tests reported` for `1 failed in 0.02s` (pytest), `Tests: 1, Assertions: 1, Failures: 1.` (PHPUnit) and `Tests: 1 failed, 1 total` (Jest). With one passing test beside it, and for Vitest, it gives `confirmed`. Run on 2026-12-26.
  - Neither Spec A's nor Spec B's build lost a test this way (both state files checked on 2026-12-26).
- Research (unverified):
  - The gate's own closing of a finding's step hands its tests to a done step (read in `impl.mjs:10845-10861`, not run).
  - In a build without container tests, a step whose lane is running or under review also takes a test over without running it (read, not run).
- User: the answers of rounds 1 and 2 below, given by the operator's parent orchestrator.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | One small spec, plan and build for the lost test and the review rule. | 1 (operator, 2026-12-26) | "so it is one plan and one build" |
| D2 | The hand-over is refused. The test is not run at the next merge, and it is not only named. | 2 | Small and strict |
| D3 | Rule 2 returns the step instead of closing it; the gate leaves the step open. | 2 | The same rule for the closings nobody asked for |
| D4 | The review rule's check has to fail once per step, before the first try, and not before every try. | 2 | Otherwise the rule works only when one try is enough |
| D5 | A failing test counts as a test that ran, for pytest and PHPUnit. Jest was part of it until 2026-12-26 and credits nothing now (AC-5). | 2 | A reviewer's single failing test decides nothing in those repos today |
| D6 | "Never acceptable" is that of Specs A to C. A refusal that was not needed may ship. | 2 | |
| D7 | The tracker fix lands before Spec C's build. The three guards are recorded after it. | operator, 2026-12-26 | Results and recordings are then made once |
| D9 | Three sentences follow the code: AC-1.E2 and AC-2.E3 name `monotonic_gate` beside the container tests, AC-1.E2 also names an interrupted lane, and AC-3.E3 no longer speaks of tests from the same review, because rule 2 never accepts a review with a code block. Changed after the approval, confirmed by the user with the plan on 2026-12-26. | plan review, 2026-12-26 | Without `monotonic_gate` a PARTIAL with only notes closes a step whatever its tests say; the old AC-3.E3 described a case that cannot happen |
| D8 | A test counts as open also when it has passed only on a lane that was given back. Added after the approval, confirmed by the user with the plan on 2026-12-26. | planning, 2026-12-26 | The merge does not run such a test either, so the hand-over loses it in the same way |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Refuse the hand-over | Small, one place. `landed_by` no longer works for a step that holds an open test. | Chosen | 2 |
| Run the test at the next merge | More convenient, but it changes which tests a merge runs and how a failure becomes a repair step. | Rejected: more code and more review for a rare call | 2 |
| Only name the test in `open_risks` | The smallest change. A build still ends as `complete` with a known failing test. | Rejected: it leaves the wrong pass | 2 |

## Unconfirmed assumptions
- The two unverified points above behave as read. The plan's tests show it: each one has to fail on today's code.

## Assumptions
None

## Acceptance criteria
"An open test" is a reviewer's test that is confirmed, or waits for its first judgment, and that no merge will run: it has not passed, or the lane it passed on was given back (D8).

AC-1. **A step cannot hand an open test to a step that will not run it.** Fails today: the call succeeds.
```contract
ac: AC-1
requires:
  R1: "a step holds an open test and is closed with landed_by or superseded_by in favour of another step"
ensures:
  E1: "the call is refused when the other step is done, or its lane is held for a plan decision"
  E2: "in a build whose tests are not judged in the container, or that has no monotonic_gate, the call is refused also while the other step's lane is running, interrupted or under review"
  E3: "the refusal names each open test and at least one call that is allowed now"
invariants:
  I1: "a refused call leaves the state file byte for byte as it was"
```

AC-2. **Every other hand-over works as before.**
```contract
ac: AC-2
requires:
  R1: "a step is closed with resolve_task"
ensures:
  E1: "a step without an open test is handed over to a done step or to a held one as today"
  E2: "an open test moves to a step that is pending, returned or between two tries, and the next try of that step has to make it pass"
  E3: "in a build with container tests and monotonic_gate, an open test moves to a step under review, and a FIXED verdict on a head where the test has no pass does not close that step"
  E4: "on_base and waived still close a step with an open test and name the test as not handed over"
```

AC-3. **No step closes by itself over an open test it took over.** E1 fails today; E2 is read in the code and its test has to fail first.
```contract
ac: AC-3
requires:
  R1: "a step has taken over an open test that has no pass on its lane's head, or a finding's step holds an open test"
ensures:
  E1: "on the last try, hold_policy auto_policy returns the step (rule 3) and its known issue names the test"
  E2: "a wave gate that has seen the finding fixed leaves the finding's step open when it holds an open test, and says so on the step"
  E3: "rule 2 still accepts a deviation rated FAILS-CLOSED when no test of the step is without a pass on the lane's head"
```

AC-4. **A step with an agreed review rule runs from the first try to the merge.** Fails today: the first try ends with an error.
```contract
ac: AC-4
requires:
  R1: "assign_lane_iteration is called with a review rule for one of the step's checks"
ensures:
  E1: "a try passes only when the check exits 0 and prints the agreed passing line, and the step can be reviewed, closed and merged"
  E2: "the first try stops before the executor starts when the check does not fail there with the agreed line"
  E3: "a try after the check has failed as agreed once runs also when the check passes before it starts"
  E4: "a rerun of the lane's checks keeps the rule: a check that exits 0 without the agreed line fails"
```

AC-5. **A failing test counts as a test that ran.** Fails today for both runners. Jest is left out (changed on 2026-12-26, during the build): its output does not prove that the body of the reviewer's test ran, so where the tracker judges reviewers' tests in the container, one that runs with Jest is never confirmed and never counted as passed. A workspace build judges them on the host, and Jest is credited there as before.
```contract
ac: AC-5
requires:
  R1: "a reviewer's test runs with pytest or PHPUnit and is the only test of its run"
ensures:
  E1: "a failure is confirmed, and after the fix the same test is counted as passed"
  E2: "a run that collected no test, skipped all, or stopped before a test ran is still not confirmed, except that a failing setUp counts when pytest or PHPUnit reports it as a failed test"
  E3: "in a check that a plan names, output that is counted today keeps its count"
```

AC-6. **The guard of KI-14 sees the refusal.** Fails today: the driver leaves the call out because the tracker accepts it.
```contract
ac: AC-6
requires:
  R1: "the three guards of monotonic-gate-convergence are in the tree"
ensures:
  E1: "KI-14's driver asks for a hand-over to the step when it is done, logs it as refused, and the replay of KI-14 agrees"
  E2: "the coverage lists of KI-2, KI-14 and KI-20 match the code, and their replays agree"
invariants:
  I1: "Rules.tla, Property.md and the configurations of the three guards are unchanged"
```

AC-7. **The instructions say how it works now.**
```contract
ac: AC-7
ensures:
  E1: "the two guard guides and the README no longer describe the lost test as an open defect, and the spec-ralph skill says when a hand-over is refused and what to do then"
  E2: "KI-4, KI-5, KI-6 and KI-35 of pdd-trace-replay name this fix, and every place that names a version agrees on the new one"
```

## Stakes
- Never acceptable: a step closed as done, or a build closed as `complete`, with a confirmed failing test that nobody ran and nothing names; a test counted as run or passed that did not run; an open build broken by the update; and the defaults (money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone).
- Routine scale and workflow: one operator, a few builds a week on this Mac; the builds of Specs A and B each had one hand-over between steps; no build has used a review rule yet, because it cannot run.
- Acceptable to ship and fix later: a hand-over refused that would have been safe; an unclear message; a runner whose output is still not counted.

## Non-goals
- Running a handed-over test at the merge.
- KI-20's driver with a review rule: its value stays unused there.
- Runners other than pytest and PHPUnit. A reviewer's test that runs with Jest stays unresolved when it is judged in the container (AC-5).
- Repairing builds that already lost a test. None is known.
- Recording the three guards: the operator does it after the merge.

## Open items
- KI-14's prepared new description names the lost test as "not covered, and the rule does not hold after it". It has to say "refused" once this lands. It is applied at the recording.

## Ambiguity
Score 4%, threshold 10% (source: default). Weight changes: none.

| # | Entity | W | State | Basis |
|---|---|---|---|---|
| 1 | Project state | 3 | Locked | the cited lines, read on 2026-12-26 |
| 2 | Approach | 3 | Locked | round 2 |
| 3 | Scope | 3 | Locked | rounds 1 and 2 |
| 4 | Stakes | 2 | Locked | round 2 |
| 5 | Order with Spec C and the recordings | 2 | Locked | operator, 2026-12-26 |
| 6 | The two paths only read | 1 | Assumed | the plan's tests have to fail first |

## Challenge mode
Simplifier: only warn in `open_risks`. Rejected in round 2.
