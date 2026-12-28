# spec-workflow

A spec-first pipeline for Codex, [Claude Code](https://claude.com/claude-code), and Antigravity CLI. An idea becomes an approved spec, the spec becomes a plan that other models have reviewed, and the plan is built in parallel git worktrees, merged and gate-reviewed wave by wave. You approve each file before the next stage starts.

```
/spec-interview  idea  ─▶  .claude/specs/<slug>.md         spec, approved by you
/spec-ralplan    spec  ─▶  .claude/specs/<slug>.plan.md    plan, reviewed by other models, approved by you
/spec-ralph      plan  ─▶  spec-ralph/<slug>-<run>/integration    a local branch, plus a report
/spec-flow       drives the three stages and briefs you at each boundary
/spec-pr-review  PR    ─▶  a review in your draft queue     tracker lanes, codex cross-exam, local repro
```

Nothing is pushed and no pull request is opened: the build ends at a local integration branch you review and merge yourself.

## What it does

- **Interview until the spec is clear.** `/spec-interview` asks questions until a computed ambiguity score is below a threshold, then writes a spec with numbered acceptance criteria (ACs), each one observable by a test.
- **Plans that survive review.** `/spec-ralplan` writes a plan with per-step dependencies, the files each step touches, and the behaviours each AC's tests must pin. Codex verifies it and Claude reviews it without the finding ledger before you approve it. A separate attack review, Muse, and Grok are opt-in.
- **Builds held to their checks.** `/spec-ralph` routes tasks into waves by rule, runs each task in its own worktree, and keeps the checks honest in plain code: baselines taken before work starts (a `[new]` test check that only passes because its test files do not exist yet fails until they do), failures judged by what is new, stops on edits to check scripts or protected files, test edits flagged for weakened assertions (by TypeSafe when configured, else by a built-in heuristic).
- **Rejections that carry evidence.** When a reviewer rejects a task it can attach a failing test; the harness verifies it and the next executor must make it pass. When the same task is rejected twice in a row, the orchestrator groups the findings under the rule they share instead of assigning another narrow fix. Plans that put too many behaviours in one step get a split warning before the build starts.
- **Builds you can pause or leave running.** The tracker measures how long work sat ready and unclaimed, `pause_impl_run` holds new work, and a dispatcher you authorize (`unattended`) can continue a build's routine steps while no session is live. A gate, a replan, a remote hold and the close always wait for a session.
- **Multi-repo builds.** One plan can change several repos of a workspace, with one integration branch per repo and checks that run where they belong.

## Install

Clone the repository, then install the plugin in **Claude Code**:

```
/plugin marketplace add <path to your clone>
/plugin install spec-workflow@spec-workflow-local
```

Or in **Antigravity CLI (`agy`)**:

```sh
agy plugin install <path to your clone>/plugins/spec-workflow
```

For **Codex**, add the marketplace, then install the plugin.

```sh
codex plugin marketplace add /path/to/spec-workflow
codex plugin add spec-workflow@spec-workflow-local
```

Start a new Codex session in the project you want to work on and enter `$spec-workflow:spec-flow <idea, spec path, plan path or slug>`. Codex uses the same specs and tracker state as the other clients. See the [Codex setup and usage guide](docs/getting-started.md#codex).

The plugin bundles the `review-tracker` MCP server, which keeps run, lane, finding and gate state. Start a new CLI session after installing or updating it.

You need Node 22 or newer, and the Claude and Codex CLIs for the default workflow (`agy`, `muse`, and `grok` are also supported as lanes; `agy` supports full executor, attester, review, and routing roles). See [Getting started](docs/getting-started.md) for the full list.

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
| [Reliability and recovery](docs/reliability.md) | Review reconciliation, acceptance evidence, remote holds, verification retries, reproductions, the replan signal, pause and ready time |
| [Experiment capture](docs/experiments.md) | Enable capture, export results and compare review policies |
| [Development](docs/development.md) | Repository layout, running the tests, contributing |

Release notes for each version are in [`plugins/spec-workflow/README.md`](plugins/spec-workflow/README.md). Known gaps are in [`KNOWN-ISSUES.md`](plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md).

## Safety and cost

- `/spec-ralplan` and `/spec-ralph` make paid model calls. They run only when you call them, or approve them in `/spec-flow`.
- `/spec-ralph` gives its executor lanes a full shell inside their worktrees. Pushes are blocked by a git hook and by the executor's tool rules; nothing else outside the worktree is technically fenced off.
- Review and gate lanes run read-only. On macOS, grok and muse run under an OS sandbox; elsewhere their read-only mode rests on each CLI's own switches.
- A reviewer's reproduction test command runs in the lane's worktree without an approval step. `--repro-handoff off` on `/spec-ralph` (or `/spec-flow`) removes the feature.

## Experiment capture

Experiment output is opt-in for each new episode. Capture preserves run histories, prompts, checks, findings, model usage when available, and final revisions. It leaves the selected workflow unchanged.

Requires plugin **0.9.0 / tracker 1.13.0** or newer. Update the installed plugin and start a new Claude Code session before using it.

1. From this repository's root, create a protocol outside the task's tracked source:

   ```sh
   mkdir -p ~/experiments/spec-workflow
   cat > ~/experiments/spec-workflow/protocol.json <<'JSON'
   {
     "study_id": "workflow-observations",
     "task_id": "task-01",
     "arm": "standard",
     "hypothesis": "Measure workflow reliability and review overhead",
     "primary_metric": "Verified delivery and independently measured important defects",
     "evaluation_protocol": "independent-review-v1",
     "assignment_method": "Manual capture; not a randomized comparison",
     "workflow": {
       "review_policy": "standard"
     }
   }
   JSON
   node plugins/spec-workflow/review-tracker/bin/experiment.mjs init ~/experiments/spec-workflow/protocol.json
   ```

   The helper prints the absolute path of a generated `<episode UUID>.experiment.json`.

2. Copy that path into the Claude Code command:

   ```text
   /spec-flow <target> --experiment /absolute/path/<episode UUID>.experiment.json
   ```

   The same flag works on `/spec-ralplan` and `/spec-ralph`. Reuse the manifest for review, build and recovery within that episode. Existing runs cannot be enrolled retroactively. An arm label records the assignment; it does not select a different review policy.

3. Export a JSON dataset during or after the run, using the same manifest:

   ```sh
   node plugins/spec-workflow/review-tracker/bin/experiment.mjs export /absolute/path/<episode UUID>.experiment.json > ~/experiments/spec-workflow/episode.dataset.json
   ```

Archives are saved by default under `~/.local/state/review-tracker/experiments/<study_id>/<episode_id>/`. If you override `REVIEW_TRACKER_STATE_DIR` or `XDG_STATE_HOME`, use the same configuration for the tracker and helper. Export also accepts the archive directory if the original manifest is gone.

Missing usage remains unknown, rather than zero. If a successful tracker action reports `capture.status: degraded`, call the tracker tool `retry_experiment_capture {run_id}` to repair capture without repeating the action.

See [Experiment setup and data contract](docs/experiments.md) for independent evaluations, randomized matched assignments and the opt-in reduced-review policy.

## Licence

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Bundled third-party packages keep their own licences, listed in NOTICE.
