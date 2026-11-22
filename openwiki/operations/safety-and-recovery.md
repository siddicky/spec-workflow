---
type: operational guide
title: Safety, failure handling, and recovery
description: Explains review-tracker holds, pauses, retries, unattended dispatch, reproduction handoff, replan signals, and the limits of lane isolation. Use this page to understand safe recovery and operational risk before continuing a build.
tags: [operations, safety, recovery, review-tracker]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T19:59:27.810Z
sources:
  - id: openwiki-source-1b5035fa9b2a0982b6a9e780
    resource: repo://docs/how-it-works.md
  - id: openwiki-source-0827c488c34d6fa3e79dff8d
    resource: repo://docs/reliability.md
  - id: openwiki-source-9028d8f7b5a1959c522e724c
    resource: repo://plugins/spec-workflow/review-tracker/bin/decider.mjs
  - id: openwiki-source-064d3bba44cc671e44ea92f2
    resource: repo://plugins/spec-workflow/review-tracker/bin/dispatch.mjs
  - id: openwiki-source-ea57da556d8819aa6b4311b6
    resource: repo://plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-939c9b54d2b6526967de4edd
    resource: repo://plugins/spec-workflow/review-tracker/server/orchestration.mjs
  - id: openwiki-source-9f5e78eea8f3cc60012380f9
    resource: repo://plugins/spec-workflow/review-tracker/test/dispatch.mjs
  - id: openwiki-source-33c2a324a45c2423a3bfbf28
    resource: repo://plugins/spec-workflow/review-tracker/test/orchestration.mjs
  - id: openwiki-source-9c0ee4ac624facb9410a7335
    resource: repo://plugins/spec-workflow/review-tracker/test/ready-time.mjs
  - id: openwiki-source-80e52fba71642617a44bcb2f
    resource: repo://plugins/spec-workflow/review-tracker/test/reliability.mjs
  - id: openwiki-source-6dcb3e57dcf1d4ae71d3e012
    resource: repo://plugins/spec-workflow/review-tracker/test/repro-handoff.mjs
generated: { by: "openwiki/0.9.0", at: "2026-11-22T19:59:27.810Z" }
---

# Safety, failure handling, and recovery

The review-tracker coordinates builds, but it is not a general-purpose sandbox or an automatic source of judgment. Its safety model is layered: deterministic tracker rules and check runners enforce lifecycle invariants; independent review lanes assess changes; operators resolve publication uncertainty and other decisions that require context. For the broader build sequence, see [Build waves and gates](../workflows/build-waves-and-gates.md) and [Review Tracker architecture](../architecture/review-tracker.md).

## Holds, pauses, and recovery states

A **hold** prevents unsafe progress until its cause is resolved with evidence. Remote-ref movement or unavailable remote observations create persistent incidents rather than silently aborting the build. A hold can be resolved through `resolve_remote_hold` with `external_movement`, `verification_restored`, or `acknowledged_publication`; the last explicitly retains publication risk. Only an operator can attribute ambiguous publication. Continue the same build after resolution; the tracker supplies the next recovery action. Legacy runs closed solely because refs moved have a narrower `resume_remote_held_run` recovery path; it does not reopen arbitrary aborted runs.

A **pause** is an explicit stop to new work. `pause_impl_run` records the reason and time. It blocks routing, new lane assignments, merge assignment, verification retry, and gate opening, but does not kill a worker already running. Recording completed work, inspecting status, resolving tasks, resetting lanes, and closing remain available. Unpause with `unpause_impl_run`. A pause is distinct from a hold: it is an operator-controlled work stop, not a resolution of remote evidence.

```mermaid
stateDiagram-v2
    [*] --> Active
    Active --> Held: remote evidence requires resolution
    Held --> Active: resolve with evidence
    Active --> Paused: pause_impl_run
    Paused --> Active: unpause_impl_run
    Active --> Recovery: worker or verification failure
    Recovery --> Active: retry or repair recorded
    Active --> Closed: complete or abort
```
Caption: A run can move between active work and held, paused, or recovery states; closure is separate from resolving a hold.

### Failed workers and verification retries

The dispatcher and tracker derive work from current `impl_status`, rather than trusting a separate dispatcher plan. If a worker vanishes without a result, the next action requires recovery: an attester may be reassigned, while a failed executor lane needs reset and reassignment. Merge failures similarly require retry when transient or operator action when their cause needs intervention. The unattended dispatcher does not silently make every such decision.

`retry_wave_verification` reruns required checks at the current integration revision while preserving the earlier merge result and gate history. Each wave has two verification retries, separate from the implementation wave cap. A retry does not erase the evidence that caused the first failure. Integration revision or detected environment changes invalidate completion receipts; checks handed over with a task must still be verified on the merged result. Exhaustion leaves actionable failures or an explicit abort recovery step. See [Install and state](install-and-state.md) for durable state locations and operational setup.

## Unattended dispatch: authorization, boundaries, and risk

The tracker records `unattended: true`; it does not itself start processes. `bin/dispatch.mjs` is an explicitly started client of the tracker. It re-reads status, performs only actions classified as mechanical (assigning and recording workers, merges, and routing with explicit candidates), launches worker commands, and records results. Judgment-required work—including gates, replans, failed lanes, proposal decisions, and remote holds—is handed to a one-decision headless decider unless `--no-decider` is used, in which case dispatch stops at every decision. The dispatcher does not resolve remote holds, pause/unpause, reset lanes, or close non-complete runs on its own.

The dispatcher stops for pauses, remote holds, revoked authorization, wave caps and non-complete closure, decision limits, and errors. Two consecutive decider sessions leaving the same decision pending pause the run. `--once` performs only mechanical work and never starts a decider. Logs (`dispatch.log`, per-session prompt/log files, and `dispatch-stop.json`) are the operational record. A killed dispatcher can be restarted; it recovers from tracker status and worker artifacts, taking over a stale local lock. A sleeping or stopped machine stops the workers too.

Unattended means paid model calls can run without observation. Per-run decision count, per-session timeout, and optional per-session budget are not a total-run spend cap. A mistaken decision may be acted upon without a human catching it, and end-to-end headless operation has known unverified boundaries. The default command's permission flags are guardrails, not a sandbox; policy depends partly on the loaded skill. Keep unattended disabled for consequential work unless its decision and cost risks are accepted. During initial runs, watch the dispatcher and read its decider logs. The detailed open limitations are in the repository's [known issues](../../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md).

## Reproduction handoff and replan signals

When an attester rejects a task as `PARTIAL` or `NOT-FIXED`, it may propose a failing test reproduction. The tracker stores valid proposals on the task so they survive lane return. At the next iteration, the runner writes the proposed file in the lane worktree and runs the supplied command before the executor starts. It keeps a reproduction only when the command exits nonzero because a test failed; pass, timeout, missing test, infrastructure failure, or silent nonzero exit is rejected. A verified reproduction becomes an iteration check, and after passing on a lane that merges it is added to that and later wave merge checks. Edits are flagged for attester review; deletion fails the iteration.

This mechanism is useful evidence handoff, not safe command execution. The reproduction's `CMD` comes from a model and runs without operator approval in the lane environment. The tracker checks its form and relation to the named file, but does not independently approve or sandbox it. Disable with `repro_handoff: false` (or `--repro-handoff off`) when this trust is unacceptable. There are also known gaps: a merge check can pass without proving a test ran, and reproductions are not transferred when a task is replaced. See [known issues](../../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md).

The `replan_after` signal (default 2, zero disables it) counts consecutive rejecting attestations for a task across lanes since its last `FIXED`. It gives the executor and attester earlier findings and, at threshold, asks the orchestrator to group them into a shared behavioral rule via `operator_note`. The tracker identifies a streak; it cannot determine whether separate findings share a cause. Replan is a prompt to diagnose systemic behavior rather than repeatedly patching instances, not an automatic proof of a common root cause.

## Isolation limits and operational precautions

Executors work in separate Git worktrees and have a pre-push hook plus command-level push restrictions, but they otherwise have a full shell. “Stay inside the worktree” is not an enforced security boundary. Remote observation and attributable holds improve recovery; they do not prove that a full-shell executor never published. Review and gate lanes are configured read-only through provider controls and, for some providers/platforms, OS sandboxing. Those controls vary: some measured configurations allowed shell writes through. Do not treat lane separation as hostile-code containment.

Other practical risks include machine shutdown interrupting dispatch, unresolved/uncertain remote observations, unobserved spend, and checks that establish execution but not behavioral correctness. Passing checks only prove what they actually assert; review remains necessary. For verification design and test coverage boundaries, see [Test strategy](../testing/test-strategy.md).

## Focused implementation and test references

The orchestration responsibilities are split among `server/orchestration.mjs` (review streaks, replan and action classification), `bin/dispatch.mjs` (mechanical unattended worker lifecycle), and `bin/decider.mjs` (one-decision prompt and process handling). Recovery and behavior are covered by `test/repro-handoff.mjs`, `test/orchestration.mjs`, `test/ready-time.mjs`, `test/dispatch.mjs`, and `test/reliability.mjs`; these contract tests use fixtures/fakes and do not establish that every paid headless model workflow is safe or effective in production.
