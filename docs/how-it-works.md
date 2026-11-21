# How it works

## The stages

| Stage | Reads | Writes | Model calls |
|---|---|---|---|
| `/spec-interview` | your idea, the code | `.claude/specs/<slug>.md` | Claude only |
| `/spec-ralplan` | an approved spec | `.claude/specs/<slug>.plan.md`, `review-run/` | review lanes (paid) |
| `/spec-ralph` | an approved plan | worktrees, an integration branch, `.spec-ralph/` | executor, attester and gate lanes (paid) |
| `/spec-flow` | whatever exists for a slug | nothing of its own | none beyond the stage it runs |

Each stage refuses to start without the previous stage's file marked `APPROVED by user`. Approval is always yours.

## Lanes

A **lane** is one model CLI doing one job. Lanes run as background processes through small companion scripts, so Claude Code orchestrates them but does not do their work.

| Role | Used in | Job |
|---|---|---|
| verify | plan review, wave gate | Checks the plan or merged code against the ACs, and how strong each check is |
| discover | plan review, wave gate | Looks for defects without seeing other lanes' findings |
| attack | plan review, wave gate | Argues against the approach |
| executor | build | Writes the code and tests for one task, in its own worktree, with a full shell |
| attester | build | Reads one lane's finished work and answers FIXED, PARTIAL or NOT-FIXED |

Lanes are deliberately from different vendors: an attester is never the same vendor as the executor it judges. Each lane can name a **backup** that takes over its job if it fails twice.

## Plan review

`/spec-ralplan` drafts the plan, then runs review cycles:

1. Each lane reviews the plan (from cycle 2, only the diff since the last cycle).
2. Findings go into a ledger. A must-fix finding is adopted only with evidence: a confirmation from another lane, a reproduction, or a blind re-discovery.
3. The plan is fixed, and a lane other than the reporter attests each fix.
4. The gate opens when no adopted must-fix is left open; otherwise another cycle runs, up to the cycle cap.

The tracker's `next_action` tool says what to do next at every point, so the loop never depends on the orchestrator remembering the sequence.

## Builds: waves of lanes

`/spec-ralph` turns each plan step into a task and runs a loop of **waves**:

```
route ──▶ lanes run in parallel ──▶ attest ──▶ merge ──▶ gate ──▶ next wave
```

- **Route.** Plain rules pick the wave's tasks, with no model call: repair tasks first, then plan order. A task waits until every step it depends on has merged, two tasks that declare the same file never share a wave, and `max_lanes` caps the wave.
- **Lanes.** Each task gets a git worktree on its own branch. The executor iterates: write, then the harness runs the task's checks. When all pass, an attester reviews the change.
- **Merge.** Done branches merge into the integration branch, and the merged result runs the Verification commands and each AC's merge check.
- **Gate.** Review lanes look at the merged diff. A small or test-only wave gets the verify lane alone; a large one, one with conflicts, or one touching a protected file gets every gate lane. Must-fix findings become tasks for the next wave.
- **Finish.** The run is `complete` only when every task is done, nothing changed after the last merge, every deferred check has run, and the last gate is open. Otherwise it ends at its wave cap, or is aborted.

Each lane gets its own port block for dev servers (`$SPEC_RALPH_PORT`), reserved across every open run, and a private headless browser for QA.

## How checks are kept honest

Passing checks prove only as much as the checks do. Four layers work on that:

1. **Facts measured in plain code.** These cost nothing and a lane cannot argue with them.
   - Each lane's checks first run on the wave base. A check that already passes there is named to the executor and the attester, and a check marked [new] that passes on the original base is recorded as potential plan-defect residue. Existing-behavior regression checks may pass there. A `[new]` test check that passes there only because the test files it names do not exist yet (the runner skipped them) is marked vacuous: it fails until they exist, and it is recorded as a plan defect with the missing files.
   - Every iteration's diff is scanned for changed test files and for files the checks read.
   - Editing a check's own script, or a file under `## Protected paths`, without the plan step naming it, fails the iteration.
   - Repo-wide Verification commands are baselined before wave 1. A failing command whose failure lines all match the baseline is pre-existing; only new failure lines become a fix task.
   - An AC's merge check runs only once every task that delivers it has landed.
2. **Red-first tests (experimental).** Failing tests are written and reviewed before any implementation, then frozen. See [Red-first tests](red-first.md).
3. **Test-edit flags.** With a TypeSafe key, each changed test hunk is judged for a weakened assertion or a disabled test. Without one, a deterministic heuristic reads the same hunks (assertions removed or loosened, skip markers added) and its flags say `heuristic:`; `create_impl_run` reports which applies. A flag never fails an iteration on its own; the attester must answer it, and a PROBLEM answer means not FIXED.
4. **Model judges, given the facts.** Attester and gate prompts carry the harness facts and are built from skeletons the tracker hands out; the tracker refuses a prompt that drops the skeleton or leaves a placeholder.

## The review-tracker server

The bundled MCP server keeps all state on disk and decides what is allowed next. It makes no model call except the optional TypeSafe test-edit check. Two deterministic runners do the git and check work:

- `bin/lane-iter.mjs`: one execute-then-check iteration in a lane's worktree.
- `bin/wave-merge.mjs`: merges a wave's branches and runs the checks on the merged head.

The tracker only hands out the command lines; Claude Code launches them as background tasks and records the results. Because the lifecycle lives in code, its rules are tested without paid model calls (see [Development](development.md)).

## Safety

- Executors cannot push: a `pre-push` hook that always fails is injected into their git config, and Claude executors are also denied push and PR commands. A change to remote refs creates an attributable, recoverable publication hold; missing verification is also held. Resolve it with evidence and continue the same build.
- Executors otherwise have a full shell. "Stay inside the worktree" is an instruction, not an enforced boundary.
- Review, attest and gate lanes run read-only: codex with its own sandbox, Claude in plan mode with edit tools disabled, and grok and muse under an OS sandbox on macOS. On other platforms, grok and muse rely on their CLI's own switches, which were measured letting shell writes through.
