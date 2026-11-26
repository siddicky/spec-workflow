---
type: quickstart guide
title: Spec Workflow Quickstart
description: Install Spec Workflow in Claude Code, verify the live review tracker, and take an idea through operator-approved stages to a local handoff. Find the workflow, runtime, recovery, integration, or test guide for your task.
tags: [Claude Code, spec workflow, review tracker, quickstart]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-26T19:28:40.996Z
sources:
  - id: openwiki-source-09160a15c85836458c6d2077
    resource: repo://.claude-plugin/marketplace.json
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
  - id: openwiki-source-fca918fe3996ebc9dd969a7e
    resource: repo://plugins/spec-workflow/review-tracker/bin/review-tracker.sh
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-e896d4d70e023a124f48bf08
    resource: repo://plugins/spec-workflow/review-tracker/test/launcher.sh
  - id: openwiki-source-7ba7409729c2f116d763a29c
    resource: repo://plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs
  - id: openwiki-source-7ed42e1d9ce646b6b1be4455
    resource: repo://plugins/spec-workflow/review-tracker/test/release.test.mjs
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-23d65fa44eb076b792ff6ab9
    resource: repo://plugins/spec-workflow/skills/spec-pr-review/SKILL.md
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-26T19:28:40.996Z" }
---

# Spec Workflow Quickstart

This guide covers **Spec Workflow 0.22.0 / review-tracker 1.26.0** (PR #28, `83f3679`). The Claude Code plugin ships the workflow skills, the local `review-tracker` MCP server, and an `orbstack` MCP entry point that exposes only the deployment tools from the same server code. The separately installed Orca panel is a UI, not another tracker.

## Install and verify the running tracker

1. Clone the repository and run these commands **in Claude Code**:

   ```text
   /plugin marketplace add <path to your clone>
   /plugin install spec-workflow@spec-workflow-local
   ```

2. If you previously registered a user-scoped standalone tracker, remove it from a terminal with `claude mcp remove review-tracker -s user`. **Start a new Claude Code session** after installing or updating; a live session keeps the server it started with.
3. Check that `claude mcp list` shows `plugin:spec-workflow:review-tracker` connected. In the new session, ask Claude to call `mcp__plugin_spec-workflow_review-tracker__list_runs` with `{}` and report `server_version`. Expect `1.26.0` for this release; plan review, builds (including light mode), and PR review require at least that version. An absent version also blocks: old servers can ignore `min_server_version`. If the tool is missing, check for `--strict-mcp-config` or a project override as well as plugin installation and launcher errors.

**Prerequisites.** The [launcher](../plugins/spec-workflow/review-tracker/bin/review-tracker.sh) needs Node 22 or newer. It uses `REVIEW_TRACKER_NODE` if set; otherwise it tries `node` on `PATH`, then conventional nvm and Homebrew locations. If the `PATH` binary is too old, set an explicit newer binary; version validation happens after selection. For the default paid lanes, have `claude` and `codex` installed and signed in on the login `PATH`; add `muse` or `grok` only if selected. For builds, also have Git, the repo's check tools on that `PATH`, and Docker with a working `orbstack` context for local deployments. Browser QA uses `npx` for a private Playwright MCP. PR review uses `gh` with access to the target PR.

## Start with an idea, or resume by slug

From the target project, try `/spec-flow add a --json flag to the export command`. To pick up existing work, use `/spec-flow <slug>` or pass the spec or plan path. [Spec Flow](../plugins/spec-workflow/skills/spec-flow/SKILL.md) re-derives the stage from files and tracker state rather than chat history.

```mermaid
flowchart LR
    Trace["Optional: spec-deep-dive"] --> Interview["1. spec-interview"]
    Interview -->|Approved spec| Plan["2. spec-ralplan"]
    Plan -->|Approved plan| Build["3. spec-ralph"]
    Build -->|Build closed complete| Guard["4. Optional: spec-guard"]
```

The arrows show what each next stage needs, not automatic transitions. An idea starts at the interview; an unexplained failure can start with a deep dive and its trace.

The interview produces `.claude/specs/<slug>.md`; planning produces the reviewed `.claude/specs/<slug>.plan.md`. The build routes worktree tasks in waves, checks and reviews their merges, and hands back a **local** `spec-ralph/<slug>-<run8>/integration` branch and `.spec-ralph/report.md`. Guard checks only the known issues the operator selects after a `complete` build and records results in `<slug>.guards.md` beside the spec. It is not required for delivery. To review someone else's PR, use the separate `/spec-pr-review` route: it uses the shared tracker and local evidence to prepare a draft for operator review, not to edit the PR or post on the operator's behalf.

**Approval and handoff.** Spec Flow briefs the exact next action, lanes, cost, and blockers, then waits for an explicit **Go**. That Go does not approve the spec or plan on your behalf, cover a changed brief, or opt you into unattended paid decisions. A new build needs an operator-approved `.spec-ralph/environment.json` in each affected repo and a matching passing preflight. Run the approval command the tracker prints yourself. `complete` requires current verified deployment receipts for claims with checks; operator-supplied reasons for claims that cannot be shown locally are recorded separately. Inspect the report and branch before you merge, push, or open a PR yourself; the workflow does none of those delivery steps.

## Go straight to the guide for your task

| If you want to… | Start here |
|---|---|
| Investigate a failure, approve a spec, or check a shipped known issue | [Spec lifecycle](workflows/spec-lifecycle.md) |
| Write a plan the tracker can parse and understand why review is held | [Plan review](workflows/plan-review.md) |
| Run a build, interpret its checks and proof, or inspect the local handoff | [Build waves](workflows/build-waves.md) |
| Change multiple repos | [Multi-repo builds](workflows/multi-repo-builds.md): use a `.spec-workspace.json` root, one repo per step, and one local integration branch per repo. Do not use `--light`. |
| Review someone else's PR and hand off a draft | [PR review](workflows/pr-review.md) |
| Trace MCP dispatch, persistence, or deployment evidence | [Tracker runtime](architecture/tracker-runtime.md) and the [server entry point](../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) |
| Resume an interrupted run, clear a hold, or understand unattended limits | [Recovery](operations/recovery.md). Use the run's own tracker and `next_action` for reviews or `impl_status` for builds; an index can lag. |
| Inspect model CLI boundaries or add a visual status panel | [Model lanes](integrations/model-lanes.md) or [Orca panel](integrations/orca-panel.md). The panel reads artifacts; its Go sends control back to Claude Code, where the stage checkpoint still applies. |
| Measure a run | [Experiment capture](operations/experiment-capture.md): initialize a manifest before work and pass `--experiment <manifest.json>`. Capture does not change gates or approvals. |
| Check a change without paying for model lanes | [Test suite](testing/test-suite.md). Start with the [launcher fixture](../plugins/spec-workflow/review-tracker/test/launcher.sh) for MCP startup, [release tests](../plugins/spec-workflow/review-tracker/test/release.test.mjs) for version alignment, or the [scripted end-to-end test](../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs) for recipe approval, preflight, and proof at close. |
