---
type: guide
title: Repository Quickstart and Task Map
description: Install the spec-workflow plugin, start a spec build or external pull request review, and find the relevant architecture and contribution guides.
tags: [quickstart, spec-workflow, development, navigation]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-25T18:39:58.657Z
sources:
  - id: openwiki-source-70991026f1538e8215a8789e
    resource: repo://docs/development.md
  - id: openwiki-source-1453aa758a930efe85c45f2d
    resource: repo://docs/getting-started.md
  - id: openwiki-source-3e4edd106fa6a8bf23b2624b
    resource: repo://orca-plugin/main.mjs
  - id: openwiki-source-385e8348f9dc91e4d21d43b4
    resource: repo://orca-plugin/README.md
  - id: openwiki-source-85272c0d19b17d10c89f17c1
    resource: repo://plugins/spec-workflow/.mcp.json
  - id: openwiki-source-fca918fe3996ebc9dd969a7e
    resource: repo://plugins/spec-workflow/review-tracker/bin/review-tracker.sh
  - id: openwiki-source-e08c4e0ab178189ce06000b3
    resource: repo://plugins/spec-workflow/review-tracker/test/run-all.sh
  - id: openwiki-source-bd4901b49f86573fdee11240
    resource: repo://plugins/spec-workflow/review-tracker/test/test-pr-stage.sh
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-23d65fa44eb076b792ff6ab9
    resource: repo://plugins/spec-workflow/skills/spec-pr-review/SKILL.md
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
generated: { by: "openwiki/0.9.0", at: "2026-11-25T18:39:58.657Z" }
---

# Repository Quickstart and Task Map

`spec-workflow` is a Claude Code plugin for taking an idea through an approved specification, a reviewed plan and a build in parallel Git worktrees. The build produces a local integration branch and report; it does not push or open a pull request. The operator reviews and merges the result. The plugin combines stage skills with the `review-tracker` MCP server, which enforces and records review and build decisions.

## Install and try it

Clone this repository and run the following in Claude Code:

```text
/plugin marketplace add <path to your clone>
/plugin install spec-workflow@spec-workflow-local
```

Start a **new Claude Code session** after installation or an update: an existing session retains its old server, and the skills check server compatibility. The plugin starts its own tracker; if you previously registered a standalone copy, remove it with `claude mcp remove review-tracker -s user` to avoid duplicate trackers.

You need Node 22 or newer after the interview and signed-in `claude` and `codex` CLIs for the default review and gate lanes. The launcher checks `REVIEW_TRACKER_NODE`, then `PATH`, then nvm and Homebrew locations. Target-repository check programs must be on the login `PATH`; builds refuse checks whose programs cannot be resolved. Muse and Grok are optional lanes; UI tasks need `npx` for browser QA. TypeSafe is optional: configure `TYPESAFE_API_KEY` or `~/.config/typesafe/api_key` for model-backed test-edit flags; without it, the build uses a heuristic instead.

Start with an idea, for example:

```text
/spec-flow add a --json flag to the export command
```

`/spec-flow` derives the next stage from artifacts, briefs you about open items, costs and the next command, and asks for a go-ahead at each boundary. An optional deep dive precedes the interview when the problem's cause is not yet known.

```mermaid
flowchart LR
    Idea["Idea or problem"] --> Investigate["Optional deep dive"]
    Investigate --> Interview["Interview and approve spec"]
    Interview --> Plan["Review and approve plan"]
    Plan --> Build["Build and gate waves"]
    Build --> Result["Local branch and report"]
```

The diagram shows the usual pipeline; a change idea can enter directly at the interview, and existing artifacts can be resumed at later stages.

The interview writes `.claude/specs/<slug>.md`; planning writes `.claude/specs/<slug>.plan.md`; the build writes `.spec-ralph/report.md` and an integration branch. Paid review and build stages require approval. Executors have a full shell in their worktrees, not a complete security sandbox; review lanes are read-only. Reviewer-provided reproduction commands can run without a separate approval; use `--repro-handoff off` if that is unacceptable. See [Spec Pipeline and Operator Contract](workflows/spec-pipeline.md) for checkpoints, resume and carried-forward issues.

## Review someone else's pull request

Use `/spec-pr-review <PR url | owner/repo#N | N>` directly, or ask `/spec-flow` to review an external PR. The flow routes the request to PR review after a cost and lane brief and the operator's go-ahead; it routes a request to change a PR into the spec pipeline instead. Direct PR review refuses a PR authored by the operator. The review needs `gh`, the selected lane CLIs, and tracker 1.20.0 or newer; restart the session if the running server is older.

The skill fetches the PR into a detached worktree pinned to its head SHA, creates a tracker run with the `pr` skeleton, and launches read-only lens-based discovery and verification lanes. It treats PR text and deployment output as untrusted review material, not instructions. Codex cross-examines findings from Claude lanes, and a Claude lane cross-examines Codex findings. By default the operator runs local deployment checks against the pinned head; `--no-deploy` skips them and labels findings as read in code, not run. A changed head requires a new run, with prior findings carried forward when appropriate.

For a runtime review, adopting a finding requires a verified receipt; invalidating one requires a contradicted receipt or the operator's ruling. Receipt level also limits the draft: only an `app` check supports calling an effect reproduced, while `sql` and `unit` checks have narrower wording.

The operator scopes the review. The skill writes a review and queues a draft for the operator to approve, edit or reject; it neither edits the author's code nor posts the review itself. It stops deployments, closes the run and removes the head worktree on exit while retaining the brief, tracker evidence and review file. See [Pull Request Review](workflows/pr-review.md) for receipt requirements, adjudication and delivery limitations.

## How the pieces fit

- **Skills** under [`plugins/spec-workflow/skills/`](../plugins/spec-workflow/skills/) orchestrate the operator-facing stages. The server and deterministic runners own lifecycle rules, routing, gates and refusals; add a contract test when changing a rule rather than relying only on skill instructions.
- **MCP and tracker:** [`.mcp.json`](../plugins/spec-workflow/.mcp.json) registers both `review-tracker` and `orbstack` through the packaged launcher. The Node ESM server and runners live under [`review-tracker/`](../plugins/spec-workflow/review-tracker/). The run index defaults to `${XDG_STATE_HOME:-~/.local/state}/review-tracker/`, overridable with `REVIEW_TRACKER_STATE_DIR`. Project review state lives in `review-run/`; build state, worktrees and artifacts live in `.spec-ralph/`. A workspace uses its root's `.spec-ralph/`; an individual run's tracker is authoritative over the workspace index. See [Tracker Runtime and State](architecture/tracker-runtime.md).
- **Companions and integrations:** model-specific companion scripts launch review and execution lanes; the optional Orca plugin is a separate UI, not the source of tracker state. It reads state files without writing them or calling the tracker, and its Go action sends `spec-flow` to a Claude agent, retaining the workflow's approval checkpoints. See [Model Companions and Review Lanes](integrations/model-lanes.md) and [Orca plugin README](../orca-plugin/README.md).

## Find the right route

| If you want to… | Start here |
|---|---|
| Understand stage selection, approvals, artifacts or resume | [Spec Pipeline and Operator Contract](workflows/spec-pipeline.md) |
| Review an external PR, reproduce findings or deliver a draft | [Pull Request Review](workflows/pr-review.md) |
| Change review findings, consensus or gate decisions | [Plan Review, Findings and Consensus Gate](workflows/plan-review.md) |
| Change task routing, worktrees, checks, merge or wave gates | [Implementation Waves and Verification](workflows/build-waves.md) |
| Change tracker dispatch, persistence, locks or workspace claims | [Tracker Runtime and State](architecture/tracker-runtime.md) |
| Configure model lanes, roles or optional TypeSafe | [Model Companions and Review Lanes](integrations/model-lanes.md) |
| Work on the separate Orca UI | [Orca Panel Integration](integrations/orca-panel.md) and [Orca plugin README](../orca-plugin/README.md) |
| Investigate deployments, receipts or runtime evidence | [OrbStack Deployments and Runtime Evidence](integrations/runtime-evidence.md) |
| Recover, pause or dispatch a run, or capture experiments | [Recovery, Dispatch and Experiment Capture](operations/recovery-and-dispatch.md) |
| Select or extend contract coverage | [Testing and Contract Shards](testing/test-suite.md) |

## Contributor test loop

From the repository root, run the tracker contract suite or narrow it by shard name:

```sh
zsh plugins/spec-workflow/review-tracker/test/run-all.sh
RT_ONLY=workspace RT_JOBS=1 zsh plugins/spec-workflow/review-tracker/test/run-all.sh
zsh plugins/spec-workflow/review-tracker/test/test-pr-stage.sh
node --test orca-plugin/test
```

The tracker runner isolates shards in private temporary roots with separate server sessions; `RT_JOBS` controls parallelism, `RT_LOGS` selects the retained log directory, and `RT_KEEP=1` preserves a failing shard's root. The suites make no paid model calls. They target macOS, using `/private/tmp` and BSD tools; The development guide says there is no CI and asks contributors to run the suite locally before a PR with Node 22 and `uv`; the previously referenced CI workflow is absent. Linux can run many shards with `zsh` and `jq`, but compare platform-specific failures with `main`. For lifecycle changes, generated sequence tests exercise accepted next actions; runner and workspace suites exercise real Git repositories with a fake executor.

The focused PR-stage contract test checks the PR prompt skeleton, head-worktree lane assignment, receipt-dependent dispositions, cross-examination and closing a held review.

For repository layout, contribution conventions and the full suite list, see [Development](../docs/development.md). For installation details and common recovery messages, see [Getting started](../docs/getting-started.md); known gaps are tracked in [KNOWN-ISSUES.md](../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md).
