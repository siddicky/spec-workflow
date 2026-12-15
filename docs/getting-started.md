# Getting started

## Install

Clone the repository, then install in **Claude Code**:

```
/plugin marketplace add <path to your clone>
/plugin install spec-workflow@spec-workflow-local
```

The marketplace is `spec-workflow-local` (from `.claude-plugin/marketplace.json`); the plugin itself is in `plugins/spec-workflow/`.

Or install in **Antigravity CLI (`agy`)**:

```sh
agy plugin install <path to your clone>/plugins/spec-workflow
```

The plugin starts its own `review-tracker` MCP server. In Claude Code its tools appear as `mcp__plugin_spec-workflow_review-tracker__*`; in `agy` they are namespaced under `spec-workflow_review-tracker`. If you ever registered a standalone copy, remove it so only one tracker runs:

```
claude mcp remove review-tracker -s user
```

After installing or updating the plugin, start a new CLI session: a running session keeps the server it started with, and the skills refuse to run against an older server.

### Codex

From a clone of this repository, add its local marketplace and install the plugin.

```sh
codex plugin marketplace add /path/to/spec-workflow
codex plugin add spec-workflow@spec-workflow-local
```

Start Codex in the target project and enter `$spec-workflow:spec-flow add a --json flag to the export command`. Enter `$spec-workflow:spec-flow <slug>` to resume from a spec or a plan already in the project. Each stage is also available directly, such as `$spec-workflow:spec-interview`, `$spec-workflow:spec-ralplan` and `$spec-workflow:spec-ralph`. Use the plugin's skill picker in Codex to see all nine skills. You can also ask in plain language.

Codex runs the attended workflow. Review and build workers still use the model CLIs in the approved brief. An explicitly authorized `--unattended` build uses the shared dispatcher, whose default headless decider needs Claude Code. PR reviews use the draft queue when connected and otherwise save a local `review.md` and `evidence.md` in the run directory.

The packaged `review-tracker` and `orbstack` servers should appear in `/mcp` or `codex mcp list`. If either fails to start, check Node 22+ and remove or disable any duplicate standalone registration in Codex. To refresh a local install after updating the checkout, use `codex plugin remove spec-workflow@spec-workflow-local`, add the plugin again, and start a fresh session. Runs are stored outside the Codex plugin cache. The bundled launcher uses the shared tracker state directory and honors `REVIEW_TRACKER_STATE_DIR` when it is exported before starting Codex. Resume with the same project path and tracker state directory. For the marketplace format see the [Codex plugin packaging guide](https://developers.openai.com/plugins/build/plugins).

## Requirements

| Needed for | What |
|---|---|
| Everything after the interview | Node 22 or newer. The launcher looks at `REVIEW_TRACKER_NODE`, then `PATH`, `~/.nvm` and Homebrew. |
| Review and gate lanes | `claude` and `codex`, signed in. Install `agy`, `muse`, or `grok` if you select them (`agy` also supports build executor, attester, and dynamic routing roles; override model with `AGY_COMPANION_MODEL`). Claude blind discovery is a same-vendor review when Claude authored the plan or change. |
| Builds | Whatever the target repo needs on your login `PATH` (for example `uv` for a `uv.lock` repo). A plan whose check names a program that does not resolve is refused. |
| Test-edit flags (optional) | A TypeSafe key in `TYPESAFE_API_KEY` or `~/.config/typesafe/api_key`. Without it builds still run: test edits get a built-in heuristic check instead (`create_impl_run` and the spec-flow brief say so and how to enable TypeSafe), and the report lists the iterations recorded without the TypeSafe check. |
| UI tasks | `npx`: lanes start a private headless Playwright MCP for browser QA. |

## A first run

The easiest way in is `/spec-flow`, which runs the stages and stops between them:

```
/spec-flow add a --json flag to the export command
```

What happens:

1. **Interview.** Claude reads the code it needs, then asks questions until the ambiguity score is below the threshold (10% by default). It writes `.claude/specs/<slug>.md` with status `DRAFT` and asks you to approve it. Approving sets the status line to `APPROVED by user on <date>`.
2. **Brief.** `/spec-flow` shows what the spec says, what is still open, and the next stage with its lanes and estimated paid calls. Nothing runs until you say go.
3. **Plan.** `/spec-ralplan` writes `.claude/specs/<slug>.plan.md` and has the review lanes check it. Findings are fixed in the plan, then you approve it.
4. **Brief** again, with a build preview: which tasks start in wave 1, dependencies, pins, and any plan warnings (weak checks, and a step that carries too many pins, which you can split before building). It also shows three build settings: the reproduction handoff (on), the replan threshold (2) and **Unattended**, a question: answer yes only if you want the build to continue to its end while you are away: a dispatcher script ([how](../plugins/spec-workflow/review-tracker/README.md#dispatcher-unattended-runs)) runs the routine steps, and headless, paid Claude sessions that nobody watches take the gate and replan decisions. It stops for a pause, a remote hold, the wave cap or two tries that made no progress.
5. **Build.** `/spec-ralph` runs the plan in waves until every task is done and the last gate is open, or it hits its wave cap. When a reviewer rejects a task it may attach a failing test that the next executor must make pass, and when the same task is rejected twice in a row the orchestrator groups the findings under one rule instead of assigning another narrow fix. Tell it to pause whenever you want it to stop starting new work; it keeps recording what is already running.
6. **Result.** A local branch `spec-ralph/<slug>-<run>/integration` and a report at `<repo>/.spec-ralph/report.md`. The report lists the reproductions, the tasks that were rejected repeatedly, and how long work sat ready and unclaimed ("Time waiting"). Review the branch and merge it yourself.

You can also run each stage directly:

```
/spec-interview [--threshold PCT] [--resume <spec>] <idea>
/spec-ralplan <spec> [--mode advisory|combo|adversary|light] [--lanes a:role,...] [--cycles N] [--resume RUN_ID]
/spec-ralph <plan> [--gate-lanes a:role,...] [--light] [--max-lanes N] [--wave-cap N] [--workspace <root>] [--unattended] [--replan-after N] [--repro-handoff on|off]
/spec-flow [idea | spec | plan | slug] [--light]
```

## Choosing how much review

| Choice | When | Cost |
|---|---|---|
| `--light` on `/spec-flow` | A one- or two-step change touching nothing safety-, security- or money-related, and nothing irreversible. You decide; spec-flow may suggest it but never picks it. | One reviewer for the plan, one lane per wave, mostly one gate lane |
| `--mode adversary` (default) | Routine plans | Codex verification and Claude blind discovery, with a gate |
| `--mode combo` | Approved high-stakes plans | Adds a separate Codex attack call by default |
| `--mode advisory` | Opt-in quick check | Attack review without a gate |

Small waves normally use Codex verification, and full gates add Claude blind discovery. Set `--gate-lanes codex:verify,claude-blind:discover,codex-attack:attack` before starting a build to add a separate attack review to full gates. You can also explicitly select Muse or Grok. Waves with no landed change or carried finding skip model review.

## Where state lives

- **Run index:** `${XDG_STATE_HOME:-~/.local/state}/review-tracker/` (override with `REVIEW_TRACKER_STATE_DIR`). The lane port registry is kept here too.
- **Plan reviews:** `review-run/` in the project.
- **Builds:** `.spec-ralph/` in the repo: the tracker, worktrees, and each run's prompts, logs and QA artifacts. The test files of reproductions are kept under `<run8>/repros/`, beside the tracker rather than inside it.
- **Multi-repo builds:** everything under `<workspace>/.spec-ralph/`, outside every repo.

`review-run/` and `.spec-ralph/` are added to the repo's local `.git/info/exclude`, so they never show up as changes.

Do not create projects you want to build inside a Claude Code session scratchpad: the tracker refuses to keep review evidence there, because it is deleted with the session.

## When something goes wrong

- **"the running tracker predates the installed plugin"**: start a new Claude Code session.
- **"open run already exists"**: the skill offers to resume it. A build is resumed from its state, never from memory: `impl_status` says what to do next.
- **A plan is refused at build time:** the message names the step or check. Common causes are a check whose program is not on your login `PATH`, a `Depends on` cycle, or a dirty working tree.
- **A run is interrupted:** run the same command again. Lanes that were still running are picked up; lanes that died are reset and re-run.
- **You want a build to wait:** say so. The orchestrator calls `pause_impl_run`, which makes the tracker refuse new routing, assignments, merges and gates until the build is unpaused; a worker that is already running is not stopped. Paused time is reported separately from idle time.
- **A task keeps failing review:** from the second rejection in a row (`replan_after`, default 2) the tracker returns a replan signal with the findings, and the orchestrator names the rule they share and passes it to the next executor. `--replan-after 0` turns it off, `--repro-handoff off` turns off the failing tests that reviewers attach.

Gaps that are known and not yet fixed are listed in [`KNOWN-ISSUES.md`](../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md).
