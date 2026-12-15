# Plan: Finish lifecycle-aware verification
> Status: APPROVED by user on 2026-12-07 (override: review run r-8ae70509 closed HELD at cycle cap 3; F-015, F-016, F-017 fixed in post-approval edits with no attestation; research base moved from e051584 to 0f58a68 on Sid's approval 2026-12-07, which changes only review-tracker/bin/check-delta.mjs and bin/wave-merge.mjs, files no step touches)

## Research bases

| Repo | Ref | Commit |
|---|---|---|
| repo | spec-ralph/preflight-lifecycle-96bfa22d/integration (local, operator's choice) | 0f58a6868f93f28810fb5d9b20f096a7858f0438 |

## Context

Build i-96bfa22d (plan `.claude/specs/preflight-lifecycle.plan.md`) closed `wave_cap` at e051584. This plan finishes it: the parent's step 11 (split here into steps 3-5, one per test file and AC), gate findings F-028/F-030 (step 1, starting from commit a149848) and F-032/F-033 (step 2). The build runs on top of e051584: the repo's environment recipe `base_branch` is pointed at the integration branch for this build (spec decision 2).

Parent pin P-1.1, which P-1.1 below builds on, verbatim: A plan whose only Verification commands are `npm run typecheck` (runtime check prints the red-on-base tsc log, exit 2) and `bash scripts/x/check.sh` (step 1's `Files:` lists `scripts/x/check.sh`, absent at base): `preflight_impl_run` returns `ready: true`; the typecheck item has `disposition: "baseline-captured"`, `ok: true`; the script item has `disposition: "deferred"`, `waiting_on: ["T-1"]`, `ok: true`, and the fake docker's call log has no exec for it.

Pins below marked "(parent P-x.y)" are the parent plan's text unchanged except for renumbering; their references to "step 11" mean steps 3-5 of this plan. Each test that carries a pin starts its name with that pin's id (`require-pins.mjs` matches the name prefix and wants exactly one passing test per id). The step 3-5 test files are the parent's too, so the parent's AC-1, AC-16 and AC-17 checks (under Verification) must keep passing on them: AC-1's pins here keep the parent's ids P-1.4 and P-1.5 (`preflight-dispositions.test.mjs` already holds P-1.1 to P-1.3), and each AC-2 and AC-3 pinned body is one shared function registered as two tests, one named with this plan's id and one with the parent's (`P-2.1` and `P-16.1`, `P-2.2` and `P-16.2`, `P-3.1` and `P-17.1`, and so on to `P-3.4` and `P-17.4`) (review F-001).

## Stakes

- Never acceptable: the parent's two never-acceptable items, unchanged:
  - a host check runs that the plan did not declare;
  - a preflight bypass is indistinguishable from a qualified preflight, or waives a completion obligation.
- Routine scale and workflow: one operator, a handful of waves, local runs.
- Acceptable to ship and fix later: any residual secret-leak shape in fix-task text (Sid, round 2), and the parent's 27 known issues.

## Build inputs

- `wave_cap: 6` on `create_impl_run`: every step is independent, so wave 1 can take all five, leaving five waves for fix tasks.

## Steps

### Step 1. Fix-task redaction for every unsuccessful row (F-028, F-030)
Depends on: none
Files:
- `plugins/spec-workflow/review-tracker/server/impl.mjs`
- `plugins/spec-workflow/review-tracker/test/verification-deferred-lifecycle.test.mjs`
- `plugins/spec-workflow/review-tracker/test/verification-host-secret-state.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (the fix-task secret-loading guard; commit a149848 on branch spec-ralph/preflight-lifecycle-96bfa22d/T-23-l20 changes it to load the host secret model when any verification, activated_verification, merge or local row has checkOk false, cherry-pick it first); `plugins/spec-workflow/review-tracker/test/verification-host-secret-state.test.mjs` (the refused-delta redaction test at line 82)

Start by cherry-picking a149848 (base 6a131e4 is an ancestor of e051584). Rename its test `a zero-exit activated host check refused for Git absence ...` so its name starts with `P-4.1`, and the existing test `a refused host delta's fix task shows its last output with the secret redacted` so its name starts with `P-5.1`; keep every assertion in both. Add no other behaviour. P-5.1 is the successor to the parent build's F-025 source-grep check: the lane's result shows, in a scratch copy, that removing the redaction from the fix-task text (make `redactedLogTail` return the raw, unredacted text of the log tail it would otherwise redact, not the log path) makes P-5.1 fail while the parent build's F-025 merge-check command, `node -e 'const s=require("fs").readFileSync("plugins/spec-workflow/review-tracker/server/impl.mjs","utf8"); const n=(s.match(/logTail\(rows\[0\]\.log\)/g)||[]).length; console.log("F-025: fix-task Last output from raw log="+n); process.exit(n?1:0)'`, still succeeds (review F-012), and the same for P-4.1 with the a149848 guard reverted (review F-003).

Acceptance condition: a configured secret never appears raw in a fix task for any unsuccessful row, including a zero-exit refused activated row.
Falsifying example: reverting the guard to count only rows with a non-zero exit leaves the P-4.1 test's secret in the fix task text, and the test fails.

### Step 2. Live harness binds its revision first; reason-only receipt mutations (F-032, F-033)
Depends on: none
Files:
- `plugins/spec-workflow/review-tracker/test/verification-live.sh`
- `plugins/spec-workflow/review-tracker/test/verification-live.mjs`
- `plugins/spec-workflow/review-tracker/test/verification-live-script.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/test/verification-live.mjs` (runLive, lines 115-155: the harness rev-parse read after store.cleanup; verifyLiveReceipt, the reason comparison at line 205); `plugins/spec-workflow/review-tracker/test/verification-live-script.test.mjs` (P-19.1-P-19.4 tests)

In `runLive`, read the harness HEAD before `store.start` and before any scenario. Read it again after cleanup. If the two differ, print `LIVE harness moved: <start sha> -> <end sha>`, print no `LIVE harness <sha>` or `LIVE summary` line, and return 1. Otherwise print `LIVE harness <start sha>` as today. If the first read fails, print `LIVE harness unavailable: ...` and return 1 before deploying. If `git -C <harnessDir> status --porcelain --untracked-files=no` prints anything, print `LIVE harness dirty: <first changed path>` and return 1 before deploying, so a receipt is never issued for code that is not its commit (review F-005). Change the usage comment in `verification-live.sh` (lines 6-7) to write the transcript outside the checkout (`> "${TMPDIR:-/tmp}/live.txt"`), matching the AC-8 receipt. Add the P-6 and P-7 tests to `verification-live-script.test.mjs`. The same assertions are also made inside the parent's tests, so the parent AC-19 selector requires them: the early-read, moved-HEAD and dirty-checkout cases (P-6.1-P-6.4) inside the existing P-19.1 test, and the reason-only mutations (P-7.1, P-7.2) inside the existing P-19.4 test (review F-017). The P-19.3 test's no-harness subcase (`verification-live-script.test.mjs:123-131`, which expects `LIVE evidence ok` from a harness directory that is not a git repository) is replaced by the P-6.3 assertions; P-19.2 (`verification-live-script.test.mjs:67-89`) is changed to copy the current `plugins/spec-workflow/review-tracker/` tree (the harness imports `../server/orbstack.mjs` and its dependencies, so the relative layout is kept) into a clean, committed temporary git repository at the same relative path and run the copied wrapper from there (cycle-2 attest), keeping its Docker-attempt and no-scenario assertions, because the deployment snapshot has no `.git` and the early HEAD and dirty-checkout reads would otherwise refuse before deploying (review F-010). Those two are the only allowed changes to existing assertions. Keep P-19.1-P-19.4 otherwise passing (review F-004).

Acceptance condition: a live transcript is never credited to a harness revision other than the one that ran its scenarios, and the exact-reason comparison is pinned on its own.
Falsifying example: moving the harness checkout's HEAD inside the stubbed store's `cleanup` still yields `LIVE summary` and exit 0.

### Step 3. Integrated incident scenario (parent step 11, AC-1)
Depends on: none
Files:
- `plugins/spec-workflow/review-tracker/test/verification-incident-e2e.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (createNewRulesBuild, installFakeDocker, drivers); `plugins/spec-workflow/review-tracker/test/preflight-dispositions.test.mjs` (the parent P-1.1 fixture plan)

One end-to-end scenario of the incident's shape, from preflight to `close_impl_run complete`, driven through `impl_status.next` and the tools it names (parent step 11 text).

Acceptance condition: the incident shape builds and closes `complete` with preflight on.
Falsifying example: a build whose script check is skipped rather than run in wave 1's merge still closes `complete`.

### Step 4. Ordinary plans unchanged (parent step 11, AC-3)
Depends on: none
Files:
- `plugins/spec-workflow/review-tracker/test/verification-ordinary-plan.test.mjs`
- `plugins/spec-workflow/review-tracker/test/fixtures/ordinary-plan-report.main.md`
Builds on: `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (createNewRulesBuild, installFakeDocker); `plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs` (run as a child process for P-3.4, never edited)

The P-3.1 reference report is `fixtures/ordinary-plan-report.main.md`: the report the tracker at the parent build's base (commit 448df88, the integration branch's ancestor, run from a detached worktree) writes for the same ordinary plan, with run ids, timestamps, commit shas, temporary fixture paths and evidence ids (`E-` followed by hex) replaced by fixed placeholders. The test applies the same replacement to the report it produces before comparing (review F-007).

Acceptance condition: ordinary plans preflight `ready`, create with no new parameter and close `complete`; their report gains only the `qualified` line.
Falsifying example: an ordinary passing bullet such as `./node_modules/.bin/eslint src` is classified `deferred` or `blocked`.

### Step 5. Baseline binding property (parent step 11, AC-2)
Depends on: none
Files:
- `plugins/spec-workflow/review-tracker/test/verification-baseline-binding-property.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/test/helpers/pbt.mjs` (runProperty); `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (createNewRulesBuild, drivers)

Acceptance condition: no baseline ever comes from a revision other than the run's base.
Falsifying example: a command first runnable at wave 2 receives a baseline captured at wave 2.

## Critical files

- `plugins/spec-workflow/review-tracker/server/impl.mjs`: the fix-task secret-loading guard (step 1).
- `plugins/spec-workflow/review-tracker/test/verification-live.mjs`: the live harness and `verifyLiveReceipt` (step 2).

## Reused utilities

- `realign.mjs` (createNewRulesBuild, installFakeDocker, drivers), `pbt.mjs` (runProperty), `require-pins.mjs` (pin gate), `fixtures/fake-docker`.

## AC trace

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 3 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-1.4,P-1.5 plugins/spec-workflow/review-tracker/test/verification-incident-e2e.test.mjs` |
| AC-2 | 5 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-2.1,P-2.2 plugins/spec-workflow/review-tracker/test/verification-baseline-binding-property.test.mjs` |
| AC-3 | 4 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-3.1,P-3.2,P-3.3,P-3.4 plugins/spec-workflow/review-tracker/test/verification-ordinary-plan.test.mjs` |
| AC-4 | 1 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-4.1 plugins/spec-workflow/review-tracker/test/verification-deferred-lifecycle.test.mjs` |
| AC-5 | 1 | [regression_check][new] `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-5.1 plugins/spec-workflow/review-tracker/test/verification-host-secret-state.test.mjs` |
| AC-6 | 2 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-6.1,P-6.2,P-6.3,P-6.4 plugins/spec-workflow/review-tracker/test/verification-live-script.test.mjs` |
| AC-7 | 2 | [behavioral_test][new] `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-7.1,P-7.2 plugins/spec-workflow/review-tracker/test/verification-live-script.test.mjs` |

## Pins

- P-1.4 (parent P-1.4) (step 11, `verification-incident-e2e.test.mjs`) The P-1.1 plan as a one-step build, driven only by the calls `impl_status.next` names: wave 1 lands T-1 creating `scripts/x/check.sh` (reads `$SPEC_RALPH_CHANGED_FILES`, prints `check ok` when it lists `scripts/x/check.sh`, exit 0), the typecheck stays red with the same diagnostic; the script runs in wave 1's merge; `close_impl_run` with `complete` succeeds and the report contains `Preflight verification: qualified`.
- P-1.5 (parent P-1.5) (step 11, `verification-incident-e2e.test.mjs`) The P-1.4 build with a second step T-2 whose `Files:` include `package.json` and `package-lock.json` and that changes both: after T-2 merges, the red-on-base typecheck is still credited `pre-existing failures only` on host and container, its receipt lists `dependency_changes: ["package-lock.json", "package.json"]`, no fix task is created, and the run closes `complete`.
- P-2.1 (parent P-16.1) Property (`runProperty`): over generated plans with at least one red-on-base command and generated merge orders, where base and candidate outputs differ, `verification_baseline_container` has a record for every red-on-base claim, each record's `base_commit` equals the run's base commit for its repo, the host `verification_baseline.sha` equals the run's base, the base worktree's HEAD at capture time (read by a test hook) equals it too, and no deferred obligation has a baseline. Each record's `sigs` equal the test's literal list for the base output, and every record and its digest are byte-identical after every later merge (review F-049). On the host, each `verification_baseline.checks` row of a red-on-base command has `sigs` equal to the same literal list, and the row and the digest of its stored log are byte-identical after every later merge (review F-002). There is exactly one such host row per red-on-base command, and the bytes of the source log it names, read at capture, equal the test's literal base output (or their sha256 equals one the test computes independently from that literal output) (review F-011).
- P-2.2 (parent P-16.2) A Verification command first runnable after wave 2 is judged `absolute` at every merge; its receipts never carry `baseline_digest`.
- P-3.1 (parent P-17.1) An ordinary plan with two Verification commands that exit 0 on base preflights with both `ready`, creates with no parameter beyond those `createNewRulesBuild` passes today, builds and closes `complete`; its report differs from today's only by the line `Preflight verification: qualified`. "Today's" report is the fixture `fixtures/ordinary-plan-report.main.md` (step 4), never a report the code under test writes (review F-007).
- P-3.2 (parent P-17.2) Verification bullets `node --test test/*.test.mjs`, `/opt/tools/bin/lint src`, `./vendor/bin/pest` (gitignored, present in the checkout), `./node_modules/.bin/eslint src` (gitignored, absent from a clean checkout and installed by the recipe's setup), `git show HEAD:docs/plan-format.md`, `"tools/missing-check" src` (quoted only), `$TOOLS/bin/check src` (expansion only), `node --test test/$SUITE.test.mjs` (expansion inside an operand), `~/bin/check src`, `./tools/*/check` (glob in the program token), `node -e "require('./lib/a.js')"`, `curl http://localhost:3000/health`, `cd sub && ./run.sh`, `npx tsc -p . --outDir build/generated`, `node scripts/gen.mjs --out=build/gen.json` and `cp src/a.json build/out/a.json` (output paths absent from base and checkout, not ignored and in no step's `Files:`, review F-067), all passing on base → every obligation is `active`, preflight is `ready`, and the build is created.
- P-3.3 (parent P-17.3) A rules-2 plan whose passing Verification command is covered by a `runtime.manual_checks` entry, and another whose command has an operator reason, preflight with probing on by default → each item `ready` with detail `manual procedure` or `operator reason`, no probe exec, and creation succeeds; completion still needs the manual receipt or the host pass. A manually covered bullet `./tools/missing.sh` (the missing program itself, in no step's `Files:`) with no producer stays `blocked`.
- P-3.4 (parent P-17.4) (`verification-ordinary-plan.test.mjs`) The pin gate prerequisite holds at the build's base: `require-pins.mjs` run as a child process on a fixture whose pin id names a `describe()` suite with one skipped test, beside an unrelated passing top-level test, exits 1 and prints `pin <id> names a describe() suite, not a test`; the same pin on a passing top-level `test()` exits 0 (review F-038, F-076).
- P-4.1 A one-step build whose only failing row is an activated host Verification check that exits 0 but whose output carries `fatal: not a git repository` (refused for Git absence), with a synthetic configured secret printed by the check: the merge records `all_checks_passed: false`, the row has `exit: 0` and `git_absent: true`, the fix task's text matches `/Last output:\n[^]*deploying with \[redacted\]/`, and neither the fix task text nor the tracker state file contains the raw secret.
- P-5.1 A refused host delta (a red-on-base command whose run exits 127, so the tracker reports it cannot be compared with the base's) with a synthetic configured secret in its output: the fix task's last output shows the secret as `[redacted]`, and neither the fix task text nor the tracker state file contains the raw secret.
- P-6.1 `runLive` with a stub store and a temporary git repo as `harnessDir` at commit A, whose `start` commits once (HEAD becomes B): `runLive` returns 1 and prints `LIVE harness moved: A -> B` with A the HEAD before `store.start` was called, which shows the first read came before `store.start`; a variant whose `start` commits nothing prints `LIVE harness A` (review F-008, cycle-1 attest).
- P-6.2 The stub store's `cleanup` commits once in the temporary `harnessDir` repo, so HEAD moves from A to B during the run while every scenario receipt is as expected: `runLive` returns 1, prints `LIVE harness moved: A -> B` with both full SHAs, and prints no line matching `^LIVE harness [0-9a-f]{40}$` and no `LIVE summary` line (review F-004).
- P-6.4 `harnessDir` a temporary git repo with one tracked file modified and not committed: `runLive` returns 1, prints a line starting `LIVE harness dirty: ` that names the file, prints no `LIVE summary` line, and the stub store's `start` is never called; with the change committed the same run proceeds (review F-005).
- P-6.3 `harnessDir` that is not a git repository: `runLive` returns 1, prints a `LIVE harness unavailable:` line, and the stub store's `start` is never called.
- P-7.1 `verifyLiveReceipt` on a transcript valid in every other respect, whose `compiler` receipt in `store` differs from a valid one only in `reason` (`"new failures"` instead of `"pre-existing failures only"`, `outcome` unchanged): `ok: false`, and `reasons` has exactly one entry, matching `/^compiler: receipt E-\S+ reason is "new failures", not "pre-existing failures only"$/`.
- P-7.2 The same for the `git` receipt, its `reason` replaced by `"other reason"` (`outcome` still `blocked`): `ok: false` with exactly one reason, starting `git: receipt ` and containing `reason is "other reason"`.

## Verification

- `node --test plugins/spec-workflow/review-tracker/test/env-preflight.test.mjs plugins/spec-workflow/review-tracker/test/creation-gate.test.mjs plugins/spec-workflow/review-tracker/test/claim-check-ceiling.test.mjs plugins/spec-workflow/review-tracker/test/proof-report.test.mjs plugins/spec-workflow/review-tracker/test/build-skill-unprovable.test.mjs plugins/spec-workflow/review-tracker/test/preflight-generation.test.mjs` [regression_check] [existing]: preflight, creation, proof report and pass-record generations (parent Verification bullet).
- `node --test plugins/spec-workflow/review-tracker/test/require-pins-suite.test.mjs` [regression_check] [existing]: the pin gate prerequisite.
- `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-5.1 plugins/spec-workflow/review-tracker/test/verification-host-secret-state.test.mjs` after step 1 [regression_check] [new]: the behavioral refused-delta redaction test, by pin, runs at every merge once step 1 has landed (F-030; replaces the parent build's source-grep check; review F-003). It waits for step 1 because the pin does not exist on the base, so it is never judged against a red-on-base baseline (review F-009).
- `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-4.1 plugins/spec-workflow/review-tracker/test/verification-deferred-lifecycle.test.mjs` after step 1 [regression_check] [new]: the zero-exit refused-row redaction test (F-028) runs at every merge once step 1 has landed (review F-003, F-009).
- `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-1.1,P-1.2,P-1.3,P-1.4,P-1.5 plugins/spec-workflow/review-tracker/test/preflight-dispositions.test.mjs plugins/spec-workflow/review-tracker/test/verification-incident-e2e.test.mjs` [regression_check] [new]: the parent plan's AC-1 check, verbatim (review F-001).
- `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-16.1,P-16.2 plugins/spec-workflow/review-tracker/test/verification-baseline-binding-property.test.mjs` [regression_check] [new]: the parent plan's AC-16 check, verbatim (review F-001).
- `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-17.1,P-17.2,P-17.3,P-17.4 plugins/spec-workflow/review-tracker/test/verification-ordinary-plan.test.mjs` [regression_check] [new]: the parent plan's AC-17 check, verbatim (review F-001).
- `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-19.1,P-19.2,P-19.3,P-19.4 plugins/spec-workflow/review-tracker/test/verification-live-script.test.mjs` after step 2 [regression_check] [new]: the parent plan's AC-19 check, verbatim; after step 2 it requires the harness-revision and reason-only assertions (review F-017).

## Receipts (run once, by hand)

- AC-8: after the build closes, with real Docker on the host, in a fresh detached worktree of the final integration head (`git worktree add --detach <tmp> <final sha>`; `git -C <tmp> status --porcelain` empty before and after the run, both outputs kept with the transcript), from that worktree: `zsh plugins/spec-workflow/review-tracker/test/verification-live.sh > "${TMPDIR:-/tmp}/live.txt"` (the transcript is written outside the worktree, so the status check after the run sees no new file), then `node plugins/spec-workflow/review-tracker/test/verification-live.mjs --verify "${TMPDIR:-/tmp}/live.txt" <final integration head>`, which must exit 0. Keep the whole transcript in the report and the PR (the parent receipt, now run from a clean detached worktree with the transcript written outside it).

## Protected paths

- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/**`
- `plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs`
- `plugins/spec-workflow/review-tracker/test/helpers/pbt.mjs`

## Review record

- Run `r-8ae70509-b53a-4f18-bd45-538dab1c75fb`, mode adversary, gate rule consensus, lanes codex verify (gpt-6.2-sol, high) and claude-blind discover (claude-opus-5-5, medium), 3 cycles (cycles 2 and 3 reviewed the diff).
- Gate at close: HELD at the cycle cap. Sid's ruling (2026-12-07): "Patch, approve with override".
- Cycle 1: F-001, F-002, F-003, F-004, F-005, F-007 (MAJOR) adopted, fixed and attested FIXED by codex; F-008 (NOTE) fixed; F-006 (MINOR, EDGE) ships as KI-1.
- Cycle 2: F-009, F-010, F-011, F-014 (MAJOR) adopted, fixed and attested FIXED by codex; F-012 (NOTE) and F-013 (MINOR) fixed.
- Cycle 3: claude-blind SHIP; codex FIX-FIRST (3). F-015 (P-1.4 not verbatim), F-016 (P-5.1 described a new-signature case, the renamed test is an exit-127 refusal) and F-017 (F-032/F-033 assertions missing from the parent P-19.1/P-19.4 tests) adopted with receipts.
- Unreviewed post-approval edits (no attestation): F-015 restores the parent P-1.4 body verbatim; F-016 rewords P-5.1 to the exit-127 refusal; F-017 adds the P-6/P-7 assertions inside P-19.1 and P-19.4 and a parent AC-19 Verification check `after step 2`; claude-blind D1 quotes the parent F-025 command inline in step 1; D2 rewords the AC-8 receipt.
- Deferred, not changed: codex V4 (NOTE): AC-8 is a by-hand receipt, so the trace ends at AC-7 by design.
- Known issues: 1 (KI-1), in `.claude/specs/preflight-lifecycle-finish.known-issues.md`.

