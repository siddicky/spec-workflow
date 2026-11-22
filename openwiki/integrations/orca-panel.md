---
type: integration guide
title: Orca pipeline panel integration
description: Explains how the separate Orca plugin discovers spec-workflow state, derives stage summaries, and exposes read-only pipeline details with a guarded Go action. Clarifies its boundary with the Claude Code plugin and review-tracker MCP server.
tags: [Orca, integration, pipeline, read-only, notifications]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T19:59:27.810Z
sources:
  - id: openwiki-source-f200388190fe6e2eadc65f34
    resource: repo://orca-plugin/lib/read-state.mjs
  - id: openwiki-source-787924a401ef215a20393ec8
    resource: repo://orca-plugin/lib/stage.mjs
  - id: openwiki-source-0e0a6144981eddcbe5a7f6bf
    resource: repo://orca-plugin/lib/worker-logic.mjs
  - id: openwiki-source-3e4edd106fa6a8bf23b2624b
    resource: repo://orca-plugin/main.mjs
  - id: openwiki-source-a9b63c87ee5e27be1f789e0b
    resource: repo://orca-plugin/orca-plugin.json
  - id: openwiki-source-d41a3949208265c1a92dcafc
    resource: repo://orca-plugin/panel/panel.js
  - id: openwiki-source-385e8348f9dc91e4d21d43b4
    resource: repo://orca-plugin/README.md
  - id: openwiki-source-6912e61a0496e3a23edeb34d
    resource: repo://orca-plugin/test/read-state.test.mjs
  - id: openwiki-source-f8f7485c982d16fb1dbda63a
    resource: repo://orca-plugin/test/worker.test.mjs
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-22T19:59:27.810Z" }
---

# Orca pipeline panel integration

The Orca integration is a separate UI plugin for the existing `spec-workflow` pipeline, not a replacement for its Claude Code plugin. It contributes a right-sidebar panel, a refresh command and a status-bar item. The skills and `review-tracker` MCP server remain in `plugins/spec-workflow/`; Claude Code running inside Orca loads those normally. Because Orca reserves `contributes.skills` and `contributes.mcpServers`, this plugin adds only the UI. See [Plugin workflow](../architecture/plugin-workflow.md) and [Review tracker](../architecture/review-tracker.md) for the underlying workflow and state owner.

## Runtime and ownership boundary

`orca-plugin/main.mjs` activates a trusted worker. It resolves Orca's focused workspace to a local workspace entry, derives the project root from the nearest ancestor containing `.spec-workspace.json` (falling back to the focused worktree), and builds a board from that root and, when distinct, the focused repo. The panel consumes worker requests/events: `board.get` for the overview, `run.get` for a selected review/build/issues detail, `board.changed` for pushed updates, and `action.run` only when an operator presses Go.

```mermaid
sequenceDiagram
    participant Host as Orca host
    participant Worker as Trusted worker
    participant Files as Workflow files
    participant Panel as Pipeline panel
    participant Agent as Claude agent
    Host->>Worker: Focus and workspace context
    Worker->>Files: Read specs and run trackers
    Files-->>Worker: Artifacts and tracker state
    Worker-->>Panel: board.changed and board.get response
    Panel->>Worker: run.get for selected details
    Worker->>Files: Read selected tracker or issues table
    Files-->>Worker: Run details
    Panel->>Worker: action.run after Go
    Worker->>Files: Re-read board and validate action
    Worker->>Host: Send command to idle Claude or launch agent
    Host->>Agent: /spec-workflow:spec-flow target
```

The diagram shows that browsing is file-backed and Go delegates to the existing `spec-flow` entrypoint rather than running a pipeline stage itself.

## State discovery and stage derivation

`lib/read-state.mjs` is the file-reading layer. It discovers slugs from Markdown files under `.claude/specs/` and reads trace, spec, plan and known-issue artifacts. A stage artifact's status is taken from line 2 (`> Status: ...`). Review data is selected from a matching `tracker.json` rather than an index entry alone; for builds, the repo tracker is used only if it is an implement run for that slug, while workspace builds are selected through `.spec-ralph/state.json` and then read from the referenced tracker. For workspace reviews it checks the per-slug `.spec-ralph/reviews/<slug>/review-run/tracker.json` and compatible root tracker location. These rules prevent a tracker for another spec from being presented as this spec's run.

`lib/stage.mjs` is a pure projection of those artifacts into five stage statuses (trace, spec, plan, review, build), a human-readable label, a next-stage command, and residue. It follows the stage table in `plugins/spec-workflow/skills/spec-flow/SKILL.md`; it does not execute workflow stages or recompute tracker gates. The review/build gate shown is the last gate recorded by that run's tracker. Residue includes plan approval overrides, findings whose last stance is `PARTIAL` or `NOT-FIXED`, and known issues that remain open, hit or fixing. A `hit` known issue takes precedence in routing and surfaces a `spec-deep-dive` command; a fixing issue is also reported as residue. If artifacts or JSON cannot be read or parsed, the reader treats them as absent rather than crashing the projection, so missing/corrupt state may appear as no run or no artifact.

The overview intentionally distinguishes workspace-level specs from repo-level specs, even when both have the same slug. For a workspace root, it can also show the workspace claim index, but that index does not replace the run's own tracker as the authority for details. The panel's selected-detail views expose review lanes, findings/dispositions, last attestation stance and EDGE tag, recorded gate reasons/warnings; build tasks, lanes, waves, merge-check results and gates; and the known-issues table.

## Refresh, status and notifications

On activation and workspace changes the worker resolves focus and establishes a new notification baseline. It watches relevant spec directories and the parent directories of trackers, debouncing file events; a two-second signature poll over mtimes and sizes is the fallback for unavailable or missed filesystem events. A changed signature causes a fresh board to be posted, the status bar to be updated, and a diff against the previous board to be checked. Focus changes reset the baseline so existing state in a newly focused root is not announced as new.

Notifications are change-driven: newly recorded review gates, changed wave gates, build closure, and selected transitions to a Go-ready stage can generate desktop notices (at most three events per update). The single status item prefers an open build over an open review; otherwise it summarizes spec and waiting counts. `specWorkflow.refresh` forces focus resolution and returns concise row labels, while the panel's refresh request rereads the board. This worker has no state-writing path and does not call the MCP server; it is a read-only observer except for the explicit agent command dispatch described below.

## Go is a guarded handoff

The panel displays the derived stage command but Go sends `/spec-workflow:spec-flow <target>` to an idle Claude agent in the focused workspace, or launches a Claude agent with that prompt if none is suitable (or terminal sending is refused). For a spec with an artifact, the target is its path to disambiguate a workspace slug from a repo slug; for a slug without a spec, it uses the bare slug so a trace path is not misread as a spec path.

Before dispatch, the worker rereads the board and rejects unknown specs, rows with nothing to start, and paid stages lacking explicit confirmation. The panel uses a second press for paid stages. This confirms only the Orca handoff: `spec-flow` re-derives the stage, runs preflight, presents its brief and asks for the stage-specific go-ahead. Therefore the button does not bypass workflow checkpoints, and display state is not treated as authority for action. See [Install and state](../operations/install-and-state.md) for state locations and operation.

## Installation and focused tests

The manifest requires Orca `>=1.4.248`, uses `trusted-worker`, and declares workspace/agent reads, agent launch, terminal send, notifications and own storage capabilities. The README's development installation flow validates and opens the local plugin:

```sh
orca plugin validate orca-plugin
orca plugin dev watch orca-plugin
orca plugin open local.spec-workflow --panel pipeline
```

It is a development folder, not a catalog listing; the repository's single-plugin community listing model means a catalog listing needs a separate repository or `source.path`. The README notes host API 1.3 for `workspace.list` and `agent.launch`, and 1.4.248 for status-bar items.

Run `node --test orca-plugin/test`. `read-state.test.mjs` exercises artifact parsing, stage/residue routing, workspace-plus-repo discovery, tracker selection and signatures. `worker.test.mjs` covers focus resolution, paid-action confirmation, command dispatch/agent launch, board updates, status selection and a recorded-gate notification. These focused tests document the integration contract rather than retesting the pipeline stages themselves; see [Test strategy](../testing/test-strategy.md).
