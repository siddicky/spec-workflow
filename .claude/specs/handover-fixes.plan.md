# Plan: A confirmed failing test is never lost, and an agreed review rule runs
> Status: APPROVED by user on 2026-12-26

Spec: `.claude/specs/handover-fixes.md` (APPROVED by user on 2026-12-26; D8, the meaning of "an open test", was added afterwards and is put to the user with this plan).

## Context

A reviewer can attach a failing test to a rejected task. The tracker confirms it, stores it on the task (`task.repros`), and the task may only close once the test passes. `resolve_task` moves these tests to the task that replaces a closed one. Some receivers never run them:

- A done task. The next merge runs only a test that passed on a lane that lands or was replaced (`reproMergeRows`, `impl.mjs:7489-7520`). A test that never passed is skipped without a word, and so is one that passed only on a lane that was given back.
- A task whose lane is held for a plan decision. When the operator accepts the deviation, the lane closes on what was decided before the hand-over (`applyPlanHoldAnswer`, `:12294-12302`).
- In a build without container tests, which every workspace build is (`:5647`), a task whose lane is running or under review. The lane's list of tests was written when it was launched (`:7405-7416`), and a `FIXED` verdict is checked against the tests only in the container (`:9190-9201`).

Two closings need no call of the operator: rule 2 of `hold_policy: auto_policy`, which closes a task whatever the verdict (`:12302-12310`), and the wave gate, which closes a finding's task once the finding is fixed (`:10845-10861`, `closeTask` with `gate`, `:4692-4702`).

An agreed review rule is a check of the task that has to fail with one agreed line before the work and pass with another one after it. `assign_lane_iteration` hands it to the lane's runner as `--review-rule-file` (`:8319`), and the runner does not know the argument (`bin/lane-iter.mjs:46-70`). The runner also asks for the failing line before every try (`:1657-1669`), so a second try after a passing first one can never start.

`classifyRun` (`server/repro-evidence.mjs:357-386`) needs a count of executed tests. `checkResult` reads it from the runner's text by patterns that all look for passed tests (`bin/check-delta.mjs:1463-1487`). When the only test fails, nothing matches for pytest, PHPUnit and Jest, and the test is never confirmed.

What was run before planning, on the code of `f028aa08`: the hand-over to a done task (of a test that never passed, and of one that passed on a lane given back), to a held one, and rule 2; the review rule as it is, with the argument listed, and with a second try after a passing first one; `classifyRun` on the output of eight typical runs. The gate's closing and the builds without container tests are only read. The tests of steps 3 and 4 have to fail on them first.

Design choices:
- **One question decides everywhere: will a merge or a later try still run this test?** It is one function, used by `resolve_task`, by rule 2 and by the gate, and it reads the same facts as `reproMergeRows`.
- **The refusal stands where the refusal for must-fail twins stands** (`:12792-12794`), before anything is written.
- **The runner is told that the agreed failure was already seen.** The tracker finds that out from the results of the task's earlier tries, which it keeps already. The state file gets no new field.
- **The new counts are used only when no pattern of today matches**, so nothing that is counted today changes.

## Load-bearing assumptions
- A lane's `result.json` stays where the lane's history names it (`result_path`, `result_sha256`, `:8517-8518`). When it is gone or was changed, the agreed failure is asked for again, as today: too strict, and nothing passes wrongly.
- No task of an open build needs the refused hand-over. The builds of Specs A and B each had one hand-over, and neither moved an open test.

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | `feat/handover-fixes` (local, not pushed; from `feat/pdd-guards` with Specs A and B) | `f028aa08ff2f0dead013736f43c2401e5938610c` |

## Service status
| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| TLC (the pinned jar tla2tools 1.7.4 with a local Java 11 or newer) | in service | "Confirm all in service" (2026-12-25, for Spec C) | Spec B's build and the trials of 2026-12-26 ran it on this Mac; the build image has it with Java 17 | step 5 and its replays |
| OrbStack (local Docker Compose, the environment recipe's `tracker` service) | in service | "Confirm all in service" (2026-12-25, for Spec C) | it ran Spec B's build until 2026-12-26 | the build's preflight and container receipts; no step's code calls it |

## Stakes
- Never acceptable: a step closed as done, or a build closed as `complete`, with a confirmed failing test that nobody ran and nothing names; a test counted as run or passed that did not run; an open build broken by the update; and the defaults (money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone).
- Routine scale and workflow: one operator, a few builds a week on this Mac; the builds of Specs A and B each had one hand-over between steps; no build has used a review rule yet, because it cannot run.
- Acceptable to ship and fix later: a hand-over refused that would have been safe; an unclear message; a runner whose output is still not counted.

## Steps

"An open test" is an entry of `task.repros` with the status `verified` or `proposed` that no merge will run: it has no `passed`, or the lane that `passed` names has not merged and is not `superseded` once the call is made. So a done lane that the call itself marks `superseded` settles its tests, because the merge runs them. The closed task's own lane at work, which the call marks `returned`, does not.

### Step 1. A failing test counts as a test that ran
Depends on: none
Files: `plugins/spec-workflow/review-tracker/bin/check-delta.mjs`, `plugins/spec-workflow/review-tracker/test/failed-test-counts.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/bin/check-delta.mjs` (checkResult, the patterns :1463-1487), `plugins/spec-workflow/review-tracker/server/repro-evidence.mjs` (classifyRun :357-386)

- `checkResult` gets a second list of patterns, read only when no way of today gave a count. Each is tied to the start of a line and to the runner's own closing line, and gives the number of failed tests:
  - pytest: `1 failed in 0.02s`, with or without the row of `=`, and with other counts than passed ones between (`1 failed, 2 skipped in 0.02s`);
  - PHPUnit: the number behind `Failures:` in a line that starts with `Tests: <n>, Assertions: <n>`;
  - Jest: `Tests: 1 failed, 1 total`, also with skipped or todo tests between.
- An error is not a failure. pytest's `1 error in 0.02s` and PHPUnit's `Errors: 1` without a `Failures:` give no count.
- `reportedTestFailure` does not know PHPUnit's closing line today: it looks for `Failed: 1` and not for `Failures: 1`. It learns a positive `Failures:` in a line that starts with `Tests: <n>, Assertions: <n>`. Without it the count alone would leave the test undecided, and with exit 0 it would even count as passed.
- `classifyRun` is not changed. The result of a check that a plan names stays failed when its exit code is not 0; with exit 0 and a reported failure it is failed too, now also for PHPUnit.

Acceptance condition: the only test of a run is confirmed when it fails, and a run without a test is not.
Falsifying example: `1 error in 0.02s`, a file that does not load, counted as a test that failed.

### Step 2. A task with an agreed review rule runs on every try
Depends on: none
Files: `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/review-rule.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs` (FLAGS :46-70, agreedBaselineFailed :1502, the checks-only mode :1597, the baseline :1657-1669, the passing line :1807, the result :1830), `plugins/spec-workflow/review-tracker/server/impl.mjs` (assign_lane_iteration: the rule :8076-8087, its file :8186-8187, the argument :8319; attemptEvidence :8513-8523; rerun_lane_checks :11805-11812)

- `lane-iter.mjs` lists `review-rule-file` among its arguments.
- The file that `assign_lane_iteration` writes gets `failed_before: true` when a recorded try of the same task has a `result.json`, still with the sha256 its history names, that has no `error` and whose `review_baseline` names the rule's command. The runner stores `review_baseline` before it compares the output, so a try that stopped because the check did not fail as agreed has one too, together with an `error`; such a try is never recorded (`:7829`), and the tracker looks at `error` all the same. The rule itself cannot have changed between two tries (`:8085`). On the same lane a changed `result.json` of the last try refuses the assignment as today (`:8150-8163`); on a new lane of the task it only means that the failing line is asked for again.
- The runner writes the command into `review_baseline`, which holds only the run's facts today.
- With `failed_before` the runner does not run the check before the executor. Everything after it stays: the check has to exit 0 and print the agreed passing line.
- Without it nothing changes: the first try ends with an error before the executor starts when the check does not fail with the agreed line. So does the first try after a rule was agreed for a task that had tries without one.
- `rerun_lane_checks` keeps the argument, as its list of dropped ones already does.

Acceptance condition: a second try starts although the first one made the agreed check pass.
Falsifying example: a rule whose check never failed, taken as seen because an earlier try that stopped at it left a `review_baseline`.

### Step 3. A hand-over that would lose a test is refused
Depends on: step 2
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/handover-refused.test.mjs`, `plugins/spec-workflow/review-tracker/test/handover-allowed.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (closeTask :4691-4861, twinsUnjudgedAfterHandOver :4879-4887, reproMergeRows :7489-7520, verifiedRepros :7234, resolve_task :12740-12800)

This step delivers two criteria, because both are sides of one refusal. Each has its own test file.

- `openTests(s, tasks, retiring)` gives the open tests of a list of tasks. It uses one helper for "a merge will run this test", which `reproMergeRows` uses too.
- `resolve_task` with `landed_by` or `superseded_by` is refused, before anything is written, when the tasks it closes hold an open test and the receiving task
  - is done;
  - or has a held lane;
  - or has a lane that is running, interrupted or attesting, unless the build has container tests and `monotonic_gate`, as every single-repo build of spec-ralph has. Both are needed: without `monotonic_gate` a PARTIAL with only notes closes a task without looking at its earlier tests (`:9277-9281`). An interrupted lane counts because a result that is there after all can still be recorded (`:8438`).
- "The tasks it closes" are the task and those that `closeTask` closes with it. As for the twins, the hand-over is made on a copy of the run to find them.
- The message names each open test with its task, its file and what it shows, says why the receiver would not run it, and names what is allowed now. For a done receiver: work on the task itself, hand it to an open task, or close it with `on_base` or `waived`, which leaves the test on it by name. For a held lane: `answer_plan_hold` first. For a running lane: wait for its try and `record_lane_iteration` (`reset_lane` would only leave it interrupted). For a lane under review: `record_lane_attest`, or `reset_lane`. For an interrupted one: `record_lane_iteration` when its result is there, else `assign_lane_iteration` and record that try, and then `resolve_task`.
- The tool's description says this in one sentence.
- Not refused: a receiver that is pending or returned, or whose lane is between two tries; with container tests and `monotonic_gate`, one whose lane is running, interrupted or attesting, because the tracker checks every confirmed test on the head before it closes the task.

Acceptance condition: after a hand-over every open test is still run before its new task can close.
Falsifying example: a test that passed on a lane which was given back, taken as settled.

### Step 4. The tracker's own closings leave no test behind
Depends on: step 3
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/handover-closings.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (priorVerifiedPass :7238-7244, the gate's closing :10845-10861, closeHeldByRule :12340-12353, holdRuleFor and answerHoldByPolicy :12369-12403)

- Before `answerHoldByPolicy` picks a rule, each test of the task that is confirmed or waits for its first judgment and has no pass on the lane's head joins `hold.unsafe`, as an unconfirmed twin does. There is no exception for a test that this very review attached: its code block already makes the review unreadable for rule 2 (`autoPlanReading`, `:478-495`), and that stays. A pass on the head means the credit that `priorVerifiedPass` asks for in a build with container tests, and a `passed` that names this lane and its head in one without.
- `holdRuleFor` then gives rule 3 by itself. The known issue it files has the text in `unsafe`: `R-2 (from T-2/R-1) was not run on this head`.
- At a wave gate a finding's task that holds an open test is not closed. It stays as it is, `pending` or `returned`, gets a note that names the finding, the gate's cycle and the test, and can be routed like any other. The finding is settled by the gate as before.
- Rule 2 is unchanged for every other hold, and so are rules 1, 3 and 4 and the operator's own answers.

Acceptance condition: neither closing sets a task done while it holds a confirmed test that did not run on what lands.
Falsifying example: rule 2 files a test it took over as a note and closes the task.

### Step 5. The guard of KI-14 sees the refusal
Depends on: step 1, step 4
Files:
- `.claude/specs/monotonic-gate-convergence.conformance/KI-14`
- `.claude/specs/monotonic-gate-convergence.guards/KI-2`, `.claude/specs/monotonic-gate-convergence.guards/KI-14`, `.claude/specs/monotonic-gate-convergence.guards/KI-20`
- `plugins/spec-workflow/review-tracker/test/handover-guards.test.mjs`, `plugins/spec-workflow/review-tracker/test/replay-ki14.test.mjs`
Builds on: `.claude/specs/monotonic-gate-convergence.guards/KI-14/Converge.tla` (TakeOver), `.claude/specs/monotonic-gate-convergence.conformance/KI-14/driver.mjs` (askTooEarlyOrTooLate, confirmOnOtherTask), `plugins/spec-workflow/review-tracker/test/replay-ki14.test.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs` (report, resync)

- The coverage lists (`Coverage.json`) of KI-2, KI-14 and KI-20 are brought up to date with `guard-maintain.mjs`, and with them the `bound:` and `mirrors:` comments in `Settle.tla` (KI-2), `Converge.tla` (KI-14) and `Attest.tla` (KI-20). These four names stand here because the folders are protected paths, and a build lets a step change a protected file only when its text names it. A new writer that the drift report names (the new places that decide a closing) is settled as an item or as an exclusion with its reason.
- In `Converge.tla` the comment above `TakeOver` says that the tracker takes the call for a done task, and that the step is left out. It now says that the tracker refuses the call then. In `Coverage.json` of KI-14 a reason that is not true after a take-over is corrected.
- KI-14's driver asks for the take-over once more when the task is done and the other task still holds its confirmed test. It logs the call as `TakeOver` with `refused`, with the state after the call. It never asks when the other task holds no test, because the tracker allows that.
- `replay-ki14.test.mjs` keeps every assertion it has; it only learns the new call where it compares logged lines with recorded calls. The new `handover-guards.test.mjs` runs the driver for as few runs as show the refusal, and does not run the checker.
- Nothing else in the three folders changes: no action, no rule, no constant, no bound. `Rules.tla`, `Property.md`, `Normal.cfg` and the broken configurations stay byte for byte.

Acceptance condition: the three replays agree, and KI-14's logs show the refusal.
Falsifying example: the refused line is written by the driver without a call.

### Step 6. Instructions and the release
Depends on: step 5
Files:
- `plugins/spec-workflow/skills/spec-guard/SKILL.md`, `plugins/spec-workflow/skills/spec-guard/property-checks.md`, `plugins/spec-workflow/skills/spec-ralph/SKILL.md`
- `docs/development.md`, `plugins/spec-workflow/README.md`, `.claude/specs/pdd-trace-replay.known-issues.md`
- `.claude-plugin/marketplace.json`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `plugins/spec-workflow/.codex-plugin/plugin.json`, `plugins/spec-workflow/.antigravity-plugin/plugin.json`, `plugins/spec-workflow/plugin.json`
- `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`
- `plugins/spec-workflow/review-tracker/test/handover-instructions.test.mjs`, `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/SKILL.md` ("Known defect beside KI-14" :188-194), `plugins/spec-workflow/skills/spec-guard/property-checks.md` (the same :194-200), `plugins/spec-workflow/skills/spec-ralph/SKILL.md` (the table of hand-overs :205-206, resolve_task :351), `plugins/spec-workflow/README.md` (:30, :440), `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (SERVER_VERSION :112), `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs` (P-7.3 :105)

- The paragraph "Known defect beside KI-14" goes from both guard files, with the list of the three cases and the sentence after it. The README's section for 0.46.0 keeps its entry `Known defect, not fixed here`, which now begins `Known defect, fixed in <the new version>`, and its last sentence (`Do not close a task that way until it is fixed`) goes.
- `spec-ralph/SKILL.md` says at the table of hand-overs: a task that holds an open test cannot go to a done task or to one whose lane is held; in a workspace build also not to one whose lane is running, interrupted or under review; and what to do instead. It says that a review rule's check has to fail once, before the first try.
- KI-4, KI-5, KI-6 and KI-35 of `pdd-trace-replay` get the status `fixed by handover-fixes on <date>`.
- The plugin and the tracker get their next patch version in every place that names one (the five manifests, the marketplace entry, `SERVER_VERSION`, the README's headings; `server/package.json` is a private package that has stood at 1.8.0 for many releases, is not the tracker's version and stays), and the README a section at the top of its releases. In `review-tracker.mjs` only the text of `SERVER_VERSION` changes. Test P-7.3 of `plan-citation-docs.test.mjs` expects the new version. `docs/development.md` gets a row per new test file.

Acceptance condition: no text calls the lost test an open defect, and every version agrees.
Falsifying example: the skill still says that `landed_by` hands over everything a task holds.

## Critical files
- `plugins/spec-workflow/review-tracker/server/impl.mjs`: written by steps 2, 3 and 4, one after the other. After step 4 nothing may change it but a repair, and a repair moves lines that step 5's lists name: then step 5's `resync` is done again.
- Not changed: `server/repro-evidence.mjs`, `bin/wave-merge.mjs`, the scripts of spec-guard, recorded attempts, the environment recipe.

## Protected paths
- `.claude/specs/*.guards.evidence/**`
- `.claude/specs/guard-integrity.guards/**`
- `.claude/specs/monotonic-gate-convergence.guards/**`

## Reused utilities
- `twinsUnjudgedAfterHandOver` as the pattern for a hand-over made on a copy; `priorVerifiedPass` and `reproCredit` for a pass on the head; `unsafeHold` and `hold.unsafe`.
- `guard-maintain.mjs`; the test helpers `env.mjs`, `realign.mjs` and `replay-connected.mjs`.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 3 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/handover-refused.test.mjs` |
| AC-2 | 3 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/handover-allowed.test.mjs` |
| AC-3 | 4 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/handover-closings.test.mjs` |
| AC-4 | 2 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/review-rule.test.mjs` |
| AC-5 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/failed-test-counts.test.mjs` |
| AC-6 | 5 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/handover-guards.test.mjs` |
| AC-7 | 6 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/handover-instructions.test.mjs` |

## Pins
- P-1.1 [AC-1.E1] In a real build with container tests, T-2 holds a confirmed test that never passed. `resolve_task` T-2 in favour of T-1 is refused when T-1 is done, with `landed_by` and with `superseded_by`, and when T-1's lane is held. In a workspace build the same three calls are refused for a test that nobody has judged yet (`proposed`).
  Wrong answer: only `landed_by` is refused.
- P-1.2 [AC-1.E1] The same call is refused when T-2's test passed on T-2's second try and that lane was then given back with `reset_lane`, and when T-1 is done. So it is when T-2's lane was interrupted in a later try and is given back only by the call itself.
  Wrong answer: a test with any `passed` counts as settled.
- P-1.3 [AC-1.E2] In a workspace build, T-2's test is handed over while T-1's lane is running, and while it is attesting: both are refused, for a test that waits for its first judgment and for a confirmed one. After `record_lane_attest` sent T-1's lane back to work, the same call is accepted. In the workspace build it is refused too while T-1's lane is interrupted: with its finished `result.json` still there to be recorded the message names `record_lane_iteration`, and without one `assign_lane_iteration`. In a build with container tests but without `monotonic_gate` the call is refused while T-1's lane is attesting.
  Wrong answer: only an attesting lane is looked at.
- P-1.4 [AC-1.E3] When T-2 holds two open tests and one that is settled, the message names the two by their ids and files and not the third, and for a done receiver `on_base`, `waived` and an open task, for a held lane `answer_plan_hold`, for a running lane `record_lane_iteration` and not `reset_lane`, for one under review `record_lane_attest` and `reset_lane`.
  Wrong answer: the message says only that the call is not possible.
- P-1.5 [AC-1.I1] After each refusal the bytes of the state file are the same as before the call.
  Wrong answer: the test is moved first and the call then fails.
- P-2.1 [AC-2.E1] A task without a test goes to a done task and to one whose lane is held. So does one whose only test was rejected or retired, and one whose test passed on a lane that has merged, or on a done lane that this call marks `superseded`: the next merge has a row for that last test.
  Wrong answer: any entry in `repros` refuses the call.
- P-2.2 [AC-2.E2] A confirmed test goes to a task that is pending, to one that is returned, and to one whose lane is `checking`. That task's next try fails while the test fails, and passes once it passes. In a workspace build a test that nobody has judged yet goes to the same three. The receiver's next try judges it: it is then `verified`, that try fails while the test fails, and a later one passes once it passes.
  Wrong answer: the test is dropped and the call accepted.
- P-2.3 [AC-2.E3] With container tests and `monotonic_gate`, a confirmed test goes to a task whose lane is attesting. A `FIXED` verdict is then recorded as PARTIAL with the test's id in the evidence, and the task stays open.
  Wrong answer: the call is refused there too, so that KI-14's replay no longer agrees.
- P-2.4 [AC-2.E4] `on_base` and `waived` close T-2 with its confirmed test, and the answer lists `T-2/R-1` under `repros_not_handed`.
  Wrong answer: every kind of `resolve_task` is refused.
- P-3.1 [AC-3.E1] With `hold_policy: auto_policy` and one try, T-1 takes T-2's confirmed test over while it is attesting, and its reviewer answers `PLAN: DEVIATES FAILS-CLOSED` with PARTIAL. The hold is answered by rule 3, T-1 is `returned`, and the plan-hold known issue names the test. The same when T-2's test had passed on T-2's own lane before that lane was given back, so that it comes with a pass.
  Wrong answer: rule 2 closes the task and files the test as a note.
- P-3.2 [AC-3.E3] The same answer, without a code block, is accepted by rule 2 and T-1 is done when T-1 has no test, and when its confirmed test has a pass on the head. With a test that this very review attached it is rule 3, as today.
  Wrong answer: any confirmed test makes it rule 3.
- P-3.3 [AC-3.E2] A finding's task holds a confirmed test that never passed when the gate records its finding as fixed. After `record_wave_gate` the task is not done, its last note names the finding and the test, and `route_wave` picks it. The same holds for a test that passed on a lane which was then given back, and, in a workspace build, for one that nobody has judged yet. The same task without a test is closed as before, and so is one whose only test was rejected.
  Wrong answer: the task is closed and its test is on no merge's list.
- P-3.4 [AC-3.E1] In a workspace build rule 2 looks at `passed`: a test that passed in this lane on its head is accepted. One whose pass names an earlier head, or the same head in another lane, gives rule 3. No call of the tracker leads to these two states any more, so the test writes them into the state file.
  Wrong answer: without container tests nothing is looked at.
- P-4.1 [AC-4.E1] In a real build with a script as executor, a task with a review rule goes from the first try to `attesting`, `done` and a merge that passes. A try whose check exits 0 without the agreed passing line fails, with `agreed passing observation absent`, and so does one whose check prints that line and then exits 1.
  Wrong answer: the rule's file is ignored, so any exit code 0 passes.
- P-4.2 [AC-4.E2] A first try whose check passes before the executor, and one whose check fails with another line, end with an error, and the executor's own trace file does not exist.
  Wrong answer: the check before the executor is skipped on every try.
- P-4.3 [AC-4.E3] After a first try that passed and a PARTIAL verdict, the second try runs, its result has no error, and the task can be done. After another PARTIAL verdict a third one on the same lane runs too, although the second one's result has no `review_baseline`. After a first try that did not pass, the second one runs too. In a task that had a try before the rule was agreed, the first try with the rule still needs the failing line. On a new lane of the task the second try also runs, and it needs the failing line again when the first lane's `result.json` was changed. After a first try that stopped because the check did not fail as agreed, and `reset_lane`, the next one needs the failing line. The first try's stored result has the command in `review_baseline`.
  Wrong answer: any earlier try of the task counts as the agreed failure.
- P-4.4 [AC-4.E4] After a try whose checks were spoiled by the infrastructure, the rerun of a check that exits 0 without the agreed line is recorded as failed.
  Wrong answer: the rerun drops the rule.
- P-5.1 [AC-5.E1] `classifyRun` gives `confirmed` for a single failing test in the closing lines of pytest (plain and with the row of `=`), PHPUnit and Jest, and `passed` for the same runner's passing output with exit 0 in the phase after a fix. The failing output of each with exit 0 is never `passed`: `classifyRun` gives `unresolved`, and `checkResult` a check that is not accepted.
  Wrong answer: the count is read from passed tests only.
- P-5.2 [AC-5.E2] It gives `unresolved` for pytest's `no tests ran`, `1 skipped`, `1 error` and `1 deselected`, for PHPUnit's `No tests executed!` and `Tests: 1, Assertions: 0, Errors: 1.`, for Jest's `Tests: 1 skipped, 1 total` and `No tests found`, each with a non-zero exit, and for `1 failed in 0.02s` with exit 0. In every one of these but the last, the number of executed tests is 0 or not known. The summaries without a failure and without an error, with exit 0 in the phase after a fix, are `unresolved` too, and `checkResult` does not accept a behavioral check that prints them.
  Wrong answer: every line with a number and the word "tests" counts.
- P-5.3 [AC-5.E3] For one mixed output per runner that is known today (pytest, unittest, Jest, Vitest, PHPUnit's `OK`, mocha, cargo, go, node), `checkResult` gives the count written in the test, which is the one it gives before this change: `1 failed, 1 passed` is 1.
  Wrong answer: the failed tests are added to a count that is there already.
- P-6.1 [AC-6.E1] The first runs of KI-14's driver on this tree have a refused `TakeOver` whose state has the task done. Each such line belongs to a recorded `resolve_task` call that the tracker refused with a message naming the other task's test, and no run asks for it when the other task holds no test. The whole replay agrees (`replay-ki14.test.mjs` in Verification).
  no twin: the step's files are data under `.claude/` and a test, and a twin may edit neither
- P-6.2 [AC-6.E2, AC-6.I1] The coverage lists of the three guards match the code of the tree, and each names the function that decides about a hand-over, or excludes it with a reason. `Rules.tla` and every `.cfg` of the three folders have the sha256 they have in `f028aa08`, written in the test. Each `Property.md` has the same sentence and the same `Rules:` line; its other lines may change only when the operator records the guard. The three replays agree (Verification).
  no twin: the step's files are data under `.claude/` and a test, and a twin may edit neither
- P-7.1 [AC-7.E1] The visible text of the two guard files has no "Known defect beside KI-14", none of the three cases listed below it and no sentence that tells the reader not to close a task in one of these ways. That of `spec-ralph/SKILL.md` names the done task, the held lane and the workspace build, and one way out for each. It says that the agreed check has to fail once, before the first try. The README's entry on the defect names the new version as the one that fixed it, and no longer tells the reader to avoid the call.
  Wrong answer: only one of the two guard files is changed.
- P-7.2 [AC-7.E2] The rows of KI-4, KI-5, KI-6 and KI-35 of `pdd-trace-replay` say `fixed by handover-fixes`, and no other row does. P-7.3 of `plan-citation-docs.test.mjs` passes with the new version.
  no twin: the rows are data under `.claude/`

## Verification
One file per command.

- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/check-delta.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-attest.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-iteration.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-report.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/flagged-check-across-repos.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-instructions.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/connected-guards-current.test.mjs` after step 5
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-ki14.test.mjs` after step 5
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-ki2.test.mjs` after step 5
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-ki20.test.mjs` after step 5

## Receipts (run once, by hand)
- R-1: after the merge, with the operator: KI-2, KI-14 and KI-20 are resynced, replayed and recorded (this is Spec B's receipt R-1, made once for both). KI-14's prepared description is corrected first: it calls the lost test "not covered", and the tracker now refuses it.
- R-2: the three proofs of 2026-12-26 are run again on the merged commit. Each call that lost a test is refused, or the task is returned.

## Review record
- **Run:** `r-fc729d37-9a65-46da-adfd-1af5ee467290`, mode adversary, 2 of 2 cycles, both with the review strategy, confirmation scope `diff`. Gate **OPEN** at close on `6791f68af5eb4572e37b509b4073711b4f3ae9a67cd67c1fafbd2ca4534ee8b8`.
- **Lanes (2, under the usual 3):** `codex` verify (gpt-6.3-astra, lens AC trace + check strength); `claude-blind` discover (claude-fable-5-2, same vendor as the plan's author). No failover, Daybreak off. `coverage_not_independent`: none.
- **Findings:** 20, none open. Must-fixes per cycle: 7, 4. Every must-fix is attested FIXED by a lane that did not report it. Cycle 2: codex FIX-FIRST, claude-blind SHIP.
- **Late findings (outside the diff of cycle 2, fixed and attested):** F-012 (MAJOR, P-2.2: a test nobody has judged yet is followed after an allowed hand-over), F-014 (MAJOR, P-5.2: a skipped test is not counted as run).
- **Not reviewed blind after the fix:** F-013 (P-3.1: a test that comes with a pass from a lane given back) and F-015 (P-7.1: the whole warning goes).
- **Fixed, not attested:** F-016 to F-020 (MINOR and NOTE).
- **Confirmed by the user with the plan:** D8 and D9 of the spec, both made after the spec's approval.
- **Approved by the user on 2026-12-26** ("Approve"), with the build's Go in the same answer.
- **Edited after the approval:** the research base is written as the full commit id, as the preflight asks. It is the same commit.
- **Syntheses:** `review-run/r-fc729d37-9a65-46da-adfd-1af5ee467290/review-synthesis-c1.md`, `review-synthesis-c2.md` (not in git).
- **Known issues:** 1 open (KI-1), in `.claude/specs/handover-fixes.known-issues.md`.
