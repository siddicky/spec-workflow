# spec-workflow

A spec-first pipeline for [Claude Code](https://claude.com/claude-code). An idea becomes an approved spec, the spec becomes a plan that other models have reviewed, and the plan is built in parallel git worktrees, merged and gate-reviewed wave by wave. You approve each file before the next stage starts.

```
/spec-interview  idea  ─▶  .claude/specs/<slug>.md         spec, approved by you
/spec-ralplan    spec  ─▶  .claude/specs/<slug>.plan.md    plan, reviewed by other models, approved by you
/spec-ralph      plan  ─▶  spec-ralph/<slug>-<run>/integration    a local branch, plus a report
/spec-flow       drives the three stages and briefs you at each boundary
```

Nothing is pushed and no pull request is opened: the build ends at a local integration branch you review and merge yourself.

## What it does

- **Interview until the spec is clear.** `/spec-interview` asks questions until a computed ambiguity score is below a threshold, then writes a spec with numbered acceptance criteria (ACs), each one observable by a test.
- **Plans that survive review.** `/spec-ralplan` writes a plan with per-step dependencies, the files each step touches, and the behaviours each AC's tests must pin. Other model CLIs (codex, muse, grok) review or attack it before you approve it.
- **Builds held to their checks.** `/spec-ralph` routes tasks into waves by rule, runs each task in its own worktree, and keeps the checks honest in plain code: baselines taken before work starts, failures judged by what is new, stops on edits to check scripts or protected files, and an optional red-first phase where reviewed failing tests are written before any implementation.
- **Multi-repo builds.** One plan can change several repos of a workspace, with one integration branch per repo and checks that run where they belong.

## Install

Clone the repository, then in Claude Code:

```
/plugin marketplace add <path to your clone>
/plugin install spec-workflow@spec-workflow-local
```

The plugin bundles the `review-tracker` MCP server, which keeps run, lane, finding and gate state. Start a new Claude Code session after installing or updating it.

You need Node 22 or newer, and the CLI for each review lane you use (`codex`, `muse`, `grok`). See [Getting started](docs/getting-started.md) for the full list.

## Quick start

```
/spec-flow add rate limiting to the public API
```

`/spec-flow` works out where the idea stands, runs the interview, and stops at each stage boundary to show you the output, what is still open, the next command and its cost. Paid stages start only after you say go.

## Documentation

| Read | For |
|---|---|
| [Getting started](docs/getting-started.md) | Install, requirements, a first run end to end |
| [How it works](docs/how-it-works.md) | Stages, lanes, waves, gates, and how checks are kept honest |
| [Spec and plan format](docs/plan-format.md) | Every section a spec or plan can have, with examples |
| [Multi-repo builds](docs/multi-repo.md) | Workspaces, per-repo branches, cross-repo checks |
| [Red-first tests](docs/red-first.md) | The experimental tests-first phase and how it was validated |
| [Development](docs/development.md) | Repository layout, running the tests, contributing |

Release notes for each version are in [`plugins/spec-workflow/README.md`](plugins/spec-workflow/README.md). Known gaps are in [`KNOWN-ISSUES.md`](plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md).

## Safety and cost

- `/spec-ralplan` and `/spec-ralph` make paid model calls. They run only when you call them, or approve them in `/spec-flow`.
- `/spec-ralph` gives its executor lanes a full shell inside their worktrees. Pushes are blocked by a git hook and by the executor's tool rules; nothing else outside the worktree is technically fenced off.
- Review and gate lanes run read-only. On macOS, grok and muse run under an OS sandbox; elsewhere their read-only mode rests on each CLI's own switches.

## Experiment capture

Use `/spec-flow <target> --experiment <manifest.json>` to preserve comparable run histories and evidence across reviews, builds and retries. Capture does not change the workflow. See [Experiment setup and data contract](docs/experiments.md).
