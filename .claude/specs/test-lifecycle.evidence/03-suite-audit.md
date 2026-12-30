# Suite audit: spec-workflow review-tracker tests

Worktree `test-lifecycle` at b8d4f686, 2026-12-29. Paths without a prefix are under `plugins/spec-workflow/review-tracker/`.

Labels:
- **MEASURED**: counted or timed from git, files, build logs or a sample run.
- **ESTIMATED**: derived with an assumption that is stated.
- **STATIC**: from reading or pattern-matching source. Nothing was run to prove it.

No full suite and no mutation sweep was run. Every "redundant" claim below is therefore STATIC.

## Headline findings

1. The suite is 203 files and 33,550 lines (MEASURED). It was cut to 21 files on 2026-12-24 (ec18744e; 771 JavaScript test files on 12-19) and was back at 202 by 12-28. 176 of 206 test files added since then came in build-lane commits (MEASURED, `git log --diff-filter=A`).
2. In six git-heavy files, time summed over synchronous git calls equals 39 to 55% of the file's duration (MEASURED, sample, under load; a share of wall time only as far as calls did not overlap). One file starts up to 5,565 git processes.
3. Twin control and confirm runs and mutation before and after runs execute unchanged code. In the one audited build that had twins and mutation, that was 2.46 of 6.05 check hours (MEASURED, summed process time).
4. In that build the harness took a median 29 minutes (maximum 49) per lane try after the executor finished. In the other seven the median was at most half a minute (MEASURED from recorded timestamps).
5. Across eight builds, 1.59 h of 19.0 h of logged check time re-ran checks that had already passed on the same tree in an earlier attempt of the same wave merge (MEASURED).
6. One test is red at HEAD: `test/plan-citation-docs.test.mjs` P-7.3 (MEASURED). It expects the newest release notes to be 0.49.0 and finds 0.50.0. Build logs show this file run 54 times as a check (MEASURED).

## 1. Size

| Item (HEAD b8d4f686) | Files | Lines | Label |
|---|---|---|---|
| Test files `test/*.test.mjs` | 203 | 33,550 | MEASURED |
| `test(`/`it(` lines, including some inside fixture template strings | - | 1,398 | STATIC |
| Executed cases, 75 files with build history | 75 | 1,877 executed for 1,073 such lines | MEASURED |
| Executed cases, whole suite | 203 | about 2,400 | ESTIMATED (same 1.75 ratio) |
| Helpers `test/helpers` | 6 | 1,063 | MEASURED |
| Fixtures `test/fixtures` | 11 | 458 | MEASURED |
| `server` | 52 | 41,845 | MEASURED |
| `bin` | 27 | 11,138 | MEASURED |
| `companions` | 16 | 4,488 | MEASURED |
| `hooks` | 1 | 3 | MEASURED |

The suite also tests scripts under `skills/*/scripts` (spec-guard among them), outside `review-tracker`; that tree is about 12,600 lines of `.mjs` and `.sh` (MEASURED). The only other test files in the repo are two under `orca-plugin/test`.

The earlier claim for ee5c9922 (202 files, 33,420 lines) is exact (MEASURED).

Growth, counting `*.test.[cm]?[jt]s` under `test/` (MEASURED):

| Point | Files | Lines | server + bin lines |
|---|---|---|---|
| 2026-11-28 | 123 | 9,788 | 22,034 |
| 2026-12-05 | 504 | 58,249 | 30,410 |
| 2026-12-12 | 689 | 80,403 | 36,319 |
| 2026-12-19 | 771 | 98,032 | 41,577 |
| 2026-12-24 after ec18744e | 21 | 3,159 | 46,430 |
| 2026-12-28 ee5c9922 | 202 | 33,420 | 52,451 |
| HEAD | 203 | 33,550 | 52,983 |

The older points also had shell suites that this glob does not count.

Test lines against code lines changed per finished build (MEASURED, `bin/cycle-health.mjs collect --all`, added plus deleted, data and docs excluded):

| Build (run8) | Test | Code | Ratio |
|---|---|---|---|
| pdd-mutation (fba44e23) | 13,923 | 4,695 | 3.0 |
| pdd-guards (275bc97f) | 7,221 | 2,965 | 2.4 |
| pdd-trace (3019b373) | 8,176 | 3,113 | 2.6 |
| handover-fixes (d34cb923) | 2,448 | 226 | 10.8 |
| failure-fixes (837b6610) | 3,068 | 1,129 | 2.7 |
| rattle-s6 (0477ecae) | 3,232 | 776 | 4.2 |
| build-close-fixes (dc4b37ce) | 2,004 | 343 | 5.8 |
| monotonic-gate-convergence (2f9fd0d0) | 5,253 | 730 | 7.2 |

What these builds do not cover: only build-close-fixes has twins and mutation. Monotonic predates the 2026-12-24 suite. None ran under 0.49.0 or 0.50.0 test discipline, so this is not evidence about the current prompts. Container check durations are not in the logs (repro logs apart). Executors' own test runs inside a try are not logged.

## 2. Cost

### Sample

Chosen by stratum: smallest, parser table, fake-docker and container receipts, docs, end-to-end build, in-process server, CLI spawn, git-heavy, lane-driving, largest, slowest in history. Each file was searched by pattern first for Rex, model CLIs, Docker, `~/.config` and live run folders. `HOME` pointed at a scratch folder, `REVIEW_TRACKER_REX=0`, `SPEC_ROUTING=off`, plain `node --test --test-reporter=spec <file>`, one at a time, with a child-process tracing preload that adds some overhead.

All durations are ESTIMATED: the machine had 18 cores and load 17 to 55 from other builds.

| File | s | load at start | git processes | all processes | s in sync git | History median s (n) |
|---|---|---|---|---|---|---|
| flagged-directory-option | 0.34 | 17 | - | - | - | none |
| pin-twin-emphasis | 0.23 | 18 | 0 | 2 | 0 | none |
| failed-test-counts | 0.89 | 18 | - | - | - | 0.6 (14) |
| printed-failure-counts | 3.4 | 18 | - | - | - | 2.6 (15) |
| plan-citation-docs (1 red) | 0.26 | 21 | - | - | - | 0.14 (60) |
| build-loop-e2e | 11.9 | 47 | 348 | 385 | 6.5 | 6.9 (20) |
| plan-citation-verdict | 134 | 45 | 3,266 | 3,298 | 62 | 77 (13) |
| guard-changes | 17.0 | 25 | 150 | 393 | 1.6 | 14 (12) |
| cheat-list | 151 | 46 | 2,519 | 2,918 | 72 | 44 (20) |
| review-rule | 126 | 25 | 4,000 | 4,535 | 65 | 61 (19) |
| twin-iteration | 283 | 40 | 3,918 | 4,900 | 112 | 88 (33) |
| handover-allowed | 216 | 29 (55 at end) | 5,565 | 6,415 | 114 | 95 (26) |

"-" means the tracer recorded nothing. All counts are lower bounds: the tracer misses processes started by shell scripts and by promisified `execFile`, and sync time excludes async git.

12 files, 17 invocations, 1,038 s in all (MEASURED). `build-loop-e2e`, `plan-citation-verdict` and `cheat-list` first failed (7.6, 20 and 52 s), and `build-loop-e2e` again without the tracer (13.6 s). The error was read for `build-loop-e2e`: I had set `TMPDIR` inside the agent scratchpad, which the tracker refuses (`server/review-tracker.mjs:1816`). For the other two the same cause is inferred. All three passed with the default `TMPDIR`; the table shows the passing runs. `plan-citation-docs` was run twice (0.26 and 0.31 s) to read its failure.

Programs recorded across all traces: git 23,064, ps 1,438, sh 1,026, node 439, npm, python3, go and rustc 123 each, docker 47 (MEASURED). No `rex`, `claude` or `codex`. The docker calls are taken to be the fake docker, which the test helper puts first on PATH (inferred from `test/helpers/realign.mjs:207`).

### Where the time goes

- **Git**: summed sync git time over file duration is 39% (twin-iteration) to 55% (build-loop-e2e) in the six git-heavy files (MEASURED under load; summed over every traced process). `guard-changes` is 9%.
- **Setup share**: not separable from test work with what exists. Repo creation is visible: `plan-citation-verdict` does 85 `init` and 85 `commit` for 85 tests, roughly 425 of 3,266 git calls (13%, ESTIMATED at five commands per repo, `test/helpers/env.mjs:65`).
- **`ps`**: 92 to 568 `ps` starts in the lane-driving files (MEASURED), probably from liveness checks (there are several call sites, for example `companions/_shared/process-tree.mjs:77`; the caller was not traced).
- **Server processes**: none. 43 files import `server/review-tracker.mjs` in-process (STATIC); `node --test` gives each file its own Node process. Lane and merge steps start more Node processes (up to 76 in one file, MEASURED).
- **Git wrapper**: `/usr/bin/git` costs 12.3 ms per call against 5.9 ms for the binary under `git --exec-path` (MEASURED, 100 calls each, load about 35). `putRealGitFirstOnPath` exists (`test/helpers/env.mjs:52`) and only 4 files use it (STATIC).

### Static counts over all 203 files (STATIC)

| Trait | Files | Call sites |
|---|---|---|
| Creates a repo through a helper | 65 | 128 |
| Raw `git init` outside the helpers | 2 | - |
| Starts child processes itself | 49 | 104 |
| Calls git itself | 35 | 183 |
| Uses fake docker | 36 | 72 |
| Uses `helpers/env.mjs` | 102 | - |
| Uses `helpers/realign.mjs` | 43 | - |
| Uses no helper | 96 | - |

Shared helpers: `env.mjs` (isolated HOME and state, `initGitRepo`), `realign.mjs` (`makeRepo`, `createNewRulesBuild`, lane drivers, fake docker), `plan-review.mjs`, `replay-connected.mjs`, `replay-guard.mjs`, `mutation-guard.mjs`. There is no persistent server and no repo template: every `makeRepo` runs `init`, `config`, `add` and `commit` again. About 15 files define their own `startRepo`/`startBuild` style function.

### Historical per-file durations

75 of 203 files have green single-file runs in the build logs. Their medians add to 2,383 s, and the top 20 are 65% of that (MEASURED, recorded under build load). The other 128 files (9,219 lines) have no record, so the serial time of the whole suite is at least about 40 minutes of that kind of time (ESTIMATED).

## 3. Duplication and shape

### Verified duplicates (read, STATIC)

| Smaller file | Covered by | Evidence |
|---|---|---|
| `test/flagged-directory-option.test.mjs` (4 cases) | `test/flagged-check-across-repos.test.mjs:355-361` | same four command strings, same pure function `commandRunsFile` |
| `test/flagged-workspace-parent-option.test.mjs` (3) | same file `:364-370` | same three strings |
| `test/flagged-quoted-expansion.test.mjs` (4) | same file `:372-379` | same four strings |
| `test/all-prefixed-disagreement.test.mjs` | `test/prefixed-result-lines.test.mjs:52-58` | same pytest and PHPUnit lines, both orders, both phases, exit 0 and 1. The larger test passes `file`, `source`, `timedOut` and `killed` to `classifyRun`; the small one omits them |
| `test/twin-junit-invalid-characters.test.mjs` | `test/twin-refusals.test.mjs:530-539` | `\u001b[31m` and `&#0;` are both in the forbidden list |

The flagged cases use the same workspace and file (`FROM_API`, `test/t.test.mjs`, `flagged-check-across-repos.test.mjs:29` and `:316`). All five small files are also on `cycle-health`'s GOES lists (below).

Proof needed before removal: a targeted change in `commandRunsFile`, `classifyRun` or `readJUnit` that the small file catches must also be caught by the larger one. For `all-prefixed`, also that the omitted arguments change no verdict.

### Same function, one file per input class (STATIC)

- `test/pin-twin-*.test.mjs`: 16 files, 454 lines. Those read call `pinLines`, `parsePlan` or `planTwinProblems` on a generated plan, each with its own copy of the plan template (`pin-twin-duplicate-id.test.mjs:5`, `pin-twin-value-emphasis.test.mjs:6`, `pin-twin-emphasis.test.mjs:6`). Different inputs, so not redundant. One table would hold them.
- Runner-summary family on `bin/check-delta.mjs`: 19 files, 788 lines including `printed-failure-counts.test.mjs` (269). The others hold a few rows each behind the same wrapper, for example `doctest-failure-summary`, `relayed-failure-summaries`, `relayed-nix-runner-summary`, `nix-build-log-failure-counts`, `failed-label-log-text`, `qualified-failure-counts`. Some rows repeat (`qualified-failure-counts` rows `mail.delivery.*` also sit in `printed-failure-counts`, "a word that is only a part of a field name").
- `test/replay-ki2`, `ki14`, `ki20`: the same "P-8.5" structural tests over three guards.
- `test/mutation-claim-hidden-answer` and `mutation-claim-resumed-family` share a fixture of about 20 lines; the behaviours differ.

### Tests of prompt text, docs or release state (STATIC)

12 files, 619 lines, 36 tests: `handover-instructions`, `handover-instructions-conditions-regression`, `handover-guide-conditions-repro`, `handover-jest-retirement-guidance`, `handover-jest-upgrade-repro`, `mutation-claims-readme-repro`, `mutation-instructions`, `guard-instructions`, `replay-instructions`, `replay-instructions-blocked-recovery`, `replay-instructions-refresh-visible-evidence`, `plan-citation-docs`.

Two kinds are mixed:
- **Contract**: commands, JSON shapes and placeholders that code or an agent must reproduce (`guard-instructions` placeholders against `reviewSkeleton`, `replay-instructions` command and view keys).
- **Frozen history**: `handover-jest-upgrade-repro:7` and `handover-jest-retirement-guidance:6` regex one bullet of the 0.46.1 release notes. `plan-citation-docs.test.mjs:105-119` hard-codes 0.50.0, 1.49.0 and the previous heading; 12 commits touch this file and it is red now. `handover-instructions.test.mjs:81-86` asserts which rows of a `.claude/specs` known-issues file name a fix.

### Repo-state and self-dogfood checks

`connected-guards-current`, `guard-conformance-current`, `mutation-connected` and `replay-ki*` run guards recorded in this repo against this repo's code (`connected-guards-current.test.mjs:44-57`). They can find real drift. Whether they belong in the unit suite or a separate gate is a design question, not a redundancy.

### Own fixture only, and internals

- I found no file that only asserts its own fixture. I did not read all 203 files, so this is not a proof of absence.
- Tied to internals: 7 files call `registerImplTools` with a hand-built state, some mocking `fs.readFileSync` (`mutation-claim-hidden-answer.test.mjs:30`, `mutation-claim-resumed-family.test.mjs:22`). They are fast and break when the state shape changes.

### Cheaper level

`plan-citation-verdict`, `review-rule`, `handover-*`, `cheat-list`, `flagged-check-across-repos` and `unusable-push-address` drive real repos and builds to check a decision. Where the decision is a function of tracker state or command text, a stubbed-state or pure-function table would cost a fraction. Keep one real path per behaviour. Which cases qualify has to be established per test.

### What caught twins and mutants

Only build-close-fixes recorded this (MEASURED). Over all iterations it has 44 twin rows (41 rejected, 3 unchecked), and 91 caught and 4 survived mutant rows. In the final evidence's 69 catch groups (20 wrong answers, 49 mutants), 63 were caught by more than one test, the median by 7. Only 6 named tests are the sole catcher of something (4 in `accepted-test-flags`, 1 in `earlier-test-flags`, 1 in `structured-receipt-credit`). This covers the tests of one build against its own changes. It does not show the other tests are useless.

## 4. Classification

Exclusive buckets, applied in this order by script, with the first two lists and the state-check list chosen by reading. "Legitimate contract" is the remainder and is the least verified.

| Class | Files | Lines | Test lines | History s (files with history) | Label | Examples |
|---|---|---|---|---|---|---|
| Genuinely redundant | 5 | 98 | 5 | 0 (1) | STATIC, read | `flagged-*-option`, `all-prefixed-disagreement` |
| Text, docs, release state | 12 | 619 | 36 | 0 (5) | STATIC, read | `plan-citation-docs`, `handover-jest-upgrade-repro` |
| Cannot tell (repo-state checks) | 6 | 1,245 | 47 | 409 (6) | STATIC | `connected-guards-current`, `replay-ki2` |
| Small one-behaviour files, 60 lines or fewer (likely badly structured) | 81 | 2,824 | 93 | 0 (3) | STATIC, a size proxy; only part of the 81 was read | `pin-twin-*`, `reviewer-jest-*` |
| Expensive but probably necessary (median 40 s or more) | 21 | 11,234 | 458 | 1,485 (21) | MEASURED time, STATIC need | `flagged-check-across-repos`, `twin-iteration`, `handover-allowed` |
| Legitimate infrastructure contract (remainder) | 78 | 17,530 | 759 | 489 (39) | STATIC | `printed-failure-counts`, `guard-runner-refusals`, `twin-refusals` |

"Test lines" counts `test(` call lines. Cross-cut: `cycle-health`'s own rule marks reviewer repro tests as removable ("GOES") once the fix landed and other tests cover the named pins. Over the eight builds that is 71 files still at HEAD, 2,634 lines (MEASURED output of `bin/cycle-health.mjs`, `holdOf`). Seven of the builds had no twin or mutation data, so "no other test catches it" was never checked for them. Treat these as candidates, not verdicts.

Missing instrumentation:
- per-test coverage or a per-test catch record (which test fails for which mutant) across the whole suite;
- per-file duration and child-process counts written by `run-all.sh`;
- a "why was this check re-run" field on merge attempts;
- container check durations;
- which pre-existing test, if any, ever failed in a build (first failure per file);
- the reason a test was added (finding id) kept with the file after the run folder is gone.

## 5. Top 10 candidates

Ordered by expected saving: time first, then lines. Savings are ESTIMATED from the measurements above; the figures for 1 and 2 are upper bounds from past builds. Nothing here was changed. 1 to 3 change the build harness, not the suite.

| # | Proposal | Saving | Risk | Show first |
|---|---|---|---|---|
| 1 | Reuse the unchanged-code result for twin control, confirm and mutation before/after when command, tree and environment match the lane check | Up to 2.46 of 6.05 h in build-close-fixes (confirm alone 0.98 h; 0 of 42 confirm runs failed) | Loses detection of a check that leaves state behind or flakes; `confirm` exists for that | Failure rate of control and confirm over more builds; what would still catch pollution |
| 2 | On a merge verification retry, re-run only failed or unrun checks when tree, recipe and environment are unchanged | Up to 1.59 h of 19.0 h over 8 builds, most of it in the legacy-suite build | A retry often means the environment was broken, so earlier passes may be suspect | Cause of each retry; an environment fingerprint that changes when passes stop being valid |
| 3 | Bound the growth of merge checks: group test files into one concurrent `node --test` call, or re-run at merge only what the diff can reach | Serial check sum per merge reaches 500 to 1,700 s in the large builds. Saving depends on parallelism, unmeasured | Reachability selection can miss; parallel runs raise flakiness under load | Whether merge checks run serially today; a replay of past diffs against the selection rule |
| 4 | Move case tables in the expensive files to stubbed-state or pure-function tests, one real path per behaviour | Top 20 files are 65% of recorded file time; if a third of their cases move, about 20% of that time (rough) | Highest. Real git and process behaviour is where this product fails | Per-behaviour mutants: the cheap test catches what the real one did |
| 5 | Put real git first on PATH in `setupTestEnv` | About 6 ms per call: up to 25 to 35 s on a file with 4,000 to 5,500 calls under this load | Very low. Tests no longer exercise the macOS wrapper | A/B on `review-rule` and `handover-allowed` on a quiet machine |
| 6 | Cut setup cost: copy a prepared repo instead of `init`/`add`/`commit` per test | About 13% of git calls in `plan-citation-verdict`; lower elsewhere | A shared template can leak state | Which git calls come from tests and which from the server; a template does not touch the server's |
| 7 | Work through the 71 "GOES" reviewer files | Up to 2,634 lines and 71 processes | Unknown | Revert the fix, or one targeted mutant, and see another test fail |
| 8 | Merge the runner-summary family into tables beside `printed-failure-counts` | About 400 lines, seconds | Low. A lost row is a lost parser case | Row-for-row mapping of every input and verdict |
| 9 | Merge the 16 `pin-twin-*` files into one table, and delete the 5 verified duplicates | About 400 lines, 20 processes | Low | Same mapping; the proofs in section 3; files named in any live plan or guard |
| 10 | Drop frozen release-note regexes and version literals; keep one manifest-consistency test and the command and placeholder contracts | About 200 to 300 lines; ends an edit at every release and fixes the red test | A doc rule that agents rely on could drift | For each assertion, name the consumer of the text |

## 6. Repeated runs in past builds

Method: every log under the eight run folders was joined to its `cmd` and `evidence_revision` from the JSON beside it. "Same" means same command and same git tree. Times are the log's `duration_ms`, or file birth to modify time when absent. These are summed process times; parallel checks overlap, so this is not wall clock. Host runs only, apart from small repro logs.

Logged check time: 19.0 h (MEASURED); 3.2 h of it has no `duration_ms` and uses file times (ESTIMATED).

Two regimes are mixed in the totals. Only build-close-fixes had twins and mutation, and there they are 302 of 363 minutes (83%). Their 16% and 11% below are small only because the other seven builds had neither.

Repeated-run share:

| Scope | Repeated | Of | Share | Label |
|---|---|---|---|---|
| All eight builds, same command and tree | 2.53 h | 19.0 h | 13% (18% of the 13.9 h of lane and merge runs) | MEASURED |
| Seven builds without monotonic (legacy suite) | 60 min | 953 min | 6% | MEASURED |
| build-close-fixes alone, adding its unchanged-code twin and mutation runs | about 155 min | 363 min | 43% | ESTIMATED (7 min of repeats plus 2.46 h) |

| Source | Hours | Share |
|---|---|---|
| Merge checks | 11.6 | 61% |
| Twin runs (all in one build) | 2.95 | 16% |
| Mutation runs (all in one build) | 2.08 | 11% |
| Lane checks, including base checks | 1.8 | 10% |
| Merge baselines | 0.46 | 2% |
| Repros | 0.07 | under 1% |

Repeats among lane, base, merge and baseline runs (13.9 h, 1,685 runs, commands and revisions known):

| Repeat | Runs | Hours |
|---|---|---|
| Retry of the same wave's merge (226 after a pass, 1.59 h; 10 after a failure, 0.13 h) | 236 | 1.72 |
| A later wave's merge on an identical tree | 54 | 0.43 |
| Merge repeating a lane's check on an identical tree | 27 | 0.26 |
| Lane and base repeats | 19 | 0.12 |
| Total | 336 | 2.53 |

No command ran twice inside one merge attempt.

On top of that, in build-close-fixes twin `control` (45 runs, 1.01 h), twin `confirm` (42, 0.98 h) and mutation `before`/`after` (20, 0.47 h) run unchanged code with the lane's check (MEASURED). I did not match these to lane rows by tree hash; they are unchanged by construction. Counting them over all eight builds, about 5.0 of 19.0 h (26%) ran code that had already been run under the same command (ESTIMATED: added without cross-matching).

Retries concentrate: monotonic spent 92 of 188 minutes on repeats, pdd-guards 32 of 105, pdd-trace 15 of 82, the other five under 8 each (MEASURED).

The same command ran up to 10 to 21 times within one build (lane and merge), MEASURED. This is by design: every earlier check runs again at every later merge.

Check time per merge, first to last wave (ESTIMATED from log file times, serial sum):

| Build | Waves | Checks | Seconds |
|---|---|---|---|
| pdd-mutation | 11 | 17 to 40 | 711 to 1,737 |
| monotonic | 7 | 20 to 41 | 527 to 1,448 (peak 1,662) |
| handover-fixes | 6 | 9 to 24 | 309 to 895 |
| pdd-trace | 8 | 9 to 31 | 247 to 798 |
| failure-fixes | 6 | 7 to 15 | 250 to 568 |
| pdd-guards | 9 | 15 to 32 | 195 to 516 |
| build-close-fixes | 6 | 6 to 11 | 247 to 499 |
| rattle-s6 | 5 | 9 to 15 | 31 to 352 |

Harness time per lane try, from the executor's end to the try's result (`harness_minutes` in `cycle-health`; includes checks, twins, mutation and repros) (MEASURED):

| Build | Tries | Median min | Max min | Sum min |
|---|---|---|---|---|
| build-close-fixes | 12 | 29.0 | 49.3 | 313 |
| pdd-guards | 46 | 0.5 | 2.4 | 30 |
| rattle-s6 | 26 | 0.5 | 2.2 | 20 |
| pdd-trace | 45 | 0.2 | 2.2 | 16 |
| pdd-mutation | 39 | under 0.1 | 1.4 | 12 |
| handover-fixes | 15 | under 0.1 | 2.3 | 7 |
| failure-fixes | 27 | 0.1 | 1.2 | 6 |
| monotonic | 31 | under 0.1 | 2.2 | 3 |

## 7. Baselines

Usable for judging a later phase:
- Files 203, test lines 33,550, `test(` lines 1,398, at b8d4f686 (counts).
- Files added per day and the share added by lanes.
- Test-to-code line ratio per build (section 1), from `cycle-health collect`.
- Git processes per file from a tracing preload. It should depend far less on load than time does, but each file had only one passing traced run, so repeatability is not shown. Record passing runs only.
- Number of checks per merge and repeat runs per build from logs.
- Red tests at HEAD among touched files.

Too noisy to use:
- Any wall-clock number in this report. The same file ranged 33 to 93 s in `cheat-list` history and took 151 s in the sample; `twin-iteration` 59 to 186 s in history and 283 s here.
- Summed log times across builds with different recipes and concurrency.
- A single `ps` count (it polls, so it scales with duration).

For a time baseline, rerun a fixed list of about 10 files, three times each, on an idle machine, and store medians with load.

## What was not done

- No real Docker, OrbStack, Rex, model CLI or `~/.config` path was exercised. No sampled candidate was skipped for these reasons: the pattern search found fake docker and stand-in executors only. It was not a full reading of each file.
- `unusable-push-address`, `earlier-test-flags` and `flagged-check-across-repos` were planned and dropped to stay inside the 25 minutes; history covers them.
- The test-run guard hook blocked two commands of mine that it could not read: a heredoc runner for the sample, and a heredoc edit of this report. I ran the files as plain single-file commands and made the edit with the file tools.
