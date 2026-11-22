---
type: integration guide
title: Experiment capture and local deployment evidence
description: Explains opt-in, immutable review and implementation experiment archives, their recovery and export semantics, and how local OrbStack deployment receipts support review gates.
tags: [experiments, evidence, review-tracker, OrbStack, deployment]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T19:59:27.810Z
sources:
  - id: openwiki-source-e187f8ea46873133b4b7ee55
    resource: repo://plugins/spec-workflow/review-tracker/server/experiment.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-91e3f90267a9cca58c3c1245
    resource: repo://plugins/spec-workflow/review-tracker/test/experiment.mjs
  - id: openwiki-source-bc86c7a63b5a441fea61ce62
    resource: repo://plugins/spec-workflow/review-tracker/test/orbstack.mjs
  - id: openwiki-source-80e52fba71642617a44bcb2f
    resource: repo://plugins/spec-workflow/review-tracker/test/reliability.mjs
  - id: openwiki-source-c7a27efc320613f65508a5f9
    resource: repo://plugins/spec-workflow/review-tracker/test/test-experiment.sh
  - id: openwiki-source-bbf28badd47b72d48358dbb6
    resource: repo://plugins/spec-workflow/review-tracker/test/test-reliability.sh
generated: { by: "openwiki/0.9.0", at: "2026-11-22T19:59:27.810Z" }
---

# Experiment capture and local deployment evidence

Experiment capture and deployment evidence are separate opt-in capabilities of the review tracker. Experiment capture preserves the context and artifacts needed to analyze a workflow later; it does not choose an arm, alter review policy, or grade quality. OrbStack receipts instead provide reproducible, targeted evidence about a running local deployment and can satisfy runtime-evidence requirements in review and implementation gates. For the tracker’s broader state and gate model, see [Review Tracker](../architecture/review-tracker.md); for state-directory conventions, see [Install and State](../operations/install-and-state.md).

## Experiment enrollment and lifecycle

A protocol manifest is supplied explicitly to `create_run` or `create_impl_run` as `experiment_manifest`. The CLI helper `node plugins/spec-workflow/review-tracker/bin/experiment.mjs init <protocol.json>` validates and enrolls a protocol, generating an episode UUID when absent and writing a new manifest without replacement. Required fields include schema version 1, safe `study_id`, `episode_id`, `task_id`, and `arm` identifiers, hypothesis, primary metric, evaluation protocol, assignment method, and a workflow object. Enrollment writes a frozen copy to the experiment archive. Reusing an episode with changed contents fails rather than relabeling it. An implementation resume retains its enrollment if the flag is omitted, and rejects changing enrollment; prospective enrollment cannot be added to an already-open run. Gate review runs inherit the implementation run’s enrollment.

The caller/orchestrator decides which workflow arm to execute. A manifest records intent; it does not enforce arbitrary workflow settings, prove randomization, or establish evaluator blindness. Keep held-out cases and assignment rosters away from lane prompts and evaluator packets as appropriate, and record actual deviations as observations. Use one episode for recovery of the same assigned task and arm; use a separate episode for another arm or independent repeat.

```mermaid
sequenceDiagram
    participant Op as Operator
    participant CLI as Experiment CLI
    participant Tracker as Review Tracker
    participant Archive as Episode Archive
    Op->>CLI: init protocol
    CLI->>Archive: freeze manifest
    Op->>Tracker: create run with manifest path
    Tracker->>Archive: capture initial state
    Tracker->>Archive: append snapshots and blobs
    Op->>Tracker: record observations
    Tracker->>Archive: append observation records
    Op->>CLI: export archive
    CLI->>Archive: read frozen records
    CLI-->>Op: dataset with histories and diagnostics
```

This sequence shows enrollment, append-only capture and export through the tracker and episode archive.

The default state root is `${REVIEW_TRACKER_STATE_DIR:-${XDG_STATE_HOME:-~/.local/state}/review-tracker}`; use the same override for launcher and helper. Episode data lives under `experiments/<study_id>/<episode_id>/`, independently of the live `runs-index.json`. The archive contains a manifest, per-run revision snapshots, SHA-256 blobs, and observation records. Each successful tracker mutation queues a snapshot in the tracker state, then capture drains it to the archive. Snapshots preserve run configuration and lifecycle state, findings and adjudications, checks, gates, overrides, dependencies, and completion reasons where available. Evidence traversal follows explicit artifact fields and known runner containers—not arbitrary path-looking values—and resolves relative references against the artifact that contains them. It captures referenced files by content hash, subject to limits (512 files, 25 MiB each, 100 MiB per snapshot, bounded traversal). Missing, oversized, invalid, and inaccessible items are diagnosed, not represented as captured. Closed implementation builds additionally archive binary diffs from original base to integration head, with commit identifiers; this is not a repository backup. Preserve base commits when later reconstruction or scoring needs them.

Archive records and blobs are published without replacing existing immutable content. Snapshots include tracker/runtime and source identity metadata. Export schema 2 reads the archive directly, preserving histories and latest run states, normalized dispatched calls, observations, and diagnostics; it does not depend on the live run index or original manifest file. Abandoned work that was never dispatched is not counted as a paid call, while interrupted executor attempts remain visible without fabricated results. Completed call metadata survives subsequent cleanup of source outputs. Missing or corrupt snapshots/blobs produce diagnostics rather than silently becoming valid evidence.

Provider usage is best-effort: companion output may include model, effort, provider-reported usage, and reported cost, but unavailable telemetry remains null. Codex usage is represented by completed-turn records; do not sum those as though cumulative or combine aggregate and per-model Claude counters. Subscription billing and unsupported providers may yield no cost/usage. Human labor and orchestration tokens are not automatically measured. Review/attester elapsed time includes assignment-to-recorded-return delay, while executor elapsed time uses child-process timestamps. These are different clocks; do not sum nested gate/build times into a total.

## Observations, evaluation, and interpretation

`record_experiment_observation` appends labeled `checkpoint`, `intervention`, `deviation`, `evaluation`, `delivery`, or `escaped_defect` observations from `operator`, `external`, or `harness` sources. Each record receives a UUID and recording time, can refer to a run, and can attach absolute evidence paths for capture. Recording works after run closure and never changes a gate or run outcome. Occurrence timestamps belong in the observation data when distinct from recording time. For pre-run or external records, `experiment.mjs observe <manifest.json> <observation.json>` accepts a JSON record without `run_id`. Spec-flow can record stage checkpoints; direct stage invocations may require earlier interview/checkpoint history to be attached separately.

Export with `node plugins/spec-workflow/review-tracker/bin/experiment.mjs export /absolute/path/episode.experiment.json`; it can also accept an archive directory, which is useful after the source manifest is removed. Redirect stdout to a dataset file for analysis. For meaningful comparisons, preassign arms, retain aborts and restarts, match task/base and budget, and evaluate all arms using the same independent protocol. Verified delivery and independently measured important defects are more informative outcomes than completion, adopted findings, passing checks, or absence of defect reports. Missing evaluations remain unknown; no escaped-defect observation is not evidence of zero defects. Usage, timing, policy departures, and recovery/capture failures should be reported alongside outcomes. Study tooling can assign, blind and analyze episodes, but descriptive output is not an efficacy claim or an automatic policy change.

## Degraded capture and repair

Capture runs after the tracker mutation is committed. If archive writing fails, the mutation is not undone: the successful tool response can report `capture.status: degraded`, and the pending snapshot remains in persisted tracker state across restart. Call `retry_experiment_capture {run_id}` to drain pending work; do not replay the successful mutation. Retry is safe and works on closed runs. Capture failures are retained as observations, and the repaired snapshot corresponds to the queued mutation revision. The implementation’s `next_action` hint surfaces the retry call when capture is degraded. This distinction is important: the run may have advanced while its evidence archive has not yet caught up.

Raw archived prompts, code, logs, and CLI output may contain private data. Inspect evidence before sharing, and account for the additional local disk and I/O cost. Snapshot exclusions and limits mean archive completeness is explicitly bounded, not guaranteed for every file in a repository.

## OrbStack deployment receipts

When a run has an OrbStack evidence contract (`runtime`), the tracker exposes `start_deployment`, `get_deployment_status`, `run_claim_check`, and `stop_deployment`. A deployment snapshots the reviewed target’s tracked and non-ignored working files, hashes the copied bytes, and verifies the snapshot matches the review baseline and expected Git heads before starting. It resolves a Compose recipe from the snapshot or an inline recipe through Docker’s `orbstack` context. Deployments are isolated by run-owned project and deployment IDs. Validation constrains Compose resources to the snapshot/project: paths must remain inside it, host ports bind to loopback, bind mounts become read-only, and unsafe shared/external or privileged configuration is rejected. Readiness is bounded by timeouts, and diagnostic output is redacted for credential-like values.

A successful ready deployment can be checked against one healthy container for a service. `run_claim_check` runs structured argv (not a shell string) and creates a receipt containing the run/deployment, source fingerprint, recipe digest, image identities, claimed behavior, exact expected output line, observation, outcome, and timestamp. A check is verified only when it exits successfully and stdout contains the exact expected line; skipped/no-tests results and failures are blocked, and an explicit `contradicted` verdict records counterevidence. Raw command output is not persisted in the receipt. Review gates can use verified receipts for existing behavior; implementation runtime checks can require receipts against declared claims/pins before merge or gate completion. Receipts are retained across review cycles when the evidence still matches its target/source. A receipt records a bounded test observation, not a general quality score.

Deployment lifecycle is persisted under `orbstack/<run_id>/<deployment_id>/`. Startup failures are recorded and trigger cleanup; failed cleanup is surfaced for retry. `stop_deployment` tears down run-owned Compose resources and drops the temporary source snapshot while retaining deployment metadata and receipts. It is safe to retry and status remains inspectable after stopping. Run closure also cleans up deployments. Active startup cannot be stopped concurrently unless startup cleanup owns that operation; retry cleanup after startup finishes. Live OrbStack tests require a running OrbStack context and local `nginx:latest`, unlike the hermetic experiment tests.

```mermaid
stateDiagram-v2
    [*] --> preparing
    preparing --> starting: snapshot and validate
    starting --> ready: Compose services healthy
    preparing --> blocked: snapshot or validation error
    starting --> blocked: startup error or timeout
    blocked --> stopped: cleanup
    ready --> stopped: stop or run cleanup
    stopped --> [*]
```

This lifecycle shows the deployment states persisted by the OrbStack store and the cleanup paths.

## Focused verification

`plugins/spec-workflow/review-tracker/test/test-experiment.sh` exercises manifest validation and immutability, initial and implementation/gate inheritance, snapshot histories, provider telemetry, observations, export after source deletion, and the absence of capture for ordinary runs. `test/test-reliability.sh` checks that an injected archive-write failure preserves a successful assignment and repairs after restart without replay, and verifies explicit evidence traversal and corruption diagnostics. Run the relevant tracker suites for broader orchestration behavior.

`test/orbstack.mjs` is a live integration test, not a default hermetic unit test: it exercises snapshot matching, Compose isolation and validation, readiness/cleanup, exact-output checks, redaction, receipt use by review and implementation gates, and retryable stop behavior. Use it only with the documented local OrbStack prerequisites. For gate semantics and broader tracker integration, consult [Review Tracker](../architecture/review-tracker.md).
