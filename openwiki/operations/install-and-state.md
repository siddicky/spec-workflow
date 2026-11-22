---
type: operations guide
title: Installation, configuration, and persistent state
description: Explains how to install the spec-workflow plugin and its review-tracker MCP server, how Node and environment settings are resolved, and where single-repository and workspace state is persisted. Covers session/version compatibility and workspace discovery constraints.
tags: [installation, configuration, persistence, MCP, workspace]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T19:59:27.810Z
sources:
  - id: openwiki-source-1453aa758a930efe85c45f2d
    resource: repo://docs/getting-started.md
  - id: openwiki-source-abfa1c9795f4188e5ea115a4
    resource: repo://docs/multi-repo.md
  - id: openwiki-source-85272c0d19b17d10c89f17c1
    resource: repo://plugins/spec-workflow/.mcp.json
  - id: openwiki-source-fca918fe3996ebc9dd969a7e
    resource: repo://plugins/spec-workflow/review-tracker/bin/review-tracker.sh
  - id: openwiki-source-a2344b5bfe40624b6b651164
    resource: repo://plugins/spec-workflow/review-tracker/README.md
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-0c4efbe2ba806ad39800e339
    resource: repo://plugins/spec-workflow/review-tracker/server/workspace.mjs
generated: { by: "openwiki/0.9.0", at: "2026-11-22T19:59:27.810Z" }
---

# Installation, configuration, and persistent state

## Install and activate the plugin

Clone the repository and install its local marketplace plugin in Claude Code:

```text
/plugin marketplace add <path to your clone>
/plugin install spec-workflow@spec-workflow-local
```

The marketplace identifier `spec-workflow-local` is declared in `.claude-plugin/marketplace.json`; the plugin is `plugins/spec-workflow/`. Its `.mcp.json` registers `review-tracker` and `orbstack`, both launched through `review-tracker/bin/review-tracker.sh`; the tracker entry starts the MCP server, while the `orbstack` entry invokes its optional mode. Claude Code exposes tracker tools under the plugin namespace, not as an independently registered user server.

After installing or updating, start a new Claude Code session. MCP servers are started for the session and do not hot-reload when the plugin files are replaced. A stale running process can fail a skill's required-version check. If a standalone user-scope `review-tracker` was previously registered, remove it to avoid running two servers:

```sh
claude mcp remove review-tracker -s user
```

Do not also add the bundled server with `claude mcp add`.

## Launcher and runtime selection

The MCP launcher is `plugins/spec-workflow/review-tracker/bin/review-tracker.sh`. It determines the plugin root relative to its own location, finds Node, checks the major version, creates the persistent state directory, exports its path, and `exec`s `server/review-tracker.mjs`. The launcher requires Node.js 22 or newer; missing or too-old Node exits with status 127 and a diagnostic on stderr.

Node discovery is ordered:

1. `REVIEW_TRACKER_NODE`, when set, must name an executable Node binary; it is selected explicitly, and the launcher then validates its version.
2. `node` found on `PATH`.
3. Candidate binaries in `~/.nvm/versions/node/*/bin/node`, `/opt/homebrew/bin/node`, and `/usr/local/bin/node`.

If discovery fails, install Node 22+ or set `REVIEW_TRACKER_NODE` to its executable path. The launcher does not search arbitrary version managers or infer a runtime from the target repository. For build checks, any target-repository tools must separately be available on the login `PATH`.

The bundled tracker is an MCP stdio server: Claude launches it and communicates over standard input/output. Its persistent index cannot live in the plugin installation directory because that directory may be replaced on update.

## Configuration and state locations

The launcher's state directory is selected as follows:

```text
REVIEW_TRACKER_STATE_DIR
otherwise ${XDG_STATE_HOME:-$HOME/.local/state}/review-tracker
```

It creates this directory before server startup and exports the resolved value as `REVIEW_TRACKER_STATE_DIR`. The global tracker index and lane port registry reside there; this directory is separate from project artifacts. A custom `XDG_STATE_HOME` changes the default base, while `REVIEW_TRACKER_STATE_DIR` overrides the complete tracker state path.

Other operational settings include:

- `REVIEW_TRACKER_COMPANION_ROOT`: overrides lookup of bundled lane companion executables; by default companions are under the tracker package's `companions/` directory.
- `TYPESAFE_API_KEY` or `~/.config/typesafe/api_key`: optional TypeSafe credentials for Jev test-edit checks and review assistance. Without a configured key/SDK, builds still run with a deterministic heuristic for test edits; this is not a prerequisite for installation.

Persistence is split by purpose:

| Use | Persistent location |
|---|---|
| Tracker run index and lane port registry | `${REVIEW_TRACKER_STATE_DIR}` |
| Plan review evidence | `<project>/review-run/` |
| Single-repository implementation artifacts | `<repo>/.spec-ralph/` |
| Multi-repository implementation artifacts | `<workspace>/.spec-ralph/` |

The single-repository build directory contains tracker/report/worktrees/QA artifacts and per-run output such as prompts and logs. Multi-repo state is deliberately outside the participating repositories. The workflow adds `review-run/` and `.spec-ralph/` to the repository's local `.git/info/exclude`, keeping operational artifacts out of ordinary change lists without modifying the shared `.gitignore`. Do not run builds in a Claude session scratchpad: the tracker refuses to place review evidence in disposable scratch storage.

For workspace builds, `.spec-ralph/state.json` is an index of builds, plan reviews, and repo claims; the individual run's `runs/<run8>/tracker.json` remains the authoritative run record. Workspace index updates use a lock and temporary-file-plus-rename write to prevent partial reads. Missing index files initialize empty state; unreadable JSON is reported with recovery guidance rather than silently treated as valid state.

## Workspace discovery and boundaries

A workspace is a directory containing repositories and need not itself be a Git repository. Its root is marked with `.spec-workspace.json`, for example:

```json
{"id": "acme", "repos": {"sdk": "packages/sdk"}}
```

The resolver walks upward from the plan path or current working directory and uses the nearest directory containing that marker. A stage can be given an explicit root with `/spec-ralph --workspace <root>`. A marker's optional `id` labels the workspace; `repos` maps aliases to paths relative to the workspace root. Immediate child Git repositories are discovered under their directory names, while `repos` adds deeper repositories or overrides aliases. Declared paths must resolve inside the workspace and to Git repository roots. Nested participating repositories are rejected because overlapping worktrees and diffs would make ownership ambiguous.

Specs and plans for cross-repository changes live in `<workspace>/.claude/specs/`. A multi-repo plan declares only the repositories it changes and binds each step to one alias. The build holds claims on its listed repositories, preventing competing builds from taking them; unrelated repositories in the same workspace may proceed independently. Lanes work in a task's own repository, whereas cross-repo checks use the merged workspace tree (`$SPEC_RALPH_WS`). These workspace semantics are not interchangeable with a single-repo build.

```mermaid
flowchart TD
  Start["Plan path or current directory"] --> Search["Walk upward for .spec-workspace.json"]
  Search -->|"found"| Marker["Validate marker and resolve repo roots"]
  Search -->|"not found"| Single["Use single-repository workflow"]
  Marker --> Valid{"All repos inside root and Git roots?"}
  Valid -->|"yes"| WsState["Persist workspace state under .spec-ralph"]
  Valid -->|"no"| Reject["Refuse invalid or nested repository layout"]
```

This diagram summarizes workspace selection and repository validation; it is not a fallback that silently treats an invalid workspace marker as a valid multi-repo configuration.

## Compatibility and recovery

Skills pass `min_server_version` when creating runs that depend on newer tracker behavior. The server refuses creation when its running version is older, and reports that the session must be restarted after reinstalling the plugin. This is a compatibility boundary between skill code and the MCP server, not a Node version check: both must be satisfied independently. Older runs retain their stored contracts and defaults where migrations define them; do not assume reinstalling rewrites existing run state.

Common operational responses:

- **Node not found / too old:** install Node 22+ or set `REVIEW_TRACKER_NODE` to an executable of the required version.
- **“running tracker predates the installed plugin”:** start a fresh Claude Code session so the MCP launcher starts the installed server.
- **“open run already exists”:** resume the persisted run; execution state comes from the tracker, not conversational memory.
- **Workspace marker rejected:** check JSON syntax, alias/path validity, that each configured path is inside the workspace and is a repository root, and that participating repositories are not nested.
- **Unreadable workspace index:** inspect `.spec-ralph/state.json`; its index is rebuildable from run trackers as they are touched, but do not delete authoritative per-run `tracker.json` files.

Focused implementation coverage includes launcher and state-directory tests in the review-tracker test suite, plus workspace resolver/state tests for marker parsing, repo discovery, claims, and locked writes. These are the relevant checks when changing runtime discovery, configuration precedence, persistence layout, or workspace boundaries.

See [Review Tracker architecture](../architecture/review-tracker.md) for the server and run model, [Orca Panel integration](../integrations/orca-panel.md) for the companion integration, and [Safety and recovery](safety-and-recovery.md) for operational recovery guidance.
