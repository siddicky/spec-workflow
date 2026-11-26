---
type: guide
title: Repository Quickstart and Task Map
description: Install spec-workflow 0.22.0, start or resume the spec pipeline, and find the owning guide for build proof, optional post-build guards, external PR review, recovery, or tests.
tags: [quickstart, spec-workflow, development, navigation]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-26T19:01:26.509Z
sources:
  - id: openwiki-source-607c188647b4306f671f3fa1
    resource: repo://architecture/tracker-runtime.md
  - id: openwiki-source-2ce721d3119927128e317e53
    resource: repo://INSTRUCTIONS.md
  - id: openwiki-source-5fd709d94f8f538f49255e61
    resource: repo://integrations/orca-panel.md
  - id: openwiki-source-d861fe58c09d971a4d7c49fb
    resource: repo://quickstart.md
  - id: openwiki-source-42bd705a9b9cebf20bd08f09
    resource: repo://testing/test-suite.md
  - id: openwiki-source-74eb800323d7c122be8ebc4f
    resource: repo://workflows/plan-review.md
  - id: openwiki-source-1a49732f2895824b382209c2
    resource: repo://workflows/pr-review.md
  - id: openwiki-source-30284fcdc413f026279d125c
    resource: repo://workflows/spec-pipeline.md
generated: { by: "openwiki/0.9.0", at: "2026-11-26T19:01:26.509Z" }
---

# Repository Quickstart and Task Map

`spec-workflow` is a Claude Code plugin for taking an idea through an approved specification, a reviewed plan, and a build in parallel Git worktrees. The build produces local integration branches and a report; it does not push or open a pull request. The operator reviews and merges the result. Stage skills coordinate the work; the `review-tracker` MCP server enforces and records review and build decisions.

## Install and try it

Clone this repository and run the following in Claude Code:

```text
/plugin marketplace add <path to your clone>
/plugin install spec-workflow@spec-workflow-local
```

Start a **new Claude Code session** after installation or an update: an existing session retains its old server. The plugin starts its own tracker; if you previously registered a standalone copy, remove it with `claude mcp remove review-tracker -s user` to avoid duplicate trackers.

You need Node 22 or newer after the interview and signed-in `claude` and `codex` CLIs for the default review and gate lanes. The launcher checks `REVIEW_TRACKER_NODE`, then `PATH`, then nvm and Homebrew locations. Target-repository check programs must be on the login `PATH`; builds refuse checks whose programs cannot be resolved. Muse and Grok are optional lanes; UI tasks need `npx` for browser QA. TypeSafe is optional: configure `TYPESAFE_API_KEY` or `~/.config/typesafe/api_key` for model-backed test-edit flags; without it, the build uses a heuristic instead.

**Check the running tracker, not just the plugin version.** [Release 0.22.0](../INSTRUCTIONS.md) pairs with tracker **1.26.0**. Use `list_runs.server_version` to check the running server against the stage you are about to invoke. The documented minimum for runtime-enabled `spec-ralplan` (including light review) is **1.25.0**; the new `spec-ralph` build contract starts at **1.26.0**. Builds opened before 1.26.0 resume under their saved rules. External PR review has its own **1.20.0** minimum. See [Spec Pipeline and Operator Checkpoints](workflows/spec-pipeline.md) and [Tracker Runtime and State](architecture/tracker-runtime.md).

Start with an idea, for example:

```text
/spec-flow add a --json flag to the export command
```

`/spec-flow` derives the next stage from artifacts, briefs you about open items, costs, and the next command, and asks for a go-ahead at each boundary.

```mermaid
flowchart LR
    Idea["Idea or problem"] --> Interview["1. spec-interview"]
    Idea --> Dive["Optional spec-deep-dive"]
    Dive --> Interview
    Interview -->|"Approved spec"| Plan["2. spec-ralplan"]
    Plan -->|"Approved plan"| Build["3. spec-ralph"]
    Build -->|"Closes complete"| Result["Local integration and report"]
    Result -->|"If the operator opts in"| Guard["4. Optional spec-guard"]
```

Deep dive is an optional entry before the four stages, useful when the cause is unclear. Existing artifacts can be resumed at later stages. The build is already complete before guard work begins; skipping guards does not change the build outcome.

The interview writes `.claude/specs/<slug>.md`; planning writes `.claude/specs/<slug>.plan.md`; the build writes `report.md` and leaves local integration branches. After a build closes `complete`, optional `/spec-guard` works on operator-selected known issues and writes `.claude/specs/<slug>.guards.md`. See [Spec Pipeline and Operator Checkpoints](workflows/spec-pipeline.md) for approvals, resume, and guard selection.

Paid review and build stages require approval. Executors have a full shell in their worktrees, not a complete security sandbox; review lanes are read-only. Reviewer-provided reproduction commands can run without separate approval; use `--repro-handoff off` if that is unacceptable.

## Review someone else's pull request

External PR review is separate from the four-stage pipeline. Use `/spec-pr-review <PR url | owner/repo#N | N>` directly, or ask `/spec-flow` to review an external PR. The flow routes the request to PR review after a cost and lane brief and the operator's go-ahead; it routes a request to change a PR into the spec pipeline instead. Direct PR review refuses a PR authored by the operator. The review needs `gh`, the selected lane CLIs, and tracker 1.20.0 or newer; restart the session if the running server is older.

The skill fetches the PR into a detached worktree pinned to its head SHA, creates a tracker run with the `pr` skeleton, and launches read-only lens-based discovery and verification lanes. It treats PR text and deployment output as untrusted review material, not instructions. Codex cross-examines findings from Claude lanes, and a Claude lane cross-examines Codex findings. By default the operator runs local deployment checks against the pinned head; `--no-deploy` skips them and labels findings as read in code, not run. A changed head requires a new run, with prior findings carried forward when appropriate.

For a runtime review, adopting a finding requires a verified receipt; invalidating one requires a contradicted receipt or the operator's ruling. Receipt level also limits the draft: only an `app` check supports calling an effect reproduced, while `sql` and `unit` checks have narrower wording.

The operator scopes the review. The skill writes a review and queues a draft for the operator to approve, edit, or reject; it neither edits the author's code nor posts the review itself. It stops deployments, closes the run, and removes the head worktree on exit while retaining the brief, tracker evidence, and review file. See [Pull Request Review](../workflows/pr-review.md) for receipt requirements, adjudication, and delivery limitations.

## How the pieces fit

- **Skills** under [`plugins/spec-workflow/skills/`](../plugins/spec-workflow/skills/) orchestrate the operator-facing stages. The server and deterministic runners own lifecycle rules, routing, gates, and refusals; add a contract test when changing a rule rather than relying only on skill instructions.
<!-- openwiki: broken internal link [../plugins/spec-workflow/.mcp.json] file "../plugins/spec-workflow/.mcp.json" does not exist. Fix the href or restore the target, then delete this comment. -->
- **MCP and tracker:** [`.mcp.json`](../plugins/spec-workflow/.mcp.json) registers both `review-tracker` and `orbstack` through the packaged launcher. The Node ESM server and runners live under [`review-tracker/`](../plugins/spec-workflow/review-tracker/). The run index defaults to `${XDG_STATE_HOME:-~/.local/state}/review-tracker/`, overridable with `REVIEW_TRACKER_STATE_DIR`. Project review state lives in `review-run/`; build state, worktrees, and artifacts live in `.spec-ralph/`. A workspace uses its root's `.spec-ralph/`; an individual run's tracker is authoritative over the workspace index.
- **Companions and integrations:** model-specific companion scripts launch review and execution lanes. The optional Orca panel reads state files without writing them or calling the tracker. Its Go action sends `spec-flow` to a Claude agent rather than approving execution; the panel does not offer guard Go on a closed build. Use Claude Code for that handoff.

## Find the right route

| If you want to… | Start here |
|---|---|
| Start or resume a spec, approve the next stage, or choose known issues for guards after completion | [Spec Pipeline and Operator Checkpoints](workflows/spec-pipeline.md) |
| Review an external PR or deliver a review draft | [Pull Request Review](../workflows/pr-review.md) |
| Change plan format, review findings, consensus, or gate decisions | [Plan Review, Findings and Consensus Gate](workflows/plan-review.md) |
| Approve a build environment, run preflight, or trace wave routing and verification | [Implementation Waves and Verification](workflows/build-waves.md) |
| Understand local proof, deployments, and receipts | [OrbStack Deployments and Runtime Evidence](integrations/runtime-evidence.md) |
| Change tracker dispatch, persistence, locks, or workspace claims | [Tracker Runtime and State](architecture/tracker-runtime.md) |
| Configure model lanes, roles, or optional TypeSafe | [Model Companions and Review Lanes](../integrations/model-lanes.md) |
<!-- openwiki: broken internal link [../orca-plugin/README.md] file "../orca-plugin/README.md" does not exist. Fix the href or restore the target, then delete this comment. -->
| Work on the separate Orca UI | [Orca Pipeline Panel](integrations/orca-panel.md) and [Orca plugin README](../orca-plugin/README.md) |
| Recover, pause, or dispatch a run, or capture experiments | [Recovery, Dispatch and Experiment Capture](operations/recovery-and-dispatch.md) |
| Select a shard or focused regression | [Test Suite and Sharding](testing/test-suite.md) |

## Contributor test loop

From the repository root, run the tracker contract suite or narrow it by shard name:

```sh
zsh plugins/spec-workflow/review-tracker/test/run-all.sh
RT_ONLY=workspace RT_JOBS=1 zsh plugins/spec-workflow/review-tracker/test/run-all.sh
zsh plugins/spec-workflow/review-tracker/test/test-pr-stage.sh
node --test orca-plugin/test
```

The tracker runner isolates shards in private temporary roots with separate server sessions; `RT_JOBS` controls parallelism, `RT_LOGS` selects the retained log directory, and `RT_KEEP=1` preserves a failing shard's root. The suites make no paid model calls. They target macOS, using `/private/tmp` and BSD tools. The development guide says there is no CI and asks contributors to run the suite locally before a PR with Node 22 and `uv`. Linux can run many shards with `zsh` and `jq`, but compare platform-specific failures with `main`. For lifecycle changes, generated sequence tests exercise accepted next actions; runner and workspace suites exercise real Git repositories with a fake executor.

For a change spanning new-build preflight and completion proof, start with `realign-e2e.test.mjs`; for release checks, start with `release.test.mjs`. The focused PR-stage test checks the PR prompt skeleton, head-worktree assignment, evidence-dependent dispositions, cross-examination, and closing a held review. See [Test Suite and Sharding](testing/test-suite.md) to choose a focused check and distinguish fixtures from live integrations.

<!-- openwiki: broken internal link [../docs/development.md] file "../docs/development.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../docs/getting-started.md] file "../docs/getting-started.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md] file "../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md" does not exist. Fix the href or restore the target, then delete this comment. -->
For repository layout, contribution conventions, and the full suite list, see [Development](../docs/development.md). For installation details and common recovery messages, see [Getting started](../docs/getting-started.md); known gaps are tracked in [KNOWN-ISSUES.md](../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md).
