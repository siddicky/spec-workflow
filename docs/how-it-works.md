# How it works

## The stages

| Stage | Reads | Writes | Model calls |
|---|---|---|---|
| `/spec-interview` | your idea, the code | `.claude/specs/<slug>.md` | Claude only |
| `/spec-ralplan` | an approved spec | `.claude/specs/<slug>.plan.md`, `review-run/`, `.claude/specs/<slug>.known-issues.md` | review lanes (paid) |
| `/spec-ralph` | an approved plan | worktrees, an integration branch, `.spec-ralph/` | executor, attester and gate lanes (paid) |
| `/spec-guard` | a build closed `complete`, and the known issues you pick | `.claude/specs/<slug>.guards.md` and the chosen entries' Status | Claude, plus the model checker (Java or Docker) |
| `/spec-flow` | whatever exists for a slug | nothing of its own | none beyond the stage it runs |

Each stage refuses to start without the previous stage's file marked `APPROVED by user`. Approval is always yours. The guard stage is the fourth: it is optional, starts only when you say Go, and is never a condition of a build.

## Lanes

A **lane** is one model CLI doing one job. Lanes run as background processes through small companion scripts, so Claude Code orchestrates them but does not do their work.

| Role | Used in | Job |
|---|---|---|
| verify | plan review, wave gate | Checks the plan or merged code against the ACs, and how strong each check is |
| discover | plan review, wave gate | Looks for defects without seeing other lanes' findings |
| attack | plan review, wave gate | Argues against the approach |
| executor | build | Writes the code and tests for one task, in its own worktree, with a full shell |
| attester | build | Reads one lane's finished work and answers FIXED, PARTIAL or NOT-FIXED; on a rejection it may attach a failing test for each defect it can demonstrate |

Lanes are deliberately from different vendors: an attester is never the same vendor as the executor it judges. Each lane can name a **backup** that takes over its job if it fails twice.

### Lanes as Rex sessions

Inside a Rex terminal, Claude, Codex, Grok and Muse lanes run as live interactive sessions in Rex blocks instead of headless processes. The tracker adds lane metadata to the command it hands out. The companion opens the run's tab (or splits it for the next lane), starts the CLI's TUI there with the same flags it would use headless, waits for the CLI's turn-end hook, and prints the answer as before. The orchestrator therefore launches, waits and records exactly as it does headless, and the session stays open afterwards for you to read or question. Each result records the block (`rex`), and closing the run closes its tabs. Outside Rex, or when Rex cannot be reached, lanes run headless with the same commands as before.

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
- **Lanes.** Each task gets a git worktree on its own branch. The executor iterates: write, then the harness runs the task's checks. When all pass, an attester reviews the change. A rejection feeds the next iteration (see [When a reviewer rejects a task](#when-a-reviewer-rejects-a-task)). While the executor edits, it is told to run only the test files that `bin/reachable-tests.mjs` finds through the imports of the changed files. When that program reports `every test:`, the executor is told not to run them all, but the checks of its step and the test files it touched. Every merge still runs all checks of the build that are due; a check of a step that has not landed yet waits for it.
- **Merge.** Done branches merge into the integration branch, and the merged result runs the Verification commands and each AC's merge check.
- **Gate.** Review lanes look at the merged diff. A small or test-only wave gets the verify lane alone; a large one, one with conflicts, or one touching a protected file gets every gate lane. Must-fix findings become tasks for the next wave.
- **Finish.** The run is `complete` only when every task is done, nothing changed after the last merge, every deferred check has run, and the last gate is open. Otherwise it ends at its wave cap, or is aborted.

Each lane gets its own port block for dev servers (`$SPEC_RALPH_PORT`), reserved across every open run, and a private headless browser for QA.

## When a reviewer rejects a task

Two mechanisms act on a PARTIAL or NOT-FIXED verdict. Both are on by default and have a run setting that turns them off.

**Reproduction handoff (`repro_handoff`).** The attester is read-only, so it cannot write a test into the worktree. Its prompt asks it to put one failing test in its output for each defect it can demonstrate: a `REPRO R-n:` line, a `FILE:` (a new test file), a `CMD:` (a command that runs only that file) and the whole file in a fenced block. The tracker stores them on the task, not the lane, so they outlive a lane that is returned. For existing, legacy-rules, and workspace runs, at the start of the task's next iteration, before the executor runs, the lane runner writes each file into the lane's worktree and runs its command. A reproduction is kept only if the command fails because a test failed; a pass, a timeout, a command that could not start, a runner that ran no test, a command that names a test file that does not exist, or a silent exit rejects it. A kept reproduction is then:

- listed in the executor's prompt as a check it must make pass, and put back into a fresh lane that lacks the file;
- a check of every iteration, so the iteration fails while it does not pass;
- a merge check for its wave and every later wave, once it has passed on a lane that merges.

In new rules-2 single-repo builds, the tracker runs the stored test in the approved environment on the reviewed head before handoff. It reruns those bytes at the lane head and again at the merged head. A tracked receipt binds each run to its oracle, environment, revision, and attempt. Validation can confirm, refute, or remain unresolved. Unresolved items and blocks filed as notes appear in open risks. Select an approved `repro_service` at creation if the runtime checks and recipe leave the service ambiguous.

The executor may fix a defect in the test itself (a wrong import or path), but an edit or a deletion is recorded and the next attester must answer it as a `FLAG J-n`, like a test-edit flag. Deleting the file fails the iteration. A reproduction that was not kept reaches the executor as prose.

**How long a reviewer's test lives (`test_lifecycle`, default off).** With the switch off, as described above, the test is committed with the fix and every later merge runs it, unless a health audit removes it. With `--test-lifecycle on`, set when the build is created, no commit holds the test. It is stored in the run folder and put into a checkout only to run it, at every try of its task and at the merge that lands the fix. Later merges do not run it, and `bin/temporary-run.mjs` runs it again on any commit. **Warning: with the switch on, a build can record a false pass until the next release.** The stored test can pass at the merge although it fails on a fresh checkout, when an earlier check rewrote a file that git ignores and the test reads it (KI-36), or, in a build of several repos, when an earlier check changed another repo that the test reads (KI-32). Leave the switch off for a build whose result has to be relied on.

**Replan signal (`replan_after`, default 2).** The tracker counts the reviews in a row that found defects on a task (PARTIAL or NOT-FIXED since its last FIXED), across lanes, so a fresh lane does not reset the count (`review_streak`). From the first rejection on, the executor's and the attester's prompts list the earlier findings (the last 8, oldest first), and the attester answers each with a `PRIOR <lane>#<iter>` line (`FIXED`, `STILL-BROKEN` or `NOT-CHECKED`). `impl_status.tasks[].review` shows which earlier findings still stand, so a fresh defect in another place is told apart from a failed repair. At the threshold, `record_lane_attest` and `impl_status` return `replan`: the findings and an instruction to group them, name the rule they share, and pass it as `operator_note` on the next `assign_lane_iteration`. The tracker cannot tell whether two findings are the same behaviour, so the orchestrator does the grouping. `replan_after: 0` turns the signal and its prompt sections off. The report lists the tasks that reached the threshold under "Review streaks".

## Waiting, pausing and unattended runs

The tracker records when each action became ready and when a worker claimed it. It splits a run's wall clock into worker time (an executor, attester, wave merge or gate review running), time work sat ready with no worker running, and anything no event accounts for. Ready time is split by what it waited on: the orchestrator, an operator decision, or a pause. A worker whose output file was written before the orchestrator recorded it stops counting as worker time at that moment. `impl_status.ready_time`, `close_impl_run` and the report's "Time waiting" section show the totals and the longest waits. `node bin/ready-time.mjs <tracker.json | run directory> [--json] [--now <iso>]` prints the same summary for any tracker file, open or closed, and reads the older trackers that have no explicit log from their events.

- **Pause.** `pause_impl_run {run_id, reason}` stops new work: `route_wave`, the `assign_*` tools, `retry_wave_verification` and `open_wave_gate` refuse until `unpause_impl_run {run_id}`. Recording what already ran keeps working. Paused time is counted as paused, not as idle time of the orchestrator.
- **Unattended.** `create_impl_run unattended: true` (or `set_unattended {run_id, unattended, reason}` later) records the operator's authorization for a dispatcher to continue the run without a live session. `impl_status.next_actions` lists the same steps as `next` as `{tool, args, mechanical, why}`; `mechanical: true` means the call needs no judgement (a lane assignment or record, `route_wave` with candidates, a wave merge). A gate, a replan, a proposal, a remote hold, a pause and the close are never mechanical. The tracker only records the flag and never starts a process. `bin/dispatch.mjs` is the dispatcher (you start it, or `/spec-ralph` does when you said so after Go): on a run with `unattended` set it takes the `mechanical: true` steps itself and hands each decision (a gate, a replan, a failed lane or merge, the close as `complete`) to a headless Claude session that follows the "Unattended runs" rules of the spec-ralph skill, so the build can run to its end with no session open. It stops for a pause, a remote hold, the wave cap, a close other than `complete`, an error, `--max-decisions`, and two sessions in a row that leave the same decision pending (it pauses the run then). `--no-decider` stops at every decision instead. The sessions are paid and unwatched (see the [review-tracker README](../plugins/spec-workflow/review-tracker/README.md#dispatcher-unattended-runs) and its [known issues](../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md)).

## The decision on a pull request

The workflow never opens a pull request. It records whether you want one.

- **Did not converge.** A build that stopped at its wave cap or was aborted lists what is still open, in the report and in the close result. No pull request without your decision.
- **The owner's questions.** A known issue about money, compliance or trust and safety starts with an owner mark, such as `[owner: money]`. You are asked whether it ships, at plan approval and again before the final brief. When the spec names another owner, a message to them is drafted and stays a draft until you approve it. No build stops for any of this.
- **The record.** `/spec-flow` stores your decision, your words and each answer with `record_ship_decision`, and the report's "Pull request" section shows them. It refuses a yes while a marked issue has no answer that it ships, or while an issue filed by a hold policy is not in the known-issues file yet. Earlier decisions stay and the latest counts.
- **Copies of build records.** A build keeps its files under the repo's `.spec-ralph/`, and a workspace build under the workspace's `.spec-ralph/runs/<run8>/`; they go when that folder goes. The tracker therefore copies `tracker.json`, and the report when there is one for the run, to `records/<run_id>/` in its state folder (`~/.local/state/review-tracker/` by default) when the build is created, after each recorded wave merge, at close and after a decision. `list_runs` names the copy as `record_path`. The plugin never removes it.

A build created by an earlier version keeps its rules to the end and is not asked for a decision.

## How checks are kept honest

Passing checks prove only as much as the checks do. Three layers work on that:

1. **Facts measured in plain code.** These cost nothing and a lane cannot argue with them.
   - Each lane's checks first run on the wave base. A check that already passes there is named to the executor and the attester, and a check marked [new] that passes on the original base is recorded as potential plan-defect residue. Existing-behavior regression checks may pass there. A `[new]` test check that passes there only because the test files it names do not exist yet (the runner skipped them) is marked vacuous: it fails until they exist, and it is recorded as a plan defect with the missing files.
   - Every iteration's diff is scanned for changed test files and for files the checks read.
   - Editing a check's own script, or a file under `## Protected paths`, without the plan step naming it, fails the iteration.
   - Every iteration's diff is scanned for what its production code reaches (files, network, clock, environment, processes, databases) and for changed dependencies. This effect surface is shown to the attester and the gate lanes, and the report has the one of the whole build. When the plan step has an [`Effects:` line](plan-format.md#effects-optional), a dependency change outside it fails the iteration, unless the operator approved that file. Any other effect outside it is a flag.
   - Repo-wide Verification commands are baselined before wave 1. A failing command whose failure lines all match the baseline is pre-existing; only new failure lines become a fix task.
   - An AC's merge check runs only once every task that delivers it has landed.
2. **Test-edit flags.** With a TypeSafe key, each changed test hunk is judged for a weakened assertion or a disabled test. Without one, a deterministic heuristic reads the same hunks (assertions removed or loosened, skip markers added) and its flags say `heuristic:`; `create_impl_run` reports which applies. A flag never fails an iteration on its own; the attester must answer it, and a PROBLEM answer means not FIXED. An undeclared effect is a flag too (`E-n` beside the `J-n` of the test edits), and its answer needs a reason.
3. **Model judges, given the facts.** Attester and gate prompts carry the harness facts and are built from skeletons the tracker hands out; the tracker refuses a prompt that drops the skeleton or leaves a placeholder.

## The guard stage

The pipeline verifies by example. A pin describes one behaviour, and the wave gate's verify lane must name a test that would fail if that behaviour disappeared. For a promise such as "retrying a purchase can never charge it twice", the user cares about every allowed ordering, and no example test covers that. A build no longer tries to settle that: the case is an edge case, rated EDGE by the reviews, and the build ships with it as a known issue in `.claude/specs/<slug>.known-issues.md`. A plan that moves money or ownership is the exception for the rows of its [failure tables](plan-format.md#failure-tables). A possible row names a pin and so has a test, an impossible row gives a reason, and a defect that breaks a possible row is rated EXPECTED. Only the other orderings ship this way. The final brief lists the open ones as deferred edge cases and offers the guard stage.

`/spec-guard <slug>` runs after a build closed `complete` and only on your Go. You pick the known issues to check. For each one the stage states the rule in product words ("one purchase is never charged twice, across the retries and late responses the provider allows") with its bounds, drafts a small TLA+ model with a broken configuration under `<slug>.guards/<KI id>/` (method: [property-checks.md](../plugins/spec-workflow/skills/spec-guard/property-checks.md)), and runs a recording script. The script does what must not depend on judgement: it checks the build closed `complete` (or, with `--commit`, that the spec is approved) and the entry exists, runs the checker (TLC; a local Java 11 or later, else a pinned container), and writes the result.

- **Pass.** The entry's section in `<slug>.guards.md` has the rule, the bounds and result `pass`. Its Status reads `guarded <date>` when the model agrees with the code, else `guarded (model only) <date>`: the rule was checked in a model that was not compared with the code.
- **Failure.** The section has result `failed` and the counterexample. Unless the model disagrees with the code, the failure is confirmed when a counterexample replay reproduced it, or when the failing model still reaches the scenario and agrees with the code. Then the Status reads `guard failed <date>: <fix slug>` (`<slug>-ki-<n>` unless another name was given to the recorder) and the stage offers that fix spec through `/spec-flow`. Otherwise it reads `guard failed (model only) <date>: <fix slug>`, a failure that only the model shows, and the section names the next step.
- **Blocked.** If the model or the run cannot be trusted (a model file missing, a rule `Property.md` and `Normal.cfg` disagree on, uncommitted changes outside `.claude/specs/`, an unpinned checker, a run that did not finish, no negative control for a rule, a changed rule, description, read definition or bound that you have not approved), the section has result `blocked` and the reason. A Status that read `guarded` becomes `guard blocked <date> (last pass <date>)`, so an old pass never looks current; when a replay finds that the model disagrees with the code, a failure becomes `guard blocked <date> (last failure <date>: <fix slug>)`; a recording whose covered code changed, when nothing that comes before that check blocks it ([the guard skill](../plugins/spec-workflow/skills/spec-guard/SKILL.md) has the order), writes `guard stale <date> (last pass <date>)` in place of a `guarded` Status, or of a `guard blocked` or `guard stale` Status that carries `(last pass <date>)`; any other Status is unchanged. Every attempt is kept under `<slug>.guards.evidence/<KI id>/`, bound to the revision, the model, the configs, the checker and `Property.md`.

`holds` means three things at once: the rule holds in the normal configuration, the witness (a timeout, then a retry, then the late response) is reachable there, and the broken configuration, the same model with only the guard off, violates the named rule. The witness stops a model that accidentally disables retries from passing; the broken configuration stops a rule that holds whatever the guard does. Each is a separate TLC run, and a run counts only when TLC finished and its exit code agrees with its output. With several rules, each has its own broken configuration that changes one constant. A pass covers safety invariants only; a `PROPERTY` directive is refused.

The guard-integrity model of KI-69 also has a conformance check, which tests that the recording script behaves as its own model says. `spec-guard/scripts/conformance/gen-traces.mjs` generates traces of the model. Trace generation runs on the host with the pinned TLC. `spec-guard/scripts/conformance/run.mjs` replays every trace against the real `guard-record.mjs` one step at a time and compares the files it leaves with the model's state. Replay runs anywhere with Node and needs no Java. The fixtures and the report sit in `.claude/specs/guard-integrity.conformance/KI-69/`, and the report's verdict is `conformance tested: <N> traces, <E>/1332 transitions, 0 discrepancies at <sha12>` or `conformance not established: <cause>`. A conformance result that still names the current recorder and model shows on the `model and code` line of the entry's guards section at the next recording.

A pass means the rule holds in the model within its bounds, not that the code cannot fail. The stage never pushes, merges or edits code, and shipping stays your call. Builds created before 1.26.0 keep the old rules, including the property pins in their plans ([Plan format](plan-format.md#property-pins-in-runs-created-before-1260)).

## The review-tracker server

The bundled MCP server keeps all state on disk and decides what is allowed next. It makes no model call except the optional TypeSafe test-edit check. Two deterministic runners do the git and check work:

- `bin/lane-iter.mjs`: one execute-then-check iteration in a lane's worktree.
- `bin/wave-merge.mjs`: merges a wave's branches and runs the checks on the merged head.

Two read-only programs look at a repo and can be run by hand: `bin/effect-surface.mjs` (what a range of commits reaches, and its dependency changes; `/spec-pr-review` uses it too) and `bin/reachable-tests.mjs` (the tests that a change can reach). `effect-surface.test.mjs` and `reachability.test.mjs` test them, and `build-effect-surface.test.mjs` tests a build whose plan has `Effects:` lines. `no-test-run-multi-runner.test.mjs` covers the hook that blocks whole-suite runs of other test runners in a large repo, and `edge-fakes-and-health.test.mjs` covers the rule on fakes at the edges and the report of added tests that really sleep or make live calls.

Two more programs read the tracker's state: `bin/ready-time.mjs` (read-only ready-time summary of a tracker file) and `bin/dispatch.mjs` (the unattended dispatcher, with `bin/decider.mjs` holding its decider command and prompt).

The tracker only hands out the command lines; Claude Code launches them as background tasks and records the results. Because the lifecycle lives in code, its rules are tested without paid model calls (see [Development](development.md)).

## Safety

- Executors cannot push: a `pre-push` hook that always fails is injected into their git config, and Claude executors are also denied push and PR commands. A change to remote refs creates an attributable, recoverable publication hold; missing verification is also held. Resolve it with evidence and continue the same build.
- Executors otherwise have a full shell. "Stay inside the worktree" is an instruction, not an enforced boundary.
- An attester writes each reproduction command. In new rules-2 single-repo builds it must confirm in the approved environment before it reaches the lane worktree. Existing, legacy-rules, and workspace runs use the host validation path. `repro_handoff: false` removes the feature.
- Review, attest and gate lanes run read-only: codex with its own sandbox, Claude in plan mode with edit tools disabled, and grok and muse under an OS sandbox on macOS. On other platforms, grok and muse rely on their CLI's own switches, which were measured letting shell writes through.
