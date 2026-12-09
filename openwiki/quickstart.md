---
type: quickstart guide
title: Spec Workflow Quickstart
description: Install Spec Workflow in Claude Code, verify the running review tracker, and take an idea through operator-approved stages to a local handoff. Find the right guide or test for your task.
tags: [Claude Code, spec workflow, review tracker, quickstart]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-09T11:59:42.574Z
sources:
  - id: openwiki-source-09160a15c85836458c6d2077
    resource: repo://.claude-plugin/marketplace.json
  - id: openwiki-source-70991026f1538e8215a8789e
    resource: repo://docs/development.md
  - id: openwiki-source-0ab62a3d1e78887e3b5ee4ff
    resource: repo://docs/experiments.md
  - id: openwiki-source-1453aa758a930efe85c45f2d
    resource: repo://docs/getting-started.md
  - id: openwiki-source-3e4edd106fa6a8bf23b2624b
    resource: repo://orca-plugin/main.mjs
  - id: openwiki-source-385e8348f9dc91e4d21d43b4
    resource: repo://orca-plugin/README.md
  - id: openwiki-source-f8f7485c982d16fb1dbda63a
    resource: repo://orca-plugin/test/worker.test.mjs
  - id: openwiki-source-097bc59f6e3da0207b021839
    resource: repo://plugins/spec-workflow/.claude-plugin/plugin.json
  - id: openwiki-source-85272c0d19b17d10c89f17c1
    resource: repo://plugins/spec-workflow/.mcp.json
  - id: openwiki-source-98d71025b77487724cd7b4f3
    resource: repo://plugins/spec-workflow/README.md
  - id: openwiki-source-552a575d1cf79b9b27935e6c
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-environment.mjs
  - id: openwiki-source-fca918fe3996ebc9dd969a7e
    resource: repo://plugins/spec-workflow/review-tracker/bin/review-tracker.sh
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-41f2437fc9ba331a6366db31
    resource: repo://plugins/spec-workflow/review-tracker/server/package.json
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-cbb86eef78984002a0315209
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-check.test.mjs
  - id: openwiki-source-e896d4d70e023a124f48bf08
    resource: repo://plugins/spec-workflow/review-tracker/test/launcher.sh
  - id: openwiki-source-bc86c7a63b5a441fea61ce62
    resource: repo://plugins/spec-workflow/review-tracker/test/orbstack.mjs
  - id: openwiki-source-7ba7409729c2f116d763a29c
    resource: repo://plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs
  - id: openwiki-source-7ed42e1d9ce646b6b1be4455
    resource: repo://plugins/spec-workflow/review-tracker/test/release.test.mjs
  - id: openwiki-source-efc3861f05f5a4bcda1147e1
    resource: repo://plugins/spec-workflow/skills/spec-environment/SKILL.md
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-23d65fa44eb076b792ff6ab9
    resource: repo://plugins/spec-workflow/skills/spec-pr-review/SKILL.md
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-12-09T11:59:42.574Z" }
---

# Spec Workflow Quickstart

This guide covers **Spec Workflow 0.29.0 / review-tracker 1.29.0**. The [marketplace](../.claude-plugin/marketplace.json) and [plugin manifest](../plugins/spec-workflow/.claude-plugin/plugin.json) report the plugin version. The server reports its own version at runtime; the `1.8.0` in the server's [npm package metadata](../plugins/spec-workflow/review-tracker/server/package.json) is neither the plugin version nor the live compatibility check.

The plugin ships the workflow skills and two stdio MCP entries: `review-tracker` and `orbstack`. Both use the same launcher and server code; `--orbstack` exposes only the four deployment tools. The separately installed Orca panel is a UI, not another tracker.

**Upgrading an old run?** [Plugin 0.22.0](../plugins/spec-workflow/README.md#0220--a-build-proves-its-work-locally-tracker-1260) introduced approved environment recipes and local proof for new builds and moved model checking of known issues into optional `spec-guard`. Builds opened before tracker 1.26.0 resume under their original rules. Plugin 0.23.0 added `/spec-environment` for setting up or revising recipes outside a build, without changing the tracker version or adding an MCP tool. Use the current skill instructions, not manifest descriptions or historical release notes, for today's requirements.

## Install and verify the running tracker

1. Clone the repository and run these commands **in Claude Code**:

   ```text
   /plugin marketplace add <path to your clone>
   /plugin install spec-workflow@spec-workflow-local
   ```

2. If you previously registered a user-scoped standalone tracker, remove it from a terminal with `claude mcp remove review-tracker -s user`. **Start a new Claude Code session** after installing or updating; a live session keeps the server it started with.
3. Check that `claude mcp list` shows `plugin:spec-workflow:review-tracker` connected. In the new session, ask Claude to call `mcp__plugin_spec-workflow_review-tracker__list_runs` with `{}` and report `server_version`. Expect `1.29.0` for this release. Plan review and builds (including light mode) and PR review stop if it is absent or below `1.29.0`; old servers can ignore `min_server_version`. If the tool is missing, check for `--strict-mcp-config` or a project override as well as plugin installation and launcher errors.

**Prerequisites.** The [launcher](../plugins/spec-workflow/review-tracker/bin/review-tracker.sh) needs Node 22 or newer. It uses `REVIEW_TRACKER_NODE` if set; otherwise it tries `node` on `PATH`, then conventional nvm and Homebrew locations. If the `PATH` binary is too old, set an explicit newer binary; version validation happens after selection. For the default paid lanes, have `claude` and `codex` installed and signed in on the login `PATH`; add `muse` or `grok` only if selected. Builds use Git worktrees and resolve project check tools on the captured login `PATH`, not the MCP server's `PATH`. Have Docker with a working `orbstack` context for local deployments. Browser QA uses `npx` for a private headless Playwright MCP. PR review uses `gh` with access to the target PR and a local checkout of its repo.

## Start with an idea, or resume by slug

From the target project, try `/spec-flow add a --json flag to the export command`. To pick up existing work, use `/spec-flow <slug>` or pass the spec or plan path. [Spec Flow](../plugins/spec-workflow/skills/spec-flow/SKILL.md) re-derives the stage from files and tracker state rather than chat history.

```mermaid
flowchart LR
    Trace["0. Optional: spec-deep-dive"] -->|Trace| Interview["1. spec-interview"]
    Interview -->|Approved spec| Plan["2. spec-ralplan"]
    Plan -->|Approved plan| Ready{"Approved recipes for all affected repos?"}
    Ready -->|Yes| Build["3. spec-ralph"]
    Ready -->|No| Setup["Unnumbered: offer spec-environment"]
    Setup -->|Recheck| Ready
    Build -->|Build closed complete| Guard["4. Optional: spec-guard"]
```
*The arrows show prerequisites, not automatic transitions: an idea starts at the interview; an unexplained failure can start with a deep dive and its trace.*

**Approval checkpoints.** Spec Flow briefs the exact next action, lanes, cost, and blockers, then waits for an explicit **Go**. That Go does not approve the spec or plan on your behalf, cover a changed brief, or opt you into unattended continuation. Unattended continuation defaults to no; a separate yes authorizes a dispatcher and paid headless decision sessions.

**Before stage 3.** Each affected repo needs an approved `.spec-ralph/environment.json`. If one is missing, invalid, or unapproved, Spec Flow offers [spec-environment](../plugins/spec-workflow/skills/spec-environment/SKILL.md) rather than starting the build. You can also request it directly: `/spec-environment <repo> | --workspace <root> [--plan <plan>] [--revise]`. It shows the draft inline Compose recipe before writing, then checks it, trials host setup and tools plus a local deployment, and records approval only for the exact hash that passed. An edit invalidates that approval. For a hand-written recipe, the operator runs the approval command the tracker prints. The build never writes or approves a recipe, and approval does not replace its own passing preflight against the same recipe, base commit, login `PATH`, and repo set.

**PR review is separate.** To review someone else's PR, use `/spec-pr-review` or give its reference to `/spec-flow`, which uses the PR review brief and waits for Go. This route uses the shared tracker and local evidence to prepare a draft for the operator, not to edit the PR or post the review.

## Find your artifacts and inspect the handoff

- **Spec and plan:** `.claude/specs/<slug>.md` and `.claude/specs/<slug>.plan.md` are the operator-approved contracts. Look beside them for `<slug>.trace.md` if there was an investigation and `<slug>.known-issues.md` for deferred issues. Single-repo plan review state lives in `review-run/tracker.json`; workspace plan review state lives under `<workspace>/.spec-ralph/reviews/<slug>/review-run/`.
- **Build:** `spec-ralph` routes worktree tasks in waves, checks their merges, and runs gate review. In one repo, look for `<repo>/.spec-ralph/tracker.json`, `.spec-ralph/report.md`, and lane, wave, and gate output under `.spec-ralph/<run8>/`. For a workspace build, use `<workspace>/.spec-ralph/runs/<run8>/` and the `state.json` index under the workspace's `.spec-ralph/`.
- **Proof and delivery:** `complete` requires the latest qualifying receipt for each checked claim on the merged revision to be verified and come from a deployment of the approved recipe. If a claim cannot be shown locally, the operator must supply the reason at creation; the report lists it as **not shown locally**. The final brief gives the outcome, integration branch logs, report, receipts, and open work. Inspect the **local** `spec-ralph/<slug>-<run8>/integration` branch and report; in a workspace, the branches belong together and should be merged in dependency order. Delivery merges, pushes, and opening a PR are the operator's steps.
- **Optional guard:** After a build closes `complete`, the final brief can offer `spec-guard` for the known issues the operator picks. It writes `<slug>.guards.md` beside the spec and updates the chosen entries' statuses. It is not required for delivery.

## Go straight to the guide for your task

| If you want to… | Start here |
|---|---|
| Trace an unexplained failure before planning, or take an idea through approvals | [Spec lifecycle](workflows/spec-lifecycle.md) |
| Model-check a deferred known issue after a complete build | [Property guards](workflows/property-guards.md) |
| Write a plan the tracker can parse and understand why review is held | [Plan review](workflows/plan-review.md) |
| Run a build, interpret its checks and proof, or inspect the local handoff | [Build waves](workflows/build-waves.md) |
| Change multiple repos | [Multi-repo builds](workflows/multi-repo-builds.md): use a `.spec-workspace.json` root, one repo per step, and one local integration branch per repo. Do not use `--light`. |
| Review someone else's PR and hand off a draft | [PR review](workflows/pr-review.md) |
| Trace MCP dispatch and persistence | [Tracker runtime](architecture/tracker-runtime.md) |
| Prepare a deployment or fix recipe, approval, or preflight failures | [Approved environments](architecture/approved-environments.md) and [environment troubleshooting](operations/recovery.md#diagnose-an-environment-blocker-before-starting-a-build) |
| Reuse a local QA procedure for a user-visible flow | [Verification maps](workflows/verification-maps.md). Use `/spec-environment <repo> --verification` to author a feature; a missing map does not block the build. |
| Resume an interrupted run, clear a hold, or understand unattended limits | [Recovery](operations/recovery.md). Use the run's own tracker and `next_action` for reviews or `impl_status` for builds; an index can lag. |
| Inspect model CLI boundaries or add a visual status panel | [Model lanes](integrations/model-lanes.md) or [Orca panel](integrations/orca-panel.md). The panel reads artifacts; its Go sends control back to Claude Code, where the stage checkpoint still applies. |
| Measure a run | [Experiment capture](operations/experiment-capture.md): initialize a manifest before work and pass `--experiment <manifest.json>`. Capture does not change gates or approvals. |

## Check a contributor change

For local regression checks without paid model lanes, use the [launcher fixture](../plugins/spec-workflow/review-tracker/test/launcher.sh) for manifest startup and tool discovery, [P-24 release tests](../plugins/spec-workflow/review-tracker/test/release.test.mjs) for version alignment, [environment-check tests](../plugins/spec-workflow/review-tracker/test/environment-check.test.mjs) for trial and approval, or the [scripted end-to-end test](../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs) for build preflight and receipt enforcement with fake Docker. From the repository root, the ordinary suite starts with `zsh plugins/spec-workflow/review-tracker/test/run-all.sh`; use `RT_ONLY` to select shards by name. The suites target macOS; see [Development](../docs/development.md#platform) for Linux caveats.

For real deployment behavior, run the separate [live OrbStack test](../plugins/spec-workflow/review-tracker/test/orbstack.mjs) with `node plugins/spec-workflow/review-tracker/test/orbstack.mjs`. It needs a running `orbstack` context and a locally available `nginx:latest` image. See [Choosing and Running Repository Tests](testing/test-suite.md) for the test matrix.
