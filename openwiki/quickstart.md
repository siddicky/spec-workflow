---
type: quickstart guide
title: Spec Workflow Quickstart
description: Install Spec Workflow in Claude Code, Antigravity CLI, or Codex, verify the active tracker, and take an idea through operator-approved stages to a local handoff. Find the right workflow, recovery guide, or contributor test for your task.
tags: [Claude Code, Antigravity CLI, Codex, spec workflow, review tracker, quickstart]
verified:
  - by: openwiki/0.11.0
    at: 2027-01-01T08:12:21.803Z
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
  - id: openwiki-source-69e7c164ca116ce427fc07c4
    resource: repo://plugins/spec-workflow/review-tracker/test/environment.test.mjs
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
generated: { by: "openwiki/0.11.0", at: "2027-01-01T08:12:21.803Z" }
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

**Codex** — run from a terminal:

```sh
codex plugin marketplace add /path/to/spec-workflow
codex plugin add spec-workflow@spec-workflow-local
```

To refresh an updated local Codex checkout, run `codex plugin remove spec-workflow@spec-workflow-local`, then repeat `codex plugin add spec-workflow@spec-workflow-local`.

After installing or updating, **start a new session in your host**. A live session keeps the tracker it started with. In the new session, ask the assistant to call the tracker’s `list_runs` with `{}` and report `server_version` and `capabilities`:

| Host | Bundled tracker key | Tool to call |
|---|---|---|
| Claude Code | `review-tracker` | `mcp__plugin_spec-workflow_review-tracker__list_runs` |
| Antigravity CLI | `tracker` | `mcp_spec-workflow_tracker_list_runs` |
| Codex | `review-tracker` | `list_runs` on `review-tracker`; search deferred tools by server and base name if needed |

Use the server keys in the [Claude Code MCP config](../plugins/spec-workflow/.mcp.json), [Antigravity MCP config](../plugins/spec-workflow/mcp_config.json), and [Codex MCP config](../plugins/spec-workflow/codex.mcp.json). All three hosts also register `orbstack`; it uses the same stdio launcher with `--orbstack` and exposes only the four deployment tools. The separately installed Orca panel is a UI, not another tracker.

Codex keeps runs outside its plugin cache. To resume across sessions or hosts, keep the same project path and tracker state directory. The shared index defaults to `${XDG_STATE_HOME:-~/.local/state}/review-tracker/`; if you override it, export `REVIEW_TRACKER_STATE_DIR` before starting the host. See [Tracker runtime](architecture/tracker-runtime.md) for how the index and project artifacts fit together.

**Expect `server_version: "1.52.0"` from the tracker bundled in this checkout.** The [root plugin manifest](../plugins/spec-workflow/plugin.json), [marketplace](../.claude-plugin/marketplace.json), and all three host manifests identify the **plugin** as **0.53.0**. The marketplace description and [server package metadata](../plugins/spec-workflow/review-tracker/server/package.json) identify tracker **1.52.0**, but only `list_runs` reports the version and capabilities of the server actually running in your session.

**Minimum tracker for plan review and builds: 1.52.0**, including light and workspace runs. The separate PR review route requires **1.29.0**. Each route stops if the live `server_version` is missing or below its floor. Older servers can ignore `min_server_version` at creation, so check `list_runs` first. Meeting the version floor does not establish that the required capabilities are present.

A missing required capability blocks the stage even if the version looks right. Check the names in the live response against your route:

| Route | Required capabilities |
|---|---|
| Spec Flow: plan review or build checkpoint | `effort_only_routing`, `visual_verification_routing`, `auto_mode_audit`, `acceptance_contracts`, `evidence_ledger`, `ship_decision` |
| `spec-ralplan` | `effort_only_routing`, `auto_mode_audit` |
| `spec-ralph` | `effort_only_routing`, `visual_verification_routing`, `auto_mode_audit`, `acceptance_contracts`, `plan_adherence`, `ship_decision` |

For builds, also check `mutation` if you pass `--mutation off`, `hold_policy` if a policy is supplied or saved, `hold_timeout` for `ask_timeout` or `always_back`, and `executor_high` if a high-tier executor model is supplied or saved. Builds that run Vitest files as runtime checks require `strict_structured_checks` before creation. PR review checks the version floor separately. If the response is stale, reinstall or update the plugin as needed and start a fresh session before retrying.

If the tool is missing, confirm the plugin is enabled and check for launcher errors. In Claude Code, `claude mcp list` should show `plugin:spec-workflow:review-tracker` connected; `--strict-mcp-config` or a project override can hide the bundled tools. In Codex, check `/mcp` or `codex mcp list` for `review-tracker` and `orbstack`. If startup fails, check Node 22+ and remove or disable any duplicate standalone registration.

### Prerequisites

- **Tracker:** Node 22 or newer. The [launcher](../plugins/spec-workflow/review-tracker/bin/review-tracker.sh) uses `REVIEW_TRACKER_NODE` if set; otherwise it checks `PATH`, then conventional nvm and Homebrew locations. If the selected `PATH` binary is too old, point `REVIEW_TRACKER_NODE` at a newer binary: the launcher validates the version after choosing the binary.
- **Paid lanes:** Install and sign in to `claude` and `codex` for the defaults. Install `agy`, `muse`, or `grok` as a companion only if you select that provider. Installing the plugin in a host is separate from choosing which CLI runs a lane.
- **Builds and local QA:** Have Git and `zsh` available. The build captures the login `PATH` with `zsh -lc`; put the target project’s check tools on that path, not just on the MCP server’s `PATH`. For local deployment evidence, have the Docker CLI and a working `orbstack` context: the tracker calls `docker --context orbstack` explicitly, regardless of your active Docker context. Browser QA is separate and uses `npx` to launch a private headless Playwright MCP. TypeSafe is optional for test-edit review; without it the build uses a built-in heuristic.
- **PR review:** Have `gh` with access to the target PR and a local checkout of its repo.

## Start with an idea, or resume by slug

Start in the target project, not the plugin clone:

| Host | Start with an idea | Resume |
|---|---|---|
| Claude Code or Antigravity CLI | `/spec-flow add a --json flag to the export command` | `/spec-flow <slug>` |
| Codex | `$spec-workflow:spec-flow add a --json flag to the export command` | `$spec-workflow:spec-flow <slug>` |

You can pass the spec or plan path instead of a slug. For direct stage calls in Codex, use `$spec-workflow:spec-*` (for example, `$spec-workflow:spec-interview`); the skill picker lists all nine skills. [Spec Flow](../plugins/spec-workflow/skills/spec-flow/SKILL.md) re-derives the stage from files and tracker state rather than chat history.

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
*The arrows show prerequisites, not automatic transitions. PR review is a separate entry point, and guard is never required for delivery.*

**Interactive by default.** Spec Flow briefs the exact next action, lanes, cost, and blockers, then waits for an explicit **Go**. That Go does not replace a stage’s own approval or cover a changed brief. Before the first brief on each interactive invocation, including a resume, Spec Flow asks which optional features to use for the stages still ahead. It shows choices already supplied or saved and keeps settings fixed by an open run unchanged. In auto mode it prints the effective flags instead of asking. To force interactive checkpoints even if auto is saved in `/spec-settings`, use `/spec-flow <idea-or-slug> --no-auto`.

In Codex, the same checkpoint uses structured input when available. Otherwise, the assistant asks in chat and waits for your reply before continuing. Silence and approval of an earlier stage do not count.

**Opt-in auto mode.** Use `--auto` for this invocation or enable auto in `/spec-settings`. Investigation and interview still require human input, including initial spec approval. After that approval, auto prints the brief and can take recommended actions at unblocked plan and build checkpoints. It can start recipe setup only when a missing or unapproved recipe is the sole blocker. It does not override a held gate, invent reasons for missing proof or a preflight bypass, or start the optional guard. The separate PR review route still requires Go.

**Unattended is a separate choice.** It defaults to no, including in auto mode unless you explicitly pass `--unattended`. Opt in only if you want a dispatcher to continue without your session and paid headless sessions to make gate and replan decisions. The default headless decider needs Claude Code even when you start the build in Codex. The dispatcher stops for a pause, remote hold, wave cap, a close other than `complete`, or two sessions that leave the same decision pending. A plan hold means an attester found that a change departs from the plan step’s design. With the default `ask` policy, the dispatcher pauses for the operator; with `auto_policy`, the tracker answers by rule.

**Keep the test lifecycle off for a first build.** `--test-lifecycle on` is opt-in and fixed when the run is created. It keeps reviewer-written tests outside commits, but the current skill warns that a stored test can be recorded as passed even when it did not pass on the committed code (KI-32, KI-36). See [Build Evidence](workflows/build-evidence.md) for how to interpret build checks.

**Before stage 3.** Start from an approved plan with plan mode off. Every affected repo needs a clean tracked working tree, no leftover build worktrees from a closed run, and no claim held by another open build. Each repo also needs an approved `.spec-ralph/environment.json`, and its checked-out commit must match the tip of the recipe’s local `base_branch`. If one is missing, invalid, or unapproved, Spec Flow offers [spec-environment](../plugins/spec-workflow/skills/spec-environment/SKILL.md) rather than starting the build. You can also invoke it directly with `/spec-environment <repo>` or `/spec-environment --workspace <root>`, with `[--plan <plan>]` and `[--revise]` as needed. Recipe setup requires plan mode off, a working `docker --context orbstack info`, no open build on the repo, and a recipe path that is not tracked by Git.

**Recipe trial and approval.** The skill shows the draft inline Compose recipe before writing. In interactive mode, **Write it** authorizes writing and trialing host setup, tools, and a local deployment; in auto mode the skill logs its selection of **Write it** instead of asking, except that host mounts always require explicit operator approval. The trial reruns passing setup commands in the same worktree to check that they are safe to repeat. A `setup_rerun` failure blocks approval even when the first invocation passed. A failed trial does not approve the recipe. Approval covers only the exact hash that passed; edits invalidate it. For a workspace trial, all selected repos must pass before any are approved. The trial does not create a build-preflight pass. For a hand-written recipe, the operator can run the approval command the tracker prints. The build never writes or approves a recipe.

**Build preflight is separate from recipe approval.** Before creating a build, `spec-ralph` calls `preflight_impl_run` with the proposed `create_impl_run` arguments, including `require_runtime_coverage: true` in both calls. The tracker trials setup, tools, and deployment in temporary worktrees at the base commits. Proceed only with `ready: true`; fix every `ok: false` item first. A pass covers only one build and must match the approved recipe, base commit, login PATH, affected repos, and probing policy.

Verification probing is on by default. A `ready` item needs no action; `baseline-captured` records recognized base failures so only new failures count; `deferred` waits for the listed steps to land and is then judged without a baseline. Fix `blocked` items rather than proposing a bypass. Skip probing only at the operator’s explicit request: set `preflight_verification: false` and pass their verbatim `preflight_bypass_reason` in both calls. Never bypass probing for an unattended run. See [Approved Environments and Runtime Proof](architecture/approved-environments.md).

**Upgrading an old run?** [Plugin 0.22.0](../plugins/spec-workflow/README.md#0220--a-build-proves-its-work-locally-tracker-1260) introduced approved environment recipes and local proof for new builds and moved model checking of known issues into optional `spec-guard`. Builds opened before tracker 1.26.0 resume under their original rules. Plugin 0.23.0 added `/spec-environment` for setup outside a build without changing the tracker version or adding an MCP tool. Use the current skill instructions for today’s requirements.

**PR review is separate.** To review someone else’s PR, use `/spec-pr-review <PR>` (Codex: `$spec-workflow:spec-pr-review <PR>`) or give its reference to Spec Flow. Either way, approve the PR review brief with Go. The route is for someone else’s PR; for your own, use `/code-review`. Leave plan mode before starting: the review writes local artifacts under `<root>/.spec-ralph/reviews/pr-<repo>-<N>/` and binds the run to the PR head. The route uses tracker lanes and local evidence to prepare a draft without editing the PR or posting the review. If you choose `--no-deploy`, findings are labeled “read in code, not run.” In Codex, if the draft queue is unavailable, look for `review.md` and `evidence.md` in the run directory.

## Find your artifacts and inspect the handoff

- **Spec and plan:** `.claude/specs/<slug>.md` and `.claude/specs/<slug>.plan.md` are the operator-approved contracts. Look beside them for `<slug>.trace.md` if there was an investigation and `<slug>.known-issues.md` for deferred issues. Single-repo plan review state lives in `review-run/tracker.json`; workspace plan review state lives under `<workspace>/.spec-ralph/reviews/<slug>/review-run/`.
- **Build:** `spec-ralph` routes worktree tasks in waves, checks their merges, and runs gate review. In one repo, look for `<repo>/.spec-ralph/tracker.json`, `.spec-ralph/report.md`, and lane, wave, and gate output under `.spec-ralph/<run8>/`. For a workspace build, use `<workspace>/.spec-ralph/runs/<run8>/` and the `state.json` index under the workspace’s `.spec-ralph/`.
- **Proof and delivery:** Before creation, account for every acceptance criterion, pin, approved Verification command, and step with no criterion of its own (including steps covered only by a shared criterion). Give each an automatic check, a manual procedure, or an operator-supplied reason why it cannot be shown locally. A Verification item marked `[manual:name]` requires a manual procedure, not an automatic check. For Vitest files, use structured runtime checks (`runner`, `files`, and `pins` for pins named in test titles): every named file must have a passed test and no failed, skipped, todo, or pending tests, and each named pin must have its own passing titled test. `complete` requires a verified receipt from an approved-recipe deployment for each check-backed claim on the merged revision, including the latest wave’s merge evidence. A later failed receipt supersedes an earlier pass. Claims with an operator reason are reported as **not shown locally** and do not also carry checks. The final brief gives the outcome, integration branch logs, report, receipts, and open work. Inspect the **local** `spec-ralph/<slug>-<run8>/integration` branch and report. In a workspace, merge the coordinated branches in dependency order. Delivery merges, pushes, and opening a PR are the operator’s steps.
- **Before opening a PR:** For builds with `ship_decision: true`, Spec Flow asks for a recorded PR decision if the build did not converge or has an open owner-marked known issue, even in auto mode. `open_pull_request` does not open a PR or make an incomplete build PR-ready. See [Build evidence and ship records](workflows/build-evidence.md).
- **Self-test before review or QA:** Run the plan’s `## Receipts` hand checks and exercise each changed real-app flow. Record the outcome and evidence, such as terminal output or screenshots, in the handoff. Keep the PR in draft until each receipt has passed or has a documented reason it cannot run.
- **Optional guard:** After a build closes `complete`, the final brief can offer `spec-guard` for the known issues the operator picks. It writes `<slug>.guards.md` beside the spec and updates the chosen entries’ statuses. It is not required for delivery.

## Go straight to the guide for your task

| If you want to… | Start here |
|---|---|
| Investigate a failure or take an idea through approvals | [Spec lifecycle](workflows/spec-lifecycle.md) |
| Write a plan the tracker can parse or understand a review hold | [Plan review](workflows/plan-review.md) |
| Run a build or inspect the integration branch | [Build waves](workflows/build-waves.md) |
| Understand what the build proved | [Build evidence](workflows/build-evidence.md): check the report’s evidence classes to distinguish tracker-run checks, review judgments, unverified assumptions, and what was not established. Outstanding contract obligations block `complete`. |
| Change multiple repos | [Multi-repo builds](workflows/multi-repo-builds.md): use a `.spec-workspace.json` root, one repo per step, and one local integration branch per repo. Do not use `--light`. |
| Prepare a deployment or fix a failed preflight | [Approved environments](architecture/approved-environments.md) and [environment troubleshooting](operations/recovery.md#diagnose-an-environment-blocker-before-starting-a-build) |
| Reuse QA steps for a user-visible flow | [Verification maps](workflows/verification-maps.md): author a feature with `/spec-environment <repo> --verification`. A missing map does not block the build. |
| Draft a review of someone else’s PR or model-check deferred issues after a build | [PR review](workflows/pr-review.md) or [Property guards](workflows/property-guards.md) |
| Resume an interrupted run or clear a hold | [Recovery](operations/recovery.md): use the run’s own tracker and `next_action` for reviews or `impl_status` for builds; an index can lag. |
| Understand MCP dispatch and state ownership | [Tracker runtime](architecture/tracker-runtime.md) |
| Configure model lanes or add a visual panel | [Model lanes](integrations/model-lanes.md) or [Orca panel](integrations/orca-panel.md). Use `/spec-settings` for routing defaults and the TypeSafe key; it changes no existing run. The panel reads artifacts and sends Go back to Claude Code, where the stage checkpoint still applies. |
| Measure a run or compare workflows in a study | [Experiment Capture and Export](operations/experiment-capture.md): initialize a manifest before work and pass `--experiment <manifest.json>`. Capture does not select a study arm’s workflow or change gates or approvals. For arm assignment, blinded independent evaluation, and analysis, see the [study instructions](../docs/experiments.md#preregistered-policy-pilot), including [schema 2 studies](../docs/experiments.md#schema-2-studies-arms-rosters-and-bound-evaluations). |
| Validate a contributor change | [Test suite](testing/test-suite.md) and the focused checks below. |

## Check a contributor change

From the repository root with Node 22+, start with this offline protocol smoke test:

```sh
zsh plugins/spec-workflow/review-tracker/test/run-all.sh schema-and-protocol.test.mjs
```

It exercises MCP stdio initialization, tool discovery, and `list_runs`, and checks that the Claude Code plugin manifest and marketplace versions agree. It does not verify installation in a host; use the fresh-session check above for that.

| If you changed… | Run this named test file |
|---|---|
| Recipe validation, trial, or approval | [environment.test.mjs](../plugins/spec-workflow/review-tracker/test/environment.test.mjs) |
| Deployment, preflight, or structured runtime checks | [deployments-and-preflight.test.mjs](../plugins/spec-workflow/review-tracker/test/deployments-and-preflight.test.mjs) |
| Build admission or the merge-to-close path | [build-creation.test.mjs](../plugins/spec-workflow/review-tracker/test/build-creation.test.mjs) or [build-loop-e2e.test.mjs](../plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs) |

Pass filenames to the wrapper or run a file directly with `node --test <path-to-test-file>`. With no filenames, the wrapper runs all `*.test.mjs` in its directory. It defaults routing to off, unsets `TYPESAFE_API_KEY`, and defaults to eight concurrent test files (override with `RT_TEST_CONCURRENCY`). The ordinary suite makes no paid model calls and uses fake Docker rather than requiring a live service. Subagents and Claude lanes must run only the explicitly named files their change touches; the test-run hook blocks broad invocations. See [Development](../docs/development.md#running-the-tests) for the subsystem list.
