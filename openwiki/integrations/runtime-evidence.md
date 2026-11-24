---
type: integration
title: OrbStack Deployments and Runtime Evidence
description: How review and build runs deploy isolated source snapshots, issue claim receipts, and use runtime evidence or user rulings to settle findings.
tags: [orbstack, runtime-evidence, compose, review, builds]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T23:14:15.676Z
sources:
  - id: openwiki-source-0e11e55bb7db61651accf866
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-delta.mjs
  - id: openwiki-source-a2344b5bfe40624b6b651164
    resource: repo://plugins/spec-workflow/review-tracker/README.md
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-bc86c7a63b5a441fea61ce62
    resource: repo://plugins/spec-workflow/review-tracker/test/orbstack.mjs
  - id: openwiki-source-bd4901b49f86573fdee11240
    resource: repo://plugins/spec-workflow/review-tracker/test/test-pr-stage.sh
  - id: openwiki-source-d3c36b70425fff310251f25a
    resource: repo://plugins/spec-workflow/skills/spec-deep-dive/SKILL.md
  - id: openwiki-source-23d65fa44eb076b792ff6ab9
    resource: repo://plugins/spec-workflow/skills/spec-pr-review/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-22T23:14:15.676Z" }
---

# OrbStack Deployments and Runtime Evidence

OrbStack evidence connects an observable claim to a disposable deployment of the exact source under review or build. The tracker, not a reviewer’s assertion of success, owns the receipt and decides whether it is usable. The deployment tools are exposed both by the review tracker and by the bundled OrbStack MCP; both use the implementation in `plugins/spec-workflow/review-tracker/server/orbstack.mjs` and target resolution in `server/review-tracker.mjs`.

Start OrbStack with its Docker context available as `orbstack`. The spec workflow enables this contract for new runs; direct `create_run` or `create_impl_run` callers opt in with `runtime: {}`. Runs created without it keep their original contract. For a build, runtime configuration cannot be changed on resume, and a legacy build cannot be converted into an OrbStack run on resume (`server/impl.mjs`). See [Plan Review](../workflows/plan-review.md) and [Build Waves](../workflows/build-waves.md) for the surrounding gates.

```mermaid
flowchart TD
  A["Review baseline or build worktree"] --> B["Snapshot and fingerprint"]
  B --> C["Validate and start isolated Compose project"]
  C --> D["Execute claim assertion"]
  D --> E["Persist receipt or blocked outcome"]
  E --> F["Tracker validates claim, target and source"]
  F --> G["Review disposition or build gate"]
  H["Quoted user ruling on untestable rejection"] --> G
  C --> I["Stop project and remove snapshot"]
```

*Evidence flow: `orbstack.mjs` captures and checks the deployment; `review-tracker.mjs` and `impl.mjs` enforce the applicable review and build rules.*

## Snapshot and deployment

`start_deployment` resolves a review baseline, a build lane when `lane_id` is supplied, or the current merged wave otherwise. For a running lane, the current iteration must already have written a result with its head SHA. A wave review targets the current merged build and refuses a mismatched gated head (`server/impl.mjs`, `server/review-tracker.mjs`).

`server/orbstack.mjs` copies tracked and non-ignored untracked Git files, including working changes, but excludes Git metadata and tracker output. It hashes paths, executable modes and file bytes, plus records each repository HEAD; workspaces can contain several repositories. It refuses escaping symlinks or parents, unsupported files and submodules not supplied as explicit workspace repositories. It fingerprints again after copying to detect concurrent changes. A review baseline must remain unchanged, and build worktree HEADs must match tracker results; neither a commit SHA alone nor an old receipt establishes freshness.

Choose a snapshot-relative `compose_file`, an inline `recipe`, or let the tool discover a root Compose file. Supplying both is refused. Docker Compose resolves the model with an empty env file, then `server/orbstack.mjs` validates and rewrites it before `up --build --wait`. It requires at least one service and a build or bind mount from the snapshot. Compose paths and their resolved parents must stay inside it; binds become read-only. Published ports are dynamically assigned on loopback, build image tags are removed, and named resources are project-owned. External resources, privileged or host-sharing options, devices, unsupported mounts and unsafe build options are refused. These checks constrain the deployment; use fixture data and test-only environment values rather than production secrets.

A project is named from a random deployment ID. If startup fails, the tool records the phase and attempts teardown; its error includes the deployment ID and any cleanup failure. Docker error text and optional logs receive best-effort redaction. This is not a substitute for avoiding secrets in the recipe.

## Claim checks and cleanup

Call `run_claim_check` with `run_id`, `deployment_id`, `claim`, `service`, an argv array, `observation`, and a single exact `expected` stdout line. Use `verdict: "verified"` for a positive claim and `"contradicted"` for a positive assertion that refutes it. Print the marker only after the targeted assertion passes. The tool refuses malformed arguments, a deployment that is not ready, or anything other than exactly one healthy container for the selected service. Timeouts must be 1–600 seconds.

In `server/orbstack.mjs`, exit zero is insufficient: the expected line must appear exactly on stdout and the shared test-output detector must not report that no tests ran. Failure, timeout, no-test output or a missing marker produces a `blocked` receipt, not evidence of either verdict. The persisted `E-…` receipt records the run, target, source fingerprint, recipe digest, live container image IDs, claim, command, observation, expected line and outcome; raw subprocess output is discarded. The receipt is an execution record, not proof that the chosen assertion actually tests the intended behavior: reviewers must inspect that connection.

`get_deployment_status` lists a run’s deployments and receipts, or reports a specific deployment and its service health. A named service can provide a bounded, redacted log tail only if it belongs to that live deployment. `stop_deployment` removes the Compose project, volumes, orphans and local images, then deletes the snapshot while retaining metadata and receipts. It is retryable, but refuses to interrupt a still-live startup; a failed teardown must be retried. Run closure attempts cleanup and reports failures as `runtime_cleanup` (`server/orbstack.mjs`, `server/review-tracker.mjs`, `server/impl.mjs`). Recover IDs with status after a restart.

## Review decisions and freshness

`server/review-tracker.mjs` accepts a receipt only for the same run, claim, required outcome, current target and current source fingerprint. Previously accepted review receipts may survive a cycle or plan revision even though the target key changes, provided the source fingerprint still matches. Pending or blocked runtime claims hold the review gate, except valid future-build obligations.

For an existing behavior, adoption needs verified evidence; rejecting as `ADJUDICATED-INVALID` or marking `STALE` needs contradicted evidence. Runtime attestations likewise require the appropriate receipt except `CANNOT-VERIFY`. A `FIXED` replay must use the original service and argv but a different expected observation, demonstrating that the original claim no longer holds. For a proposed future behavior, an adopted finding can instead name `runtime_obligation` as a pin in the current hash-locked plan; the build must demonstrate it. A wave gate cannot create this plan obligation.

Some disputes cannot be resolved by execution, such as ambiguous wording or a design objection. Ask the user and quote their ruling as `user_decision` on `ADJUDICATED-INVALID` or a `rejected` resolution in `reconcile_review`. This replaces a contradicted receipt only for that rejection, not for adoption, `STALE`, deferral or a later adjudication. The tracker exposes these exceptions as `escalated_rejections`; it does not turn the reviewer’s own judgment into a user ruling. Source citations can explain a hypothesis but do not replace execution evidence for current behavior. See `server/review-tracker.mjs` and the [tracker README](../../plugins/spec-workflow/review-tracker/README.md).

## PR-head reviews

The [PR review skill](../../plugins/spec-workflow/skills/spec-pr-review/SKILL.md) creates a detached worktree at the PR head and starts a `pr` review with `snapshot` set to that head SHA, `runtime: {}`, and `runtime_repo` pointing at the worktree. In `server/review-tracker.mjs`, `runtime_repo` selects the Git root for a non-workspace review baseline; the tracker fingerprints its working files at run creation, and `server/orbstack.mjs` refuses a later deployment if that baseline has changed. The SHA is the review revision, while the captured fingerprint also binds the actual working contents. The skill instructs operators not to write fixtures or `.env` files into the head worktree after creation, and to start a new run for a new head. See [PR Review](../workflows/pr-review.md).

For runtime PR reviews, the skill maps reports as `new` without a receipt, then checks runnable findings on the head and runs the PR test suites under the `pr-tests` claim. A defect shown by a check is `verified`; an assertion showing the opposite is `contradicted`; a blocked check is never a pass. At reconciliation, rejection requires contradicted evidence or a quoted operator ruling, and deferral requires verified evidence. Adoption requires verified evidence. Findings that cannot be run may remain unadjudicated and be reported as code reads, with the reason recorded on close; a held gate can coexist with closing the review. With `--no-deploy`, the skill omits runtime configuration and labels findings as not run. These are workflow instructions in `spec-pr-review/SKILL.md`, backed by the receipt and decision checks in `server/review-tracker.mjs`.

## Build verification

`server/impl.mjs` derives distinct runtime claims for acceptance criteria and their pins; non-AC check commands use `check-` plus a digest, and a task without such checks uses its task ID. On successful lane and merge recording, the tracker requires verified receipts for the relevant claims on that specific target and fingerprint. It selects the latest receipt per claim, so a later blocked check can make a previously verified claim missing. Gate recording rechecks freshness against the merged worktree; source changes require new evidence.

Configure `runtime.checks` as a mapping from claim IDs to `service`, `argv`, `expected`, `observation` and optional `timeout_sec`. For missing mapped claims, the server starts a deployment, runs the checks and stops it; unmapped or blocked claims still require manual checks before recording can succeed. Lane attestations receive the recorded runtime evidence, and merged evidence appears in the build report (`server/impl.mjs`).

## Investigation and focused tests

The [deep-dive skill](../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md) uses a runtime-enabled review to reproduce a reported symptom and probe the strongest counter-hypothesis, records observations and receipt IDs in the trace, and marks a blocked reproduction unverified rather than guessing. It stops the deployment after gathering evidence.

`plugins/spec-workflow/review-tracker/test/orbstack.mjs` is a live integration fixture, run with `node test/orbstack.mjs` from the tracker directory when OrbStack and local `nginx:latest` are available. It covers blocked and no-test checks, baseline changes, cleanup and retry, future pin obligations, receipts across review cycles, automatic and manual build claims, stale merged evidence, and multi-repository deployments. These are live Docker tests, not an offline guarantee that every project recipe is safe or suitable. `test/test-pr-stage.sh` exercises the PR skeleton and runtime decision refusals without starting a deployment, including `runtime_repo`, receipt-free new mapping, operator rejection and closing with an unadjudicated must-fix.
