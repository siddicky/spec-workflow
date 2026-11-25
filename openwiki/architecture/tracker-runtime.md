---
type: architecture
title: Tracker Runtime and State
description: How the review-tracker MCP server dispatches review and implementation work, persists runs, and coordinates workspace claims and recovery.
tags: [tracker, mcp, persistence, workspace, recovery]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-25T18:39:58.657Z
sources:
  - id: openwiki-source-85272c0d19b17d10c89f17c1
    resource: repo://plugins/spec-workflow/.mcp.json
  - id: openwiki-source-fca918fe3996ebc9dd969a7e
    resource: repo://plugins/spec-workflow/review-tracker/bin/review-tracker.sh
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-c83c0c761a4bb47ab4a27be8
    resource: repo://plugins/spec-workflow/review-tracker/server/prompts.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-9a9205628d56d539b546e50b
    resource: repo://plugins/spec-workflow/review-tracker/server/schema.mjs
  - id: openwiki-source-0c4efbe2ba806ad39800e339
    resource: repo://plugins/spec-workflow/review-tracker/server/workspace.mjs
  - id: openwiki-source-64bff691ac30a042d05e2f79
    resource: repo://plugins/spec-workflow/review-tracker/test/schema.test.mjs
  - id: openwiki-source-b09c6f86d4a10e6f444c4757
    resource: repo://plugins/spec-workflow/review-tracker/test/state-dir.sh
  - id: openwiki-source-d0769e9116a21b62e39f7fcd
    resource: repo://plugins/spec-workflow/review-tracker/test/test-close-run.sh
  - id: openwiki-source-bd4901b49f86573fdee11240
    resource: repo://plugins/spec-workflow/review-tracker/test/test-pr-stage.sh
  - id: openwiki-source-23d65fa44eb076b792ff6ab9
    resource: repo://plugins/spec-workflow/skills/spec-pr-review/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-25T18:39:58.657Z" }
---

# Tracker Runtime and State

The tracker is a local MCP service and durable coordination record, not the process that performs a review or build. The workflow operator launches the commands it returns and records their results; the server validates and persists the resulting state. For the detailed operator workflows, see [Plan Review](../workflows/plan-review.md), [Build Waves](../workflows/build-waves.md), and [Recovery and Dispatch](../operations/recovery-and-dispatch.md).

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
*The registered server dispatches tools and returns commands; the run tracker is authoritative while the global and workspace indexes locate and coordinate runs.* Sources: `review-tracker.mjs`, `impl.mjs`, and `workspace.mjs`.

## Registration and dispatch

[`plugins/spec-workflow/.mcp.json`](../../plugins/spec-workflow/.mcp.json) registers both `review-tracker` and `orbstack` through the same [`review-tracker.sh`](../../plugins/spec-workflow/review-tracker/bin/review-tracker.sh) launcher. The latter passes `--orbstack`: [`review-tracker.mjs`](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) filters its exposed tool registry to deployment tools, whereas the normal endpoint exposes the full registry. Implementation tools are registered by [`impl.mjs`](../../plugins/spec-workflow/review-tracker/server/impl.mjs); OrbStack deployment tools are registered separately.

The server speaks newline-delimited JSON-RPC over stdio. `initialize` advertises protocol `2024-11-05`; `tools/list` presents schemas and `tools/call` awaits the named handler. Notifications are ignored, batches rejected, and malformed JSON and unknown methods receive JSON-RPC errors. Handler failures instead return MCP tool results with `isError`; unexpected failures are also logged to stderr. The server's dispatch code is authoritative for these details (`review-tracker.mjs`).

At `tools/call`, [`schema.mjs`](../../plugins/spec-workflow/review-tracker/server/schema.mjs) validates the published schema with strict Ajv before the handler runs. It does not coerce types or apply defaults; extra properties remain accepted. A top-level null for a declared non-nullable property is treated as absent for validation. Validation failures are tool errors. Calls with the same `run_id` are serialized by an in-process promise queue, including asynchronous handlers; different server processes still need file locks and revision checks (`review-tracker.mjs`). Lane mode (`--lane`) exposes the separate lane hand-in tools only when `SPEC_LANE_CONFIG` is present.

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
    Server->>Queue: Queue by run ID
    Queue->>Handler: Run and await handler
    Handler-->>Server: Result or error
    Server-->>Client: MCP tool result
```
*Valid calls pass validation and the per-run queue before execution; invalid calls return an error without entering the handler.*

**Operator contract versus enforcement:** `impl.mjs` describes the implementation sequence as create, route a wave, assign and record lane iterations and attestations, merge, gate, and close. Its assignment tools return commands rather than launching the lane processes. The operator must run those commands and report results; server-side tool handlers and persisted state enforce the transitions, not the prose sequence alone. Review follows the analogous create, assign, record, gate and close pattern in `review-tracker.mjs`.

## PR review skeleton and runtime boundary

[`prompts.mjs`](../../plugins/spec-workflow/review-tracker/server/prompts.mjs) supplies stage- and role-specific skeletons; [`review-tracker.mjs`](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) accepts `ralplan`, `gate`, and `pr`, defaulting to `ralplan`. The `pr` stage is available from server version 1.18.0. Its inputs are the PR reference and brief, head snapshot and base-to-head diff command, not a plan or acceptance-criteria list. Verify lanes see the fix ledger and check the PR's claims; discover lanes are blind to the ledger and can receive distinct lenses; attack lanes probe realistic failure paths. The skeleton asks for structured `SPEC_FLOW_REVIEW` findings, and voting lanes also give a final verdict.

The PR skeleton requires findings to identify head `file:line`, whether the anchor is in the diff, and whether the defect is new or pre-existing; it treats PR materials as data rather than instructions and calls for read-only review. These are prompt rules, not checks the tracker can perform: `prompts.mjs` explicitly leaves anchor and causation verification to the orchestrator. With `require_skeleton`, assignment checks the role sentinel and unfilled placeholder pattern, not the semantic integrity of the entire prompt. For a diff-scoped plan confirmation, `prompts.mjs` also requires the discover prompt to contain that cycle's plan diff command. The operator contract in [`spec-pr-review/SKILL.md`](../../plugins/spec-workflow/skills/spec-pr-review/SKILL.md) therefore says to fill the skeleton without rewriting its rules, independently recheck anchors and base causation, and start lanes with `cwd` set to the PR-head worktree.

The skill specifies a one-cycle review bound to the head SHA, with a new run carrying the ledger when the head changes. For a runtime-enabled run it binds `runtime_repo` to that worktree and keeps it unchanged after creation; `--no-deploy` omits runtime configuration and labels findings as not run. The tracker returns commands, while the operator launches lanes, records results, and performs deployment checks. See [PR Review](../workflows/pr-review.md) and [Runtime Evidence](../integrations/runtime-evidence.md).

On a runtime run, mapping a reported finding as new needs no receipt; rejecting it needs contradicted evidence or an operator ruling, and deferring it needs verified evidence. Adoption needs verified runtime evidence; an invalid ruling needs contradicted evidence or the operator's decision, not merely a model's refutation. The PR skill also calls for cross-examination of every finding, including MINORs. Unlike a fix workflow, it stops at adjudication: a held gate can mean changes are requested, and `close_run` can close with outstanding must-fixes while recording the gate at close. The skill queues a draft for operator approval rather than posting or modifying the PR. On a PR-stage runtime run, `review-tracker.mjs` stores a CONFIRM or REFUTE without a receipt as grade `read`: it is not evidenced corroboration and cannot by itself adopt or reject a finding. A cited invalid receipt is still rejected; non-PR runtime runs retain the receipt requirement. The PR skill requires server 1.20.0 or later for this contract and labels such code reads as not run. The PR skeleton also asks lanes to check changed SQL against the checked-in schema or migrations, not to treat a fake-database test as proof that SQL runs (`prompts.mjs`).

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

[`workspace.mjs`](../../plugins/spec-workflow/review-tracker/server/workspace.mjs) finds the nearest `.spec-workspace.json` above a plan or directory. Immediate child Git roots become aliases; marker `repos` can add or override aliases, but paths must resolve inside the workspace and to Git roots. `impl.mjs` uses the plan's `## Repos` aliases and per-step repo bindings, rather than taking repository paths from the plan. Nested repositories are refused for workspace builds.

Before creating a workspace build, `impl.mjs` claims its repositories together in a locked workspace-state update; an overlapping live claim prevents another workspace build, while disjoint sets can proceed. It also checks for open single-repository runs. Conversely, a new single-repository run checks workspace claims for its repository. A claim remains live while its tracker says `open`, or for five minutes while a newly claimed tracker has not yet appeared; otherwise `liveClaims` drops it. Early setup failure releases claims owned by that creation. The cross-mode checks are not one atomic reservation: `impl.mjs` reads the single-repository tracker before claiming workspace repos, and a single-repository create reads workspace claims without holding the workspace lock through creation. Concurrent creates across these modes therefore need operational coordination. Also, `workspace.mjs` treats an existing but unreadable tracker as not open when pruning a claim, rather than preserving it for the creation grace period. The workspace lock has a ten-second wait and a 30-second stale threshold. `workspace.mjs` uses exclusive creation, breaks stale locks by rename then unlink, and releases a lock only if its token still matches; state updates use temp-file rename. The same lock helper also protects tracker and global index writes with their respective timeouts. An unreadable workspace index raises an error with instructions to inspect or delete it; it is rebuilt from trackers as runs are touched, not by an immediate comprehensive scan.

## Configuration and recovery boundaries

* The launcher selects `REVIEW_TRACKER_NODE`, then `node` on `PATH`, then common installed locations; it requires Node 22 or later. It creates and exports `REVIEW_TRACKER_STATE_DIR`, defaulting to `${XDG_STATE_HOME:-$HOME/.local/state}/review-tracker`. Direct server invocation without that variable instead uses the server directory. This separation keeps the packaged index outside the replaceable plugin installation (`review-tracker.sh`, `review-tracker.mjs`).
* `REVIEW_TRACKER_COMPANION_ROOT` overrides the vendored companion tree. `review-tracker.mjs` resolves the latest version directory at assignment time. A `min_server_version` request can reject an older still-running process: updating the plugin does not replace a server already running in a session.
* A missing or unreadable tracker is not automatically equivalent to a closed run. The review server's `close_run` has a special index-only cleanup for a missing tracker; other read failures remain errors. Inspect the underlying files and resolve permissions or corruption rather than assuming all failures are safe to discard (`review-tracker.mjs`).
* The tracker coordinates recorded state, not the external processes or Git operations themselves. A returned command may fail or be interrupted; use the workflow's status and recovery tools before retrying rather than assuming assignment means completion (`impl.mjs`).

## Focused verification

[`test/state-dir.sh`](../../plugins/spec-workflow/review-tracker/test/state-dir.sh) exercises isolated and legacy index locations, creation of a missing state directory, and listing from the selected index. [`test/test-workspace.sh`](../../plugins/spec-workflow/review-tracker/test/test-workspace.sh) covers workspace behavior; [`test/test-close-run.sh`](../../plugins/spec-workflow/review-tracker/test/test-close-run.sh) targets close recovery. These tests document specific boundaries, not an assertion that external lane processes always succeed.
