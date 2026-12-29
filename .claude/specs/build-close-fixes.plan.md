# Plan: A finished build can close as complete
> Status: APPROVED by user on 2026-12-26

Spec: `.claude/specs/build-close-fixes.md` (APPROVED by user on 2026-12-26).

## Context

`close_impl_run` refuses `complete` while a contract clause is outstanding. Two builds that were done and proven had to close as `wave_cap`, for three reasons, and three builds paused once each for a fourth one. All paths below are in `plugins/spec-workflow/review-tracker/`.

- **Structured checks.** A check written as `{runner, files}` has no `argv`. `contractReceipts` compares the receipt's `argv` with the check's (`server/impl.mjs:3490`), so a verified receipt never counts. The deployment runs `synthesizeCheckArgv(params) ?? params.argv` and stores that (`server/orbstack.mjs:1617`).
- **An accepted flag.** `contractHolds` (`server/impl.mjs:3532`) holds every clause that a flagged test file concerns until the flag is answered OK. When the operator accepts the task, no review follows, and `acceptTask` (`:12936`) neither names the flag nor can be called on a done task.
- **A repaired flag.** The answer is read only from the last lane of the task that raised the flag (`:3540`, `:3551`). A later step that repairs the test cannot clear it, and its reviewer is not asked.
- **An unusable push address.** `observeRemoteRefs` (`:3297`) skips a remote only when both readings are equal and readable (`:3309`). An address that could not be read at the start and cannot be read now is a new hold.

Tried on the code of the research base, with the fake docker of the tests: a merge receipt of a structured `php-assert` check is `verified` with exactly the synthesized command, and its clause stays `pending: no tracker-run result yet (for receipt:AC-1)`. After an accepted PROBLEM flag, a second task that restores the assertion is attested FIXED with a prompt that does not mention the flag, both clauses stay `blocked`, and `complete` is refused. A clone with the push address `no-push` gets the hold `verification_unavailable` at its first merge.

Design choices:
- **A flag has a full name**, `<task>/<lane>/<flag>`, for example `T-1/L-1/J-1`, because `J-1` repeats from lane to lane. One function lists the open flags with their names; the holds, the operator's call, the later review and the report all use it.
- **One new call settles flags**, `accept_test_flags`, for a task just accepted and for one done long ago. `resolve_task` keeps its meaning and only names what is open. The call is the operator's: headless decider sessions may not make it.
- **The later review answers with its own line**, `EARLIER T-1/L-1/J-1: OK|PROBLEM`. A `FLAG` line would count against the later task's own verdict and make `autoPlanReading` (`:480`) call the output unclear.
- **An address counts as unusable only when the build recorded it so at its start.** Builds created before this change have no such record and behave as today.

## Load-bearing assumptions
- Spec C (pdd-mutation) and the build of `test-result-fixes` have landed on `main` (`471f6dea`, plugin 0.48.0, tracker 1.47.0). Both changed `server/impl.mjs`; every line cited here was checked again on that commit.
- A lane that merged is an ancestor of every lane that starts from a later merge. Step 3 checks this with git for each flag and does not rely on it.

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | `main` | `471f6deadef6e2a33a87aaa0aac3bb60ed525c92` |

## Service status
| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| OrbStack (local Docker Compose, the environment recipe's `tracker` service) | in service | "Confirm all in service (Recommended)" (2026-12-26) | it ran the builds of 2026-12-25 and 2026-12-26 | the build's preflight and container receipts; no step's code calls it, the tests use a fake `docker` |
| TLC (the pinned jar tla2tools 1.7.4 with a local Java 11 or newer) | in service | "Confirm all in service" (2026-12-25, for Spec C) | ran in the builds of Spec B and handover-fixes on this Mac; the build image has it with Java 17 | two regression checks of the Verification section: `connected-guards-current` and `replay-ki20`; no step's code calls it |

## Stakes
- Never acceptable: a build closes as `complete` with a clause that nothing proved and the operator did not accept by name, or a publication goes unnoticed because of this change. Such a finding never ships as a known issue.
- Routine scale and workflow: a few builds a day; every build runs in its own clone with pushing switched off.
- Acceptable to ship and fix later: a hold or refusal that is too strict, a wrong wording, and anything that needs a hand-made state, altered tool output or an unusual operator action.

## Steps

Every step runs only the test files it names, never the whole suite. Steps 1 to 4 all write `server/impl.mjs`, so they land one after the other. No step changes a line that the coverage lists of KI-2, KI-14 and KI-20 name in `server/impl.mjs` (`closeTask`'s hand-over of tests, the parts of `record_lane_attest` that decide a verdict or a closing, `flag_misses`); `connected-guards-current.test.mjs` shows it.

### Step 1. A structured check's receipt is credited
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/structured-receipt-credit.test.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (contractReceipts :3465-3508), `plugins/spec-workflow/review-tracker/server/runtime-proof-batch.mjs` (synthesizeCheckArgv :91), `plugins/spec-workflow/review-tracker/server/orbstack.mjs` (check :1615-1617), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (passingPreflight :135-174)

- `contractReceipts` compares the receipt's `argv` with `synthesizeCheckArgv(checkDef) ?? checkDef.argv`. The comparisons of service, expected line, target and environment stay as they are.
- When neither gives a command, the check matches no receipt.
- `passingPreflight` in the test helper reads `def.argv`, which a structured check lacks. It uses the same function.

Acceptance condition: a structured check counts when the command the tracker generates for it was the one that ran.
Falsifying example: a receipt for another file list or another pin is credited, because only the claim is compared.

### Step 2. The operator settles a flag by its name
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/server/orchestration.mjs`, `plugins/spec-workflow/review-tracker/bin/decider.mjs`, `plugins/spec-workflow/review-tracker/test/accepted-test-flags.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (contractHolds :3532-3594, acceptTask :12936-13019, resolve_task :13021, writeReport :13208-13210), `plugins/spec-workflow/review-tracker/server/orchestration.mjs` (IMPL_TOOLS :356), `plugins/spec-workflow/review-tracker/bin/decider.mjs` (DENIED_TOOLS :42), `plugins/spec-workflow/review-tracker/test/flagged-check-across-repos.test.mjs`

- The part of `contractHolds` that finds a task's open flags becomes a function of its own. It gives for each open flag: the full name, task, lane, the lane's iteration and head, kind, file, why it was raised, and the reviewer's answer and words when there are any. `contractHolds` uses it and finds the affected clauses as today. Its text stays `J-1 <file>: <kind>` and gets the full name in brackets behind it.
- New tool `accept_test_flags {run_id, flags: [<full name>, ...], reason}`. It takes flags of tasks that are `done` or `skipped`. An unknown name, a flag that is not open, a flag of a task still being worked on, an empty list or an empty reason refuses the whole call, and nothing is written.
- It stores one entry per flag in `s.accepted_test_flags`: the fields above, the reason, the time and the clauses the flag held. An entry settles a flag only while task, lane, iteration, id, kind and file are the same.
- The call takes away the hold and nothing else. The status of a clause is then worked out from its checks as for any other clause.
- `resolve_task accepted` also returns `open_flags` when the task has some: name, kind, file, answer and the reviewer's words. The `note` of the answer names the new call.
- The report gets the section `## Test flags accepted by the operator (not checked)`: name, file, kind, the reviewer's answer and words, the operator's reason and the clauses.
- `accept_test_flags` is listed in `IMPL_TOOLS` and in `DENIED_TOOLS`.

Acceptance condition: a build whose only obstacle is a flag the operator named closes as `complete`, and the report says who decided.
Falsifying example: accepting the task, or naming one flag of two, clears both.

### Step 3. A later review is asked about an earlier flag
Depends on: step 2
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/earlier-test-flags.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (attesterOwnLines :1907, mergesOf and landsLane :3660-3661, effectiveDiffBase :7961, assign_lane_attest :9026-9284, record_lane_attest :9300-9510), `plugins/spec-workflow/review-tracker/test/flagged-check-across-repos.test.mjs`

- `assign_lane_attest` looks for open flags (step 2's function) that belong to another task which is `done` or `skipped`, lie in the lane's repo and in a file that the lane's diff changes (`git diff --name-only --no-renames <attest base>..<lane head>`), and whose lane head is an ancestor of this lane's head. A lane that does not contain the flagged change is not asked: its reviewer would judge a file without the weakening.
- For these the prompt gets the section `## Earlier test flags on files this change touches`. Each entry has the full name, kind, file, why it was raised, the earlier reviewer's answer and words, and the original change to that file: the output of `git diff` over the earlier lane's own range, at most 200 lines, and the command for the whole of it. When git cannot give that diff, the flag is not asked and stays open.
- The section asks whether the file as it stands at this head still has the weakness, and for one line per flag before the ATTEST line, outside code blocks: `EARLIER <full name>: OK — <why>` or `EARLIER <full name>: PROBLEM — <what is still weaker>`. It says that these lines do not change the verdict on this task.
- The names asked are kept on `lane.attest`. `record_lane_attest` reads the answers from `attesterOwnLines` for those names only, and stores them as `earlier_flags` in the history row of the attestation, with the identity of step 2. A name with both answers counts as PROBLEM. A missing answer is stored as missing; the review is not asked again for it, and the verdict on the task does not depend on any of it.
- A flag is cleared by the answers of lanes that have landed in a merge (`mergesOf`, `landsLane`) and whose attestation covers the lane's last iteration. The newest wave with an answer decides, and every answer in it has to be OK.
- Without such a flag the prompt has the same bytes as before.

Acceptance condition: a step that repairs a flagged test lets the build close without a decision of the operator.
Falsifying example: the later reviewer's `FLAG J-1: OK` about an edit of the same file clears the earlier `J-1`.

### Step 4. An address that cannot work does not pause the build
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/unusable-push-address.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (repoOf :2658, remoteRefs :3214-3231, observeRemoteRefs :3297-3357, resolve_remote_hold :3389-3413, the state of a new build :5930-5938 and :6294-6341, the report's remote section :13243)

- One function says whether an address cannot work. It is a local path: no `://`, and no colon before the first `/` or, without a `/`, no colon at all: the rule by which Git tells a host from a path. So `git@host:org/repo.git` and `host:repo` are hosts. Taken from the repo's folder, none of `<path>/.git`, `<path>/HEAD` and `<path>.git` exists, and each is missing for certain (`ENOENT` or `ENOTDIR`). Any other error, and every address with a scheme or a host, counts as one that may work.
- A new build stores, per repo and beside `remote_refs`, the names of the addresses that could not be read and cannot work at that moment. `repoOf` hands the list on. `create_impl_run` names them in `warnings`.
- `observeRemoteRefs` skips an address when it is on that list, both readings failed, and it still cannot work. Everything else stays: an address that becomes readable, one that stops being readable, one added later and one on the network still give a hold.
- `resolve_remote_hold` with `verification_restored` asks today that every address can be read. It leaves out the ones that `observeRemoteRefs` would skip.
- The report lists them under `## Addresses not watched`, with the reason.

Acceptance condition: a build clone with the push address `no-push` gets through its merges without a hold, and no other unreadable address does.
Falsifying example: an `ssh` address that refuses the connection at the start and at the merge is skipped too.

### Step 5. The instructions and the release
Depends on: step 1, step 2, step 3, step 4
Files:
- `.claude/specs/monotonic-gate-convergence.guards/KI-2/Coverage.json`, `.claude/specs/monotonic-gate-convergence.guards/KI-14/Coverage.json`, `.claude/specs/monotonic-gate-convergence.guards/KI-20/Coverage.json`
- `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `docs/reliability.md`, `docs/development.md`
- `plugins/spec-workflow/README.md`, `plugins/spec-workflow/review-tracker/README.md`, `.claude/specs/handover-fixes.known-issues.md`
- `.claude-plugin/marketplace.json`, `plugins/spec-workflow/plugin.json`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `plugins/spec-workflow/.codex-plugin/plugin.json`, `plugins/spec-workflow/.antigravity-plugin/plugin.json`
- `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/server/package.json`, `plugins/spec-workflow/review-tracker/server/package-lock.json`, `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs` (resync :27-34), `plugins/spec-workflow/skills/spec-ralph/SKILL.md` (Flags :184, accepted :246, what a decider never decides :413-422), `docs/reliability.md` (Remote observations :80-86), `docs/development.md` (the table of test files :123), `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (SERVER_VERSION :112), `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs` (P-7.3 :105-118)

- `spec-ralph/SKILL.md`: the bullet on flags says what an `EARLIER` line is. The paragraph on `accepted` says that the answer names the open flags, that each one is shown to the operator, and that `accept_test_flags` is called only on the operator's ruling with their words. The list of what a headless session never decides names the call.
- `docs/reliability.md` says which address is not watched, and that it is held again once a repository appears there.
- The row of KI-26 in `handover-fixes.known-issues.md` gets the status `fixed by build-close-fixes on <date>`. `docs/development.md` gets a row per new test file, and the tracker's README names the new call.
- The plugin goes from 0.48.0 to 0.48.1 and the tracker from 1.47.0 to 1.47.1, in every place that names one. The README gets a section for it at the top of its releases, and P-7.3 of `plan-citation-docs.test.mjs` expects it. In `review-tracker.mjs` only the text of `SERVER_VERSION` changes.

- The new lines in `server/impl.mjs` move the code that the line lists of KI-2, KI-14 and KI-20 name. `guard-maintain.mjs resync` writes the new line numbers, once this step's other changes are committed. It only moves line numbers and notes the commit they were read at (`synced`): no model, rule, bound or description changes. When a covered text itself changed, the step stops and says so: that needs the operator's recheck. A later repair of `server/impl.mjs` runs it again.
- The stored replay and mutation results of KI-14 and KI-20 and the line numbers in the `mirrors:` comments of the three guard models belong to the old content of `server/impl.mjs`. They are renewed once, after the build has closed (receipt R-3), not by a step. Until then `mutation-connected.test.mjs` fails with `not run on this version` and `handover-guards.test.mjs` fails on the `mirrors:` lines; that is expected and no defect of a step.

Acceptance condition: an operator who reads the skill finds the call that settles a flag, and every version agrees.
Falsifying example: the skill lets the orchestrator settle a flag on its own judgment.

## Critical files
- `plugins/spec-workflow/review-tracker/server/impl.mjs`: written by steps 1 to 4, one after the other. The plans `test-result-fixes` and `lane-start-fixes` change it too, so the three builds run one after the other and each is rebased on the one before.

## Reused utilities
- `synthesizeCheckArgv`, `mergesOf`, `landsLane`, `effectiveDiffBase`, `attesterOwnLines`, `mdCell`.
- The test helpers `env.mjs` and `realign.mjs`, and the plan and spec of a small contracted build in `flagged-check-across-repos.test.mjs` as the model for the new tests.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/structured-receipt-credit.test.mjs` |
| AC-2 | 2 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/accepted-test-flags.test.mjs` |
| AC-3 | 3 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/earlier-test-flags.test.mjs` |
| AC-4 | 4 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/unusable-push-address.test.mjs` |

## Pins
- P-1.1 [AC-1.E1] In a real build with the fake docker, AC-1 has the check `{service: "web", runner: "php-assert", files: ["a_test.php"], expected: "AC-1 passed", observation: "..."}`. After T-1 is attested FIXED and merged, `impl_status` gives `AC-1.E1` the status `satisfied` with the merged head as its revision. The same holds for a check `{service: "web", runner: "vitest", files, pins: ["P-1.1"], expected, observation}` with a verified merge receipt of the command that `synthesizeCheckArgv` gives for it. Neither check has an `argv` of its own: the test helper's default check brings one, which would win, so the test asserts that it is absent.
  Wrong answer: the receipt's argv is compared with the check's own argv, which a structured check does not have.
- P-1.2 [AC-1.E2] The same build, with a verified merge receipt that differs from the check in one point: another file list, another pin (the Vitest check of P-1.1, whose receipt is credited until only the pin differs), another service, another expected line, another environment. For each of the five the clause is `pending`.
  Wrong answer: a structured check matches every receipt of its claim.
- P-1.3 [AC-1.I1] A check with its own argv is credited by a receipt with that argv, and not by one with another argv.
  Wrong answer: a check that has an argv is matched by its claim alone.
- P-2.1 [AC-2.E1] T-1's reviewer answers `FLAG J-1: PROBLEM`, the operator accepts T-1, and it merges. `accept_test_flags` with `T-1/L-1/J-1` and a reason is made on the done task. Afterwards no clause is `blocked`, and once the other task is done and merged `close_impl_run` with `complete` succeeds.
  Wrong answer: the call is refused because the task is done.
- P-2.2 [AC-2.E2] T-1 has two open flags in two test files and is accepted. Both hold their clauses. After the call names the first, the second still holds its clauses, `complete` is refused with those clauses, and their `reason` in `impl_status` has `T-1/L-1/J-2`. A call with an unknown name beside a right one, one for a task whose lane is still at work and one without a reason are refused, and the state file keeps its bytes. In a build where T-1 and T-2 are both accepted with an open `J-1` that holds a clause of its own, the call for `T-1/L-1/J-1` leaves the clause of `T-2/L-2/J-1` blocked, `complete` is refused with that clause, and its `reason` in `impl_status` has that full name.
  Wrong answer: any flag of the named task, or every flag with the number `J-1`, is settled.
- P-2.3 [AC-2.E3] The answer of `resolve_task accepted` has `open_flags` with the name, the kind, the file, `PROBLEM` and the reviewer's words. For a task without an open flag the key is absent.
  Wrong answer: only the ids `J-1` and `J-2` are returned.
- P-2.4 [AC-2.E4] The report has `## Test flags accepted by the operator (not checked)` with the flag's name, the reviewer's words, the operator's reason and the clauses it held.
  Wrong answer: the report lists the flag without the operator's reason.
- P-2.5 [AC-2.I1] After the flag was settled, a clause whose check has not run yet is `pending`, one whose check failed at the last merge is `violated`, and one whose evidence went stale is `stale`.
  Wrong answer: a clause whose flag was settled counts as satisfied.
- P-3.1 [AC-3.E1] T-1 is accepted with a PROBLEM flag and merged. T-2 changes the flagged file: its review prompt has `T-1/L-1/J-1`, the first reviewer's words and the removed assertion line of T-1's diff. A T-2 that does not touch the file has no such section, and when its review answers `EARLIER T-1/L-1/J-1: OK` unasked, the flag still holds its clauses after the merge. Neither has a T-2 of the same wave, whose lane does not contain T-1's change.
  Wrong answer: every open flag is asked, whatever the lane contains, or an answer nobody asked for counts.
- P-3.2 [AC-3.E2] T-2's review has `EARLIER T-1/L-1/J-1: OK — restored`. The clauses are still `blocked` before T-2 is merged and no longer after it, and `complete` succeeds.
  Wrong answer: the flag is cleared as soon as the answer is recorded.
- P-3.3 [AC-3.E3] T-2 raises a flag of its own on the same file. Its review answers `FLAG J-1: OK` and gives no `EARLIER` line. After the merge T-1's flag still holds its clauses.
  Wrong answer: an OK to any flag with the same file and kind clears the earlier one.
- P-3.4 [AC-3.E4] After the merge the flag stays open for each of these reviews of T-2: `EARLIER ...: PROBLEM`, no answer, an OK inside a code block, and an OK followed by a PROBLEM. In each case T-2 is done with its own FIXED verdict. A later task that changes the flagged files of two merged tasks, each with an open `J-1`, is asked about both, with both full names and both diffs; its review answers OK for `T-1/L-1/J-1` only, and after the merge the clause of `T-2/L-2/J-1` still blocks `complete`. After a PROBLEM, a T-3 of a later wave that touches the file is asked again, and its OK clears the flag once it is merged.
  Wrong answer: a missing answer counts as OK, or the answers are read by the number `J-1`.
- P-4.1 [AC-4.E1] In a build whose clone has the push address `no-push`, `record_wave_merge` returns no `remote_holds` and no incident for it, at the first and at the second merge, and `create_impl_run` named the address in `warnings`. Then the same path is made to lead through a symlink loop: the third merge has a `verification_unavailable` hold, although both git reads fail as before.
  Wrong answer: only the first merge is let through, or an address on the list is skipped without looking at the path again.
- P-4.2 [AC-4.E2] After the first merge a bare repository is made at that path, empty or with a branch. The next merge has a hold for `origin#push:no-push`.
  Wrong answer: an address on the list of the start is never looked at again.
- P-4.3 [AC-4.E3] Each of these gets a hold at the first merge: the push addresses `ssh://127.0.0.1:1/x`, `git@127.0.0.1:x/y.git` and `nohost.invalid:repo` from the start, a local bare repository that is removed after the start, and a local path that leads through a symlink loop (`ELOOP`, for root as well, because the tests also run as root in a container). No real `ssh` is started: the test sets `GIT_SSH_COMMAND` to a stand-in that exits with 255. In another build with `no-push`, the fetch repository is moved away for one merge and put back: that hold can be resolved with `verification_restored`.
  Wrong answer: every address that was unreadable at the start is skipped.
- P-4.4 [AC-4.E4] The report of the build of P-4.1 has `## Addresses not watched` with `origin` and `no-push`. A build without such an address has no such section.
  Wrong answer: the report says nothing about the address.

## Verification
One file per command.

- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/flagged-check-across-repos.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-attest.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/schema-and-protocol.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/connected-guards-current.test.mjs` after step 5
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-ki20.test.mjs`

## Protected paths
- `.claude/specs/*.guards.evidence/**`
- `.claude/specs/guard-integrity.guards/**`
- `.claude/specs/monotonic-gate-convergence.guards/**`

## Receipts (run once, by hand)
- R-1: done on 2026-12-27, before the build's Go: the cited lines are checked again on `471f6dea`, and R-3 settles how the stored replay and mutation results of KI-14 and KI-20 are made again.
- R-2: after the merge, on a copy of the state of osa run dbdcf1be: the clauses of AC-2, AC-3, AC-5, AC-6, AC-12 and AC-16 are no longer outstanding for want of a receipt.
- R-3: after the build has closed, on its last commit and before it is merged: the line numbers in the `mirrors:` comments of `Settle.tla`, `Converge.tla` and `Attest.tla` are renewed, digits only, with a diff check; then `guard-replay.mjs` and `guard-mutate.mjs` run for KI-14 and KI-20, with at most one paid Codex call (`--review`, for KI-20), and the new result files are committed. Then `handover-guards.test.mjs` and `mutation-connected.test.mjs` pass.

## Review record
- Run `r-5c7d9765-2e9f-484d-8266-57468ea29ddc`, mode adversary, confirmation scope diff, 2 of 3 cycles, both with the strategy review. Closed with the gate OPEN on revision `cfcb6fce609d9cc39177715f0ae6acb56c00c4cc752eb85d7ac5989f91c5974f`.
- Lanes: 2 (under 3): `codex` verify (gpt-6.3-astra) and `claude-blind` discover (claude-fable-5-2, the vendor of the plan's author). No failover, no lens in-session.
- Late findings, reported outside the second cycle's changes, fixed and attested FIXED: F-007 MAJOR (two earlier flags with the same J-number in one later review), F-008 MAJOR (no service row for TLC).
- Escalated rejections: none.
- Not reviewed blind: the edits made after the second cycle's review (F-007 to F-012). Codex attested F-007 and F-008 on the final text.
- Edited after the approval, with the operator's yes (2026-12-26): step 5 may change the three `Coverage.json` lists and runs `guard-maintain.mjs resync`, and `connected-guards-current` runs after step 5. Without it that check could not pass, because steps 1 to 4 move the lines that the lists name. Codex (gpt-6.3-astra) checked the edit: files, order and the resync are right. It asked for two wordings, this entry and the `synced` note in step 5; both were added afterwards and not checked again. Its answer: `review-run/post-approval-edit/codex.md`.
- Otherwise only this record and the status line were added after the approval.
- Syntheses: `review-run/r-5c7d9765-2e9f-484d-8266-57468ea29ddc/review-synthesis-c1.md`, `review-run/r-5c7d9765-2e9f-484d-8266-57468ea29ddc/review-synthesis-c2.md`.
- Known issues: 1, in `.claude/specs/build-close-fixes.known-issues.md`.
- After Spec C and the build of `test-result-fixes` landed (2026-12-27), unreviewed: cited lines and research base moved to `471f6dea`; step 5 names the versions, lists the tracker's package files, whose version a test compares, and says which two tests stay red until the build has closed; R-1 is done and R-3 is new. No pin and no criterion changed. The operator approved these edits with the build's Go on 2026-12-27.
