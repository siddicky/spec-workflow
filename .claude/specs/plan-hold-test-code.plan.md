# Plan: Close a plan hold when only test or helper code is left
> Status: APPROVED by user on 2026-12-28 (override: the review gate was HELD on F-002, PARTIAL; "Approve, fix KI-2 first")

Spec: `.claude/specs/plan-hold-test-code.md` (APPROVED by user on 2026-12-28).

## Context
Paths below without a folder are relative to `plugins/spec-workflow/review-tracker/`.

A reviewer that finds a lane's diff departs from its plan step writes `PLAN: DEVIATES`. Under `hold_policy` `always_back` and `auto_policy`, `record_lane_attest` answers that hold at once. Rule 1 sends the lane back whenever iterations are left (`server/impl.mjs:12810-12812`), also when the same verdict without the PLAN line would have closed the task (`plan_hold.would: "done"`, `:9724-9731`). On the last iteration `always_back` returns the task (rule 4, `:12813`). So a lane whose only open defects are in test or helper code keeps running rounds.

Design choices:
- **The reviewer lists files, the tracker judges them.** The two automatic policies ask for one more line, `DEFECT-FILES:`. A new rule 5 accepts the deviation only when every listed file is test or helper code. Any doubt about the list falls through to today's rules.
- **One new module.** `server/defect-files.mjs` holds the reading of the line and the judgement of the paths. It is pure apart from one `git ls-tree` of the reviewed commit, so it can be tested without a build. `impl.mjs` only calls it.
- **The existing close is reused.** `applyPlanHoldAnswer` with `accept_deviation` and `would: "done"` already closes the task, writes the pending close and adds the regression checks. Rule 5 adds no second way to close.
- **Helper code is found by position, not by name.** `runsTests` (`:1173`) says yes to `python3 src/cli.py tests/data.json`, because it accepts any argument that is a test path. That is too wide here, so the module asks for a script that starts a known test runner.

Load-bearing assumptions:
- The rows of the lane's latest recorded iteration name every check of the task, also the checks of gate findings, which are not in `task.local_checks`. Falsified by P-8.1, whose helper script is named only by a finding check.
- The code that the three guards of `monotonic-gate-convergence` cover does not change. Its lines do move, and each guard's `Coverage.json` stores line numbers, so step 2, the last step that touches `impl.mjs`, renews them. Falsified by `connected-guards-current.test.mjs` under Verification.

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | `origin/main` (0 ahead, 0 behind) | `ee5c99222abe333721414a76f7c3ec1195019923` |

## Service status
| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| TLC (the pinned jar tla2tools 1.7.4 with a local Java 11 or newer) | in service | "In service (Recommended)" (2026-12-28) | the jar is in the local cache, `java -version` gives 27.0.1.1, and `connected-guards-current.test.mjs` passed on this Mac on 2026-12-28 in 121 s; with both in place its runner neither downloads the jar nor starts a container; chat and meeting notes were not searched | the check `connected-guards-current` under Verification; no step's code and no pin |

## Stakes
- Never acceptable: a task closed by the new rule while a listed defect is in product code, or while the reviewer's list is missing or unclear. The defaults also apply (money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone).
- Routine scale and workflow: one operator, a few builds at a time, up to 5 rounds per lane. Reviews that leave only test or helper defects are common.
- Acceptable to ship and fix later: one unneeded extra round, a helper script or test that stays weak and is listed as a known issue, a known-issue entry with poor wording.

## Steps

### Step 1. Rule 5: accept a deviation that leaves only test or helper code
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/defect-files.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/server/test-paths.mjs`, `plugins/spec-workflow/review-tracker/test/defect-files.test.mjs`, `plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs`, `plugins/spec-workflow/review-tracker/test/build-loop-plan-adherence-e2e.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (autoPlanReading :481-498, unsafeHold :500-511, the PLAN prompts :2268-2304, recordedRowClaims :2945, laneTestPaths :7219, testsNotRunOnHead :7492, the PLAN reading :9526-9537, the hold :9723-9751, applyPlanHoldAnswer and the rules :12714-12849, the report's known issues :13498-13501), `plugins/spec-workflow/review-tracker/server/test-paths.mjs` (isTestPath), `plugins/spec-workflow/review-tracker/test/twin-attest.test.mjs` (a build that waits for its attester and is reset for each case)

**The line.** Under `always_back` and `auto_policy` the reviewer's prompt asks, whenever the PLAN line says DEVIATES, for exactly one more bare line before the ATTEST line: `` DEFECT-FILES: `path`, `path` ``. It lists every file that holds the deviation or a defect this review still reports: the file to change, not the file that shows it. Paths are relative to the repo root. The prompt says when the tracker accepts the deviation (each listed file is test or helper code, and the verdict would close the task without the deviation), and that with one product file, or without a clear list, the hold is answered by the policy's other rules as if there were no list. The prompt for `always_back` no longer says that a DEVIATES line waits for the operator. The prompts for `ask` and `ask_timeout` keep every byte.

**Reading it** (`server/defect-files.mjs`, outside the code blocks of REPRO segments, as the ATTEST line is read). The list is usable only when the answer has exactly one line that mentions `DEFECT-FILES`, that line starts with it, and the rest is one or more paths in backticks, separated by commas. A line reference at the end of a path (`:37`, `:37-102`, `:37,77-102`) is dropped. An absolute path, `..`, an empty path, or any other text makes the list unusable. Under `auto_policy` every line with no letter before the word `DEFECT-FILES` (in any case, so also behind `#`, `>`, `*`, `-`, a number, a backtick or blanks) is taken out before `autoPlanReading` counts words, readable or not. So neither a path such as `src/plan/problem.mjs` nor a spelling mistake in the list changes how rules 1 to 4 answer.

**Judging it,** at the reviewed commit, in the lane's repo:
- A path that is not a regular file tracked at that commit (missing, a folder, a symbolic link) makes the list unusable.
- A path is test code when `isTestPath` says so with the run's extra test globs for that repo.
- A path is helper code when a check of the lane's latest recorded iteration executes it to run tests. Rows of a reviewer's own reproductions do not count. The command has to be one simple command: one with `&&`, `||`, `;`, `|`, `&` or a line break outside quotes gives no helper, because another part of it could have run the tests, also through a script of its own such as `npm run verify`. After `VAR=value` words, the script is the program itself when it is a repo path (`./scripts/t.sh`), or the first word after `node`, `python`, `python3`, `bash`, `sh`, `zsh`, `ruby`, `perl` or `php`. Of an interpreter's options only `-B`, `-E`, `-I`, `-s` and `-u` of Python may stand before the script; any other option means no helper. The command has to start a known test runner after the script: directly behind it, or directly behind a `--` word. The runners are the ones `runsTests` knows by name (`TEST_PROGRAM_RE`, `TEST_SUBCOMMAND_RE`), not a test path among the arguments. The two patterns move unchanged from `impl.mjs` to `server/test-paths.mjs`, which both modules import. A command with `$`, a backtick or a parenthesis outside single quotes, or with a `cd` or `pushd`, gives no helper. The words alone do not prove that the script ran the tests, so the row of that check must also have counted at least one executed test (`executed_count`). In a simple command those tests can only come from the script.
- A script that the plan names as product code is never helper code, whatever runs it. A plan names it on a line that starts with `Product files:`, in any step, followed by backticked paths relative to the repo root; in a plan for several repos, the step's `Repo:` says which repo they belong to. The lines are read from the whole plan file of the run, not from the stored step text, which is cut at 12000 characters. When the plan file cannot be read, or no longer has the hash the run was created with, no script counts as helper code. A plan without such a line is judged by the rules above.
- Anything else is product code.
- The PLAN and the ATTEST line are read for files too. A word in them that contains `/` or `.`, without its line reference and surrounding marks, names a tracked file when it equals its path, equals its absolute path in the lane's worktree, or is the end of its path from a `/` on. If a file named this way is product code and not listed, the list is not accepted.

**Rule 5** (`only test or helper code left`, `accept_deviation`) comes before rules 1 to 4, under `always_back` and `auto_policy`, on any iteration. It needs all of these: the hold comes from a DEVIATES line (not from a missing PLAN line), `would` is `done`, the list was accepted, and nothing the tracker measured speaks against the close. Measured doubts are a FLAG answered PROBLEM or left unanswered, a contradicted verdict, an unconfirmed twin or claim, and a test of `testsNotRunOnHead`. The FAILS-CLOSED or FAILS-OPEN rating, a missing rating and `autoPlanReading`'s `unclear` are not measured doubts and do not stop rule 5. Twins, claims and tests are asked again when the hold is answered, as `answerHoldByPolicy` does today. A hold that was recorded under `ask` or `ask_timeout` has no list, so `set_hold_policy` answers it by rules 1 to 4.

`plan_hold` gets `defect_files: {files, accepted, why}`; `why` says in one sentence why a list was not accepted and is null otherwise. It is returned in `plan_hold_answer.hold`. Rule 5 files a `PH-n` entry like rules 2 to 4, with `files`, and its `decision_ref` reads `hold_policy <policy>, rule 5 (only test or helper code left)`. The report's "Plan hold known issues" table gets a `files` column, and its first sentence no longer says that every entry comes from a last iteration. Rules 1 to 4 keep their numbers, texts and results.

Do not change the lines that the guards of `monotonic-gate-convergence` cover in `record_lane_attest`: `:9538-9580`, `:9593-9605`, `:9613-9624`, `:9700-9711`, `:9720-9722`, `:9765-9784`, `:9817-9841`. They may move.

The tests write synthetic review texts. This repo is public: no name, path or text of the build that the spec's cases A and B come from, apart from `scripts/require_tests.py`. `plan-hold-test-code.test.mjs` makes one build and resets it for each case, as `twin-attest.test.mjs` does, so that the whole file runs in seconds. Its checks reach a helper script through a gate finding's check as well as through an acceptance criterion. Each test has a title of its own that names its pin.

Both new test files register their `after` hook before they call `setupTestEnv`, with a comment that says why: Node reads `NODE_TEST_CONTEXT` when a file registers its first hook or test, and `setupTestEnv` deletes it. In the other order the runner reports one entry for the whole file and the harness counts no single test. `twin-attest.test.mjs` has that other order; do not copy it. `build-loop-plan-adherence-e2e.test.mjs` has it too, and with its one test the harness counts none, so this step swaps the two lines there and changes nothing else in that file.

The commands that the tests really run use only programs that the container has (`node`, `bash`, `git`), so no `python3`. The helper script of P-3.3 and P-8.1 keeps its path `scripts/require_tests.py` and is run with `bash`; `python3` commands appear only as text that P-5.1 judges.

Acceptance condition: a hold with `would: "done"` closes by rule 5 when every listed file is test or helper code, and every other hold is answered as before.
Falsifying example: a review that lists `test/value.test.mjs` and names `src/value.mjs` in its ATTEST line closes the task.

### Step 2. Texts and version
Depends on: step 1
Files: `plugins/spec-workflow/review-tracker/server/hold-policy.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/bin/spec-settings.mjs`, `plugins/spec-workflow/review-tracker/README.md`, `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `plugins/spec-workflow/skills/spec-flow/SKILL.md`, `plugins/spec-workflow/skills/spec-settings/SKILL.md`, `plugins/spec-workflow/README.md`, `plugins/spec-workflow/skills/spec-ralplan/SKILL.md`, `docs/plan-format.md`, `docs/development.md`, `.claude-plugin/marketplace.json`, `plugins/spec-workflow/plugin.json`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `plugins/spec-workflow/.codex-plugin/plugin.json`, `plugins/spec-workflow/.antigravity-plugin/plugin.json`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/server/package.json`, `plugins/spec-workflow/review-tracker/server/package-lock.json`, `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`, `.claude/specs/monotonic-gate-convergence.guards/KI-2/Coverage.json`, `.claude/specs/monotonic-gate-convergence.guards/KI-14/Coverage.json`, `.claude/specs/monotonic-gate-convergence.guards/KI-20/Coverage.json`
Builds on: `plugins/spec-workflow/review-tracker/server/hold-policy.mjs` (:1-6), `plugins/spec-workflow/review-tracker/server/impl.mjs` (the descriptions of the hold policy parameter :6157 and of its setter :12077, the comment on the rules :12796-12802), `plugins/spec-workflow/review-tracker/bin/spec-settings.mjs` (HOLD_POLICY_TEXT), `plugins/spec-workflow/review-tracker/README.md` ("Hold policy" :104-109), `plugins/spec-workflow/skills/spec-ralph/SKILL.md` (:254-286), `plugins/spec-workflow/skills/spec-flow/SKILL.md` (:75, :127), `plugins/spec-workflow/skills/spec-settings/SKILL.md` (:22), `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs` (P-7.3), `plugins/spec-workflow/README.md`, `plugins/spec-workflow/skills/spec-ralplan/SKILL.md` (:51-52), `docs/plan-format.md` (:134), `docs/development.md`

Every text that says `always_back` never accepts a deviation, or that rule 1 always applies while iterations are left, now names rule 5 and what it needs. The skill texts for the operator say it in one sentence. `docs/plan-format.md` and the spec-ralplan skill describe the optional `Product files:` line: a plan needs it when the repo's own product is a program that runs tests and a check runs tests through it. In `impl.mjs` only descriptions and comments change. The plugin goes from 0.48.1 to 0.49.0 and the tracker from 1.47.1 to 1.48.0 in every place that names one; P-7.3 of `plan-citation-docs.test.mjs` expects both and the new first release heading. In `review-tracker.mjs` only `SERVER_VERSION` changes. `docs/development.md` gets a row for each new test file. No criterion of its own: the gate reads the texts against the code.

The new lines in `impl.mjs` move the code that the line lists of KI-2, KI-14 and KI-20 name. Once this step's other changes are committed in the lane, `node plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs report <guard folder>` has to say `drift: 0 finding(s)` for each of the three, and `guard-maintain.mjs resync <guard folder>` then writes the new line numbers. Only `lines` and `synced` may change in the three `Coverage.json` files, and no other file of a guard changes. When a report has a finding, the step stops and says so. When a later round changes `impl.mjs` again, the resync runs again.

Acceptance condition: the texts say what the code does, and every version agrees.
Falsifying example: the README still says that `always_back` accepts no deviation.

## Critical files
`server/defect-files.mjs` (new), `server/impl.mjs`.

## Reused utilities
`isTestPath` (`server/test-paths.mjs`), `TEST_PROGRAM_RE` and `TEST_SUBCOMMAND_RE` (`server/impl.mjs:1169-1172`, moved to `server/test-paths.mjs`), `applyPlanHoldAnswer`, `writeHeldClose` and `testsNotRunOnHead` (`server/impl.mjs`), the test helpers `helpers/env.mjs` and `helpers/realign.mjs`.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs` |
| AC-2 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs` |
| AC-3 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs` |
| AC-4 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs` |
| AC-5 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/defect-files.test.mjs` |
| AC-6 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs` |
| AC-7 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs` |
| AC-8 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs` |
| AC-9 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs` |

## Pins
- P-1.1 [AC-1.E1, AC-1.E2] With iterations left, under `always_back` and under `auto_policy`, a DEVIATES review that lists only a test file is answered `accept_deviation` by rule 5, and lane and task are `done`. This holds for a FIXED verdict and for a PARTIAL one whose only reproduction was filed as a note. The task owns the check of a gate finding. The close adds that check once to the merge checks, under the finding's id, and files the reproduction's note; both are named in the test and equal those of the same review with `PLAN: FOLLOWS`.
  Wrong answer: `back_to_plan` by rule 1.
- P-2.1 [AC-2.E1] The same review on the lane's last iteration closes the task by rule 5, under `always_back` and, rated FAILS-OPEN, under `auto_policy`.
  Wrong answer: `return_task`, by rule 4 under `always_back` and by rule 3 under `auto_policy`.
- P-3.1 [AC-3.E1, AC-3.E2, AC-3.I1] A review with `would: "done"` that lists a test file and `src/value.mjs` goes `back_to_plan` by rule 1 with iterations left. On the last iteration it gets rule 4 under `always_back`, and rule 2 or 3 by its rating under `auto_policy`.
  Wrong answer: rule 5 accepts it, because one listed file is a test.
- P-3.2 [AC-3.I1] A review that lists only a test file, while its ATTEST line or its PLAN line names `src/value.mjs:3`, goes back by rule 1.
  Wrong answer: rule 5 accepts it, because only the list is read.
- P-3.3 [AC-3.I1] A check of the task runs its tests through `scripts/require_tests.py`, and a step of the plan has the line `Product files:` with that path. A review with `would: "done"` that lists only this script goes back by rule 1. It goes back too when the plan file is gone.
  Wrong answer: rule 5 accepts it, because the check executes the script to run tests.
- P-4.1 [AC-4.E1] With `would: "done"` and iterations left, rule 1 answers a review with no `DEFECT-FILES` line, with an empty one, with two, with a list marker before it, with a path without backticks, with an absolute path, with `../x`, and with a path that is not tracked at the reviewed commit. `plan_hold_answer.hold.defect_files.why` says why in each case.
  Wrong answer: a list with no usable path counts as one with no product file, and rule 5 accepts it.
- P-5.1 [AC-5.E1, AC-5.E2, AC-5.E3, AC-5.E4] For check rows with one executed test, `scripts/require_tests.py` is helper code for `python3 scripts/require_tests.py a_ -- cargo test`, also with `A=1` before `python3` and with `-B` behind it, and `scripts/t.sh` for `bash scripts/t.sh npx vitest run`. Product code are `src/cli.js` for `node src/cli.js --check`, `src/server.py` for `python3 src/server.py & npx vitest run`, `rust/Cargo.toml` for `cargo test --manifest-path rust/Cargo.toml`, `src/cli.py` for `python3 src/cli.py tests/data.json`, `src/setup.js` for `node --require src/setup.js scripts/t.mjs -- node --test a.test.mjs`, `scripts/x.py` for `cd app && python3 scripts/x.py -- pytest`, `src/cli.js` for `node src/cli.js -- cargo test && npx vitest run` and for `node src/cli.js -- cargo test; npm run verify`, and `scripts/require_tests.py` for its own command when the row has no count of executed tests or counts none.
  Wrong answer: every file that a check command names is helper code.
- P-6.1 [AC-6.E1, AC-6.E2] After a close by rule 5, `impl_status` and `close_impl_run` list one `PH-1` with rule 5, the lane, the task, the listed files and the deviation's text, and the report's table shows the same row with the files.
  Wrong answer: the entry has no files.
- P-7.1 [AC-7.E1, AC-7.E2] The prompt a reviewer gets under `always_back` and under `auto_policy` asks for one bare `DEFECT-FILES:` line with every file that holds the deviation or a remaining defect, names both conditions for accepting the deviation, and says that otherwise the policy's other rules answer the hold. It does not say that a product file or a missing list always sends the task back. Under `ask` and `ask_timeout` the section "Plan adherence" equals the text of the base commit, which the test holds as a literal.
  Wrong answer: the line is asked for under every policy.
- P-7.2 [AC-7.I1] Under `auto_policy` on the last iteration, a FAILS-CLOSED review that lists the product file `src/plan/problem.mjs` is still read cleanly and gets rule 2. The same review gets rule 2 as well with that path outside backticks, with the line written as `## DEFECT-FILES: ...`, `**DEFECT-FILES:** ...` and `1. defect-files: ...`, and without any list.
  Wrong answer: the words in the path make the answer unclear, and rule 3 returns the task.
- P-8.1 [AC-8.E1, AC-8.E2] Case A: a PARTIAL review with no reproduction, every earlier finding answered FIXED and only `scripts/require_tests.py` listed closes the task, when only a gate finding's check runs that script. Case B: the same kind of review that lists the script, two test files and a product file goes back by rule 1.
  Wrong answer: in case A only the checks of acceptance criteria are read, so the script counts as product code.
- P-9.1 [AC-9.E1, AC-9.E2] With only a test file listed, rule 5 is not used while a twin is answered WRONG, a claim is not confirmed, a FLAG is answered PROBLEM, a FLAG is left unanswered in the second review of the same head, or a test taken over from another task has not run on the lane's head. In the case of the unanswered FLAG the verdict is FIXED, the run has neither a review rule nor the monotonic gate, and `would` is still `done`, so that only rule 5's own condition stops the close. With none of these, a FAILS-OPEN rating under `auto_policy` does not stop rule 5.
  Wrong answer: a FLAG left unanswered twice does not stop rule 5.

## Verification
Only the named files run, one per command. The full test suite is not run.

- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-attest.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/handover-closings.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/build-loop-plan-adherence-e2e.test.mjs` after step 1
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/connected-guards-current.test.mjs` after step 2
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`

## Receipts (run once, by hand)
- R-1: after the build has closed, on its last commit and before it is merged, as after the last two builds: the line numbers in the `mirrors:` comments of `Settle.tla`, `Converge.tla` and `Attest.tla` are renewed, digits only, with a diff check; then the replays and mutation runs of KI-14 and KI-20 are made again, with at most one paid Codex call. Until then `mutation-connected.test.mjs` and `handover-guards.test.mjs` are expected to fail, because the content of `impl.mjs` changed. The operator decides whether and when.

## Review record
- Run `r-082ce2a7-0156-426c-9c51-a8929fff8e21`, mode light (adversary, one cycle of 1, strategy review, confirmation scope full). Closed with the gate HELD on revision `0d255da53ec4794b0989319a778fdc7b0b4e668a0c7b095b95fe5107d02352c8`.
- Lanes: 1 (under 3): `codex` verify, lens AC trace + check strength, gpt-6.2-sol. The build's light gate uses the same lane. No failover, no lens in-session. Late findings: none. Escalated rejections: none.
- Override: the operator approved over the held gate on 2026-12-28: "Approve, fix KI-2 first".
- Findings: 7 MAJOR, all about the plan's text and checks, all adopted. F-001, F-003, F-004, F-005, F-006 and F-007 are attested FIXED. F-002 is PARTIAL: `Files: DEFECT-FILES: ...` can still make an auto_policy review unclear on the last iteration. It ships as KI-1.
- Unreviewed residue: the fixes were attested by the reporting lane only, with no confirmation cycle and no blind review.
- After approval, unreviewed: the `Product files:` line (step 1, the last point under "Judging it"; P-3.3; step 2's two texts on it), asked for by the operator; this record and the status line.
- Second edit after approval, approved by the operator on 2026-12-28 ("Approve and build"), not reviewed by a model: build `i-10a0fedb-e8ca-4435-abf6-2505fb2953de` was closed as aborted on 2026-12-28 and restarted on `ee5c9922` (0.48.1), the operator's answer "Restart on new main (Recommended)". Changed: the base and every line reference, the versions, the order of the test setup, no `python3` in the tests, the swap in the e2e file, the resync of the guards' line numbers in step 2, the two `after step` marks and receipt R-1. The rule and the pins are the same.
- Synthesis: `review-run/r-082ce2a7-0156-426c-9c51-a8929fff8e21/review-synthesis-c1.md`.
- Known issues: 2, in `.claude/specs/plan-hold-test-code.known-issues.md`.
