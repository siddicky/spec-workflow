---
type: operations guide
title: Recovering Review and Build Runs
description: Diagnose stalled, paused, or unverified runs from tracker state and worker evidence. Distinguish stale verdicts, invalid plans, failed checks, and operator holds from failures a retry can resolve.
tags: [recovery, operations, tracker, unattended builds]
verified:
  - by: openwiki/0.11.0
    at: 2027-01-02T08:11:11.057Z
sources:
  - id: openwiki-source-1332e69e0f042bbcb7f49fb1
    resource: repo://.claude/specs/harness-realign.known-issues.md
  - id: openwiki-source-2d68ad046adf01dd0125fd46
    resource: repo://.claude/specs/rattle-s6-tracker-fixes.known-issues.md
  - id: openwiki-source-869a05d7db16aad39c7c57de
    resource: repo://.claude/specs/test-lifecycle.known-issues.md
  - id: openwiki-source-1b5035fa9b2a0982b6a9e780
    resource: repo://docs/how-it-works.md
  - id: openwiki-source-db1a3dcf4a011d7372a37d95
    resource: repo://docs/plan-format.md
  - id: openwiki-source-0827c488c34d6fa3e79dff8d
    resource: repo://docs/reliability.md
  - id: openwiki-source-097bc59f6e3da0207b021839
    resource: repo://plugins/spec-workflow/.claude-plugin/plugin.json
  - id: openwiki-source-98d71025b77487724cd7b4f3
    resource: repo://plugins/spec-workflow/README.md
  - id: openwiki-source-559d848f779d36a3516345c2
    resource: repo://plugins/spec-workflow/review-tracker/bin/approve-environment.mjs
  - id: openwiki-source-0e11e55bb7db61651accf866
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-delta.mjs
  - id: openwiki-source-552a575d1cf79b9b27935e6c
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-environment.mjs
  - id: openwiki-source-9028d8f7b5a1959c522e724c
    resource: repo://plugins/spec-workflow/review-tracker/bin/decider.mjs
  - id: openwiki-source-064d3bba44cc671e44ea92f2
    resource: repo://plugins/spec-workflow/review-tracker/bin/dispatch.mjs
  - id: openwiki-source-398d6faf248c751fdfbbcb9c
    resource: repo://plugins/spec-workflow/review-tracker/bin/hold-wait.mjs
  - id: openwiki-source-e5467a9617a3c3fa7352cdc5
    resource: repo://plugins/spec-workflow/review-tracker/bin/import-environment.mjs
  - id: openwiki-source-42f793cd665ef55d39602bce
    resource: repo://plugins/spec-workflow/review-tracker/bin/lane-iter.mjs
  - id: openwiki-source-d452916963a23b948b5336b8
    resource: repo://plugins/spec-workflow/review-tracker/bin/ready-time.mjs
  - id: openwiki-source-f2e7191bc284804d41a8366c
    resource: repo://plugins/spec-workflow/review-tracker/bin/verify-map.mjs
  - id: openwiki-source-493013bb844a0353f5b9c092
    resource: repo://plugins/spec-workflow/review-tracker/bin/wave-merge.mjs
  - id: openwiki-source-ea57da556d8819aa6b4311b6
    resource: repo://plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md
  - id: openwiki-source-2791c59fa0612df59020bfee
    resource: repo://plugins/spec-workflow/review-tracker/server/defect-files.mjs
  - id: openwiki-source-e579b167d76480c324eee9e3
    resource: repo://plugins/spec-workflow/review-tracker/server/env-preflight.mjs
  - id: openwiki-source-2aa3f04b18c443c70a627a36
    resource: repo://plugins/spec-workflow/review-tracker/server/environment.mjs
  - id: openwiki-source-02f8dcdd9f8f39ae4a2ff2a8
    resource: repo://plugins/spec-workflow/review-tracker/server/gate-model.mjs
  - id: openwiki-source-60ec10e67190850ac680457d
    resource: repo://plugins/spec-workflow/review-tracker/server/hold-policy.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-a30734f4e7a86e92bdb913fb
    resource: repo://plugins/spec-workflow/review-tracker/server/obligations.mjs
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-939c9b54d2b6526967de4edd
    resource: repo://plugins/spec-workflow/review-tracker/server/orchestration.mjs
  - id: openwiki-source-3070bbb328cdc92cffc517bd
    resource: repo://plugins/spec-workflow/review-tracker/server/ready-time.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-eac998be69c6cc7ebc5a01d3
    resource: repo://plugins/spec-workflow/review-tracker/server/ship-record.mjs
  - id: openwiki-source-5f65cecad6c2d6409248f953
    resource: repo://plugins/spec-workflow/review-tracker/server/verification-cleanup.mjs
  - id: openwiki-source-511f40d7bc72a563f579b310
    resource: repo://plugins/spec-workflow/review-tracker/server/verification-doctor.mjs
  - id: openwiki-source-a0a2376440d96bfb99d8de3a
    resource: repo://plugins/spec-workflow/review-tracker/server/verification-run.mjs
  - id: openwiki-source-3ccfdc5df6bc08ef5055948b
    resource: repo://plugins/spec-workflow/review-tracker/test/build-loop-container-fail-e2e.test.mjs
  - id: openwiki-source-9d9e79fb5f8c7b725c6e1ab2
    resource: repo://plugins/spec-workflow/review-tracker/test/oracle-unread-lines.test.mjs
  - id: openwiki-source-25ebbe1390460f9b35535671
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs
  - id: openwiki-source-bbe821fa652c790cde0e6813
    resource: repo://plugins/spec-workflow/review-tracker/test/remote-restoration-last-reading.test.mjs
  - id: openwiki-source-05a7b04faeabeb025ae34d20
    resource: repo://plugins/spec-workflow/review-tracker/test/remote-restoration-newly-readable.test.mjs
  - id: openwiki-source-efc3861f05f5a4bcda1147e1
    resource: repo://plugins/spec-workflow/skills/spec-environment/SKILL.md
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-26c0a8a17e67aec4c8b9a443
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
generated: { by: "openwiki/0.11.0", at: "2027-01-02T08:11:11.057Z" }
---

Start with the run ID and the tracker that owns it. **A worker finishing is not the same as the tracker recording its result.** Conversely, an open run is not evidence that a worker is still alive. Read both before relaunching anything; use the tracker tools to change state, not edits to `tracker.json` or its indexes.

## Find the authoritative next step

| Run | Read | What to do with it |
| --- | --- | --- |
| Plan review or linked build-gate review | `status {run_id}`, `next_action {run_id}`, and `gate_status` | `status` shows the cycle, lanes, pending work and findings. `next_action` separates calls ready now from workers to wait for and their record calls. Follow it again after every record. A returned structured review can still hold the gate until `reconcile_review` settles its findings or corrects its receipt. |
| Implementation build | `impl_status {run_id}` for the full board; `next_action {run_id}` for the next steps | `next_action` accepts the build ID and returns `kind: "implement"`, the same `next`, `next_actions` and `completion_blockers` as `impl_status`, plus status and pause. It does not return the review-style ready/waiting lists. Read `status`/`outcome`, `pause`, `unattended`, tasks and dependencies, lane status, current wave, integration heads and `gate_run_id`. `next` is the human-readable recovery sequence; `next_actions` parses callable hints into `{tool, args, mechanical, why}`. A bare wait has no structured action. `mechanical: false` means judgment or model work is needed, not necessarily a human. |

For a build gate, use the **gate run ID** with `next_action` and the **build run ID** with `open_wave_gate`/`record_wave_gate`. If an earlier attempt left a gate cycle partly done, pick up the existing cycle rather than creating another review. See [Plan Review](../workflows/plan-review.md), [Build Waves](../workflows/build-waves.md), and [Tracker Runtime](../architecture/tracker-runtime.md).

Use `list_runs` to check the ID and the active `server_version`. Plugin **0.54.0** bundles tracker **1.53.0**. The stage 2 and 3 skills require tracker **1.53.0 or later**, including light and workspace runs. `spec-flow` also requires `effort_only_routing`, `visual_verification_routing`, `auto_mode_audit`, `acceptance_contracts`, `evidence_ledger`, `ship_decision`, and `effect_surface` in `list_runs.capabilities`. If the version is missing or too low, or any required capability is missing, it reports a blocker and withholds Go even under `--auto`. Reinstall or update the plugin if needed, then start a fresh Claude Code session and check again: a running server keeps its startup version. Pass `min_server_version: "1.53.0"` on creation as a second guard, not a substitute for `list_runs`: old servers can silently ignore it. New builds use rules 2 and approved-environment proof; existing builds resume under their saved rules. The current plan-review and build skills also request `reachability_rules: true` and check that a fresh creation echoes it. If it does not, stop before assigning workers and check the tracker version again. `spec-ralph` additionally requires the `plan_adherence` capability and checks that fresh builds echo both `monotonic_gate: true` and `plan_adherence: true`. When a hold policy is set or saved, `spec-ralph` also checks for `hold_policy`, and for `hold_timeout` when the policy is `ask_timeout` or `always_back`. Resume keeps the saved settings; it does not opt an older run into new rules. In a [workspace](../workflows/multi-repo-builds.md), `.spec-ralph/state.json` locates runs and shows repo claims, but the run's own `tracker.json` wins if the two disagree.

**Treat resume notes as snapshots, not instructions.** Recording a wave gate writes `resume-wave-<n>.json` in the run output directory. On a mid-wave takeover, call `write_impl_resume_note {run_id}` to regenerate `resume-current.json`. Before launching or recording anything, reconcile the note with live `impl_status`, the linked gate's `next_action`, the owner of `dispatch.lock`, and current attempt IDs. A note does not transfer ownership or make an old result current.

**Check worker evidence in the paths returned by the tracker.** A lane with saved `status: running` reports `finished_unrecorded` if `result.json` exists, even before its contents have been validated. Otherwise it reports `running` if a recorded runner or executor is live, `starting` if the runner PID file is absent and the assignment is less than two minutes old, and `interrupted` in the remaining cases. Check `procs`, the assigned attempt's `lane.pid` and executor process record, `result.json`, `executor.out`, and setup/check logs. Wait while the worker is live. Record a usable result with `record_lane_iteration`; a stale or malformed result or one reporting a runner-level error is not a completed iteration. For an attester, inspect `lanes[].attest.output_file` for its `ATTEST` verdict (and flag answers); for a merge, inspect `waves[].merge_assigned` for `merge.pid`, `result.json` and `wave-merge.err`. An assigned merge with a runner error is reassigned after fixing the cause, not recorded as failed verification. Attempt IDs, result hashes and timeout reasons preserve which result was used; a missing or mismatched previous recorded result stops the next assignment rather than silently dropping context.

For a timeline rather than live liveness, run the read-only `node plugins/spec-workflow/review-tracker/bin/ready-time.mjs <tracker.json | run-dir> [--json] [--now <iso>]`. It separates worker time from ready time waiting on orchestration, a decision, or a pause; the gap from output completion to recording can be ready time. It reads explicit intervals, derives them from legacy events, or combines both. A lane waiting while a sibling works is not added to wall-clock idle time. If a mutation succeeds but reports degraded experiment capture, call `retry_experiment_capture {run_id}` and check the returned `capture` status. It retries pending evidence publication, even after close; do not repeat the successful tracker mutation. See [Experiment Capture](experiment-capture.md).

## Diagnose an environment blocker before starting a build

A rules-2 build needs an approved `<repo>/.spec-ralph/environment.json` for **every repo the plan changes**. It takes setup and deployment from those recipes, not from `setup_cmds`, `runtime.recipe`, `runtime.compose_file`, or a discovered Compose fallback. A build **does not create, modify, or approve recipes**. At the [stage 3 checkpoint](../workflows/spec-lifecycle.md), `spec-flow` offers **Create the recipe** or **Stop** when an approved recipe is missing; with auto off it waits for the operator's answer. With `--auto` it can select **Create the recipe** only if the missing or unapproved recipe is the sole blocker, then rechecks the stage after approval. If `/spec-ralph` was invoked directly, report the blocker, point to `/spec-environment` and stop. For a missing file, the tracker points to `/spec-environment` or to `import-environment.mjs` to select another checkout of the same repository. An import does not approve the target recipe or grant a build preflight pass. For an invalid file, repair it before using the approval command printed in the refusal.

### Choose the approval path outside the build

| Path | What it actually does |
| --- | --- |
| **Hand-written recipe** | The operator runs `node plugins/spec-workflow/review-tracker/bin/approve-environment.mjs <repo>` in a terminal. The command validates the file, lists services, host commands, secret **paths** and the SHA-256, then requires TTY stdin and exactly the first eight hex characters as printed, with no surrounding spaces. It rechecks the bytes before recording the full hash. It does not run setup, tools, or a deployment. Check that the recipe is untracked and ignored (KI-12). |
| **`/spec-environment`** | Run only on the operator's request or checkpoint answer, never from a build or review. Stop if a build owns any target repo; warn about affected open reviews. With OrbStack available, survey and show the entire draft and what it will execute. Write only on **Write it** (logged as the recommended selection under `--auto` only when there are no host mounts), in the main checkout; never stage it, and stop if Git tracks it. Use `--revise` to change an already approved recipe. |

After **Write it**, the skill runs [the static checker](../../plugins/spec-workflow/review-tracker/bin/check-environment.mjs), which reports existence, approval and hash, validates `base_branch`/HEAD and the resolved Compose model against a temporary HEAD snapshot, and reports workspace collisions and image-only service warnings. It runs no recipe command and starts no container. Then it uses `--trial --expect <sha8>` (workspace: `--expect alias:sha8,alias:sha8`). The checker compares the supplied prefixes to the static result before running host setup/tools and a temporary deployment. Keep the files stable throughout; the trial loads them separately. **Write it** covers repairs and retry without another Go: read only the tail of the named failure log, summarize changes without copying output, and repeat validation and trial. Stop and ask after five failed rounds, if a repair would drop a service, setup command or tool or add a secret file or add or change a host mount, or if the repo's code cannot be built from the snapshot.

**Host mounts need an explicit operator decision, even under `--auto`.** If a recipe declares `host_mounts`, review the reported source, resolved path, service and target before writing or approving it. For trial approval, use `--allow-host-mounts` only after the operator agrees to the warnings. Approval pins the resolved paths, not their contents. If an approved source resolves somewhere else or a `host_mount` preflight row fails, inspect the declared source without reading secret contents; restore the intended source or have the operator review and approve the change outside the build, then rerun preflight for the intended build.

A trial also reruns a passing setup sequence in the same worktree. A failing `setup_rerun` means setup is not safe to repeat; inspect the named command. If it delegates to a repo script or package task, ask the operator to fix it there rather than rewriting it in the recipe. See [Approved Environments](../architecture/approved-environments.md).

The approving round uses `--trial --expect <sha8> --approve`, never the hand-written approval command. This requires a full pass, including cleanup, and records the full hash actually trialled only if the file still matches. If any workspace item fails or any recipe changed during the trial, no new approval is written. The writes themselves are per repo; if recording fails, inspect the returned `approved` list before retrying. Later edits invalidate the approval for the changed bytes. Neither approval path, nor a trial by itself, grants a **build preflight pass**.

### Run and interpret build preflight

Run `preflight_impl_run` with the same plan, repo/workspace target, runtime and login `path_env` intended for `create_impl_run`. For a new build it checks the proposed run first; only if those checks clear does it run the approved recipes end to end. No implementation run, integration branch or lane is created. Inspect `ready`, any build `problems`, and each `environment` item by `kind`, `item`, `ok`, `detail` and workspace repo alias where present. The environment checks use detached worktrees at the base commits: copy declared secret files from the checkouts for host commands, run setup and tools with the supplied PATH, then start one deployment (the union for a workspace) and report each listed service's running and health status. An item failing does not hide the other results.

| Signal | Safe response |
| --- | --- |
| Recipe absent, invalid, no approval record, or hash differs | Inspect the specific reason and the file in the main checkout. Use the checkpoint/approval path above, not an inline replacement. For a missing record, also check that the tracker and CLI are using the intended `REVIEW_TRACKER_STATE_DIR`. For an **open** rules-2 build, keep its pinned recipe; a different re-approved hash needs a new build, not a resume. |
| Wrong base, or no matching pass after approval | Check that `HEAD` is at the tip of the recipe's `base_branch`. A pass is bound to the recipe hash, base commit, exact `path_env` string and set of repos; a changed input needs another preflight for the intended request. A PATH mismatch is not an approval problem. Before checking, each new-build preflight reserves a generation per requested repo and clears its prior pass. It publishes passes only for current generations; if any repo is superseded, it removes any passes written by that workspace attempt without deleting a newer attempt's passes. Even a newer request that fails early invalidates the older pass (KI-22). A recipe or base that moves during checks also prevents a pass. Successful creation consumes the pass by replacing the generation. Rerun preflight for the intended build rather than trying to reuse a stale pass. |
| `secret_file`, `setup_cmd`, `tool`, deployment start or `service` failed | Inspect the named item. Provide missing declared files in the checkout without exposing their contents; for a command that cannot start, check its executable on the supplied PATH. For a failed or timed-out command, inspect the retained log path in `detail` locally. Both output streams can contain secrets (KI-6); the command result reports status, not the log text. Success removes the temporary logs. |
| Deployment `stop` failed, including cleanup after a failed start | Keep the managed Compose state. After Docker recovers, call `stop_deployment` with the **preflight deployment's** `{run_id, deployment_id}` from `deployment` or the stop detail, against the tracker/store that owns it. These are not IDs for a build or its gate. Worktree cleanup still runs; the retained deployment state is separate. On a direct server launch it follows the run-index state directory, which can differ from the recipe approval directory. Do not delete that state or tear down unrelated projects. A successful stop clears the leftover deployment, not the failed preflight; rerun preflight for a pass. |



**Container memory is advisory.** Before deployment, preflight can report a `host` / `container memory` row with `ok: true` and warn if estimated free OrbStack VM memory is below 4 GiB or running Encore `sqldb-*-test` databases are present. This does not block creation or remove anything. If a database is OOM-killed, inspect memory pressure and stop only databases you know are no longer needed. No memory row means the probe may not have been able to read Docker, not that memory is sufficient.

### Interpret Verification probes

Use the same build arguments in preflight and creation, including `require_runtime_coverage: true`. Verification probing is on by default. Read `disposition` on each Verification item: `ready` needs no repair; `baseline-captured` means recognized base failures are compared against later results; `deferred` names producer steps in `waiting_on` and is judged without a baseline once activated; `blocked` is a refusal to fix before creation. A pass also binds the verification policy and, when probing is enabled, the verification and baseline inputs. Declared claim prerequisites also bind the check definitions even when Verification probing is bypassed. A recipe trial alone does not supply those inputs.

Read `claim-prerequisite` rows separately from Verification results. Preflight groups identical file, executable and version probes by service and lists the affected `claims`. A failing required probe blocks creation: check the approved service image and its inputs. `disposition: unknown` for an undeclared dependency is advisory, not proof that the dependency exists. With prerequisites declared, preflight also checks a bare `argv[0]` on the service's PATH; it does not infer executables from path-based commands or inspect what a script invokes.

## Answer a lane plan hold

A lane with `status: held` is waiting for a decision, not a worker. On a build created with `plan_adherence: true`, the attester compares the diff with the plan design and pin expectations. Under the default `hold_policy: ask`, `PLAN: DEVIATES` holds the lane regardless of its `ATTEST` verdict. A missing PLAN line gets one re-attestation on the same head; a second miss holds the lane with reason `no PLAN line`. Read `lanes[].plan_hold` in `impl_status` for the reason, head and `would` (the status the verdict would have produced). The task stays active and the wave cannot merge or close past it. Assignment, reset and task resolution cannot clear this hold.

Show the operator the deviation and the design the plan calls for. Record their answer using `answer_plan_hold {run_id, lane_id, answer, reason, decision_ref}`. Use the operator's words for `reason` and identify where they gave the answer in `decision_ref`. The tracker records both in lane history and includes the answer in task notes and the build report.

| Operator choice | Effect |
| --- | --- |
| `back_to_plan` | Returns the lane to `checking`, or returns the task to routing at the iteration cap. Later iteration prompts for the task quote the deviation under `Return to the plan`. |
| `accept_deviation` | Records the accepted deviation and applies the saved verdict's disposition, including pending close work if applicable. A later deviation can hold again. |
| `return_task` | Returns the lane and task to routing, preserving the branch. |

Never supply an operator answer under `--auto`; the tool refuses `auto: true`. Under the default `ask` policy, unattended dispatch requests a pause and stops without starting a decider. It passes `plan_hold_lane` so that if the hold has already been answered, the tracker skips the pause and dispatch re-reads status instead. Verify `impl_status.pause`: a failed pause request exits with code 2. The operator can answer while paused, but the answer does **not** unpause the build. Call `unpause_impl_run` explicitly after the answer, then re-read status before resuming. See the [plan-hold build fixture](../../plugins/spec-workflow/review-tracker/test/build-loop-plan-adherence-e2e.test.mjs) and [dispatcher implementation](../../plugins/spec-workflow/review-tracker/bin/dispatch.mjs).

A lane plan hold is distinct from a held review gate (settle findings on the review run), a remote hold (attribute the change on the build run), or an environment blocker (repair the recipe, preflight, or deployment as indicated). None is cleared by relaunching a lane worker.

**`ask_timeout`: give the operator a bounded chance to answer.** In an attended session, show the three choices in plain text and run the returned `hold_timeout.wait_command` in the foreground; do not open a blocking question form. [`hold-wait.mjs`](../../plugins/spec-workflow/review-tracker/bin/hold-wait.mjs) only reads the tracker and waits from the time it starts (15 seconds by default). On `answered`, reread `impl_status`. If the operator replies, use their decision; if they ask to wait or their reply is unclear, clarify instead of timing out. Otherwise, on `timed_out`, call `answer_plan_hold {run_id, lane_id, timed_out: true}` with no `answer`, `reason`, `decision_ref` or `auto: true`. The tracker measures elapsed time from the recorded hold, refuses early calls and refuses timeouts while paused. The policy gets credit for the answer, not the operator: the lane goes back to plan or returns to routing at the cap, never accepting the deviation.

Unattended dispatch waits the configured interval plus one second, then makes the same timeout call without starting a decider. If the lane is no longer held, it rereads status. Other refusals fall back to the guarded pause path. If taking over manually, check whether the operator or dispatcher already answered before doing anything.

**`always_back` and `auto_policy`: inspect the recorded decision.** Both answer during `record_lane_attest`, without asking or pausing. Read `plan_hold_answer` and follow `next`.

- **Rule 5 runs first, even below the iteration cap.** Both policies accept an explicitly reported deviation when the task would otherwise close (`would: done`), the attester supplies a usable test/helper-only `DEFECT-FILES` list, and the tracker has no measured objection. The tracker applies the normal close work and records the deviation and file list in `plan_hold_known_issues`. A severity label alone neither qualifies nor disqualifies rule 5. `ask` and `ask_timeout` do not use it.
- **Otherwise, both go back to the plan below the cap.** At the cap, `always_back` returns the task to routing. `auto_policy` accepts a `FAILS-CLOSED` deviation only if the tracker finds no reason to distrust that rating; otherwise it returns the task to routing. These cap decisions also appear in `plan_hold_known_issues`.

To diagnose why rule 5 did not apply, check `plan_hold_answer.hold.defect_files` (`files`, `accepted`, `why`) and `would`. The review needs exactly one bare `DEFECT-FILES:` line with comma-separated backticked repo-relative paths. Each path must be a regular file tracked at the reviewed commit. The tracker recognizes test paths and narrowly recognizes helpers: a recorded non-reproduction check must show a positive test count and invoke the script with a recognized test runner behind it. A changed or unreadable plan disables helper recognition; a plan declaration of product code or an omitted product path named on the `PLAN` or `ATTEST` line can defeat the list. Even an accepted list does not override integrity flags, contradicted judgments or missing current evidence such as unconfirmed twins, claims or reproductions not run on this head. See the [rule 5 regression](../../plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs#L160-L217).

Resume keeps the saved policy. Only the operator can choose a change with `set_hold_policy`: switching to `auto_policy` or `always_back` answers existing holds and lifts a plan-hold pause once no lane remains held. A hold saved under `ask` or `ask_timeout` has no judged `DEFECT-FILES` list, so the switch uses the fallback rules, not rule 5. Switching to `ask_timeout` lifts a plan-hold pause but leaves the hold for a timed answer. Unrelated pauses remain in place. Re-read `impl_status` before resuming.

## Clear a contract evidence blocker

Read `impl_status.contract_obligations` and its `reason`, not just the latest check exit. A `blocked` obligation with `pending_review:` has an outstanding test-integrity flag. Inspect the flagged change and the assigned attestation's `FLAG J-n` answers. Re-attest when requested; if the flag names a real problem, restore the assertion or repair the test and get a new attestation. Returning a lane to routing does not erase the flag. Even passing checks cannot establish that obligation while the flag is open. Unaffected obligations are judged separately.

For `assumption A-n violated`, read `impl_status.assumptions` for the command, evidence and affected obligations. Fix the cause and obtain a new tracker-run result; no tool marks it validated by hand. Starting a same-head verification retry does not clear the violation: the archived merge still supplies the failing evidence while the retry runs. `close_impl_run` with `complete` requires each obligation to be `satisfied` or `operator_accepted`, along with the other completion checks. Operator acceptance is not a FIXED reviewer judgment. See [Build Evidence](../workflows/build-evidence.md).

**A stale review clause needs current judgment, not a green check.** Read the affected clause, its reason and any `invalidated_by` wave. Follow the task handover to the current holder. If the tracker asks for a re-judge, route a new task for that acceptance criterion, obtain a FIXED judgment on its final head, and land it. The first re-judge lane must start after the work it judges; a finding repair or failed-check proposal on a build with `proposal_gate` is not itself a new re-judge. If the clause still reads `pending`, check which task it is waiting on before routing more work.

**Check both the flag and the command when the hold looks wrong.** Cross-repo matching can miss an absolute path, an expansion other than `$SPEC_RALPH_WS`, or chained directory options. It can also block the wrong criterion when a shell wrapper runs only the local copy of a same-named test. Check the effective working directory, actual test file, and current owner of the criterion: handovers can leave a criterion green despite an open flag. Correct ambiguous check paths through an approved plan change; don't dismiss a real weakened-test flag to get a green close. See the [stage 6 limits](../../.claude/specs/rattle-s6-tracker-fixes.known-issues.md#L7-L44).

**Fix oracle admission errors before retrying.** A second recognized Reference Oracles heading or a detected unread declaration blocks build admission. Keep actual declarations in one plain `## Reference oracles` section. Compare the preview's `reference_oracles` and `problems` with the intended declarations even when the preview is green. Comments and fenced examples are not declarations, and the unread-declaration check is not a substitute for confirming that every intended oracle appears in the preview. Correct missing or unexpected entries and preview again before approval. See the [oracle parser regressions](../../plugins/spec-workflow/review-tracker/test/oracle-unread-lines.test.mjs#L397-L449).

## Diagnose a held gate

**A stale answer needs a new judgment, not a new hash.** If the plan file changed but the gate has not recorded the edit, update the gated snapshot with `gate_status` before assigning another attest task. Then request a fresh judgment on the current revision. Do not copy the rejected answer through `attest` with the new hash: the stage 6 ledger documents that this can mislabel old evidence. For an adopted, unpinned finding in a deployed plan review, cite a real `plan:<line>` or use a valid receipt; a manual plan-line `attest` needs the SHA-256 of the plan read in `snapshot`. A pinned PARTIAL or NOT-FIXED needs a real line in the currently gated plan, not blank evidence or `plan:0`.

**An already recorded FIXED can lose its cited lines.** For a plan-line FIXED verdict the tracker checks that the cited text still occurs in the gated plan, not that it stays at the same line number. If the cited text disappears or occurs fewer times, inspect the finding and obtain the fresh judgment requested by `next_action`. An edit elsewhere can undo the fix without invalidating its citation, so re-judge when the surrounding design contradicts it. A same-cycle edit can also require a new CRITICAL verdict even when its cited lines survive. See the [stage 6 ledger](../../.claude/specs/rattle-s6-tracker-fixes.known-issues.md#L9-L15).

Read `gate_status` on the review run before retrying a build or advancing the review cycle. Clear `unreconciled_reviews` first using `reconcile_review`, then inspect open findings and unconfirmed fixes. On a run with `reachability_rules: true`, an EXPECTED behavior finding needs a cited entry point, callers and preconditions. A new receipt that only inspects code cannot support adopting a CRITICAL/MAJOR behavior finding under that rule; supply behavioral evidence instead. If `rating_disagreements` lists lower-rated lanes, adjudicate with a note answering those ratings rather than treating them as corroboration.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/reconcile-mapping-fixes.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/reconcile-mapping-fixes.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
**If `reconcile_review` refuses a batch, retry the batch, not the reviewer.** A refused batch saves none of its resolutions, including valid ones. For incompatible new or duplicate mappings, read `next_action.mapping_fixes` in the refusal. Use a listed `fits` entry only if it represents the same defect; if the refusal instead supplies `ledger_add` arguments, create a separate entry and use `then_resolution` with the new finding ID. If the refusal asks for evidence rather than a mapping change, follow its evidence action. Resubmit the corrected mappings along with the valid resolutions from the refused call. See the [mapping regression](../../plugins/spec-workflow/review-tracker/test/reconcile-mapping-fixes.test.mjs).

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/gate-run-behind-merge.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/gate-run-behind-merge.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
**If `start_deployment` says the review snapshot differs from the current merged wave, check the wave before retrying.** For a lane in an unmerged wave, deploy with the build `run_id` and `lane_id`; for gate proof, finish `record_wave_merge` and then `open_wave_gate`. If the wave merged with passing checks but its gate has not opened, call `open_wave_gate` with the build ID, then retry deployment on the gate ID. If the merge checks failed, use the build ID for receipts needed to repair the failure; the gate moves only after a passing merge. If you only need the merged head itself, deploy from the build ID without a `lane_id`. A build deployment is not a substitute for a current gate receipt. See the [stale gate regression](../../plugins/spec-workflow/review-tracker/test/gate-run-behind-merge.test.mjs).

If an ADOPTED finding's fix landed and was verified in an earlier cycle but has no finding-check receipt on the current gate head, `accept_fix {run_id, finding_id, operator_decision}` can record the operator's explicit ruling, quoted. It is listed under `operator_accepted_fixes`, not as a verification receipt; it cannot accept a fix that never landed or was reported again after the fix.

## Choose the smallest recovery

```mermaid
flowchart TD
    Status["Read tracker status and assigned artifacts"] --> Closed{"Run closed?"}
    Closed -->|Yes| Outcome["Read the close outcome and report"]
    Outcome -->|Build did not converge| Decision["Review unfinished work and get the operator's PR decision"]
    Closed -->|No| Triage{"Which operation needs recovery?"}
    Triage -->|Lane plan deviation| Policy{"Saved hold policy?"}
    Policy -->|Ask or ask timeout| Held["Check the hold and follow the operator or timeout path"]
    Policy -->|Always back or auto policy| Rule{"Rule 5 qualifies?"}
    Rule -->|Yes| Accept["Record deviation and apply normal close work"]
    Rule -->|No| Fallback["Follow the policy and iteration cap decision"]
    Triage -->|Stale plan verdict or lost cited lines| JudgePlan["Check gated revision and obtain a fresh judgment"]
    Triage -->|Oracle admission refused| Oracle["Correct the plan and preview it again"]
    Triage -->|Test-edit hold| FlagCheck["Inspect the flag and the test that actually runs"]
    Triage -->|Review reconciliation refused| Reconcile["Correct resolutions and retry the whole batch"]
    Triage -->|Gate deployment refused for stale snapshot| GateHead["Check wave and choose the correct target"]
    Triage -->|Suspect stored test pass| FreshProof["Verify committed revisions in fresh checkouts with fresh setup"]
    Triage -->|Stale preflight pass| Preflight["Rerun preflight with the intended build inputs"]
    Triage -->|Verification probe blocked| Probe["Fix the reported blocker before creation"]
    Triage -->|Lane branch moved before merge| Drift["Preserve changes and recover the recorded head"]
    Triage -->|Build worker or recording| Job{"Merge recording pending?"}
    Job -->|Yes| Poll["Poll record_wave_merge on the same tracker"]
    Job -->|No| Result{"Assigned result present?"}
    Result -->|No| Live{"Worker live or starting?"}
    Live -->|Yes| Wait["Wait and recheck status"]
    Live -->|No| Recover["Follow the reset or reassignment hint"]
    Result -->|Yes| Usable{"Usable result?"}
    Usable -->|No| Recover
    Usable -->|Yes| Spoiled{"Eligible infrastructure-spoiled lane checks?"}
    Spoiled -->|Operator approves| Rerun["Run checks-only command on the same head"]
    Spoiled -->|No| Record["Record against the same assignment"]
    Rerun --> Record
    Record --> Block{"Recording outcome?"}
    Block -->|Pending| Poll
    Block -->|Refused| Refusal{"What did the tracker refuse?"}
    Refusal -->|Missing or invalid proof| Evidence["Obtain current evidence and retry recording"]
    Refusal -->|Deployment failed to start| Deployment["Fix the deployment and retry recording"]
    Refusal -->|Runner error| Recover
    Refusal -->|Other blocker| Fix["Follow the tracker recovery hint"]
    Block -->|Failed iteration recorded| Failed["Inspect failing rows and follow the iteration or routing hint"]
    Failed --> Next
    Block -->|Other result recorded| Next["Re-read tracker status"]
    Next --> Returned{"Task returned to routing?"}
    Returned -->|Yes| Route["Route a fresh lane or resolve the task"]
    Returned -->|No| Continue["Follow the next tracker action"]
```
*Recovery triage: distinguish interrupted workers, refused records, and recorded failures; a suspect stored-test pass needs independent verification, not a retry in the same checkout.*

**If a lane branch moved after recording, preserve the newer work before restoring anything.** `assign_wave_merge` refuses a branch whose tip differs from its recorded head. Restore the recorded head, or follow the `reset_lane` hint if the tracker permits a reset for that lane. A moved tip alone does not make a `done` lane eligible for reset. For operator-accepted lanes, the refusal specifically requires restoring `accepted_head` before retrying merge assignment. Do not edit the saved head to match the branch.

**If the tracker reports stale or invalid divergent diff evidence, follow the lane recovery hint rather than forcing a merge.** `reset_lane` can return an unmerged `done` lane to routing in this case, preserving its branch and clearing any pending unrecorded merge assignment. It also restores reproductions retired by a revoked operator acceptance. Check `impl_status` again before routing or assigning another merge.

Pause, reset, retry, abort and cleanup are different operations: none grants missing evidence. Check `impl_status.completion_blockers` before attempting `close_impl_run` with `complete`. If close is refused, read the board again: the refusal leads with the first blocker and may also name a contract blocker, but it is not the full list. Fix the reported evidence or work through the next tracker action, then recheck the blockers. A non-complete close is an explicit operator decision, not a way to satisfy verification.

- **Resume the same review** with `--resume <run_id>` and its saved roster; continue the current cycle. **Restart a review** only after authorized `close_run`, then use `create_run carry_from=<closed run_id>`. This starts a new cycle sequence with the old ledger's IDs, dispositions, attestations and notes. Open carried findings still hold the gate but don't count as new discoveries. This isn't an implementation restart, and variant-scoped campaign runs cannot carry a ledger.
- **Resume the same build** from `impl_status`, or let `create_impl_run` find the open run for the same plan, target and plan hash. A changed plan hash needs a deliberate close and fresh build, not a carry-forward tool. Resume doesn't replace the gate roster or saved executor timeout; use `assign_lane_iteration.executor_timeout_sec` with `executor_timeout_reason` for an audited, single-attempt override. A recipe changed and approved with a new hash also requires a new rules-2 build; restore the original approved recipe to continue against its pinned environment.
- **Pause to stop new assignments**, not to kill workers. `pause_impl_run {run_id, reason}` blocks routing, lane/attest/merge assignment, verification retry and opening the build gate. Recording, `reset_lane`, task resolution and close remain available. The linked review's own `assign_task` is not covered by the implementation pause. Fix the cause, then use `unpause_impl_run` and re-read status.
- **Reset a lane** when its worker is interrupted or must be stopped. `reset_lane` signals the recorded runner and executor groups after start-time checks, then escalates; reassignment reuses the worktree and iteration number. A finished usable result must normally be recorded instead. If a configured TypeSafe/Jev pass is what refused the record, retry it or, only on the operator's decision to skip, record with `jev: false` and `jev_skip_reason`; the deterministic heuristic still feeds flags to the attester. Resetting between iterations (`checking`) or while `attesting` returns the task to routing, keeps its branch, and stops accepting the old attestation. It does not imply that an attester process was killed.
- **Replan repeated findings**, not every red check. `replan_after` defaults to two recorded PARTIAL/NOT-FIXED attestations since the task's last FIXED, including across lanes (`0` disables the signal). Read `impl_status.replan`, the earlier attestations and the reviewed diff. Describe the common behavioral rule in the next assignment's `operator_note`, including where else to audit it; this waives no checks. For a returned task, route it first. A replan-marked assignment or routing candidate requires judgment.
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/verification-deterministic-retry.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/verification-deterministic-retry.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
- **Retry verification, not implementation**, when `next` calls for `retry_wave_verification`. It preserves the previous assignment, merge and gate evidence and returns a command to rerun required checks on the current integration revision without allocating another implementation wave. There are up to two retries per wave; finish recording in-flight gate work first. If a retry on the same head repeats the same failing checks, exits and complete recognized failure signatures, merge recording marks `deterministic_failure` and opens the repair instead of spending the second retry. Changed or incomplete signatures, timeouts, and recognized infrastructure or service-connection failures do not trigger that shortcut. See the [deterministic retry regression](../../plugins/spec-workflow/review-tracker/test/verification-deterministic-retry.test.mjs). Launch the command returned by the retry and record its merge result, then open and record the gate again. The archived gate is evidence of the previous attempt, not approval for this one. A changed revision or environment can make earlier receipts stale. After exhaustion, follow the reported repair or abort path. Checks handed over by `resolve_task`, including `on_base` checks, still need merged verification. If no task remains open and `impl_status.unverified` shows outstanding verification, follow the `route_wave` hint with `candidates: []`. That opens a merge-only wave, which counts against `wave_cap` and still needs merge and gate records.

**Keep runner inputs and outputs distinct.** `assign_wave_merge` writes `merge-manifest.json` with the assigned branches, setup and checks, plus per-repo entries for workspaces. The worker consumes it and writes `result.json`; editing the manifest is not reassignment, and the tracker separately retains the expected reproduction rows. Lane and merge runners share an atomic result writer: once the PID lock is acquired it clears the old result, then writes the verdict or, on a runner exception, attempts to write partial data with `error`. Exit 0 means the runner finished, not that checks passed; a busy lock does not replace the other worker's result. A killed process may leave no result at all.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/rerun-lane-checks.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/rerun-lane-checks.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
**Rerun only checks spoiled by infrastructure.** If a non-conflict lane finished with a usable, unrecorded result and new code on the unchanged head, but a service outage spoiled its plan checks, restore the service and get the operator's decision before recording. Call `rerun_lane_checks {run_id, lane_id, reason, by}`, launch its returned command, then `record_lane_iteration`. It runs setup and plan checks in `rerun-<n>/`, not the executor, baseline or reproductions. It refuses a moved head, an iteration with no new commit, no failed checks, a failed reproduction or an outstanding rerun with no result. A failure not classified as infrastructure-only requires an explicit, audited `accept_unclassified: true` operator decision. A finished rerun spoiled again can be superseded; recording retains the original executor facts and spoiled result and folds in the new check rows. See the [checks-only regression](../../plugins/spec-workflow/review-tracker/test/rerun-lane-checks.test.mjs).

**Conflict lanes have a different setup order.** With unresolved paths or markers, the runner defers setup and pre-executor baselines so the executor can resolve the conflict first. If markers remain, record the failed iteration; the merge stays in progress. If the markers are gone but post-executor setup fails, the runner keeps the resolution commit, records a failed iteration with the command and log path, and still owes setup on the next attempt. Follow the lane hint and fix the reported cause rather than resetting merely because checks did not run. `rerun_lane_checks` does not accept conflict lanes.

**A usable result can still record a failed iteration.** On a non-conflict lane that already has a diff, an unchanged head with no new commit fails under `executor` even if the checks pass. Exceptions apply to a twin-only correction after a twins-only failure or a new survivor claim after a mutation-only failure. Read the recorded reason rather than inferring the verdict from the executor exit code. With no lane diff and passing checks, the task returns for an `on_base` decision or replanning. With failing checks, two successive empty-diff iterations return it to routing even below the cap. Look at `failing` and `next` before resetting or relaunching anything. A `[new]` check that exits zero because its named test files are absent on base is `vacuous_on_base`, not evidence of existing behavior. If those files are still missing in the lane, the check remains a non-run; restore or deliver the named tests and rerun the actual check.

**A zero exit can still mean no test ran.** Inspect `execution_status`, `executed_count`, `runner_adapter` and `acceptance_reason` alongside the local check log. A recognized zero-test Node report is `did_not_run` even under a `static_assertion` tag or a wrapper like `npm test`; strict behavioral checks also need a recognized positive execution count. Fix test selection or runner output and obtain a new result through the appropriate lane or merge path. Do not retag a test or rerun the executor just to make an exit code look green. See [Test Suite](../testing/test-suite.md) for the repository's validation entry points.

**Distinguish edited, deleted and blocked reproductions.** The file-edit guidance below applies to ordinary worktree reproductions. With `test_lifecycle` on, stored reviewer tests instead run separately at their landing merge and retries of it, rather than becoming regression checks in every later wave. An edit to a verified reproduction is recorded for the attester to judge as a `FLAG J-n`; the edit alone does not fail the iteration. Deletion is a non-run that fails the iteration and also leaves a flag for the next attestation. The first unanswered flag requires re-attestation; on a monotonic-gate run, a second unanswered flag turns FIXED into PARTIAL. A host reproduction whose command cannot start is instead reported under `repro_blocked` and returns the task to routing: fix the host runtime or use the audited `disposition_repro` path for an invalid reproduction before routing again. That tool retires or supersedes a reproduction, rather than editing the worker result or marking an unrun check as passed.

**A returned task is open, even though its old lane is terminal.** Finish the wave's merge and gate, then follow `impl_status.next` to route the task again. A fresh lane starts from the task's saved branch when present and has a fresh iteration count; the old lane is not re-run. If an empty diff means the work was already on base, use `resolve_task` with `on_base` and verify the inherited checks at merge. Operator-only `resolve_task` with `resolution: "accepted"` is different: it requires eligible recorded work, unchanged head and result, passing plan checks and any required runtime proof. It schedules the accepted head for merge, not an immediate landing or waiver.

**A verification repair may list several commands.** When no same-wave retry is pending, merge recording can group unowned failures into one repair if the commands ran in the same repo and have equivalent, complete failure signatures (including supported TAP evidence). Refused baseline comparisons, non-runs, timeouts and truncated evidence do not justify grouping. Fix the shared cause but run every command retained in the repair; one command passing does not settle the others. Checks waiting for unlanded producers are deferred, not grouped as repairs.

**If merge recording itself is still running, poll it rather than reassigning the merge.** `record_wave_merge` can return `pending: true` with a `job_id` while the tracker collects runtime proof. `impl_status.merge_recording` shows the active job; call `record_wave_merge` again for the same run on the same tracker until it completes. `async: true` returns without waiting; `wait_sec` bounds the wait in that call, not the verification job. Dispatch waits when it sees active merge recording.

## Read a closed build before deciding whether to ship

A pause or hold leaves a run open. A successful `close_impl_run` is terminal for ordinary recovery: don't dispatch another worker or retry verification on that closed run. `complete` requires the tracker’s completion checks; `wave_cap` requires reaching the cap and having no lanes in flight; `aborted` stops recorded running lanes. Closing does not push anything. The remote-only reopening path below is a specific exception, not a general resume command.

For builds with `ship_decision`, a non-complete close returns `not_converged` and writes **Did not converge** in the report. Read it for open tasks, failed or deferred checks, merge conflicts or errors, missing merge or gate verdict, unresolved gate findings, and unsettled contract clauses. The snapshot uses the latest recorded merge, including archived evidence when a retry has not yet recorded a replacement. This is a handoff of unfinished work, not approval to ship.

Read `owner_questions` and `pull_request.decision_needed` separately. A non-complete close needs an explicit operator decision even if there are no owner questions; a complete build can still have questions about marked known issues or unfiled hold-policy issues. These questions do not hold the build open. Once the build is closed, record the operator's `open_pull_request` or `no_pull_request` with `record_ship_decision {run_id, decision, by, reason, answers}`. Each answer names `known_issue_id`, `ships`, `by`, and the owner's `words`. An `open_pull_request` decision is refused if an open marked issue lacks a latest `ships: true` answer or a hold-policy issue has not been filed. The tracker keeps earlier decisions and updates the report's **Pull request** section; it never opens, pushes, or merges a PR. Older builds without `ship_decision` keep their saved rules. See [The decision on a pull request](../../docs/how-it-works.md#the-decision-on-a-pull-request) and the [close report rules](../../plugins/spec-workflow/review-tracker/server/ship-record.mjs#L33-L105).

If a later build has replaced the checkout's report, use `list_runs.record_path` to find this run's private copy under `records/<run_id>/` in the tracker state directory. The tracker copies the record at creation, after recorded wave merges, at close, and after a ship decision.

## Remote holds and cleanup

The tracker uses `git ls-remote` to compare all refs at each fetch address and each distinct push URL without fetching. A diff unrelated to the run is recorded as `external_movement` and does **not** hold the wave. A run-namespace match, an old or new run commit, or a new commit already in this clone and outside the run base can produce `possible_publication`. That last rule can catch a previously fetched commit or a local side branch. An uncertain change without a usable diff or an unreadable watched address still holds. Push prevention and remote readings do not prove that a full-shell worker never published.

**Check whether the address is watched.** At creation the tracker warns about unreadable local addresses that are definitely not repositories (for example, a `no-push` path with no `.git` directory, `HEAD`, or sibling `.git` path). The report lists them under `Addresses not watched`. The exemption lasts only while the recorded address is unchanged, has no readable observation and still definitely leads nowhere. A repository appearing there makes the next merge check it again. Once a merge records a readable address, it no longer qualifies for the exemption if it disappears before restoration. The [last-reading regression](../../plugins/spec-workflow/review-tracker/test/remote-restoration-last-reading.test.mjs#L66-L88) covers this refusal. Network addresses, newly added unreadable addresses and older runs without an exemption record still hold. See [Remote observations](../../docs/reliability.md#remote-observations).

Inspect `impl_status.remote_incidents` and the before/after evidence in `remote-refs/<sha256>.txt` for the incident's repo and address. The operator calls `resolve_remote_hold {run_id, incident_id, resolution, evidence}` on the open build with nonempty attribution evidence:

| Resolution | When to use it |
| --- | --- |
| `external_movement` | You have evidence attributing the change outside the run. |
| `verification_restored` | The incident address and all currently watched addresses in that repo are readable. If the incident has a pre-outage snapshot, the incident address must match it; if there was no readable snapshot, a new reading can establish one. A mismatch requires attribution or explicit risk acceptance, not another restoration attempt. |
| `acknowledged_publication` | The operator explicitly retains the publication risk rather than claiming a clean check. |

The resolution and evidence are immutable once recorded. Restoration updates the last reading **only for the incident address** so a change at a sibling fetch or push address can still be detected at the next merge, including a [newly readable push address](../../plugins/spec-workflow/review-tracker/test/remote-restoration-newly-readable.test.mjs#L66-L93). It does not erase the incident. Follow `next` on the same build. Only builds **closed solely for remote-ref movement** use `resume_remote_held_run {run_id, evidence}`; it preserves closure history and refuses a conflicting open build or an independently closed linked gate.

**Keep cleanup bounded to this run.** `close_impl_run` writes the report, attempts linked-gate closure, closes run-owned Rex tabs and cleans up tracked runtime deployments; check `runtime_cleanup` for failures and use `stop_deployment` on the reported run/deployment. `aborted` stops the recorded live lane groups, not arbitrary shell processes. Close does not publish or remove the integration branch or lane worktrees. It does clean up run-owned temporary base worktrees, preserving ones used by live deployments. A new build can refuse on earlier same-plan worktrees and report their paths and dirty state. Inspect those exact paths, preserve needed work and evidence, and leave removal to the operator. Do not prune unrelated worktrees or delete tracker artifacts to clear a refusal. For a dead review index entry whose tracker is genuinely missing (`ENOENT`), `close_run` has a special index-only cleanup; it is not a way to reconstruct state. Preflight removes its own temporary worktrees and stops its temporary deployment. If that stop fails, keep the reported run/deployment IDs and retry `stop_deployment`; don't tear down an entire Compose host.

## Unattended dispatch: who takes the decision?

`node plugins/spec-workflow/review-tracker/bin/dispatch.mjs --run <run_id>` is an MCP stdio client, not a second tracker or a model. It uses `--state-dir`, then `REVIEW_TRACKER_STATE_DIR`, then the launcher default (`${XDG_STATE_HOME:-~/.local/state}/review-tracker`). Authorization is saved on the run (`create_impl_run` with `unattended: true`, or `set_unattended`); the CLI command itself gives no authorization. The dispatcher rechecks open/unpaused/authorized state on each round. It takes an exclusive `dispatch.lock` in `output_dir`, replaces a stale local holder, and refuses a live holder or a lock from another host. The lock coordinates dispatchers, not every possible operator session. Start only on the operator's Go. While dispatch is driving, inspect status or request a pause rather than competing for mutations. Before manual recovery, wait for dispatch and any active decider session to exit; then re-read status and check detached workers. A pause does not cancel work already started. Keep the host awake for unattended work (on macOS, the skill suggests `caffeinate -i`).

```mermaid
flowchart TD
    Read["Read impl_status"] --> Allowed{"Open, authorized and unpaused?"}
    Allowed -->|No| Stop["Stop and report why"]
    Allowed -->|Yes| Human{"Operator-only action selected?"}
    Human -->|Plan hold| Timed{"Saved policy is ask_timeout?"}
    Timed -->|Yes| WaitHold["Wait, then request the policy timeout"]
    WaitHold -->|Recorded or already answered| Read
    WaitHold -->|Other refusal| HoldPause
    Timed -->|No| HoldPause["Request a guarded pause"]
    HoldPause -->|Hold already answered| Read
    HoldPause -->|Pause recorded| Operator["Wait for an operator decision"]
    HoldPause -->|Pause failed| Stop
    Human -->|Remote hold| RemoteInspect["Stop dispatch and inspect the incident"]
    RemoteInspect --> RemoteResolve{"Supported operator resolution?"}
    RemoteResolve -->|Readable addresses and matching prior evidence| RemoteRecord["Record the resolution and evidence on the same build"]
    RemoteResolve -->|External attribution or explicit risk acceptance| RemoteRecord
    RemoteResolve -->|No| Operator
    RemoteRecord --> RemoteResume["Re-read status before resuming"]
    Human -->|Non-complete close| Operator
    Human -->|No| Judge{"Other decision pending?"}
    Judge -->|Yes| Enabled
    Judge -->|No| Ready{"Mechanical action ready?"}
    Ready -->|Yes| Act["Call tracker and launch worker if assigned"]
    Act -->|State advanced| Read
    Act -->|Refusal or unchanged actions| Stop
    Act -->|Route picked nothing| Enabled
    Ready -->|No| Gone{"Worker vanished?"}
    Gone -->|Yes| Enabled
    Gone -->|No| Worker{"Worker still in flight?"}
    Worker -->|Yes| Read
    Worker -->|No| Enabled{"Decider enabled?"}
    Enabled -->|No| Stop
    Enabled -->|Yes| Same{"Same decision left twice?"}
    Same -->|Yes| Pause["Request pause and exit with code 2"]
    Same -->|No| Cap{"Session cap reached?"}
    Cap -->|Yes| Stop
    Cap -->|No| Session["Hand off to one headless decision session"]
    Session --> Read
```
*Dispatcher decision flow: a timed plan hold can return to the plan without a decider; an ordinary hold pauses dispatch until the operator answers and explicitly unpauses.*

The mechanical calls are `route_wave` with explicit candidates and the assign/record pairs for lane iterations, attestations and wave merges. A routing proposal, an affected replan action, or a hint to fix the cause first is not mechanical. A paused run leads with `unpause_impl_run` and offers no mechanical actions, even though operators can still record. Dispatch handles decisions before routine work, with operator-only decisions taking precedence. Otherwise it takes one ready action and re-reads status; without a ready action, a vanished worker goes to decision handling rather than an endless wait. Assignments return commands; the dispatcher launches detached workers, waits on their process/output evidence, and records against the same assignment. Restarting dispatch can wait for or record an assignment that a previous dispatcher or interactive session already launched. `--dry-run` previews without writes, `--once` takes a bounded mechanical tick without a decider, and `--no-decider` hands decisions back to a session. `--max-actions` bounds mechanical calls, not how long an already detached worker can run.

By default a decision starts a **paid** `claude -p` session in the repo or workspace. It loads this checkout's plugin and uses the same state directory. It can drive a gate (including foreground gate reviewers, reconciliation and recording), replan, recover a vanished worker or transient merge, make a routing proposal, or close as `complete`. The dispatcher makes no tracker calls while the session runs; after it exits, it can launch newly assigned build workers the session left unstarted, provided dispatch is still authorized and unpaused. Remote holds and non-`complete` closes stop dispatch for the operator. Plan holds take the policy-specific path above, never a decider session. An existing pause, revoked authorization, or session cap also stops dispatch. The default decider also explicitly denies `answer_plan_hold`. The skill also tells the decider to pause instead of waiving checks, forcing a held gate or changing caps. Those instructions and CLI denials are guardrails, **not a shell sandbox**.

Inspect `dispatch-stop.json`, `dispatch.log`, and `decider-<n>.prompt.md` / `decider-<n>.log` beside the run output. Exit `3` means unauthorized; `2` indicates error or no progress; `0` can mean a normal stop with work still pending. An unchanged `next_actions` after a mechanical call exits `2`; this alone does not pause the build. Two consecutive decider sessions leaving the same decision pending make dispatch request `pause_impl_run` and exit `2`; partial gate work, failure or timeout can count as no progress. Check `impl_status.pause` rather than assuming the pause succeeded. Diagnose the log, continue manually or unpause and restart. The default cap is 30 sessions per run (numbered logs carry the count across restarts), with 3600 seconds per session and an optional per-session `--decider-budget-usd` for the default command. There is no whole-run spending cap; gate reviewers cost separately. `--decider` or `SPEC_RALPH_DECIDER` can replace the command. On timeout or dispatcher stop, cleanup targets the decider's process tree, including its process group and identifiable tagged orphans, not separately launched build workers. On normal session exit it also cleans up leftover session processes before dispatch continues.

The [tracker's release notes on limits](../../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md) document unverified live headless CLI and multi-repo behavior. Use the [reliability contracts](../../docs/reliability.md) for the recovery model and the [dispatcher](../../plugins/spec-workflow/review-tracker/bin/dispatch.mjs) for current stop behavior. Watch initial live runs; unattended completion skips browser QA and must say so. Try the user-visible flows before merging. Attester-written reproduction commands are not individually approved. New rules-2 single-repo builds confirm them in the approved environment before handing them to the lane, and judge fix and merge runs in the approved service. Existing runs retain their saved mode; legacy and workspace builds use host validation in the lane worktree. For a new run, disable handoff with `repro_handoff: false` if that trust is unacceptable. The same tracker issue file documents Rex-specific limits: for example, closing a live lane pane early kills the lane, and Grok/Muse live lanes without a Stop-hook answer may wait for exit or timeout.

## Verification map runs: diagnose the first failed phase

For [verification maps](../workflows/verification-maps.md), use the execution record and evidence bundle returned by `verify-map.mjs run`, not a build lane's status. An unapproved environment can produce `environment_blocked` without a worktree or deployment. Once Launch starts a deployment, Doctor checks ownership, revision and source digest, the current approved recipe hash, helper digests, then readiness receipts. A Doctor failure stops before Drive: fix the reported mismatch and start a fresh execution rather than reusing a suspect deployment or editing its record.

After Doctor passes, a failed Drive precondition is `procedure_drift`. For other action or evidence failures, compare the control execution if present: it runs the current procedure at the previously credited revision. A passing control supports `product_defect`; a control that reaches the procedure but fails it supports `procedure_drift`. A missing control leaves the failure `unclassified`; a control blocked by its environment does not establish a product defect.

A passing execution and feature credit are separate. Even with `--approve`, a pass is not credited if its cleanup leaves residue or the map changed during the run. If cleanup fails or the runner is interrupted, run `node plugins/spec-workflow/review-tracker/bin/verify-map.mjs cleanup <repo> --execution <id>` using that execution ID and the same state directory. Check the cleanup result; it does not rewrite the execution verdict. Do not use a build or gate ID or remove unrelated deployments.

## Active test lifecycle limits

`test_lifecycle` is off by default and fixed at creation. Leave it off for builds whose results must be relied on. For an existing opted-in build, resuming with a different flag does not change how evidence is collected. A stored reviewer test can record a false pass: in a workspace it can read files left by an earlier check in another repo through `$SPEC_RALPH_WS` (KI-32); even in single-repo host runs it can read ignored setup files rewritten by an earlier check (KI-36). Before relying on a suspect pass, independently verify the stored test at the committed revisions in fresh checkouts with fresh setup. Do not treat another run in the same contaminated checkout as independent proof. See the [active lifecycle ledger](../../.claude/specs/test-lifecycle.known-issues.md#L32-L42).

The lifecycle report is diagnostic, not a gate. A repeated-run count can include runs whose ignored inputs or environments differed (KI-4, KI-15, KI-23); compare the actual logs. A test audit showing zero catches can miss earlier tries or returned lanes (KI-12). Check earlier `result.json` files before relying on a removal recommendation; pin-proving tests are held. See the [lifecycle ledger](../../.claude/specs/test-lifecycle.known-issues.md#L9-L28).

## Harness realign issues: signals and responses

The [harness issue ledger](../../.claude/specs/harness-realign.known-issues.md) is historical as well as operational. The responses below use existing workflows; the ledger's “Fix if it happens” column is often a proposed code change, not a recovery command.

| ID | Signal and supported response |
| --- | --- |
| KI-1 | An unrelated ref containing the run namespace as a substring can raise `possible_publication`. Inspect the ref and both commits; resolve as `external_movement` only with evidence. |
| KI-2, KI-46 | A lane-pass reproduction can fail merge verification if no adapter reads the runner's test count. A non-verbose `go test` package footer is not a count for a strict row. Use supported, actual test-count output such as `go test -v` or `go test -json`; don't re-tag a test as static. |
| KI-4 | The diff-scope cap exception combines global `cycle >= 2` with the variant-aware cap counter. At a variant boundary, compare both counters and inspect `gate_status`; do not force a held gate to compensate. |
| [KI-5](../../plugins/spec-workflow/review-tracker/bin/lane-iter.mjs#L1977-L1996) | The lane runner excludes declared secret paths from **its own** staging even if a lane un-ignores them. This does not make arbitrary executor commits safe. If a declared secret path appears in the integration diff, stop before publication, investigate and rotate exposed values as appropriate. |
| KI-6 | Setup/tool output can contain a secret value a command printed; excluding secret files from snapshots does not scrub logs. Avoid printing values and restrict access to affected artifacts. |
| KI-8 | Publishing, deleting, then recreating a run ref at the same commit can reuse a previously resolved snapshot-pair incident. An empty `remote_holds` list is not proof the ref wasn't recreated. Check actual remote history before proceeding. |
| KI-10 | At an OPEN cap-exception gate, the `next_action` close reason can omit `not_blind_reviewed` findings. Read `gate_status` and explicitly name them in the approval record; `gate_at_close` preserves the list. |
| KI-11 | A relative Dockerfile under an **absolute** local build context can escape the declared-secret reference check during approval. Inspect the resolved Dockerfile path before approving; use a repo-relative context and keep the Dockerfile separate from secret files. |
| KI-12 | The terminal `approve-environment` command can report success for a tracked recipe: an exclude rule does not untrack it. The `check-environment --trial --approve` path **does** refuse a tracked recipe. Check `git ls-files` and `git check-ignore`; have the operator remove it from the index while retaining the local file, verify it is ignored, and preflight again. |
| KI-15, KI-19 | `guard-record` uses the last exact-slug match in the provided tracker file. It can judge the wrong build or say “has no build” on a non-normalized slug or a later tracker. Use the archived tracker of the intended complete build and its saved slug; confirm the matching spec and issue first. |
| KI-16, KI-17 | Guard recording is not a general Markdown-table or TLA parser. It rewrites the last pipe-delimited cell and can misread escaped pipes there; a blank/unindented continuation can truncate the printed invariant. Check the selected row, recorded status and full `Rules.tla` before relying on the guard summary. |
| KI-21 | Workspace preflight sets up each repo as its temporary worktree is made; early setup/tool commands can fail reading a later repo through `$SPEC_RALPH_WS` even though the merge works. Make preflight setup self-contained and keep the cross-repo check at merge; rerun preflight. |
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/preflight-generation.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/preflight-generation.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
| KI-22 (fixed) | Each new-build preflight reserves a generation per repo. An older preflight cannot restore a pass after a newer refusal. If superseded, run a fresh preflight for the intended build. See the [generation regression](../../plugins/spec-workflow/review-tracker/test/preflight-generation.test.mjs). |
| KI-32 | Exact `Builds on:` matching can refuse a directory only implied by a dependency's `Files:`, a `path:line` citation or bold `nothing (new)`. Cite the actual backticked file or use plain `nothing (new)`; preview and get the corrected plan approved. |
| KI-35, KI-37 | Malformed `Files:` text can still influence stored routing or tamper declarations despite a warning. A long single step line can be dropped by whole-line clipping, leaving little prose in a prompt. Use valid repo-relative paths, wrap long prose, and preview before approving. |
| KI-38 | A comment immediately after `)` can trigger the `tlc-check.sh` refusal despite being a comment. Put it on its own line or remove it; move real property checks to `spec-guard`. |
| [KI-42 (fixed)](../../.claude/specs/harness-realign.known-issues.md#L48) | If host checks pass but a claim check fails or times out in the approved environment and produces a qualifying blocked receipt, `record_lane_iteration` records a failed iteration, not a pass. Read `container_failures` and follow `impl_status` to the next iteration or routing at the cap. A failed deployment start, thrown check, or missing, mismatched or contradicted receipt still prevents recording: fix the blocker and retry recording. The old relaunch-and-reset workaround is not the current recovery path. A refusal before a qualifying receipt still consumes no iteration; repeatedly relaunching the executor does not fix that infrastructure blocker. See the [build-loop container failure fixture](../../plugins/spec-workflow/review-tracker/test/build-loop-container-fail-e2e.test.mjs#L33-L51). |
| KI-47 | The generated rules-2 `## Proof` section lists reasons in a separate `Not shown locally:` block and uses `-`, not the plan-format example's `n/a`, in the revision column for an unproved criterion. Distinguish an explicit “not shown locally” reason from “no proof recorded”; read the actual receipt and revision rather than inferring failure from the layout. |
| KI-49 (narrowed) | The tracker refuses a handover if the receiving task would hold proposed or verified reproductions with the same file and different contents. It also refuses handing a confirmed or unjudged reproduction that still needs merge execution to a done task. Read the named tests in the refusal and check their recorded merge evidence. |
| KI-52 | Manifest and marketplace text still advertise property pins, which rules-2 build plans reject. |
| [KI-53 (fixed)](../../.claude/specs/harness-realign.known-issues.md#L59) | Recognized Node reports with zero executed tests are refused regardless of check tag, including `static_assertion`. A direct `node --test unit` file-only result also counts as zero even when `unit` has no extension. The [check parser](../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs#L1165-L1226) bases the zero-test verdict on recognized output, and the [check suite](../../plugins/spec-workflow/review-tracker/test/check-delta.test.mjs#L54-L64) exercises exit-0 TAP output. If a check reports a non-run, verify the selected files and name filters and rerun the actual tests; exit 0 is not evidence of execution. |
| KI-54 | A genuine top-level Node TAP test titled like an absolute path (e.g. `/api/users`) can be treated as a file entry and wrongly refused. Rename the test title so it isn't a bare path. |

**Historical entries now covered or narrowed.** KI-3's substring refusal is replaced by a checker-name boundary match (KI-38 remains). KI-13 canonicalizes secret paths and KI-18 requires `base_branch`. KI-23 remains open: ordinary lanes place secrets on a fresh worktree or iteration one, not on every later preparation (the checks-only path does place them). If a later iteration loses an unignored secret, inspect the ignore rules and the declared source path in the checkout without reading the secret; keep the file out of commits. For KI-14, build approval/preflight and the approval CLI now share the approval-directory resolver even on direct launch; the direct server's default **run index** directory still differs from the launcher, so explicitly align `REVIEW_TRACKER_STATE_DIR` when switching entrypoints. KI-50's untagged npm wrapper is inferred from recognized Node report output and the tested file-only TAP shape is refused. The ledger marks KI-29 (workspace gate environment hash), KI-30 (missing-proof report), KI-31 (invalid `Files:` warning rather than refusal), KI-40 (legacy resume test), KI-41 (test paths) and KI-51 (all rows sharing a reproduction command become strict) fixed. The old tracker reliability notes about *no* reproduction handover or *no* merge executed-count check are superseded; KI-2, KI-49 and KI-53 describe narrower limits.

**Validation notes, not run blockers.** KI-7, KI-9, KI-20, KI-24–KI-28, KI-33–KI-34, KI-36, KI-39, KI-43–KI-45 and KI-48 describe historical gaps in test evidence, fixture fidelity, timing or invocation. Don't use a green suite as a substitute for the live evidence of the run you're recovering.
