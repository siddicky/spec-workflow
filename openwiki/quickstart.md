---
type: quickstart guide
title: Spec Workflow Quickstart
description: Install Spec Workflow in Claude Code or Antigravity CLI, verify the active tracker, and take an idea through operator-approved stages to a local handoff. Find the right workflow, recovery guide, or contributor test for your task.
tags: [Claude Code, Antigravity CLI, spec workflow, review tracker, quickstart]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-15T04:40:53.789Z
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
  - id: openwiki-source-c41b5f81f895f465e3d91f01
    resource: repo://plugins/spec-workflow/.antigravity-plugin/plugin.json
  - id: openwiki-source-097bc59f6e3da0207b021839
    resource: repo://plugins/spec-workflow/.claude-plugin/plugin.json
  - id: openwiki-source-85272c0d19b17d10c89f17c1
    resource: repo://plugins/spec-workflow/.mcp.json
  - id: openwiki-source-bd1dde8c84f05731a08194c9
    resource: repo://plugins/spec-workflow/mcp_config.json
  - id: openwiki-source-98d71025b77487724cd7b4f3
    resource: repo://plugins/spec-workflow/README.md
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
  - id: openwiki-source-2da284d1849d9984ee2a07d9
    resource: repo://plugins/spec-workflow/rules/AGENTS.md
  - id: openwiki-source-efc3861f05f5a4bcda1147e1
    resource: repo://plugins/spec-workflow/skills/spec-environment/SKILL.md
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-23d65fa44eb076b792ff6ab9
    resource: repo://plugins/spec-workflow/skills/spec-pr-review/SKILL.md
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
  - id: openwiki-source-9d368a8b963b6bb564142af7
    resource: repo://plugins/spec-workflow/skills/spec-settings/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-12-15T04:40:53.789Z" }
---

# Spec Workflow Quickstart

## Install and verify the running tracker

Clone the repository, then install in your host:

**Claude Code** — run these commands in Claude Code:

```text
/plugin marketplace add <path to your clone>
/plugin install spec-workflow@spec-workflow-local
```

If you previously registered a user-scoped standalone tracker in Claude Code, remove it from a terminal with `claude mcp remove review-tracker -s user` so it does not run alongside the bundled copy.

**Antigravity CLI** — run from a terminal:

```sh
agy plugin install <path to your clone>/plugins/spec-workflow
```

After installing or updating, **start a new session in your host**. A live session keeps the tracker it started with. In the new session, ask the assistant to call the tracker’s `list_runs` with `{}` and report `server_version` and `capabilities`:

| Host | Bundled tracker key | Tool to call |
|---|---|---|
| Claude Code | `review-tracker` | `mcp__plugin_spec-workflow_review-tracker__list_runs` |
| Antigravity CLI | `tracker` | `mcp_spec-workflow_tracker_list_runs` |

Use the server keys in the [Claude Code MCP config](../plugins/spec-workflow/.mcp.json) and [Antigravity MCP config](../plugins/spec-workflow/mcp_config.json). Both hosts also register `orbstack`; it uses the same stdio launcher with `--orbstack` and exposes only the four deployment tools. The separately installed Orca panel is a UI, not another tracker.

**Expect `server_version: "1.31.0"` for this checkout.** The [marketplace](../.claude-plugin/marketplace.json) and the [Claude Code](../plugins/spec-workflow/.claude-plugin/plugin.json) and [Antigravity](../plugins/spec-workflow/.antigravity-plugin/plugin.json) manifests identify the plugin as **0.31.0**. The `1.8.0` in the server’s [npm package metadata](../plugins/spec-workflow/review-tracker/server/package.json) is not the live version. The current skill compatibility floor is **1.29.0**, not the bundled version: plan review and builds (including light mode) and PR review stop if `server_version` is missing or below that floor. Older servers can ignore `min_server_version`, so checking the live response matters.

For plan review and builds through Spec Flow, also check for `effort_only_routing`, `visual_verification_routing`, and `auto_mode_audit`. A missing capability blocks the stage even if the version looks right. Direct `spec-ralplan` checks effort routing and auto auditing; direct `spec-ralph` checks all three. PR review checks the version floor separately. If the response is stale, reinstall or update the plugin as needed and start a fresh session before retrying.

If the tool is missing, confirm the plugin is installed in the current host and check for launcher errors. In Claude Code, `claude mcp list` should show `plugin:spec-workflow:review-tracker` connected; `--strict-mcp-config` or a project override can hide the bundled tools.

### Prerequisites

- **Tracker:** Node 22 or newer. The [launcher](../plugins/spec-workflow/review-tracker/bin/review-tracker.sh) uses `REVIEW_TRACKER_NODE` if set; otherwise it checks `PATH`, then conventional nvm and Homebrew locations. If the selected `PATH` binary is too old, point `REVIEW_TRACKER_NODE` at a newer binary: the launcher validates the version after choosing the binary.
- **Paid lanes:** Install and sign in to `claude` and `codex` for the defaults. Install `agy`, `muse`, or `grok` as a companion only if you select that provider. Installing the plugin in a host is separate from choosing which CLI runs a lane.
- **Builds and local QA:** Have Git and the target project’s check tools on the login `PATH` captured for worktree tasks, not just on the MCP server’s `PATH`. Have Docker with a working `orbstack` context for local deployments. Browser QA uses `npx` for a private headless Playwright MCP. TypeSafe is optional for test-edit review; without it the build uses a built-in heuristic.
- **PR review:** Have `gh` with access to the target PR and a local checkout of its repo.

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

**Interactive by default.** Spec Flow briefs the exact next action, lanes, cost, and blockers, then waits for an explicit **Go**. That Go does not replace a stage’s own approval or cover a changed brief. To force interactive checkpoints even if auto is saved in `/spec-settings`, use `/spec-flow <idea-or-slug> --no-auto`.

**Opt-in auto mode.** Use `--auto` for this invocation or enable auto in `/spec-settings`. Investigation and interview still require human input, including initial spec approval. After that approval, auto prints the brief and can take recommended actions at unblocked plan and build checkpoints. It can start recipe setup only when a missing or unapproved recipe is the sole blocker. It does not override a held gate, invent reasons for missing proof or a preflight bypass, or start the optional guard. The separate PR review route still requires Go.

**Unattended is a separate choice.** It defaults to no, including in auto mode unless you explicitly pass `--unattended`. Opt in only if you want a dispatcher to continue without your session and paid headless sessions to make gate and replan decisions. It stops for a pause, remote hold, wave cap, or two sessions that leave the same decision pending.

**Before stage 3.** Start from an approved plan with plan mode off. Every affected repo needs a clean tracked working tree, no leftover build worktrees from a closed run, and no claim held by another open build. Each repo also needs an approved `.spec-ralph/environment.json`. If one is missing, invalid, or unapproved, Spec Flow offers [spec-environment](../plugins/spec-workflow/skills/spec-environment/SKILL.md) rather than starting the build. You can also invoke it directly with `/spec-environment <repo>` or `/spec-environment --workspace <root>`, with `[--plan <plan>]` and `[--revise]` as needed. Recipe setup requires plan mode off, a working `docker --context orbstack info`, no open build on the repo, and a recipe path that is not tracked by Git. The skill shows the draft inline Compose recipe before writing. In interactive mode, **Write it** authorizes writing and trialing host setup, tools, and a local deployment; in auto mode the skill logs its selection of **Write it** instead of asking. A failed trial does not approve the recipe. Approval covers only the exact hash that passed; edits invalidate it. For a hand-written recipe, the operator can run the approval command the tracker prints. The build never writes or approves a recipe.

**Build preflight is separate from recipe approval.** `spec-ralph` runs `preflight_impl_run` with the proposed creation arguments before `create_impl_run`. The pass must match the recipe hash, base commit, login `PATH`, repo set, and Verification probing policy. Probing is on by default; when enabled, the tracker also checks a digest of the plan, its Verification coverage, and the captured baselines. Fix any `ok: false` item before creation. A successful creation consumes the pass, so run preflight again for the next build.

**Upgrading an old run?** [Plugin 0.22.0](../plugins/spec-workflow/README.md#0220--a-build-proves-its-work-locally-tracker-1260) introduced approved environment recipes and local proof for new builds and moved model checking of known issues into optional `spec-guard`. Builds opened before tracker 1.26.0 resume under their original rules. Plugin 0.23.0 added `/spec-environment` for setup outside a build without changing the tracker version or adding an MCP tool. Use the current skill instructions for today’s requirements.

**PR review is separate.** To review someone else’s PR, use `/spec-pr-review` or give its reference to `/spec-flow`, which uses the PR review brief and waits for Go. This route uses the shared tracker and local evidence to prepare a draft for the operator, not to edit the PR or post the review.

## Find your artifacts and inspect the handoff

- **Spec and plan:** `.claude/specs/<slug>.md` and `.claude/specs/<slug>.plan.md` are the operator-approved contracts. Look beside them for `<slug>.trace.md` if there was an investigation and `<slug>.known-issues.md` for deferred issues. Single-repo plan review state lives in `review-run/tracker.json`; workspace plan review state lives under `<workspace>/.spec-ralph/reviews/<slug>/review-run/`.
- **Build:** `spec-ralph` routes worktree tasks in waves, checks their merges, and runs gate review. In one repo, look for `<repo>/.spec-ralph/tracker.json`, `.spec-ralph/report.md`, and lane, wave, and gate output under `.spec-ralph/<run8>/`. For a workspace build, use `<workspace>/.spec-ralph/runs/<run8>/` and the `state.json` index under the workspace’s `.spec-ralph/`.
- **Proof and delivery:** `complete` requires the latest qualifying receipt for each checked claim on the merged revision to be verified and come from a deployment of the approved recipe. If a claim cannot be shown locally, the operator must supply the reason at creation; the report lists it as **not shown locally**. The final brief gives the outcome, integration branch logs, report, receipts, and open work. Inspect the **local** `spec-ralph/<slug>-<run8>/integration` branch and report. In a workspace, merge the coordinated branches in dependency order. Delivery merges, pushes, and opening a PR are the operator’s steps.
- **Optional guard:** After a build closes `complete`, the final brief can offer `spec-guard` for the known issues the operator picks. It writes `<slug>.guards.md` beside the spec and updates the chosen entries’ statuses. It is not required for delivery.

## Go straight to the guide for your task

| If you want to… | Start here |
|---|---|
| Investigate a failure or take an idea through approvals | [Spec lifecycle](workflows/spec-lifecycle.md) |
| Write a plan the tracker can parse or understand a review hold | [Plan review](workflows/plan-review.md) |
| Run a build or inspect the integration branch and proof | [Build waves](workflows/build-waves.md) |
| Change multiple repos | [Multi-repo builds](workflows/multi-repo-builds.md): use a `.spec-workspace.json` root, one repo per step, and one local integration branch per repo. Do not use `--light`. |
| Prepare a deployment or fix a failed preflight | [Approved environments](architecture/approved-environments.md) and [environment troubleshooting](operations/recovery.md#diagnose-an-environment-blocker-before-starting-a-build) |
| Reuse QA steps for a user-visible flow | [Verification maps](workflows/verification-maps.md): author a feature with `/spec-environment <repo> --verification`. A missing map does not block the build. |
| Draft a review of someone else’s PR or model-check deferred issues after a build | [PR review](workflows/pr-review.md) or [Property guards](workflows/property-guards.md) |
| Resume an interrupted run or clear a hold | [Recovery](operations/recovery.md): use the run’s own tracker and `next_action` for reviews or `impl_status` for builds; an index can lag. |
| Understand MCP dispatch and state ownership | [Tracker runtime](architecture/tracker-runtime.md) |
| Configure model lanes or add a visual panel | [Model lanes](integrations/model-lanes.md) or [Orca panel](integrations/orca-panel.md). Use `/spec-settings` for routing defaults and the TypeSafe key; it changes no existing run. The panel reads artifacts and sends Go back to Claude Code, where the stage checkpoint still applies. |
| Measure a run or compare workflows in a study | [Experiment Capture and Study Evaluation](operations/experiment-capture.md): initialize a manifest before work and pass `--experiment <manifest.json>`. Capture does not change gates or approvals. The guide also covers assigning study arms, preparing blinded packets for independent evaluation, and analyzing results. |
| Validate a contributor change | [Test suite](testing/test-suite.md) and the focused checks below. |

## Check a contributor change

For local regression checks without paid model lanes, use the [launcher fixture](../plugins/spec-workflow/review-tracker/test/launcher.sh) for Claude Code manifest startup and tool discovery, the [P-24 release tests](../plugins/spec-workflow/review-tracker/test/release.test.mjs) for marketplace and both host manifest versions, the runtime version, and the separate skill floors, [environment-check tests](../plugins/spec-workflow/review-tracker/test/environment-check.test.mjs) for trial and approval, or the [scripted end-to-end test](../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs) for build preflight and receipt enforcement with fake Docker. From the repository root, the ordinary suite starts with `zsh plugins/spec-workflow/review-tracker/test/run-all.sh`; use `RT_ONLY` to select shards by name. The suites target macOS; see [Development](../docs/development.md#platform) for Linux caveats.

For real deployment behavior, run the separate [live OrbStack test](../plugins/spec-workflow/review-tracker/test/orbstack.mjs) with `node plugins/spec-workflow/review-tracker/test/orbstack.mjs`. It needs a running `orbstack` context and a locally available `nginx:latest` image.
