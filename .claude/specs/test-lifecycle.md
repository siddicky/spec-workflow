# Test lifecycle: keep only tests with a reason
> Status: APPROVED by user on 2026-12-29

## Goal

Builds end with several times more test code than code, and nobody can see what these tests cost. After this change a test needs a reason: the plan, a criterion or a finding asks for it, or the lane names what it protects that no kept test covers. The operator is shown the tests without one and decides. A reviewer's test, and a test for a pin that is proven once, is temporary: it runs outside the commits and leaves a record that can be run again. The build records how long its checks take and how much of that repeats an identical run. It skips no check because of it.

**Scope cut on 2026-12-30.** The first build delivers four parts of this goal: the records of what tests and checks cost (AC-1), one rule for existing tests (AC-2), reviewers' tests outside the commits (AC-5) and an existing test as the answer to a small wrong change (AC-7). The rest moves to a second build: the reason for a test, pins that are proven once and pins that an existing test covers. Everything is behind one switch that is off by default.

This spec covers phases 0 (measure), 1 (discipline) and 2 (lifecycle). The first build covers steps 1, 3, 4 and 7 of the plan; the rest of these phases is the second build. Phases 3 to 6 are designed in `test-lifecycle.evidence/04-design.md` with the condition for starting each, and are not part of this build.

## Project state
- Work: existing. A change to the spec-workflow plugin (0.50.1, review-tracker 1.49.1) on `8a5a94c8` (`origin/main` with pull requests 116, 117 and 118 merged; same content as `2d202c85`).
- What exists that the change must fit (paths under `plugins/spec-workflow/review-tracker/`):
  - Executor prompt: test rules `server/impl.mjs:7281-7318`, `TEST_DISCIPLINE` `server/prompts.mjs:161-170`, baseline text `bin/lane-iter.mjs:781-799`.
  - Pins, read by two parsers: `server/impl.mjs:1012-1071` and `server/contract.mjs:561-640`. Gate coverage per pin: `server/impl.mjs:10783-10796`.
  - Reviewers' tests: format `server/impl.mjs:2126-2141`, placing and restoring `bin/lane-iter.mjs:1010-1066`, checks after the commit `bin/lane-iter.mjs:1266-1302`, the commit itself `bin/lane-iter.mjs:1593-1616`.
  - Reviewers' tests in containers: the stored file is laid over the clean commit for one deployment, so an uncommitted file already reaches it (`server/repro-container.mjs:38-79`). Workspace builds judge them on the host (`server/repro-container.mjs:9-16`). Merge rows: `server/impl.mjs:7812-7840`.
  - Merge checks: `server/impl.mjs:9895-9933`, `bin/wave-merge.mjs:58-61`, `:583-595`; retry `server/impl.mjs:9978-10000`.
  - A switch fixed at creation: `mutation` (`server/impl.mjs:6160`, `:6337`). Stored reviewer tests: `<output_dir>/repros/<task>/` (`server/impl.mjs:7547`, `:7609`).
  - Environment fingerprint of a host check: `bin/check-delta.mjs:549-606`.
  - Health audit: `bin/cycle-health.mjs`, `skills/spec-ralph/SKILL.md` "Cycle health audit".
- Limits:
  - Evidence-ledger D7 stands: a container receipt never carries to another commit (`.claude/specs/evidence-ledger.md:42`).
  - Open builds keep the rules they were created with.
  - The run after each wrong answer (twin `confirm`) and the mutation runs before and after stay as they are: they guard against flakes.
  - The decisions of 0.49.0 to 0.50.1 stay unless a decision below replaces them.
  - The guards KI-14 and KI-20 of `monotonic-gate-convergence` hold replays and mutation results tied to the text of `server/impl.mjs`. A build that changes that file must refresh them, once, at its end.
  - No new package dependency and no new kind of paid lane.
  - Never run the full review-tracker suite. Run the test files a change touches.

## Fact base
- Codebase: see Project state. Evidence: `test-lifecycle.evidence/01-architecture.md` and `03-suite-audit.md`, written on `b8d4f686`; `server/impl.mjs` and `bin/lane-iter.mjs` are unchanged since.
- Research (verified):
  - The executor prompt says never to edit an existing test the step does not name, and also to extend or replace a test that covers the same behaviour. (verified: server/impl.mjs:7311, server/prompts.mjs:163)
  - A `[new]` check that passes on the base is stored as a plan defect, and the lane is told it cannot prove the change. (verified: server/impl.mjs:8887-8895, bin/lane-iter.mjs:788)
  - The mutation pass runs only the lane's own acceptance checks. (verified: bin/mutation-run.mjs:38-41, server/impl.mjs:8516)
  - A reviewer's test must be a new file, and the harness commits every file left in the worktree. (verified: server/impl.mjs:2133, bin/lane-iter.mjs:1593-1616)
  - Every merge runs the local checks of every finished task. (verified: server/impl.mjs:9926-9933)
  - The suite went from 875 test files to 21 on 2026-12-24 and to 202 on 2026-12-28. (verified: git ls-tree at ec18744e^, ec18744e, ee5c9922)
- Research (unverified): numbers read from past builds and outside sources, not recounted here.
  - 2.4 to 10.8 test lines per code line in eight builds; 11.6 of 19.0 check hours in merges; 1.72 h in retries of the same merge; 0.69 h where a host check ran again on identical files (`03-suite-audit.md` sections 1 and 6).
  - 252 of 306 named cases came from the first try, and about 197 minutes of twin and mutation runs over 26 tries (the operator's audit of the Dj build).
  - Suites reduced by mutation results missed faults in 10.5 to 36.2% of later failed builds (`02-research.md` C1).
- User (passed on by the orchestrator session on 2026-12-29, not said here): a test either should not be there in the first place or is temporary for that action only and does not belong in the repo.
- User (the brief): existing coverage that is sufficient is reused; an existing test that needs more inputs is extended or parameterized.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Two states: kept in the repo with a recorded reason, or temporary with a stored record. No third class for invariants. | R1 | No source found supports three classes; contract checks and `/spec-guard` cover invariants. |
| D2 | The first build covers steps 1, 3, 4 and 7 of the plan, and the second build the rest of phases 0 to 2 (cut on 2026-12-30). Every saving on check time, also reuse in a retry of the same merge, waits for phase 4. | R1, changed at the plan's approval and on 2026-12-30 | Reuse in a retry could save about 1 of 19 measured hours and was the only part that could reuse a stale result. |
| D3 | (Second build.) A test that no pin, criterion or finding asks for needs a reason. The operator is shown the ones without; nothing goes by itself (changed in review). A reason counts only if it names what the test protects that no kept test covers. "Extra safety" and "an edge case" are not reasons, and the attester rejects them. | R1, relayed | The operator's rule, passed on by the orchestrator session. |
| D4 | (Second build.) A missing or rejected reason never uses up a try. The lane removes the test in the same turn, or the operator is shown it at the end of the wave. | R1, relayed | A paid try must not be lost over a harmless test. |
| D5 | (Second build.) A pin's test is kept unless the approved plan marks the pin as proven once, with a reason. The list is shown when the plan is approved. A lane cannot set or change the mark. A marked pin needs a wrong answer that its test rejects. | R2, last sentence from review | Separates what must be proven from what must be kept without a way around it. Nobody keeps such a test, so it has to be shown that it can fail. |
| D6 | (Second build.) A pin can name an existing test that covers it. Then no new test is asked for. | R2 | Existing coverage should count. |
| D7 | A reviewer's test is never committed. The harness places it to run it and takes it out before the commit. It must pass on the lane head and once more at the merge that lands the fix. Replaces the "propose for removal" rule of 0.50.0 for new builds. | R2 | It is temporary for that action. Nothing is left to prune. |
| D8 | The health audit stays on after every wave. "Only when a measurement flags" is a setting (second build, with the record per wave). The report records per wave what the paid lane found that the free script had not flagged. | R2, relayed | It also judges behaviour a script cannot. The default can move to flag-only once two builds show it finds nothing more. |
| D9 | No pass is reused beyond what 0.50.1 already shares inside one merge. Times are recorded, so that reuse can be decided in phase 4 with numbers. | R1, R3, narrowed in review, dropped at the plan's approval | Only 3 of 15 measured builds had retries that repeated passed checks. |
| D10 | This build proves safety. Targets for test lines and check time are set after two real builds under the new rules. | R3 | No past build ran with the current rules. |
| D11 | Mutation results protect a test from removal. They never justify removing one. | R1 | Reductions by mutation lost real faults. |
| D12 | A plan can say that a check extends an existing test file. | Brief | The brief prefers extending to adding, and today the plan is penalised for it. |
| D13 | A lane can answer a surviving small wrong change by naming an existing test. The harness accepts it only when the test passes without and fails with the change. | R4 | The gate stays as strict without a new test. |
| D14 | The check of a fixed gate finding keeps running at every later merge. | R4 | The finding was serious enough to hold a wave. Its cost is recorded. |
| D15 | Temporary tests and their records live in the run folder, where reviewers' tests are stored now. The new behaviour is one switch, fixed at creation as `mutation` is. It is **off by default** (changed on 2026-12-30; it was on for new builds), because with it on a build can record a false pass (KI-32, KI-36) until the second build fixes that. | Source, default changed by the operator | verified: server/impl.mjs:7609, :6160, :6337 |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Prompt and reviewer rules only | Smallest change. Nothing enforces it, and the suite grew back within four days of a cleanup | Rejected; its prompt fixes are included | R1 |
| Three classes (temporary, permanent, invariant) | Needs labels, storage and promotion rules, and gives more ways to mislabel a test | Rejected | R1 |
| Two states with a reason, checked by the harness | Medium size; a plausible but empty reason must be caught by the attester | Chosen | R1 |
| Mutation results decide what stays | Needs a full test-by-change matrix and loses real faults | Rejected as a removal rule | R1 |
| Choosing merge checks by reach | Largest possible saving on merges; can miss a dependency | Phase 4, after a replay on past merges | R1 |
| Reuse for container receipts | Unknown saving; changes an evidence rule | Deferred until container times are recorded | R3 |
| Reuse across commits with identical files (a later merge, a lane's pass) | 0.7 of 19.0 hours; every reviewer rule about results from another revision would need an exception | Phase 4 | After review cycle 1 |

## Unconfirmed assumptions
- Records for research go through the existing experiment archive, for enrolled runs only.

## Assumptions
```assumptions
A-1:
  claim: "The executor test discipline of 0.49.0 is part of the code this build starts from"
  check: "grep -q 'export const TEST_DISCIPLINE' plugins/spec-workflow/review-tracker/server/prompts.mjs"
A-2:
  claim: "Many runners used by a build report single tests by name (JUnit or Node test output); a pin checked by another one follows the 0.50.1 rules"
```

## Acceptance criteria

AC-1 A build records what its tests and checks cost. Today host check rows have no duration and the run holds no test counts.
```contract
ac: AC-1
requires:
  R1: "a build created with the test lifecycle on"
ensures:
  E1: "every check the harness runs, on the host or in a container, is stored with its duration, the identity of the files it ran on, and the stage that ran it"
  E2: "every recorded lane try stores how many tests and test lines it added and removed, and how many code lines"
  E3: "the build report shows, per stage, the number of runs, the time, and how much was repeated on identical input"
invariants:
  I1: "a value that was not recorded is shown as not recorded, never as zero"
  I2: "no recorded number changes a verdict, a gate or a route"
```

AC-2 The executor prompt states one rule for existing tests, and extending one is not a plan defect. Today the prompt holds two rules that contradict each other.
```contract
ac: AC-2
requires:
  R1: "a build created with the test lifecycle on"
ensures:
  E1: "the prompt lets a lane add cases to an existing test that covers the same behaviour, and forbids removing, loosening or skipping what is already asserted there"
  E2: "the prompt never demands a new test where the discipline section says that none is needed"
  E3: "a plan can say that a criterion's check extends an existing test file; its pass on the base is then not reported as a plan defect"
  E4: "such a criterion is credited only when the lane added or changed a test in that file and every owed wrong answer is rejected by the check"
invariants:
  I1: "a check for new behaviour that is not marked as extending a file is still reported when it passes on the base"
```

AC-3 A pin can be covered by an existing test. Today every pin asks for a test, and nothing in the plan can name one that exists. **Moved to the second build on 2026-12-30.**
```contract
ac: AC-3
requires:
  R1: "a plan pin that names an existing test file and test as its coverage"
ensures:
  E1: "the plan preview reports a problem when that file or test does not exist on the base"
  E2: "no lane and no reviewer is asked for a new test for that pin while the named test proves it"
  E3: "the pin counts as covered only after the named test passed on the unchanged code and failed with the pin's wrong answer"
  E4: "when the named test does not reject the wrong answer, the pin needs a test as any other pin does, and the build says so"
invariants:
  I1: "a named test that is later removed or skipped no longer covers the pin"
```

AC-4 A pin can be proven once. Today every pin needs a test on the merged code. **Moved to the second build on 2026-12-30.**
```contract
ac: AC-4
requires:
  R1: "an approved plan that marks a pin as proven once, with a reason"
ensures:
  E1: "the plan preview lists every such pin with its reason, for the operator to see before approving"
  E2: "the pin's test runs on the lane head and at the merge that lands the step, and must pass in both"
  E3: "the wave gate accepts the stored result as the pin's coverage and does not ask for a committed test"
invariants:
  I1: "only the approved plan sets the mark; a lane, a reviewer or the orchestrator that tries to set it is refused"
  I2: "a mark without a reason is a plan problem"
```

AC-5 A temporary test is never committed, and its result can be reproduced. Today reviewers' tests are committed as new files and run at every later merge. Since 2026-12-30 this criterion covers reviewers' tests only; the test of a pin that is proven once comes with AC-4 in the second build.
```contract
ac: AC-5
requires:
  R1: "a reviewer's failing test"
ensures:
  E1: "no commit of the lane or of the integration branch contains the temporary test file"
  E2: "the run folder holds its content, command, the commit it ran on, its environment and each result"
  E3: "a reviewer's test is confirmed to fail on the reviewed commit before a lane is asked to make it pass"
  E4: "the fix is accepted only when the test passes on the lane head, and it lands only when the test passes on the merged head"
  E5: "a stored temporary test can be run again on a commit named by the operator, with one command"
invariants:
  I1: "a lane that changes, deletes or replaces a stored temporary test does not get credit from it"
  I2: "after the merge that landed it, later merges do not run it"
  I3: "a reviewer's test never counts as the kept test of a pin"
```

AC-6 A test that nothing asked for needs a reason, and the operator sees the ones without. Today nobody is told which tests nothing asked for. **Moved to the second build on 2026-12-30.**
```contract
ac: AC-6
requires:
  R1: "a lane try that adds a test which no pin, criterion or finding asks for"
ensures:
  E1: "the harness lists each such test, without a model call"
  E2: "such a test counts as having a reason only when the lane names what it protects that no kept test covers and the attester accepts that"
  E3: "a test with a missing or rejected reason is shown to the operator with what was said about it, unless the lane removed it in the same turn"
  E4: "every decision of the reviewer to keep or drop such a test is stored with its reason"
invariants:
  I1: "a missing or rejected reason never uses up a try and never makes a passing step fail"
  I2: "a missing or rejected reason marks no test for removal and loosens no rule of 0.50.1 about which tests may be removed"
verify: {E2: review}
```

AC-7 An existing test can answer a surviving small wrong change. Today only the step's own checks are tried, so a new test is asked for even when another test catches the change.
```contract
ac: AC-7
requires:
  R1: "a small wrong change that the step's checks did not notice"
ensures:
  E1: "the lane can name an existing test instead of adding one"
  E2: "the harness runs the named test with and without the change, and accepts it only when it passes without and fails with the change"
invariants:
  I1: "a named test that does not catch the change leaves the change open, as today"
```

AC-9 No build closes on a missing test. This is the promise behind the change; the paths that could break it are new, so today's code has no check for them. **Moved to the second build on 2026-12-30.**
```contract
ac: AC-9
requires:
  R1: "a build created with the test lifecycle on"
ensures:
  E1: "closing as complete is refused while a pin has neither a kept test, a proven existing test nor a stored pass of its temporary test at the merge that landed it; the one exception is E2"
  E2: "a pin whose check runs tests with a command that does not name them keeps the 0.50.1 rules, and the report lists it as not shown by name, never as proven"
invariants:
  I1: "for one build, across all tries, merges, retries and removals, it never closes as complete after a required test was dropped, weakened, skipped or never run, for every pin that E1 covers"
  I2: "on the stored records of a finished build with wrong answers and small wrong changes, the new rules put no required test and no sole catcher on a removal list"
```

AC-10 An ordinary build still completes, and older builds do not change. This cannot fail on today's code: it is a compatibility promise. **Moved to the second build on 2026-12-30; the closing wave of the first build tests E1, E2 and I1 with a small build.**
```contract
ac: AC-10
requires:
  R1: "a plan that uses none of the new marks"
ensures:
  E1: "a new build of it runs from start to complete with the test lifecycle on"
  E2: "a build created before the update, or with the switch off, follows the 0.50.1 rules to its end"
  E3: "the server lists the test lifecycle among its capabilities, and spec-flow, spec-ralplan and spec-ralph stop before a build when a plan uses a new mark and the server does not list it"
invariants:
  I1: "the switch is fixed when the run is created"
```

AC-11 The health audit can run on flags only, and its added value is recorded. Today it is on or off, and nothing records what it adds. **Moved to the second build on 2026-12-30.**
```contract
ac: AC-11
requires:
  R1: "a build with the health audit on"
ensures:
  E1: "the setting takes three values: every wave (the default), only when a measurement flags, and off"
  E2: "the report lists per wave what the paid lane found that the free script had not flagged, and says none when there was nothing"
invariants:
  I1: "with flags only, the free script still runs after every wave that landed something"
```

AC-12 Enrolled builds export the new records. Today the experiment export has none of them. **Moved to the second build on 2026-12-30.**
```contract
ac: AC-12
requires:
  R1: "a build enrolled in an experiment"
ensures:
  E1: "the export holds each test decision with its reason, the test and code line counts and the check times by stage"
invariants:
  I1: "a build that is not enrolled behaves the same and writes no experiment record"
```

## Stakes
- Never acceptable: a false pass. A build closes as complete although a required test was dropped, weakened or never ran, or a result is credited to code or an environment it did not run on.
- Routine scale and workflow: one operator, several builds a day on one machine, 5 to 11 waves and 12 to 46 lane tries per build, up to about 40 checks per merge; other builds run at the same time.
- Acceptable to ship and fix later: extra tests that stay, a check that runs again although it could have been reused, a missing or wrong measurement, a removal list that is too short, wording.

## Non-goals
- Removing or changing any existing test of this repository, except one that asserts text or behaviour this build changes. That is phase 5.
- The checks of fixed gate findings (D14).
- Choosing tests by what a change can reach, grouping merge checks, container reuse, reuse of a passed check in a retry or across commits, predictive selection.
- Any removal decided by mutation results, pass history, coverage or a line ratio.
- Time limits per stage. Times are recorded, not enforced.
- Starting experiments or touching Paper 1's registered design.
- More tests than needed for this build itself: the plan's pins, their wrong answers, and no more. No test about another test and none that pins wording.

## Open items
- Reviews must answer the ten questions in `test-lifecycle.evidence/04-design.md` section 8.
- After the merge that lands a fix, nothing guards that exact case unless a kept test covers it. The operator accepted this. The fixing lane may keep a test under D3. The 0.50.0 rule that a reviewer's test stays when it alone covers a pin is replaced by AC-5 I3 with AC-9 E1: the pin itself then still needs a kept test.
- Settled in the plan: the guard refresh (receipt R-1).

## Changes after approval
Made on 2026-12-30, after the build had closed. The operator's words for the cut: "cut scope after step 4, second build for the rest". For the release: "Merge, new rules off by default". For these edits: "Approve all three".
- Goal, the phase paragraph and D2: the first build delivers AC-1, AC-2, AC-5 and AC-7. AC-3, AC-4, AC-6, AC-9, AC-10, AC-11 and AC-12 move to the second build, and so do D3 to D6 and the setting of D8. The moved criteria stay here with their numbers and are marked.
- AC-5 covers reviewers' tests only.
- D15: the switch is off by default.
- AC-10: the closing wave already tests three parts of it: a small build with the switch on closes as `complete`, builds without the switch follow the old rules, and so does a run that an older version created. The refusal of a plan with a new mark (E3) is not built.
- The second build starts by fixing the two known false passes, KI-32 and KI-36.

Made during the plan review on 2026-12-29. The operator confirmed D3, D4, D5, D8 and the first AC-9 line below on that day ("Confirm all five").
- D9, D2 and AC-8: reuse in a retry of the same merge is left out, by the operator's answer "Leave it out". AC-8 is gone; the other criteria keep their numbers. AC-12 E1 no longer names reused runs.
- Goal: the sentence that builds spend most of their check time on repeats was wrong. Merges take 61% of it, mostly on changed code. Repeats on identical code are about 26%.
- Title and Goal: they no longer promise reuse, as D2 and D9 say.
- D3, D4, the Goal and AC-6 with E2, E3 and I2: a test without a reason is only shown to the operator. No rule marks it for removal; the operator and the audit decide, as in 0.50.1. This is the operator's answer "Show only, then one round" of 2026-12-29. It replaces the removal list of the first version and two changes to it: the hold for pins whose check does not name its tests, and the hold for every test that caught something ("Simplify, then one round"). One refusal came back on the same day ("Refuse such a removal"): neither the audit nor the operator can remove a test through the tool from a file that a step with a pin not shown by name added or changed, because it may be that pin's only test.
- AC-6 E4: it now names the reviewer's decisions. The operator's own choice to keep a test that is shown without a reason is not stored (known issue KI-13). This is the operator's answer "Clarify the spec" of 2026-12-29.
- D5: a pin that is proven once needs a wrong answer.
- AC-9: a pin whose criterion is checked only by a type check or a build still needs a test (kept, existing or proven once) before the build can close.
- AC-9 E1, E2, I1 and A-2: a pin whose check runs tests with a command that does not name them (`uv run pytest`, PHP tests behind a wrapper script, Playwright, cargo and others) keeps the 0.50.1 rules. The report lists it as not shown by name. This is the operator's answer "Fall back per pin" of 2026-12-29; without it, about a third of recent plans could not be built.
- AC-5 E1 has one gap: an executor that switches the git hooks off can leave a commit with a temporary test on its own lane branch until the end of its try, or the start of the next one. The integration branch never holds it. Known issue KI-1.

## Ambiguity
Score 2%, threshold 10% (source: default). Weight changes: none. The first printed score (63%) was a sum error; the right value was 69%.

## Challenge mode
None run as a separate round. The research file argues against the brief's own proposals, and rounds 1 and 2 decided on that basis.
