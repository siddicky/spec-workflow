# Verification integrity: three gate fixes
> Status: APPROVED by user on 2026-11-27

## Goal
Close three recorded gate defects of the review tracker: a lane with no legal next step when a check passes on the host and fails in the approved environment (KI-42 of `harness-realign`), a build authorized by a superseded preflight (KI-22 of `harness-realign`), and a Node check credited although no test ran (KI-53 of `harness-realign`). KI-50 of `harness-realign` is already fixed on `4eab589` and is only marked so.

This is the first slice of the 2026-11-27 research briefing's backlog. The rest of that backlog is listed under Non-goals.

## Project state
- Work: existing. A change to the review tracker that ships today (plugin 0.23.0, tracker 1.26.0).
- What exists that the change must fit:
  - **Lane iteration recording.** `record_lane_iteration` runs the lane's runtime claims in a deployment (`autoRuntimeClaims`, `server/impl.mjs:1508-1522`), then demands a `verified` receipt for each (`requireRuntimeClaims`, `server/impl.mjs:1494-1506`, called at `:4478`) before it writes anything to the lane (`:4479`). A refusal saves nothing: the lane stays `running` with a finished `result.json`. `reset_lane` refuses a finished iteration (`server/impl.mjs:6212`).
  - **Receipts.** `check` in `server/orbstack.mjs:437-473` writes an `E-…` receipt with `outcome` (`verified` or `blocked`), `exit_code`, `reason`, the claim, service, argv and the images of the live containers. It stores no raw output, on purpose (`:468`). A check that ran and failed, printed no expected line, reported no test run or timed out gets a `blocked` receipt (`:451-461`). A deployment that is not ready, or a service with no single healthy container, makes it throw before any receipt is written (`:442-446`).
  - **Preflight pass records.** One JSON file per repo under `<state dir>/preflight/` (`server/environment.mjs:377-393`). The state directory is shared by every session of the user (`server/environment.mjs:20-24`). A preflight deletes the records of its repos first (`server/impl.mjs:3373`, `:2690-2694`) and writes them after its checks pass (`:2709`). `create_impl_run` accepts a build when a record matches the recipe hash, base commit, `path_env` and repo set (`:2544-2556`), and deletes the records on creation (`:3025`, `:3363`). Nothing ties a written record to the preflight that is still current.
  - **Check results.** `checkResult` in `bin/check-delta.mjs:414-491` takes the plan's tag before any inference from the output (`:416`). The zero-test rule applies only to `behavioral_test` and `regression_check` rows (`:418`, `:476`, `:481`). A word after `node --test` counts as a file argument only when it has a test-file extension; any other word makes the classifier fall back to the shape of the entry's title, which is how a directory or a glob is handled (`:327-331`, `:349`, `:369`).
- Limits:
  - No sandbox, trust-boundary or secret-isolation work. Receipts keep storing no raw output.
  - The claim check that runs in the container (`server/orbstack.mjs:456`) is unchanged: the zero-test change is in `checkResult` only.
  - A row that is not a Node test run keeps today's behaviour: other runners' rules are unchanged, and a property pin's runner row stays a `static_assertion` (`server/impl.mjs:924-930`).
  - Open runs and stored receipts stay readable; no migration of `tracker.json`.
  - The fixes must not add a timing-dependent test (KI-45 is one already).

## Fact base
- Codebase: `plugins/spec-workflow/review-tracker` (Node `.mjs`; `server/impl.mjs`, `server/environment.mjs`, `server/orbstack.mjs`, `bin/check-delta.mjs`; tests under `test/`).
- Research (verified):
  - KI-42 dead end as described above (verified: `server/impl.mjs:1494-1522`, `:4466-4479`, `:6212`; `server/orbstack.mjs:437-473`).
  - KI-22: no generation, lock or fence on the pass record (verified: `server/impl.mjs:2544-2556`, `:2690-2710`; `server/environment.mjs:377-393`).
  - KI-53, tagged case: `checkResult({cmd: "node --test --test-name-pattern=nomatch a.test.mjs", check_kind: "static_assertion"})` returns `executed_count 0`, `acceptance_valid true` (reproduced on `4eab589`, Node 26.13.0, spec and TAP reporters).
  - KI-53, extensionless case: `node --test unit`, where the relative file `unit` registers no test, prints `ok 1 - unit` and is credited as one executed test on a strict (`require_ran`) row tagged `behavioral_test` (reproduced, same setup). An ordinary row was not run.
  - KI-50 is fixed: an `npm test` row that wraps a no-match `node --test` run is refused, tagged or untagged, under both reporters (reproduced; regression tests `test/npm-untagged-zero-test.test.mjs`, `test/npm-extensionless-zero-test.test.mjs`, added in `83f3679`).
  - The wave merge has the same shape: `record_wave_merge` calls `requireRuntimeClaims` at `server/impl.mjs:5260`, before `wave.merge` is set at `:5261`, so a failed container claim there is refused with nothing recorded (verified: `server/impl.mjs:5258-5261`).
  - A repeat `create_impl_run` for a plan with an open run resumes that run (verified: `server/impl.mjs:2913-2917`).
- Research (unverified):
  - What Node 22 prints for the two KI-53 cases (only Node 26 was run).
  - Whether `retry_wave_verification` is the exit for the wave-merge case above.
- User: scope, stakes and the approaches (rounds 1 to 3).

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| 1 | This spec covers KI-42, KI-22 and KI-50/53 only | 1 | The backlog is larger than one spec; these have a failing case today |
| 2 | KI-9, KI-34, KI-43 and KI-45 stay known issues | 1 | Test-quality gaps in the harness's own suite, not gate defects |
| 3 | Stakes: ship and fix later | 1 | No money, data or exposure involved |
| 4 | KI-42: a container claim check that wrote a `blocked` receipt is recorded as a failed iteration | 2 | Gives the lane a legal next step without a deployment per iteration |
| 5 | KI-42: a timeout is on the failed-iteration side | 3 | A check that always hangs ends at the iteration cap instead of refusing forever |
| 6 | KI-42: the next executor is told, per failed claim, the claim, service, command, exit code, the receipt's reason and image, and the path of the approved recipe so it can run the check again. No raw container output is stored or passed on | 3 | Keeps the no-raw-output rule; the image and recipe show a host and container mismatch |
| 7 | KI-42: a deployment that cannot start, or a check that throws before it runs, is refused as today and uses up no iteration. A refusal that repeats for the same iteration ships as a known issue | 3 | It may be an infrastructure fault and should not burn iterations |
| 8 | Zero tests: Node output only. A row whose output is a Node test report with zero executed tests is refused whatever its tag, and a file given to `node --test` that registers no test is not counted as an executed test whatever its name | 2 | The recorded fix for KI-53; a wider rule risks refusing property-pin runner rows |
| 9 | KI-53 is in scope, reversing the earlier out-of-scope ruling recorded in its entry | 1, 2 | Operator's choice |
| 10 | KI-50 gets no build work; its Status is set to fixed | 2 | It no longer reproduces and has regression tests |
| 11 | KI-22: a superseded preflight's pass never authorizes a build. The fence is a generation kept on disk in the shared state directory; where it is checked (at the write, at the read, or both) is the plan's choice | 2 | The state directory is shared across sessions, so the fence cannot live in memory |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| KI-42: run the lane's own checks in the approved environment | Host and container cannot disagree, but needs a deployment every iteration and changes the executor environment, next to the excluded sandbox work | Rejected | 2 |
| KI-42: let `reset_lane` take a finished iteration whose receipts failed | Smallest change, but the executor learns nothing about why and repeats the work blind | Rejected | 2 |
| KI-42: leave as is | A lane in this state has no legal transition except relaunching and resetting in flight | Rejected | 2 |
| KI-42 feedback: keep a bounded tail of the container output in the receipt | Most useful to the executor, but reverses the no-raw-output rule and can put a secret in a prompt | Rejected | 3 |
| KI-42 feedback: claim, command, exit code and reason only | Smallest change, but "check failed (exit 1)" gives the executor little to act on | Rejected | 3 |
| KI-42 timeout: refuse and use no iteration | Safe for a slow machine, but a check that always hangs refuses forever | Rejected | 3 |
| KI-42 cannot start: allow `reset_lane` after a refusal, or fail after two refusals | Closes the last dead end, but adds a state rule for a case not yet seen | Rejected (known issue) | 3 |
| Zero tests: any recognised runner, whatever the tag | Covers more runners, but could refuse property-pin runner rows tagged `static_assertion` | Rejected | 2 |
| Zero tests: leave KI-53 a known issue | No work, but a tagged row keeps being credited with no test run | Rejected | 2 |
| KI-22: a lock that refuses an overlapping preflight | Simpler to reason about, but a crashed preflight leaves a lock that needs an expiry rule | Rejected | 2 |
| KI-22: defer | Needs two overlapping preflights on one repo, which is rare; but the result is a build authorized by a stale pass | Rejected | 2 |

## Unconfirmed assumptions
- A failed iteration recorded for a container failure counts toward the lane's iteration cap like any failed check.
- Creation's own invalidation of the pass records (`server/impl.mjs:3025`, `:3363`) also supersedes any preflight still running on those repos.
- Node 22 reports the two KI-53 cases the way Node 26 does.

## Acceptance criteria
AC-1 (KI-42, new). Given a lane whose `result.json` says every host check passed and whose runtime claim check ran in the deployment and wrote a `blocked` receipt (a non-zero exit, a missing expected line, a no-tests report or a timeout), `record_lane_iteration` records the iteration as failed: the lane's iteration count rises by one, the lane can be assigned its next iteration, and no error is thrown. Today it throws "OrbStack evidence required …" and saves nothing.

AC-2 (KI-42, new). The next iteration's executor prompt for that lane names each failed claim with its service, command, exit code, the receipt's reason and image, and the path of the approved recipe, and contains no container output.

AC-3 (KI-42, existing behaviour kept). `record_lane_iteration` still refuses, with the lane's iteration count unchanged, when the deployment cannot start, when the claim check throws before it writes a receipt, when a claim has no receipt at all (a manual check not yet run), and when its only receipt comes from a deployment not started from the approved recipe.

AC-4 (KI-22, new). With two preflights A and B on intersecting repos, interleaved as: A invalidates, B invalidates, B is refused or fails, A's checks pass. `create_impl_run` for those repos is then refused for want of a preflight pass. The test drives this order with explicit steps or a barrier, never a sleep. Today A's record is written and the build is accepted.

AC-5 (KI-22, existing behaviour kept). A single preflight that passes, followed by `create_impl_run` with the same recipe, base commit, `path_env` and repo set, is accepted, and after that creation no pass record remains for those repos.

AC-6 (KI-53, new). A row tagged `[static_assertion]` whose output is a Node test report with zero executed tests (for example `node --test --test-name-pattern=nomatch a.test.mjs`) gets `acceptance_valid: false`, under the spec and the TAP reporter. Today it is `true`.

AC-7 (KI-53, new). A row running `node --test unit`, where the relative file `unit` registers no test, gets `executed_count: 0` and `acceptance_valid: false`, as a strict row and as an ordinary one, under both reporters. Today the strict row is credited with one executed test.

AC-8 (existing behaviour kept). These are accepted or refused exactly as today: a `[static_assertion]` row that is not a Node test run; a property pin's runner row; a `node --test` row in which a real test ran, including a test whose title equals no file argument; and a `node --test` row given a directory or a glob, both with a real test (accepted) and with a name pattern that matches nothing (refused).

AC-9 (no test: a record edit). In `.claude/specs/harness-realign.known-issues.md`, KI-50's row ends with a Status of fixed, naming `83f3679`.

## Stakes
- Never acceptable: None beyond the defaults.
- Routine scale and workflow: one operator running a handful of builds a day, usually one preflight at a time; Node checks are the common case in this repo; a host and container Node version mismatch has happened once in a real build (KI-42).
- Acceptable to ship and fix later: a regression in any of these paths, found when a build shows it; a runner other than Node crediting zero tests behind a `[static_assertion]` tag; a lane whose deployment can never start, refused on every record with no exit; the same host-pass, container-fail refusal at the wave merge.

## Non-goals
- Sandbox, trust-boundary and secret-isolation work (briefing section 9.1, KI-5, KI-6).
- Independent acceptance obligations, requirement-directed mutation testing and a receipt schema v2 (`obligationId`, `oracleSha256`).
- First-divergence state diagnostics and replayable recovery fixtures.
- Model-checking the tracker's invariants.
- The reviewer ablation experiments and generalizing `bin/study.mjs` beyond two arms.
- KI-8, KI-9, KI-34, KI-43, KI-45.
- Running lane checks inside the approved environment.
- The wave merge's refusal on a failed container claim (`server/impl.mjs:5260`).

## Open items
- After this spec's build closes `complete`, the Status of KI-42, KI-22 and KI-53 in `harness-realign.known-issues.md` is set to fixed by `verification-integrity`. Several rows of that file (KI-34, KI-42, KI-53 among them) have no Status cell today.
- Two cases this spec leaves open belong in its own known-issues file at plan review: a deployment that can never start (decision 7), and the wave-merge refusal.
- The working tree has an uncommitted change to `bin/wave-merge.mjs` (clearing ignored files before setup). It does not overlap this scope, but a build needs a clean tree.

## Ambiguity
Score 0%, threshold 10% (source: default). Weight changes: none. Entities: scope (3), project state (3), approach (3), data shape (3), acceptance criteria (2), stakes (2), experiments (2), naming (1), all Locked after round 3. The three unconfirmed assumptions are implementation facts for the plan to check, not open decisions.

## Challenge mode
None ran. The scope was already cut to the smallest slice in round 1.
