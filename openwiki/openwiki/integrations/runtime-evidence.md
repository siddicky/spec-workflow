---
type: integration
title: OrbStack Deployments and Runtime Evidence
description: How the tracker issues OrbStack receipts for isolated source snapshots, validates evidence for review decisions, and enforces approved environments and fresh proof for builds.
tags: [orbstack, runtime-evidence, compose, review, builds]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-26T19:01:26.509Z
sources:
  - id: openwiki-source-607c188647b4306f671f3fa1
    resource: repo://architecture/tracker-runtime.md
  - id: openwiki-source-2ce721d3119927128e317e53
    resource: repo://INSTRUCTIONS.md
  - id: openwiki-source-595990d64d42e3f4deecd81a
    resource: repo://integrations/runtime-evidence.md
  - id: openwiki-source-42bd705a9b9cebf20bd08f09
    resource: repo://testing/test-suite.md
  - id: openwiki-source-f17da9a5643433c02b4074a4
    resource: repo://workflows/build-waves.md
  - id: openwiki-source-74eb800323d7c122be8ebc4f
    resource: repo://workflows/plan-review.md
  - id: openwiki-source-1a49732f2895824b382209c2
    resource: repo://workflows/pr-review.md
generated: { by: "openwiki/0.9.0", at: "2026-11-26T19:01:26.509Z" }
---

# OrbStack Deployments and Runtime Evidence

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/orbstack.mjs] file "../../plugins/spec-workflow/review-tracker/server/orbstack.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
OrbStack evidence connects an observable claim to a disposable deployment of the source under review or build. The tracker owns the receipt and decides whether it is usable. The review tracker and the bundled OrbStack MCP expose the same deployment tools, backed by [`orbstack.mjs`](../../plugins/spec-workflow/review-tracker/server/orbstack.mjs) and tracker target resolution.

Start OrbStack with its Docker context available as `orbstack`. Direct `create_run` callers opt in with `runtime: {}`; reviews started without runtime keep their original contract. New builds use the approved-environment contract below. Builds opened before tracker 1.26.0 resume under their saved rules: runtime configuration cannot be changed on resume, and a build opened without runtime cannot be converted on resume. See [Tracker Runtime and State](../architecture/tracker-runtime.md) for run ownership.

```mermaid
flowchart TD
  A["Review baseline or build worktree"] --> B["Snapshot and fingerprint"]
  B --> C["Validate and start isolated Compose project"]
  R["Approved build recipe"] --> C
  C --> D["Execute claim assertion"]
  D --> E["Persist receipt or blocked outcome"]
  E --> F["Tracker validates claim, target and source"]
  F --> G["Review disposition or build gate"]
  H["Quoted user ruling on untestable rejection"] --> G
  F --> J["At build completion, recheck latest merge evidence"]
  C --> I["Stop project and remove snapshot"]
```

*Shared receipt flow, with recipe binding for new-rules builds and their wave gates, and a separate proof check at build completion.*

## Snapshot and deployment

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/impl.mjs] file "../../plugins/spec-workflow/review-tracker/server/impl.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs] file "../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
`start_deployment` resolves a review baseline, a build lane when `lane_id` is supplied, or the current merged wave otherwise. A running lane's current iteration must already have written a result with its head SHA. A wave review targets the current merged build and refuses a mismatched gated head ([`impl.mjs`](../../plugins/spec-workflow/review-tracker/server/impl.mjs), [`review-tracker.mjs`](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs)).

`orbstack.mjs` copies tracked and non-ignored untracked Git files, including working changes, but excludes Git metadata and tracker output. It hashes paths, executable modes and file bytes and records each repository HEAD; a workspace can contain several repositories. It refuses escaping symlinks or parents, unsupported files, and submodules not supplied as explicit workspace repositories. It fingerprints again after copying to detect concurrent changes. A review baseline must remain unchanged, and build worktree HEADs must match tracker results. A commit SHA alone does not establish freshness.

For an ordinary runtime-enabled plan or PR review, choose a snapshot-relative `compose_file`, an inline `recipe`, or let the tool discover a root Compose file. Supplying both a file and a recipe is refused. For builds and wave gates subject to the new rules, use the approved recipe instead. In either case, Docker Compose resolves the model with an empty env file, and `orbstack.mjs` validates and rewrites it before `up --build --wait`. It requires at least one service and a build or bind mount from the snapshot. Compose paths and resolved parents must stay inside the snapshot; binds become read-only. Published ports are assigned dynamically on loopback, build image tags are removed, and named resources are project-owned. External resources, privileged or host-sharing options, devices, unsupported mounts and unsafe build options are refused.

A project is named from a random deployment ID. If startup fails, the tool records the phase and attempts teardown; its error includes the deployment ID and any cleanup failure. Docker errors and optional logs receive best-effort redaction. Use fixture data and test-only environment values rather than production secrets.

## Claim checks and cleanup

Call `run_claim_check` with `run_id`, `deployment_id`, `claim`, `service`, an argv array, `observation`, and a single exact `expected` stdout line. Use `verdict: "verified"` for an assertion that demonstrates the claim and `"contradicted"` for an assertion that refutes it. Print the marker only after the targeted assertion passes. Before execution, the tool refuses malformed arguments, a deployment that is not ready, or a service without exactly one healthy container; no receipt is issued in those cases. Timeouts must be 1–600 seconds.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs] file "../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
In `orbstack.mjs`, exit zero is insufficient: the expected line must appear exactly on stdout, and `nonRunReason` from [`check-delta.mjs`](../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs) must find no non-run signal in combined stdout and stderr. The detector covers output such as zero tests, missing test files, scripts, tasks, runners and entry files. It accounts for some mixed-package output and distinguishes collection or import errors from a non-run. It is a pattern-based guard, not proof of execution. Execution failure, timeout or output limit, a detected non-run, or a missing marker produces a `blocked` receipt, not either requested verdict.

This receipt rule is separate from the build failure-signature delta. `applyDelta` can classify a failing baselined build check as having no new failure signatures, subject to evidence and environment checks. OrbStack calls `nonRunReason`, not `applyDelta`, and never converts a nonzero claim-check exit into verified or contradicted evidence by comparing it with a baseline. `test/orbstack.mjs` exercises a marker accompanied by `no tests ran`; `test/test-runners.sh` covers non-run patterns, their exceptions, and build delta cases.

An `E-…` receipt records the run, target, source fingerprint, recipe digest, live container image IDs, claim, command, observation, expected line and outcome; raw subprocess output is discarded. It records execution, not whether the assertion actually tests the stated behavior. `orbstack.mjs` warns on finding receipts matching a one-sided `condition && echo` pattern: the check cannot show the changed state in a later replay. The PR skill directs operators to print the observed state in both outcomes and rewrite warned checks before citing them; the warning itself does not block the receipt.

`get_deployment_status` lists a run's deployments and receipts or reports a specific deployment and its service health. A named service can provide a bounded, redacted log tail only if it belongs to that live deployment. `stop_deployment` removes the Compose project, volumes, orphans and local images, then deletes the snapshot while retaining metadata and receipts. It is retryable but refuses to interrupt a still-live startup. Recover IDs with status after a restart and retry failed teardown. Run closure attempts cleanup and reports failures as `runtime_cleanup` (`orbstack.mjs`, `review-tracker.mjs`, `impl.mjs`).

## Review decisions and freshness

`review-tracker.mjs` accepts a receipt only for the same run, claim, required outcome, current target and current source fingerprint. Previously accepted review receipts may survive a cycle or plan revision even though the target key changes, provided the source fingerprint still matches. Pending or blocked runtime claims hold the review gate, except valid future-build obligations.

For an existing behavior, adoption needs verified evidence; rejecting as `ADJUDICATED-INVALID` or marking `STALE` needs contradicted evidence. Runtime attestations generally require the appropriate receipt except `CANNOT-VERIFY`. A PR-stage `CONFIRM` or `REFUTE` with no receipt ID is stored with grade `read`: it is not evidenced corroboration and does not enable adoption or rejection. A cited invalid or stale ID is refused, not downgraded. A `FIXED` replay must use the original service and argv but a different expected observation showing that the original claim no longer holds. A build wave gate also has a merge-backed route to `FIXED`, described below. For proposed future behavior, an adopted finding can instead name `runtime_obligation` as a pin in the current hash-locked plan; the build must demonstrate it. A wave gate cannot create this plan obligation. See [Plan Review](../workflows/plan-review.md).

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/README.md] file "../../plugins/spec-workflow/review-tracker/README.md" does not exist. Fix the href or restore the target, then delete this comment. -->
Some disputes cannot be resolved by execution, such as ambiguous wording or a design objection. Ask the user and quote their ruling as `user_decision` on `ADJUDICATED-INVALID` or a `rejected` resolution in `reconcile_review`. This replaces a contradicted receipt only for that rejection, not for adoption, `STALE`, deferral or a later adjudication. The tracker exposes these exceptions as `escalated_rejections`. It checks that the decision is nonempty and that the disposition permits it, but it cannot verify that the text actually quotes the user or that the claim is untestable. Source citations can explain a hypothesis but do not replace execution evidence for current behavior. See the [tracker README](../../plugins/spec-workflow/review-tracker/README.md).

## PR-head reviews

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-pr-review/SKILL.md] file "../../plugins/spec-workflow/skills/spec-pr-review/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../workflows/pr-review.md] file "../workflows/pr-review.md" does not exist. Fix the href or restore the target, then delete this comment. -->
The [PR review skill](../../plugins/spec-workflow/skills/spec-pr-review/SKILL.md) creates a detached worktree at the PR head and starts a `pr` review with `snapshot` set to the head SHA, `runtime: {}`, and `runtime_repo` pointing at the worktree. In `review-tracker.mjs`, `runtime_repo` selects the Git root for a non-workspace baseline. The tracker fingerprints its working files at run creation, and `orbstack.mjs` refuses a later deployment if that baseline has changed. The SHA is the review revision; the fingerprint also binds the actual working contents. The skill instructs operators not to write fixtures or `.env` files into the head worktree after creation, and to start a new run for a new head. See [PR Review](../workflows/pr-review.md).

For runtime PR reviews, the skill maps reports as `new` without a receipt, then checks runnable findings on the head and runs the PR test suites under `pr-tests`. It also directs a `pr-sql` sweep of changed raw SQL against a checked-in schema or migrations. Without a schema the sweep is blocked, and a failure needs its own finding-specific receipt. The sweep does not cover query-builder calls. A defect shown by a check is `verified`, an assertion showing the opposite is `contradicted`, and a blocked check is never a pass. At reconciliation, rejection requires contradicted evidence or a quoted user ruling; adoption and deferral require verified evidence. Findings that cannot be run may remain unadjudicated and be reported as code reads, with the reason recorded on close. A held gate can coexist with closing the review. With `--no-deploy`, the skill omits runtime configuration and labels findings as not run.

### Evidence levels and review wording

`orbstack.mjs` accepts an optional `level` on a claim check: `sql` means a database statement, `unit` a test run, and `app` a request through the deployed application's own interface. The server stores the supplied level, rejects unknown values, and leaves an omitted level unstated. It does not establish that the command reached the declared level or enforce review wording from it.

The PR skill requires the highest level actually exercised, with the asserted line, code reads and inferences distinguished in an evidence table. Use “reproduced” or claim a user-facing effect only with `app` evidence. For `sql` or `unit`, describe what the check showed and label the user-facing effect as inferred from code. A lane probe without a receipt is reported as not checked. A separate Codex draft check challenges sentences that exceed their evidence before the review is queued. These wording rules do not replace tracker receipt validation.

## Build-only proof requirements

### Approve the environment before starting

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs] file "../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
A new build saves `rules: 2`. Approve the repository's environment recipe with [`bin/approve-environment.mjs`](../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs) and get a passing `preflight_impl_run` before `create_impl_run`. `newRulesProblems` in `impl.mjs` owns the new-rules checks, including runtime coverage. A wave gate is a review run, but `startDeployment` in `impl.mjs` binds its deployments to the **parent build's approved recipe**; opening a gate does not give the reviewer a way to substitute a different environment. Ordinary PR and plan reviews do not inherit that build constraint.

### Cover every claim

The coverage checks in `impl.mjs` account for every acceptance criterion, each pin, each approved Verification command, and every plan step with no criterion. Acceptance criteria and pins are distinct claims; command-derived claims use `check-` plus a digest, and a fallback task claim uses the task ID. Each required claim needs an automatic check, a manual procedure, or an operator-given `unprovable` reason:

| Coverage | How proof is obtained |
| --- | --- |
| `runtime.checks` | Maps a claim ID to `service`, `argv`, `expected`, `observation` and optional `timeout_sec`. For missing mapped claims, the tracker starts a deployment, runs the checks and stops it. |
| `runtime.manual_checks` | Records the procedure, not a pass. Run the assertion on the applicable deployment and obtain a receipt with `run_claim_check`. A manual Verification item cannot take an automatic check. |
| `unprovable` | Records the operator's reason why the claim cannot be proved. It takes no check and is not a verified receipt. |

A blocked check does not satisfy a proof requirement. Successful lane and merge recording require verified receipts for the applicable claims on the specific target and source fingerprint. This is additional to host checks: a host pass does not cover a failure in the approved environment. See [Build Waves](../workflows/build-waves.md) for sequencing and [Recovery and Dispatch](../operations/recovery-and-dispatch.md) for recovery.

### Recheck at gate and completion

Gate recording rechecks freshness against the merged worktree. For a merge-backed `FIXED` attestation, `gateFindingCheck` in `review-tracker.mjs` uses the verified receipt recorded by the wave merge for that finding, when its claim and source match the gated head. Cite that merge receipt in the attestation rather than reusing an unrelated receipt or rerunning the original finding check solely to obtain a new ID.

`close_impl_run` with `outcome: "complete"` rechecks the latest wave's merge evidence under the new rules. The latest receipt per required claim must be verified for the applicable target and current source, so a later blocked check can supersede an earlier verified receipt, and source changes require fresh evidence. Neither a past verification nor an open gate alone is enough. Lane attestations receive recorded runtime evidence; `proofSection` in `impl.mjs` reads the last merge into the opening proof table in `report.md`.

## Investigation and focused tests

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md] file "../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
The [deep-dive skill](../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md) uses a runtime-enabled review to reproduce a reported symptom and probe the strongest counter-hypothesis. It records observations and receipt IDs in the trace, marks blocked reproduction unverified, and stops the deployment after gathering evidence.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/orbstack.mjs] file "../../plugins/spec-workflow/review-tracker/test/orbstack.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
- [`test/orbstack.mjs`](../../plugins/spec-workflow/review-tracker/test/orbstack.mjs) is a live Docker integration fixture: run `node test/orbstack.mjs` from the tracker directory with OrbStack and local `nginx:latest`. Coverage includes blocked and no-test checks, changed baselines, cleanup and retry, future pin obligations, receipts across review cycles, automatic and manual build claims, stale merged evidence, workspaces and declared receipt levels.
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh] file "../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh" does not exist. Fix the href or restore the target, then delete this comment. -->
- [`test/test-pr-stage.sh`](../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh) exercises the PR skeleton and evidence decisions without a deployment, including `runtime_repo`, receipt-free `new` mapping, read-grade confirmation versus evidenced corroboration, operator rejection and closing with an unadjudicated must-fix. It also checks that receipt-free confirmation is refused on a non-PR runtime run.
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
- [`test/realign-e2e.test.mjs`](../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs) is the P-25 end-to-end regression for the realigned workflow. [`test/proof-report.test.mjs`](../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs) focuses on the report's proof table.
