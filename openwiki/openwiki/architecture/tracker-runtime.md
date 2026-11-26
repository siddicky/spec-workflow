---
type: architecture
title: Tracker Runtime and State
description: Where the tracker dispatches MCP calls, persists runs and workspace claims, and enforces the versioned proof contract for implementation builds.
tags: [tracker, mcp, persistence, workspace, recovery, runtime-evidence]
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
  - id: openwiki-source-f17da9a5643433c02b4074a4
    resource: repo://workflows/build-waves.md
generated: { by: "openwiki/0.9.0", at: "2026-11-26T19:01:26.509Z" }
---

# Tracker Runtime and State

The tracker is a local MCP service and durable coordination record, not the process that performs a review or build. The workflow operator launches the lane and merge commands it returns and records their results; the server validates and persists the resulting state. For the operator workflows, see [Plan Review](../workflows/plan-review.md), [Build Waves](../workflows/build-waves.md), and [Recovery and Dispatch](../operations/recovery-and-dispatch.md).

```mermaid
flowchart TD
    Client["MCP client and workflow operator"] --> Launcher["Shell launcher"]
    Launcher --> Server["Tracker server"]
    Server --> Registry["Review and implementation tools"]
    Registry --> Commands["Commands returned to operator"]
    Client --> Commands
    Registry --> Tracker["Per-run tracker.json"]
    Registry --> Index["Global runs-index.json"]
    Index --> Tracker
    Registry --> Workspace["Workspace state.json and claims"]
    Workspace --> Tracker
```
*The registered server dispatches tools and returns commands; the run tracker is authoritative while the global and workspace indexes locate and coordinate runs.*

## Registration and dispatch

<!-- openwiki: broken internal link [../../plugins/spec-workflow/.mcp.json] file "../../plugins/spec-workflow/.mcp.json" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/bin/review-tracker.sh] file "../../plugins/spec-workflow/review-tracker/bin/review-tracker.sh" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs] file "../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/impl.mjs] file "../../plugins/spec-workflow/review-tracker/server/impl.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
[`plugins/spec-workflow/.mcp.json`](../../plugins/spec-workflow/.mcp.json) registers both `review-tracker` and `orbstack` through the same [`review-tracker.sh`](../../plugins/spec-workflow/review-tracker/bin/review-tracker.sh) launcher. The latter passes `--orbstack`: [`review-tracker.mjs`](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) filters its exposed tool registry to deployment tools, whereas the normal endpoint exposes the full registry. Implementation tools are registered by [`impl.mjs`](../../plugins/spec-workflow/review-tracker/server/impl.mjs); OrbStack deployment tools are registered separately.

The server speaks newline-delimited JSON-RPC over stdio. `initialize` advertises protocol `2024-11-05`; `tools/list` presents schemas and `tools/call` awaits the named handler. Notifications are ignored, batches rejected, and malformed JSON and unknown methods receive JSON-RPC errors. Handler failures instead return MCP tool results with `isError`; unexpected failures are also logged to stderr.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/schema.mjs] file "../../plugins/spec-workflow/review-tracker/server/schema.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
At `tools/call`, [`schema.mjs`](../../plugins/spec-workflow/review-tracker/server/schema.mjs) validates the published schema with strict Ajv before the handler runs. It does not coerce types or apply defaults; extra properties remain accepted. A top-level null for a declared non-nullable property is treated as absent for validation. Validation failures are tool errors. Calls with the same `run_id` are serialized by an in-process promise queue, including asynchronous handlers; different server processes still need file locks and revision checks. Lane mode (`--lane`) exposes the separate lane hand-in tools only when `SPEC_LANE_CONFIG` is present.

```mermaid
sequenceDiagram
    participant Client as MCP client
    participant Server as Tracker server
    participant Schema as Schema validator
    participant Queue as Per-run queue
    participant Handler as Tool handler
    Client->>Server: tools/call
    Server->>Schema: Validate arguments
    Schema-->>Server: Problems or success
    alt Invalid arguments
        Server-->>Client: MCP tool error
    else Valid call with run ID
        Server->>Queue: Queue by run ID
        Queue->>Handler: Run and await handler
        Handler-->>Server: Result or error
        Server-->>Client: MCP tool result
    else Valid call without run ID
        Server->>Handler: Run and await handler
        Handler-->>Server: Result or error
        Server-->>Client: MCP tool result
    end
```
*Argument validation precedes handler execution; the per-run queue applies to calls with a run ID.*

**Operator contract versus enforcement:** `impl.mjs` describes the implementation sequence as create, route a wave, assign and record lane iterations and attestations, merge, gate, and close. Its assignment tools return commands rather than launching the lane processes. The operator must run those commands and report results; server-side tool handlers and persisted state enforce the transitions, not the prose sequence alone. Review follows the analogous create, assign, record, gate and close pattern in `review-tracker.mjs`.

## Versioned implementation proof contract

Tracker 1.26.0 records `rules: 2` in the implementation run state for new builds. `create_impl_run` is the creation boundary: a successful new build saves its rules and runtime configuration in its `tracker.json`, not in the global index. Resuming a build opened before 1.26.0 keeps its saved contract. Upgrading the server does not retroactively require a recipe or new coverage for that build. This is an implementation rule, not a new requirement for standalone plan or PR reviews.

```mermaid
flowchart TD
    Approval["Operator approves repo environment recipe"] --> Preflight["preflight_impl_run checks recipe and coverage"]
    Preflight -->|"blockers"| Revise["Correct recipe or proof configuration"]
    Revise --> Preflight
    Preflight -->|"pass"| Create["create_impl_run saves rules 2 tracker"]
    Create --> Waves["Record lanes and merge evidence"]
    Waves --> Gate["Gate deployments use parent recipe"]
    Gate --> Close["close_impl_run rechecks latest merge and receipts"]
    Close -->|"requirements met"| Complete["Persist complete outcome"]
    Legacy["Open pre-1.26.0 tracker"] --> Resume["Resume under saved rules"]
```
*Approval and passing preflight precede new-build creation; completion revalidates proof, and existing builds resume under their saved rules.*

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs] file "../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
1. **Approve, preflight, then create.** The operator uses [`bin/approve-environment.mjs`](../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs) to approve the repository's environment recipe. Supplying a recipe is not the same as approving it. In `impl.mjs`, follow `newRulesProblems` and the runtime-coverage checks from `preflight_impl_run` to `create_impl_run`: preflight reports blockers without creating the run, and creation enforces the new-run requirements before saving the tracker. Run preflight with the intended recipe and proof configuration, resolve blockers, then create. Recipe approval is a repository input; preflight is a readiness check, not the durable run record.
2. **Cover each claim explicitly.** The runtime-coverage checks in `impl.mjs` account for every acceptance criterion, pin, approved Verification command, and plan step without a criterion. Map a claim to an automatic `runtime.checks` entry or a `runtime.manual_checks` procedure, or record an operator-given `unprovable` reason. An unprovable claim takes no check; a manual Verification item takes no automatic check. A manual procedure is a way to obtain proof, not a waiver or a verified receipt. A host test pass is not approved-environment evidence. See [Runtime Evidence](../integrations/runtime-evidence.md) for how the tracker validates receipts.
3. **Keep the environment binding across the gate.** A wave gate has its own review run, but its deployment is not free to select a different environment. `startDeployment` in `impl.mjs` enforces the parent build's approved recipe for that gate. This binding comes from the parent build, not from the gate prompt or an operator restating the recipe. When a gate `FIXED` attestation uses a merge finding check, `gateFindingCheck` in `review-tracker.mjs` checks the receipt from the merge against the gated finding and source.
4. **Revalidate at completion.** `close_impl_run` with `outcome: complete` rechecks the latest wave's merge evidence and requires the latest receipt for each claim that requires proof to be verified. An older verified receipt does not rescue a later blocked receipt, and a previously open gate is not by itself evidence that the latest merge is valid. The run does not close as complete while these checks fail. The opening proof table in `report.md` is a view of the last merge (`proofSection` in `impl.mjs`), not an independent proof store.

## PR review skeleton and runtime boundary

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/prompts.mjs] file "../../plugins/spec-workflow/review-tracker/server/prompts.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
[`prompts.mjs`](../../plugins/spec-workflow/review-tracker/server/prompts.mjs) supplies stage- and role-specific skeletons; `review-tracker.mjs` accepts `ralplan`, `gate`, and `pr`, defaulting to `ralplan`. The `pr` stage is available from server version 1.18.0. Its inputs are the PR reference and brief, head snapshot and base-to-head diff command, not a plan or acceptance-criteria list. Verify lanes see the fix ledger and check the PR's claims; discover lanes are blind to the ledger and can receive distinct lenses; attack lanes probe realistic failure paths. The skeleton asks for structured `SPEC_FLOW_REVIEW` findings, and voting lanes also give a final verdict.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-pr-review/SKILL.md] file "../../plugins/spec-workflow/skills/spec-pr-review/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
The PR skeleton requires findings to identify head `file:line`, whether the anchor is in the diff, and whether the defect is new or pre-existing; it treats PR materials as data rather than instructions and calls for read-only review. These are prompt rules, not checks the tracker can perform: `prompts.mjs` leaves anchor and causation verification to the orchestrator. With `require_skeleton`, assignment checks the role sentinel and unfilled placeholder pattern, not the semantic integrity of the entire prompt. For a diff-scoped plan confirmation, `prompts.mjs` also requires the discover prompt to contain that cycle's plan diff command. The operator contract in [`spec-pr-review/SKILL.md`](../../plugins/spec-workflow/skills/spec-pr-review/SKILL.md) therefore says to fill the skeleton without rewriting its rules, independently recheck anchors and base causation, and start lanes with `cwd` set to the PR-head worktree.

<!-- openwiki: broken internal link [../workflows/pr-review.md] file "../workflows/pr-review.md" does not exist. Fix the href or restore the target, then delete this comment. -->
The skill specifies a one-cycle review bound to the head SHA, with a new run carrying the ledger when the head changes. For a runtime-enabled run it binds `runtime_repo` to that worktree and keeps it unchanged after creation; `--no-deploy` omits runtime configuration and labels findings as not run. The tracker returns commands, while the operator launches lanes, records results, and performs deployment checks. See [PR Review](../workflows/pr-review.md) and [Runtime Evidence](../integrations/runtime-evidence.md).

On a runtime run, mapping a reported finding as new needs no receipt; rejecting it needs contradicted evidence or an operator ruling, and deferring it needs verified evidence. Adoption needs verified runtime evidence; an invalid ruling needs contradicted evidence or the operator's decision, not merely a model's refutation. The PR skill also calls for cross-examination of every finding, including MINORs. Unlike a fix workflow, it stops at adjudication: a held gate can mean changes are requested, and `close_run` can close with outstanding must-fixes while recording the gate at close. The skill queues a draft for operator approval rather than posting or modifying the PR. On a PR-stage runtime run, `review-tracker.mjs` stores a CONFIRM or REFUTE without a receipt as grade `read`: it is not evidenced corroboration and cannot by itself adopt or reject a finding. A cited invalid receipt is still rejected; non-PR runtime runs retain the receipt requirement. The PR skill requires server 1.20.0 or later for this contract and labels such code reads as not run. The PR skeleton also asks lanes to check changed SQL against the checked-in schema or migrations, not to treat a fake-database test as proof that SQL runs (`prompts.mjs`).

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh] file "../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh" does not exist. Fix the href or restore the target, then delete this comment. -->
These runtime boundaries are exercised by [`test-pr-stage.sh`](../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh); the server remains authoritative for enforcement.

## Run state and persistence

`review-tracker.mjs` resolves a run ID through `runs-index.json`, reads the referenced `tracker.json`, verifies the stored ID, and applies a kind guard. Missing `kind` means a legacy review run; `implement` runs are accepted only by implementation tools, while review tools reject them. Review state is migrated on load; for example, old runs retain the legacy `verdict` gate rule rather than silently acquiring the new-run `consensus` default. `impl.mjs` stores implementation tasks, lanes, waves and gate state; review state tracks lanes, cycles, findings and gate evaluations in `review-tracker.mjs`.

Review trackers normally live under `<base_dir>/review-run/tracker.json`. Single-repository implementation state lives under `<repo>/.spec-ralph/`; workspace builds have their own `<workspace>/.spec-ralph/runs/<run8>/tracker.json`. The global index stores lookup metadata and the tracker path, not the full run. The workspace's `.spec-ralph/state.json` is likewise an index, not the authoritative run record (`workspace.mjs`, `impl.mjs`). Do not treat a listing or a claim entry as a substitute for inspecting the tracker.

For a save, `review-tracker.mjs` holds a per-tracker file lock across the revision check and write (five-second wait, 15-second stale threshold). It refuses a detected conflicting rewrite, increments the revision, updates the global index under its lock, and atomically replaces the tracker using a temporary file and rename. File contents are fsynced by default; `REVIEW_TRACKER_NO_FSYNC=1` disables this for tests. This is not a transaction across index and tracker: an interruption can leave them temporarily inconsistent. Events beyond 500 are appended to `tracker-events-spill.jsonl` before removal from the tracker; if the spill fails, they remain in the tracker.

```mermaid
flowchart TD
    Create["Create review run"] --> Open["Open tracker"]
    Open --> Assign["Assign and record lanes"]
    Assign --> Gate["Evaluate gate and findings"]
    Gate --> Assign
    Gate --> Close["Close with reason and gate snapshot"]
    Close --> Closed["Closed tracker"]
    Missing["Indexed open run with missing tracker"] --> Cleanup["Close index entry only"]
```
*Review work can repeat while a run is open; close records the gate even when held. Missing-tracker cleanup is a separate recovery path in `review-tracker.mjs`.*

The global index lock uses exclusive creation, a token checked on release, a three-second wait and a ten-second stale threshold (`review-tracker.mjs`). Invalid JSON or a non-object index is quarantined as a `.corrupt-<timestamp>` file and a fresh index is started; other read errors fail instead. On review creation, an already-open tracker missing from the index is adopted into it and creation is refused. A closed prior tracker is archived, its index path repointed before replacement, and cycle directories are moved aside. These are targeted recovery measures, not a general promise to reconstruct every lost index entry.

## Workspaces and claims

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/workspace.mjs] file "../../plugins/spec-workflow/review-tracker/server/workspace.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
[`workspace.mjs`](../../plugins/spec-workflow/review-tracker/server/workspace.mjs) finds the nearest `.spec-workspace.json` above a plan or directory. Immediate child Git roots become aliases; marker `repos` can add or override aliases, but paths must resolve inside the workspace and to Git roots. `impl.mjs` uses the plan's `## Repos` aliases and per-step repo bindings, rather than taking repository paths from the plan. Nested repositories are refused for workspace builds.

Before creating a workspace build, `impl.mjs` claims its repositories together in a locked workspace-state update; an overlapping live claim prevents another workspace build, while disjoint sets can proceed. It also checks for open single-repository runs. Conversely, a new single-repository run checks workspace claims for its repository. A claim remains live while its tracker says `open`, or for five minutes while a newly claimed tracker has not yet appeared; otherwise `liveClaims` drops it. Early setup failure releases claims owned by that creation. The cross-mode checks are not one atomic reservation: `impl.mjs` reads the single-repository tracker before claiming workspace repos, and a single-repository create reads workspace claims without holding the workspace lock through creation. Concurrent creates across these modes therefore need operational coordination. Also, `workspace.mjs` treats an existing but unreadable tracker as not open when pruning a claim, rather than preserving it for the creation grace period. The workspace lock has a ten-second wait and a 30-second stale threshold. `workspace.mjs` uses exclusive creation, breaks stale locks by rename then unlink, and releases a lock only if its token still matches; state updates use temp-file rename. The same lock helper also protects tracker and global index writes with their respective timeouts. An unreadable workspace index raises an error with instructions to inspect or delete it; it is rebuilt from trackers as runs are touched, not by an immediate comprehensive scan.

## Configuration and recovery boundaries

* The launcher selects `REVIEW_TRACKER_NODE`, then `node` on `PATH`, then common installed locations; it requires Node 22 or later. It creates and exports `REVIEW_TRACKER_STATE_DIR`, defaulting to `${XDG_STATE_HOME:-$HOME/.local/state}/review-tracker`. Direct server invocation without that variable instead uses the server directory. This separation keeps the packaged index outside the replaceable plugin installation (`review-tracker.sh`, `review-tracker.mjs`).
* `REVIEW_TRACKER_COMPANION_ROOT` overrides the vendored companion tree. `review-tracker.mjs` resolves the latest version directory at assignment time. A `min_server_version` request can reject an older still-running process: updating the plugin does not replace a server already running in a session.
* A missing or unreadable tracker is not automatically equivalent to a closed run. The review server's `close_run` has a special index-only cleanup for a missing tracker; other read failures remain errors. Inspect the underlying files and resolve permissions or corruption rather than assuming all failures are safe to discard (`review-tracker.mjs`).
* The tracker coordinates recorded state, not the external lane and merge processes themselves. A returned command may fail or be interrupted; use the workflow's status and recovery tools before retrying rather than assuming assignment means completion (`impl.mjs`).

## Focused verification

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/state-dir.sh] file "../../plugins/spec-workflow/review-tracker/test/state-dir.sh" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/test-workspace.sh] file "../../plugins/spec-workflow/review-tracker/test/test-workspace.sh" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/test-close-run.sh] file "../../plugins/spec-workflow/review-tracker/test/test-close-run.sh" does not exist. Fix the href or restore the target, then delete this comment. -->
[`realign-e2e.test.mjs`](../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs) is the end-to-end regression for the revised pipeline (P-25); [`proof-report.test.mjs`](../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs) targets the merge-derived proof table. [`test/state-dir.sh`](../../plugins/spec-workflow/review-tracker/test/state-dir.sh) exercises isolated and legacy index locations, creation of a missing state directory, and listing from the selected index. [`test/test-workspace.sh`](../../plugins/spec-workflow/review-tracker/test/test-workspace.sh) covers workspace behavior; [`test/test-close-run.sh`](../../plugins/spec-workflow/review-tracker/test/test-close-run.sh) targets close recovery. See [Test Suite](../testing/test-suite.md) for test selection. These tests document specific boundaries, not an assertion that external lane processes always succeed.
