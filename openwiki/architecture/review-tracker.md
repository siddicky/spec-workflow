---
type: system architecture
title: Review-tracker architecture and state
description: Explains how the review-tracker MCP server registers review and implementation tools, persists their distinct run state, derives review gates, and hands execution to external runners. Covers workspace layouts, concurrency safeguards, and the division between tracker, orchestrator, and worker responsibilities.
tags: [review-tracker, MCP, state, review-gates, implementation-runs]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T19:59:27.810Z
sources:
  - id: openwiki-source-85272c0d19b17d10c89f17c1
    resource: repo://plugins/spec-workflow/.mcp.json
  - id: openwiki-source-a2344b5bfe40624b6b651164
    resource: repo://plugins/spec-workflow/review-tracker/README.md
  - id: openwiki-source-02f8dcdd9f8f39ae4a2ff2a8
    resource: repo://plugins/spec-workflow/review-tracker/server/gate-model.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-0c4efbe2ba806ad39800e339
    resource: repo://plugins/spec-workflow/review-tracker/server/workspace.mjs
  - id: openwiki-source-b09c6f86d4a10e6f444c4757
    resource: repo://plugins/spec-workflow/review-tracker/test/state-dir.sh
  - id: openwiki-source-bd28943f63536f1f6ffc42cf
    resource: repo://plugins/spec-workflow/review-tracker/test/test-gate-model.sh
  - id: openwiki-source-85295bb28acca81888cb0d8b
    resource: repo://plugins/spec-workflow/review-tracker/test/test-impl-seq.sh
  - id: openwiki-source-433eab39d8ea9e5e7212c384
    resource: repo://plugins/spec-workflow/review-tracker/test/test-runners.sh
  - id: openwiki-source-341c7bfdec72563f8474c96d
    resource: repo://plugins/spec-workflow/review-tracker/test/test-workspace.sh
generated: { by: "openwiki/0.9.0", at: "2026-11-22T19:59:27.810Z" }
---

# Review-tracker architecture and state

Review-tracker is a bundled plugin MCP server with two related but deliberately separated run protocols: plan-review runs and implementation (build) runs. The server owns run records, validates tool calls, derives gate/status decisions, and returns ready-to-run commands. It does **not** execute lane workers or wave merges itself. The skill or a dispatcher launches those commands and returns their outputs to the tracker for recording. This separation is central to the safe change boundary: tracker changes affect persisted decisions and contracts; runner changes affect worktree execution and verification. For the larger plugin workflow, see [Plugin workflow](plugin-workflow.md), and for the runner boundary see [Lane companions and runners](../integrations/lane-companions-and-runners.md).

## Registration and request boundary

The plugin registers the MCP server as `review-tracker` through its root `.mcp.json`, launching `review-tracker/bin/review-tracker.sh`; tool names in Claude Code are namespaced as `mcp__plugin_spec-workflow_review-tracker__*`. Avoid registering a second user-scope copy. The launcher establishes the persistent state directory and starts the Node server. The server speaks newline-delimited JSON-RPC over stdio, advertises a fixed MCP protocol version, and serves `tools/list` and `tools/call`. Tool definitions are held in a registry; `impl.mjs` adds implementation tools to it, while the main module registers deployment tools and can expose only those tools in its `--orbstack` mode. Tool errors are returned as MCP tool errors; unexpected handler errors are logged to stderr.

`create_run` creates review runs; implementation creation and lifecycle calls are registered separately through `registerImplTools`. Both families use the same run index, but `loadRun` checks the indexed run's `kind` and rejects calls from the wrong family. A review run is the default/legacy kind; implementation runs are explicitly `kind: "implement"`. This is an enforced API boundary, not merely a naming convention. Skills can pass `min_server_version`; calls requiring a newer server are refused rather than silently applying an old contract. A reinstalled plugin does not replace an already running MCP process, so start a new client session after updating.

```mermaid
sequenceDiagram
    participant Client as Skill or client
    participant MCP as MCP server
    participant State as Run state
    participant Worker as Runner or companion
    Client->>MCP: create run or request next tool
    MCP->>State: validate kind and read/write tracker
    MCP-->>Client: decision, status, or launch command
    Client->>Worker: launch returned command
    Worker-->>Client: result and output files
    Client->>MCP: record result or attestation
    MCP->>State: validate and persist event
```

This sequence shows the tracker returning work to its caller; the caller, not the tracker, launches workers.

## Review runs: ledger, event order, and gate

Review-run records live in `<base_dir>/review-run/`, including `tracker.json`; an index at `${REVIEW_TRACKER_STATE_DIR:-server directory}/runs-index.json` resolves run IDs to tracker paths. The index is not the detailed ledger. Review state contains lanes, cycles, results, findings, attestations, snapshots and gate evaluations. A run starts with `create_run`, advances through assigned lane tasks and recorded outputs, records/adjudicates findings, and evaluates the gate through status/gate tools; it is eventually closed. Re-started plan reviews may carry findings from a closed run. Older state is migrated on load with defaults preserving its prior gate semantics.

The gate model is intentionally a pure derivation layer (`gate-model.mjs`): state in, plain data out, with no filesystem or process access. Every report route—including original findings, independent re-reports, merges, and carried findings—is represented in a defect view rooted at the surviving finding. Ledger operations resolve merged aliases to that live root. A monotonically increasing event sequence orders reports, adjudications, fixes, attestations, merges, review-target declarations, and assignments. That order prevents a fix from being treated as reviewed by a review assigned against an earlier revision. Legacy records are assigned a compatible order once when migrated.

With the consensus gate, each CRITICAL/MAJOR defect must be adjudicated; an adopted one needs a landed fix and a `FIXED` attestation from a non-author lane. New must-fix findings and uncovered fixes can require a confirmation cycle, subject to the cycle cap. Diff-scoped review can classify a fixed, attested outside-diff MAJOR finding as late rather than requiring another confirmation round. The legacy verdict gate remains available for existing/explicit legacy runs. Advisory mode is not a pass/fail gate. These rules live in gate calculations, not in worker output alone; declared lane verdicts do not override the consensus ledger.

```mermaid
stateDiagram-v2
    [*] --> Open
    Open --> Assigned: assign lane task
    Assigned --> Open: record result
    Open --> Held: gate has unresolved obligations
    Held --> Open: resolve findings or confirm revision
    Open --> Closed: close run
    Held --> Closed: close with residue
    Closed --> [*]
```

This high-level lifecycle abstracts repeated review cycles; a closed run can retain unresolved findings as residue rather than implying approval.

Review assignments return companion commands. Lane output is read and checked before it is incorporated: result ownership/freshness, output contract, and current run state matter. Review-run writes use optimistic revision checks so a stale process cannot overwrite a tracker another process changed. Index mutations are protected by a lock; audit events exceeding the in-tracker cap are spilled before truncation, and spill failure leaves them in the tracker rather than dropping them. Corrupt index JSON is quarantined rather than treated as valid state. Review-run state is therefore the durable decision source, while output files and event spill support audit and recovery.

## Implementation runs: plans, waves, and gates

Implementation tools in `impl.mjs` translate an approved plan into tasks and waves. `create_impl_run` parses/lints plan steps, acceptance checks, dependencies, declared files, pins, and (where applicable) workspace repo aliases. `route_wave` chooses compatible ready tasks based on plan order, dependencies, declared-file overlap and lane limits; it is deterministic and does not invoke a model. Assignment tools prepare worker commands; record tools validate and persist their results. The broad cycle is:

```mermaid
flowchart LR
    Create["create_impl_run"] --> Route["route_wave"]
    Route --> Iter["assign and record lane iteration"]
    Iter --> Attest["assign and record lane attestation"]
    Attest --> Merge["assign and record wave merge"]
    Merge --> Gate["open and record wave gate"]
    Gate -->|next wave| Route
    Gate -->|finished| Close["close_impl_run"]
```

This flow shows the tracker-controlled build sequence; assignment returns commands, while the caller launches and records each worker.

The implementation tracker records task/lane/wave/gate state and the commands/attempt information needed to resume. The `lane-iter.mjs` runner performs one executor iteration and checks task reproductions; `wave-merge.mjs` merges completed lanes and runs verification and acceptance checks. Shared check-delta logic keeps baseline/failure judgments consistent. Companion scripts wrap supported CLIs. A runner's output is not authoritative until the corresponding record tool validates it. The implementation server also exposes `impl_status` and `next_actions` so an operator can see the server-accepted next calls and distinguish mechanical actions from decisions. The optional dispatcher is a separate client: it can execute mechanical actions and use a headless decider for judgment, but it is not part of the MCP tool handler or worker runner.

Paused runs refuse selected new work assignments while still permitting recording and recovery actions. Unattended is an authorization flag, not automatic permission inferred by the server. Remote holds, failed verification, gate decisions, task resolution and run closure are explicit state transitions. Close outcome can distinguish complete, wave-cap, and aborted outcomes; closing a held run does not make its gate pass.

## Persistence and workspace layout

For a single-repository implementation run, the tracker and shared run index live under `<repo>/.spec-ralph/`; run-specific lane, wave and gate artifacts use `<repo>/.spec-ralph/<run8>/` in newer layouts. Worktrees and QA artifacts remain under the common `.spec-ralph` root. Older runs keep the layout they were created with. For multi-repository workspaces, `.spec-workspace.json` identifies the workspace and repo aliases. Each build has its own `<workspace>/.spec-ralph/runs/<run8>/` directory; the workspace `state.json` is a convenience index, while each run's `tracker.json` is the source of truth. Review runs in a workspace are organized under `reviews/<slug>/`. Workspace state updates are locked and atomically replaced. Per-run output is excluded from the repository's local Git exclude configuration so generated artifacts do not become ordinary project changes.

Large or sensitive payloads are split from trackers where appropriate: for example, implementation reproduction source is stored under the run output directory, not inline in tracker JSON. Compact remote-ref snapshots reference companion text files; shared environment receipts are referenced by check rows. Older layouts with inline data remain readable. State migration/defaulting is part of the compatibility contract, so new fields should have safe defaults and must not silently rewrite the meaning of existing runs.

Review-tracker state directory configuration is distinct from project/workspace run data. `REVIEW_TRACKER_STATE_DIR` relocates the run index so plugin replacement does not erase it; without it, the server uses its own directory (legacy/default behavior). `REVIEW_TRACKER_COMPANION_ROOT` changes companion lookup. Node 22 or later is required. Operations and state-directory setup are covered in [Install and state](../operations/install-and-state.md); failure recovery guidance is in [Safety and recovery](../operations/safety-and-recovery.md).

## Locks, concurrency, and failure behavior

The server may be started by multiple client sessions, so index writes use a lockfile and atomic replacement. A stale index lock can be reclaimed after its age threshold; waiters time out with a retryable error. Per-run optimistic revision checks detect concurrent tracker modifications and reject stale writes rather than clobbering newer state. Workspace `state.json` uses a separate lock and temp-file rename. Locks are scoped to their owned resource: an index lock is not a substitute for a run tracker revision check.

Important failure expectations:

- An unknown run, unreadable tracker, wrong run kind, outdated server version, invalid task output, or busy lock produces a refusal; callers must reload/status-check and retry only when appropriate.
- A stale/broken workspace state index may be rebuilt from run trackers when touched; do not treat the index as the detailed record.
- Review event spill is best-effort but non-lossy: on spill failure, events remain in `tracker.json`.
- A run can close while held, preserving unresolved residue; closure and gate approval are not synonyms.
- A worker can be interrupted or disappear; status/recovery tools and recorded attempt files determine whether work can be safely resumed, not an assumption that assignment equals execution.

## Extension and tests

Extend review and implementation behavior at their respective registries and keep kind guards intact. Put pure gate semantics in `gate-model.mjs`, persistence/index mechanics in the server/state layer, workspace discovery and locking in `workspace.mjs`, and execution behavior in runner modules. Keep runner commands returned as data; do not move model calls or process execution into routing/creation paths. When adding a persisted field, consider old tracker defaults, run-kind isolation, lock/revision behavior, and whether output belongs beside the tracker instead of inside it.

Focused tests include `test/test-gate-model.sh` for event ordering and defect/gate derivation, `test/test-v13.sh` and later review contract suites for review behavior, `test/test-impl-seq.sh` and `test/impl-invariants.mjs` for implementation sequence invariants, `test/test-runners.sh` for real Git worktrees with fake executors, `test/test-workspace.sh` for workspace boundaries and persistence, and `test/state-dir.sh` for index relocation. The full suite is `zsh test/run-all.sh` from the review-tracker directory. Build waves and gate semantics are also summarized in [Build waves and gates](../workflows/build-waves-and-gates.md).
