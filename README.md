# spec-workflow

A spec-first pipeline for [Claude Code](https://claude.com/claude-code). An idea becomes an approved spec, the spec becomes a plan that other models have reviewed, and the plan is built in parallel git worktrees, merged, checked against an approved local environment and gate-reviewed wave by wave. You approve each file before the next stage starts.

```
/spec-deep-dive  problem ─▶  .claude/specs/<slug>.trace.md    optional: find the cause first
/spec-interview  idea    ─▶  .claude/specs/<slug>.md          spec, approved by you
/spec-ralplan    spec    ─▶  .claude/specs/<slug>.plan.md     plan, reviewed by other models, approved by you
/spec-ralph      plan    ─▶  spec-ralph/<slug>-<run>/integration    a local branch, plus a proof report
/spec-guard      build   ─▶  .claude/specs/<slug>.guards.md   optional: model-check chosen known issues
/spec-flow       drives the stages and briefs you at each boundary
```

Alongside the pipeline:

```
/spec-environment  repo  ─▶  .spec-ralph/environment.json     the approved recipe a build deploys and checks against
/spec-pr-review    PR    ─▶  a review in your draft queue     tracker lanes, Codex cross-exam, local repro
/spec-settings           TypeSafe key and model routing defaults
```

Nothing is pushed and no pull request is opened: the build ends at a local integration branch you review and merge yourself.

## What it does

- **Trace before you spec.** `/spec-deep-dive` runs three read-only lanes, one hypothesis each, and a rebuttal round, so the spec starts from evidence. It is also the fix loop when a known issue a build shipped with shows up in production.
- **Interview until the spec is clear.** `/spec-interview` asks questions until a computed ambiguity score is below a threshold, then writes a spec with numbered acceptance criteria (ACs), each one observable by a test.
- **Plans that survive review.** `/spec-ralplan` writes a plan with per-step dependencies (`Depends on:`, `Builds on:`), the files each step touches, the behaviours each AC's tests must pin, and the status of every service it builds on. Codex verifies it and Claude reviews it blind before you approve it. A separate attack review, Muse and Grok are opt-in.
- **Builds that prove their work locally.** `/spec-ralph` needs an approved environment recipe for each repo and a passing preflight before it starts. It routes tasks into waves by rule, runs each in its own worktree, and judges checks in plain code: baselines taken before work starts, failures judged by what is new, stops on edits to check scripts or protected files, weakened test assertions flagged. A build closes `complete` only when every claim has a verified receipt from a deployment of the approved recipe on the merged revision; the report opens with that proof table.
- **Rejections that carry evidence.** A reviewer that rejects a task can attach a failing test; the harness verifies it and the next executor must make it pass. Repeated rejections of one task raise a replan signal.
- **Ship, then fix what production shows.** Every finding carries a realism rating. `EXPECTED` findings hold the gate; `EDGE` findings go to `<slug>.known-issues.md` with their trigger and fix, and the build ships with them. `/spec-guard` can later model-check the ones you pick.
- **Builds you can pause or leave running.** `pause_impl_run` holds new work, and a dispatcher you authorize (`--unattended`) can continue routine steps while no session is live. A gate, a replan, a remote hold and the close always wait for a session.
- **Multi-repo builds.** One plan can change several repos of a workspace, with one integration branch per repo and checks that run where they belong.

## Install

Clone the repository, then in Claude Code:

```
/plugin marketplace add <path to your clone>
/plugin install spec-workflow@spec-workflow-local
```

The plugin bundles two MCP entries from the same server: `review-tracker` (run, lane, finding, gate and build state) and `orbstack` (local deployments). Start a new Claude Code session after installing or updating it, then check that `list_runs` reports `server_version` `1.29.0` (plugin 0.29.0).

You need Node 22 or newer, the Claude and Codex CLIs signed in for the default lanes, Git, and Docker with a working `orbstack` context for local deployments. `gh` is needed for PR review. See the [OpenWiki quickstart](openwiki/quickstart.md#install-and-verify-the-running-tracker) for the full checklist and [Getting started](docs/getting-started.md) for a first run.

## Quick start

```
/spec-flow add rate limiting to the public API
```

`/spec-flow` works out where the idea stands from the files and tracker state, runs the interview, and stops at each stage boundary to show you the output, what is still open, the next command and its cost. Paid stages start only after you say go. Before a build it checks for an approved environment recipe and offers `/spec-environment` if one is missing. Resume any time with `/spec-flow <slug>`.

## Documentation

The [OpenWiki](openwiki/quickstart.md) in `openwiki/` is regenerated from the source daily and is the most current reference:

| Read | For |
|---|---|
| [Quickstart](openwiki/quickstart.md) | Install, verify the tracker, find your artifacts and the local handoff |
| [Spec lifecycle](openwiki/workflows/spec-lifecycle.md) | How spec-flow picks the next stage, briefs you and asks for Go |
| [Plan review](openwiki/workflows/plan-review.md) | How a spec becomes a reviewed plan, and how steps, ACs and pins become build tasks |
| [Build waves](openwiki/workflows/build-waves.md) | Preflight, worktree lanes, attestation, merged verification and the proof report |
| [Multi-repo builds](openwiki/workflows/multi-repo-builds.md) | Workspaces, per-repo recipes and branches, cross-repo checks |
| [PR review](openwiki/workflows/pr-review.md) | Reviewing someone else's PR through to a draft you send |
| [Property guards](openwiki/workflows/property-guards.md) | `spec-guard` and bounded TLA+ checks of known issues |
| [Verification maps](openwiki/workflows/verification-maps.md) | Reusable local QA procedures for user-visible flows |
| [Approved environments](openwiki/architecture/approved-environments.md) | Recipes, approval, preflight and run-owned OrbStack deployments |
| [Tracker runtime](openwiki/architecture/tracker-runtime.md) | MCP dispatch, persisted state, and when a receipt counts as proof |
| [Model lanes](openwiki/integrations/model-lanes.md) | Provider settings, routing, lane permissions and attestation |
| [Orca panel](openwiki/integrations/orca-panel.md) | The optional [Orca](orca-plugin/README.md) sidebar for pipeline status |
| [Recovery](openwiki/operations/recovery.md) | Blocked reviews, builds and environment preflights; holds and unattended limits |
| [Experiment capture](openwiki/operations/experiment-capture.md) | Opt-in run capture, export and independent evaluation |
| [Test suite](openwiki/testing/test-suite.md) | Choosing and running the repository's regression tests |

Hand-written guides in `docs/`: [Getting started](docs/getting-started.md), [How it works](docs/how-it-works.md), [Spec and plan format](docs/plan-format.md), [Multi-repo builds](docs/multi-repo.md), [Reliability and recovery](docs/reliability.md), [Verification maps](docs/verification-maps.md), [Experiment setup and data contract](docs/experiments.md), [Development](docs/development.md).

Release notes for each version are in [`plugins/spec-workflow/README.md`](plugins/spec-workflow/README.md). Known gaps are in [`KNOWN-ISSUES.md`](plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md).

## Safety and cost

- `/spec-ralplan`, `/spec-ralph` and `/spec-pr-review` make paid model calls. They run only when you call them, or approve them in `/spec-flow`. Unattended continuation is a separate opt-in.
- `/spec-ralph` gives its executor lanes a full shell inside their worktrees. Pushes are blocked by a per-lane copy of a git hook and by the executor's tool rules; nothing else outside the worktree is technically fenced off.
- `/spec-environment` writes a recipe in the repo, runs its setup commands on the host and starts containers. The build never writes or approves a recipe.
- Review and gate lanes run read-only. On macOS, Grok and Muse run under an OS sandbox; elsewhere their read-only mode rests on each CLI's own switches.
- A reviewer's reproduction test command runs in the lane's worktree without an approval step. `--repro-handoff off` on `/spec-ralph` (or `/spec-flow`) removes the feature.
- `/spec-pr-review` never posts: the review lands in your draft queue for you to send.

## Experiment capture

Capture is opt-in per episode and leaves the selected workflow unchanged. Initialize a manifest before work starts, then pass it to the stages:

```sh
node plugins/spec-workflow/review-tracker/bin/experiment.mjs init ~/experiments/spec-workflow/protocol.json
```

```text
/spec-flow <target> --experiment /absolute/path/<episode UUID>.experiment.json
```

Export with `experiment.mjs export <manifest>`. See [Experiment capture](openwiki/operations/experiment-capture.md) and [Experiment setup and data contract](docs/experiments.md) for the protocol format, randomized studies and evaluation.
