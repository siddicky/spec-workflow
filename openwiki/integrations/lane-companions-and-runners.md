---
type: integration model
title: Model companions and deterministic runners
description: Explains how tracker-issued lane commands invoke model CLIs, preserve worktree and execution receipts, and apply evidence-based checks through lane and wave runners. Covers non-vacuous test acceptance, environment and failure baselines, merge gates, and push prevention.
tags: [review-tracker, lanes, companions, test-runners, verification, safety]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T19:59:27.810Z
sources:
  - id: openwiki-source-0e11e55bb7db61651accf866
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-delta.mjs
  - id: openwiki-source-42f793cd665ef55d39602bce
    resource: repo://plugins/spec-workflow/review-tracker/bin/lane-iter.mjs
  - id: openwiki-source-493013bb844a0353f5b9c092
    resource: repo://plugins/spec-workflow/review-tracker/bin/wave-merge.mjs
  - id: openwiki-source-4952668feefb158bbd8a44e0
    resource: repo://plugins/spec-workflow/review-tracker/hooks/no-push/pre-push
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-80e52fba71642617a44bcb2f
    resource: repo://plugins/spec-workflow/review-tracker/test/reliability.mjs
  - id: openwiki-source-aa718eb330cd73cbfdc7afa5
    resource: repo://plugins/spec-workflow/review-tracker/test/vacuous-checks.mjs
generated: { by: "openwiki/0.9.0", at: "2026-11-22T19:59:27.810Z" }
---

# Model companions and deterministic runners

Review-tracker separates model-driven implementation from deterministic orchestration. A companion translates a prompt and bounded options into a vendor CLI invocation; `lane-iter.mjs` owns the worktree, process lifecycle, commit, checks, and result record. `wave-merge.mjs` subsequently integrates completed lane branches and checks the merged head. Model output does not itself constitute a passing check or merge verdict. For tracker state and the broader wave lifecycle, see [Review Tracker](../architecture/review-tracker.md) and [Build waves and gates](../workflows/build-waves-and-gates.md).

## Command and execution path

```mermaid
sequenceDiagram
    participant Tracker as Tracker
    participant Runner as lane-iter
    participant Companion as Model companion
    participant CLI as Vendor CLI
    participant Git as Worktree and git
    participant Checks as Deterministic checks
    Tracker->>Runner: prompt, executor, checks, timeouts
    Runner->>Git: prepare lane worktree and base
    Runner->>Runner: setup and optional baseline checks
    Runner->>Companion: prompt and lane options
    Companion->>CLI: headless task invocation
    CLI-->>Companion: output and exit status
    Companion-->>Runner: final output and status
    Runner->>Git: commit worktree changes
    Runner->>Checks: run checks on resulting revision
    Checks-->>Runner: logs, execution and environment receipts
    Runner-->>Tracker: result.json
```

The tracker resolves a vendored companion under `companions/<lane>/<version>/scripts/` (the newest version directory is selected); `REVIEW_TRACKER_COMPANION_ROOT` allows an alternate root. The dispatch layer generates a ready-to-run command and prompt. If no companion exists, tracker paths explicitly report that condition or use their documented raw-CLI fallback; executor execution may instead be overridden with `SPEC_RALPH_EXECUTOR_CMD`. Executor companions are Claude and Codex in this runner path. Effort and model options are passed through, and Claude may receive an advisor model. Companion-supported effort values are vendor-specific, not a universal enum.

`lane-iter.mjs` prepares and validates a dedicated Git worktree and branch, runs optional setup commands, and can run the plan checks against the starting revision. It appends baseline facts and verified reproduction checks to an effective prompt where applicable, then launches the companion with the worktree as cwd. The prompt content is passed as one argument. The companion is supervised by a separate process-group runner; after it exits, the supervisor stops a recorded surviving child before committing so an orphan cannot continue modifying the next iteration. Changes are committed with a deterministic `spec-ralph` identity, excluding generated caches. `result.json` records the revision SHAs, executor timing/status, setup, checks, and derived facts.

## Check receipts and what counts as evidence

`check-delta.mjs` is shared by lane and wave runners so check classification and failure comparison do not diverge. A check row records the command result and log alongside check kind, acceptance status/reason, execution counts when recognized, revision, cwd, environment receipt, behavior label, and expected acceptance IDs. Behavioral and regression checks must demonstrably execute tests: adapters recognize common runner summaries and JSON formats. Exit zero is insufficient if no tests ran, a test file/script/runner is missing, or the command timed out or encountered infrastructure failure. An unrecognized behavioral-test summary leaves execution unknown and does not make the check acceptable. Explicit static assertions and valid manual evidence have different contracts; manual evidence must be nonempty and tied to the checked revision.

For a `[new]` behavioral/regression check, the lane runner also examines named test paths. Missing paths at baseline mark a passing result as vacuous rather than “already passing”; after execution, a missing named path makes an otherwise green check non-running and invalid. Plan `## Test paths` globs extend path recognition. The matcher avoids treating program tokens, inspection commands, globs, variables, and unresolvable external directories as proof that a test ran. This protects against runners that silently skip a not-yet-created test. The focused `test/vacuous-checks.mjs` exercises those cases, including package selectors and directory prefixes.

The environment receipt fingerprints dependency manifests and lockfiles (including tracked nested project manifests and installed npm lock receipts), relevant executable identities and versions, PATH, and setup commands. It is attached to check results and can qualify baseline comparisons. Failure signatures normalize volatile details, deduplicate and sort failure-looking lines, and preserve multiplicity in comparisons. When no failure-looking lines exist, the trailing log lines stand in. Delta checks accept a failing run only when it has no new signature beyond its baseline; timeouts, incomplete/truncated evidence, infrastructure failure, incomplete dependency traversal, or a changed environment fingerprint make the delta inconclusive rather than exonerating the change. A base failure therefore is not silently treated as newly introduced, but incomplete evidence never earns a delta pass.

`wave-merge.mjs` operates deterministically on a clean integration worktree, merging lane branches in manifest order. Already-merged branches are recorded; conflicts are aborted and recorded while later branches continue. It may first run verification baselines on the unmerged base, then reruns setup on the merged tree before checks. Setup failure prevents verification and restores the integration worktree to the pre-merge revision. Verification, merge, and lane-local checks run against the merged head, and `all_checks_passed` is derived from their accepted rows. Workspace manifests extend this across repositories, with repo-qualified commands and workspace environment. Verification failures can be attributed to changed repositories by comparison with the baseline and, when needed, reruns with one repository reverted; uncertain or partial evidence is labeled inconclusive. The resulting structured `result.json` is consumed by tracker recording/gate logic, not replaced by a model's assertion that tests passed.

## Safety boundaries and operations

Push prevention is layered. The pre-push hook at `hooks/no-push/pre-push` always exits unsuccessfully. The runner injects that hook using Git's `core.hooksPath` environment configuration; Codex also receives the hook configuration in its filtered shell environment. Claude executor commands additionally deny `git push`, `gh pr`, `gh repo`, and `--no-verify` through the CLI tool restrictions. The deterministic merge runner itself does local merges with verification bypassed for its controlled merge commits, and never performs a remote push. These controls prevent model-driven publication; they are not a substitute for keeping credentials and host-level safeguards appropriately scoped. See [Safety and recovery](../operations/safety-and-recovery.md).

Timeouts and lifecycle records are operationally significant. Lane executor default timeout is 1800 seconds, check timeout 600 seconds, and setup timeout 900 seconds; wave checks default to 600 seconds and setup to 900 seconds. Child groups receive TERM then KILL after a grace period. A timeout or signal is distinct from a normal failing test, and the runner writes an error result for infrastructure failures. Per-output-directory pidfiles prevent concurrent runs; a live holder returns exit 75. Runner exit zero means the deterministic run completed, not that its checks passed—the verdict is in `result.json`. A stale process record is checked against process start time to avoid PID reuse.

Focused coverage includes `test/vacuous-checks.mjs` for absent tests and vacuous green results, `test/reliability.mjs` for runner adapters and baseline evidence, `test/executor-recovery.mjs` for companion/supervisor timeout recovery, and dispatch/integration tests for command wiring and missing-companion behavior. These tests exercise the boundaries where a green exit, dead child, stale baseline, or unavailable companion could otherwise be mistaken for successful verified work.
