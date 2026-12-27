# Behaviours of the former suite that the 21 current test files do not cover

Source: the test tree of `ec18744^` (`plugins/spec-workflow/review-tracker/test`). One line per behaviour, then the old test file.
`kept:<area>` = ported to `test/kept-<area>.test.mjs`. Everything else is covered by the old file only: `git show ec18744^:plugins/spec-workflow/review-tracker/test/<file>`.
Files are `.test.mjs` unless an extension is given; `test-impl.sh#n` is the n-th `== ` section. Prompt wording, docs, skills, study and tuning tools are left out.

## create / preflight / resume
- A refused creation leaves no run, index entry or `.spec-ralph` directory. test-impl.sh#2 kept:create
- Every claim needs a runtime check, a manual procedure or a stated reason; a reason for an unknown claim, or a blank one, is refused. creation-gate kept:create
- The dry run lists all refusals of a creation together, not the first one. creation-gate
- Unknown and cyclic step dependencies are refused before anything is stored. test-impl.sh#8 kept:create
- A checkout that is not the tip of the recipe's base branch is refused, naming repo and branch. creation-gate, builds-on
- A leftover worktree of a closed run is refused with its path. test-impl.sh#2
- A preflight pass is used up by one creation; the consumed generation can no longer write a record. preflight-generation kept:create
- A pass is void once the recipe, the base commit, `path_env` or the recorded baselines file changed. env-preflight, preflight-dispositions kept:create
- A preflight replaced by a newer one while it ran reports not ready and leaves no pass; in a workspace, for no repo. preflight-generation
- A failed preflight clean-up keeps the Compose state, and `stop_deployment` can retry it. env-preflight-cleanup-failure, env-preflight-stop-retry
- A Verification command red on the base is baseline-captured; one that could not run, or ran no test, blocks. preflight-dispositions
- A bypass of the preflight verification needs a reason, is reported, and still needs the receipt at close. preflight-policy
- A task without a check of its own needs a claim; builds from before that rule resume unasked. task-claims-rule
- Resume keeps the stored settings whatever it is passed (hold policy, plan adherence, reachability, contract). hold-policy, plan-adherence-flag, reach-gate-task-acs kept:create
- A tracker of another `tracker_format` is refused by every tool and left byte-identical, open or closed. tracker-format kept:plan-review
- A closed tracker of an older plugin is archived at creation; an open one is refused. create-impl-run-closed-legacy-tracker
- A second build on a repo held by an open one is refused; closing frees it. test-workspace.sh#3 kept:create
- A setup command that fails gives no baseline receipt. reliability.mjs

## route_wave
- Plan order, `max_lanes`, dependencies and shared declared files decide the wave; each deferred task names its reason. test-impl.sh#7, dec15-regressions kept:lanes
- An unknown candidate refuses the whole call. test-impl.sh#7 kept:lanes
- No new wave before the last one is merged and gated. test-impl.sh#7 kept:lanes, kept:merge
- A dependency counts once its code has merged: `done` with an unmerged branch still holds dependents. test-impl.sh#32 kept:merge
- Repair tasks go before plan tasks. test-impl.sh#7 kept:merge
- `candidates: []` opens a merge-only wave when a finished branch has not landed. test-impl.sh#33
- A dependency on a task superseded by an open task waits on that open task. test-impl.sh#35
- With every task resolved a wave without lanes verifies the run and leads to `complete`. test-impl.sh#38 kept:resolve-close
- A path cited only on `Builds on:` lines causes no wave conflict. builds-on, builds-on-clipped-routing
- With the proposal gate on, a new repair needs proposal evidence; a blocked proposal is reused, not duplicated. proposal-gate
- A failed approved merge check authorises a repair only on the revision it failed on. proposal-gate
- Grouped verification repairs need equivalent complete evidence and never cross repositories. dec15-regressions

## lanes: assign / record / reset
- A second assignment while an iteration is in flight is refused; a record without the runner's result is refused. test-impl.sh#10 kept:lanes
- `reset_lane` repeats the same iteration under a new attempt id; a result of the old attempt is stale. test-impl.sh#17 kept:lanes
- A failing check costs an iteration and is named in the next prompt. test-impl.sh#10 kept:lanes
- At `lane_iter_cap` lane and task return, with `last_branch` kept; the next lane starts from that branch. test-impl.sh#16 kept:lanes
- An iteration without a new commit on a lane that has a diff fails; the executor's exit code alone never does. executor-failed-iteration kept:lanes
- A lane whose whole diff is empty returns to routing; two empty iterations in a row return it too. test-impl.sh#25
- A check that exits 0 without running a test does not pass. pins-and-lanes.mjs
- Changing a check script or protected file fails the iteration unless the step names it or the exact path is approved. test-impl.sh#20, protected-edit-path, contract-lane
- An infrastructure-spoiled iteration is rerun on its own head and recorded with the rerun's checks. rerun-lane-checks
- A deployment that cannot start, or a missing manual receipt, refuses the record and uses no iteration. container-failed-iteration, finding-claim-replay kept:gate
- A container claim that fails uses one iteration and is described in the next prompt without its raw output. container-failed-iteration
- A receipt cited by an iteration is replayed at later iterations and merges; a failed replay fails them. finding-claim-replay
- An executor switch leaves running lanes alone; reset, returned or repinned lanes take the new executor. run-executor-switch
- A task gets the stronger model only when routed high, and keeps it after a switch. executor-high
- Untracked vendored files are committed only where the nearest `node_modules` is tracked. build-loop-vendored-commit
- A conflict lane defers setup until the conflict is resolved; markers left or committed by the executor fail the iteration. conflict-lane-setup kept:merge
- Checks and hosts see the run-base list of changed files, not the wave's. verification-changed-files

## attestation
- No `ATTEST` line for this task is no verdict: refused, the lane stays attesting. test-impl.sh#11 kept:lanes
- The builder's vendor may not attest; an attestation older than the last recorded iteration is stale. test-impl.sh#11 kept:lanes
- PARTIAL/NOT-FIXED goes back below the cap and returns at it; every earlier finding is shown to executor and reviewer. orchestration.mjs kept:lanes
- An unanswered test-integrity flag is asked once more, then demotes FIXED on a `monotonic_gate` run. ki20-ac1, ki20-ac2 kept:lanes
- FIXED with a flag answered PROBLEM is recorded PARTIAL. test-impl.sh#22 kept:lanes
- Without `monotonic_gate` the second unanswered FIXED is accepted and listed. ki20-ac3
- A REPRO block that cites no criterion, pin or stake is a note; a verdict resting only on notes closes the task. repro-handoff.mjs kept:lanes
- A malformed or unclosed REPRO block beside notes prevents that close. attest-malformed-edge-sibling, attest-unclosed-edge-before-expected
- A block rated EDGE is a note, except one citing the stakes on an unflagged run. build-loop-realism, plan-adherence-edge-notes
- Text inside fences (sample ATTEST, FLAG, PLAN, REPRO lines) is never read as an answer. attest-parser-boundaries, plan-adherence-hold
- At most five reproductions per attestation, each a new test path in the repo that its command names. repro-handoff.mjs
- A reproduction is credited only after it failed on the reviewed commit for a test reason. repro-handoff.mjs
- An unresolved infrastructure reproduction keeps the task open; a wrong command shape closes it as a note on a flagged run. monotonic-impl-convergence
- A reproduction edited or deleted by the executor is flagged to the attester and restored. repro-handoff.mjs
- A returned lane's reproductions outlive it and are verified again in the next lane. repro-handoff.mjs

## merge
- A lane whose branch moved after its recorded head stops the merge before anything is assigned. build-loop-accept kept:merge
- Lanes still active stop the merge. test-impl.sh#10 kept:lanes
- A conflict lands the first branch, makes one repair task for the second and defers the criteria it was to deliver. test-impl.sh#12 kept:merge
- A branch that failed to merge without a conflict is retried by a merge-only wave. test-impl.sh#33
- A merge is recorded once; an interrupted record or runner is taken up again without a second merge. test-runners.sh kept:merge
- A failing check gets a retry at the same revision; equal failure lines again make the repair at once; infrastructure failures keep both retries. reliability.mjs kept:merge
- A check red on the base counts only its new failure lines, on host and in the container alike. test-impl.sh#26, verification-delta-equivalence
- A baseline from another comparator, toolchain, environment or an edited log gives no such credit. verification-delta-equivalence, verification-baseline-integrity
- A Verification command waits for the step that creates its script, then runs at that merge and every later one. verification-deferred-lifecycle
- A script its producer did not deliver blocks its obligation and `complete`. verification-deferred-lifecycle
- A passing reproduction of a landed lane is a merge check of this and later waves; one of an unlanded lane is not. repro-handoff.mjs
- A reproduction sharing an AC's command makes that row strict: a file-only report fails it. repro-merge-strict
- A negated check passes on failure, with or without an `SR_REPO` prefix. run-check-repo-prefix
- An async record polls one job and starts no second deployment. runtime-proof-batch
- A push noticed at the merge holds the run; restored or explained, it goes on without a rebuild. reliability.mjs, remote-ref-repeat, ref-diffs.mjs
- In a workspace a failing command is traced to the repo whose change brought it. test-workspace.sh#8
- A lane reset for stale merge-base facts must be rerun before the next merge. attester-single-pass-and-returned-diff

## wave gate
- One persistent gate run; opening again, or after its id was lost, finds the same one. test-impl.sh#13, #14 kept:gate
- No gate before the merge is recorded. test-impl.sh#13 kept:merge
- A gate with unanswered voting lanes is HELD and makes no task. test-impl-v19.sh kept:gate
- A must-fix is adopted only on a receipt for that finding on the gated revision. gate-finding-check-claim, reattest-carried-finding-receipt kept:gate
- One repair per adopted finding or bundle; recording again adds none and leaves its ACs alone. test-impl.sh#15, #28, reach-gate-task-acs kept:gate
- A finding reported again after its fix, or attested PARTIAL, reopens its done owner. test-impl-v19.sh
- FIXED at the gate needs a receipt that contradicts the finding on the new revision. finding-replacement-receipts kept:gate
- A small wave gets the verify lane alone; a large diff or a visual change gets more. test-impl-v19.sh
- A wave that landed nothing is gated without reviewers and keeps the standing verdict. test-impl.sh#38 kept:lanes
- An empty `adaptive-v1` wave with an unresolved reproduction gets a full gate. adaptive-empty-wave
- A severity is never lowered for a gate defect or a stake; elsewhere only with realism evidence. audit-fixes.mjs, plan-adherence-gate-edge
- A finding's check is replaced only on a receipt pair (base and fixed), or after a merge failed on that check alone. replace-finding-check-base
- A minor finding adopted after a passing merge is recorded without another wave. proposal-gate
- A fix the operator accepts leaves the holds; a later report brings it back. accept-fix
- A known issue is handed over only to an existing row with its reason and signal. known-issue-handoff
- A gate deployment behind the build's head is refused with the call that fixes it. gate-run-behind-merge
- A gate run is refused once the build's recipe was edited, approved again or not. approved-deployment-gate-run

## contract
- Creation refuses criteria without a contract block and clauses no pin cites. contract-create
- An obligation is pending until a merge at the head passes its checks, stale once a later merge changes what it depends on. contract-status, evidence-build kept:holds
- A failing checker makes it violated whatever else passed; infrastructure makes it inconclusive. contract-status
- A `verify: review` clause needs FIXED on every delivering task, landed; a waiver makes it operator-accepted. review-clause-steps
- An operator's acceptance goes stale with a later change of a dependency. review-clause-steps, operator-accepted-report
- An added or changed `requires` holds routing for approval; a removed clause blocks the merge until restored. contract-drift kept:holds
- Approval is never automatic and needs a reason and a reference. contract-drift kept:holds
- An unreadable spec is one blocked change that clears when it can be read again. contract-drift
- A violated assumption blocks the obligations that rest on it; an unverified one does not. evidence-build
- A flagged test edit blocks the clauses whose checks run that file, until it is answered. contract-lane, flagged-test-in-check

## holds and pauses
- DEVIATES, or no PLAN line twice on one head, holds the lane whatever the verdict. plan-adherence-hold kept:holds
- A held lane refuses reset, resolve, assign and merge; only the answer is offered and it is not mechanical. plan-adherence-hold kept:holds
- `back_to_plan` at the cap returns lane and task with the branch kept; `accept_deviation` on a PARTIAL iterates on. plan-adherence-answer
- `auto_policy`: back to the plan below the cap; at it accept FAILS-CLOSED, return the rest; each filed as a known issue. hold-policy kept:holds
- An unreadable PLAN or FLAG line, an integrity problem or a contradiction counts as FAILS-OPEN. hold-policy
- `ask_timeout`: a timeout is refused early and while paused, then only ever goes back to the plan. hold-timeout kept:holds
- A policy set while a lane is held answers it and ends only the pause taken for that hold. hold-policy, hold-timeout kept:holds
- A pause refuses assignments and routing, and still takes records and answers. orchestration.mjs, paused-hints kept:holds
- Replan: after `replan_after` defect reviews in a row across lanes the next assignment is no longer mechanical. orchestration.mjs
- The dispatcher stops at what is the operator's: pause, remote hold, revoked authorisation, wave cap, plan hold. dispatch.mjs
- Two decider sessions that change nothing pause the run. dispatch.mjs
- A finished iteration nobody recorded is recorded by the dispatcher, never run again. dispatch.mjs

## resolve_task
- Blank reason, unknown or same `by_task`, and a task with a lane in flight are refused with nothing written. test-impl.sh#24, #36 kept:resolve-close
- `accepted` lands exactly the recorded head; it is refused without an iteration, with a red check, a missing receipt or a moved branch. build-loop-accept kept:resolve-close
- `accepted` keeps passed reproductions as merge checks and files the others. build-loop-accept
- A closed task's checks, findings and dependents move to the task it was closed for, along the chain. test-impl.sh#35, #39
- `waived` drops the task's own checks only; checks another task shares stay, the stricter of two is kept. test-impl.sh#39, test-impl-v19.sh kept:resolve-close
- A closed task cannot take over another. test-impl.sh#38
- A lane reset before its first record leaves nothing to accept. build-loop-accept
- A reproduction can be retired between iterations, not while its lane runs or is reviewed. repro-retire-finished

## close
- `complete` needs every task settled, the last merge verified at the head, the gate OPEN and each obligation met; the refusal lists what is missing. creation-gate, evidence-build, operator-accepted-report kept:gate, kept:resolve-close
- `wave_cap` only at the cap; there it is the one call offered, and raising the cap reopens the way. test-impl.sh kept:gate
- An abort names the open tasks and keeps the integration branch. test-close-run.sh kept:resolve-close
- A closed run refuses every changing call. test-impl.sh kept:resolve-close
- A run aborted for a remote push can be reopened with its closure history intact. reliability.mjs
- A receipt from another recipe, another environment or an earlier head does not count at the close. approved-deployments, verification-deferred-lifecycle
- The report opens with one proof row per criterion taken from the last merge only. proof-report
- Unresolved reproductions and notes are reported and do not block. repro-open-risks
- `next` alone leads a build from route to `complete`, with rulings only where one is due. build-loop-e2e, build-loop-next-hint kept:resolve-close

## plan review and gate review runs
- At the last allowed cycle a diff review opens with attested new fixes, listed as not blind-reviewed. cap-rule kept:plan-review
- Below the cap a new fix holds for a confirmation cycle. cap-rule kept:plan-review
- The cycle cap is hard, and a closed review takes no more calls. test-v19.sh kept:plan-review
- `next_cycle` waits until every structured finding is reconciled; refused mappings record nothing and carry their fix. audit-fixes.mjs, reconcile-mapping-fixes kept:plan-review
- A stated must-fix count that differs from the list needs evidence. audit-fixes.mjs kept:plan-review
- A lane may not confirm its own report nor attest a fix it proposed. test-v13.sh kept:plan-review
- REFUTE needs evidence; only adopted findings have fixes to attest; a second stance in a cycle needs `force`. test-v13.sh kept:plan-review
- A re-report after a fix reopens it, also when it was aimed at a merged duplicate. test-v19.sh, test-gate-model.sh kept:plan-review
- The gate's verdict does not depend on the order of reports, merges and dismissals. test-gate-model.sh
- A lower-rated lane does not corroborate a must-fix, and an adoption against it needs a note that answers it. reach-disagreement
- A behaviour must-fix is not adopted on a static (grep) receipt; coverage and gate defects are. reach-static-refusal, reach-adoption-paths
- An EXPECTED finding needs a reachability claim on a flagged run. reach-field
- A rejection needs a receipt or the user's ruling, listed at gate and close. escalation.mjs
- A lane has one task in flight; a dead lane can be abandoned or fail over to its backup. test-v19.sh kept:plan-review
- `carry_from` brings adopted findings into the new run, where they still hold. test-v19.sh kept:plan-review
- A plan edited after the evaluated snapshot refuses the final close. create-run-workspace-runtime-repo
- A finding bound to a pin is attested from the plan's lines, one without a pin from a receipt. pinned-attest-prompt, pinned-verdict-citation
- `next_action` always names a step the tracker accepts, also for a contested finding, an empty proposal, or when nobody may attest. test-v19.sh
- Attack variants: a cycle cap per variant, only a graded no-break counts, a replay is refused. test-v15.sh, test-v16.sh
