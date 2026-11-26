---
type: runtime architecture
title: Tracker Runtime, State and Evidence
description: How spec-workflow dispatches MCP calls, persists authoritative review and build state, and binds runtime proof to approved environments and the source actually checked.
tags: [spec-workflow, mcp, run-state, orbstack, verification]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-26T19:28:40.996Z
sources:
  - id: openwiki-source-85272c0d19b17d10c89f17c1
    resource: repo://plugins/spec-workflow/.mcp.json
  - id: openwiki-source-559d848f779d36a3516345c2
    resource: repo://plugins/spec-workflow/review-tracker/bin/approve-environment.mjs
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
  - id: openwiki-source-64bff691ac30a042d05e2f79
    resource: repo://plugins/spec-workflow/review-tracker/test/schema.test.mjs
  - id: openwiki-source-d540357698bc4fb1742df1a7
    resource: repo://plugins/spec-workflow/review-tracker/test/workflow-preflight.mjs
generated: { by: "openwiki/0.9.0", at: "2026-11-26T19:28:40.996Z" }
---

# Tracker Runtime, State and Evidence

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
    participant D as OrbStack store
    participant E as Deployment and receipt files
    C->>S: Launch through review-tracker.sh and initialize
    S-->>C: Protocol version and capabilities
    C->>S: tools/list
    S-->>C: Exposed tools and schemas
    C->>S: tools/call with run_id
    S->>S: Parse and validate arguments
    S->>Q: Dispatch registered handler
    alt Tracker mutation
        Q->>T: Load and validate run transition
        Q->>T: Save tracker with revision check
    else start_deployment
        Q->>T: Resolve open run and target
        Q->>Q: Select approved or legacy recipe source
        Q->>D: Snapshot and start target
        D->>E: Persist deployment metadata
    else run_claim_check
        Q->>D: Check service in ready deployment
        D->>E: Write claim receipt
    end
    Q-->>S: Handler result
    S-->>C: Newline-delimited tool reply
```
*The launcher selects the MCP surface. Validated calls enter the process's per-run queue, then either update workflow state or hand off deployment and evidence operations to the OrbStack store.*

## Where state lives and how writes are ordered

| Record | Location and role |
| --- | --- |
| Review tracker | `<base_dir>/review-run/tracker.json` holds review cycles, lane results, findings and gate state. Cycle artifacts and frozen review snapshots are local. One open review occupies a base directory; replacement archives the old tracker, repoints its index entry, and moves cycle directories aside. |
| Build tracker | `<repo>/.spec-ralph/tracker.json` holds the plan hash, tasks, waves, lane progress, integration state and proof references. A current single-repo build keeps lane, wave and gate output under `.spec-ralph/<run8>/`, separate from the tracker, report and worktrees. A workspace build keeps its state and artifacts under `<workspace>/.spec-ralph/runs/<run8>/`. |
| Global locator | `runs-index.json` maps run IDs to tracker paths and summary metadata. `loadRun` checks the file's run ID and kind; an index hit is not proof that the tracker matches. A corrupt index is quarantined rather than used as run state. |
| Workspace coordination | `<workspace>/.spec-ralph/state.json` summarizes builds and reviews and records repository claims. Workspace builds reserve their aliases under a lock before writing the tracker. Open claims block overlapping builds, while disjoint builds can proceed. Closing releases claims; stale claims are dropped when consulted and persisted by a workspace writer. A missing tracker gets a short grace period for creation in progress. |
| Global environment and evidence | In the packaged state directory, `environments/` and `preflight/` hold per-repo approvals and pass records. `orbstack/<run_id>/` holds deployment metadata and `E-….json` receipts. These are separate from the run locator, local artifacts and tracker references to receipt IDs. |

The promise queue serializes **handler execution for the same nonempty `run_id` in one process**. It does not serialize calls without a run ID, calls for other runs, or calls across the two MCP endpoints. Cross-process coordination uses file locks: the index has a locked read–modify–write path, the workspace registry has its own lock, and `saveRun` compares the tracker's on-disk revision under a per-tracker lock before replacing it. Lock acquisition can time out; stale locks are broken and writers release only their own token. A stale tracker revision requires reload and retry. Writes to the tracker use temp-file replacement, and event overflow spills to local JSONL only if the append succeeds. These protections are not a transaction spanning the index, tracker, Git and Docker; workspace summary updates can fail without invalidating the tracker. See [Recovery](../operations/recovery.md) and [Multi-Repo Builds](../workflows/multi-repo-builds.md).

## Approve, preflight, then create a build

1. **Approve the recipe at a terminal.** The versioned recipe is `<repo>/.spec-ralph/environment.json`, with `base_branch`, inline `compose`, required services and optional `setup_cmds`, tool probes and secret-file declarations. A linked worktree uses the main checkout's recipe. Only the operator CLI, [approve-environment.mjs](../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs), records approval in production: it displays the recipe summary and SHA-256, requires a TTY and the exact first eight hash characters, then rechecks the full byte hash before recording it. This is a confirmation barrier, not identity verification. Even a whitespace edit breaks the match.
2. **Run `preflight_impl_run` with the proposed creation arguments.** In [impl.mjs](../../plugins/spec-workflow/review-tracker/server/impl.mjs), `newRulesProblems` checks that every repo has a current approval and that its checked-out commit equals the tip of the recipe's local `base_branch`. It rejects caller-provided setup commands and Compose overrides; property pins and property-runner checks belong in `spec-guard`. Once request checks pass, [environment preflight](../../plugins/spec-workflow/review-tracker/server/env-preflight.mjs) uses temporary detached worktrees to check secret-file availability, run recipe setup and tool probes with `path_env`, and start one deployment to check listed services. Workspace preflight uses one merged Compose model, rebasing host paths to their respective repo directories and rejecting duplicate resource names. The workspace environment hash comes from sorted `alias:recipe-hash` lines.
3. **Consume the pass with `create_impl_run`.** The pass is per repo and matches the recipe byte hash, base commit, `path_env` and exact repo set. The tracker checks for recipe or HEAD drift before writing pass records. On entry, the preflight handler clears prior records for the request's repos, and successful creation consumes them: one pass is for one build. Creation also rechecks the approved plan bytes and saves `rules: 2`, the recipe hashes and `proof_reasons` in the build tracker. Resuming the same open plan and hash is different from creating: it validates against saved settings, does not reapply the new creation gate or require a fresh pass, and does not upgrade a legacy run into a runtime-enabled one.

### What the build must prove

`requiredClaims` and `runtimeProblems` enforce coverage for **each acceptance criterion, its pins, each runnable Verification command and each plan step with no criterion**. Commands have generated `check-…` claim IDs; uncovered steps use their task IDs. Coverage is mandatory for `rules: 2` even without `require_runtime_coverage`. An automatic `runtime.checks` entry supplies the service, argv, exact expected output line and observation. A `runtime.manual_checks` entry describes how to obtain a receipt; it does not execute a check or count as proof by itself. A `[manual:…]` Verification bullet specifically requires a manual receipt procedure and cannot have an automatic check.

An operator-given `unprovable` reason at creation must name a known claim and be nonblank. It is mutually exclusive with either type of runtime check. The build runs no runtime check and requires no receipt for a reason-excused claim; the report lists it as **not shown locally**, not as verified. This is not a waiver of the separate build, merge or review checks.

## Deploy, record and revalidate

`startDeployment` in `impl.mjs` is shared by the explicit MCP tool and automatic build checks. It resolves a lane attempt, merged wave or review target. A `rules: 2` build reads the current approvals from the original repos, not a lane's worktree, and requires the environment hash pinned at creation. A wave-gate review (`gate_for`) takes that same rule, recipe location and hash from its parent build while deploying the merged source under the review's target key. Reapproval of different bytes does not update an existing build's contract: use a new build for the new recipe.

A regular review (or a gate of a legacy build) uses the approved model when available. Legacy discovery or a caller/run-supplied Compose source is allowed only when **none** of the target's repos has a currently approved recipe and strict build rules do not apply. A partially approved workspace or an unusable approved union is a refusal, not a reason to fall back. See [Plan Review](../workflows/plan-review.md) and [PR Review](../workflows/pr-review.md).

The [OrbStack store](../../plugins/spec-workflow/review-tracker/server/orbstack.mjs) fingerprints Git HEADs and working files (tracked plus non-ignored untracked files, with exclusions) and uses a checked snapshot as the Compose project source. New-rules build targets exclude declared secret files even if ignore rules change. The store normalizes and validates the Compose model, starts an isolated project in the `orbstack` Docker context, and checks readiness. `run_claim_check` needs exactly one healthy container for the selected service. A successful assertion requires exit zero and the exact expected stdout line, not a runner message saying no tests ran. The store records the outcome (`verified`, `contradicted` or `blocked`), claim, run/deployment/target, source fingerprint, normalized recipe digest and approved environment hash where applicable, without saving raw command output.

- **Build recording and completion.** Lane and merge recording can run configured automatic checks for missing receipts before recording proof. `runtimeReceiptSet` filters by run, target key and current source (HEADs **and** file content); for `rules: 2` it also filters by the currently approved, creation-pinned environment hash. `requireRuntimeClaims` requires the latest *applicable* receipt by `finished_at` for each non-excused claim to be `verified`. A newer applicable `blocked` or `contradicted` receipt displaces a prior pass; a pass from another target or recipe does not count. `record_wave_gate` rechecks the receipt claims credited to a passing merge. `completeBlockers`, shared by status hints and `close_impl_run`, revalidates the latest wave's merge and gate: it checks current integration revision and recorded check environment where applicable, requires current runtime proof for the merged target, and refuses completion with failing or deferred checks, conflicts, a non-`OPEN` gate, held publication evidence or unfinished work. See [Build Waves](../workflows/build-waves.md).
- **Review adjudication.** Review handlers validate the cited `E-` ID, rather than selecting the latest receipt for a claim. Runtime adoption normally takes a `verified` receipt and refutation a `contradicted` one on the current review target. For a `FIXED` attestation the normal replay uses the baseline service and argv and shows a different observation; a wave gate can instead cite the parent's verified finding-check receipt recorded by a wave merge on the same source. User rulings and current-plan pin obligations are tracked separately from deployment evidence.
- **Cleanup.** Automatic checks stop their temporary deployment, startup failure attempts teardown, and closing a review through MCP or closing a runtime build attempts cleanup (including the build's gate deployments). Preflight removes its temporary worktrees and retains failure logs. A failed stop is reported with deployment information for retry via `stop_deployment`; a successful stop removes the copied source but keeps metadata and receipts for audit. A cleanup failure need not undo a recorded close.

## Focused regression tests

[Schema tests](../../plugins/spec-workflow/review-tracker/test/schema.test.mjs) compile the published schemas and exercise rejection over stdio. [Preflight tests](../../plugins/spec-workflow/review-tracker/test/env-preflight.test.mjs) check that recipe, base, PATH and repo-set drift invalidate a pass, and that failed or consumed passes cannot create a build. [Creation tests](../../plugins/spec-workflow/review-tracker/test/creation-gate.test.mjs) exercise completion with an excused claim but refuse a missing receipt for a required claim. [Approved deployment tests](../../plugins/spec-workflow/review-tracker/test/approved-deployments.test.mjs) reject completion with missing or foreign environment hashes. The [gate-run regression tests](../../plugins/spec-workflow/review-tracker/test/approved-deployment-gate-run.test.mjs) use fake Docker to verify that the parent hash reaches gate receipts and that edited or differently reapproved recipes are refused before any Docker command, including for a workspace parent; the legacy gate retains discovery.
