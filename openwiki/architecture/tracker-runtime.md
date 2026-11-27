---
type: runtime architecture
title: Tracker Runtime, Environment and Evidence
description: How spec-workflow dispatches MCP calls, owns review and build state, and binds runtime receipts to approved environments and the source actually checked.
tags: [spec-workflow, mcp, run-state, orbstack, verification]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T04:18:25.655Z
sources:
  - id: openwiki-source-85272c0d19b17d10c89f17c1
    resource: repo://plugins/spec-workflow/.mcp.json
  - id: openwiki-source-98d71025b77487724cd7b4f3
    resource: repo://plugins/spec-workflow/README.md
  - id: openwiki-source-559d848f779d36a3516345c2
    resource: repo://plugins/spec-workflow/review-tracker/bin/approve-environment.mjs
  - id: openwiki-source-552a575d1cf79b9b27935e6c
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-environment.mjs
  - id: openwiki-source-42f793cd665ef55d39602bce
    resource: repo://plugins/spec-workflow/review-tracker/bin/lane-iter.mjs
  - id: openwiki-source-fca918fe3996ebc9dd969a7e
    resource: repo://plugins/spec-workflow/review-tracker/bin/review-tracker.sh
  - id: openwiki-source-e579b167d76480c324eee9e3
    resource: repo://plugins/spec-workflow/review-tracker/server/env-preflight.mjs
  - id: openwiki-source-2aa3f04b18c443c70a627a36
    resource: repo://plugins/spec-workflow/review-tracker/server/environment.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-9a9205628d56d539b546e50b
    resource: repo://plugins/spec-workflow/review-tracker/server/schema.mjs
  - id: openwiki-source-0c4efbe2ba806ad39800e339
    resource: repo://plugins/spec-workflow/review-tracker/server/workspace.mjs
  - id: openwiki-source-7901cde0abce7b014956c7d1
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployment-gate-run.test.mjs
  - id: openwiki-source-605e254ad7fab76e8d564446
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployments.test.mjs
  - id: openwiki-source-60a271af2479713d4f077ebf
    resource: repo://plugins/spec-workflow/review-tracker/test/creation-gate.test.mjs
  - id: openwiki-source-8d53f459267d98c4950a03cd
    resource: repo://plugins/spec-workflow/review-tracker/test/env-preflight.test.mjs
  - id: openwiki-source-cbb86eef78984002a0315209
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-check.test.mjs
  - id: openwiki-source-56716a707ff007d473a3bb9c
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-distinct-secret-path.test.mjs
  - id: openwiki-source-1d81a96453acdf4d90c2e872
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-path-fields.test.mjs
  - id: openwiki-source-bc86c7a63b5a441fea61ce62
    resource: repo://plugins/spec-workflow/review-tracker/test/orbstack.mjs
  - id: openwiki-source-64bff691ac30a042d05e2f79
    resource: repo://plugins/spec-workflow/review-tracker/test/schema.test.mjs
  - id: openwiki-source-d540357698bc4fb1742df1a7
    resource: repo://plugins/spec-workflow/review-tracker/test/workflow-preflight.mjs
generated: { by: "openwiki/0.9.0", at: "2026-11-27T04:18:25.655Z" }
---

# Tracker Runtime, Environment and Evidence

The tracker owns workflow state; OrbStack supplies execution evidence. A lane result or a healthy deployment is not a gate decision. Tracker handlers validate results against the current run and record the transition in `tracker.json`. When a runtime contract applies, they also check durable receipts against the target the decision concerns.

## From launcher to tool handler

The [plugin MCP configuration](../../plugins/spec-workflow/.mcp.json) starts both `review-tracker` and `orbstack` through the [same shell launcher](../../plugins/spec-workflow/review-tracker/bin/review-tracker.sh). It selects Node 22 or later (`REVIEW_TRACKER_NODE` can name the binary), exports `REVIEW_TRACKER_STATE_DIR`, and replaces itself with the Node server. The packaged default is `${XDG_STATE_HOME:-$HOME/.local/state}/review-tracker`, outside the replaceable plugin installation. A running process does not pick up reinstalled code; callers can refuse an old server through `min_server_version` on creation.

In [review-tracker.mjs](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs), review handlers define the base tool registry, `registerImplTools` adds build handlers using shared tracker helpers, and `registerDeploymentTools` wires the deployment tools to the run/target resolver and the evidence store. The normal endpoint exposes the full registry; `--orbstack` exposes just the deployment tools. `--lane` is a separate hand-in surface: with `SPEC_LANE_CONFIG` it exposes `submit_review`, which writes an attempt-specific spool rather than mutating the review tracker. See [Model Lanes](../integrations/model-lanes.md).

MCP uses newline-delimited JSON-RPC 2.0 over stdio. `initialize` advertises protocol `2024-11-05`, `tools/list` publishes each tool's schema, and `tools/call` validates arguments before invoking the handler. [Schema validation](../../plugins/spec-workflow/review-tracker/server/schema.mjs) uses strict Ajv with no coercion or defaults; the published schemas generally allow extra keys, and a top-level null for a declared non-null property is treated as absent for validation only. Invalid protocol messages and unknown methods or tools get JSON-RPC errors; argument and workflow refusals return MCP results with `isError: true`. Unexpected tool exceptions also return tool errors and log details to stderr, leaving stdout for protocol replies.

```mermaid
sequenceDiagram
    participant C as MCP client
    participant S as Tracker server
    participant Q as Per-run queue
    participant T as Run tracker
    participant A as Approval and pass records
    participant D as OrbStack store
    participant E as Deployment and receipt files
    C->>S: Launch through review-tracker.sh and initialize
    S-->>C: Protocol version and capabilities
    C->>S: tools/list
    S-->>C: Exposed tools and schemas
    C->>S: tools/call
    S->>S: Parse and validate arguments
    alt New build preflight and creation
        S->>A: Check approved recipe hashes
        S->>D: Preflight deployment on detached base worktrees
        S->>A: Write pass only after checks and teardown succeed
        S->>T: On creation, validate pass and save pinned hashes
        S->>A: Consume pass after successful creation
    else Run-scoped deployment and evidence calls
        S->>Q: Dispatch by run_id
        Q->>T: start_deployment resolves run and target
        Q->>A: Resolve approved source or allowed legacy fallback
        Q->>D: Start from checked snapshot
        D->>E: Persist deployment metadata
        Q->>D: run_claim_check on ready deployment
        D->>E: Write claim receipt
        Q->>E: Recording or close checks applicable receipts
        Q->>T: Save accepted transition with revision check
        Q-->>S: Handler result
    end
    S-->>C: Newline-delimited tool reply
```
*Approval and preflight qualify a new build. Later calls turn a deployment observation into tracker evidence only after checking the receipt against the run and its source.*

## Where state lives and how writes are ordered

| Record | Location and role |
| --- | --- |
| Review tracker | `<base_dir>/review-run/tracker.json` holds review cycles, lane results, findings and gate state. Cycle artifacts and frozen review snapshots are local. One open review occupies a base directory; replacement archives the old tracker, repoints its index entry, and moves cycle directories aside. |
| Build tracker | `<repo>/.spec-ralph/tracker.json` holds the plan hash, tasks, waves, lane progress, integration state and proof references. A current single-repo build keeps lane, wave and gate output under `.spec-ralph/<run8>/`, separate from the tracker, report and worktrees. A workspace build keeps its state and artifacts under `<workspace>/.spec-ralph/runs/<run8>/`. |
| Global locator | `runs-index.json` maps run IDs to tracker paths and summary metadata. `loadRun` checks the file's run ID and kind; an index hit is not proof that the tracker matches. A corrupt index is quarantined rather than used as run state. |
| Workspace coordination | `<workspace>/.spec-ralph/state.json` summarizes builds and reviews and records repository claims. Workspace builds reserve their aliases under a lock before writing the tracker. Open claims block overlapping builds, while disjoint builds can proceed. Closing releases claims; stale claims are dropped when consulted and persisted by a workspace writer. A missing tracker gets a short grace period for creation in progress. |
| Global environment and evidence | `environments/` and `preflight/` hold records keyed by the canonical recipe checkout. `orbstack/<run_id>/` holds deployment metadata and `E-….json` receipts. These are separate from the run locator, local artifacts and tracker references to receipt IDs. |

The packaged launcher puts these stores under the same `REVIEW_TRACKER_STATE_DIR`. With a **direct Node launch** and no override, `stateDirFor` still resolves approvals and build passes under `${XDG_STATE_HOME:-$HOME/.local/state}/review-tracker`, but the server uses its own directory for `runs-index.json` and the deployment store, including deployments made by MCP preflight. The standalone trial uses the CLI state root for its deployments as well as approval lookup. Set `REVIEW_TRACKER_STATE_DIR` consistently when launching the CLIs and both MCP endpoints if they should share one store.

The promise queue serializes **handler execution for the same nonempty `run_id` in one process**. It does not serialize calls without a run ID, calls for other runs, or calls across the two MCP endpoints. Cross-process coordination uses file locks: the index has a locked read–modify–write path, the workspace registry has its own lock, and `saveRun` compares the tracker's on-disk revision under a per-tracker lock before replacing it. Lock acquisition can time out; stale locks are broken and writers release only their own token. A stale tracker revision requires reload and retry. Writes to the tracker use temp-file replacement, and event overflow spills to local JSONL only if the append succeeds. These protections are not a transaction spanning the index, tracker, Git and Docker; workspace summary updates can fail without invalidating the tracker. See [Recovery](../operations/recovery.md) and [Multi-Repo Builds](../workflows/multi-repo-builds.md).

## Approve, preflight, then create a build

### Draft and approve the environment recipe

[The recipe loader](../../plugins/spec-workflow/review-tracker/server/environment.mjs) resolves a linked worktree to its main checkout with `recipeRoot`. `loadRecipe` reads `<repo>/.spec-ralph/environment.json`, hashes the original bytes, and validates version 1: `base_branch`, an inline `compose` model and a nonempty list of services defined in that model, plus optional `setup_cmds`, tool probes and `secret_files`. It rejects unknown top-level keys, `compose_file`, Compose `include` and `extends.file`.

`secretFilesOf` provides one canonical, deduplicated list of repo-relative names for copying and snapshot exclusion. Validation rejects paths that escape the repo (including existing symlinks resolving outside), are not Git-ignored, or are referenced by Compose. That comparison uses whole canonical paths and resolves existing symlinks; a different file with the same basename is not a match. A missing secret can pass recipe validation but fails preflight if it cannot be copied from the checkout.

- **Static check.** [check-environment.mjs](../../plugins/spec-workflow/review-tracker/bin/check-environment.mjs) reports recipe validity, hash and approval status, checks the `base_branch` tip, and rejects unresolved `${…}` expressions in the inline model. It uses a snapshot of temporary detached `HEAD` worktrees and calls the same `resolveComposeModel` as deployment startup. This runs Compose config validation, not recipe commands or containers; it writes neither approval nor pass. It warns about listed services that neither build from nor bind the snapshot, which may be fine for third-party dependencies.
- **Terminal approval.** [approve-environment.mjs](../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs) displays the summary and SHA-256, requires a TTY and the exact first eight hash characters, then calls `recordApproval` with the full hash. This confirms bytes, not the identity of the typist; it does not execute a trial.
- **Full trial and optional approval.** `check-environment.mjs --trial --expect <sha8>` runs the static checks and checks the supplied prefix against the report (use `alias:prefix` for each workspace repo). Then it runs the shared preflight executor in trial mode, which can load valid but unapproved recipes and execute their setup on the host in temporary worktrees. `--approve` rejects a Git-tracked recipe and records only after every trial item passes and every recipe still matches the full hash loaded by the trial. Records are written per repo, not in a multi-repo transaction. **Even trial approval does not write a build preflight pass.**

Both approval routes revalidate the recipe and full SHA-256 in `recordApproval` before writing and add a local Git exclude for the recipe directory if needed. No MCP tool writes an approval. `approvedRecipe` requires a valid recipe and a matching stored byte hash; even a whitespace edit breaks the match.

### Preflight the proposed build and consume the pass

1. **Run `preflight_impl_run` with the proposed creation arguments.** In [impl.mjs](../../plugins/spec-workflow/review-tracker/server/impl.mjs), `newRulesProblems` checks that every repo has a current approval and that its checked-out commit equals the tip of the recipe's local `base_branch`. It rejects caller-provided setup commands and Compose overrides; property pins and property-runner checks belong in `spec-guard`. The handler clears previous pass records for the request's repos even if the new request is refused.
2. **Check the environment on the base.** Once the request checks pass, [runEnvironmentPreflight](../../plugins/spec-workflow/review-tracker/server/env-preflight.mjs) opens temporary detached worktrees at the captured base commits. It copies declared secret files from the checkout, runs setup and then tool probes on `path_env`, and starts one deployment to check listed services. It collects item results rather than stopping at the first failed setup or probe. A workspace uses `mergedCompose` to rebase relative host paths to their repo directories and reject duplicate named resources; the combined environment hash is SHA-256 over sorted `alias:recipe-hash` lines.
3. **Consume the pass with `create_impl_run`.** On a full pass the MCP handler rechecks approval/hash and HEAD before writing records. `passProblems` requires a record for every repo matching its recipe byte hash, base commit, `path_env` and exact repo set. Successful creation consumes the records: one pass for one build. Creation also rechecks the approved plan bytes; `rulesFields` saves `rules: 2`, the recipe hashes and `proof_reasons`. Resuming the same open plan and hash is different from creating: it checks saved settings, does not reapply the creation gate or require a fresh pass, and keeps the original rules. In particular, open pre-1.26.0 builds are not migrated to the new recipe and proof requirements.

### What the build must prove

`requiredClaims` and `runtimeProblems` enforce coverage for **each acceptance criterion, its pins, each runnable Verification command and each plan step with no criterion**. Commands have generated `check-…` claim IDs; uncovered steps use their task IDs. Coverage is mandatory for `rules: 2` even without `require_runtime_coverage`. An automatic `runtime.checks` entry supplies the service, argv, exact expected output line and observation. A `runtime.manual_checks` entry describes how to obtain a receipt; it does not execute a check or count as proof by itself. A `[manual:…]` Verification bullet specifically requires a manual receipt procedure and cannot have an automatic check.

An operator-given `unprovable` reason at creation must name a known claim and be nonblank. It is mutually exclusive with either type of runtime check. The build runs no runtime check and requires no receipt for a reason-excused claim; the report lists it as **not shown locally**, not as verified. This is not a waiver of the separate build, merge or review checks.

## Deploy, record and revalidate

The explicit MCP handler resolves a lane attempt, merged wave or review target, then calls `startDeployment` in `impl.mjs`, the same recipe selection and startup path used by automatic build checks. A `rules: 2` build reads the current approvals from the original repos, not a lane's worktree, and requires the environment hash pinned at creation. A wave-gate review (`gate_for`) takes that same rule, recipe location and hash from its parent build while deploying the merged source under the review's target key. Reapproval of different bytes does not update an existing build's contract: use a new build for the new recipe.

A regular review (or a gate of a legacy build) uses the approved model when available. Legacy discovery or a caller/run-supplied Compose source is allowed only when **none** of the target's repos has a currently approved recipe and strict build rules do not apply. A partially approved workspace or an unusable approved union is a refusal, not a reason to fall back. See [Plan Review](../workflows/plan-review.md) and [PR Review](../workflows/pr-review.md).

The [OrbStack store](../../plugins/spec-workflow/review-tracker/server/orbstack.mjs) copies and fingerprints the same tracked and non-ignored untracked working files, excluding `.git`, `.spec-ralph` and `review-run`. Preflight excludes declared secret paths from its deployment snapshot even though host setup and probes can read the copies in the worktree. New-rules build targets, including their wave gates, exclude the union of secret paths saved at creation and named by the current recipe, even if the worktree's ignore rules change. `fingerprint` checks expected HEADs or a frozen baseline where supplied. Startup compares the copied source's HEADs and content digest against a fresh fingerprint and refuses a changed source.

`resolveComposeModel` runs `docker compose config` in the `orbstack` context with `/dev/null` as the env file and a limited process environment. It applies project-scoping rules to the resolved model: for example, it rejects privileged services, external resources and out-of-snapshot bind or build paths; makes bind mounts read-only; and assigns published ports on loopback without fixed host port numbers. At least one service must build or mount source from the snapshot. The store saves the normalized model and its digest, starts a uniquely named project with `up --build --wait`, and marks it ready only after startup succeeds. Approved starts also check that each required service has containers and all are running, with healthy status where a health check exists. Preflight reports each listed service separately, including any state the store captured before tearing down a failed start.

`run_claim_check` needs exactly one healthy container for the selected service. A successful assertion requires exit zero and the exact expected stdout line, not a runner message saying no tests ran. The store records the outcome (`verified`, `contradicted` or `blocked`), claim, run/deployment/target, source fingerprint, normalized recipe digest and approved environment hash where applicable, without saving raw command output.

- **Build recording and completion.** Lane and merge recording can run configured automatic checks for missing receipts before recording proof. `runtimeReceiptSet` filters by run, target key and current source (HEADs **and** file content); for `rules: 2` it also filters by the currently approved, creation-pinned environment hash. `requireRuntimeClaims` requires the latest *applicable* receipt by `finished_at` for each non-excused claim to be `verified`. A newer applicable `blocked` or `contradicted` receipt displaces a prior pass; a pass from another target or recipe does not count. `record_wave_gate` rechecks the receipt claims credited to a passing merge. `completeBlockers`, shared by status hints and `close_impl_run`, revalidates the latest wave's merge and gate: it checks current integration revision and recorded check environment where applicable, requires current runtime proof for the merged target including claims credited by the latest merge, and refuses completion with failing or deferred checks, conflicts, a non-`OPEN` gate, held publication evidence or unfinished work. See [Build Waves](../workflows/build-waves.md).
- **Review adjudication.** Review handlers validate the cited `E-` ID, rather than selecting the latest receipt for a claim. Runtime adoption normally takes a `verified` receipt and refutation a `contradicted` one on the current review target. For `FIXED`, the normal replay uses the baseline service and argv and shows a different observation. A wave gate first checks that its snapshot matches the parent's current merged revision. `record_wave_gate` can turn `finding_checks` into checks on fix tasks; `gateFindingCheck` in `review-tracker.mjs` lets `FIXED` cite the result already credited by a build merge. It looks up the ID in the parent build's store, requires a wave merge's `runtime_evidence` to credit it for that finding, and checks the receipt's claim, `verified` outcome and full source fingerprint against the gated source. This reuses merge evidence rather than requiring a second proof run. User rulings and current-plan pin obligations are tracked separately.
- **Cleanup.** Automatic checks stop their temporary deployment, startup failure attempts teardown, and closing a review through MCP or closing a runtime build attempts cleanup (including the build's gate deployments). Preflight attempts teardown before returning a pass, removes and prunes its temporary worktrees, and keeps logs on failure; setup and probe results carry status and log paths rather than raw output. If teardown fails, preflight returns a failed stop item with the state root, run ID and deployment ID. Use `stop_deployment` against the same store to retry. The store keeps the copied source and Compose state when `down` fails; after teardown it saves `stopped` before removing the source, so a repeated stop can finish deletion without rerunning Compose. Metadata and receipts survive, and cleanup failure need not undo a recorded close.

## Focused regression tests

[Schema tests](../../plugins/spec-workflow/review-tracker/test/schema.test.mjs) compile the published schemas and exercise rejection over stdio. [Environment CLI tests](../../plugins/spec-workflow/review-tracker/test/environment-check.test.mjs) distinguish a static check from a trial, refuse a mismatched prefix or an edit during trial approval, and verify that trial approval never leaves a build pass. [Preflight tests](../../plugins/spec-workflow/review-tracker/test/env-preflight.test.mjs) cover canonical secret copies and snapshot exclusions, per-service failure reporting, and pass invalidation on recipe, base, PATH or repo-set drift. Failed or consumed passes cannot create a build.

[Creation tests](../../plugins/spec-workflow/review-tracker/test/creation-gate.test.mjs) exercise completion with an excused claim but refuse a missing receipt for a required claim. [Approved deployment tests](../../plugins/spec-workflow/review-tracker/test/approved-deployments.test.mjs) reject completion with missing or foreign environment hashes. The [gate-run regression tests](../../plugins/spec-workflow/review-tracker/test/approved-deployment-gate-run.test.mjs) use fake Docker to verify that the parent hash reaches gate receipts and that edited or differently reapproved recipes are refused before any Docker command, including for a workspace parent; the legacy gate retains discovery. The [OrbStack integration test](../../plugins/spec-workflow/review-tracker/test/orbstack.mjs) distinguishes a lane receipt from the build merge's credited finding receipt when attesting `FIXED`.
