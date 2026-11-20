# spec-workflow for Orca

A right-sidebar panel in [Orca](https://orca.dev) that shows where each spec of the focused workspace stands in the spec-workflow pipeline (trace, spec, plan, review, build), the live review and build runs, and a button that starts the next stage.

The skills and the `review-tracker` MCP server still ship as the Claude Code plugin in `plugins/spec-workflow/` (Orca reserves `contributes.skills` and `contributes.mcpServers`). Claude Code inside Orca loads them as usual. This plugin adds only the UI.

## Install

Needs Orca 1.4.248 or later (host API 1.3 for `workspace.list` and `agent.launch`; 1.4.248 for status bar items).

```sh
orca plugin validate orca-plugin
orca plugin dev watch orca-plugin   # prints the access it asks for and the --approve fingerprint
orca plugin open local.spec-workflow --panel pipeline
```

It loads as a development folder. It is not listed in a catalog: Orca's community listing treats a repository as one plugin, so a listing needs a separate repo or a catalog entry with `source.path`.

## What the panel shows

- **Pipeline**: one card per slug under `.claude/specs/` (the workspace's and, inside a workspace, the focused repo's). Each card shows the five stages, the current status, residue the next stage inherits (a gate overridden at approval, PARTIAL or NOT-FIXED fixes, open known issues), the next stage command and a **Go** button.
- **Review run** (click a slug): cycle and cap, lanes with role, status and verdict, findings grouped by severity with dispositions, the last attestation stance and an `[EDGE]` tag, the gate the tracker recorded with its reasons and warnings.
- **Build**: waves newest first, with lanes (task, status, red or green phase, iteration), merge check exit codes, the wave gate (OPEN or HELD) and the outcome.
- **Known issues**: the `<slug>.known-issues.md` table with each entry's status.

The status bar names the open build (`alert-card · wave 2/5 · gate HELD`) or review (`checkout-fix · cycle 2/3 · gate HELD`), or counts the specs waiting for a go-ahead. A desktop notification fires when a review gate or wave gate is recorded, when a build closes, and when a spec reaches a stage that waits for a go-ahead.

## The Go button

Go sends `/spec-workflow:spec-flow <spec path>` (or the bare slug when there is no spec yet) to an idle Claude agent in the focused workspace, or starts one with that prompt. spec-flow re-derives the stage, runs its preflight and shows its brief, and it still asks before it starts a stage. The panel shows the stage command spec-flow will run. Paid stages (`spec-ralplan`, `spec-ralph`) need a second press in the panel first.

## How it reads state

The worker reads the files directly. It never calls the MCP server and never writes a state file.

| Source | Path |
|---|---|
| Trace, spec, plan | `.claude/specs/<slug>{.trace,,.plan}.md`, line 2 `> Status:` |
| Known issues | `.claude/specs/<slug>.known-issues.md` |
| Review run | `<root>/review-run/tracker.json`; workspace: `.spec-ralph/reviews/<slug>/review-run/` |
| Build | `<repo>/.spec-ralph/tracker.json`; workspace: the newest `state.json` build of the slug |
| Workspace index | `<workspace>/.spec-ralph/state.json` |

The project root is the nearest directory at or above the focused worktree that holds `.spec-workspace.json`, else the worktree itself (the same rule as `spec-flow`). The stage table follows `plugins/spec-workflow/skills/spec-flow/SKILL.md` section 2. Each run's own tracker is trusted over an index, and the gate shown is the one the tracker stored. The worker watches the state directories and also polls their mtimes every 2 s.

## Layout

```
orca-plugin.json        manifest (trusted-worker, one panel, one command, one status bar item)
main.mjs                worker: request handlers, watching, status bar, notifications, Go
lib/read-state.mjs      project root -> board (file reads only)
lib/stage.mjs           artifacts -> stage, label, next command, residue (pure)
lib/worker-logic.mjs    notification diff, status bar text, agent choice, Go command (pure)
panel/                  index.html, panel.js, panel.css (themed with --orca-* variables)
test/                   node --test, fixtures built in a temp dir
```

Tests: `node --test orca-plugin/test`.
