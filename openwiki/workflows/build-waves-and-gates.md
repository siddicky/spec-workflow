---
type: workflow concept
title: Build waves, lanes, and gates
description: Explains how spec-ralph routes plan tasks into dependency-safe waves, iterates isolated executor and attester lanes, verifies merged changes, and decides whether a build can advance or complete.
tags: [build workflow, task routing, worktrees, verification, review gates]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T19:59:27.810Z
sources:
  - id: openwiki-source-42f793cd665ef55d39602bce
    resource: repo://plugins/spec-workflow/review-tracker/bin/lane-iter.mjs
  - id: openwiki-source-493013bb844a0353f5b9c092
    resource: repo://plugins/spec-workflow/review-tracker/bin/wave-merge.mjs
  - id: openwiki-source-02f8dcdd9f8f39ae4a2ff2a8
    resource: repo://plugins/spec-workflow/review-tracker/server/gate-model.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-22T19:59:27.810Z" }
---

# Build waves, lanes, and gates

`/spec-ralph` implements a user-approved plan through repeated waves of parallel work. The review-tracker server owns durable run state and enforces which transition is allowed next; it does not launch workers. The skill reads `impl_status.next` and launches the returned commands, generally as background processes, then records their results. Routing itself is deterministic and makes no model call. For lifecycle and upstream approval, see [Spec lifecycle](spec-lifecycle.md); tracker architecture is described in [Review tracker](../architecture/review-tracker.md).

## End-to-end control flow

```mermaid
flowchart TD
    A[Approved plan and create_impl_run] --> B[route_wave selects ready tasks]
    B --> C[Executor iteration in task worktree]
    C --> D{Checks pass and iteration cap remains?}
    D -->|Checks pass| E[Attester reviews lane change]
    D -->|Checks fail| C
    E -->|FIXED| F[Task lane is done]
    E -->|PARTIAL or NOT-FIXED| G{Can iterate or return lane?}
    G -->|Iterate| C
    G -->|Return| B
    F --> H[Merge wave branches and run checks]
    H --> I[Review merged wave at gate]
    I --> J{Gate open and tasks verified?}
    J -->|More work| B
    J -->|No more waves| K[close_impl_run]
```
This flow shows the tracker-coordinated build cycle, with execution and review performed by separate lane processes.

The tracked sequence is `create_impl_run`, then repeated `route_wave`, lane iteration and attestation, wave merge and wave gate, followed by `close_impl_run`. `impl_status` and its `next` guidance are the authority for sequencing, including recovery and verification retries. A run can instead close as `wave_cap` or `aborted`; “complete” is a checked invariant, not merely the fact that all executors have stopped. [The spec-ralph skill](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md) drives these calls.

## Routing tasks into waves

The plan’s steps become tasks with dependencies and, where declared, file ownership hints. `route_wave` chooses candidates using rules: repair work such as merge-conflict and verification fixes takes priority, then plan order; a task is not ready until prerequisite work has landed on the integration branch. Tasks that declare the same file are kept out of the same wave, and `max_lanes` bounds the number selected. The result distinguishes selected work from tasks deferred because of dependencies, file conflicts, or the lane cap. If nothing is ready, the tracker reports blockers rather than silently starting an invalid wave.

This ordering matters because a lane starts from the current integration head. A prerequisite task marked done but not yet merged is not sufficient: its dependent task would otherwise lack the prerequisite’s code. Likewise, gate findings, merge conflicts, and newly failing verification checks re-enter the task pool as repair work; they are not a separate informal side channel.

## Isolated execution and attestation

Each selected task receives a lane with its own branch and Git worktree. `assign_lane_iteration` returns a command for `lane-iter.mjs`; the tracker records the assignment and state but leaves process execution to the caller. An iteration runs the executor companion, commits its work, and runs that task’s checks. The executor has a full shell, so the worktree is an isolation and attribution boundary, not a security sandbox. Operational safety limits and recovery practices are covered by [Safety and recovery](../operations/safety-and-recovery.md).

A check failure normally leads to another iteration, subject to `lane_iter_cap`; when checks pass, a separate attester reviews the result. Attesters are selected from a different vendor than the executor. `FIXED` allows the lane to finish; `PARTIAL` or `NOT-FIXED` routes work back through another iteration or returns it for later routing. The tracker can surface a repeated-review `replan` signal across lanes; the orchestrator must turn the findings into a shared behavioral rule in `operator_note` for the next executor assignment.

The lane runner supplies evidence as well as a verdict. It checks the task’s conditions on the wave base, checks the iteration’s result, and reports whether commands actually ran tests; a zero exit without a test run is not accepted as proof. Repo-wide Verification commands are baselined before the first wave, so already-existing failure signatures can be distinguished from new failures. New failures can become verification repair tasks. Test-edit flags require an attester answer; a flag is not by itself an iteration failure.

When reproduction handoff is enabled (default), an attester may include a proposed failing test for a demonstrated defect. The runner writes and executes it before the next executor attempt, keeping it only if it fails because a test failed. A verified reproduction becomes an iteration check and, after it passes on a branch that merges, a merge check for that and subsequent waves. Proposed commands are executed in the lane worktree, so this facility has operational risk; consult the safety page before enabling or operating unattended work.

## Merge is a separate verification boundary

After every lane in a wave is terminal, `assign_wave_merge` returns the `wave-merge.mjs` command. The runner merges done branches into the integration branch in manifest order, recording merged, already-present, conflict, and error outcomes. A conflict is aborted and recorded rather than left as a half-merged tree; other branches can still be processed. Branches held back by unresolved repairs are not treated as delivered.

On the resulting merged head, the runner performs environment setup and then runs the plan’s Verification commands, applicable acceptance-criterion merge checks, and local/merge checks. Checks shared by entries run once. Checks for acceptance criteria are deferred until the task or tasks delivering those criteria have landed; a failing check cannot be attributed to work that did not reach the merged head. Failed Verification checks are compared with their baseline, and workspace runs can additionally attribute a new failure to changed repositories where possible. A failed or incomplete merge verification must be repaired or retried, not waved through by green lane-local checks.

## Gate decisions and advancing

Once the merge is recorded, `open_wave_gate` defines the merged snapshot and review scope. Review lanes assess the cumulative merged diff against the plan and acceptance criteria. A light gate may use only the verify lane; a full gate is used for larger or higher-risk changes, such as conflicts or protected-file changes. The saved gate roster and run configuration determine the concrete reviewers. Findings are reconciled and adjudicated through the review workflow; adopted must-fix findings become tasks for later waves. A gate does not itself patch code.

After a gate opens, the run advances if work remains. It can complete only when all tasks are resolved, the latest merge and verification cover all changes, no acceptance check is deferred, and the final gate is open. If anything changed after the last merge was assigned, another verification merge is required. The server enforces these completion checks in `close_impl_run`; hitting the wave cap is a distinct outcome, not completion.

## Focused tests and related reading

The implementation-run invariants and transitions are exercised in `plugins/spec-workflow/review-tracker/test/test-impl.sh`, `test-impl-v19.sh`, and `impl-invariants.mjs`. Runner behavior is covered by `test-runners.sh`; targeted suites cover reproduction handoff (`test-repro-handoff.sh`), merge/check behavior in runner tests, and workspace integration (`test-workspace.sh`). These suites are useful when changing routing, lane lifecycle, merge verification, or gate wiring. For general verification philosophy, see [Test strategy](../testing/test-strategy.md).
