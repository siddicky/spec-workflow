# spec-workflow

A spec-first pipeline for Claude Code. Each stage writes a file you approve before the next stage can start:

1. `/spec-interview [--threshold PCT] [--resume <spec>] <idea>` runs a Socratic interview gated by a computed ambiguity score. It writes `.claude/specs/<slug>.md` and asks you to approve it.
2. `/spec-ralplan <spec> [--mode advisory|combo|adversary] [--lanes a:role,...] [--cycles N] [--resume RUN_ID]` turns an approved spec into `.claude/specs/<slug>.plan.md`. Other model CLIs ("lanes": codex, muse, grok) review or attack the plan before you approve it.
3. `/spec-ralph <plan> [--max-lanes N] [--wave-cap N]` builds an approved plan as a loop of waves. Jev picks each wave's tasks, every task runs in its own git worktree, and each wave is merged, checked and gate-reviewed. The result is a local branch `spec-ralph/<slug>-<run>/integration` plus `<repo>/.spec-ralph/report.md`. Nothing is pushed and no PR is opened.
4. `/spec-flow [idea | spec | plan | slug]` drives the stages. It works out where an idea, spec or plan stands, briefs you at each stage boundary (output, open items, next command, cost), carries leftover findings forward, and starts the next stage only after you say go.

`/spec-ralplan` and `/spec-ralph` make paid lane calls, and `/spec-ralph` gives its executors a full shell. They run only when you call them or approve them in `/spec-flow`. There is no `disable-model-invocation` flag, because spec-flow has to be able to invoke them after your go-ahead.

## How lanes are held to test quality (0.3.0)

Passing checks prove only as much as the checks do. Three layers keep the checks honest:

1. **The harness measures facts in plain code.** These facts cost nothing, are the same for the same commit, and a lane can't argue with them.
   - Each lane's checks run on the wave base before the coder starts, and any that already pass are named to the coder and the attester.
   - Every iteration's diff is scanned for changed test files and for files the checks read.
   - Editing a check's own script, or a file under `## Protected paths`, without the plan step naming it fails the iteration.
   - The repo-wide Verification commands are baselined before wave 1, so failures that were already there aren't charged to the run.
   - An AC's merge check runs only once every task that delivers it has landed. Before that it is expected to fail and would spawn an out-of-order fix task. `complete` is refused while any AC's check is still deferred.
   - Failure signatures mask runner summary counts ("3 failed, 120 passed"), so adding an unrelated test doesn't re-charge an old failure as new.
2. **Jev judges the narrow questions code can't answer.** For each changed test hunk it judges: a weakened assertion, a removed check, a disabled test, or a mirror or restating test. At plan time it judges whether each AC's check would fail if the behaviour were missing. Jev gives the judgments and code makes the decisions. A weakened assertion or a disabled test fails the iteration (calibrated, see below); its other flags are annotations.
3. **Model lanes judge, given the facts.**
   - The attester gets a "Harness facts" section and explicit test-integrity rules.
   - Review and gate prompts are built from skeletons the tracker hands out, and the run refuses a prompt that drops the skeleton or leaves a placeholder.
   - Each skeleton includes a check-strength table (the behaviour each check pins, and a wrong implementation that would still pass it) and a "Tests missing or weak" section.
   - Effort is set per lane: codex and muse `xhigh`, grok `high` with a 3600 s timeout.
   - grok and muse read-only lanes are enforced by the OS (Claude lanes still rely on plan mode plus disallowed edit tools, untested against shell writes). grok's deny rules and muse's `--disable-write` were measured letting `git commit`, `touch` and interpreter writes through. On macOS both now run under `sandbox-exec`, which denies every write except to temp and the CLI's own state, and always denies the repo and its git dir (muse's own nested sandbox is turned off for this). codex keeps its own sandbox.
   - grok lanes run on `grok-4.7` (grok's own default is now 4.6; `GROK_COMPANION_MODEL` overrides).
   - grok runs report its stop reason: a turn grok cancelled (for example a permission prompt a headless run can't answer, which still exits 0) or an empty answer now fails the lane instead of passing as a review.
   - Claude review lanes don't inherit the caller's MCP servers or `advisor` tool.

Upstream:
- `/spec-interview` asks that every AC fails on today's code.
- `/spec-ralplan` adds a "Fails today because" column to the AC trace table.
- `parsePlan` warns about suite-wide runners, existence-only checks, greps that already pass, and trivial commands. These warnings are shown in the spec-flow preview and at `create_impl_run`.
- A gate finding with a reproducing command keeps it as a regression check on every later merge.

## Install

```
/plugin marketplace add ~/Projects/spec-workflow
/plugin install spec-workflow@spec-workflow-local
```

The plugin bundles the `review-tracker` MCP server, which keeps run, lane, ledger and gate state. Its tools appear as `mcp__plugin_spec-workflow_review-tracker__*`. If you registered an older standalone copy, remove it so only one tracker runs:

```
claude mcp remove review-tracker -s user
```

## Requirements

| Needed for | What |
|---|---|
| Everything past the interview | Node >= 22 (the launcher checks `REVIEW_TRACKER_NODE`, then `PATH`, `~/.nvm`, Homebrew) |
| Lanes | The CLI for each lane you use: `codex`, `muse`, `grok`. Under Claude Code, `claude` lanes are not used: a Claude lane reviewing a Claude orchestrator is not independent |
| `/spec-ralph` routing | A TypeSafe key in `TYPESAFE_API_KEY` or `~/.config/typesafe/api_key`. spec-ralph checks this before it creates anything |
| `/spec-ralph` lane setup | Whatever the target repo's setup needs on your login PATH, e.g. `uv` for a `uv.lock` repo. An AC check whose program does not resolve makes `create_impl_run` refuse the plan |
| UI tasks | `npx` (lanes start `@playwright/mcp@0.0.83` for browser QA) |

State: the run index lives in `${XDG_STATE_HOME:-~/.local/state}/review-tracker/`. Review runs keep `review-run/` in the project; build runs keep `.spec-ralph/` in the repo. Both are added to the repo's `.git/info/exclude`.

## Layout

```
.mcp.json                      review-tracker server (${CLAUDE_PLUGIN_ROOT}/review-tracker/bin/review-tracker.sh)
skills/spec-interview/
skills/spec-ralplan/           + reference.md (review-loop sections from adversarial-iteration-review)
skills/spec-ralph/
skills/spec-flow/              + scripts/preview_plan.mjs (build preview via spec-ralph's parser)
review-tracker/                server/, bin/ runners, companions/, hooks/no-push, test/
```

Tests: `zsh review-tracker/test/run-all.sh`. `companions.sh` tests the lane sandbox with a fake grok (the sandbox cases are macOS only). Two checks in `test-impl.sh` need `uv` on the login PATH. `test-jev-integrity.sh` runs offline against a fake Jev.

Jev calibration for the test-integrity questions: `node review-tracker/server/jev-calibrate.mjs --qset test-integrity`. This makes live API calls and needs the TypeSafe key. It reports held-out precision and recall. `likely_weakened` and `test_disabled` become hard failures (`INTEGRITY_POLICY.hard_fail_outputs` in `server/jev-integrity.mjs`) only once held-out precision is at least 0.95 with at least 10 flags. Both met that bar on jev-1.14.0 (question set v3, synthetic mutations of real assertions), so both are on: `likely_weakened` had 24 flags, P 1.0, R 0.889, and `test_disabled` had 21 flags, P 1.0, R 1.0. Re-calibrate when the Jev version changes and once live lane diffs exist.

## Verified and not verified

Verified: the tracker's contract tests (v13 to v16, close-run, impl, runners, Jev integrity, state dir, launcher, companions).

Verified live (0.3.0, 2026-11-07, `spec-ralph-toy`): one full `/spec-ralph` run reached `complete`.
- 4 waves, 6 tasks, all attested FIXED by codex, and 4 gate cycles all OPEN with codex, muse and grok.
- Two of the tasks came from gate findings.
- Facts recorded on real lanes: base checks (one AC passed on base and was flagged), changed test files, and Jev test-integrity reviews of two real test edits (no flags).
- grok and muse ran under the OS sandbox and returned full reviews.

Not yet verified live:
- A Jev hard fail on a real lane diff (none was triggered).
- Browser QA from a real UI task.
- A deferred merge check (the toy plan has none).
- `wave_cap`.

Known gap from that run: an AC cell with several commands runs only the first one that resolves, so the others are checked only by hand or by gate lanes.
