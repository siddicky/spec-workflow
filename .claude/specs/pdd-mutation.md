# Small wrong changes that something must catch: mutation of guard models and of a step's code
> Status: APPROVED by user on 2026-12-24

## Goal

A test or a guard that passes is worth something only when it fails on wrong code or a wrong model. Spec A checks this with one hand-written wrong answer per pin. This spec does it with many small changes made by fixed rules, as githubnext/pdd-kit does (MIT, read at `d7d96c71`):

1. **Guard models.** The tool changes a guard's model in one place at a time, such as `<` to `<=` or a dropped condition. Each changed model must be caught by the logs of the real code (Spec B) or by the guard's own check, or be shown to be the same as the original.
2. **Pins.** In a build, the tool changes the production code a step added, one place at a time. Each changed version must make one of the step's tests fail.

A timeout is never a catch. This is Spec C of the pdd-kit work. It is built after Spec A (`pdd-guards`) and Spec B (`pdd-trace-replay`).

## Project state
- Work: existing. Changes to the plugin that ships today, on branch `feat/pdd-guards`, after the builds of Specs A and B.
- What exists that the change must fit (paths under `plugins/spec-workflow/` unless they start with `.claude/`):
  - Spec A's twins: one edit is applied in a throwaway worktree beside the lane's, the criterion's check runs without and with it, and results are read from the runner's own report by test name (Node, and JUnit for vitest, encore, phpunit, pest, artisan and pytest). verified: `.claude/specs/pdd-guards.plan.md`, step 7.
  - The attester answers one line per twin, and a FIXED verdict does not close a task while one is unanswered or wrong. verified: the same plan, step 10. The attester defaults to the other executor vendor. verified: review-tracker/server/impl.mjs:8673.
  - Spec B's replay: a driver runs the real code, each logged step names the model action and its inputs, and the checker says whether the model allows the log. Results live in `<slug>.conformance/<KI>/`. A driver also logs steps the code refused. verified: `.claude/specs/pdd-trace-replay.md`, D5, D8, AC-1, AC-14.
  - The guard's own check: `Normal.cfg` must hold, the witness must be reachable, and `Broken.cfg` must be violated. verified: skills/spec-guard/scripts/tlc-check.sh:640-790.
  - Checker runs side by side can fail to load their modules (KI-7 of `pdd-guards`).
  - KI-69 has its own harness with six hand-written changes to the recorder. verified: skills/spec-guard/scripts/conformance/mutants.mjs.
- Limits:
  - Specs A and B land first. Every cited line is checked again in the plan.
  - `~/Projects/spec-workflow` and the stage 6 worktree and clone are not touched. Nothing is pushed. No file in stack_united is changed.
  - No new dependency. The rules adapted from pdd-kit keep its MIT notice.
  - Tests are lean: one per behaviour, each file under 2 minutes. The full suite is never run.

## Fact base
- Codebase: `skills/spec-guard/`, the tracker's lane runner and attester (`review-tracker/bin/lane-iter.mjs`, `server/impl.mjs`), and the guards KI-2, KI-14 and KI-20 of `monotonic-gate-convergence`.
- Research (verified):
  - pdd-kit's rules: swap a comparison, an arithmetic or a logical operator, flip a boolean, drop a negation, move a number by one, and in TLA+ drop a condition. Comments and strings are never changed, and the same text gives the same changes with the same ids. verified: `packages/core/src/workflows/lib/mutants.ts:1-6, :756-835`.
  - Its bars: every judged change that is not equivalent is caught, at least 20 judged for a model or code, at most 20% claimed equivalent, each confirmed by a reviewer on another model family, at most 10% timeouts. An answer of "unsure", or one without evidence, counts as a survivor. verified: `packages/core/docs/spec-quality.md:68-75, :208`.
  - pdd-kit counts a timeout as caught, and warns that a busy machine makes a spec look stronger than it is. verified: `spec-quality.md:190`. This spec does not.
  - Trial on this machine on 2026-12-24 with the TLA+ rules on KI-14 and KI-20 (KI-20 with today's constant): 278 changes, of which 166 could not be read or evaluated. Of the other 112, the guard's own check caught 48. 42 were really different and it did not notice them (9 only allow more, 33 hide something). For 20 the comparison saw no difference, about 9 of them edits that change nothing. That is an upper bound for the equivalent ones: the trial compared only the normal configuration and left out the variable the witness reads. 2 never finished. Files: `.claude/specs/pdd-mutation.evidence/`.
  - In the first version of that trial the inputs of a step were not visible, and 28 changes looked the same instead of 20. In a second version the comparison run itself failed, and all changes looked the same.
- Research (unverified):
  - A full run on KI-2 (450,324 states) takes under an hour.
- User: rounds 1 to 5 below, answered by the parent orchestrator for Sid, and the brief: every non-equivalent change caught, each equivalent one confirmed by another model family, a timeout never a catch.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Mutating a pin means changing the production code its step added or changed, and running the step's checks. | 1 | Operator's answer. |
| D2 | A changed model is caught by the logs of the real code or by the guard's own check. Spec B's drivers also log steps the code refused, so a model that allows too much is caught too. A guard without a driver gets no mutation result. | 1 | Operator's answer. In the trial the guard's own check missed 42 of 90 really different models. |
| D3 | One spec and one build. The shared rules and the guard part come first, then the pin part. | 1 | Operator's answer. |
| D4 | A survivor in a build fails the iteration. The next executor adds a test that catches it, or claims it is equivalent with a reason. The attester, another model family than the executor, confirms or rejects each claim. | 2 | Operator's answer. |
| D5 | The changes come from fixed rules adapted from pdd-kit, for JavaScript, TypeScript, PHP, Python and TLA+. | 2 | Operator's answer. |
| D6 | In a build, up to 20 judged changes per step and iteration, always picked the same way, with at least one of each kind, within 10 minutes. What was not run is listed as not run. | 2 | Operator's answer. |
| D7 | A change that times out is run once more alone with twice the time. If it times out again it is listed as `timed out, not caught`. More than 2, or more than 10% of the judged changes if that is more, fail the iteration. A test that ends a hang with its own time limit and is reported as failed is a catch. | 3, small steps added here | Operator's answer. Some changes can only hang, and in a small step one of them is already over 10%. |
| D8 | For guard models, the checker's comparison decides what is equivalent, with no reviewer. | 3 | Operator's answer, as an exception to the brief's rule: the comparison is exact within the bounds, a reviewer is not. |
| D9 | Because of D8 the comparison is exact: under every configuration the guard's check runs, the two models can take the same actions with the same inputs and the same values of every variable that a rule, the witness or the driver's view reads, in every order reachable within the bounds. A comparison that failed, was cut short or was not possible makes the change a survivor. A change to a rule is never equivalent. | 3, as a consequence of D8 | The trial gave a wrong "same" twice. |
| D10 | A guard keeps its result and gets a label: mutation complete, open, or not run. | 3 | Operator's answer. |
| D11 | On for every new build, and the operator can turn it off for a build. Open builds keep their rules. | 4 | Operator's answer. |
| D12 | A guard run makes every change the rules give. It is run by hand after a recording and has no total time limit. | 4 | Operator's answer. |
| D13 | At most 20% of a step's judged changes (4 of 20) may be claimed equivalent. | 2, detail set here | pdd-kit's bar. Without one, claiming is cheaper than testing. |
| D14 | Stakes as in Specs A and B. | 4 | Operator's answer. |
| D15 | A changed model that nothing catches and that is not the same is a leftover. After the operator's Go, Codex gets a guard's leftovers in one paid call and must confirm with evidence that the change cannot affect what the guard claims for the real code. `Not sure` or no evidence leaves it open. Confirmed ones are counted on their own as `harmless, reviewed`. | 5 | Operator's answer, and the brief's rule for what the checker cannot settle. |
| D16 | A change that gives a model the checker cannot read or evaluate does not stop `complete`. Its number is always shown, a crash or a lack of memory never counts as this, and at least one change must be caught. AC-10.E3 was reworded for it after the approval. | 2026-12-25, plan review | Operator's answer: "Allow, always show count (Recommended)". It is like code that does not compile: 100 of KI-20's 171 changes are of this kind. |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Leave it at Spec A's one wrong answer per pin | No extra time, but finds only the mistakes the plan's author thought of | Rejected | 1 |
| More wrong answers per pin, written by a model | Closer to the plan's words, costs money, and differs from run to run | Rejected | 1, 2 |
| Change the value a pin promises | Cheap, but shows only that the test reads the value | Rejected | 1 |
| The guard's own check alone | Works without a driver, but missed 42 of 90 in the trial | Rejected | 1 |
| A model that only allows more counts as harmless | Logically sound for a rule that still holds, but an exception to the brief | Rejected | 1 |
| Two specs, models and pins | Smaller builds, but two plan reviews of the shared rules | Rejected | 1 |
| Mutation at the wave gate, or as a report only | Fewer runs, but a weak test is found late or stops nothing | Rejected | 2 |
| StrykerJS, Infection and mutmut | More kinds of change, but a tool to install per language and repo, and none for TLA+ | Rejected | 2 |
| A paid reviewer for every equivalent model | The brief's rule, but it adds a call to a question the checker answers exactly. A reviewer is used only for what the checker cannot settle | Rejected | 3, 5 |
| No `guarded` with a survivor | Strict, but a weak driver would take `guarded` from a rule that holds | Rejected | 3 |

## Unconfirmed assumptions
- The logs, the guard's own check and the review of leftovers settle every change to KI-14 and KI-20. The trial shows that 42 changes need the logs, and those logs do not exist yet. If some stay open, the build stops and asks the operator. The model, the rules and the drivers are never weakened to get `complete`.
- The exact comparison works for KI-2's 450,324 states on this Mac. If not, its undecided changes stay survivors and its result stays open.

## Assumptions
None

## Acceptance criteria

**AC-1. Fixed rules make the changes.** For a JavaScript, TypeScript, PHP, Python or TLA+ file and a set of lines, the tool lists every single-place change its rules give. Fails today: no such tool exists.
```contract
ac: AC-1
ensures:
  E1: "each rule kind (comparison, arithmetic, logical operator, boolean, negation, number, and in TLA+ a dropped condition) gives its change in each language that has it"
  E2: "nothing inside a comment, a string, a template text or a regular expression is changed"
  E3: "the same text and lines give the same changes with the same ids, in the same order"
  E4: "an edit that cannot change a TLA+ model is not made: the first bullet of a list, and the action that changes nothing"
```

**AC-2. A changed version counts as caught only when a test fails because of it.** Fails today: there is no mutation.
```contract
ac: AC-2
requires:
  R1: "a lane whose checks and twins passed, and a check whose report names its tests"
ensures:
  E1: "a change is caught when a test that passed on the unchanged code fails with it, read from the runner's report"
  E2: "a change that times out, stops the runner, keeps the code from loading, or runs no test is not caught, and the result says which"
  E3: "the unchanged code passes the checks before the first change and after the last one, else no change of that iteration counts as caught"
```

**AC-3. A step gets a bounded, repeatable selection.** Fails today: there is no mutation.
```contract
ac: AC-3
ensures:
  E1: "only production lines that the task added or changed since the lane's base are changed, never a test, a check script, a configuration file, the spec or the plan"
  E2: "at most 20 judged changes are run, with at least one of each kind that has a place, and the same code gives the same selection"
  E3: "a change that does not load is replaced by the next one and does not count toward the 20"
  E4: "no new change starts after 10 minutes, and every change not run is counted as not run"
```

**AC-4. A survivor sends the step back.** Fails today: a test that notices nothing passes.
```contract
ac: AC-4
ensures:
  E1: "an iteration with a survivor that nobody claimed as equivalent is recorded as failed"
  E2: "the next executor's instructions show each survivor with its file, line, old and new text, and say to add a test that catches it or to claim it as equivalent with a reason"
  E3: "an iteration in which more than 2 changes, or more than 10 percent of the judged ones if that is more, timed out twice is recorded as failed, and the reason says so"
invariants:
  I1: "changes that were not run, did not load or timed out within the limit do not fail an iteration and are never shown as caught"
```

**AC-5. An equivalent change is confirmed by another model family.** Fails today: there are no claims.
```contract
ac: AC-5
ensures:
  E1: "the attester's instructions show each claim with the change and the reason, and ask for one answer per claim: equivalent with evidence, or an input that tells the two apart"
  E2: "a FIXED verdict does not close the task while a claim is rejected, unsure, without evidence or unanswered"
  E3: "a claim is refused before the attester when the attester's model family is the executor's, or when more than 20 percent of the judged changes are claimed"
  E4: "a confirmed claim counts again in a later iteration only while the file and the change are the same"
```

**AC-6. Mutation never touches the lane's work.** Fails today: there is no mutation.
```contract
ac: AC-6
ensures:
  E1: "after mutation ran, also when a check crashed or the runner was stopped, the lane's branch, commits and working files are as before, and no extra worktree is left"
  E2: "no changed version is part of a lane's commits or of the integration branch"
invariants:
  I1: "no run on changed code counts as a result of the lane's own checks or twins"
```

**AC-7. The build shows what mutation did, and can do without it.** Fails today: the report has no such line.
```contract
ac: AC-7
ensures:
  E1: "the build report gives for each step how many changes were caught, confirmed equivalent, timed out, did not load and were not run, on which commit, or why none ran"
  E2: "with mutation turned off at the start of a build no change is run, and the report says mutation: off"
  E3: "a build that was open before the update runs no mutation and closes as before"
invariants:
  I1: "a step with a timed-out or not-run change is never described as all caught"
```

**AC-8. Every changed guard model is judged.** One command takes a guard with an agreeing replay, makes every change the rules give to its model and its rule definitions, one at a time, and judges each. Fails today: no such command exists.
```contract
ac: AC-8
requires:
  R1: "a guard whose current replay agrees; any other guard is refused"
ensures:
  E1: "a change is caught when the changed model rejects a log of the real code, violates the rule under Normal.cfg, no longer reaches the witness, or no longer violates the rule under a broken configuration"
  E2: "a change that cannot be read or evaluated is listed as not judged, and a run that timed out or ended in a tool error is never a catch"
  E3: "the unchanged model gives its known results before the first change and after the last one, else the run has no result"
invariants:
  I1: "the guard's own files are not changed, and changes judged side by side cannot disturb each other"
```

**AC-9. A changed model is settled as the same or harmless only on evidence.** Fails today: there is no comparison.
```contract
ac: AC-9
ensures:
  E1: "a change is equivalent only when both models, under Normal.cfg and under every broken configuration, have the same possible starts and the same possible next steps, by action, inputs and the values of every variable a rule, the witness or the view reads, after every same sequence of steps"
  E2: "a comparison that fails, is cut short, covers no step, or is run on a change to a rule or the witness never gives equivalent"
  E3: "the original compared with itself is the same, and compared with a copy that has one step removed is different, before any change is judged"
  E4: "a change that is neither caught nor equivalent is open until a reviewer of another model family than the guard's author confirms with evidence that it cannot affect what the guard claims for the real code; any other answer leaves it open"
  E5: "the reviewer is called only after the operator's Go, once per guard and run"
```

**AC-10. A guard shows how its mutation went.** Fails today: no such line.
```contract
ac: AC-10
ensures:
  E1: "each run adds a result with every change and its outcome, tied to the digests of the model folder, the driver, the view and the logs' covered code"
  E2: "the guard's section after its next recording and the build report show one of: complete with the numbers of caught, equivalent and harmless-reviewed changes, open with the number of survivors and timeouts, or not run"
  E3: "complete is shown only when every change that gives a model the checker can read and evaluate was caught, equivalent or confirmed harmless, at least one change was caught, and the tied files are unchanged; the changes it cannot read or evaluate are always shown with their number, and a crash or a lack of memory never makes a change one of them"
invariants:
  I1: "a guard's pass, failure or Status does not change because of a mutation result"
```

**AC-11. KI-14 and KI-20 are complete.** Fails today: neither was mutated, and in the trial 42 changed models went unnoticed.
```contract
ac: AC-11
ensures:
  E1: "the mutation runs of KI-14 and KI-20 on the build's code end as complete"
```

**AC-12. The instructions cover mutation.** Fails today: neither the guard files nor the build's instructions mention it.
```contract
ac: AC-12
ensures:
  E1: "the guard instructions give the command, say what complete, open and not run mean, and say never to weaken a rule or remove a driver's step to get complete"
  E2: "the build instructions say what a survivor is, how to claim one as equivalent, how to turn mutation off, and what it costs in time"
  E3: "pdd-kit's MIT notice stands beside the adapted rules"
```

## Stakes
- Never acceptable: a change shown as caught that no failing test, rejected log or failed guard check caught (a timeout, a tool error or code that does not load never counts); a change called equivalent without the confirmation of AC-5 or AC-9; changed code or a changed model left in a lane, a commit or a guard; an open build broken by the update; and the defaults (money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone).
- Routine scale and workflow: one operator, a few builds a week, 5 to 20 pins a build; up to 10 more minutes per iteration whose checks pass; a handful of guards, mutated by hand after a recording.
- Acceptable to ship and fix later: a harmless change shown as a survivor; slow runs; a kind of change the rules do not make; an unclear reason; a repo whose runner has no report with test names, where mutation does not run.

## Non-goals
- Mutating KI-69 or the stack_united guards. They show `not run`.
- Go, Rust, Encore SQL or other files the rules do not cover.
- Mutation for criteria that several steps deliver, and at the wave merge.
- Combining several changes in one version.
- Changing the witness definition or the configurations of a guard.
- Making a guard's mutation result a condition of shipping.

## Open items
- After the build, by hand: the full run on KI-2, which also measures the under-an-hour estimate.
- The plan checks every cited line again after stage 6 and Specs A and B have landed.

## Ambiguity
Score 3%, threshold 10% (source: default). Assumed: names and labels. Rounds: 76%, 47%, 15%, 3%, 3%. Weight changes: none.

## Challenge mode
None. The trial on two real guards took its place: it showed that the guard's own check is not enough, and that the comparison can wrongly say "the same".
