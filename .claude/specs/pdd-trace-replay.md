# Guard models compared with the real code, and rule changes that always need approval
> Status: APPROVED by user on 2026-12-24

## Goal

A guard that says "holds" checks a small model, not the code. If the code does something the model leaves out, "holds" is false and nothing shows it. Two changes, the first taken from githubnext/pdd-kit (MIT, read at `d7d96c71`):

1. **Trace replay.** The real code is run on many scenarios, each run is logged step by step, and the model checker says whether the guard's model allows that log. The three guards of this repo that were never compared with the code are connected. Every other guard says plainly that its model was not compared.
2. **Rule changes.** The rule of a guard cannot change between recordings without approval, also when the first recording failed (KI-8 of `pdd-guards`), and past changes without approval are listed.

This is Spec B of the pdd-kit work. Spec A (`pdd-guards`) is built first. Mutation of models and pins is Spec C.

## Project state
- Work: existing. Changes to the plugin that ships today, on branch `feat/pdd-guards`, after Spec A's build.
- What exists that the change must fit (paths under `plugins/spec-workflow/` unless they start with `.claude/`):
  - Guards: a model per known issue in `.claude/specs/<slug>.guards/<KI>/`, recorded attempts in `<slug>.guards.evidence/<KI>/`. `guard-maintain.mjs` enumerates both, so nothing new may be placed in them. verified: skills/spec-guard/scripts/guard-maintain.mjs:781-785.
  - One guard is compared with the code today: KI-69 of `guard-integrity`, by its own harness, in the direction model to code. 322 traces cover all 1,332 transitions. The harness steps the recorder through its file operations and does not fit other guards. Results: `.claude/specs/guard-integrity.conformance/KI-69/`. verified: skills/spec-guard/SKILL.md:91-100, `.claude/specs/model-conformance.md` D1.
  - The guard section has three evidence lines (model checker, counterexample replay, implementation verifier). None says whether the model was compared with the code. verified: skills/spec-guard/scripts/guard-record.mjs:433-440.
  - The guards file is written under a publication lock, and `renderSection`, `nextStatus` and the lock functions are covered by the KI-69 guard. verified: `.claude/specs/guard-integrity.guards/KI-69/Coverage.json`.
  - A counterexample replay already runs a declared command in a throwaway worktree of the bound commit, only on the operator's Go. verified: guard-record.mjs:1362-1424, SKILL.md "Modes".
  - Rule approval: the baseline is the latest approval, else the earliest pass. A failed attempt sets none. The check is skipped for a guard without `Coverage.json`. verified: guard-record.mjs:1862-1873, :2123-2143.
  - Spec A adds: approval for changed bounds, compared with the latest decided attempt; `guard-report.mjs`, which writes guard results into a closed build's report; exact-replacement edit files for wrong-answer twins. verified: `.claude/specs/pdd-guards.plan.md`, steps 2, 5 and 7.
- Limits:
  - Spec A and stage 6 land first. All line numbers in `impl.mjs` move, so the plan checks them again.
  - `guard-record.mjs` changes again, so the KI-69 conformance run is redone again.
  - `~/Projects/spec-workflow` and the stage 6 worktree and clone are not touched. Nothing is pushed. No file in stack_united is changed.
  - No new dependency. The checker is the pinned `tla2tools-1.7.4.jar` the guard runner already uses.
  - Tests are lean: one per behaviour, each file under 2 minutes. The full suite is never run.

## Fact base
- Codebase: `skills/spec-guard/`, `review-tracker/server/evidence-report.mjs`, and the four guards under `.claude/specs/`.
- Research (verified):
  - pdd-kit records runs of its real server and asks TLC whether the model can read and write the same in the same order. Each logged input is tied to the matching model action. A planned run without a verdict counts as an error, and a replay counts only when every case was judged. verified: `packages/core/src/mcp/McpRoots.model/crosscheck/` `TraceMcpRoots.tla`, `verdict.mjs`, `replay.mjs`. It asks for 100 or more traces. verified: `packages/core/docs/spec-quality.md:81`.
  - 20 guards were found on this machine: 4 in this repo and 16 in stack_united, built from 12 different models (4 and 8). Their recordings: the 16 have no `Coverage.json`.
  - A trial with the pinned TLC on the KI-20 model, with the action and the inputs of every step tied to the log: a log written by hand from reading today's code is rejected by the old model and accepted by the corrected one, and one run judged 400 logs in 0.6 s and accepted exactly the 200 good ones. A first version that tied only the observed state was too loose, because TLC was free to choose the inputs. Files: `.claude/specs/pdd-trace-replay.evidence/`.
  - KI-20's model is out of date: it says an unanswered FIXED is lowered only on a task with a review rule, and since 2026-12-15 the code lowers it on every flagged run. verified: review-tracker/server/impl.mjs, `if (stance === "FIXED" && unanswered.length && (task.review_rule || s.monotonic_gate === true))`; `.claude/specs/monotonic-gate-convergence.guards/KI-20/Normal.cfg`.
  - KI-14 has one covered place that moved, and KI-2's `Coverage.json` names a deleted test file. verified: `guard-maintain.mjs report` at `866d91ae`.
  - The gap of KI-8 has happened: stack_united `messages-v2-ppm` KI-11 failed on 2026-12-14 and passed the same day with a changed `NothingStranded` rule and description and no approval. The change may have been right. verified: the two `result.json` files.
  - Every recorded attempt on this machine has a hash per rule. The 16 of stack_united have only the older, shorter kind.
  - The container of Spec A's build recipe has no Java. verified: `.spec-ralph/environment.json` of the build clone, `8671d9b9`.
- Research (unverified): None
- User: rounds 1 to 4 below, answered by the parent orchestrator for Sid.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Direction: code to model. Real runs are logged and the checker judges the logs. | 1 | Operator's answer. A false "holds" comes from code behaviour the model leaves out. |
| D2 | Scope: the general tool, and the guards KI-2, KI-14 and KI-20 of `monotonic-gate-convergence`. The stack_united guards are connected later, in that repo's own work. | 1 | Operator's answer. |
| D3 | A guard without a replay keeps its result and is labelled `model not compared with the code`. A replay that disagreed is never a pass. | 1 | Operator's answer. |
| D4 | A guard supplies a driver (a script in the repo's own language that runs the real code and prints one JSON line per step) and a view (which model variables the observed fields are). The tool generates the trace check. The view includes every variable the rule reads. | 2 | Operator's answer. |
| D5 | Each line also names the model action it stands for and the inputs the driver used, and the checker accepts only that action with those inputs for that line. Steps the log does not show may be filled in by the checker, but count for nothing. | 2, made stricter after the trial | With the state alone, the checker may explain a run by other inputs than the real ones, and that is a false "agrees". |
| D6 | "Agrees" needs at least 100 different runs, every action of the model shown by a logged step, a verdict for every run, and two controls: a log with one changed value is rejected for each observed variable, and logs of the code with the guard removed are rejected. Runs differ when their inputs differ. | 2 | Operator's answer. KI-20 has fewer than 100 different state sequences, so runs are counted by input. |
| D7 | The models of KI-14 and KI-20 and the coverage list of KI-2 are brought up to date in this build. No rule and no description changes. KI-20's constant `DemoteUnanswered` goes from `"review_rule"` to `"always"`. The three guards are recorded again on the merged commit after the build, and the operator approves that constant then. | 2, 4 | Operator's answer. |
| D8 | The driver, the view, the guard-removing edit and the results live in `<slug>.conformance/<KI>/`, outside the model folder. A result is tied to the model, the driver, the view, the edit and the covered code files. | 3 | Operator's answer. Files in the model folder would change the model's digest. |
| D9 | Only the recorder writes the guards file. The section's line is a dated record of the commit the replay ran on; whether it still counts is decided when a recheck or the build report reads it. | 3 | A second writer would bypass the lock that KI-69 guards, and a written line cannot go stale by itself. |
| D10 | KI-69 keeps its own harness. Its result is shown the same way as a replay. | 3 | Operator's answer. |
| D11 | The baseline for a rule is the latest decided recording, pass or fail, for every guard, with or without `Coverage.json`. Past changes without approval are listed by a report that changes nothing. | 3 | Operator's answer. |
| D12 | The build of this spec has its own clone and its own recipe, with Java and the pinned checker file in the image. | 4 | Operator's answer: a merge that breaks a replay shows at that merge. |
| D13 | If a replay shows that the code breaks a rule, the build stops and asks the operator. The model is never changed to accept it. | 4, as a consequence of D7 | Otherwise updating the model would hide the defect the guard is for. |
| D14 | Stakes as in Spec A. | 3 | Operator's answer. |
| D15 | A driver also logs steps the code refused, and the replay disagrees when the model allows one. Added after approval; approved by the user on 2026-12-24 ("Move it into Spec B"). | Spec C, round 5 | Without them a model that allows too much is never noticed. |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Leave it: model checking only | No work, but KI-20 shows the cost: its model has described old code since 2026-12-15 | Rejected | 1 |
| Model to code for every guard, as KI-69 | Covers the whole model, but cannot show code behaviour the model leaves out, and needs step-by-step control of the code (about 3,000 lines for KI-69) | Rejected | 1 |
| Both directions | Strongest, at about twice the cost per guard | Rejected | 1 |
| All 12 models now | A build across two repos that needs the product's services | Rejected | 1 |
| No pass without a replay | Strictest, but 19 guards would lose `guarded` at their next recheck | Rejected | 1 |
| A hand-written trace module per guard, as pdd-kit | More flexible, but a loose one accepts anything | Rejected | 2 |
| The recorder runs the replay itself | Model and code always checked together, but every recording needs the code's test environment | Rejected | 3 |
| Rule check only for guards with `Coverage.json` | Smaller, but misses the case that happened | Rejected | 3 |
| Judge logs only on the Mac, after the build | No recipe change, but a broken replay is found only at the end | Rejected | 4 |

## Unconfirmed assumptions
- 100 runs of the KI-14 driver finish within the 600 s limit of a build check. For KI-20, a trial of the longest run took 0.9 s in the build image and 5 s on the Mac (`.claude/specs/pdd-trace-replay.evidence/driver-timing.txt`). A KI-14 run also starts a deployment per reproduction and was not measured. If it does not fit, the plan splits it into several checks.

## Assumptions
None

## Acceptance criteria

**AC-1. A guard's model can be compared with the real code.** One command takes a guard and a commit, runs its driver on that commit's code, has the pinned checker judge every logged run against the guard's `Normal.cfg` model, and ends with one verdict: `agrees`, `disagrees` or `not established (<reason>)`. Fails today: no such command exists.
```contract
ac: AC-1
requires:
  R1: "a committed guard model with a driver and a view, and Java 11 or newer"
ensures:
  E1: "a run is accepted only when the model can take, for every logged line in order, the named action with the logged inputs and end in a state with the logged values"
  E2: "one or more rejected runs give the verdict disagrees, and the output names the first rejected run and the first line the model cannot follow"
  E3: "a guard without a driver or a view is refused, and nothing is written"
```

**AC-2. Too little evidence is never "agrees".** Fails today: there is no replay.
```contract
ac: AC-2
ensures:
  E1: "the verdict is not established when fewer than 100 runs with different inputs were judged"
  E2: "the verdict is not established when an action of the model, other than a step that changes nothing, is not shown by any logged line, and the reason names the action"
  E3: "the verdict is not established when the view leaves out a variable that a rule of Normal.cfg reads, directly or through a definition, and the reason names it"
  E4: "the verdict is not established when a run has no verdict: the driver failed or timed out, a line cannot be read, or the checker ended in any way other than a completed check"
invariants:
  I1: "a step the checker filled in between two logged lines never counts as an action shown by the code"
```

**AC-3. The replay shows that it can fail.** Fails today: there is no replay.
```contract
ac: AC-3
ensures:
  E1: "for each observed variable, a log with one value of that variable changed is judged, and if the model accepts it the verdict is not established and the reason names the variable"
  E2: "the driver is run again on the code with the guard's edit applied, and if no run is rejected the verdict is not established"
  E3: "the edit counts only when it applies exactly, changes code and not the driver or a test, and the driver still completes its runs"
```

**AC-4. A replay touches nothing real.** Fails today: there is no replay.
```contract
ac: AC-4
ensures:
  E1: "the driver runs in a throwaway checkout of the commit, with its own temporary home, state and settings folders and without the caller's environment variables, also for the run with the guard removed"
  E2: "after the replay, also when it was killed by its time limit, the repo's files, branches, worktree list and open builds are as before, apart from the new result in the guard's conformance folder"
```

**AC-5. A result says what it was made from.** Fails today: only KI-69 has a result, in its own form.
```contract
ac: AC-5
ensures:
  E1: "each replay adds a result with the verdict, the reason, the commit, the number of runs, the actions shown, the outcome of both controls, and the digests of the model folder, the driver, the view, the edit and each covered code file"
  E2: "a result no longer counts as agreeing when the content of any of these differs, and the reader names what changed"
invariants:
  I1: "an earlier result is never changed or removed"
```

**AC-6. A model that disagrees with the code is not a pass.** Fails today: the recorder knows nothing of a replay.
```contract
ac: AC-6
ensures:
  E1: "after a replay that disagreed, a recording of that guard is blocked, the checker is not run, and the reason names the replay"
  E2: "this lasts until a later replay of the guard agrees, also when the model, the driver or the code was changed in between"
  E3: "when a replay that disagreed ends, the entry's Status no longer starts with guarded"
invariants:
  I1: "a guard that was never replayed is recorded as before"
```

**AC-7. Everyone who reads a guard result sees whether its model was compared with the code.** Fails today: neither the guard section nor the report says it.
```contract
ac: AC-7
ensures:
  E1: "a guard section written by a recording has one line that says one of: agreed with the code at a commit in N runs, model not compared with the code, disagrees with the code, or no longer current with what changed"
  E2: "the line for each guard in a closed build's report says that the model agrees with the code only when the replay counts and ran on the build's final commit, or on a later commit that changes only files under .claude/specs/; otherwise it says that it was not compared at this commit"
  E3: "KI-69's own conformance result is shown in the same places, and only while it matches the current recorder and model"
invariants:
  I1: "only the recorder writes the guards file"
```

**AC-8. The three guards of this repo are connected.** KI-2, KI-14 and KI-20 of `monotonic-gate-convergence` each have a driver that runs the tracker's real code, a view, and an edit that removes the guard: KI-2, a report from a later cycle no longer blocks; KI-14, a task closes on notes without a credited run; KI-20, an unanswered FIXED is not lowered. Fails today: none of the three was ever compared.
```contract
ac: AC-8
requires:
  R1: "the models brought up to date by AC-9"
ensures:
  E1: "the replay of each of the three guards ends with agrees on the build's code"
  E2: "each driver calls the tracker's own functions or tools for every logged step, and reads the logged values from the state they leave"
invariants:
  I1: "the tracker's code is not changed to make a replay agree"
```

**AC-9. The three guards describe today's code.** Fails today: `guard-maintain.mjs report` has findings for all three, and KI-20's model rejects what the code does.
```contract
ac: AC-9
ensures:
  E1: "guard-maintain report has no finding for the three guards at the commit their Coverage.json names"
  E2: "with today's behaviour each Normal.cfg holds and each Broken.cfg is violated"
invariants:
  I1: "Property.md, the rule definitions and the constants of the three guards stay as they are, except DemoteUnanswered in KI-20's Normal.cfg"
```

**AC-10. A changed rule always needs approval.** The baseline is the latest attempt the pinned checker decided, `pass` or `failed`. Fails today: after a failed first recording, and for every guard without `Coverage.json`, a changed rule is recorded without a question.
```contract
ac: AC-10
ensures:
  E1: "a recording whose rules or description differ from those of the latest decided attempt is blocked, the checker is not run, and the reason names what changed and gives the approval token"
  E2: "with that token the recording runs, and the approved rules are the baseline from then on"
  E3: "this holds with and without Coverage.json, and when the only earlier attempt is a failed one"
invariants:
  I1: "a recording with unchanged rules, description and constants needs no approval, also against attempts recorded before this change"
  I2: "a blocked, stale, unreadable or custom-checker attempt never sets the baseline"
```

**AC-11. Past rule changes without approval are listed.** A read-only command goes through every guard of a specs folder. Fails today: no such command exists.
```contract
ac: AC-11
ensures:
  E1: "it lists each pair of consecutive decided attempts whose rules or description differ and where the later one has no approval, with the guard, both attempts and the names of the changed rules"
  E2: "an attempt that cannot be read or compared is listed as such, not left out"
invariants:
  I1: "it writes nothing"
```

**AC-12. The recorder still conforms to its own guard model.** Fails once the recorder changes: the report is tied to the file's digest.
```contract
ac: AC-12
ensures:
  E1: "the KI-69 conformance report covers the recorder that ships: every trace and all 1332 transitions, 0 discrepancies"
```

**AC-13. The guard instructions cover the replay.** `SKILL.md` and `property-checks.md` say how to write a driver, a view and a guard-removing edit, that a replay runs the repo's code and needs the operator's Go, that `not established` is never reported as agreeing, and that a model is never changed to accept a run that breaks the rule. Fails today: only KI-69's harness is described.
```contract
ac: AC-13
ensures:
  E1: "both files state these four points, and SKILL.md has the replay command and the command of AC-11"
```

**AC-14. A driver logs what the code refused.** Added after approval, see D15. Fails today: there is no log.
```contract
ac: AC-14
ensures:
  E1: "a log line can say that the code did not take an action with given inputs, and the replay disagrees when the model allows that action with those inputs at that point"
  E2: "the drivers of KI-2, KI-14 and KI-20 each log refused steps"
invariants:
  I1: "a refused step never counts as an action shown by the code"
```

## Stakes
- Never acceptable: a model shown as agreeing with the code when it was not compared, disagreed, or has changed since; a rule changed without approval that still passes; a replay that touches real data, the repo's files or an open build; an open build broken by the update; and the defaults (money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone).
- Routine scale and workflow: one operator; a handful of guards recorded after a build; a replay of 100 to a few hundred runs, by hand after a build and by this repo's own build checks; one replay at a time.
- Acceptable to ship and fix later: a good model or a valid driver refused; an unclear reason; a slow replay; a small guard that cannot reach 100 different runs and so stays `not established`; a replay that has to be run again by hand.

## Non-goals
- Drivers for the stack_united guards, and any change in that repo.
- Moving KI-69 to the new tool, or changing its model or traces.
- Mutation of guard models and pins (Spec C).
- Showing that the code can do everything the model allows. The replay shows only that the runs made are allowed by the model.
- Fixing a defect in the tracker that a replay finds.
- Running a replay from a build of another spec, or making it a condition of shipping.

## Open items
- After the build, by hand with the operator: record the three guards again on the merged commit, approving KI-20's constant; resync and record KI-69; run the AC-11 command over stack_united's specs (read-only), where KI-11 is expected in the list.
- Before the build: the build clone and recipe of D12, with its own trial and approval.
- The plan checks every cited line of `impl.mjs` and `guard-record.mjs` again after stage 6 and Spec A have landed.

## Ambiguity
Score 2%, threshold 10% (source: default). The one Assumed entity is the wording of names and labels. Rounds: 79%, 54%, 27%, 2%. Weight changes: none; "Where the judge runs" (weight 2) was added in round 4.

## Challenge mode
None. The state-only version of the trace check was tested against the KI-20 model instead, and found too loose (D5).
