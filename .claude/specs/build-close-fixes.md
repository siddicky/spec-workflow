# A finished build can close as complete
> Status: APPROVED by user on 2026-12-26

## Goal
A build whose work is done and proven closes as `complete`, and a push address that cannot work does not pause it. Covers items 5 and 10 in `failure-fixes.evidence/findings.md` (handover-fixes KI-26; osa final report, "Why not complete").

## Project state
- Work: existing; a change to the review tracker's close and hold rules.
- What exists that the change must fit: `contractReceipts`, `contractHolds`, `contractStatuses` (`plugins/spec-workflow/review-tracker/server/impl.mjs:3455-3585`, `:3862-3905`); `obligationStatuses` (`server/obligations.mjs:446`); `synthesizeCheckArgv` (`server/runtime-proof-batch.mjs:91`); `acceptTask` (`impl.mjs:12751`); the attester's prompt and its `FLAG J-n` lines (`impl.mjs:9148`); `remoteRefs` and `observeRemoteRefs` (`impl.mjs:3204-3345`).
- Limits: Spec C will change `impl.mjs`. No build starts before it lands; cited lines are then checked again. Open builds of older versions stay readable. Flag ids (`J-n`) repeat from lane to lane, so a flag is named with its task and lane.

## Fact base
- Codebase: a structured check `{runner, files}` stores no argv, and the credit compares argv with argv (verified: impl.mjs:3486, runtime-proof-batch.mjs:91-93). A flag's answer is read only from the last lane of its own task (verified: impl.mjs:3522-3545). `acceptTask` refuses a task that is done and does not mention flags (verified: impl.mjs:12751-12830). An address unreadable at the start and now is a new hold (verified: impl.mjs:3314-3321).
- Research (verified): in osa run dbdcf1be the receipts of AC-2 and AC-3 are `verified` and their clauses outstanding. Three builds paused on `origin#push:no-push` (findings.md, items 5a and 10).
- Research (unverified): None
- User: rules on wrong passes, known issues, lean tests and no full suite, from the request of 2026-12-26.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| 1 | The operator settles a flag by naming it, with a reason; this also works on a done task; the report shows it as accepted by the operator, never as checked | 1 | Nobody settles a flag they did not see |
| 2 | A later review clears an earlier flag only when its prompt asked about that flag by name, with the original change, and it answered OK | 1 | An OK about another edit of the same file would be a wrong pass |
| 3 | Only an address that cannot work stops pausing a build: a local path without a repository, at the start and now | 1 | A network address that cannot be read may hide a push |
| 4 | A structured check's receipt is credited when it ran the command the tracker generates for that check | approval | The deployment already runs exactly that command |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Accepting a task settles all its flags | Fewer steps; settles flags the operator never saw | rejected | 1 |
| Any later OK on the same file clears a flag | No new prompt text; can clear a real weakening | rejected | 1 |
| Ignore every address unreadable since the start | Covers networks too; a push there goes unnoticed | rejected | 1 |
| Leave as is and close as wave_cap | No work; a finished build looks cut off, as in two builds | rejected | 1 |

## Unconfirmed assumptions
None

## Assumptions
None

## Acceptance criteria
AC-1 The verified receipt of a structured container check is credited to its contract clause.
```contract
ac: AC-1
ensures:
  E1: "a clause whose structured check has a verified receipt on the current merged head is satisfied"
  E2: "a receipt for other files, pins, service, expected line or environment is not credited"
invariants:
  I1: "checks written with their own argv are credited as before"
```

AC-2 The operator can settle a named open test flag, also after its task is done.
```contract
ac: AC-2
ensures:
  E1: "after the operator names a flag with a reason, that flag no longer blocks any clause and the build can close as complete"
  E2: "a flag that was not named still blocks, also when its task was accepted"
  E3: "accepting a task that has open flags returns them by name"
  E4: "the report lists the flag, the reviewer's words and the operator's reason as accepted by the operator"
invariants:
  I1: "settling a flag never turns a failed, missing or stale check into a credited one"
```

AC-3 A later step's review can clear an earlier flag it was asked about.
```contract
ac: AC-3
ensures:
  E1: "when a later task touches the flagged file, its review prompt names the earlier flag and shows the original change"
  E2: "an OK to that named flag clears it once that lane is merged"
  E3: "an OK to the later task's own flag on the same file does not clear the earlier one"
  E4: "a PROBLEM or a missing answer to the earlier flag keeps it open"
```

AC-4 A push address that cannot work does not pause the build; every other unreadable address does.
```contract
ac: AC-4
ensures:
  E1: "a build in a clone whose push address is no-push records its first merge without a hold"
  E2: "a repository that appears at that address later pauses the build"
  E3: "a network address that cannot be read, and an address that stops being readable, still pause the build"
  E4: "the report names the address that was not watched"
```

## Stakes
- Never acceptable: a build closes as `complete` with a clause that nothing proved and the operator did not accept by name, or a publication goes unnoticed because of this change. Such a finding never ships as a known issue.
- Routine scale and workflow: a few builds a day; every build runs in its own clone with pushing switched off.
- Acceptable to ship and fix later: a hold or refusal that is too strict, a wrong wording, and anything that needs a hand-made state, altered tool output or an unusual operator action.

## Non-goals
- Clauses judged by a reviewer that went stale (AC-13.E3 of osa): the rule was right there. Changing which edits raise a flag. Running the full test suite: only touched test files run.

## Open items
- Rebase on Spec C and check the cited lines again before the build.

## Ambiguity
Score 0%, threshold 10% (source: default). Weight changes: none.

## Challenge mode
None
