# A guard's label says no more than what was checked
> Status: APPROVED by user on 2027-01-01

## Goal
`/spec-guard` runs a real, pinned model checker, but the words it prints promise more than was checked. A pass that was never compared with the real code reads like one that was. Every failure is called a product defect, also that of a nonsense model. A model can be bent until it agrees, without anyone being asked. Results drop out of the build's report after a squash merge.

An audit of five real runs (28 entries) on plugin 0.54.0 ranked 13 fixes. This spec is build 1 of 2: the eight that decide whether `guarded` and `product defect` can be trusted. The other five are listed under "Build 2" and are not cut.

## Project state
- Work: existing. A change to the guard stage of plugin 0.54.0 (review-tracker 1.53.0), base `137b4cc4`.
- What exists that the change must fit (paths under `plugins/spec-workflow/`; `scripts/` is `skills/spec-guard/scripts/`):
  - **Freeze.** The recorder compares `Property.md`, `Rules.tla` and the constants with the latest attempt that the pinned checker decided (`scripts/guard-record.mjs:2224`, `:2300`). Other modules are "the model, not the rule" and need no approval (`:39-40`). An attempt already stores the path and sha256 of every model file.
  - **Approval.** A refusal prints the token that it then accepts (`scripts/guard-record.mjs:2245-2256`). The mutation review already asks for the operator's words with `--go` (`scripts/mutation-review.mjs:164`).
  - **Status.** `nextStatus` writes `guarded <date>`, `guard failed <date>: <slug>`, `guard blocked|stale <date> (last pass <date>)` and reads the last pass back out of `guarded <date>` (`scripts/guard-record.mjs:550-570`). Other readers: `scripts/conformance/abstraction.mjs:56`, `skills/spec-deep-dive/SKILL.md:122`, `skills/spec-flow/SKILL.md:288`, `docs/how-it-works.md:116-118`.
  - **Failure.** The runner stops at the first violation, before the scenario check (`scripts/tlc-check.sh`, `check_pin`). `dispositionOf` calls every failure a product defect (`scripts/guard-record.mjs:404-411`).
  - **Report.** `scripts/guard-report.mjs` counts a pass when its commit is the build's final commit or a descendant that changed only `.claude/specs/` (`isBuildCommit`), pairs repos by alias only (`commitBinding`), and refuses when `report.md` is a later build's.
  - **Report copies.** The tracker keeps a private copy of each run's tracker file and report (`review-tracker/server/run-records.mjs:32`). `record_ship_decision` writes there when the repo's `report.md` is another run's. The guard report can do the same.
  - **What a rule reads.** `readModel` and `reachedFrom` (`scripts/replay-trace.mjs:213`, `:234`) work it out, and `touchesRule` uses them (`scripts/model-compare.mjs:615`).
- Limits:
  - The repo is public. Texts and examples stay generic.
  - Recorded attempts are never rewritten. Attempts, Status cells and reports of older versions stay readable.
  - Shipping is still never blocked by a guard.
  - `review-tracker/server/impl.mjs` is not touched: another open build changes it.
  - A changed `guard-record.mjs` makes the committed conformance report of KI-69 (`guard-integrity`) out of date, and `guard-conformance-current.test.mjs` then fails. The report has to be made again in the same build.
  - No version bump in this build. The number is taken when the branch is released.

## Fact base
- Codebase: one repo, this one.
- Research (verified by running today's scripts, Java and the pinned checker in throwaway repos, no model call). The code under test lets an account be overdrawn once. The rule is "never overdrawn".

| Fix | What was run | What today's code did |
|---|---|---|
| 1 | A wrong model was recorded, then replayed | `pass`, `guarded`. The replay then disagreed at run 1, line 4, and the pass was taken back. |
| 1 | In the body only: `Overdrawn == left < 0` became `Overdrawn == ~CheckFunds /\ left < 0`, and the steps were fitted to the code | Replay `agrees` in 120 runs, `pass`, `guarded`. No approval asked. `guard-changes.mjs` lists nothing. The code still overdraws. |
| 2 | A correct guard, never replayed | Status `guarded <date>`, report `1 checked, 0 not checked` |
| 3 | A model that is broken at the start, with a scenario it can never reach | `failed`, `product defect; next: fix spec`, `Negative controls: (none)` |
| 3 | The scenario check and the broken configuration, run by hand on that model and on a true model of the faulty code | The scenario is unreachable in the nonsense model and reached in the true one. The broken configuration violates the rule **in both**. |
| 4 | Build on a branch, squash merge, identical trees | Recording with the tracker: blocked. With the build's commit: refused. With the merge commit: `pass`, and the report says `passed on another commit`. |
| 4 | Specs in the workspace folder, build of one unnamed repo, recorded on the build's own commit | `passed on another commit (unknown)` |
| 4 | A later build replaced `report.md` | Refused, and the result is in no report |
| 4 | The repo's folder was renamed after the build | Refused: the report is looked for at the old path |
| 7 | A failure whose replay agrees | The guards file says `agreed with the code`, the report `the model was not compared with the code` |
| 8 | A weakened rule, with the history in place, then with the history folder moved away | Blocked, then `pass`, `guarded`, no question |
| 8 | The token from the refusal, given back | Accepted. The section shows no approval of the current attempt. |
| 9 | Three rules with `Broken.cfg` and a file for each further rule, as `SKILL.md` step 2 says | Blocked. The refusal names one missing file at a time. |
| 12 | Any recording | `implementation verifier: unavailable (no implementation verifier configured)`. Nothing can configure one. |

- **Downgraded: half of fix 3.** The audit asks for the broken-configuration check on failures too. It tells nothing there: the rule already fails with the guard on, and the nonsense model passes this check. Only the scenario check is added. The section says why the controls were not run.
- Research (unverified): None.
- User: the 13 fixes as scope, the top three, and the freeze bypass, the token and the binding as must-haves.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Two builds. This one: fixes 1, 2, 3, 4, 7, 8, 9 and 12. Build 2 gets its own spec after this one ships and starts only on the operator's word. | 1 | What the labels claim comes first. Most steps edit one file and run one after another. |
| D2 | Only something that was run confirms a failure. One that was only read, also with a "Real bug" row in its review, reads "fails in the model, not confirmed" and never "product defect". | 1 | Reading is a judgment, and the label must not hide that |
| D3 | The Stakes below | 1 | The operator's answer |
| D4 | Standard path, no extra flags: mutation, health audit and repro handoff on, test lifecycle off, plan holds `always_back` | 1 | The operator's answer |

Settled from the audit and the code. The approval of this spec confirms them:

| # | Decision | Why |
|---|---|---|
| P-1 | Frozen is the text of every definition that a rule or `Witness` reads, in any module, without comments and layout. Steps of the model stay free. | The replay compares the steps and the variables with the code. It does not compare such a definition. Without comments, because the line references in the models are renewed at every release. |
| P-2 | For attempts of older versions the text is taken from an unchanged file, else from git. When neither has it, approval is asked once. | The same rule as for changed bounds today |
| P-3 | The token stays and names what is approved. It now needs the operator's words as well. They are stored and shown. | This records a claim. It cannot prove that a person was asked, and the texts say so. |
| P-4 | An old `guarded <date>` cell stays until the entry is recorded again. A rewritten build report shows the true state at once. | The recorder never touches an entry it was not asked about |
| P-5 | The report compares the covered code, not the commit, and shows the commit as information. | The content is already hashed |
| P-6 | The control-file text is corrected, not the runner. | The runner decides this on purpose before any run of the checker |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Two builds, labels and freeze first | The second build needs its own review and regenerates the conformance report again | Chosen | 1 |
| All 13 in one build | One review and one regeneration, but about 11 steps, most of them in one file, so they run one after another and come close to the wave cap of 8 | Rejected: slower, and the labels would wait for the rest | 1 |
| Only the top three | Smallest, but the freeze can still be removed by moving a folder, and results still drop out of the report | Rejected: the freeze and the report stay unreliable | 1 |
| Leave the tool and correct the texts only | No code risk, but `guarded` still reads the same either way | Rejected: the label itself is the defect | 1 |

## Unconfirmed assumptions
- The host that builds this has Java 11 or newer and the pinned checker. The repo's container has no Java, so the tests that need it run on the host.

## Assumptions
None

## Environment
None: the scripts run locally with Node, git and Java. There is no service, variable, secret, grant or migration.

## Acceptance criteria
- AC-1 (fix 1): A definition that a rule reads cannot change without approval, in whichever file it stands.
```contract
ac: AC-1
ensures:
  E1: "once the pinned checker has decided an attempt, and after a change of a definition outside Rules.tla that a rule or Witness reads, directly or through others, the recording is blocked with the name of the definition and the approval token, and the checker is not run"
  E2: "when the model cannot be read well enough to tell what a rule reads, any change of a model file counts as such a change"
  E3: "when such a definition uses the constant that switches the guard off, the recorder's output and the section warn and name both, also at the first recording"
  E4: "guard-changes.mjs lists such a change between two attempts that both recorded these definitions when the later one has no approval"
invariants:
  I1: "a change of comments or layout outside Rules.tla, or of a step that no rule reads, asks for no approval"
  I2: "an attempt of an older version with unchanged model files asks for no approval"
```
- AC-2 (fix 2): A pass that was not compared with the code says so wherever it is shown.
```contract
ac: AC-2
ensures:
  E1: "a pass without a current agreeing comparison gives the Status `guarded (model only) <date>`; with one it gives `guarded <date>`"
  E2: "the build report lists such a pass as checked in the model only and counts it apart from the passes that were compared"
  E3: "the texts that describe the Status values name the new one and say what it means"
invariants:
  I1: "a blocked or stale recording after either form of pass keeps the date of the last pass, and Status cells of older versions are still read"
verify: {E3: review}
```
- AC-3 (fix 3): A failure is called a product defect only when something that was run confirms it.
```contract
ac: AC-3
ensures:
  E1: "after a violation the runner also checks whether the scenario can be reached, and the section shows the answer"
  E2: "a failure is confirmed when the scenario is reached and the comparison of this model with the code agrees, or when the counterexample replay reproduced it; then the section says product defect and the Status is `guard failed <date>: <fix slug>`"
  E3: "every other failure reads `fails in the model, not confirmed` with the reason and the next step, and its Status is `guard failed (model only) <date>: <fix slug>`"
  E4: "the section says why no negative control was run on a failure"
invariants:
  I1: "the counterexample is always shown and the exit code of a failure stays 1"
  I2: "the added check has a time limit; when it is reached the scenario counts as not established and the failure is still recorded"
  I3: "a review that was only read, whatever its verdicts, never makes a failure confirmed"
```
- AC-4 (fix 4): A result counts for a build when the code it covers is the build's code.
```contract
ac: AC-4
ensures:
  E1: "after a squash merge or a rebase that leaves the covered code as it was in the build, the report lists the pass as checked, says that the covered code is the same, and names the commit"
  E2: "a build of one unnamed repo is matched with a recording of one named repo"
  E3: "when the covered code differs from the build's, the entry is not checked and the line names what differs"
  E4: "a guard without Coverage.json counts only when no file outside .claude/specs/ differs between the two commits"
  E5: "when the build's commit is no longer in the repo, the entry is not checked and the line gives that reason"
  E6: "after the repo's folder was renamed, the report is found beside the tracker file that was given"
  E7: "a recording with the tracker file that is refused because of the history names the --commit form to use"
```
- AC-5 (fix 4): A later build does not take away an earlier build's guard results.
```contract
ac: AC-5
ensures:
  E1: "when report.md belongs to a later run, the results are written into the tracker's own copy of the earlier run's report, and the command prints its path"
  E2: "when there is no such copy, the command refuses, says so and changes nothing"
invariants:
  I1: "the later run's report.md is unchanged"
```
- AC-6 (fix 7): The report gives a failed entry's real comparison state.
```contract
ac: AC-6
ensures:
  E1: "a failed entry whose current model agrees with the build's covered code reads as agreeing, with the number of runs; any other failed entry reads as not compared or as disagreeing"
```
- AC-7 (fix 8): Nothing decided is replaced without the operator's words, and a missing history is noticed.
```contract
ac: AC-7
ensures:
  E1: "an approval token without the operator's words is refused and nothing is written"
  E2: "the words are stored with the attempt and shown in the section, for the current attempt and in the History"
  E3: "when the guards file or the Status shows a decided result and the evidence folder does not hold the attempts that the section names, the recording is refused, nothing is written, and the message names what is missing and the two ways out: restore it, or approve a new baseline with a token and the operator's words"
  E4: "the guard texts say that the words are the operator's own, copied and never written by the agent, and that this is a record and no proof"
invariants:
  I1: "a guard with no decided result, also one whose first recording was interrupted or blocked, is recorded as before"
verify: {E4: review}
```
- AC-8 (fix 9): The instructions and the runner ask for the same control files.
```contract
ac: AC-8
ensures:
  E1: "SKILL.md, the method file and the runner's header say that a guard with more than one rule needs Broken.<rule>.cfg for every rule, beside Broken.cfg"
  E2: "the refusal names all missing control files at once"
verify: {E1: review}
```
- AC-9 (fix 12): The evidence classes no longer list an implementation verifier.
```contract
ac: AC-9
ensures:
  E1: "no newly written section has the line, and no guard text presents such a verifier as something that could be set up"
```
- AC-10: The recorder that ships is the one its own conformance report was made with.
```contract
ac: AC-10
ensures:
  E1: "the committed KI-69 conformance report names the new recorder and has 322 traces, 1332 of 1332 transitions and 0 discrepancies"
```

Every criterion fails on today's code, as the table above shows, except AC-10, which guards against this change itself.

## Build 2
Its own spec, `spec-guard-fixes-2`, after this one ships. It starts only on the operator's word.

| Fix | What today's code did | Scope |
|---|---|---|
| 5 | An attempt keeps hashes only. The History shows neither the disagreement nor the model edit. | Keep the model and driver text with each attempt; show disagreements and changes with a one-line reason |
| 6 | Neither the `Assumptions:` line nor an exclusion marked as open is shown in the guards file | Print both; add time-as-cost and one-request-at-a-time to the method file |
| 10 | Evidence written into a section by hand was gone after the next recording | A "settled by" field that survives |
| 11 | Read, not run: the method file states the clean environment, the folders and "no clock". It does not mention fresh objects, held queues or the short program search path. An absolute path to a driver file already works and has a test, so that part is dropped. | A short list, and an example driver in the plugin |
| 13 | Read from stored results: 85 of 141 and 98 of 164 changes could not be judged. Nearly all are three kinds: one `/\` or `\/` swapped inside an aligned list, a changed `=` that sets a value, a dropped condition that sets a value. | Do not make these three kinds. Stored results then need a new run, and one of them a new paid review. |

## Overlap with the open build "lane-fresh-tree"
That build changes the lane runner and the tracker's server. Its first step shares no file with this one. The overlap is text only:

| File | It | This build |
|---|---|---|
| `plugins/spec-workflow/README.md` | 0.54.1 release note | Release note, at release time |
| `docs/development.md` | List of test files | List of test files, other rows |
| Version files, `plan-citation-docs.test.mjs` | 0.54.1 | Nothing until release |
| `Coverage.json` and the `mirrors:` comments of four guards | New line numbers | Not touched. By AC-1.I1 such comments ask for no approval. |

Whichever lands second merges `main` and keeps both texts. The version number is taken then. If "lane-fresh-tree" lands first, the guard results that it recorded with today's recorder stay valid. If this build lands first, "lane-fresh-tree" records its guards with the new recorder, and an approval there needs the operator's words.

## Stakes
- Never acceptable: a guard shown as compared, confirmed or approved when it was not; recorded evidence lost or rewritten; private details in the public repo.
- Routine scale and workflow: one operator, a few guards per build, at most a few hundred attempts in a repo. Specs are often kept in a workspace folder that is not a git repo, and builds are often squash merged.
- Acceptable to ship and fix later: everything else, for example a result shown as not checked although it could count, an approval asked once too often, or a wrong reason in a refusal.
- Moves money or ownership: no
- Owner of money, compliance and trust and safety: the operator

## Non-goals
- Proof that a person approved.
- Making the comparison with the code mandatory.
- Changing rules, models or results of guards that are already recorded.
- A guard as a condition of shipping.
- A version bump, a release or an install.

## Open items
- Running the KI-69 conformance takes about one minute for one of nine parts. The whole run is split into parts, each under five minutes.

## Ambiguity
Score 4%, threshold 10% (source: default): P-2 and P-4 are proposals that this approval settles. It was 40% before round 1. Weight changes: none.

## Challenge mode
Simplifier: the audit's "only three" version was weighed. It leaves the freeze removable and the results missing from reports.
