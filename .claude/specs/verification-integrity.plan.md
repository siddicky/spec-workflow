# Verification integrity: plan
> Status: APPROVED by user on 2026-11-27 (override: review gate HELD after 2 of 3 cycles; residue F-003 PARTIAL, F-013 to F-016 fixed and unattested, see the Review record)

Spec: `.claude/specs/verification-integrity.md` (APPROVED by user on 2026-11-27).

## Context

The spec closes three gate defects of the review tracker (KI-53, KI-22 and KI-42 of `harness-realign`) and marks a fourth (KI-50) as already fixed. This plan delivers them in four steps. Paths are relative to the repo root; "the tracker" is `plugins/spec-workflow/review-tracker/`.

**Plan decisions the spec left open.** The operator sees these at approval.

- **PD-1, the generation (spec decision 11).** One file per repo beside the pass record, `<state dir>/preflight/<key>.gen`, holding a random token. Reserving a generation writes a new token and deletes the pass record, both under the existing file lock helper. A pass record is written only while the token the preflight reserved is still the file's token, checked under the same lock, and the record stores it. A write with no token, or with a token that is not current, writes nothing. The read side checks it too: `create_impl_run` accepts a pass record only when its stored token equals the file's. A superseded preflight reports `ready: false` with an environment item that says a newer preflight or a build creation replaced it.
- **PD-2, creation supersedes (spec's unconfirmed assumption).** The two places a successful creation deletes pass records reserve a new generation instead, so a preflight still running on those repos cannot write a record afterwards.
- **PD-3, which receipts make a failed iteration (spec decisions 4, 5, 7).** After the automatic claim checks, for each claim the lane must prove: the newest receipt for this lane's head from a deployment of the approved recipe decides. `verified`: proven, and nothing else proves a claim. `blocked` (any reason, a timeout included): a container failure. Any other outcome (`contradicted`, or one the code does not know): refused as today. No such receipt, or only a receipt from another recipe: refused as today. One or more container failures and no refusal: the iteration is recorded as failed. A refusal wins over a failure, so a claim that still needs a manual check is never turned into a failed iteration.
- **PD-4, where the container failures are kept.** In the lane's history row for that iteration, as `container_failures`: per claim the service, the argv, the exit code, the receipt's reason, the image of that service's container, the receipt id and the path of the approved recipe. The row's `all_passed` is false and its `failing` list has one entry per failed claim, `{ac: <claim id>, cmd: <the argv as a JSON array>, exit: <exit code or null>, reason: <the receipt's reason>}`, so task notes name the claim. Every failed claim is kept, not only the first. The next prompt is built from that row, since `result.json` (written by the lane runner before the container checks) does not hold them.
- **PD-5, the iteration cap (spec's unconfirmed assumption).** A container failure takes the same path as a failing host check: the lane goes to `checking`, or to `returned` at the iteration cap.
- **PD-6, the file-entry rule for `node --test` (spec decision 8).** Every non-flag word of a `node --test` command that is not a glob is a name: a top-level entry whose basename equals one of them is a file entry, with or without a test-file extension. When any such word has no test-file extension (it may be a directory) or is a glob, an entry with a test-file extension is a file entry too, as today. A test whose title equals a file or directory argument is refused, which fails safe. The classifier still never reads the disk.
- **PD-7, the zero-test rule for a Node report (spec decision 8).** A row of any kind whose output is Node's own report and whose executed count is zero is not accepted, with the reason "exits without running a test". A row with property pins is never a Node report and is unchanged.

**Node version.** The checks below rely on what Node 26.13 prints (the host's version). The environment recipe this build runs with should use the same major version. The spec's assumption about Node 22 is not tested here.

**Waves.** Steps 2 and 3 both edit `server/impl.mjs`, so the build needs at least two waves.

**Test conventions (as in `harness-realign`).** Every new test file uses `node:test`, one top-level `test()` per pin, with the test name starting with the pin id and a space (`P-6.1 ...`). The checks run each file directly with a name pattern (`node --test-name-pattern=... <file>`), not through `node --test`. Tests that create builds import `test/helpers/realign.mjs` (`createNewRulesBuild`, `installFakeDocker`, `drivers`, `receiptsOf`).

## Research bases

| Repo | Ref | Commit |
|---|---|---|
| repo | main | 617f0057f1a22b80fa0ec7af5f3d3b86e46a3255 |

## Stakes

- Never acceptable: None beyond the defaults.
- Routine scale and workflow: one operator running a handful of builds a day, usually one preflight at a time; Node checks are the common case in this repo; a host and container Node version mismatch has happened once in a real build (KI-42).
- Acceptable to ship and fix later: a regression in any of these paths, found when a build shows it; a runner other than Node crediting zero tests behind a `[static_assertion]` tag; a lane whose deployment can never start, refused on every record with no exit; the same host-pass, container-fail refusal at the wave merge.

## Steps

1. **Zero executed tests in a Node report are refused whatever the tag; an extensionless file is a file.** In `checkResult`, a row whose output is Node's own report (`isNodeReport`) and whose executed count, after file entries are subtracted, is zero gets `acceptance_valid: false`, `execution_status: "did_not_run"` and the reason "exits without running a test: zero executed tests", for every `check_kind` (PD-7). In `nodeTestFileNames`, apply PD-6: collect every non-flag, non-glob word as a name instead of returning null at the first word without a test-file extension, and report whether discovery is in play (a word without a test-file extension, or a glob) so `nodeFileEntries` also counts entries with a test-file extension in that case. A bare `node --test`, and a command that is no `node --test` run, behave as today.
   - The container claim check (`server/orbstack.mjs`) is not touched.
   - Tests: P-6.1 to P-6.4, P-7.1 to P-7.3, P-8.1 to P-8.5. Each test that needs runner output produces it by spawning the installed `node` on a fixture in a temp directory (with `NODE_TEST_CONTEXT` removed from the child's environment), under the spec reporter and under `--test-reporter=tap`, then calls `checkResult` on the log.
   Depends on: none
   Builds on: `plugins/spec-workflow/review-tracker/bin/check-delta.mjs` (nodeTestFileNames, nodeFileEntries, isNodeReport, checkResult), `plugins/spec-workflow/review-tracker/test/npm-extensionless-zero-test.test.mjs` (the fixture and spawn pattern)
   Files: `plugins/spec-workflow/review-tracker/bin/check-delta.mjs`, `plugins/spec-workflow/review-tracker/test/zero-test-node-report.test.mjs`

2. **A superseded preflight's pass never authorizes a build.** In `server/environment.mjs`, add the generation of PD-1: `reservePassGeneration(stateDir, repo)` (new token, pass record deleted, under `withFileLock`; returns the token), `currentPassGeneration(stateDir, repo)`, and a `generation` argument to `writePassRecord`, which writes and returns the record only while that token is current and returns null otherwise (a call with no `generation` writes nothing and returns null). The existing pass-record test in `test/environment.test.mjs` reserves a generation first and passes its token. In `server/impl.mjs`: the preflight wrapper reserves a generation for each repo of the request where it deletes the records today, and hands the tokens to the run; `environmentChecks` writes each record with its token and, when any write returns null, removes the records it wrote in this call and adds a failing environment item ("a newer preflight or a build creation replaced this one; run it again"); `passProblems` also requires the record's stored token to equal the current one; the two deletions after a successful creation reserve a generation instead (PD-2).
   - A legacy-rules run is unchanged (no pass records).
   - Tests: P-4.1 to P-4.5, P-5.1 to P-5.3. P-4.2 holds preflight A open with a recipe setup command that waits for a file the test creates; nothing in the test asserts on elapsed time.
   Depends on: none
   Builds on: `plugins/spec-workflow/review-tracker/server/environment.mjs` (passFile, readPassRecord, writePassRecord, deletePassRecord, writeJson), `plugins/spec-workflow/review-tracker/server/workspace.mjs` (withFileLock), `plugins/spec-workflow/review-tracker/server/impl.mjs` (passProblems, dropPassRecords, environmentChecks, tools.preflight_impl_run), `plugins/spec-workflow/review-tracker/test/env-preflight.test.mjs` (state directory and fake docker setup), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs`
   Files: `plugins/spec-workflow/review-tracker/server/environment.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/preflight-generation.test.mjs`, `plugins/spec-workflow/review-tracker/test/environment.test.mjs`

3. **A container check that ran and failed is a failed iteration.** In `record_lane_iteration` (`server/impl.mjs`), replace the unconditional `requireRuntimeClaims` call with the rule of PD-3: read the receipt set for the lane's head; refuse exactly as today when any claim has no receipt from a deployment of the approved recipe, or its newest such receipt is neither `verified` nor `blocked`; otherwise, when any claim's newest such receipt is `blocked`, record the iteration as failed with `container_failures` on the history row (PD-4) and take the failing path (PD-5); otherwise continue as today. The receipt set helper returns the newest qualifying receipt per claim so the caller can read its outcome, service, argv, exit code, reason, images and id. `autoRuntimeClaims` still throws "OrbStack verification blocked" when a deployment cannot start or a check throws, before any of this.
   - In `lanePrompt`, when the previous iteration's history row has `container_failures`, add a section "Previous attempt (iteration N) passed on the host and failed in the approved environment" with, for every failed claim: the claim id, the service, the command as a JSON array of its argv (so argument boundaries survive), the exit code (or "none" for a timeout), the receipt's reason, the image, and the recipe path, followed by one sentence telling the executor that the host and the approved environment differ and how to run the command there (`run_claim_check` is the orchestrator's; the executor is told the recipe path and the service). No log tail and no container output.
   - The wave merge's call to `requireRuntimeClaims` is not touched.
   - Tests: P-1.1 to P-1.5, P-2.1 to P-2.3, P-3.1 to P-3.7, with the fake docker's exec rules deciding each claim check's result.
   Depends on: step 2
   Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (runtimeReceiptSet, requireRuntimeClaims, autoRuntimeClaims, tools.record_lane_iteration, lanePrompt), `plugins/spec-workflow/review-tracker/server/orbstack.mjs` (check: the receipt fields), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (createNewRulesBuild, installFakeDocker, drivers, receiptsOf), `plugins/spec-workflow/review-tracker/test/fixtures/fake-docker/docker`, `plugins/spec-workflow/review-tracker/test/approved-deployment-receipt-diagnostic.test.mjs`
   Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/container-failed-iteration.test.mjs`

4. **KI-50 is recorded as fixed.** In `.claude/specs/harness-realign.known-issues.md`, KI-50's row (five cells today, with no Status cell) gets a sixth and last cell, the Status, reading `fixed 2026-11-27: no longer reproduces on 4eab589 (regression tests added in 83f3679)`. Its other five cells and every other row stay as they are. The AC-9 check splits each line on the cell delimiter (octal 174, so the command holds no literal delimiter) and passes only when exactly one line has `KI-50` as its first cell (whatever spaces or tabs pad it) and that line has six cells, the sixth and last being exactly that Status. It exits non-zero when the wording is in another cell, when the Status holds anything else or more, when the row has another number of cells, or when two such rows exist. It does not look inside comments or code fences and does not count a row written without a leading delimiter (a known issue).
   Depends on: none
   Builds on: `.claude/specs/harness-realign.known-issues.md`
   Files: `.claude/specs/harness-realign.known-issues.md`

## Critical files

- `plugins/spec-workflow/review-tracker/bin/check-delta.mjs`: the check runner's result rules (step 1).
- `plugins/spec-workflow/review-tracker/server/environment.mjs`: pass records and the generation (step 2).
- `plugins/spec-workflow/review-tracker/server/impl.mjs`: preflight, creation, lane recording and the lane prompt (steps 2 and 3; single writer per wave).

## Reused utilities

- `withFileLock` (`server/workspace.mjs`) for the generation file.
- `writeJson` / `readJson` (`server/environment.mjs`) for atomic writes.
- `test/helpers/realign.mjs` and `test/fixtures/fake-docker/docker` for builds with receipts.
- The failing path of `record_lane_iteration` (history row, `checking`, the cap) for a container failure.

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 3 | `node --test-name-pattern="^P-1\." plugins/spec-workflow/review-tracker/test/container-failed-iteration.test.mjs` [behavioral_test] [new] |
| AC-2 | 3 | `node --test-name-pattern="^P-2\." plugins/spec-workflow/review-tracker/test/container-failed-iteration.test.mjs` [behavioral_test] [new] |
| AC-3 | 3 | `node --test-name-pattern="^P-3\." plugins/spec-workflow/review-tracker/test/container-failed-iteration.test.mjs` [regression_check] [existing] |
| AC-4 | 2 | `node --test-name-pattern="^P-4\." plugins/spec-workflow/review-tracker/test/preflight-generation.test.mjs` [behavioral_test] [new] |
| AC-5 | 2 | `node --test-name-pattern="^P-5\." plugins/spec-workflow/review-tracker/test/preflight-generation.test.mjs` [regression_check] [existing] |
| AC-6 | 1 | `node --test-name-pattern="^P-6\." plugins/spec-workflow/review-tracker/test/zero-test-node-report.test.mjs` [behavioral_test] [new] |
| AC-7 | 1 | `node --test-name-pattern="^P-7\." plugins/spec-workflow/review-tracker/test/zero-test-node-report.test.mjs` [behavioral_test] [new] |
| AC-8 | 1 | `node --test-name-pattern="^P-8\." plugins/spec-workflow/review-tracker/test/zero-test-node-report.test.mjs` [regression_check] [existing] |
| AC-9 | 4 | `awk -F'\174' '$1 ~ /^[ \t]*$/ && $2 ~ /^[ \t]*KI-50[ \t]*$/ {n++; if (NF==8 && $8=="" && $7==" fixed 2026-11-27: no longer reproduces on 4eab589 (regression tests added in 83f3679) ") ok++} END {print "KI-50 rows: " n+0 "; with the fixed Status as sixth and last cell: " ok+0; exit !(n==1 && ok==1)}' .claude/specs/harness-realign.known-issues.md` [static_assertion] [new] |

## Pins

- P-1.1 A new-rules build with one runtime claim on its task: the lane's host checks all pass and the claim check exits 1 in the container. `record_lane_iteration` returns without throwing; the lane's `iterations` is 1, its status is `checking`, the history row for iteration 1 has `all_passed: false` and a `container_failures` entry for the claim with `exit_code: 1` and the reason `check failed (exit 1)`, and a `failing` entry whose `ac` is the claim id and whose `cmd` is the argv as a JSON array; `assign_lane_iteration` for the same task then succeeds.
- P-1.2 The same build with a claim check that exits 0 and prints a line other than the expected one: recorded as failed the same way, with the reason `expected assertion output absent`.
- P-1.3 The same build with a claim check whose output reports that no test ran (`# tests 0`): recorded as failed, with the reason `runner reported that no tests executed`.
- P-1.4 A task with a claim that has only a manual procedure (no automatic check), whose newest receipt for the lane's head is `outcome: "blocked"`, `exit_code: null`, reason `check exceeded its time or output limit` (a timeout, written to the run's receipt directory by the test): recorded as failed, and the entry's exit code is null.
- P-1.5 With `lane_iter_cap` 1, the container failure of P-1.1 leaves the lane and its task `returned`.
- P-2.1 After P-1.1, the prompt file `assign_lane_iteration` writes for iteration 2 contains the claim id, the service name, the command as the JSON array of its argv, `exit 1`, the reason `check failed (exit 1)`, the image id the receipt holds for that service, and the absolute path of the repo's `.spec-ralph/environment.json`.
- P-2.2 The fake container prints the line `SECRET-CANARY-7f3a` on stdout and stderr before failing: that text appears in no receipt of the run and not in the iteration 2 prompt.
- P-2.3 A task with two claims that both fail in the container, on two different services (so two different images), one with exit code 3 (reason `check failed (exit 3)`) and one that exits 0 without its expected line (reason `expected assertion output absent`), one of them with an argv element that contains a space (`"two words"`): the iteration 2 prompt has an entry for each claim, and each entry holds that claim's own id, service, exit code, reason, image id and the recipe path, and the JSON array of its argv, which parsed back from the prompt equals the argv the check ran with.
- P-3.1 The deployment cannot start (the fake docker fails `compose up`): `record_lane_iteration` is refused with a message containing `OrbStack verification blocked`, the lane's `iterations` stays 0 and its status stays `running`.
- P-3.2 The claim's service has no healthy container, so the check throws before a receipt is written: refused with `OrbStack verification blocked`, `iterations` stays 0, and the run holds no receipt for the claim.
- P-3.3 A task with two claims, one with an automatic check that fails in the container and one with only a manual procedure and no receipt: refused with a message that names the manual claim and `OrbStack evidence required`, and `iterations` stays 0.
- P-3.4 The claim's only receipt comes from a deployment of another recipe hash: refused with the message that the receipt comes from a deployment not started from the approved recipe, and `iterations` stays 0.
- P-3.5 A claim check that passes in the container: the lane goes to `attesting` with the receipt id recorded, as today.
- P-3.6 A claim with only a manual procedure whose newest receipt for the lane's head has `outcome: "contradicted"`: refused with `OrbStack evidence required` naming the claim, and `iterations` stays 0.
- P-3.7 A task whose only claim has a manual procedure and no receipt at all, with every host check passing and no blocked receipt anywhere on the lane: refused with `OrbStack evidence required` naming the claim; `iterations` stays 0 and the lane's status stays `running`.
- P-4.1 `reservePassGeneration` for a repo returns token A, a second call returns token B different from A; `writePassRecord` with A returns null and leaves no pass record; `writePassRecord` with B writes a record whose `generation` is B.
- P-4.2 Preflight A on a repo is held open inside its recipe's setup command by a file the test controls. Preflight B on the same repo is called with a plan path that does not exist and returns `ready: false`. The test then creates the file. A returns `ready: false` with an environment item whose detail says a newer preflight or a build creation replaced it; no pass record exists for the repo; `create_impl_run` with A's arguments is refused with `no preflight pass matches`.
- P-4.3 A pass record on disk whose `generation` differs from the repo's current generation file (the record written by hand after a later reservation): `create_impl_run` is refused with `no preflight pass matches`.
- P-4.4 A workspace preflight over two repos in which one repo's generation is replaced while it runs: no pass record remains for either repo, and the result is `ready: false`.
- P-4.5 `writePassRecord` called with no `generation` after a reservation returns null and leaves no pass record.
- P-5.1 One preflight that passes, then `create_impl_run` with the same recipe, base commit, `path_env` and repo set: the build is created; afterwards no pass record exists for the repo.
- P-5.2 A preflight passes and its pass record holds generation G. After `create_impl_run` succeeds on that pass, `currentPassGeneration` for the repo is a token other than G, and `writePassRecord` with G returns null and leaves no pass record.
- P-5.3 A two-repo workspace: one preflight passes and writes a pass record per repo with generations G1 and G2. After `create_impl_run` on the workspace succeeds, neither repo has a pass record, each repo's current generation differs from the one its record held, and `writePassRecord` with G1 or G2 returns null.
- P-6.1 `checkResult` on the log of `node --test --test-name-pattern=nomatch a.test.mjs` (a file with one real test), with `check_kind: "static_assertion"`, under the spec reporter: `executed_count` 0, `execution_status` `did_not_run`, `acceptance_valid` false, and `acceptance_reason` contains `exits without running a test`.
- P-6.2 The same under `--test-reporter=tap`.
- P-6.3 The same command and log with `check_kind: "behavioral_test"` is refused as today (the tagged and untagged results agree).
- P-6.4 A row with `cmd: "npm test"` and `check_kind: "static_assertion"` whose log is the output of P-6.1's command (a genuine zero-test Node report), under the spec reporter and under the TAP reporter: `executed_count` 0 and `acceptance_valid` false.
- P-7.1 `node --test unit`, where the relative file `unit` registers no test, as a row with `require_ran: true` and `check_kind: "behavioral_test"`: `executed_count` 0 and `acceptance_valid` false, under the spec reporter and under the TAP reporter.
- P-7.2 The same command as an ordinary row (no `require_ran`), tagged `behavioral_test` and untagged: `executed_count` 0 and `acceptance_valid` false, under both reporters.
- P-7.3 `node --test unit`, where the extensionless file `unit` holds one real test titled `adds`: `executed_count` 1 and `acceptance_valid` true.
- P-8.1 A `[static_assertion]` row that is not a Node test run (`grep -c foo file` printing a count, exit 0): `acceptance_valid` true, `execution_status` `ran`.
- P-8.2 A row with property pins whose log holds `P-3.1: holds`: its `property_binding` and `acceptance_valid` are what `checkResult` returns for it on the base commit (the test asserts the literal values: `acceptance_valid` true and the pin credited).
- P-8.3 `node --test a.test.mjs` with one real test titled `real`, and the same with a test titled `looks/like/a/path.txt`: `executed_count` 1, `acceptance_valid` true.
- P-8.4 `node --test tests/` (a directory holding one file with one real test): `acceptance_valid` true; with `--test-name-pattern=nomatch`: `executed_count` 0 and `acceptance_valid` false. Both under both reporters.
- P-8.5 `node --test "tests/*.test.mjs"` (a glob node expands itself): the same two results as P-8.4.
- AC-9: no test: docs — a Status cell in a known-issues file. Step 4 describes what the AC-9 check accepts.

## Verification

- `zsh plugins/spec-workflow/review-tracker/test/run-all.sh`

## Known issues this plan ships with

Recorded in `.claude/specs/verification-integrity.known-issues.md` at approval: a lane whose deployment can never start is refused on every record with no exit (spec decision 7); the wave merge refuses the same host-pass, container-fail case (`server/impl.mjs:5260`); and the edge cases the plan review recorded (a real test titled like the directory operand of its own `node --test` command is refused; a superseded workspace preflight's rollback can delete a newer pass; a test title ending in a test-file extension is refused in a direct run; the AC-9 check does not see a second KI-50 row written without a leading delimiter, or a copy inside a comment or code fence; the AC-4 pins do not force the two preflights into separate processes).

## Before the build

- The checkout has an uncommitted change to `plugins/spec-workflow/review-tracker/bin/wave-merge.mjs` (spec, Open items). It is outside this plan's files; commit or stash it, since a build needs a clean tree.

## After the build (by hand)

- When the build closes `complete`, set the Status of KI-42, KI-22 and KI-53 in `.claude/specs/harness-realign.known-issues.md` to fixed by `verification-integrity`.

## Review record

- Run `r-47d0302d-0595-4c18-a587-27f2fb8181a9`, mode `adversary`, gate rule consensus, confirmation scope diff, cycle cap 3. No `carry_from`.
- Lanes (2, under three): `codex` verify (gpt-6.2-sol, high; lens AC trace + check strength) and `claude-blind` discover (claude-opus-5-5, high; same vendor as the plan's author). No failover; no lens ran in-session.
- Cycles used: 2 of 3, both with the review strategy. The operator stopped the review after cycle 2 (2026-11-27: "Fix, then approval (Recommended)"). Syntheses: `review-run/r-47d0302d-0595-4c18-a587-27f2fb8181a9/review-synthesis-c1.md`, `review-synthesis-c2.md`.
- **Gate: HELD.** Approval of this plan is an override.
- Rejected: codex V1 in cycle 1 (the AC rows exit 0 on an empty selection), on receipt `E-c03a09c811c66ddcd62c797651b8b010`: the tracker's check runner refuses a run that executed no test. Codex confirmed in cycle 2 that it found no such gate defect.
- Fixed and attested FIXED by codex: F-001 (P-2.3: every failed claim, argv as a JSON array), F-002 (P-6.4: tagged `npm test` zero-test report).
- Fixed, attested PARTIAL, residue shipped as a known issue by the operator's ruling (2026-11-27: "Ship as known issue (Recommended)"): F-003 (AC-9's check). The original defect is closed; the residue is KI-4.
- **Unreviewed residue: fixed in this revision, not attested and not blind-reviewed:** F-013 (P-9.1 removed, AC-9's no-test line restored), F-014 (P-2.3 asserts every field for both claims), F-015 (new pin P-3.7), F-016 (new pin P-5.3). The Review record itself and the "Known issues" wording were also added after the last reviewed revision (`6e0c1aab`).
- Fixed without attestation (MINOR and NOTE, no attestation required): F-005 (P-3.6), F-007 (P-4.5), F-008 (P-5.2), F-009 (P-1.4), F-010 (P-1.1), F-012 (Before the build).
- Late findings: none recorded (F-015 and F-016 were outside the cycle 2 diff but have no FIXED attestation).
- Escalated rejections: none.
- Build obligations the review bound to pins: P-1.1, P-1.4, P-2.3, P-3.6, P-3.7, P-4.5, P-5.2, P-5.3, P-6.4.
- Known issues: `.claude/specs/verification-integrity.known-issues.md`, 7 entries (KI-1 to KI-5 from the review, KI-6 and KI-7 from the spec).
- Approval: the operator approved on 2026-11-27 as an override of the HELD gate ("Approve (override)"), with KI-1 named as a departure from the spec's AC-8.
- Unreviewed post-approval edit (2026-11-27, approved by the operator): the Research bases row moved from `origin/main` at `4eab589` to `main` at `e1d1def`. That commit changes only `plugins/spec-workflow/review-tracker/test/test-impl.sh` (two `sed -i` calls made portable to GNU sed, so the Verification command passes in the approved environment). No step, pin or check changed.
- Unreviewed post-approval edit (2026-11-27, approved by the operator): the Research bases row moved to `main` at `617f005`. After the first build was aborted, the operator had the four steps written by hand on a branch (step 1 on the vendored `sh-syntax` shell parser instead of a hand-written rule) and squash-merged it. The rebuild from this base verifies that work: each step is already on the base.
