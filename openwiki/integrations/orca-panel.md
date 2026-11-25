---
type: integration
title: Orca Pipeline Panel
description: How the separate Orca plugin projects spec pipeline files into a live panel and sends operator-approved requests to Claude. Covers refresh, notifications, agent selection, and approval boundaries.
tags: [orca, spec-workflow, pipeline, integrations]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-25T18:39:58.657Z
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
generated: { by: "openwiki/0.9.0", at: "2026-11-25T18:39:58.657Z" }
---

# Orca Pipeline Panel

The [Orca plugin](../../orca-plugin/README.md) adds a right-sidebar view of the focused workspace's spec pipeline. It is a **read-only projection of pipeline state**, not the tracker or the workflow orchestrator: its worker reads local files without calling the review-tracker MCP server or writing state files. Its one action is to send a `spec-flow` prompt to Claude when the operator presses Go. The skills and MCP server remain in the separate Claude Code plugin under `plugins/spec-workflow/`. See [Spec Pipeline](../workflows/spec-pipeline.md) and [Tracker Runtime](../architecture/tracker-runtime.md) for the systems that own the workflow and its state.

```mermaid
flowchart TD
    Files["Spec artifacts and run trackers"] --> Reader["Worker reads and derives board"]
    Reader --> Panel["Pipeline panel and run details"]
    Reader --> Status["Status bar and change notifications"]
    Panel -->|"Go and paid confirmation"| Action["Worker re-reads and validates row"]
    Action --> Agent["Idle Claude terminal or new Claude agent"]
    Agent --> Flow["spec-flow preflight and operator checkpoint"]
    Flow --> Stages["Workflow stages and tracker"]
    Stages --> Files
```

*The panel projects persisted state; Go sends a request through spec-flow rather than directly changing the tracker or approving a stage.*

## Finding and projecting state

The worker resolves Orca's focused context against `workspace.list`, preferring local workspaces and matching name and branch, then unique name or unique branch. If it cannot resolve a path, it reports that instead of inventing a board. From the focused worktree, it searches upward for the nearest `.spec-workspace.json`; absent a marker, the worktree is the root. A workspace board includes both workspace-level specs and the focused repo's specs, unless those roots are the same. Rows are keyed by scope and slug.

Slugs come from Markdown files in each `.claude/specs/` directory. The worker reads trace, spec, plan and known-issues files; the second line's `> Status:` determines artifact approval. It matches a review tracker by plan name or artifact path, using the per-slug workspace review location first and the root `review-run/tracker.json` as fallback. A repo build must be an implement tracker for that slug; for a workspace build, the newest matching entry in `.spec-ralph/state.json` identifies the tracker. The index also supplies workspace claims, but the run's own tracker supplies run state and recorded gates. The panel does not recalculate gates. Missing or malformed files are treated as absent, so an incomplete projection is not proof that no state exists.

The pure stage projection mirrors the artifact-based stage table in [spec-flow](../../plugins/spec-workflow/skills/spec-flow/SKILL.md). A fired known issue takes precedence; a trace without a spec offers a deep-dive resume, a draft spec an interview resume, and an approved spec planning. Open reviews and builds offer resumes; an unapproved plan offers planning again, an approved plan offers build, and a closed build has no Go action. The displayed next-stage command is informational: workspace multi-repo plans include `--workspace`, and a light review carries `--light` into the displayed build command. The board also exposes approval overrides, `PARTIAL` or `NOT-FIXED` findings, and open, hit or fixing known issues as residue.

Selecting a slug requests review, build or known-issues detail with `run.get`. Review detail includes lanes, unmerged findings and last attestation stance, plus the last recorded gate and reasons. Build detail shows waves newest first, lanes, merge checks and recorded gates. The panel fetches a fresh board using `board.get`, receives `board.changed` pushes, and displays read or request errors rather than editing source data.

## Refresh and notifications

The worker watches existing state directories and parents of tracker files because trackers can be replaced by rename. Watch events are debounced for 250 ms; a two-second poll of file and directory mtime/size signatures catches missed events or unavailable watches. When the target set changes, watchers are rebuilt. Workspace changes re-resolve focus and reset the notification baseline; agent-status events also trigger a signature check. Panel Refresh calls `board.get` for a fresh read without changing the notification baseline, while the `specWorkflow.refresh` command refocuses and returns row labels. Deactivation clears the timer and watchers.

Board diffs notify on newly recorded review gates, changed wave gate timestamps, build closure, or certain transitions to a go-ahead state. Existing rows on the same root are compared; a new focus establishes a baseline, and newly appearing rows do not themselves notify. At most three events per tick are sent. The status bar prioritizes an open build, then an open review, then a count of specs and actionable rows. Notification and status-bar host failures are logged rather than changing pipeline state.

## Go is not stage approval

The panel requires a second press within six seconds for a paid row. Independently, `action.run` re-reads the board, verifies the scope and slug still identify an actionable row, and rejects a paid row unless `confirmed` is exactly `true`. Thus an old panel view is not sufficient authorization for an action. Missing focus, invalid rows and non-actionable or unconfirmed rows produce errors.

The worker sends `/spec-workflow:spec-flow <target>`, **not** the displayed stage command. The target is the spec path when present, disambiguating workspace and repo; otherwise it is the bare slug, since a trace path would be interpreted as a spec path. It selects the most recently entered `waiting` or `done` Claude agent with a terminal from `agents.list`. It sends text with Enter; if the host refuses the send, or no suitable agent exists, it launches a Claude agent in the focused workspace with that prompt.

The paid confirmation authorizes sending the prompt, not launching lanes or overriding a gate. `spec-flow` re-derives state, performs preflight, shows the operator a brief and asks for an explicit stage-specific go-ahead; stage-owned approvals remain separate. In particular, the panel's projection is not a substitute for workspace claim checks, current preconditions or the workflow's approval decisions. The checkpoint uses `AskUserQuestion`: if the brief has blockers, it offers no Go; if the approved brief changes, it must be shown and approved again before launching, apart from tracker-managed failover after a lane dies mid-cycle.

## Operations and tests

The manifest declares a `trusted-worker`, the pipeline panel, refresh command, status bar item, workspace and agent events, and capabilities for workspace/agent reads, agent launch, terminal send, notifications and plugin storage. Orca 1.4.248 or later is required. Install as a development folder:

```sh
orca plugin validate orca-plugin
orca plugin dev watch orca-plugin
orca plugin open local.spec-workflow --panel pipeline
```

The development watch prints the requested access and approval fingerprint. The plugin is not a catalog listing; the README describes the separate-repository or catalog-entry requirement.

Run `node --test orca-plugin/test` for focused temporary-directory fixtures and mock-host tests. They exercise stage derivation, tracker matching, workspace selection and newest build, residue and recorded gates, signature changes, paid confirmation, terminal versus launch, and a tracker change pushed with a notification. For broader testing context see [Test Suite](../testing/test-suite.md). When changing stage rules or file layout, update the projection alongside the owning workflow contract and these tests; the panel deliberately duplicates a view of that contract, not its authority.
