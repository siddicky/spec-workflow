# Plan: Test results are judged right
> Status: APPROVED by user on 2026-12-26

Spec: `.claude/specs/test-result-fixes.md` (APPROVED by user on 2026-12-26).

## Context

A reviewer can attach a failing test (a reproduction) to a rejected task. The build must see it fail once before it counts, and later see it pass. A build judges these tests in a container (`classifyRun`, `server/repro-evidence.mjs:399-447`) or, in every workspace build, on the host (`startRepros` and `finishRepros`, `bin/lane-iter.mjs:907-989`, `:1168-1207`, and the runs of the merged head, `bin/wave-merge.mjs:532`, `:722`). Paths below are relative to `plugins/spec-workflow/review-tracker/`.

What goes wrong today, and how it was seen:
- The host has no Jest rule. `isJestRun` is used by `classifyRun` only (`repro-evidence.mjs:363`, `:405`); `reproVerdict` accepts any run that prints a failure (`lane-iter.mjs:871-904`).
- A Vitest test whose `beforeEach` throws is reported as `1 failed`. Tried on Vitest 2.1.9, 3.2.4, 4.1.11 and 5.1.2: the task result that a reporter gets says `beforeEach: "run"` when the hook never finished and `"pass"` when the body started. A failed `beforeAll` gives skipped tests. An `aroundEach` or a `test.extend` fixture that throws leaves no sign in the hook states (`failure-fixes.evidence/vitest-hook-output.txt`, `vitest-fixture-output.txt`).
- pytest and PHPUnit report a failing `setUp` as a failed test. Tried on pytest 9.2.0, PHPUnit 9 and PHPUnit 12: the printed frames then lie in `setUp`, and a failing body always has a frame in the test's own function. pytest with `--tb=line` or `--tb=no` prints no such frame (`failure-fixes.evidence/setup/`).
- `reportedTestFailure` (`bin/check-delta.mjs:1375-1400`) counts a number before "failures" anywhere in a line. Four passing checks of one merge were refused for the lines quoted in P-6.1.
- A verified test is put back only when no file is at its path; other bytes there are run as if they were the test (`lane-iter.mjs:956-971`). The hand-over moves tests without looking at paths (`server/impl.mjs:4845-4860`).

Design choices:
- **No proof, no credit.** One function, `bodyProof`, says whether a run proves that a test's body ran. The container and the host ask the same function, so they cannot drift apart again.
- **Proof is positive.** For pytest and PHPUnit it is a frame inside the failed test's own function, not the absence of `setUp`. So hooks with other names, base classes and helpers need no list.
- **The tracker's own Vitest reporter, added as flags.** The must-fail twins already add report flags to the same commands (`twinRunner`, `server/test-reports.mjs:170`). A command that cannot take them gives no proof.
- **The failing-count rule changes in one place,** `reportedTestFailure`, which the host and the container share (`check-delta.mjs:1503`, `server/orbstack.mjs:1799`, `repro-evidence.mjs:421`).

## Load-bearing assumptions
- Vitest calls `onFinished` (2.x) or `onTestRunEnd` (3.x and later) with the task tree, and loads a reporter from a path outside the project. Tried on the four versions. Falsified by a real run of the reporter (receipt R-1).
- Spec C (pdd-mutation) has landed (`86e9c5de`, `4cede399`). It changed `lane-iter.mjs`, `repro-evidence.mjs` and `impl.mjs`; every line cited here was checked again on the new base.
- No open build depends on a Jest test or an unproven Vitest test at the time of the update. Where one does, its next run is refused with the reason, and `disposition_repro` retires the test: too strict, and nothing passes wrongly.

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | `feat/failure-fixes` (`4cede399` of `feat/pdd-guards` and the evidence files) | `5614c9e968d65e8694f9b3b73a03d8679f4a0bf3` |

## Service status
| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| OrbStack (local containers, the environment recipe's `tracker` service) | in service | "Confirm all in service (Recommended)" (2026-12-26) | it ran the container receipts of the pdd-mutation build on 2026-12-26 | the build's preflight and container receipts; the tests of steps 1 to 3 use a stand-in for Docker |
| The Encore test environment of iwc-microservices (local containers on this Mac) | in service | "All in service (Recommended)" (2026-12-26) | its test databases last stopped on 2026-12-26 (`docker ps -a`); chat and tickets were not searched | receipt R-1 only, a run by hand; no step, pin or check calls it |
| TLC (the pinned model checker jar, with the local Java) | in service | "Confirm all in service" (2026-12-25, for Spec C) | the guard builds before this one used it | the two guard checks under Verification (`replay-ki14`, `connected-guards-current`) |

## Stakes
- Never acceptable: this work makes a check or a reviewer's test pass that should not. Such a finding never ships as a known issue.
- Routine scale and workflow: a few builds a day, up to about 20 tasks each, with Node, Vitest (also through Encore) and PHP checks; some builds span several repos.
- Acceptable to ship and fix later: a result that is too strict, a wrong wording, and anything that needs a hand-made state, altered tool output or an unusual operator action.

## Steps

### Step 1. Printed text is not a failure count
Depends on: none
Files: `plugins/spec-workflow/review-tracker/bin/check-delta.mjs`, `plugins/spec-workflow/review-tracker/test/printed-failure-counts.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/bin/check-delta.mjs` (reportedTestFailure :1375-1400, maskedFailure :1503), `plugins/spec-workflow/review-tracker/server/orbstack.mjs` (:1788-1799), `plugins/spec-workflow/review-tracker/test/failed-test-counts.test.mjs`

`reportedTestFailure` reads line by line. A line is left out when it is a passing result line: `✔`, `✓`, `√`, or the word `ok` at its start, with or without a number. In every other line a failure count above zero counts only when one of these holds:
- the line is a known runner's summary: the forms the function knows today (`# fail N`, `FAILED (failures=N`, `Failed: N`, PHPUnit's closing line), Vitest's `Tests` row also when no test passed (`Tests  1 failed (1)`, `Tests  3 failed | 1 skipped (4)`), and the JSON reports, unchanged;
- the line holds only counts: one or more `N word` parts with an optional duration and rule characters around them (`3 failures`, `  1 failed`, `1 failed, 2 skipped in 0.02s`). A prefix before them does not hide them: `[...] `, `<name> | ` or a time stamp, the same ones as in step 2;
- the same line also gives a number for passed, passing, tests, assertions, examples, specs, scenarios, steps, checks or total, as `N word`, `word: N` or `word=N`.

A count can stand before its word (`5 failed`) or behind it (`failed=5`, `Failures: 5`); in a list of labelled counts the number belongs to the label before it, as the function's comment says today. PHPUnit's `Tests: N, Assertions: N, ...` is read only at the start of a line or behind such a prefix, so `the log says Tests: 1, Assertions: 1, Failures: 1.` stays no failure (`failed-test-counts.test.mjs:81`). A zero count is never a failure.

Acceptance condition: the four misread outputs pass, and every real summary with a failure still fails with exit 0.
Falsifying example: `passed=200 failed=5` with exit 0 accepted.

### Step 2. A prefixed result line can take a credit away
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/repro-evidence.mjs`, `plugins/spec-workflow/review-tracker/test/prefixed-result-lines.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/repro-evidence.mjs` (CLOSING_LINE, reportedCounts)

`reportedCounts` also collects the pytest and PHPUnit closing lines that stand behind a prefix on their line (`[2/2] `, `web | `, a time stamp). Every closing line, prefixed or not, has to say the same; else no test is counted, as for two unprefixed lines today. When an output has only prefixed lines, the function answers null as today: a prefixed line never gives a credit by itself.

Acceptance condition: a run whose prefixed line reports a failure is not credited by another run's passing line.
Falsifying example: `web | 1 failed in 0.02s` followed by `1 passed in 0.03s` and exit 0 counted as passed.

### Step 3. One judge for "the body ran", used by the container
Depends on: step 2
Files: `plugins/spec-workflow/review-tracker/server/body-proof.mjs`, `plugins/spec-workflow/review-tracker/server/vitest-reporter.mjs`, `plugins/spec-workflow/review-tracker/server/repro-evidence.mjs`, `plugins/spec-workflow/review-tracker/server/repro-container.mjs`, `plugins/spec-workflow/review-tracker/server/orbstack.mjs`, `plugins/spec-workflow/review-tracker/server/test-reports.mjs`, `plugins/spec-workflow/review-tracker/test/body-proof.test.mjs`, `plugins/spec-workflow/review-tracker/test/failed-test-counts.test.mjs`, `plugins/spec-workflow/review-tracker/test/reviewer-no-body-credit.test.mjs`, `plugins/spec-workflow/review-tracker/test/handover-allowed.test.mjs`, `plugins/spec-workflow/review-tracker/test/handover-refused.test.mjs`, `plugins/spec-workflow/review-tracker/test/handover-closings.test.mjs`, `.claude/specs/monotonic-gate-convergence.conformance/KI-14/driver.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/repro-evidence.mjs` (nodeReportContainerScript, isJestRun, classifyRun), `plugins/spec-workflow/review-tracker/server/repro-container.mjs` (runSet), `plugins/spec-workflow/review-tracker/server/orbstack.mjs` (runRepro), `plugins/spec-workflow/review-tracker/server/test-reports.mjs` (twinRunner, vitestFlags), `plugins/spec-workflow/review-tracker/test/failed-test-counts.test.mjs`, `plugins/spec-workflow/review-tracker/test/reviewer-no-body-credit.test.mjs`, `plugins/spec-workflow/review-tracker/test/handover-allowed.test.mjs`, `plugins/spec-workflow/review-tracker/test/handover-refused.test.mjs`, `plugins/spec-workflow/review-tracker/test/handover-closings.test.mjs`, `.claude/specs/monotonic-gate-convergence.conformance/KI-14/driver.mjs`

`body-proof.mjs` exports `bodyProof({ cmd, text, source, file, vitestReport, phase })`, which gives null when the run proves that the test's body ran, and otherwise the reason in words. `file` is the absolute path of the one file that the run judges, links resolved, in the checkout or container where the command ran. Rules, in this order:
1. Jest (`isJestRun`, moved here): never proven. After Jest, a Node run is left as it is today, before any rule below looks at its output: null. A run is Node's when its command starts Node's test runner, when it has Node's own report, or when `source` imports from `node:test`, and its command names none of Vitest, `encore test`, pytest and PHPUnit. What such a test prints changes nothing.
2. Vitest: the command starts Vitest or `encore test`, or the output has Vitest's summary rows (`Test Files` followed by `Tests`) or a JSON report with `numTotalTests` (Jest's own is caught by rule 1), or `source` imports from `vitest`, whatever command started it. (A test without any import, started by a script whose Vitest prints only TAP or JUnit, is not recognised and is judged as today: a known issue.) Proven only by the tracker's own report, complete with its closing line, that holds at least one test of `file` (the report has absolute paths; with links resolved they must be equal, and a path that only ends the same does not count, because Vitest's file argument is a filter and can match other files) and:
   - for a test that has to fail: a failed test for which every hook that Vitest names has the state `pass`. `source` must take its `test` or `it` from `vitest` (an import, or no import at all, for globals) and must not use `.extend(`, `aroundEach` or `aroundAll`, because their failures leave no sign in the hook states;
   - for a test that has to pass: no failed test and at least one passed test.
3. pytest and PHPUnit. A run is theirs when the command names one of them or the output has one of their closing lines, prefixed or not, so a script around them (`make test`, `composer test`) changes nothing. Closing lines that disagree (step 2) prove nothing, for a test that has to fail and for one that has to pass. A test that has to pass needs no more than that. A test that has to fail (`phase` `validate`) is proven by a printed frame `<path>:<line>` whose path is `file` (an absolute path must be equal, links resolved; a relative one must be the end of `file` by whole path parts and never longer) and whose line lies in the function of `source` that a failed test's title names. Titles are read from pytest's failure headings and `FAILED` rows and from PHPUnit's numbered headings; parameters and data set names are cut off. The function of a line is the last `def <name>(` or `function <name>(` at or above it.
4. Everything else: null, judged as today.

`vitest-reporter.mjs` gives the reporter's source, the command with the flags added (`--reporter=<file>`, and `--reporter=default` when the command names no reporter), or null when `twinRunner` finds no place for flags. The reporter writes one JSON line per test (file, title, state, hook states) and a closing line, once, from `onTestRunEnd` or `onFinished`. The report's path is private to the run, and the reporter runs in Vitest's main process, not in the test's.

`classifyRun` takes `source`, `file` and `vitestReport`, and a reason from `bodyProof` makes the run unresolved with no executed test, as Jest's does today. Before the run, `runRepro` reads the test's absolute path, links resolved, with its own exec in the container, and gives it to the judge as `file`; when it cannot, the run is unresolved. It writes the reporter into the run's private folder, runs the command with the flags, and reads the report back with its own exec, as it does for Node's report. `runSet` hands it the stored bytes of the test. Tests that give `classifyRun` a made-up pytest or PHPUnit failure without frames get output with a matching title and frame, taken from the real output in `failure-fixes.evidence/setup/`; what they assert stays. That includes the stand-in answers of `handover-allowed.test.mjs`, `handover-refused.test.mjs` and `handover-closings.test.mjs`, and the failing answer in the driver of the KI-14 replay, whose title and frame have to fit each stored test. Two tests in `failed-test-counts.test.mjs` (:255-265) expect that Vitest's JSON report alone confirms a test: they now expect unresolved with the missing report as the reason, and the count that `checkResult` gives stays.

Acceptance condition: a failure before the body is unresolved with a reason that names it, and a failing body is confirmed, for all three runners.
Falsifying example: a Vitest report with `beforeEach: "run"` confirmed because the summary says `1 failed`.

### Step 4. The host asks the same judge
Depends on: step 1, step 3
Files: `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs`, `plugins/spec-workflow/review-tracker/bin/wave-merge.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/host-body-proof.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs` (nodeReportEnv, runCheck, reproVerdict, startRepros, finishRepros), `plugins/spec-workflow/review-tracker/bin/wave-merge.mjs` (withCommandOracle, runCheckRow and the two runAll of the merged head), `plugins/spec-workflow/review-tracker/server/impl.mjs` (reproMergeRows :7582-7609), `plugins/spec-workflow/review-tracker/server/body-proof.mjs`, `plugins/spec-workflow/review-tracker/server/vitest-reporter.mjs`

- `runCheck` gets an option for the Vitest reporter. With it, the reporter is added where the command takes it, and the run returns `vitestReport`; the report's temporary folder is removed as Node's is. `startRepros` and `finishRepros` ask for it. The merge asks for it on the merged head for every command that a reviewer's test names. Entries with the same command share one run there, so the commands are collected before the first run, as `oracleByCommand` is, and the report is there whichever entry starts the run. Baseline and attribution runs do not need it.
- `reproVerdict` asks `bodyProof` before it answers `ok`, with the stored source. A reason rejects the proposed test, and the reason reaches the next builder in "Defects a reviewer described that could not be kept as a check" (`lane-iter.mjs:1009-1014`), as for every other rejected test.
- `reproMergeRows` gives every entry of `repros` its test's `file` and stored source, also when the command is already a merge check and the entry is added to that row.
- `finishRepros` and the merge ask it for each run of a reviewer's test, as a test that has to pass; the merge asks once per entry of `repros`, with that entry's file in the merged checkout, and one reason refuses the row. A reason makes the row `acceptance_valid: false` with the reason. A plan's own check that is no reviewer's test is not asked.

Acceptance condition: a workspace build does not confirm or credit a test whose body did not run or whose result lines disagree, at the first try, a later try and the merge.
Falsifying example: a passing Jest run at the merge that credits a reviewer's test.

### Step 5. A reviewer's test runs only as that reviewer's file
Depends on: step 4
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs`, `plugins/spec-workflow/review-tracker/bin/wave-merge.mjs`, `plugins/spec-workflow/review-tracker/test/same-path-tests.test.mjs`, `.claude/specs/monotonic-gate-convergence.guards/KI-2/Coverage.json`, `.claude/specs/monotonic-gate-convergence.guards/KI-14/Coverage.json`, `.claude/specs/monotonic-gate-convergence.guards/KI-20/Coverage.json`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (testsLostByHandOver, closeTask, writeReprosFile, applyReproResults, reproMergeRows, the refusals of resolve_task), `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs` (startRepros, finishRepros), `plugins/spec-workflow/review-tracker/bin/wave-merge.mjs` (runCheckRow and the two runAll of the merged head), `plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs` (resync :27-34)

- `resolve_task` with `landed_by` or `superseded_by` is refused, among the refusals that stand before anything is written, when two `proposed` or `verified` tests that would stand on the receiver after the call have the same `file` and different `content_sha256`. That covers a test of the receiver and one that arrives, and two that arrive together (a task and its repair, or a bundle). The message names both tests as `T-n/R-n` with the path, and `disposition_repro` as the call that retires one of them. Gate closings hand no test over and are not touched.
- The tracker keeps the digest of each recorded edit of a test's file (`final_sha256` of the try) beside the edit, and gives the runner and the merge rows the digests it knows: the stored test's own and those of its recorded edits. For an edit recorded before this change the digest is read from the stored outcome of that try when it is still there. When it is not, only the stored test's own bytes are accepted, and the refusal names `disposition_repro`.
- `startRepros` (a verified test whose file is already there) and the merge compare the file with these digests before they run the command. A merge row that several tests share has the digests of each and is refused when the file does not fit one of them. Other bytes: the file is left alone, the command is not run for that test, and its row is `acceptance_valid: false` with `<path> does not hold the test T-n/R-n`.
- The code that the line lists of KI-2, KI-14 and KI-20 name keeps its text (`closeTask`'s hand-over, `testsLostByHandOver`, `whyTestsWouldNotRun` and the named parts of `record_lane_iteration` and `record_lane_attest`): the new refusal and the digests stand beside it. Steps 4 and 5 move its lines, so `guard-maintain.mjs resync` writes the new line numbers once this step's code is committed. When a covered text itself had to change, the step stops and says so. A later repair of `server/impl.mjs` runs it again.
- The stored replay and mutation results of KI-14 and KI-20 belong to the old content of `server/impl.mjs` and of KI-14's driver. They are made again once, after the build has closed (receipt R-4), not by a step. Until then `mutation-connected.test.mjs` fails with `not run on this version`; that is expected and no defect of a step.

Acceptance condition: no test is credited by a run of another reviewer's file, through a hand-over, a later lane or a merge.
Falsifying example: two tasks hold `test/bug.test.mjs` with different contents, one takes over the other, and one passing run settles both.

### Step 6. Texts and version
Depends on: step 5
Files: `plugins/spec-workflow/review-tracker/README.md`, `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `plugins/spec-workflow/README.md`, `.claude/specs/handover-fixes.known-issues.md`, `docs/development.md`, `.claude-plugin/marketplace.json`, `plugins/spec-workflow/plugin.json`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `plugins/spec-workflow/.codex-plugin/plugin.json`, `plugins/spec-workflow/.antigravity-plugin/plugin.json`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/server/package.json`, `plugins/spec-workflow/review-tracker/server/package-lock.json`, `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/README.md` (the texts on reproductions, :138-140), `plugins/spec-workflow/skills/spec-ralph/SKILL.md` (:105-107, :212), `plugins/spec-workflow/README.md`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `.claude/specs/handover-fixes.known-issues.md`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (SERVER_VERSION :112), `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs` (P-7.3 :105-118), `docs/development.md` (the table of test files)

The two texts on reproductions say which runs prove a body (Node, Vitest with the reporter, pytest and PHPUnit with frames), that Jest never does, on the host too, and that a hand-over is refused for two tests at one path. The release notes name the changed count rule with one line that no longer counts. The plugin goes from 0.47.0 to 0.48.0 and the tracker from 1.46.0 to 1.47.0 in every place that names one; P-7.3 of `plan-citation-docs.test.mjs` expects both and the new first release heading. In `review-tracker.mjs` only `SERVER_VERSION` changes. `docs/development.md` gets a row per new test file. KI-5, KI-6, KI-7, KI-13 and KI-15 of handover-fixes get the status `fixed by test-result-fixes on <date>`. No criterion of its own: the gate reads the texts against the code.

Acceptance condition: the texts say what the code does.
Falsifying example: the README still says that a workspace build credits a Jest test.

## Critical files
`server/body-proof.mjs` (new), `server/repro-evidence.mjs`, `bin/lane-iter.mjs`, `bin/check-delta.mjs`, `server/impl.mjs`.

## Reused utilities
`twinRunner` and its flag reading (`server/test-reports.mjs`), `isJestRun`, `nodeReportContainerScript`, `reproTarget`, the test helpers `helpers/env.mjs` and `helpers/realign.mjs`.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 4 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/host-body-proof.test.mjs` |
| AC-2 | 3, 4 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/body-proof.test.mjs plugins/spec-workflow/review-tracker/test/host-body-proof.test.mjs` |
| AC-3 | 3, 4 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/body-proof.test.mjs plugins/spec-workflow/review-tracker/test/host-body-proof.test.mjs` |
| AC-4 | 2, 3, 4 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/prefixed-result-lines.test.mjs plugins/spec-workflow/review-tracker/test/host-body-proof.test.mjs` |
| AC-5 | 5 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/same-path-tests.test.mjs` |
| AC-6 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/printed-failure-counts.test.mjs` |

## Pins
- P-1.1 [AC-1.E1] In a real workspace build, a reviewer's proposed Jest test whose hook throws is rejected at the next try, and that try's prompt shows the finding with the reason that names Jest.
  Wrong answer: the test is verified and becomes a check of the try.
- P-1.2 [AC-1.E2] In a workspace build that holds a confirmed Jest test from an older tracker, a try and a merge in which the Jest command passes both refuse the row with the Jest reason.
  Wrong answer: the merge row passes on exit 0.
- P-1.3 [AC-1.I1] In the same kind of build, a reviewer's Node test with a failing body is verified at the next try, and its row passes once the code is repaired. The same holds, on the host and in the container, for a Node test that prints a JSON text with `numTotalTests`, Vitest's summary rows or two pytest closing lines that disagree.
  Wrong answer: the test is rejected for want of proof.
- P-2.1 [AC-2.E1] A Vitest report with a failed test and `beforeEach: "run"` is not confirmed, by `classifyRun` and, with a stand-in `vitest` program that loads the reporter it is given and hands it that result, by a try on the host. The same holds for a failed test in a source that uses `.extend(`, `aroundEach` or a `test` imported from another module, and for a failed body in another file than the reviewer's, also one whose path ends the same (`other/test/bug.test.ts` beside `test/bug.test.ts`). A script that starts Vitest with only a TAP reporter is unresolved for want of a report, because the test's source imports from `vitest`. In the container the whole way is run with the stand-in for Docker, `runSet` to receipt: a hook failure, a failing body and a missing report, each in a run of its own, where the report reaches the judge only through the flags and the read-back, and the test's absolute path only through its own exec: without an answer to that exec the run is unresolved.
  Wrong answer: the failed count alone confirms it, or the container run leaves out the flags.
- P-2.2 [AC-2.E2] A failed test with `beforeEach: "pass"`, and one without hooks, is confirmed on both ways, with Vitest's real console text (`Tests  1 failed (1)`). After the repair the same test passes and is credited on the host, at the next try and at the merge, also when a Verification entry with the same command starts the run. The merge rows come from the tracker's own assignment. At a try and at the merge, a run whose only passing test is in another file with the same path ending credits nothing. The reporter gives the same answer through `onFinished` and through `onTestRunEnd`.
  Wrong answer: every Vitest failure is unresolved, or no passing run on the host has a report.
- P-2.3 [AC-2.E3] A Vitest run is unresolved with a reason that names the missing report, failing and passing, when the command cannot take the flags (`npm test`), when Vitest prints its JSON report, started directly or by an npm script, when the report is missing, and when it lacks its closing line.
  Wrong answer: the passing run without a report is credited.
- P-3.1 [AC-3.E1] pytest's recorded output for `A.test_a`, whose `setUp` raises through a helper, is unresolved, in the long and the short form. With `--tb=line` and `--tb=no` a failing body is unresolved too, and so is the `setUp` failure when a script starts pytest. A try on the host gives the same answer for the `setUp` failure.
  Wrong answer: `1 failed` confirms it.
- P-3.2 [AC-3.E2] PHPUnit's recorded output for `testHooked`, whose `setUp` fails an assertion in a helper, is unresolved, in the container and at a try on the host.
  Wrong answer: `Failures: 1` confirms it.
- P-3.3 [AC-3.I1] The recorded outputs of `B.test_b` and `testBody` are confirmed, and an output that holds one test of each kind is confirmed by the one whose body failed. A parametrised pytest test and a PHPUnit test with a data set are confirmed too. A frame of another file with the same path ending confirms nothing: an absolute one under another folder, and a relative one that is longer than the test's own path in its checkout. A try on the host confirms `B.test_b` and `testBody` as well.
  Wrong answer: any frame in `setUp` refuses the whole run.
- P-4.1 [AC-4.E1] `web | 1 failed in 0.02s` beside `1 passed in 0.03s` with exit 0 is unresolved with 0 tests counted, in both orders and both phases; the same with `1 error` and with `1 skipped` behind the prefix, and for PHPUnit's closing line behind `[2/2] `. With exit 1, a prefixed `1 passed` beside an unprefixed failure whose body has its frame is unresolved with 0 tests counted too.
  On the host, for both runners: the disagreeing lines confirm nothing at the try that proposes the test, and credit nothing at a later try and at the merge, where the reason names the disagreement.
  Wrong answer: only the word failed at exit 0 is noticed, and one test stays counted, or the host credits `web | 1 skipped in 0.02s` beside `1 passed in 0.03s`.
- P-4.2 [AC-4.I1] One unprefixed closing line is judged as today, passing and failing, and an output that has only a prefixed passing line gets the same answer as before the change.
  Wrong answer: a prefixed passing line alone is credited.
- P-5.1 [AC-5.E1, AC-5.E2] In a workspace build, T-1 and T-2 hold tests at the same path with different contents. `resolve_task` T-2 in favour of T-1 is refused with `landed_by` and `superseded_by`; the message names both tests, the path and `disposition_repro`, and the bytes of the state file are unchanged. The same refusal comes when two tests of one path arrive together from a task and its repair. After one test is retired the call is accepted.
  Wrong answer: the tests are moved and the call then fails.
- P-5.2 [AC-5.E3] A verified test whose path holds other bytes is not run and its row is refused, at a later try and at the merge; the file keeps its bytes. With the bytes of an edit that a try recorded, it runs and is credited. In a build resumed from the state of the older version, an edited test runs with the bytes that the stored outcome of its try names; other bytes, and any but the test's own when that outcome is gone, are refused at a try and at the merge. A merge row that two tests with one command share is refused when the file fits only one of them.
  Wrong answer: any file at the path is run for the test, or an edit from before the update switches the comparison off.
- P-5.3 [AC-5.I1] The same hand-over is accepted when the contents are equal and when the paths differ, and the receiver's next try runs the test.
  Wrong answer: every hand-over of a test is refused.
- P-6.1 [AC-6.E1] Outputs with these lines and a passing summary are accepted with exit 0, by `checkResult` and by a container check: `ok   the sweep ran 26 failures`, `ok   each of the 3 failures is logged once`, `osa.takedown_sync_run marked=0 hidden=0 restored=1 failed=1`, `osa.emails_run claimed=1 failures=1`.
  Wrong answer: only the lines that start with `ok` are left out.
- P-6.2 [AC-6.E2] Each of these lines is put beside an otherwise accepted run (a clean TAP summary with a passed test, exit 0; without the line it is accepted). With it the run is refused, on both ways, and the reason names the failure and not a missing count: `passed=200 failed=5`, `failed=5 passed=200`, `503 assertions, 2 failures`, `Tests: 2 failed, 3 passed, 5 total`, `3 failures` alone, `  1 failed` alone, `1 failed, 2 skipped in 0.02s`, `12 examples, 2 failures`, `# fail 1`, `FAILED (failures=1)`, `Tests: 1, Assertions: 1, Failures: 1.`, `Failed: 1`, `web | 1 failed in 0.02s`, `api_1  |   1 failing`, `[1] 3 failures`, and Vitest's rows `Test Files  1 failed (1)` with `Tests  1 failed (1)` or `Tests  3 failed | 1 skipped (4)`. A JSON report with `numFailedTests: 1` as the whole output is refused too.
  Wrong answer: exit 0 is trusted.

## Verification
Only the named files run, one per command; a criterion that several steps deliver names the file of each. The full test suite is not run.

- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/check-delta.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/failed-test-counts.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/reviewer-no-body-credit.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/handover-refused.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/handover-allowed.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/handover-closings.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-ki14.test.mjs` after step 5
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/connected-guards-current.test.mjs` after step 5
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`

## Receipts (run once, by hand)
- R-1: the reporter that step 3 ships, run through its flags in real Vitest projects of the versions 2 to 5 with `failure-fixes.evidence/vitest-hook-cases.txt`; each case selected and run by itself, hook failures unresolved, body failures confirmed, both results noted per version. And once, hook and body apart, through `encore test` in the iwc-microservices container.
- R-2: the judge of step 3 on fresh real output of pytest and PHPUnit 9 and 12 with the files in `failure-fixes.evidence/setup/`.
- R-3: `reportedTestFailure` on the four logs of osa round 7 (`waves/w7/mcheck-5`, `-6`, `-7`, `-54`): no failure.
- R-4: after the build has closed, on its last commit and before it is merged: `guard-replay.mjs` and then `guard-mutate.mjs` for KI-14 and KI-20, and the new result files committed. KI-20 had two changes that only a review settles, so it needs one paid Codex call (`--review`); KI-14 had none. Then `mutation-connected.test.mjs` passes. Recording the guards again is the operator's decision and no part of this.

## Review record
- Run `r-a6bc48a2-beae-4034-98e5-46f16cd118c9`, mode adversary, confirmation scope diff, 3 of 3 cycles, all with the strategy review. Closed with the gate OPEN on revision `013b5e24a0a1fb70348f4444a76c225a3539e0c141d40566d3eeefcbb858c38a`.
- Lanes: 2 (under 3): `codex` verify (gpt-6.3-astra) and `claude-blind` discover (claude-fable-5-2, the vendor of the plan's author). No failover, no lens in-session. Escalated rejections: none.
- Late finding, reported outside the reviewed changes, fixed and attested FIXED: F-016 MAJOR (the host did not notice result lines that disagree).
- Not reviewed blind: the edits after the third cycle's review (F-021 MAJOR, F-022 to F-026). Codex attested F-021, F-023, F-024 and F-026 on the final text; F-022 (how receipt R-1 is run) was not attested.
- After approval this record and the status line were added.
- After Spec C landed (2026-12-27), unreviewed: cited lines and research base moved to `4cede399`; step 5 and R-4 say when the stored replay and mutation results are made again; step 6 lists every file that names a version, because P-7.3 of `plan-citation-docs.test.mjs` compares them all, and that test is a regression check now. No pin and no criterion changed. The operator approved these edits with the build's Go on 2026-12-27.
- Syntheses: `review-run/r-a6bc48a2-beae-4034-98e5-46f16cd118c9/review-synthesis-c1.md`, `-c2.md`, `-c3.md`.
- Known issues: 1, in `.claude/specs/test-result-fixes.known-issues.md`.
