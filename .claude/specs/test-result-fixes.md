# Test results are judged right
> Status: APPROVED by user on 2026-12-26

## Goal
A reviewer's failing test counts only when its body ran, the right file runs after a hand-over, and a passing check is not recorded as failed because of text it printed. Covers items 1, 2, 3 and 7 and two leftovers of item 13 in `failure-fixes.evidence/findings.md` (handover-fixes KI-5, KI-6, KI-7, KI-13, KI-15).

## Project state
- Work: existing; a change to the review tracker's result readers.
- What exists that the change must fit: container judging in `classifyRun` with `isJestRun` and `reportedCounts` (`plugins/spec-workflow/review-tracker/server/repro-evidence.mjs`); host judging in `reproVerdict` and `startRepros` (`plugins/spec-workflow/review-tracker/bin/lane-iter.mjs:868-985`); the hand-over in `server/impl.mjs:4840-4855`; `reportedTestFailure` and `checkResult` (`bin/check-delta.mjs:1375-1520`), also used by `server/orbstack.mjs:1788-1799`; the runner recognition and JUnit reader of `server/test-reports.mjs`.
- Limits: Spec C (pdd-mutation) is changing `lane-iter.mjs`, `twin-run.mjs`, `repro-evidence.mjs` and `impl.mjs`. No build starts before it lands in `feat/pdd-guards`; cited lines are then checked again. Tests confirmed before this change stay readable in open builds. Node's own test path is not changed.

## Fact base
- Codebase: host judging has no Jest rule (verified: lane-iter.mjs:868-901). A verified test is put back only when no file is there; the bytes are never compared (verified: lane-iter.mjs:953-968). The hand-over renames the id, not the file (verified: impl.mjs:4840-4850). Only `ok N - ` and `✔` lines are left out of the failure count, not a plain `ok   title` (verified: check-delta.mjs:1382).
- Research (verified): Vitest 2.1.9, 3.2.4, 4.1.11 and 5.1.2 give each failed test the state of its hooks: `beforeEach: "run"` when the hook never finished, `"pass"` when the body started. A failed `beforeAll` reports its tests as skipped. A reporter passed with `--reporter=<file>` can read it (`failure-fixes.evidence/vitest-hook-output.txt`). Five printed lines caused the four misread checks of osa round 7 (findings.md, item 7).
- Research (unverified): how pytest and PHPUnit print a `setUp` failure. pytest and PHPUnit are not installed on this machine.
- User: rules on wrong passes, known issues, lean tests and no full suite, from the request of 2026-12-26.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| 1 | When a command exits 0, only a real summary line counts as a hidden failure: a known runner's summary, a line that holds only the count, or a count beside passed, tests, assertions or a total | 1 | Fixes all four misreads and keeps `passed=200 failed=5` a failure |
| 2 | A Vitest test is credited only when the runner's own report shows that its setup finished; without that report it is not credited and the finding goes to the builder as text | 1 | Exact, and works in Vitest 2 to 5 |
| 3 | Jest is never credited, on the host as in the container | 1 | Its output does not prove that the body ran |
| 4 | Leftovers (a) prefixed result lines and (b) a failing `setUp` in pytest and PHPUnit are in; (c) the quoted Jest summary stays a known issue | 1 | Operator's choice |
| 5 | A hand-over is refused when the receiving task holds a test at the same path with other contents | approval | The command names the file, so the test cannot be renamed safely |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Leave out only lines that start with `ok` | Smallest change; two of the four checks stay misread | rejected | 1 |
| Trust exit code 0 | No misreads, but a script that hides a failing test passes | rejected | 1 |
| Never credit Vitest | Least code; reviewers' tests stop working in every Vitest and Encore repo | rejected | 1 |
| Guess the hook from the stack trace | No reporter needed; a helper called from a hook or a table of tests fools it | rejected | 1 |

## Unconfirmed assumptions
- pytest and PHPUnit name `setUp` in the failing frames of their output or JUnit file. The build takes a real sample of each before the rule is written; where that is not possible, the plan says so.

## Assumptions
```assumptions
A-1:
  claim: "Vitest reports the state of beforeEach on each failed test"
```

## Acceptance criteria
AC-1 In a build that judges tests on the host, a reviewer's Jest test is not credited, neither as failing nor as passed, and the finding reaches the next builder as text with the reason.
```contract
ac: AC-1
ensures:
  E1: "a Jest test with a throwing hook is not confirmed on the host"
  E2: "a passing Jest run on the host does not count as the test's pass"
invariants:
  I1: "a Node test with a failing body is still confirmed on the host"
```

AC-2 A Vitest test is confirmed only when its setup finished, on the host and in the container.
```contract
ac: AC-2
ensures:
  E1: "a Vitest test whose beforeEach throws is not confirmed, on the host and in the container"
  E2: "a Vitest test whose body fails after a finished beforeEach is confirmed, on the host and in the container"
  E3: "a Vitest run without the harness's report is not credited, and the reason says so"
assumes:
  - A-1
```

AC-3 A failing `setUp` does not confirm a test under pytest or PHPUnit.
```contract
ac: AC-3
ensures:
  E1: "a unittest.TestCase under pytest whose setUp raises is not confirmed"
  E2: "a PHPUnit test whose setUp fails an assertion is not confirmed"
invariants:
  I1: "a failing test body is still confirmed under both runners"
```

AC-4 A pytest or PHPUnit result line behind a prefix is read, and runs that disagree credit nothing.
```contract
ac: AC-4
ensures:
  E1: "a prefixed failing result line beside an unprefixed passing one gives no pass"
invariants:
  I1: "a single unprefixed result line is judged as before"
```

AC-5 After a hand-over, a reviewer's test passes only by running that reviewer's file.
```contract
ac: AC-5
ensures:
  E1: "a hand-over is refused when the receiver holds a test at the same path with other contents, and the refusal names both tests and the call that clears it"
  E2: "a refused hand-over changes no task"
  E3: "a stored test is not credited when other contents than its own or its recorded repair stand at its path"
invariants:
  I1: "a hand-over with the same contents or another path works as before"
```

AC-6 A check that exits 0 is not failed because of text a passing script printed.
```contract
ac: AC-6
ensures:
  E1: "the outputs of the four misread checks of osa round 7 are accepted, on the host and in the container"
  E2: "exit 0 with a real failure summary stays a failure: passed=200 failed=5, 503 assertions 2 failures, a count alone on its line, and the summaries of the known runners"
```

## Stakes
- Never acceptable: this work makes a check or a reviewer's test pass that should not. Such a finding never ships as a known issue.
- Routine scale and workflow: a few builds a day, up to about 20 tasks each, with Node, Vitest (also through Encore) and PHP checks; some builds span several repos.
- Acceptable to ship and fix later: a result that is too strict, a wrong wording, and anything that needs a hand-made state, altered tool output or an unusual operator action.

## Non-goals
- Crediting Jest tests. A Vitest title that quotes a Jest summary (KI-8). Renaming runner labels in a check's record. Running the full test suite: only touched test files run.

## Open items
- Rebase on Spec C and check the cited lines again before the build.

## Ambiguity
Score 6%, threshold 10% (source: default). Weight changes: none. Open: the `setUp` output of pytest and PHPUnit.

## Challenge mode
None
