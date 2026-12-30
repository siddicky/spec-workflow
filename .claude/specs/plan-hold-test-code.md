# Close a plan hold when only test or helper code is left
> Status: APPROVED by user on 2026-12-28

## Goal
A spec-ralph lane should not run more rounds only because its reviewer still finds defects in test or helper code. Under `hold_policy` `always_back` and `auto_policy`, when the reviewer writes `PLAN: DEVIATES`, the tracker would otherwise close the task, and every remaining defect is in test or helper code, the tracker accepts the deviation, closes the task and files the defects as a known issue. A defect in product code still sends the task back.

## Project state
- Work: existing (a change to the review-tracker's plan-hold rules, which ship today in plugin 0.48.0, server 1.47.0)
- What exists that the change must fit (all under `plugins/spec-workflow/review-tracker/`):
  - `server/impl.mjs:9554-9582`: `record_lane_attest` stores `lane.plan_hold` with `would` (`done`, `checking` or `returned`) and `pending_close`.
  - `server/impl.mjs:12627-12652`: `HOLD_RULES` and `holdRuleFor`. Rule 1 sends a hold back while iterations are left, whatever `would` says. On the last iteration `always_back` returns the task (rule 4).
  - `server/impl.mjs:12555-12610` (`applyPlanHoldAnswer`) and `writeHeldClose`: `accept_deviation` with `would: "done"` already closes the task, writes the pending close and adds the regression checks.
  - `server/impl.mjs:2186-2222`: the two reviewer prompts for the PLAN line, one for `auto_policy` and one for every other policy.
  - `server/impl.mjs:470-511` (`autoPlanReading`, `unsafeHold`): the fail-safe reading of the reviewer's answer.
  - `server/test-paths.mjs` (`isTestPath`) and `server/impl.mjs:1172` (`runsTests`): what a test file is, and whether a command runs tests.
  - `s.plan_hold_known_issues` (`PH-n`): where answers by rule are listed, shown in `impl_status`, `close_impl_run` and the report.
- Limits:
  - `ask` and `ask_timeout` keep their behaviour and their prompts.
  - Existing rules 1 to 4 keep their numbers and meaning for every hold that the new rule does not take.
  - Live builds load the plugin from `~/Projects/spec-workflow`, so all work happens in this worktree.
  - A build that is open when the change lands must keep working: a review without the new line is handled as today.

## Fact base
- Codebase: see Project state.
- Research (verified):
  - A real build of another repo ran with `always_back`. In one lane (case A), the round 2 review was held with `would: done`, was sent back by rule 1, and took 3 more rounds, about 29 minutes. (verified: that run's `tracker.json`)
  - Case A's PLAN and ATTEST lines name only `scripts/require_tests.py`, a script that checks test output. (verified: that review's saved answer)
  - In another lane of that build (case B), the round 3 review was also held with `would: done`. Its defects include one in product code, and its ATTEST line names that file. (verified: that review's saved answer)
  - `isTestPath("scripts/require_tests.py")` is false. `runsTests` is true for `python3 scripts/require_tests.py a_ -- cargo test ...` and false for `node src/cli.js --check`. (verified: both functions run on this commit)
  - One of the checks that case A's lane ran is `python3 scripts/require_tests.py ... -- cargo test ...`. It was the check of a gate finding, not of an acceptance criterion. (verified: that lane's `checks.json`)
- Research (unverified): None
- User: long builds are the concern, not CPU or memory. No limit on proof time is wanted in this spec.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D-1 | The rule applies only when the tracker would close the task without the hold (`would: "done"`) | Scope answer in spec-flow | Everything the tracker measured already allows the close |
| D-2 | The reviewer lists every file that holds a remaining defect or the deviation; the tracker judges the paths | 1 | A rating alone could close a task with a product bug |
| D-3 | Helper code is a script that one of the task's own check commands executes to run tests. A command counts only when it runs tests, so a product file such as `src/cli.js` in `node src/cli.js --check` does not | 1, 2 | Covers `scripts/require_tests.py` with no setup per repo |
| D-4 | A defect in test or helper code that could let a test wrongly pass is also accepted and filed | 1 | Otherwise case A would still have looped |
| D-5 | The rule applies under `always_back` and `auto_policy`, from the first round through the last | 2 | `ask` and `ask_timeout` leave the answer to the operator |
| D-6 | A missing, empty or unclear list sends the task back as today | 2 (Stakes) | A product bug must never be accepted by mistake |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Reviewer lists files, tracker checks the paths | Needs a prompt line and a parser | Chosen | 1 |
| Reviewer writes a TEST-ONLY mark | Smaller, but one wrong mark closes a task with a product bug | Rejected | 1 |
| Accept whenever the tracker would close | Smallest change, but it would have accepted case B's product bug | Rejected | 1 |
| Leave the rules and lower the round cap | No code change, but returns tasks unfinished and gives real bugs fewer rounds | Rejected | 1 |

## Unconfirmed assumptions
These follow from the Stakes answer and were not asked as questions:
- In a compound command, only the part that runs the tests counts, and only the script it executes. `python3 src/server.py & npx vitest run` makes `src/server.py` no helper, and `cargo test --manifest-path rust/Cargo.toml` makes `Cargo.toml` no helper.
- If the PLAN or ATTEST line names a tracked product file that the list leaves out, the task goes back.
- A listed path that is not a tracked file at the reviewed commit sends the task back.

## Assumptions
None

## Acceptance criteria
AC-1 Under `always_back` and under `auto_policy`, with iterations left, a `PLAN: DEVIATES` review whose verdict would close the task and whose list names only test or helper files closes the task. Today it is sent back.
```contract
ac: AC-1
requires:
  R1: "the hold policy is always_back or auto_policy, and the lane has iterations left"
  R2: "the held verdict would close the task (would is done)"
  R3: "the reviewer's list names only test files or helper scripts of this task"
ensures:
  E1: "record_lane_attest answers accept_deviation and the lane and the task are done"
  E2: "the notes and regression checks are the ones the same verdict gives without a hold"
```

AC-2 The same review on the lane's last iteration also closes the task. Today `always_back` returns it to routing.
```contract
ac: AC-2
requires:
  R1: "the hold policy is always_back and the lane is at its iteration cap"
  R2: "the held verdict would close the task and the list names only test or helper files"
ensures:
  E1: "the task is done and is not returned to routing"
```

AC-3 A review that lists at least one product file is answered exactly as today. This holds on today's code by definition, so its test uses a list that mixes a product file with test files, and fails on a version that accepts every hold with `would: done`.
```contract
ac: AC-3
requires:
  R1: "the held verdict would close the task"
  R2: "the list, the PLAN line or the ATTEST line names a tracked product file"
ensures:
  E1: "with iterations left the answer is back_to_plan by rule 1"
  E2: "on the last iteration the answer is the one the policy gives today"
invariants:
  I1: "no task closes by the new rule while a named defect file is product code"
```

AC-4 A review whose list is missing, empty, given twice, not readable, or names a path that is not a tracked file at the reviewed commit is answered exactly as today. This guards the new rule, so it cannot fail on today's code.
```contract
ac: AC-4
requires:
  R1: "the held verdict would close the task"
  R2: "the list is missing, empty, repeated, unreadable, or names an untracked path"
ensures:
  E1: "the new rule is not used and the task does not close by it"
```

AC-5 A script counts as helper code only when a check command of the task executes it to run tests.
```contract
ac: AC-5
ensures:
  E1: "scripts/require_tests.py is helper code for the check python3 scripts/require_tests.py a_ -- cargo test"
  E2: "src/cli.js is product code for the check node src/cli.js --check"
  E3: "src/server.py is product code for the check python3 src/server.py & npx vitest run"
  E4: "rust/Cargo.toml is product code for the check cargo test --manifest-path rust/Cargo.toml"
```

AC-6 Each close by the new rule is listed as a plan-hold known issue with its own rule number, the listed files and the deviation text, in `impl_status`, `close_impl_run` and the report.
```contract
ac: AC-6
requires:
  R1: "a task closed by the new rule"
ensures:
  E1: "plan_hold_known_issues has one PH-n entry with the rule, the files, the deviation and the lane"
  E2: "the report's section on plan-hold known issues shows that entry"
```

AC-7 The reviewer prompt under `always_back` and `auto_policy` asks for the list, says what it must contain, and says what the tracker does with it. The prompts under `ask` and `ask_timeout` stay byte for byte as they are.
```contract
ac: AC-7
ensures:
  E1: "the prompt under always_back and auto_policy asks for one line listing every file with a remaining defect or the deviation"
  E2: "the prompt under ask and ask_timeout is unchanged"
invariants:
  I1: "a file path in the list, whatever words it contains, does not change how the PLAN, FLAG and ATTEST lines are read"
```

AC-8 The two evidence cases come out right when a review of the same shape is replayed with the list added: case A closes, and case B goes back. The replayed texts are reworded, because this repo is public.
```contract
ac: AC-8
requires:
  R1: "the lanes and checks have the shape of case A and case B"
ensures:
  E1: "the case A review, listing scripts/require_tests.py, closes the task"
  E2: "the case B review, listing a product file among test files, goes back to the plan"
```

AC-9 A doubt that the tracker measured still blocks the close: a FLAG answered PROBLEM or left unanswered, an unconfirmed twin or claim, or a test that did not run on the lane's head. The FAILS-CLOSED or FAILS-OPEN rating of `auto_policy` does not block it (D-4).
```contract
ac: AC-9
requires:
  R1: "the list names only test or helper files"
ensures:
  E1: "with any measured doubt the new rule is not used"
  E2: "with no measured doubt a FAILS-OPEN rating does not stop the close"
```

## Stakes
- Never acceptable: a task closed by the new rule while a listed defect is in product code, or while the reviewer's list is missing or unclear. The defaults also apply (money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone).
- Routine scale and workflow: one operator, a few builds at a time, up to 5 rounds per lane. Reviews that leave only test or helper defects are common.
- Acceptable to ship and fix later: one unneeded extra round, a helper script or test that stays weak and is listed as a known issue, a known-issue entry with poor wording.

## Non-goals
- A time limit on twin or mutation runs.
- Any change to `ask`, `ask_timeout`, the round cap or the wave gate's rules.
- Fixing the accepted defects automatically.
- Holds where the verdict would not close the task.

## Open items
- The wave gate still reviews the merged code and can open new work for an accepted defect. Case A's task was itself a fix for a gate finding, so part of its 29 minutes could have come back as a later task. This spec does not change that.

## Ambiguity
Score 2%, threshold 10% (source: default). Weight changes: none. Still Assumed: the known issue is listed in the existing `PH-n` list (weight 1).

## Challenge mode
Simplifier, inside round 1: the two smallest options (accept every such hold, or only lower the round cap) were weighed and rejected.
