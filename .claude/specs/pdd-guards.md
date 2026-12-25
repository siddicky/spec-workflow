# Checks that must fail: wrong-answer twins, stricter guards, honest report labels
> Status: APPROVED by user on 2026-12-24

## Goal

A check that passes should mean something. Five changes, taken from a comparison with githubnext/pdd-kit (MIT, read at `d7d96c71`):

1. Every pin names a wrong answer, and the build shows that the criterion's check rejects it.
2. A guard model whose search was cut short, narrowed or stopped early is never recorded as a pass, and its bounds cannot shrink without approval.
3. The attester and the gate reviewers get a list of known ways to pass falsely, each with a command that finds it.
4. Guard results reach the closed build's report.
5. The report labels what each kind of evidence is worth, without claiming a proof.

Trace replay for every guard model and mutation of models and pins are separate later specs.

## Project state
- Work: existing. Changes to the plugin that ships today (plugin 0.44.0, tracker 1.44.0), on branch `feat/pdd-guards`, from `feat/rattle-s6` at `38a8dabe`.
- What exists that the change must fit (paths under `plugins/spec-workflow/`):
  - Pins: `parsePins` reads `- P-<ac>.<n> <behaviour>`; an indented line continues the pin, and a `Covers:` line shows how a sub-line is read. verified: review-tracker/server/impl.mjs:1000-1074.
  - Plan review: the verify lens fills a table with "a plausible WRONG implementation that would still pass it". Nothing runs it. verified: review-tracker/server/prompts.mjs:97-103.
  - Lane checks: `lane-iter.mjs` runs each check on the committed head after the executor and writes the rows to `result.json`. A row that ran no test is marked `non_run` and does not pass. verified: review-tracker/bin/lane-iter.mjs:1770-1790. `checkPassed` decides a row. verified: review-tracker/bin/check-delta.mjs:1761-1762.
  - Attester brief: a "Test integrity" section and one `FLAG` answer per flag. verified: review-tracker/server/impl.mjs:8785-8809. Gate and pull request lenses share `TEST_INTEGRITY`. verified: review-tracker/server/prompts.mjs:136-144.
  - Guard runner: prints `holds`, `VIOLATED` or `NOT CHECKED (<reason>)`; the recorder stores these as `pass`, `failed` and `blocked`. Its refusals before any TLC run are in `pin_refusal`, its reading of TLC's output in `classify`. verified: skills/spec-guard/scripts/tlc-check.sh:547, :696.
  - Property approval: the token covers `Property.md` and the rule definitions, not the constants of `Normal.cfg`. verified: skills/spec-guard/scripts/guard-record.mjs:2110-2116. Each attempt's `result.json` already keeps its `bounds`. verified: guard-record.mjs:273-280 and the KI-2 attempt of `monotonic-gate-convergence`.
  - Report: `evidenceByClass` always prints `none (spec-guard evidence is not part of the build report)` under "Checked within bounded models". verified: review-tracker/server/evidence-report.mjs:11, :86. `writeReport` runs at close, and spec-guard only accepts a build already closed `complete`. verified: review-tracker/server/impl.mjs:12659, guard-record.mjs:124.
- Limits:
  - Stage 6 (`feat/rattle-s6`) edits `impl.mjs`, `review-tracker.mjs`, `gate-model.mjs`, `reference-oracle.mjs` and `check-delta.mjs` and releases first. This work rebases onto it. The plan names no version number.
  - `~/Projects/spec-workflow` and the stage 6 worktree and build clone are not touched. Nothing is pushed.
  - The recorder's result words, Statuses and past evidence stay valid.
  - `guard-record.mjs` is covered by the KI-69 guard, and its conformance report is bound to the file's sha256. A change to it needs the conformance run redone.
  - Tests are lean: one per behaviour, in-process where possible, each file under 2 minutes. The full suite is never run.
  - No new dependency, except one XML parser with no dependencies of its own (`@xmldom/xmldom`, MIT), vendored in `server/node_modules` like the others, to read JUnit reports. Changed after approval; approved by the user on 2026-12-24 ("Allow this one parser").

## Fact base
- Codebase: `plugins/spec-workflow/`: the tracker (`review-tracker/`), `skills/spec-guard/`, `skills/spec-ralplan/`, `skills/spec-ralph/`.
- Research (verified):
  - pdd-kit has a refuted twin per concrete example: "The verifier must reject its wrong answer for the same call", and "each false twin must be rejected for the intended reason". verified: pdd-plan/SKILL.md:157, :210.
  - pdd-kit gives `PASS` only for a completed search with zero states left on the queue and at least one check, and says not to shrink a constant, add a constraint, an `ASSUME` or fairness, or drop a property to make TLC pass. verified: tla/SKILL.md, introduction.
  - pdd-kit's catalogue pairs each cheat with a way to detect it, and compares with the plan's accepted commit, "never with the worktree's copy". verified: tla/references/attacking.md and tla/SKILL.md, Attack step 8.
  - Reproduced on 2026-12-24 with the pinned TLC on this machine: six broken models get `holds` from today's runner. The routes are a `CONSTRAINT`, a `VIEW`, an `ASSUME`, `TLCSet("exit", TRUE)` in a constraint, the same call inside the rule, and `CHECK_DEADLOCK FALSE`. The two early exits leave 1 state on the queue; the other four leave 0. Models and TLC output: `.claude/specs/pdd-guards.evidence/`.
  - The runs that must find a violation (witness and broken configurations) stop with states on the queue by design.
  - Simulation and depth bounds cannot reach the runner: its TLC arguments are fixed, and a `TLC_CMD` run is never credited. verified: tlc-check.sh:209-218.
  - No guard found on this machine (4 in this repo, 16 in stack_united) uses any of the refused constructs.
- Research (corrections to the request):
  - The third verdict exists already, as `NOT CHECKED`; what is missing is its reach.
  - The labels Proven / Tested / Trusted / Not applicable are the operator's wording, not pdd-kit's. pdd-kit tags `@proved`, `@checked` (a model checker) and `@passed`. verified: create-plan-artifact/references/sections.md:172-196.
  - A "canary that must fail" is not a pdd-kit catalogue entry. Here the twin is the canary.
- Research (unverified): None
- User: rounds 1 to 3 below, answered by the parent orchestrator for Sid.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | A pin's wrong answer is written in the plan and run in the build: the lane hands over a patch that makes the code give that answer, the tracker applies it, and the criterion's check must fail. The attester confirms the patch gives the plan's wrong answer. | 1 | Operator's answer. No code exists when the plan is written. |
| D2 | The guard holes are closed inside `NOT CHECKED`. No renaming, no split of `blocked`. | 1 | Operator's answer. |
| D3 | Labels: Tested, Checked within bounds, Trusted, Not applicable, Not established. "Proven" is not used. | 1 | Operator's answer: nothing here earns it. |
| D4 | A pin may say `no twin: <reason>`, approved with the plan. Twins run in the lane, for criteria one step delivers. A pin of a several-step criterion still names its wrong answer; the gate reviewer judges it by reading, and the report lists it as not run. | 2 | Operator's answer. |
| D5 | A recording whose constants differ from the last approved ones is blocked until approved. The KI-69 conformance run is redone in this build. | 2 | Operator's answer. |
| D6 | After a guard recording, the guard stage rewrites only the bounded-models section of the closed build's report. A pass is listed as checked only when it was checked on that build's final commit. | 2 | Operator's answer. |
| D7 | New plans only. A plan approved without wrong answers still builds, and its pins are listed as having no twin. Open builds keep the rules they started with. | 3 | Operator's answer. |
| D8 | One spec and one build. The twins are their own steps, and the other changes do not wait for them. | 3 | Operator's answer. |
| D9 | Never acceptable: a false pass, an open build broken by the update, a lane's work lost or altered by a twin. Too strict ships as a known issue. | 3 | Operator's answer. |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Wrong answers in the plan text only | Small, but nothing is executed: a weak test still passes when a reviewer misjudges it | Rejected | 1 |
| Twins run only at the wave gate | Fewer runs, but a weak test is found a wave later and costs a new task | Rejected | 1 |
| Twins at the wave merge as well | Covers several-step criteria, but adds a second place that stores, applies and reverts patches, and slows every merge | Rejected for now | 2 |
| pdd-kit's four verdict words | Same strictness, but rewrites the recorder, its Statuses and past evidence | Rejected | 1 |
| Forbid shrinking bounds in the instructions only | Leaves the recorder untouched, but nothing enforces it | Rejected | 2 |
| Read existing guards when a build closes | They come from earlier builds, so most would be out of date | Rejected | 2 |
| Split the twins into their own spec | Smaller builds, but two plan reviews for changes that share the same prompts | Rejected | 3 |

## Unconfirmed assumptions
- The content of the cheat list (AC-9) is drafted here and confirmed only by this approval.

## Assumptions
None

## Acceptance criteria

**AC-1. Every pin of a new plan names a wrong answer.** Under each pin the plan has a line `Wrong answer: <what a wrong implementation would give for the same case>`, or `no twin: <reason>`. The planning check (`contract-check.mjs`) fails while a pin has neither, and names the pin. Fails today: such lines are read as more pin text.
```contract
ac: AC-1
requires:
  R1: "a plan with a Pins section"
ensures:
  E1: "each pin's wrong answer, or its no-twin reason, is read as its own field and is not part of the pin's behaviour text"
  E2: "contract-check exits non-zero and names each pin that has neither line, an empty one, or both"
invariants:
  I1: "a plan already approved without these lines still starts a build"
```

**AC-2. The plan review judges the wrong answers.** The plan reviewer's instructions ask, for each pin, whether its wrong answer is one a plausible implementation could give and whether the criterion's check would reject it, and whether each `no twin` reason holds. Fails today: the reviewer invents the wrong implementation.
```contract
ac: AC-2
ensures:
  E1: "the plan-review verify instructions ask for a verdict on every pin's stated wrong answer and on every no-twin reason"
  E2: "a no-twin reason that does not hold is reported as a must-fix finding"
```

**AC-3. The build runs each twin, and the check must reject it.** For a criterion one step delivers, the executor is told each pin's wrong answer and hands over one patch per pin. Once the lane's checks pass, the tracker applies each patch alone and runs that criterion's check again. The twin is rejected when the check runs its tests and at least one test fails that passed without the patch. A twin the check accepts fails the iteration, and the next executor is told which pin's test is too weak. Fails today: nothing runs a wrong answer.
```contract
ac: AC-3
requires:
  R1: "a build whose plan names wrong answers, and a lane whose checks all pass"
ensures:
  E1: "the executor's instructions list each pin of the step with its wrong answer and say where to put the patch"
  E2: "each patch is applied alone to the lane's committed head and the criterion's check is run on the result"
  E3: "a twin is recorded as rejected only when a test that passed without the patch fails with it"
  E4: "a twin the check accepts fails the iteration, and the next iteration's instructions name the pin"
```

**AC-4. A twin that proves nothing never counts as rejected.** Fails today: there are no twins.
```contract
ac: AC-4
ensures:
  E1: "a twin is not rejected, and the iteration fails with a reason naming the pin, when its patch is missing, empty or does not apply"
  E2: "the same holds when the patch changes a test file, a check script, the spec or the plan"
  E3: "the same holds when the check with the patch runs no test, times out, or fails without any test failing (a syntax, import or build error)"
```

**AC-5. A twin never touches the lane's work.** Fails today: there are no twins.
```contract
ac: AC-5
ensures:
  E1: "after the twins ran, the lane's branch, committed head and working files are the same as before, also when the check crashes or is killed by a timeout"
  E2: "no twin patch is part of a lane's commits or of the integration branch"
invariants:
  I1: "no result of a run with a patch applied is counted as a result of the lane's own checks"
```

**AC-6. The attester confirms each twin.** The attester is shown each pin, its wrong answer, the patch and the failing test, and answers one line per twin: it gives the plan's wrong answer, or it does not. Fails today: no such question.
```contract
ac: AC-6
ensures:
  E1: "the attester's instructions show each twin with the plan's wrong answer, its patch and the test that failed"
  E2: "a FIXED verdict does not close the task while a twin is answered as not the plan's wrong answer, or is left unanswered"
```

**AC-7. The report says what happened to each pin's twin.** Fails today: no such lines.
```contract
ac: AC-7
ensures:
  E1: "the build report lists every pin as rejected (with the commit it ran on), not run, no twin (with the reason), or no wrong answer in the plan"
  E2: "a pin of a criterion several steps deliver is listed as not run, and the gate reviewer's instructions show its wrong answer and ask for the test that would reject it"
invariants:
  I1: "a twin that did not run is never listed as rejected"
```

**AC-8. Old plans and open builds keep working.** This one passes today and must keep passing.
```contract
ac: AC-8
ensures:
  E1: "a build of a plan without wrong answers asks for no twin and can close complete"
  E2: "a build that was open before the update runs no twins, even when its plan has such lines"
```

**AC-9. Reviewers get the cheat list.** The attester and the wave-gate reviewers get one shared list. Each entry says how a check can pass falsely and gives a command that finds it, with the run's commits filled in. Entries: a check that runs no test; a skip or only marker added; an exit code swallowed in a check command or script; test configuration, setup or a check script changed; the spec, plan or a pinned value changed since the approved commit; the unit under test mocked by its own test; expected values or snapshots regenerated from the code; production code that detects a test run or returns a pinned value; a twin that fails for another reason than its wrong answer. Fails today: only part of this is listed, with no commands.
```contract
ac: AC-9
ensures:
  E1: "the attester's and the gate reviewers' instructions both contain every entry of the list, each with a detection command"
  E2: "commands that look for changes compare against the run's base commit, never the worktree's own copy"
  E3: "the instructions say that a finding from the list needs its command's output as evidence"
invariants:
  I1: "pull request reviews and plan reviews do not get the list"
```

**AC-10. A guard model with a narrowed or stopped search is not a pass.** The six models in `.claude/specs/pdd-guards.evidence/` get `NOT CHECKED` with a reason that names the construct. Fails today: all six print `holds`.
```contract
ac: AC-10
ensures:
  E1: "a configuration with CONSTRAINT, ACTION_CONSTRAINT, VIEW, SYMMETRY or CHECK_DEADLOCK FALSE is NOT CHECKED, and the reason names it"
  E2: "a model with an ASSUME, or one that can stop TLC early, is NOT CHECKED, and the reason names it"
  E3: "a normal run that found no violation is NOT CHECKED unless TLC reported 0 states left on the queue"
invariants:
  I1: "states left on the queue do not affect the witness run, a broken-configuration run or a violated rule"
  I2: "the example model of property-checks.md still holds, and its broken configuration is still violated"
```

**AC-11. Bounds cannot change without approval.** When the constants of `Normal.cfg` differ from those of the last approved recording, the attempt is blocked, the checker is not run, and the reason gives the old and new values and the approval token. Fails today: such a recording passes.
```contract
ac: AC-11
ensures:
  E1: "a recording with a changed, added or removed constant is blocked with a reason that shows the old and new values and the token"
  E2: "with that token the recording runs, and its bounds become the approved ones"
invariants:
  I1: "a recording with unchanged constants, rules and description needs no approval, also against evidence recorded before this change"
```

**AC-12. The recorder still conforms to its own guard model.** Fails today: the report is bound to the current file and does not match once the recorder changes.
```contract
ac: AC-12
ensures:
  E1: "the KI-69 conformance report covers the changed recorder: every trace and all 1332 transitions, 0 discrepancies, at the sha of the file that ships"
```

**AC-13. The guard instructions forbid passing by checking less.** `SKILL.md` and `property-checks.md` say that `NOT CHECKED` means unchecked and is never reported as a pass, list the refused constructs, and say never to shrink a constant, add a constraint, an `ASSUME` or fairness, or drop a rule to make a check pass: report the change needed instead. Fails today: neither file says so.
```contract
ac: AC-13
ensures:
  E1: "both files state the rule and list the refused constructs"
```

**AC-14. Guard results reach the build report.** After a recording against a closed build, the guard stage rewrites the "Checked within bounded models" section of that build's report from the recorded attempts. Fails today: the section always says `none`.
```contract
ac: AC-14
requires:
  R1: "a build closed complete, and at least one recorded guard attempt for its spec"
ensures:
  E1: "a latest attempt that is a credited pass on the build's final commit, or on a later commit that changes only files under .claude/specs/, is listed as checked with its rule, bounds and commit"
  E2: "a latest attempt that failed, was blocked or is stale, or a pass on any other commit, is listed with that word and is not listed as checked"
  E3: "running it twice gives the same report"
invariants:
  I1: "every other part of the report stays byte for byte the same, and a report without the section is refused and left alone"
```

**AC-15. The report labels its evidence.** Each section of "Evidence by class" carries one label: Tested (tracker-run checks), Checked within bounds (guard passes), Trusted (reviewer judgment, operator acceptance, unverified assumptions), Not applicable (outside verification scope), Not established. Fails today: no labels.
```contract
ac: AC-15
ensures:
  E1: "each of the seven sections shows its label, and the existing section titles stay"
  E2: "the word Proven does not appear as a label"
```

## Stakes
- Never acceptable: a check, twin, guard or report line shown as passed that was not; an open build broken by the update; a lane's work lost or altered by applying a twin; and the defaults (money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone).
- Routine scale and workflow: one operator, a few builds a week, mostly single-repo; 5 to 20 pins a build, up to about 5 a step; lanes run side by side in their own worktrees; a handful of guard recordings after a build.
- Acceptable to ship and fix later: a valid twin or guard model refused; a missing or unclear reason; a slower iteration; a report refresh that has to be run again by hand.

## Non-goals
- Trace replay for guard models (Spec B) and mutation of guard models and pins (Spec C).
- Proof backends (Lean, F*, Verus), pdd-kit's order-only step rules, its claim check.
- Temporal properties in guards: they stay refused.
- Twins at the wave merge, and twins for criteria several steps deliver.
- Redoing existing guards. The next recording of each one applies the new rules.

## Open items
- After the build, the KI-69 guard's coverage has to be resynced and recorded again on the merged commit. That is a guard-stage run by hand, not a build step.

## Ambiguity
Score 5%, threshold 10% (source: default). The cheat list content is the one Assumed entity. Weight changes: none.

## Challenge mode
Simplifier, round 3: whether to ship the guard and report changes first and the twins later. The operator kept one build.
