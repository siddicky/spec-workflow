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
| `/spec-ralph` routing | A Z.ai GLM Coding Plan key in `~/.chelper/config.yaml` (`npx @z_ai/coding-helper`) or `REVIEW_TRACKER_GLM_KEY`. spec-ralph checks this before it creates anything. `REVIEW_TRACKER_JEV=typesafe` keeps TypeSafe's Jev instead |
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

Tests: `zsh review-tracker/test/run-all.sh` (13 suites). `companions.sh` tests the lane sandbox with a fake grok (the sandbox cases are macOS only). Two checks in `test-impl.sh` need `uv` on the login PATH. `test-jev-integrity.sh` runs offline against a fake Jev.

Jev calibration for the test-integrity questions: `node review-tracker/server/jev-calibrate.mjs --qset test-integrity`. This makes live API calls and needs the TypeSafe key. It reports held-out precision and recall. `likely_weakened` and `test_disabled` become hard failures (`INTEGRITY_POLICY.hard_fail_outputs` in `server/jev-integrity.mjs`) only once held-out precision is at least 0.95 with at least 10 flags. Both met that bar on jev-1.14.0 (question set v3, synthetic mutations of real assertions), so both are on: `likely_weakened` had 24 flags, P 1.0, R 0.889, and `test_disabled` had 21 flags, P 1.0, R 1.0. Re-calibrate when the Jev version changes and once live lane diffs exist.

## 0.4.0: self-resolving orchestration (review-tracker 1.9.0)

This release comes from an analysis of five recorded runs: plan reviews in three projects, the spec-ralph toy build and its gate. That analysis is in `~/.local/state/review-tracker/spec-workflow-research-20261107/`.

The loop no longer stops to ask an operator. Every new rule ends in a step the tracker determines. The human checkpoints that remain are deliberate: spec-flow's go-ahead before each paid stage, and plan approval.

**Driving the loop**
- `next_action {run_id}` returns the run's next steps from its state:
  - what to call now (independent steps, safe to run in parallel);
  - what to wait for, with the record call each background task needs.

  spec-ralplan drives every review cycle with it, and spec-ralph drives its gate reviews with it.

**Gate rules**
- **Cycle cap.** `next_cycle` refuses past `cycle_cap`, even with `force`. The run closes HELD, and `close_run` records the residue.
- **Confirmation cycle.** A cycle that adopted new CRITICAL/MAJOR findings holds the gate for one more cycle, because nobody has reviewed those fixes blind. Runs created with `convergence_check=false` skip this rule; spec-ralph's per-wave gate run is one of them.
- **Propose strategy.** When review is not converging (a cycle surfaced at least as many new must-fixes as the one before), the next cycle switches to the propose strategy by itself:
  - every open must-fix gets an expert-authored fix from a lane that did not report it;
  - only the verify lanes and one blind discover lane review the result; the other lanes sit out.
- **Gated revision.** `gate_status snapshot=<revision>` records the revision being gated. A CRITICAL fixed this cycle must be attested on that revision; a MAJOR only warns. Fixes from earlier cycles are not re-checked.
- **Evidence to adopt.** Adopting a CRITICAL/MAJOR needs one of:
  - an evidenced CONFIRM;
  - a blind re-discovery;
  - a `repro` on the finding;
  - `adjudicate evidence=…`.

  A `repro` outranks votes: `apply_consensus` adopts an unrefuted must-fix that has one, and refutations alone cannot invalidate it.
- **Lost coverage.** The gate lists lenses that ran in-session under `coverage_not_independent`.

**Lanes**
- **Backups.** A lane can declare a `backup`. On its second failure in a cycle (dead, or a broken output contract), the backup takes over the lens: same role and lens, and `record_result` returns `failover` with the backup's prompt skeleton. The primary is retired for the rest of the run. spec-ralplan's default lanes and spec-ralph's gate lanes all declare backups.
- **Idle heartbeat.** The companions accept `--idle-timeout-sec`, which stops the CLI after that long with no output. The tracker passes 900 s for codex lanes only. The claude companion prints its JSON answer only at the end, and grok and muse can reason silently for 10–20 minutes, so they get no default.
- **Kill fix.** The grok and muse companions now escalate to SIGKILL and release the pipes on a timeout. Before, a grandchild process could hold the run open after its timeout fired.
- **Attest task ids.** Attest and propose tasks now each have a `task_id` (`A-NNN`), so a lane can run several at once. `record_result kind=attest|propose` takes the `task_id`. When recording one attest task finishes covering another, that one closes too (`also_closed`). This replaces the single slot per lane; the 0.3.2 fix below was the first step.

**spec-ralph**
- **Light gate.** A wave whose merged diff is at most `light_gate_max_lines` changed lines (default 150), or that changes only tests and docs, is gated by the verify lane alone. It gets the full gate whenever:
  - findings are carried over;
  - the merge had conflicts;
  - a protected file changed;
  - the diff cannot be measured.
- **Near-threshold routing.** A task scored just under the readiness bar (0.40–0.50) joins a wave that has room if its conflict score with every picked task is below 0.2. A task that declares the same file as a picked one is deferred.
- **Plan defects.** An AC check that passes on the run's original base is recorded as a plan defect: in `plan_defects`, the report, and `close_impl_run`. spec-flow carries it back to `/spec-ralplan`. The run keeps going.
- **Autonomous run.** Weak-check warnings no longer stop the run to ask; they become residue. If Jev stays down after a retry, the run continues with `jev: false` and the report records the gap.

**Hygiene**
- `close_run` requires a `reason` and records `gate_at_close`.
- `list_runs` hides runs tagged `smoke` and closed runs that never assigned work. `include_hidden` shows them.
- `create_run` refuses a `base_dir` inside a Claude Code session scratchpad unless `ephemeral=true`.

**Cost consequences**
- **Plan reviews take more cycles.** A plan review whose cycle 1 adopts a must-fix now always runs a second cycle to review the fixed plan blind. With advisory's default cap of 2, that is the one allowed confirmation round, so budget at least two cycles of lane calls for any plan that has real findings.
- **Waves cost less.** A small or test/doc-only wave runs one gate lane instead of three.
- **Failover adds calls.** A backup lane runs only after its primary has failed twice, which adds at most one lane call per failed lens.

**Packaging note:** the companion directories keep their version names (`codex/2.1.0`, …) even though every companion now accepts `--idle-timeout-sec` and imports `_shared/idle-heartbeat.mjs`. They ship and update together with the plugin. A companion copied out of this plugin needs `_shared/` beside it.

**Where this differs from the original recommendations**
- **"Expire stale attestations":** re-checks only CRITICAL fixes landed this cycle. Re-checking every earlier fix would cost a paid attestation per fix per cycle, and later cycles already review blind.
- **"Hold when lanes say FIX-FIRST":** holds on new must-fixes adopted this cycle instead. A lane's verdict is about the revision it reviewed, before the fixes.
- **Heartbeat:** lives inside the companion. The output file is written only at the end, so it can't show progress.
- **ACs that pass on base:** checked when a lane first runs, not at `create_impl_run`. Setup has not run at create time, and passing on a later wave's base is legitimate.

**Not verified live:**
- the idle heartbeat against real xhigh codex runs;
- a failover to a real backup CLI;
- a light gate on a real wave;
- `next_action` driving a full live review.

All of these are covered by offline tests (`test-v19.sh`, `test-impl-v19.sh`, `companions.sh`).

## 0.3.2: attest tasks close when the attest tool covers them

Recording a lane's attest output with the `attest` tool, which spec-ralph's gate step tells you to do, used to leave that lane's attest task open. The next attest assignment then needed `force=true`, and the finished task was logged as abandoned. In one recorded run, 24 of 30 completed attest tasks were logged that way.

Now, once every finding of a lane's in-flight attest task has an attestation by that lane in the current cycle, the `attest` tool closes the task:
- It returns `attest_task_closed`, and the closed task is kept as a result with `closed_by: "attest"`.
- If some findings are still unattested, it returns `attest_task_open` with the ones left.
- `record_result kind=attest` on a task that is already closed explains why instead of failing with "no attest task in flight".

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
