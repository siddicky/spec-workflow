---
type: runtime architecture
title: Review Tracker Runtime
description: How spec-workflow dispatches MCP calls, persists authoritative review and build state, and decides whether deployment receipts count as proof.
tags: [spec-workflow, mcp, run-state, orbstack, verification]
verified:
  - by: openwiki/0.11.0
    at: 2027-01-02T08:11:11.057Z
sources:
  - id: openwiki-source-85272c0d19b17d10c89f17c1
    resource: repo://plugins/spec-workflow/.mcp.json
  - id: openwiki-source-f43d03e445db7bb07cb7db79
    resource: repo://plugins/spec-workflow/codex.mcp.json
  - id: openwiki-source-559d848f779d36a3516345c2
    resource: repo://plugins/spec-workflow/review-tracker/bin/approve-environment.mjs
  - id: openwiki-source-552a575d1cf79b9b27935e6c
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-environment.mjs
  - id: openwiki-source-064d3bba44cc671e44ea92f2
    resource: repo://plugins/spec-workflow/review-tracker/bin/dispatch.mjs
  - id: openwiki-source-fca918fe3996ebc9dd969a7e
    resource: repo://plugins/spec-workflow/review-tracker/bin/review-tracker.sh
  - id: openwiki-source-e579b167d76480c324eee9e3
    resource: repo://plugins/spec-workflow/review-tracker/server/env-preflight.mjs
  - id: openwiki-source-2aa3f04b18c443c70a627a36
    resource: repo://plugins/spec-workflow/review-tracker/server/environment.mjs
  - id: openwiki-source-02f8dcdd9f8f39ae4a2ff2a8
    resource: repo://plugins/spec-workflow/review-tracker/server/gate-model.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-939c9b54d2b6526967de4edd
    resource: repo://plugins/spec-workflow/review-tracker/server/orchestration.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-65fd9344d92170b9901f95d5
    resource: repo://plugins/spec-workflow/review-tracker/server/run-records.mjs
  - id: openwiki-source-69f1926ef5628a81ab93e133
    resource: repo://plugins/spec-workflow/review-tracker/server/runtime-proof-batch.mjs
  - id: openwiki-source-9a9205628d56d539b546e50b
    resource: repo://plugins/spec-workflow/review-tracker/server/schema.mjs
  - id: openwiki-source-9ba9de5674f112b830605951
    resource: repo://plugins/spec-workflow/review-tracker/server/test-lifecycle.mjs
  - id: openwiki-source-0c4efbe2ba806ad39800e339
    resource: repo://plugins/spec-workflow/review-tracker/server/workspace.mjs
  - id: openwiki-source-87c45e0d18792bb4bb407bc3
    resource: repo://plugins/spec-workflow/review-tracker/test/build-creation.test.mjs
  - id: openwiki-source-a8f99e242e8ff00cb1999f79
    resource: repo://plugins/spec-workflow/review-tracker/test/review-lifecycle.test.mjs
generated: { by: "openwiki/0.11.0", at: "2027-01-02T08:11:11.057Z" }
---

# Review Tracker Runtime

The tracker owns workflow state; OrbStack supplies execution evidence. A lane result or a healthy deployment is not a gate decision. The tracker validates results against the current run, decides which evidence counts, and records accepted transitions in `tracker.json`.

## From launcher to tool handler

The [Claude plugin configuration](../../plugins/spec-workflow/.mcp.json#L2-L10) and [Codex plugin configuration](../../plugins/spec-workflow/codex.mcp.json) start `review-tracker` and `orbstack` through the [same shell launcher](../../plugins/spec-workflow/review-tracker/bin/review-tracker.sh). It requires Node 22 or later (`REVIEW_TRACKER_NODE` can name the binary), exports `REVIEW_TRACKER_STATE_DIR`, and replaces itself with the Node server. The packaged default is `${XDG_STATE_HOME:-$HOME/.local/state}/review-tracker`, outside the replaceable plugin installation.

In [review-tracker.mjs](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs), review handlers define the base registry, `registerImplTools` adds build handlers using shared tracker helpers, and `registerDeploymentTools` connects the deployment tools to the run/target resolver and evidence store. The normal endpoint exposes the full registry; `--orbstack` exposes only deployment tools. `--lane` is a separate hand-in surface: with `SPEC_LANE_CONFIG` it exposes `submit_review`, which writes an attempt-specific spool rather than mutating the tracker. See [Model Lanes](../integrations/model-lanes.md).

MCP uses newline-delimited JSON-RPC 2.0 over stdio. `initialize` advertises protocol `2024-11-05`, `tools/list` publishes the selected registry's schemas, and `tools/call` validates arguments before invoking the handler. [Schema validation](../../plugins/spec-workflow/review-tracker/server/schema.mjs) uses strict Ajv without coercion or defaults. Extra keys are accepted where the schema allows them; a top-level null for a declared non-null property is treated as absent in the validation copy only. Invalid protocol messages and unknown methods or tools get JSON-RPC errors; argument and workflow refusals return MCP results with `isError: true`. Unexpected tool exceptions also return tool errors and log details to stderr, leaving stdout for protocol replies.

```mermaid
sequenceDiagram
    participant C as Workflow skill via MCP client
    participant S as Tracker server
    participant Q as Tool handler
    participant T as Run tracker
    participant D as OrbStack store
    participant E as Deployment and receipt files
    C->>S: Launch through review-tracker.sh and initialize
    S-->>C: Protocol version and capabilities
    C->>S: tools/list
    S-->>C: Exposed tools and schemas
    C->>S: tools/call
    S->>S: Validate arguments against the exposed schema
    S->>Q: Dispatch handler by nonempty run ID within this process
    alt Start deployment
        Q->>T: Load open run and resolve lane, merge, review or build base
        Q->>D: Start with the selected recipe and source
        D->>E: Persist deployment metadata
    else Create or resume a build
        Q->>T: Check for a compatible open tracker with the same plan
        alt Resume
            Q->>T: Keep saved rules and proof contract
        else New rules-2 build
            Q->>Q: Check admission, coverage and matching preflight passes
            Q->>T: Save pinned build contract
        end
    else Run claim check
        Q->>D: Check claim on ready deployment
        D->>E: Persist receipt
    else Record result requiring runtime proof
        Q->>T: Locate tracker by run ID and check format and kind
        Q->>Q: Validate transition prerequisites
        alt Build transition
            Q->>E: Select latest applicable receipts for current target
            Note over Q,E: Gate recording and completion recheck merge proof
            opt Lane or merge recording can supply missing proof
                Q->>D: Deploy current target and group checks by service
                D->>D: Prewarm eligible steps or execute ordinary checks
                D->>E: Persist a separate receipt for each claim
                Q->>E: Recheck applicable receipts
            end
        else Review decision requiring a receipt
            Q->>E: Validate cited review receipt or merge-credited finding receipt
        else Review decision using a live pin or eligible plan citation
            Q->>T: Verify the plan matches the gated snapshot
            Q->>Q: Check the pin or citation against the decision rules
        end
        alt Prerequisites and proof satisfied
            Q->>T: Save accepted transition with revision check
        else Prerequisites or proof missing
            Q->>Q: Refuse transition
        end
    else Close build
        Q->>T: Load tracker and check blockers for completion
        Q->>E: Recheck current merged proof when required
        Q->>T: Write report and save closed tracker
        Q->>Q: Refresh retained record copy
        Q->>D: Attempt post-save runtime cleanup
    end
    Q-->>S: Handler result
    S-->>C: Newline-delimited tool reply
```
*The tracker admits or resumes builds, resolves deployment targets, and rechecks applicable proof at gate recording and completion. OrbStack records observations rather than deciding transitions.*

## Where state lives and how writes are ordered

| Record | Location and role |
| --- | --- |
| Review tracker | `<base_dir>/review-run/tracker.json` holds review cycles, lane results, findings and gate state. Cycle artifacts and frozen review snapshots are local. An open review blocks replacement. When replacing a closed review, the server archives the old tracker, repoints its index entry, and moves cycle directories aside. |
| Build tracker | [`create_impl_run`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L6471-L6484) writes `<repo>/.spec-ralph/tracker.json` for a single-repo build. The tracker holds the plan hash, tasks, waves, lane progress, integration state and proof references. A single-repo build keeps lane, wave and gate output under `.spec-ralph/<run8>/`, separate from the tracker, report and worktrees. A workspace build keeps its tracker and artifacts under `<workspace>/.spec-ralph/runs/<run8>/`. |
| Global locator | `runs-index.json` maps run IDs to tracker paths and summary metadata. `loadRun` rejects unreadable trackers and verifies the file's run ID and kind. A corrupt index is quarantined rather than used as run state. |
| Workspace coordination | `<workspace>/.spec-ralph/state.json` summarizes builds and reviews and records repo reservations. Workspace creation reserves selected aliases under a lock before writing the tracker. Open claims block overlap, while disjoint builds can proceed. Closing releases claims; stale claims are pruned with a grace period for creation before the tracker appears. |
| Environment and evidence | `environments/` and `preflight/` hold approval and pass records. `orbstack/<run_id>/` holds deployment metadata and durable `E-…` receipts. These are separate from both the run locator and the tracker references to receipt IDs. |

**Retained build records.** The tracker also keeps a best-effort copy at `<state_dir>/records/<run_id>/tracker.json`. A report is copied alongside it only when its `- run:` line names that build. These are snapshots, not live state: `list_runs` can expose the copy as `record_path`, while tool calls still resolve the canonical tracker through the index. Creation and recorded merges refresh the copy. Build close writes the report and saves the canonical tracker before refreshing the retained copy and sweeping runtime deployments; closing the gate review may trigger its own cleanup earlier. A copy failure is recorded on the live tracker when possible; it does not undo close. See [record storage](../../plugins/spec-workflow/review-tracker/server/run-records.mjs#L14-L70).

The packaged launcher puts the global stores under `REVIEW_TRACKER_STATE_DIR`. On direct Node launch without that override, approval and pass records still use the CLI's XDG/home state root, but the index and deployment store (including MCP preflight deployments) use the server directory. Standalone trials use the CLI root for their deployments too. Set the override consistently across both endpoints and the CLIs when they should share one store.

The promise queue serializes **handler execution for the same nonempty `run_id` in one process**. It does not serialize other runs, calls without a run ID, the two endpoints against each other, or post-handler work such as review-close cleanup. Across processes, the index and workspace registry have their own file locks. `saveRun` checks the on-disk revision under a per-tracker lock before replacing the file; on revision mismatch, reload before retrying. Locks can time out or break stale locks, and writers release only their own token. Tracker writes replace the file by renaming a temporary file. The locator, if changed, is written separately before tracker replacement. The bounded event history spills to `tracker-events-spill.jsonl` beside the tracker; if the append fails, the overflow stays in `tracker.json`. None of this makes tracker, locator, workspace, Git and Docker updates a single transaction. Workspace summary sync can fail without invalidating saved run state. See [Recovery](../operations/recovery.md) and [Multi-Repo Builds](../workflows/multi-repo-builds.md).

For an enrolled experiment, `saveRun` persists pending capture work with the tracker before draining it to the archive. `retry_experiment_capture` can drain pending work even after close, without replaying the workflow mutation. The archive is not a source of gate decisions. See [Experiment Capture](../operations/experiment-capture.md).

### Compatibility checks and creation-time policy

- **Server release:** `min_server_version` on creation checks the code loaded in the running process. Reinstalling does not update that process; start a fresh session to load the new server.
- **Saved state format:** New review and build trackers carry `tracker_format: 1`. The server checks exact equality when loading run state and before `saveRun` overwrites an existing tracker. Review creation also checks before replacing a closed review. Single-repo build creation checks an open tracker before resuming it, but can archive a closed tracker of any format without resuming it. Deployment tools also check the owning tracker when it can be found and read. Missing, older and newer stamps cannot be resumed or migrated by creation. The error names the file, the format and the recorded writer release when known; use the plugin version that created the run or start a new one. Do not edit the stamp to force a resume.
- **Build rules:** `rules: 2` pins approved recipe hashes and proof requirements at creation. Resuming a **format-compatible** open build with the same plan path and hash uses its saved rules and does not rerun the creation gate or consume a new pass. Resume can update `replan_after` and `unattended` when explicitly supplied; it does not replace the pinned recipe or proof contract. A format-compatible legacy build can resume without upgrading to rules 2. Resume validates its saved runtime configuration and refuses to add an OrbStack contract to a run that had none; a legacy rules path does not make an incompatible tracker format readable.

- **Test lifecycle:** [`test_lifecycle`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L6437-L6444) is a separate creation-time opt-in. Resume keeps the stored value, and a missing stamp counts as off. It enables stored reviewer-test handling and execution accounting, not rules-2 admission or proof exemptions. The shared deployment resolver passes the effective switch from the rules-2 parent when starting a wave-gate deployment; the deployment still belongs to the review run.

- **Plan adherence:** `plan_adherence` is a separate opt-in, not a tracker-format stamp or a synonym for rules 2. `create_impl_run` fixes it at creation; resume reports the saved value even if the caller requests the opposite. Creation, `impl_status` and the report expose the effective boolean, and `open_wave_gate` propagates the enabled flag to the review tracker. The [build creation test](../../plugins/spec-workflow/review-tracker/test/build-creation.test.mjs#L115-L160) checks that resuming with `false` leaves a previously enabled flag intact; the [gate creation handler](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L11193-L11201) passes the saved value to the review run.

## Orchestration suggests; build handlers decide

[orchestration.mjs](../../plugins/spec-workflow/review-tracker/server/orchestration.mjs) derives guidance from build state. `impl_status.next_actions` turns actionable `next` hints into `{tool, args, mechanical, why}` entries; a wait for a running lane is not a call. These are dispatcher inputs, not executed transitions. The replan signal counts consecutive defect-finding reviews of a task across lanes since its last `FIXED`; it defaults to two and can be disabled. The tracker returns the recent findings, not a judgment that they share a cause. Grouping them and supplying the shared rule in an `operator_note` is an orchestration decision, so a replan assignment is not mechanical. [Build handlers](../../plugins/spec-workflow/review-tracker/server/impl.mjs) enforce transition prerequisites and persist the result. For example, status hints and `close_impl_run` share `completeBlockers`; status cannot itself close a run. See [Build Waves](../workflows/build-waves.md).

[The unattended dispatcher](../../plugins/spec-workflow/review-tracker/bin/dispatch.mjs) starts its own tracker subprocess and talks to it over MCP stdio. It rereads `impl_status` to decide what to do, rather than keeping a second copy of the build plan. Mechanical assignments return worker commands; the dispatcher launches those commands detached and later calls the matching record tool. The worker's output is input to that call, not an accepted tracker transition. Nonmechanical decisions can go to a separate headless session; the dispatcher waits for it rather than making tracker calls concurrently with it.

```mermaid
sequenceDiagram
    participant D as Unattended dispatcher
    participant T as Tracker MCP server
    participant P as Persisted build tracker
    participant W as Companion lane worker
    D->>T: Read impl_status
    T->>P: Load saved build state
    T-->>D: Mechanical lane assignment hint
    D->>T: Call assign_lane_iteration
    T->>P: Save lane assignment
    T-->>D: Assigned attempt and worker command
    D->>W: Launch the command detached
    W->>W: Run iteration and write output
    D->>T: Poll impl_status
    T-->>D: Record hint when output is ready
    D->>T: Call record_lane_iteration
    T->>T: Validate the result and save an accepted transition
    T-->>D: Record result or refusal
```
*Assignment and recording are separate MCP calls, with status polling between them. Launching a worker does not record its outcome.*

## Review source scope and write boundaries

A standalone review that keeps its runtime contract captures its source baseline before writing the review directory or tracker. In a workspace, the plan’s `## Repos` selects the aliases; without that section, `runtime_repo` selects one workspace repo when supplied, otherwise the baseline spans the workspace. Registered nested checkouts under selected repos are included; a linked checkout uses its own initialized children, not those in the primary checkout. Outside a workspace, the baseline comes from `runtime_repo` or the Git root containing `base_dir`. The reviewed plan artifact is excluded from this source snapshot and is tracked separately by its own hash. Runtime fingerprinting refuses changed HEADs or changed snapshot contents; restore the source or start a new review. Wave-gate reviews instead resolve the parent’s current merged target. See [Plan Review](../workflows/plan-review.md).

**Plan-only fallback.** With runtime requested for a standalone `ralplan` review, `create_run` scans the selected repos before taking a snapshot. If every tracked or non-ignored untracked path is classified as documentation or workflow metadata, the review uses plan-text adjudication and attestation instead of OrbStack. The path-based classifier recognizes common documentation extensions, selected metadata names and workflow directories. This can work before the first commit. A nonmatching file or failed Git listing prevents the fallback; PR and wave-gate reviews do not take it. Creation, `get_run` and `status` expose `runtime_skipped: {reason, requested, repos, at}`. The requested configuration is retained for the record, not used to deploy or check claims.

Review creation checks an existing readable tracker’s format before writing review files and rechecks it under the index lock before adoption or replacement. The open-run check happens under that lock, after snapshot staging, and can repair a missing locator entry before refusing replacement. Moving old cycle directories is best-effort; a refusal or interrupted creation does not imply that no auxiliary files changed.

## Review gates use the defect ledger, not lane verdicts alone

A review assignment records both its dispatch sequence and the target it was sent to review; `record_result` carries that target into the result. Diff-scoped assignments inherit the frozen cycle target and its declaration sequence. Whole-artifact assignments bind the snapshot at dispatch. A result arriving after a fix is not enough to show the lane reviewed that fix: the target must have been declared after it. This ledger target is distinct from the deployment target. Runtime review deployments use `review:<cycle>:<snapshot>`; build deployments use a lane or merge key scoped to the corresponding attempt. A matching target key does not replace the source fingerprint check.

[The gate model](../../plugins/spec-workflow/review-tracker/server/gate-model.mjs) derives a defect view across original reports, duplicates and carried findings. In a consensus review, adopting a must-fix is not the same as resolving it: the fix must land and a non-author lane must attest `FIXED` after the reports it addresses. A later report can put the defect back on the board. A stale CRITICAL attestation blocks on the gated revision; a stale MAJOR attestation is reported separately. The model supplies finding-level holds, while the [server](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) applies lane quorum and mode rules. Neither a lane verdict nor a receipt can substitute for that gate calculation.

## Boundary with environment qualification and deployment

[Build admission](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L5539-L5566) combines runtime coverage with `newRulesProblems` for rules-2 builds. Dry-run admission collects configuration problems without requiring an existing pass; actual creation checks for matching passes once the other checks are clear. If admission finds a linked spec, it also validates contract and assumption blocks and checks that plan pins cover the contract obligations without citing unknown clauses.

[Approved Environments](approved-environments.md) covers recipe approval, preflight execution, Compose normalization and snapshot construction. The tracker boundary is:

1. **Qualify then create.** The environment CLIs own approval: [approve-environment](../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs) asks for terminal confirmation, and a [standalone trial](../../plugins/spec-workflow/review-tracker/bin/check-environment.mjs) can record approval with explicit `--approve` but does not issue a build pass. No MCP tool writes an approval. [`preflight_impl_run`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L6775-L6788) checks the proposed build, including each repo's approval and base-tip alignment; rules-2 creation refuses caller setup and Compose overrides and leaves property checks to `spec-guard`. MCP preflight reserves fresh pass generations before validation and writes passes only after successful checks and teardown and a recipe/HEAD recheck. `create_impl_run` rechecks approved plan bytes and requires passes matching recipe hashes, base commits, `path_env`, repo set and verification policy. With default verification probing, the pass also binds the plan/check contract and baseline records; bypassing probing requires an explicit reason and does not bypass environment preflight. If any runtime check declares prerequisites, the pass still binds the check contract even when Verification probing is bypassed. Successful creation consumes the passes and pins the environment and proof reasons in the tracker. To resume a compatible open build, call `create_impl_run` directly: `preflight_impl_run` reserves generations before it detects a resume, and its `{ready: true, resume: ...}` response does not issue a replacement pass.
2. **Resolve the target, then deploy.** [`start_deployment`](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs#L6810-L6833) requires an open run with a runtime contract. The tracker resolves a lane attempt, merged wave or review target and uses the same recipe resolver as automatic build checks. Rules-2 builds use currently approved recipes from the original repos, matching their creation hashes; approving different bytes does not change the run contract. A wave-gate review uses its rules-2 parent's original repositories and pinned recipe hash, but starts the deployment under the **review run ID**, against the current merged source under a review target key. Standalone reviews resolve approval from their own target repositories instead. Non-strict reviews can use legacy Compose discovery or supplied sources only if no target repo has an approved recipe; partial approval or an unusable approved union is not a fallback. The [OrbStack store](../../plugins/spec-workflow/review-tracker/server/orbstack.mjs#L1194-L1207) records a source fingerprint and refuses startup if the worktree changed while the snapshot was taken. It records the normalized model digest and marks the deployment `ready` only after Compose startup succeeds and, for approved recipes, every listed service is confirmed running and healthy.
3. **Collect receipts, then validate proof.** `run_claim_check` records an outcome and the run, deployment, target, source and recipe identities. A direct assertion needs one healthy service container, exit zero and the exact expected stdout line. A detected zero-test run or reported test failure blocks the receipt even if the command exits zero. Automated build Verification can also compare recognized failures against the captured base baseline. Build recording can run configured checks for missing proof. [Build receipt selection](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L3110-L3146) takes the latest applicable receipt by finish time. The [OrbStack store](../../plugins/spec-workflow/review-tracker/server/orbstack.mjs#L2006-L2025) filters by run, target, and current HEADs **and** contents; the build handler then applies any required manual procedure and, for rules-2 builds, the current approval matching the creation-pinned hash. The latest-receipt rule applies to legacy builds with a saved runtime contract too, but the creation-pinned approval hash filter is specific to rules 2. A newer applicable blocked or contradicted result displaces a prior pass; a newer receipt from another attempt, source, or otherwise ineligible deployment does not. At lane recording, when the task’s own checks and applicable reproduction checks pass with no wrong-code failures, and every unproven required claim has an applicable `blocked` receipt, the handler can record a container-check failure. Missing, foreign or contradicted proof instead refuses that transition; it is not a recorded failed iteration. Review adjudication instead checks a cited `E-` ID: adoption normally uses verified evidence, refutation contradicted evidence, and `FIXED` normally replays the baseline service and argv with a different observation. A `finding_checks` entry on `record_wave_gate` can become a check for the fix task. For a wave-gate `FIXED` attestation, `gateFindingCheck` accepts a verified parent-build receipt only if a wave merge credited its ID for that finding, the receipt itself names the same claim and has outcome `verified`, and its source fingerprint matches the gated source. Target resolution refuses a gate snapshot that differs from the parent's current merge revision. User rulings and current-plan pin obligations remain separate.

Rules-2 builds require coverage for acceptance criteria, pins, Verification entries and steps without a check of their own (including steps covered only by a shared criterion on newly stamped builds). Verification commands have generated `check-…` IDs; unchecked steps use task IDs. Automatic definitions specify the service, expected line, observation and either argv or a supported structured Vitest runner and file list. Manual definitions describe how to obtain a receipt and are not evidence themselves; manual Verification cannot be configured as an automatic check. A structured manual procedure matches the receipt’s service, argv, expected line and observation, and requires the named artifact and its digest when specified. Legacy procedure strings do not add a field-level receipt filter. [`create_impl_run`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L4880-L4889) accepts a nonblank operator `unprovable` reason for a known claim instead of an automatic check or a manual procedure. The saved reason exempts that claim from the runtime receipt requirement. The report labels excused claims **not shown locally**, not verified. Final-phase manual receipts need not be present on lane targets; completion checks them on the merged target.

A deployment ID belongs to the run that started it. If a manual check names a deployment from another run, the refusal identifies the owner when found and directs the caller to start a deployment under the intended run ID. OrbStack [writes the receipt before adding the diagnostic tail](../../plugins/spec-workflow/review-tracker/server/orbstack.mjs#L1927-L1944): a blocked or contradicted manual check can return redacted stdout and stderr, but that tail is not stored in the receipt.

**Original-base deployments.** To check an original base rather than a candidate, call `start_deployment` under the build run ID with `base_sha`. With `task_id`, a base from a wave in which that task had a lane is also eligible. This is not a review-run operation and cannot be combined with `lane_id`. The resolver materializes detached worktrees and uses a `base:<base_sha>` target, so those receipts cannot satisfy proof for a lane or merge target.

### How a deployment gets its recipe and run ID

```mermaid
sequenceDiagram
    participant S as Tracker handler
    participant R as Shared deployment resolver
    participant A as Approval store
    participant D as OrbStack store
    S->>R: Pass the resolved lane, merge, review or build base target
    Note over S,R: Build branches shown for rules-2 builds
    alt Rules-2 build
        R->>A: Read approval from the original build repos
        R->>R: Require the creation-pinned hash
    else Wave gate of a rules-2 build
        R->>A: Read approval from the parent's original repos
        R->>R: Require the parent's creation-pinned hash
    else Standalone review or legacy wave gate
        R->>A: Look up approval in the review target repos
        R->>R: Allow legacy sources only if all approvals are absent
    end
    alt Source accepted
        R->>D: Start on resolved target under requesting run ID
    else Source refused
        R-->>S: Return error without starting a deployment
    end
```
*For a wave gate, the parent can supply the recipe policy and merged source without owning the deployment or its receipts.*

### Batching automatic runtime checks

The [automatic check handler](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L3164-L3212) validates all selected definitions before starting a deployment. It groups them by service, runs service groups concurrently, and records checks in order within each group. A batch lives in memory for that execution, not in the tracker or across deployments.

[Runtime proof batching](../../plugins/spec-workflow/review-tracker/server/runtime-proof-batch.mjs#L140-L205) recognizes structured Encore/Vitest and PHP checks and a narrow set of command patterns, including Playwright claim wrappers. Artifact checks, baseline-delta checks, non-verified verdicts, and unrecognized commands use ordinary execution; a Playwright wrapper that fails the digest or directory probe also falls back to the original command. Batch reuse is scoped to the deployment fingerprint, service and step. OrbStack still [writes one receipt per claim](../../plugins/spec-workflow/review-tracker/server/orbstack.mjs#L1626-L1728), with per-file or per-pin proof and reuse references where applicable. A missing or failed step blocks that receipt. Sharing test execution does not share gate credit: the tracker still selects applicable receipts for the current target. See [Build Evidence](../workflows/build-evidence.md).

### Replaying a build check on a new target

For a missing claim with neither an automatic check nor a manual procedure, lane and merge recording can replay the newest eligible verified receipt previously cited as proof for that claim in lane history or a wave merge. Uncited receipts and reproduction receipts do not seed replays; rules-2 builds also require the current creation-pinned approval hash. The tracker revalidates the saved check definition and runs it in the same deployment as configured checks. The result is a fresh receipt on the current target. The ordinary executor records `replayed_from`; the decomposed batch path records step proofs and reuse instead. The old receipt supplies the command, not proof for the new revision.

If there is no eligible seed and no applicable receipt, the refusal gives `start_deployment` before the `run_claim_check` steps. A blocked replay follows the normal lane failure rule above; at merge, it refuses the record and names the failed receipt. The [receipt selection and replay handlers](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L3010-L3187) implement these distinctions.

### Replacing a finding check

[`replace_finding_check`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L12156-L12240) is a build decision, not a way to credit a base receipt on a candidate. It requires paired receipts for the same procedure showing distinct observations on defective and fixed source. The original adoption source can be paired with a settled merge. Alternatively, an eligible original base can be paired with the owning task’s latest idle lane head or an eligible merged head. Before the gate settles, the merged-head route applies only if that finding’s own check failed in a recorded merge whose gate has not opened; use `retry_wave_verification` after replacement. The tracker records the decision and updates the check definition for subsequent verification.

### Plan pins, review receipts, and merge receipts

On a runtime plan review, `adjudicate` can adopt proposed behavior as a `runtime_obligation` rather than citing a deployment receipt. The pin must exist in the current gated plan: the tracker reads the artifact only if its hash matches the gated snapshot, and this path is not available to wave gates. Binding the pin clears the replay receipt. While the pin remains live, `FIXED` does not need an OrbStack receipt; `PARTIAL` and `NOT-FIXED` instead need an in-range citation such as `plan:42`. This is distinct from the plan-only fallback, which skips the runtime contract for the whole review. See [Plan Review](../workflows/plan-review.md).

An adopted finding on a standalone runtime plan review can also use a citation to the current plan for a fix verdict without a live pin. The current artifact must hash to the gated snapshot. A direct `attest` using this route must supply that snapshot; a recorded task is checked against its assigned snapshot. An answer about an older revision can require a fresh assignment, with an exception for a task assigned on a pin that remains live.

A plan line can also support **adoption** if every report of the defect is marked as coverage, including merged, repeated and reconciled reports. A plan line cannot reject a finding. This coverage restriction applies to adoption, not to a fix verdict on an already adopted finding.

A citation-backed `FIXED` stores the cited nonblank line text and its occurrence count, ignoring trailing whitespace. When the current plan matches the gated snapshot, the tracker rechecks these counts: moving a line does not invalidate it, but removing it or reducing its count does. Older attestations without saved line text only retain credit on their original snapshot. For a must-fix defect, a lost citation prevents fallback to earlier verdicts: a qualifying verdict must follow the lost one. If the artifact does not match the gated snapshot, runtime status blocks credit for a citation-backed verdict and directs the caller to `gate_status`.

Otherwise, a cited review receipt is normally checked against the current target and source. A PR-stage `CONFIRM` or `REFUTE` without a receipt is stored as a read attestation, not evidenced corroboration. A wave gate can instead accept a verified finding receipt from the parent build, but only when a wave merge credited that very receipt for the finding and it matches the gated source.

### Re-attesting a carried finding

A normal runtime `FIXED` attestation cites a `contradicted` receipt for the finding on the current review target. The service and argv must exactly match the adoption receipt, and the new expected stdout line must differ. Re-adopting an already adopted finding that has not been reported again keeps its replay receipt. If the original command prints only while the defect exists, use `adjudicate` with `disposition: "ADOPTED"`, `force: true`, a note, `rebaseline: true`, and a verified receipt from a command that prints the observed state both before and after the fix. Take that replacement baseline on the defective revision, not the fixed head. A finding bound to a live plan pin has no replay receipt to replace.

If the baseline and replay are on the same source and show the same line, repeating the replay does not demonstrate a fix. The refusal identifies the baseline and, for a wave gate, lists qualifying merge-recorded finding-check receipts when available. Cite one of those parent-build receipts instead; a lane receipt or an uncredited receipt is not a substitute. See the [attestation diagnostic](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs#L3117-L3130) and the [parent receipt eligibility check](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs#L1513-L1533).

### Host results, container baselines, and receipts are different records

- **Host results** come from lane and merge runners. The tracker judges host Verification against the saved host baseline where applicable. For versioned baselines it checks the saved log digest, compares recognized failures, and uses the toolchain fingerprint for environment compatibility; dependency changes can be reported without making an old failure new.
- **Container baselines** come from preflight probes of active Verification obligations on the base commit. Creation copies the records into the run, so a later preflight does not redefine an open build’s baseline. Automatic container Verification compares active obligations against the baseline for that claim and base commit; deferred obligations are judged absolutely when run. Bypassing probing leaves no baseline to excuse a recognized failure.
- **Run receipts** record observations on a particular deployment target. Neither a passing host result nor a captured container baseline proves a candidate’s runtime claim: the tracker still needs an applicable receipt unless the claim has an explicit proof exception.

[`record_wave_gate`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L11705-L11712) rechecks claims credited by a passing merge before recording the gate, even on the no-review path. [`close_impl_run`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L14178-L14203) with `outcome: "complete"` uses the same `completeBlockers` calculation as status guidance to revalidate the latest integration revision and check environment where applicable. It also requires the latest applicable receipts on the merged target, including for claims credited at merge and final-phase manual checks. A receipt ID saved by the merge does not freeze the result: a later applicable blocked receipt can prevent completion. Unfinished work, failing or deferred checks, conflicts, a non-`OPEN` gate, and publication holds can also block completion. A ready deployment or an old receipt cannot substitute for these checks.

**The report records proof, but does not grant it.** The rules-2 [`Proof` section](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L13858-L13881) lists excused claims under **Not shown locally** and shows each criterion with its recorded receipt and merge revision, or **no proof recorded**. Final manual evidence takes precedence over the last merge’s saved receipt for the same criterion. If any Verification obligation is waived, the report separately lists the obligations currently classified as verified. Completion still uses the live receipt and blocker checks above.

**Cleanup is separate from the verdict.** Failed startup, automatic checks and run close attempt teardown, including the build's gate deployments on build close. [Build close saves the closed tracker before attempting runtime cleanup](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L14215-L14220). A failed `down` leaves source and Compose state for retry. Successful teardown persists `stopped` before removing the copied source. If source deletion fails, a retry only attempts deletion and does not rerun Compose. Deployment metadata, the Compose model, and receipts survive. A cleanup failure need not undo a recorded close. Use `get_deployment_status` to inspect and `stop_deployment` against the same store to retry. Preflight teardown failure prevents a pass and returns the state root, run ID and deployment ID for recovery.

## Focused regression tests

The assigned `test/realign-e2e.test.mjs` path is absent from this checkout; the focused suites below are the regression references for this page.

The [schema and protocol suite](../../plugins/spec-workflow/review-tracker/test/schema-and-protocol.test.mjs) compiles the published tool schemas under strict Ajv and exercises stdio dispatch. The [build creation suite](../../plugins/spec-workflow/review-tracker/test/build-creation.test.mjs) covers approval, preflight and runtime coverage refusals, as well as preserving `plan_adherence` on resume. The [review lifecycle suite](../../plugins/spec-workflow/review-tracker/test/review-lifecycle.test.mjs) covers the plan-text runtime fallback. The [deployment and preflight suite](../../plugins/spec-workflow/review-tracker/test/deployments-and-preflight.test.mjs) covers refusal of a Compose override when an approved recipe exists and retrying failed teardown.
