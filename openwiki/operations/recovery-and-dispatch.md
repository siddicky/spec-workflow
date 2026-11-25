---
type: operations guide
title: Recovery, Dispatch and Experiment Capture
description: Operate live and unattended implementation runs, recover safely from interruptions and holds, and capture or repair opt-in experiment evidence.
tags: [operations, recovery, dispatch, experiments, tracker]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-25T18:39:58.657Z
sources:
  - id: openwiki-source-0ab62a3d1e78887e3b5ee4ff
    resource: repo://docs/experiments.md
  - id: openwiki-source-0827c488c34d6fa3e79dff8d
    resource: repo://docs/reliability.md
  - id: openwiki-source-9028d8f7b5a1959c522e724c
    resource: repo://plugins/spec-workflow/review-tracker/bin/decider.mjs
  - id: openwiki-source-064d3bba44cc671e44ea92f2
    resource: repo://plugins/spec-workflow/review-tracker/bin/dispatch.mjs
  - id: openwiki-source-a52ddef1f895d4d12ea7b35f
    resource: repo://plugins/spec-workflow/review-tracker/bin/study.mjs
  - id: openwiki-source-ea57da556d8819aa6b4311b6
    resource: repo://plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md
  - id: openwiki-source-e187f8ea46873133b4b7ee55
    resource: repo://plugins/spec-workflow/review-tracker/server/experiment.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-3070bbb328cdc92cffc517bd
    resource: repo://plugins/spec-workflow/review-tracker/server/ready-time.mjs
  - id: openwiki-source-0c4efbe2ba806ad39800e339
    resource: repo://plugins/spec-workflow/review-tracker/server/workspace.mjs
  - id: openwiki-source-9f5e78eea8f3cc60012380f9
    resource: repo://plugins/spec-workflow/review-tracker/test/dispatch.mjs
  - id: openwiki-source-91e3f90267a9cca58c3c1245
    resource: repo://plugins/spec-workflow/review-tracker/test/experiment.mjs
  - id: openwiki-source-80e52fba71642617a44bcb2f
    resource: repo://plugins/spec-workflow/review-tracker/test/reliability.mjs
generated: { by: "openwiki/0.9.0", at: "2026-11-25T18:39:58.657Z" }
---

# Recovery, Dispatch and Experiment Capture

The tracker owns the run's durable state and decides which actions are admissible. A live orchestrator reads `impl_status`, launches the commands returned by assignments, and records their results. An unattended dispatcher is another tracker client, not a replacement state machine: it rereads `impl_status.next_actions` after each action. See [Tracker Runtime](../architecture/tracker-runtime.md) and [Build Waves](../workflows/build-waves.md) for the surrounding lifecycle.

## Driving a run

Authorize unattended work with `create_impl_run`'s `unattended: true` or `set_unattended {run_id, unattended: true, reason}`. The flag records authorization; it does not itself start a process. In the review-tracker directory, for example:

```sh
node bin/dispatch.mjs --run <run_id> --dry-run
node bin/dispatch.mjs --run <run_id> --no-decider
```

Use the same `REVIEW_TRACKER_STATE_DIR` as the tracker, or pass `--state-dir`. The default is `${XDG_STATE_HOME:-~/.local/state}/review-tracker`. `--dry-run` only reports what would happen. `--once` performs at most one initially ready action per task or run and never starts a decider; `--max-actions` bounds mutations and `--poll-sec` controls polling. Detached workers can outlive the dispatcher.

```mermaid
flowchart TD
    S["Read impl_status"] --> A{"Open and authorized and not paused?"}
    A -- No --> Stop["Stop for operator"]
    A -- Yes --> D{"Decision needed?"}
    D -- "Operator-only hold or abort" --> Stop
    D -- "Other decision" --> H["Headless decider or stop"]
    H --> C{"Same decision unchanged twice?"}
    C -- Yes --> P["Pause for operator"]
    C -- No --> S
    D -- No --> W{"Mechanical action ready?"}
    W -- Yes --> X["Call tracker and launch assigned worker"]
    X --> S
    W -- "Worker running" --> S
    W -- "Worker vanished or idle" --> H
```

*Dispatcher control flow follows tracker hints; the decider handles eligible judgment calls, while operator-only holds stop the dispatcher.*

[`server/orchestration.mjs`](../../plugins/spec-workflow/review-tracker/server/orchestration.mjs), used by `impl_status` in [`server/impl.mjs`](../../plugins/spec-workflow/review-tracker/server/impl.mjs), marks only candidate-bearing `route_wave` and lane iteration, attestation and merge assign/record steps as mechanical. A route without candidates, a task in `replan`, a cause needing repair, gates, holds, reset, retry and close require judgment; all hints are nonmechanical while paused. [`bin/dispatch.mjs`](../../plugins/spec-workflow/review-tracker/bin/dispatch.mjs) requires an open, authorized, unpaused run on every round and prioritizes a nonmechanical decision over parallel mechanical work. It launches assignment commands detached and waits for process or output evidence before recording; it can pick up workers started by a live session and avoids launching an already-running worker again.

By default a decision goes to a one-decision headless session; `--no-decider` stops instead. [`bin/decider.mjs`](../../plugins/spec-workflow/review-tracker/bin/decider.mjs) constructs the prompt and default Claude command, denies interactive questions and publishing commands, and terminates the session process group on timeout. The dispatcher makes no tracker calls while that session is the writer, then adopts newly assigned but unlaunched worker commands if authorization still holds. Gate lanes belong to the decider session and run in its foreground; ordinary lane and merge workers belong to the dispatcher. A remote hold or non-`complete` close remains an operator decision. Two consecutive sessions leaving the same decision unchanged cause the dispatcher to pause the run. The default maximum is 30 decisions and 3600 seconds per decision; `--decider-budget-usd` limits each default session, not the whole run. Unattended completion skips the user-visible QA pass: an operator must exercise those flows before merging. See [known limitations](../../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md).

**Trust and operational limits:** [`KNOWN-ISSUES.md`](../../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md) says the default permission flags are guardrails, not a sandbox: Bash remains available and several restrictions depend on the skill and dispatcher. The real headless session has not been validated end to end; fake deciders exercise the contract, and workspace dispatch is not covered. Watch initial runs and inspect their logs. Reproduction handoff is on by default and can execute attester-written commands without operator approval; set `repro_handoff: false` to disable it. Sleeping the host stops the dispatcher and workers; after restart a new dispatcher can recover the dead same-host lock and discover workers from status.

Reproduction checks have two further recovery caveats: a merge check can pass a reproduction command that ran no test, even though the lane checks for non-execution; and `resolve_task` does not transfer reproductions to a replacement task. The documented workaround for the latter is to name their behaviors in the replacement task's first `operator_note`. See the reproduction handoff section of [`KNOWN-ISSUES.md`](../../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md).

Only one dispatcher may own a run's `dispatch.lock`: `dispatch.mjs` replaces a dead same-host holder but refuses a live holder or one on another host whose liveness it cannot verify. It writes `dispatch.log`, decision prompts and logs, and `dispatch-stop.json` in the run output directory. Exit 0 means an orderly stop, 2 an error or no progress, and 3 missing unattended authorization. A tracker refusal is not permission to repeat a mutation blindly; inspect the stop reason and current status first.

## Pause, retry and recovery

* **Pause:** `pause_impl_run {run_id, reason}` records a pause window; a repeated pause is idempotent. In `server/impl.mjs`, pause refuses `route_wave`, `assign_lane_iteration`, `assign_lane_attest`, `assign_wave_merge`, `retry_wave_verification` and `open_wave_gate`. Recording results, `reset_lane`, `resolve_task`, status and close remain available. A running worker is not killed, and the linked gate's own `assign_task` is not covered. `impl_status.next` points to `unpause_impl_run`.
* **Interrupted lane:** Check process and recorded artifacts before resetting. `assign_lane_iteration` in `server/impl.mjs` requires the previous attempt's recorded result when continuing; a missing or mismatched result stops assignment with its path. A retry may change its executor timeout with a reason, but resume paths reject changing the saved budget. For a vanished worker, the decider guidance in `bin/decider.mjs` reassigns or resets only after examining the cause and pauses on a repeated disappearance.
* **Repeated review failure:** `server/impl.mjs` counts consecutive PARTIAL or NOT-FIXED attestations since the task's last FIXED, across lanes. `replan_after` defaults to 2, accepts 1–20 or 0 to disable, and can be changed on resume. At the threshold, status exposes findings and a replan instruction; `bin/decider.mjs` directs the decider to inspect the prior outputs and diff and supply a behavior-level rule as `operator_note`, not just patch the latest instance.
* **Verification retry:** `retry_wave_verification {run_id}` in `server/impl.mjs` preserves the earlier merge and gate evidence and reruns required checks on the current integration revision. Each wave has two verification retries, separate from the implementation wave cap. Revision or detected environment changes invalidate completion receipts; exhaustion requires actionable repair or abort rather than assuming success.
* **Remote hold:** After merges, remote observations compare fetch and distinct push URLs across refs. Changed or unavailable refs create persistent incidents rather than automatically attributing publication. `resolve_remote_hold {run_id, incident_id, resolution, evidence}` in `server/impl.mjs` accepts `external_movement`, `verification_restored`, or `acknowledged_publication`; restoration requires an available snapshot and unexplained changes across an outage require attribution. The last resolution explicitly retains publication risk. `resume_remote_held_run {run_id, evidence}` is restricted to legacy runs closed solely for remote movement and refuses a conflicting open implementation run; it preserves prior work and closure history, not arbitrary aborted runs. Follow `impl_status.next` after resolution.

Ready-time accounting helps separate process time from scheduling delay. `server/ready-time.mjs` computes worker, orchestrator-ready, decision-ready, paused and other time from explicit `ready_log` rows, legacy events, or a mixture. Worker output modification times allow completed-but-unrecorded time to count as ready time. Inspect without mutation:

```sh
node bin/ready-time.mjs <tracker.json-or-run-directory> --json
```

## Workspace claims

A multi-repository build claims the aliases in the plan's `## Repos` under the workspace's `.spec-ralph/state.json` lock before creating its tracker. A competing workspace build is refused while a claim is live; creation also checks for open single-repository builds. The index is a convenience, not the authoritative run state: the individual `tracker.json` is the source of truth, and a failed index update is reported rather than making the tracker mutation fail. Closing a workspace build releases its claims.

A claim whose tracker is closed is stale; a missing tracker is protected for five minutes to allow creation to finish, then becomes stale. The workspace index removes stale claims when it checks them, so inspect the tracker and creation activity before attempting manual recovery. Resume of an indexed open build requires the same plan hash and restores its live index entry if necessary. These workspace claims are distinct from the per-run dispatcher lock, and neither is a sandbox for processes outside the tracker. See [`server/workspace.mjs`](../../plugins/spec-workflow/review-tracker/server/workspace.mjs) and [`server/impl.mjs`](../../plugins/spec-workflow/review-tracker/server/impl.mjs).

## Opt-in experiment capture

`--experiment <absolute-manifest-path>` enrolls a new flow in capture; it does not select an arm or alter gates, budgets or review policy. Prepare a protocol JSON with study, task, arm, hypothesis, primary metric, evaluation protocol, assignment method and intended `workflow`, then run `node bin/experiment.mjs init <protocol.json>` and pass the generated manifest to `/spec-flow`, `/spec-ralplan` or `/spec-ralph`. Use the same episode for recovery of the same assigned task and arm, and a new episode for a separate arm or repeat. [`server/experiment.mjs`](../../plugins/spec-workflow/review-tracker/server/experiment.mjs) validates an absolute manifest and freezes it in the archive; resume cannot acquire or switch enrollment or silently relabel an episode. The manifest documents intended settings, not proof of randomization, blinding or compliance.

Each enrolled save queues a snapshot in the same tracker write as the mutation. The archive under `experiments/<study_id>/<episode_id>/` holds the frozen manifest, immutable run snapshots, content-addressed blobs and observations. Capture follows explicit artifact references with bounds of 512 files, 25 MiB per file and 100 MiB per snapshot; unavailable, oversized and corrupt evidence is diagnosed. Closed builds also capture binary-capable base-to-integration diffs when available. Archive publication uses flushed temporary files and no-replacement linking. Evidence can contain private source or output; inspect before sharing and preserve base commits separately.

**Capture failure is not mutation failure.** `server/experiment.mjs` persists pending capture and can return `capture.status: degraded` after the underlying tracker change succeeded. Repair storage and call `retry_experiment_capture {run_id}` rather than replaying the successful mutation. Pending work survives restart and capture-failure history remains in the archive. Conversely, an actual tracker tool refusal should be resolved against current state, not treated as a capture-only problem.

`record_experiment_observation` appends labeled checkpoint, intervention, deviation, evaluation, delivery or escaped-defect data, including after close; the CLI `experiment.mjs observe` also works before a tracker run exists. These are observations, not gate overrides or automatic grades. `experiment.mjs export` reads the archive independently of the live index and includes histories, dispatch attempts, evidence and diagnostics. Missing provider usage or cost is unknown, not zero; interrupted dispatched attempts remain visible. See [experiment instructions](../../docs/experiments.md) for command examples and evidence handling.

For a controlled comparison, `bin/study.mjs assign` freezes matched assignments, `blind` prepares an evaluator packet without arm and workflow history, `evaluate` checks protocol and final revision identity, and `analyze` retains all assigned episodes including missing measurements and failed starts. Independent scoring and operational blinding remain necessary; absent defect reports are not evidence of zero defects. Reduced review is separately opt-in and is not justified as a new default by the capture tooling.

## Focused validation

[`test/dispatch.mjs`](../../plugins/spec-workflow/review-tracker/test/dispatch.mjs) runs the real tracker and runners with fake executor, attester and decider processes: it covers authorization, pause, lock ownership, interrupted or already-running workers, replan and decision stops. [`test/experiment.mjs`](../../plugins/spec-workflow/review-tracker/test/experiment.mjs) exercises capture and export, including recovery and evidence boundaries; [`test/reliability.mjs`](../../plugins/spec-workflow/review-tracker/test/reliability.mjs) covers remote and verification recovery. These contract tests are not a paid-model efficacy study. See also [Test Suite](../testing/test-suite.md).
