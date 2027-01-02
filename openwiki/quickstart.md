---
type: quickstart guide
title: Spec Workflow Quickstart
description: Install Spec Workflow in Claude Code, Antigravity CLI, or Codex, check the live tracker, and take an idea through operator-approved stages to a local handoff. Find the right workflow, recovery guide, or contributor test.
tags: [Claude Code, Antigravity CLI, Codex, spec workflow, review tracker, quickstart]
verified:
  - by: openwiki/0.11.0
    at: 2027-01-02T08:11:11.057Z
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
  - id: openwiki-source-3f83ce60c5894199a8be1b0b
    resource: repo://plugins/spec-workflow/.codex-plugin/plugin.json
  - id: openwiki-source-85272c0d19b17d10c89f17c1
    resource: repo://plugins/spec-workflow/.mcp.json
  - id: openwiki-source-f43d03e445db7bb07cb7db79
    resource: repo://plugins/spec-workflow/codex.mcp.json
  - id: openwiki-source-bd1dde8c84f05731a08194c9
    resource: repo://plugins/spec-workflow/mcp_config.json
  - id: openwiki-source-fb69325187a4e0728ed64c9c
    resource: repo://plugins/spec-workflow/plugin.json
  - id: openwiki-source-98d71025b77487724cd7b4f3
    resource: repo://plugins/spec-workflow/README.md
  - id: openwiki-source-861d0e9a3bfeba063d9c5641
    resource: repo://plugins/spec-workflow/references/codex-runtime.md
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
  - id: openwiki-source-e08c4e0ab178189ce06000b3
    resource: repo://plugins/spec-workflow/review-tracker/test/run-all.sh
  - id: openwiki-source-7ce183d918bc2d44b1682662
    resource: repo://plugins/spec-workflow/review-tracker/test/schema-and-protocol.test.mjs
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
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
generated: { by: "openwiki/0.11.0", at: "2027-01-02T08:11:11.057Z" }
---

# Spec Workflow Quickstart

## Install and verify the running tracker

Clone the repository, then install in your host:

**Claude Code** — run inside Claude Code:

```text
/plugin marketplace add <path to your clone>
/plugin install spec-workflow@spec-workflow-local
```

If you previously registered a user-scoped standalone tracker, remove it from a terminal with `claude mcp remove review-tracker -s user` so it does not run alongside the bundled copy.

**Antigravity CLI** — run from a terminal:

```sh
agy plugin install <path to your clone>/plugins/spec-workflow
```

**Codex** — run from a terminal:

```sh
codex plugin marketplace add /path/to/spec-workflow
codex plugin add spec-workflow@spec-workflow-local
```

To refresh an updated local Codex checkout, run `codex plugin remove spec-workflow@spec-workflow-local`, then repeat `codex plugin add spec-workflow@spec-workflow-local`.

**Start a new host session after installing or updating.** A live session keeps the tracker it started with. In the new session, ask the assistant to call `list_runs` with `{}` and report `server_version` and `capabilities`.

| Host | Bundled tracker key | Tool to call |
|---|---|---|
| Claude Code | `review-tracker` | `mcp__plugin_spec-workflow_review-tracker__list_runs` |
| Antigravity CLI | `tracker` | `mcp_spec-workflow_tracker_list_runs` |
| Codex | `review-tracker` | `list_runs` on `review-tracker`; search deferred tools by server and base name if needed |

The [marketplace](../.claude-plugin/marketplace.json) and plugin manifests identify **plugin 0.54.0**. The [server package](../plugins/spec-workflow/review-tracker/server/package.json) identifies the bundled **tracker 1.53.0**. Only `list_runs` tells you which version and capabilities are live.

**Plan review and builds require tracker 1.53.0 or later**, including light and workspace runs. Standalone PR review requires **1.29.0**. A missing or below-floor `server_version` blocks the route before creation; older servers can ignore `min_server_version` on creation. Even at the right version, compare the live capabilities with the route’s requirements:

| Route | Required capabilities |
|---|---|
| Spec Flow: plan review or build checkpoint | `effort_only_routing`, `visual_verification_routing`, `auto_mode_audit`, `acceptance_contracts`, `evidence_ledger`, `ship_decision`, `effect_surface` |
| Direct `spec-ralplan` | `effort_only_routing`, `auto_mode_audit`, `effect_surface` |
| `spec-ralph` | `effort_only_routing`, `visual_verification_routing`, `auto_mode_audit`, `acceptance_contracts`, `plan_adherence`, `ship_decision`, `effect_surface` |

`effect_surface` confirms the tracker understands a plan step’s `Effects:` declaration instead of treating it as plain text. See [Plan contracts and review](workflows/plan-review.md).

Build options add checks: `mutation` for `--mutation off`, `hold_policy` for a supplied or saved policy, `hold_timeout` for `ask_timeout` or `always_back`, and `executor_high` for a supplied or saved high-tier executor model. Runtime checks that run Vitest files also require `strict_structured_checks`. A missing required capability is a blocker, not permission to proceed. Update or reinstall if needed, then start a fresh session and check again.

If tools are missing, confirm the plugin is enabled and check for launcher errors. In Claude Code, `claude mcp list` should show `plugin:spec-workflow:review-tracker` connected; `--strict-mcp-config` or a project override can hide it. In Codex, check `/mcp` or `codex mcp list`. All three hosts also register `orbstack`: it uses the same stdio launcher with `--orbstack` and exposes only the four deployment tools. The separately installed Orca panel is a UI, not another tracker.

Codex keeps runs outside its plugin cache. To resume across sessions or hosts, keep the same project path and tracker state directory. The shared index defaults to `${XDG_STATE_HOME:-~/.local/state}/review-tracker/`; export `REVIEW_TRACKER_STATE_DIR` before launching the host if you override it. See [Tracker runtime](architecture/tracker-runtime.md).

### Prerequisites

- **Tracker:** Node 22+. The [launcher](../plugins/spec-workflow/review-tracker/bin/review-tracker.sh) uses `REVIEW_TRACKER_NODE` if set; otherwise it checks `PATH`, then conventional nvm and Homebrew locations. If the selected binary is too old, point `REVIEW_TRACKER_NODE` to a newer one.
- **Paid lanes:** Install and sign in to `claude` and `codex` for the defaults. Install `agy`, `muse`, or `grok` as a companion only if selected. The plugin host and lane provider are separate choices.
- **Builds and local QA:** Have Git and `zsh`. Put your check tools on the login `PATH` captured with `zsh -lc`. For deployment evidence, have Docker and a working `orbstack` context; the tracker calls `docker --context orbstack` explicitly. Browser QA instead uses `npx` to start private headless Playwright MCP. TypeSafe is optional for test-edit review; without it, the build uses a built-in heuristic.
- **PR review:** Have `gh` with access to the target PR and a local checkout of its repo.

## Start or resume in the target project

| Host | Start with an idea | Resume |
|---|---|---|
| Claude Code or Antigravity CLI | `/spec-flow add a --json flag to the export command` | `/spec-flow <slug>` |
| Codex | `$spec-workflow:spec-flow add a --json flag to the export command` | `$spec-workflow:spec-flow <slug>` |

You can pass a spec or plan path instead of the slug. For direct Codex stages use `$spec-workflow:spec-*`, for example `$spec-workflow:spec-interview`; the skill picker lists all nine skills. Spec Flow derives the next stage from artifacts and tracker state, not chat history. For an interrupted review or build, consult the run’s own tracker and `next_action` or `impl_status`; an index can lag. See [Recovery](operations/recovery.md).

```mermaid
flowchart LR
    Idea["New idea"] --> Interview["1. spec-interview"]
    Failure["Unexplained failure"] --> Trace["0. Optional: spec-deep-dive"]
    Trace -->|Trace| Interview
    Interview -->|Approved spec| Plan["2. spec-ralplan"]
    Plan -->|Approved plan| Ready{"Approved recipes for all affected repos?"}
    Ready -->|Yes| Preflight["Build preflight"]
    Preflight -->|Pass| Build["3. spec-ralph build waves"]
    Ready -->|No| Setup["Unnumbered: offer spec-environment"]
    Setup -->|Recheck| Ready
    Build -->|Build closed complete| Handoff["Local handoff"]
    Build -->|Complete and operator Go| Guard["4. Optional: spec-guard"]
    PR["Someone else's PR"] -->|Operator Go| Review["Separate spec-pr-review draft"]
```
*The arrows show prerequisites, not automatic transitions; PR review is separate, and guard is not required for delivery.*

**Interactive by default.** Spec Flow briefs the exact next action, lanes, cost, and blockers and waits for explicit **Go**. Go neither replaces a stage’s own approval nor covers a changed brief. Before the first brief on each interactive invocation, including a resume, choose optional features for the stages still ahead; settings fixed by an open run stay fixed. Codex asks via structured input when available and otherwise waits for a chat reply.

**Auto is opt-in.** Use `--auto` or save it in `/spec-settings`; `--no-auto` overrides a saved opt-in. Auto prints the effective flags. Investigation and interview, including initial spec approval, stay interactive. After that approval, auto can take recommended unblocked plan and build actions, or start recipe setup automatically when a missing or unapproved recipe is the sole blocker. It cannot override a held gate, invent a missing-proof or preflight-bypass reason, or start the optional guard. PR review still needs Go.

**Unattended is a separate opt-in**, off by default even in auto. It authorizes a dispatcher to continue without your session and pay for headless gate and replan decisions; the default decider needs Claude Code even if you start in Codex. It stops for a pause, remote hold, wave cap, close other than `complete`, or two attempts leaving the same decision pending. For a plan hold the default `ask` policy pauses for the operator; `auto_policy` answers by rule. Keep `--test-lifecycle on` off for a first build: it is fixed at creation and the skill warns of false passes on stored reviewer tests (KI-32, KI-36). See [Build waves](workflows/build-waves.md) and [Build evidence](workflows/build-evidence.md).

## Before building

Start with an approved plan and plan mode off. Each affected repo needs a clean tracked working tree, no leftover worktrees from a closed build, no claim held by another open build, and an approved `.spec-ralph/environment.json` whose local `base_branch` tip matches the checkout. For multiple repos, use a `.spec-workspace.json` root and one repo per plan step; do not use `--light`.

**Recipe approval and build preflight are separate.** If a recipe is missing, invalid, or unapproved, use `/spec-environment <repo>` or `/spec-environment --workspace <root>` (with `[--plan <plan>]` or `[--revise]` as needed). Setup requires plan mode off, a working `docker --context orbstack info`, no open build on the repo, and a recipe path not tracked by Git. **Write it** authorizes the displayed recipe’s trial; auto can select it, but host mounts always need explicit approval. The trial reruns passing setup commands and approves only the exact passing hash, with all selected workspace repos required to pass before any are approved. Edits invalidate approval. A build never writes or approves a recipe; the approval command printed for a hand-written recipe is for the operator. For trial and host-mount approval rules, see [Approved environments](architecture/approved-environments.md).

`spec-ralph` runs `preflight_impl_run` with the proposed creation arguments and `require_runtime_coverage: true` in both calls. Proceed only with `ready: true`; fix every `ok: false` item. A pass is for one build, bound to the recipe, base, login PATH, affected repos, and probing policy. Probing can capture base failures or defer checks until their steps land. Do not bypass a blocker: skip probing only at the operator’s explicit request with their verbatim reason, never for unattended runs. Builds opened before tracker 1.26.0 resume under their original rules. See [environment troubleshooting](operations/recovery.md#diagnose-an-environment-blocker-before-starting-a-build).

## Review someone else’s PR

Use `/spec-pr-review <PR>` (Codex: `$spec-workflow:spec-pr-review <PR>`) or give its reference to Spec Flow, then approve the brief with **Go**. For your own PR, use `/code-review`; if you want to address review findings on it, see the fix-round route in [PR review](workflows/pr-review.md). Leave plan mode: the review writes under `<root>/.spec-ralph/reviews/pr-<repo>-<N>/` and binds the run to the PR head. It prepares a draft without editing the PR or posting the review. With `--no-deploy`, findings are labeled “read in code, not run.” In Codex without the draft queue, look for `review.md` and `evidence.md` in the run directory.

## Inspect the local handoff

| What | Where |
|---|---|
| Approved spec and plan | `.claude/specs/<slug>.md` and `.claude/specs/<slug>.plan.md`; look beside them for `<slug>.trace.md` and `<slug>.known-issues.md` when applicable |
| Plan review state | `review-run/tracker.json`, or `<workspace>/.spec-ralph/reviews/<slug>/review-run/` for workspace review |
| Single-repo build | `<repo>/.spec-ralph/tracker.json` and `report.md`; lane, wave, and gate output in `.spec-ralph/<run8>/` |
| Workspace build | `<workspace>/.spec-ralph/runs/<run8>/`; indexed in `<workspace>/.spec-ralph/state.json` |

**Check what was proved.** Account for every acceptance criterion, pin, approved Verification command, and step with no criterion of its own (including steps covered only by a shared criterion). Each needs an automatic check, a manual procedure, or an operator-supplied reason why it cannot be shown locally. A `[manual:name]` Verification item needs a manual procedure, and a reason cannot coexist with a check. Use structured runtime checks for Vitest files. `complete` requires the latest receipt on the merged revision to be verified from an approved deployment for each check-backed claim, including the latest wave’s merge evidence. A later failed receipt supersedes an earlier pass; claims with a reason are reported as **not shown locally**. See [Build evidence](workflows/build-evidence.md) for receipt and check details.

**Review before delivering.** The final brief gives the outcome, integration branch logs, report, receipts, and open work. Inspect the local `spec-ralph/<slug>-<run8>/integration` branch; in a workspace, merge the coordinated branches in dependency order. Delivery merges, pushes, and opening a PR are the operator’s steps. With `ship_decision: true`, a build that did not converge or has an open owner-marked known issue needs a recorded PR decision, even in auto mode. `open_pull_request` records permission; it neither opens a PR nor makes an incomplete build PR-ready.

**Self-test before review or QA.** Run the plan’s `## Receipts` hand checks and exercise changed real-app flows. Record evidence in the handoff, and keep the PR in draft until every receipt passes or has a documented reason it cannot run. After a build closes `complete`, optional `spec-guard` runs only on Go and only for operator-selected known issues; it writes `<slug>.guards.md` beside the spec and updates the chosen entries’ statuses.

## Find the guide for your task

| Task | Start here |
|---|---|
| Investigate a failure or take an idea through approvals | [Spec lifecycle](workflows/spec-lifecycle.md) |
| Write a parsable plan or understand a review hold | [Plan review](workflows/plan-review.md) |
| Run a build or interpret what it proved | [Build waves](workflows/build-waves.md) and [Build evidence](workflows/build-evidence.md) |
| Change several repositories | [Multi-repo builds](workflows/multi-repo-builds.md) |
| Prepare a deployment or recover a blocked run | [Approved environments](architecture/approved-environments.md) and [Recovery](operations/recovery.md) |
| Reuse QA steps for a user-visible flow | [Verification maps](workflows/verification-maps.md): author a feature with `/spec-environment <repo> --verification`. A missing map does not block the build. |
| Draft a PR review or check deferred issues after a build | [PR review](workflows/pr-review.md) or [Property guards](workflows/property-guards.md) |
| Understand MCP dispatch, choose lanes, or add a panel | [Tracker runtime](architecture/tracker-runtime.md), [Model lanes](integrations/model-lanes.md), or [Orca panel](integrations/orca-panel.md). `/spec-settings` changes defaults and the TypeSafe key, not existing runs. The panel sends Go back to Claude Code, where stage checkpoints still apply. |
| Measure a run or compare workflows | [Experiment capture](operations/experiment-capture.md): prepare a manifest before work and pass `--experiment <manifest.json>`. Capture does not select a workflow or change gates or approvals. See the [study instructions](../docs/experiments.md#preregistered-policy-pilot) for assignment, blinded evaluation, and analysis. |
| Validate a contributor change | [Test suite](testing/test-suite.md) and the focused checks below |

## Check a contributor change

From the repository root with Node 22+, run the offline protocol smoke test:

```sh
zsh plugins/spec-workflow/review-tracker/test/run-all.sh schema-and-protocol.test.mjs
```

It exercises MCP stdio initialization, tool discovery, and `list_runs`, and checks agreement between the Claude Code manifest and marketplace versions. It does not verify host installation; use the fresh-session check above for that.

| Changed area | Named test file |
|---|---|
| Recipe validation, trial, or approval | `environment.test.mjs` |
| Deployment, preflight, or structured runtime checks | `deployments-and-preflight.test.mjs` |
| Build admission or merge-to-close path | `build-creation.test.mjs` or `build-loop-e2e.test.mjs` |

Pass filenames to the wrapper or use `node --test <path-to-test-file>`. With no filenames, the wrapper runs all `*.test.mjs` in its directory. It defaults routing to off, unsets `TYPESAFE_API_KEY`, and defaults to eight concurrent files (`RT_TEST_CONCURRENCY` overrides this). The ordinary suite makes no paid model calls and uses fake Docker. Subagents and Claude lanes must name the specific files their change touches; the test-run hook blocks broad invocations. See [Development](../docs/development.md#running-the-tests).
