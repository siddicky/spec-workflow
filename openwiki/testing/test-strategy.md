---
type: testing architecture
title: Test architecture and contribution validation
description: Maps review-tracker and Orca contract tests to runtime boundaries, invariants, supported execution, and safe contribution practices. Use it to choose focused suites and validate changes across skills, server modules, runners, and the Orca panel.
tags: [testing, contracts, review-tracker, Orca, contributions]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T19:59:27.810Z
sources:
  - id: openwiki-source-4f2678f93d3fd3835f9f2909
    resource: repo://.github/workflows/test.yml
  - id: openwiki-source-70991026f1538e8215a8789e
    resource: repo://docs/development.md
  - id: openwiki-source-385e8348f9dc91e4d21d43b4
    resource: repo://orca-plugin/README.md
  - id: openwiki-source-6912e61a0496e3a23edeb34d
    resource: repo://orca-plugin/test/read-state.test.mjs
  - id: openwiki-source-f8f7485c982d16fb1dbda63a
    resource: repo://orca-plugin/test/worker.test.mjs
  - id: openwiki-source-34ac943a7aba6fc3b02d4ed6
    resource: repo://plugins/spec-workflow/review-tracker/server/jev-integrity.mjs
  - id: openwiki-source-50ac41f667583ca51d396b05
    resource: repo://plugins/spec-workflow/review-tracker/test/impl-seq.mjs
  - id: openwiki-source-60e77c0d9d8d73203399d033
    resource: repo://plugins/spec-workflow/review-tracker/test/rt-shard.zsh
  - id: openwiki-source-e08c4e0ab178189ce06000b3
    resource: repo://plugins/spec-workflow/review-tracker/test/run-all.sh
  - id: openwiki-source-bd28943f63536f1f6ffc42cf
    resource: repo://plugins/spec-workflow/review-tracker/test/test-gate-model.sh
generated: { by: "openwiki/0.9.0", at: "2026-11-22T19:59:27.810Z" }
---

# Test architecture and contribution validation

Tests here are executable contracts around deterministic boundaries, not merely unit coverage. The review-tracker server owns routing, state transitions, merge and gate decisions; runners execute those decisions against git worktrees. Orca is a separate, read-only presentation and action-request boundary. The main safety rule is to keep lifecycle decisions in code and test them without model calls. For the broader component model, see [Review Tracker](../architecture/review-tracker.md), [Orca panel](../integrations/orca-panel.md), [Safety and recovery](../operations/safety-and-recovery.md), and [Build waves and gates](../workflows/build-waves-and-gates.md).

## Runtime boundaries and test flow

```mermaid
flowchart TD
  Skill["Skills describe supported workflow"] --> Server["Review-tracker MCP server validates and owns decisions"]
  Server --> Runner["Deterministic lane and wave runners execute work"]
  Runner --> Checks["Contract suites assert state, receipts, gates, and failures"]
  Tracker["Tracker files"] --> Orca["Orca worker reads and derives presentation"]
  Orca --> Panel["Panel renders status and requests actions"]
  OrcaTests["Orca node tests use fixtures and mocked host"] --> Orca
```
This diagram separates the server-and-runner contract path from Orca's tracker-reading presentation path.

The review-tracker test runner, `plugins/spec-workflow/review-tracker/test/run-all.sh`, enumerates named shards and dispatches them concurrently through `rt-shard.zsh`. Each shard runs with a private temporary root and session, preventing tests from sharing filesystem state or process groups. The aggregator validates not just process exit status but also a result written for the current invocation and a nonempty passing test summary; this catches missing or stale shard output. `RT_JOBS`, `RT_ONLY`, `RT_LOGS`, and `RT_KEEP` control concurrency, selection, logs, and retention of failed roots. The CI workflow sets `RT_JOBS=8` and preserves logs as an artifact on failure.

```mermaid
sequenceDiagram
  participant CI as GitHub Actions
  participant All as run-all.sh
  participant Shard as rt-shard.zsh
  participant Suite as Contract suite
  CI->>All: Run all shards
  All->>Shard: Dispatch shard with private root
  Shard->>Suite: Execute selected test file and sections
  Suite-->>Shard: Assertions and exit status
  Shard-->>All: Log, status, duration, run id
  All-->>CI: Validate current result and summarize
```
The sequence shows how isolated shard results are accepted or rejected by the aggregator.

## Contract suites by responsibility

Use the narrowest suite that protects the changed behavior, then run the complete suite before merging:

| Boundary or invariant | Focused contracts |
|---|---|
| Server tool contracts, plan review, build implementation and gate behavior | `test-v13.sh` through `test-v19.sh`, `test-close-run.sh`, `test-gate-model.sh`, and `test-impl.sh` |
| State and recovery under injected failures, retries, historical data and policy boundaries | `test-reliability.sh`, `test-executor-recovery.sh`, `test-red-removed.sh` |
| Real runner behavior against temporary git repositories and fake executors | `test-runners.sh`, `test-workspace.sh`; these exercise lane iteration, wave merge, multi-repository attribution and checks without paid model calls |
| Lifecycle invariants across generated sequences | `test-impl-seq.sh` checks calls driven by `impl_status.next[0]`; `test-gate-model.sh` checks generated plan-review sequences |
| Finding-to-test integrity and vacuous checks | `test-repro-handoff.sh`, `test-jev-integrity.sh`, `test-test-edit-fallback.sh`, `test-vacuous-checks.sh` |
| Pure orchestration and reporting calculations | `test-orchestration.sh`, `test-ready-time.sh`, `test-ref-diffs.sh`, `test-env-dedupe.sh`, `test-integration-wiring.sh` |
| Dispatcher, launcher, companion, and state directory behavior | `test-dispatch.sh`, `launcher.sh`, `companions.sh`, `state-dir.sh`, `run-all-selftest.sh` |

The sequence suites encode important invariants that ordinary example tests can miss: notably that `impl_status.next` always identifies a server-accepted call. Contract coverage also protects the no-push boundary: do not add `git push` or `gh` to build implementation or runners. For details of test-edit decisions, `jev-integrity.mjs` parses changed test hunks and asks typed questions about weakened or disabled assertions; the resulting flags are annotations for attestation, not failed iterations. Keep the decision policy in code, and do not treat a TypeSafe/API error as a negative judgment.

## Orca contracts

Orca has an independent suite, run with `node --test orca-plugin/test`. `read-state.test.mjs` creates real tracker/spec fixtures in a temporary directory and checks parsing and stage derivation, including status, residue, gate, and workspace scoping. `worker.test.mjs` activates the worker against a mocked Orca host and checks board reads, action refusals/dispatch, status updates, change notifications, and pure helper logic. These contracts reflect the architectural boundary: the worker reads tracker files and does not call the MCP server or write tracker state. Keep UI-stage derivation tested separately from server lifecycle decisions.

## Supported execution and platform assumptions

From the repository root, run the review-tracker suite with:

```sh
zsh plugins/spec-workflow/review-tracker/test/run-all.sh
```

Run one suite directly, for example:

```sh
zsh plugins/spec-workflow/review-tracker/test/test-workspace.sh
node --test orca-plugin/test
```

CI runs on `macos-15`, with Node 22, `uv`, `jq`, `zsh`, and git. macOS is the supported baseline: suites rely on `/private/tmp`, BSD tools, and, in companion tests, `sandbox-exec`. Some suites may run on Linux after installing `zsh` and `jq`, but path and platform differences cause known failures even on `main`; compare the same focused test on `main` before diagnosing a Linux-only failure as a regression. Two `test-impl.sh` acceptance checks require `uv` on the login `PATH`. No suite makes a paid model call; calibration via `jev-calibrate.mjs` is a separate live TypeSafe operation requiring credentials and must not be mistaken for routine contract testing.

## Safe change checklist

- When workflow behavior changes, update the server or deterministic runner and add a contract test; skill prose alone must not become the enforcement mechanism.
- If a skill depends on new server behavior, adjust its `min_server_version` and bump `SERVER_VERSION` in `server/review-tracker.mjs`; the server refuses skills that require a newer version.
- Suites that start a server copy server files into temporary roots. Add any new server module to the relevant suite's `cp` setup or tests may silently exercise an incomplete server.
- Preserve the no-push restriction in implementation and runner code and its tests.
- For runner changes, favor tests against real temporary git repositories with a fake executor, so git/worktree mechanics remain real while model execution stays deterministic.
- For Orca changes, retain the read-only state boundary and cover both derived state and host interactions with fixtures/mocks.
- Run the focused contract, then `zsh plugins/spec-workflow/review-tracker/test/run-all.sh`; run `node --test orca-plugin/test` when changing Orca. Inspect shard logs on failure and use `RT_KEEP=1` to preserve a failing temporary root for diagnosis.
- Record release notes in `plugins/spec-workflow/README.md` when appropriate, and document known gaps in `review-tracker/KNOWN-ISSUES.md` with the required fix.
