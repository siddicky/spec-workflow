---
type: contributor guide
title: Wiki quickstart and system map
description: Route a contribution to the workflow, tracker, integration, operations, or testing documentation that explains it. Summarizes the repository's primary evidence sources and the supported validation entrypoint.
tags: [quickstart, contributor-guide, navigation, testing]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T19:59:27.810Z
sources:
  - id: openwiki-source-70991026f1538e8215a8789e
    resource: repo://docs/development.md
  - id: openwiki-source-1453aa758a930efe85c45f2d
    resource: repo://docs/getting-started.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
generated: { by: "openwiki/0.9.0", at: "2026-11-22T19:59:27.810Z" }
---

# Wiki quickstart and system map

This repository implements a spec-first Claude Code workflow: an idea is clarified into an approved spec, reviewed as a plan, then implemented in parallel task worktrees and merged through gates. The workflow ends at a local integration branch; contributors review and merge it themselves. The skill layer guides model-driven stages, while the review-tracker and its runners enforce routing, state transitions, checks, and merge/gate decisions deterministically. Start with the domain page below, then follow its source links to verify behavior before changing it.

## Choose a route

| Your task | Start here |
|---|---|
| Understand the whole spec-to-build journey, stage approvals, or recovery handoffs | [End-to-end spec lifecycle](workflows/spec-lifecycle.md) |
| Change task routing, dependencies, worktrees, executor/attester iteration, merge verification, or gates | [Build waves, lanes, and gates](workflows/build-waves-and-gates.md) |
| Change how the Claude Code plugin's skills divide work from deterministic enforcement | [Plugin workflow architecture](architecture/plugin-workflow.md) |
| Change tracker tools, run boundaries, persistence, locks, or server/runner responsibilities | [Review-tracker architecture and state](architecture/review-tracker.md) |
| Change spec or plan structure, pins, scope, or executable checks | [Specs, plans, pins, and checks](concepts/spec-and-plan-format.md) |
| Work on experiment capture or local deployment evidence | [Experiment capture and local deployment evidence](integrations/experiments-and-deployment-evidence.md) |
| Change lane CLI companions, runner receipts, environment evidence, or push prevention | [Model companions and deterministic runners](integrations/lane-companions-and-runners.md) |
| Work on the separate Orca pipeline panel | [Orca pipeline panel integration](integrations/orca-panel.md) |
| Install, configure, diagnose runtime discovery, or locate persistent state | [Installation, configuration, and persistent state](operations/install-and-state.md) |
| Handle pauses, holds, retries, reproduction handoffs, or other operational failures | [Safety, failure handling, and recovery](operations/safety-and-recovery.md) |
| Add or revise tests, or select validation for a change | [Test architecture and contribution validation](testing/test-strategy.md) |

## Evidence and validation

Use repository sources as the authority, not this routing page. The root [README](../README.md) summarizes user-visible workflow and safety boundaries; [Getting started](../docs/getting-started.md) describes installation, requirements, operation, and state; [Development](../docs/development.md) maps the repository, test suites, conventions, and platform assumptions. For implementation details, follow those docs into `plugins/spec-workflow/skills/`, `plugins/spec-workflow/review-tracker/server/`, `plugins/spec-workflow/review-tracker/bin/`, and their contract suites under `plugins/spec-workflow/review-tracker/test/`. These are complementary evidence sources: skills express stage guidance, server code owns tracker decisions, runners perform deterministic execution, and tests exercise the boundaries and invariants.

The supported full validation entrypoint is:

```sh
zsh plugins/spec-workflow/review-tracker/test/run-all.sh
```

It runs the contract suites in parallel shards. For a focused change, run the relevant suite directly (for example `zsh plugins/spec-workflow/review-tracker/test/test-workspace.sh`) and consult the development guide's suite map. Tests require no paid model calls. The suites target macOS; Linux runs can have known path/platform failures, so compare against `main` before interpreting such failures as regressions. Changes to deterministic lifecycle rules belong in the server or runner with contract tests, rather than in skill prose alone.

## System at a glance

```mermaid
flowchart LR
    Idea["Idea or problem"] --> Interview["Interview skill"]
    Interview --> Spec["Approved spec"]
    Spec --> Plan["Plan review and approval"]
    Plan --> Tracker["Review-tracker routes tasks"]
    Tracker --> Runners["Lane and merge runners"]
    Runners --> Gates["Wave gates"]
    Gates --> Branch["Local integration branch"]
```

This is the high-level contributor route from intake through the local result; detailed stage mechanics and enforced boundaries are documented in the linked workflow and architecture pages.

Validation claims to checkout platforms: suites are designed for macOS, and Linux may expose path/platform differences.
