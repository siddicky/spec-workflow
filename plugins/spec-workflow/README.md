# spec-workflow

A spec-first pipeline for Claude Code, Codex, and Antigravity CLI. In Codex, replace the slash shown in the examples with `$spec-workflow:`. See the [installation guide](../../docs/getting-started.md#codex). Each stage writes a file you approve before the next stage can start:

1. `/spec-interview [--threshold PCT] [--resume <spec>] <idea>` runs a Socratic interview gated by a computed ambiguity score. It writes `.claude/specs/<slug>.md` and asks you to approve it.
2. `/spec-ralplan <spec> [--mode advisory|combo|adversary|light] [--lanes a:role,...] [--cycles N] [--resume RUN_ID]` turns an approved spec into `.claude/specs/<slug>.plan.md`. The default plan gate uses Codex verification and Claude blind discovery. Use `--mode combo` for a separate attack review and `--lanes` to opt into a different roster. The plan states what the build needs: `Depends on:` and `Files:` per step and `## Pins`, the behaviours the tests must cover.
3. `/spec-ralph <plan> [--light] [--max-lanes N] [--wave-cap N] [--workspace <root>] [--unattended] [--replan-after N] [--repro-handoff on|off] [--mutation on|off] [--test-lifecycle on|off]` builds an approved plan as a loop of waves. Rules pick each wave's tasks (plan order, `Depends on:` dependencies that have merged, shared `Files:`, the lane cap), every task runs in its own git worktree, and each wave is merged, checked and gate-reviewed. A reviewer that rejects a task may attach a failing test for the next executor, and repeated rejections of one task raise a replan signal (see 0.11.0 below). The result is a local branch `spec-ralph/<slug>-<run>/integration` plus `<repo>/.spec-ralph/report.md`. Nothing is pushed and no PR is opened. A plan with `## Repos` changes several repos of a workspace: one integration branch per repo (see 0.6.0 below).
4. `/spec-flow [idea | problem | spec | plan | slug] [--deep-dive] [--light]` drives the stages. It works out where an idea, spec or plan stands, briefs you at each stage boundary (output, open items, next command, cost), carries leftover findings forward, and starts the next stage only after you say go.

5. `/spec-deep-dive <problem or production report> [--skip-trace] [--resume <trace>]` comes first when the cause is not known. Three read-only lanes each test one hypothesis, a rebuttal round ranks them, and the result (`.claude/specs/<slug>.trace.md`) seeds `/spec-interview --trace`. It is also the fix loop after a ship: a production report is matched to the build's known-issues file and becomes a small fix spec.

6. `/spec-pr-review <PR> [--lanes ...] [--search-model <id>] [--event comment|request-changes|approve] [--no-deploy] [--resume RUN_ID] [--experiment <manifest>]` reviews someone else's pull request. Tracker lanes do all the reviewing: three Claude lanes search the diff from separate angles and a Codex lane verifies the PR's own claims and cross-examines every finding. A local deployment of the PR head reproduces each must-fix, and the review goes to the draft queue for you to send. `/spec-flow` routes a PR review here.

7. `/spec-settings [show]` shows and changes your settings for the plugin: the TypeSafe API key, and the routing defaults (mode, menu, vendor map, ceiling) that `/spec-flow`, `/spec-ralplan` and `/spec-ralph` pass to every new run. It writes two files under `~/.config`, makes no paid call and changes no run.

**Ship, then fix what production shows.** Every review finding carries a realism rating. `EXPECTED` (it happens in the workflow and at the scale the spec states) holds the gate; `EDGE` (it needs a crash window, a lost response, a volume spike or a similar coincidence) is written to `.claude/specs/<slug>.known-issues.md` with its trigger, production signal and fix, and the build ships with it. Damage listed in the spec's `## Stakes` blocks at any realism.

`/spec-ralplan`, `/spec-ralph` and `/spec-pr-review` make paid lane calls, and `/spec-ralph` gives its executors a full shell. They run only when you call them or approve them in `/spec-flow`. There is no `disable-model-invocation` flag, because spec-flow has to be able to invoke them after your go-ahead.

## 0.54.1 - an interrupted try gets a new worktree (review-tracker 1.53.1)

- **When a lane gets a new worktree.** There are three cases: the last try was interrupted, a command is launched a second time, or the lane's branch is not at the head that the last recorded try reported. Other tries use the same folder as before.
- **What happens then.** The lane's branch goes back to that recorded head. The new folder is `worktrees/L-<n>-<run8>-t<m>`, with `-again` at the end for a second launch. Setup runs again there, and a merge-conflict lane starts its merge again.
- **A new lane for the same task** also starts at the last head that a recorded try of the earlier lane reported.
- **Dropped commits are kept.** They are under `refs/spec-ralph/dropped/<run8>/<lane>/<attempt>`, with `-again` for a second launch. `git for-each-ref refs/spec-ralph/dropped/` lists them and `git log -p <ref> --not --branches` shows what no branch holds any more. The lane's history names them too.
- **Old worktrees stay on disk** until you remove them. When the build closes, the close result (`worktrees_to_remove`) and the report (`## Worktrees to remove`) list every lane worktree that is still on disk, old ones included. Look inside one before you remove it with `git worktree remove --force <path>`.
- **A second launch can be refused.** This happens when the command offers no new worktree, also for a command of an older version that was launched before the update. A third launch and a command of an earlier assignment are refused too. The answer is `reset_lane`, then assign the lane again. For an earlier assignment you can also launch the latest command.
- **A launch after a finished try is refused.** Record the result with `record_lane_iteration`. `reset_lane` is refused while that result can be recorded.
- **Your own checkout on a lane's branch stops a move.** When a lane needs a new worktree and your checkout, or another folder outside the build, holds its branch, the try ends with an error that names the folder. Check out something else there, then `reset_lane` and assign the lane again.
- **Start a new session after the update.** An older session can go on with the older runner, which does not refuse.

Four items are still open:

1. A file can still get into a commit: a try that ends normally can leave a hidden process. Its late file can be in the next iteration's commit without any sign. Check commits for files that the builder did not write.
2. A killed runner does not stop its builder: a builder whose runner was killed goes on running and costs money. It can hold the lane's port or write into its QA folder, or into the logs and test reports of a try that is launched again. End the process by hand.
3. The agy, grok and muse companions can end an unrelated process that has the same inherited tag. Start the ended process again.
4. The Rex cleanup at a close can end an unrelated process that got a recorded process id. Start the ended process again.

Items 1, 3 and 4 must never happen. They stay open until a later release because the earlier versions have them too and this one does not make them worse.

## 0.54.0 - a build measures what its code reaches (review-tracker 1.53.0)

- **Effect surface.** After every try, the build scans the changed production lines for file, network, clock, environment, process and database operations, and lists which dependencies changed. It knows modules and calls by name, so it misses an effect behind a helper that the change only calls. The reviewers and the wave gate see the list, and the report has it under `## Effect surface`. It reads JavaScript, TypeScript, Python, Go, PHP and Rust, and names the changed files it cannot read.
- **`Effects:` on a plan step.** Optional: `none`, or some of `fs, net, clock, env, process, db, deps`. A dependency or lockfile change that the step does not declare fails the try, unless you approve that file. Any other undeclared effect is a question that the reviewer has to answer with a reason. A step without the line is only measured. See [plan format](../../docs/plan-format.md#effects-optional).
- **Pull request reviews.** `/spec-pr-review` adds the effects and dependency changes of the pull request to its review.
- **The tests a change can reach.** `reachable-tests.mjs` follows the static imports of a repo and suggests the test files that a change can reach. When it detects a change that it cannot trace, it lists all the tests it finds and says why. It can miss tests that use computed imports, import through path aliases or rely on pytest fixtures. Lanes use it while they edit. Every merge still runs all of the build's checks.
- **Evidence goes stale with an imported file.** A passing check stops counting when a later merge changes a file that its step's files import, also through other files.
- **Whole-suite runs of five more runners are blocked in Claude lanes.** In a repo with more than 15 test files, `vitest`, `jest`, `pytest`, `phpunit` and `pest` need named test files or a test-name selector. `SPEC_RALPH_ALLOW_FULL_SUITE=1` allows a full run.
- **Fakes at the edges.** Planners, executors and reviewers are told to pass files, network and time into a module, so that unit tests use in-memory fakes. The health audit lists new tests that really sleep 50 ms or more or call a live host.
- **Open builds** get the measurement, the prompts and the import rule too. Their steps have no declared effects, so no effect check stops them. The import rule can make a passing check of a build with contracts out of date, and the build then waits for a new one before it can close as complete.
- **Start a new session after the update.** The skills need review-tracker 1.53.0.

## 0.53.0 - a build says when it did not converge, and a pull request then needs your decision (review-tracker 1.52.0)

- **Did not converge.** The report and the close result of a build that stopped at the wave cap or was aborted list what is still open. No pull request without your decision, which `record_ship_decision` stores with your words.
- **Questions for the owner.** A known issue about money, compliance or trust and safety carries an owner mark. You are asked about each one before a pull request.
- **Failure tables.** A plan that moves money or ownership lists, for each outbound call, what happens when the answer is lost, late or repeated, or after a switch. `contract-check.mjs` refuses a gap.
- **Fixes and production size.** Reviewers ask whether a fix removes the cause or quiets the check. A plan states the production size of each new query, loop and scheduled job.
- **Specs.** The Stakes say whether the work moves money or ownership and who owns that risk. A new `## Environment` section lists variables, grants, secrets and migration numbers.
- **Migration numbers.** `migration-check.mjs` compares a build's new migrations with the other long-lived branches before the final brief.
- **Fix rounds.** Review findings on your own pull request are fixed in rounds, each finding with a test that fails first.
- **Guards before the pull request.** After a complete build that moves money or ownership, `/spec-guard` is the recommended next step.
- **Records are kept.** A copy of each build's tracker file and report stays in the state folder, and `list_runs` shows it as `record_path`.
- **Open builds** keep their rules for the decision, the prompts and the final brief.
- **Start a new session after the update.** The skills need review-tracker 1.52.0.

## 0.52.0 - new rules for a build's tests, off by default (review-tracker 1.51.0)

- **Off by default.** `--test-lifecycle on` on `/spec-ralph` or `/spec-flow` turns the new rules on for one new build. Nothing changes for a build without it. Open builds keep the rules they were created with.
- **What the switch does today.** The report shows what tests and checks cost, under `## Tests and check time`. A step may extend an existing test. A reviewer's test is stored outside the commits, runs at every try of its task and at the merge that lands the fix, and at no later merge. `temporary-run.mjs` runs it again on any commit. An existing test can be named as the answer to a small wrong change that no check noticed.
- **Warning: with the switch on, a build can record a false pass until the next release.** A stored reviewer's test can pass at the merge although it fails on a fresh checkout. This happens when an earlier check rewrote a file that git ignores and the test reads it (KI-36). In a build of several repos it also happens when an earlier check changed another repo that the test reads (KI-32). Leave the switch off for a build whose result has to be relied on.
- **What works without the switch.** A plan can tag a check `[extends]` when its step adds cases to a test file that exists. A pass on the unchanged code is then no plan defect, and the check counts only when the step adds a case to that file, or adds or changes an assertion. See [plan format](../../docs/plan-format.md).
- **Start a new session after the update.** The skills need review-tracker 1.51.0. A session that was started before the update still runs the older tracker and has to be restarted.

## 0.51.1 - the health audit has a model of its own (review-tracker 1.50.1)

- **A `health` preset.** The lane that audits each wave ran on the attester's model. It now runs on its own preset, by default Codex with `gpt-6-luna` at `high`.
- **How to change it.** `/spec-settings`, or `set ralph-health <provider>[:<model>][@<effort>]`. `show` lists it as `RALPH health`. A later change of the attester does not move it.
- **Start a new session before you save one.** A tracker that was already running before the update refuses a settings file with this preset.

## 0.51.0 - a plan hold closes when only test or helper code is left (review-tracker 1.50.0)

- **Rule 5.** Under `--hold-policy always_back` and `auto_policy`, a plan deviation is now accepted on any iteration, the last included, when the review would otherwise close the task, every file that holds the deviation or a remaining defect is test or helper code, and nothing that the tracker measured speaks against the close. The task closes and a known issue is filed. The reviewer names the files on a new `DEFECT-FILES:` line. A missing or unclear list, or a product file, is answered as before. A helper is a script that a check runs its tests through.
- **`Product files:`.** A plan step can name scripts and folders that are the product, so they never count as helpers. A plan needs the line when the repo's own product is a program that runs tests and a check runs tests through it. See [plan format](../../docs/plan-format.md).
- **Open builds** under one of these two policies use the rule from their next review. `ask` and `ask_timeout` are unchanged.
- **Muse as a build executor.** Muse (`muse-spark-1.3`, `muse-ember-1.1`) can be selected as the `/spec-ralph` executor, with an attester from another vendor; the defaults are unchanged.

## 0.50.1 - the unchanged code runs once per check (review-tracker 1.49.1)

- **Must-fail twins share their first run.** Every twin started with its own run of the check on the unchanged code. Now the twins of one check in a try share the first such run that passes. In one build, 24 tries made 131 of these runs where 24 would have been enough. When a wrong answer makes a test fail, the check still runs once more on the unchanged code for that twin, and the wrong answer counts as rejected only when a failed test passes again.
- **What changes in the output.** Several rows can name the same `control_log`, and the reviewer's prompt says so. A first run that does not pass is not shared: the next twin makes its own.
- **Open builds.** This also holds for builds that were open before the update.

## 0.50.0 - less that asks for one more test (review-tracker 1.49.0)

- **A reviewer's test goes once its fix has landed.** It used to stay in the repo and run at every later merge. Now it stays only when it covers a pin that no other test covers, when a check of the build runs it, or when it is the only test that catches a recorded wrong change. `cycle-health.mjs collect` marks each one `GOES` or `STAYS` by that rule, without a model. The ones that go are in the list that you approve once per wave. `prune` also works without an audit, so this holds with `--health off`.
- **Findings about tests and wording open no work.** At a wave gate, a finding that a test is missing, weak or a duplicate, or that a text could read better, is `MINOR` and becomes a known issue. A gate defect, a test or check that was changed so that something passes falsely, a plan pin without any test, a check that is the only evidence for a criterion and would pass without it, wording that leads a user to a wrong result, and damage named in the plan's Stakes are rated as before. This is a rule for the reviewers and for `/spec-ralph`; the tracker does not enforce it.
- **One run credits every claim with the same command.** The container checks ran the same suite once per pin. Claims that the tracker checks together on one deployment now share one run when they name the same service, command and time limit. This also holds for a failed run, so one failure blocks every claim with that command. Each claim is still judged on its own expected line and gets its own receipt, with `reused_from` naming the one that ran.
- **A task without a check is asked for a test only when behaviour changes.** A refactoring, a rename, removed dead code, tooling, config, docs or text needs none: the lane writes `No test: <reason>` in its final message. `/spec-ralph` tells the reviewer of such a step with an `operator_note`, because a reviewer does not see the lane's message.
- **Open builds.** All four also hold for builds that were open before the update. The rule for test and wording findings needs a build with `monotonic_gate`, which every new build has.

## 0.49.0 - fewer tests, and a look at every cycle (review-tracker 1.48.0)

- **Test discipline for every lane.** Builds ended with more test code than code, because every test that a lane wrote stayed. The executor's prompt now says: commit only the tests the plan asks for and the fewest more that show the change works; write no test about another test and none that pins wording; keep a test that served one step outside the repo and delete it; run no mutation sweep of your own; no check or test run over 5 minutes; and end with how many tests were added and removed and how long the checks took.
- **A health audit after every wave.** One read-only lane looks at how the agents behaved: tests that outgrow the code, slow checks, temporary work that was committed, a lane's own sweep, hung runs, repeated tries, work outside the plan. It gives every added test a verdict: keep, merge into another test, or remove, with a reason and the evidence. It works from what the build recorded and runs no test. It never holds a wave.
- **The numbers come from a script.** `cycle-health.mjs collect` reads the tracker file, receipts, logs and git: test lines against code lines, check times and their growth, which tests caught which wrong change, files outside the step, leftover folders and processes. It is free.
- **Some tests never go.** A test named after a plan pin or an acceptance criterion, the last test that catches a must-fail twin or a small wrong change, and a reviewer's test that no other test covers. `cycle-health.mjs check` refuses such a row. It also lists the tests that the auditor keeps without naming what in the plan or a finding asks for them.
- **Pruning is one small task.** You approve the list once per wave. `cycle-health.mjs prune` turns it into the calls for the tracker, and the task runs in the next wave beside the other work.
- **What it costs.** One paid lane per wave that landed something. `--health off` on `/spec-ralph` leaves it out.
- **Open builds.** The prompt section and the audit also work for builds that were open before the update.

## 0.48.1 - a finished build can close as complete (review-tracker 1.47.1)

- **A structured check's receipt counts.** A check written as `{runner, files}` has no command of its own, so its verified merge receipt was never credited and its clause stayed `pending`. The receipt is now compared with the command that the tracker generates for the check.
- **The operator can settle a test flag by its name.** Accepting a task never settled its open test flags, and no call could. `resolve_task accepted` now returns them as `open_flags`, each with the reviewer's answer and words. `accept_test_flags {run_id, flags, reason}` settles the ones that the operator names, like `T-1/L-1/J-1`, also on a task that was done long ago. It takes away the hold and nothing else: each clause is then judged by its checks. The report lists every accepted flag with the operator's reason. The call is the operator's: a headless session cannot make it.
- **A later repair can clear an earlier flag.** When a later task changes a file with an open flag of a finished task, and its lane contains the flagged change, its reviewer is shown the flag and the original change, and answers with a line `EARLIER T-1/L-1/J-1: OK|PROBLEM`. An OK counts only before the ATTEST line that decides the verdict and outside code, images, links and titles. It clears the flag once its lane has landed in a merge, and not when the lane's branch landed only through a merge-conflict lane.
- **A push address that cannot work no longer pauses the build.** This is a local path such as `no-push` that led to no repository when the build started; the same holds for a fetch address. `create_impl_run` names it in `warnings` and the report under `## Addresses not watched`. It gives a hold again once a repository appears there. Every other unreadable address gives a hold as before.
- **Resolving one hold hides no other.** `resolve_remote_hold` with `verification_restored` stores the new reading of that one address. Before, it stored the readings of all of them, so a change at another address could go unnoticed.
- **Open builds.** The first three changes and the last one also hold for builds that were open before the update. The addresses are recorded when a build is created, so an open build still gets a hold for such an address.

## 0.48.0 - a reviewer's failing test has to show that its own body ran (review-tracker 1.47.0)

- **A failing run has to show the body.** A reviewer's failing test was also confirmed when a hook, a `setUp` or a fixture failed and the test's own body never started. Now a failing run of Node's test runner, Vitest, pytest or PHPUnit confirms a test only when it shows that the body ran. This holds in the container and on the host. Without that proof the test is not confirmed, and the reason is recorded. The finding still reaches the builder as text.
- **What shows it.** With Vitest, pytest and PHPUnit, a stack frame has to lie inside the body of the reviewer's own test. Node's failures are judged by Node's own report, as before.
- **A passing run is asked for less.** The container credits a pass when it counts at least one test that ran. On the host a pass is refused for a Jest run, for result lines that disagree, for a Vitest run whose report has a failed test of the file or no ordinary passed one (its hooks all passed and it is not marked `fails`), for output in which the runner says that it ran no test, and for a file that is not the test. A try on the host judges any other pass by its exit code, as before. So a pytest or PHPUnit run that only skipped the test can still be credited there, and so can a Node run with the dot reporter whose name filter matched nothing. The merge on the host also needs a count of at least one test that ran. This is a summary: the tracker's [README](review-tracker/README.md) ("Which runs count" and "What each runner has to show") has the full rule of each runner.
- **Vitest is judged by the tracker's own reporter.** The tracker adds it to a command that starts Vitest itself. A command such as `npm test` cannot take it. Such a run credits nothing when it is known to be Vitest: the command names it, the test file imports from `vitest`, or the output has Vitest's summary or JSON report. Otherwise it is judged by its exit code and output, as before. Name the runner in the test's command: `npx vitest run <file>` or `encore test <file>`.
- **Jest is not credited on the host either.** Workspace builds confirmed and credited Jest tests until now. A run counts as Jest when its command names Jest or its output has Jest's summary, its message that it found no tests, or its JSON report. An open build that holds a confirmed Jest test cannot pass it any more: retire the test with `disposition_repro`. The notes of 0.46.1 say when that call is accepted.
- **What is not confirmed because of this.** A PHPUnit test whose expected exception does not come, a Vitest test that runs into its time limit, a failing Vitest test whose file uses `onTestFinished`, `onTestFailed`, `.extend`, `aroundEach` or `aroundAll`, and a failing pytest test with `--tb=line` or `--tb=no`. Their output does not show that the body failed.
- **Result lines that disagree credit nothing.** pytest and PHPUnit end with a line of counts. When an output has several, also behind a prefix such as `web | ` or `[2/2] `, all have to state the same count of every outcome. Before, a line behind a prefix was not read.
- **Two different tests at one path block a hand-over.** `resolve_task` with `landed_by` or `superseded_by` is refused when the task that takes over would then hold two confirmed or not yet judged tests with the same path and different contents. `route_wave` refuses a bundle that would do the same. The message names both tests and `disposition_repro`, which retires one of them.
- **A confirmed test runs only as its own file.** On the host, the file at the test's path has to hold the reviewer's bytes, or those of an edit of the test that a try made. Otherwise the file is left alone, the command does not run for that test, and its row is refused with `<path> does not hold the test T-n/R-n`.
- **A script's own count is not a failed test.** A behavioral, regression or oracle check that exits 0 is refused when its output reports a failed test. A static assertion is not. A line like `osa.emails_run claimed=1 failures=1` no longer counts as such a report, and neither does a passing result line such as `ok   the sweep ran 26 failures`. `passed=200 failed=5`, `3 failures` and `web | 1 failed in 0.02s` still count.
- **Open builds follow these rules too.** They are not set when a build is created.

## 0.47.0 - small wrong changes that something must catch (review-tracker 1.46.0)

- **Small wrong changes in every new build.** When a step's checks and twins passed, the harness changes the code that the step added or changed, one small place at a time and in a copy: another comparison, arithmetic or logical operator, a flipped boolean, a dropped negation, a number moved by one. The step's tests must fail with each change. At most 20 are judged per iteration. Their order is always the same for the same code, but the time limit of 10 minutes can end the run at another place. A time limit or code that does not load is never a catch.
- **A change that no test notices sends the step back.** The next executor adds a test that fails with it, or claims with a reason that no input can tell the two apart. The attester has to confirm each claim, with a model of another family than the executor's. At most 20 percent of the judged changes may be claimed, and more than 2 changes that timed out twice (or more than 10 percent, when that is more) fail the iteration too.
- **What it costs.** Up to 10 minutes more for each iteration whose checks and twins pass, and no model call. `--mutation off` on `/spec-ralph` or `/spec-flow` turns it off for a build. It works for JavaScript, TypeScript, PHP, Python and TLA+ files and for checks whose runner reports its tests by name.
- **The report shows it.** `## Small wrong changes` has the numbers of each task, or why no change was made. Changes that were not run, for example because the 10 minutes were over, are counted there and fail nothing.
- **Small wrong changes of a guard's model.** `guard-mutate.mjs` does the same to a guard whose replay agrees. The logs of the real code, the rule, the witness or a broken configuration must catch each change, or an exact comparison must show that both models allow the same steps. It runs the repo's own code once, so it runs only after your Go.
- **`complete`, `open` or `not run`.** The guards section and the build's report show one of the three for each guard that is recorded from now on. It changes no pass, no failure and no Status.
- **One paid look at what stays open.** With `--review`, Codex gets all open changes of a result in one read-only call, only after your Go. A change is settled only with a copied line as evidence and a reason.
- **KI-14 and KI-20 are complete.** Their drivers log more of what the tracker refuses. KI-2 has a driver and was not changed yet.
- **Third-party rules.** The rules are adapted from githubnext/pdd-kit under the MIT licence; its text is in `mutation-rules.LICENSE` beside them.
- **Open builds keep their rules.** The setting is fixed when a build is created. A build that was open before the update makes no changes and closes as before.

## 0.46.1 - a hand-over no longer loses a reviewer's failing test (review-tracker 1.45.1)

- **A hand-over that would lose a test is refused.** `resolve_task` with `landed_by` or `superseded_by` moves a reviewer's failing tests to the task that takes over. It is now refused when a confirmed or not yet judged test that no merge will run would go to a task that is done, or to one whose lane is held for a plan decision. A workspace build also refuses it while that lane is running, interrupted or under review, and so does a single-repo build unless it judges reviewers' tests in the container and has `monotonic_gate`. The message names each test and what to do instead, and nothing is written. The older refusal for a must-fail twin stays: with `twins: true`, a task whose lane is under review cannot take over a twin that it did not owe before and that has no row on the reviewed head.
- **Rule 2 of `hold_policy: auto_policy` looks at the tests.** On the last iteration, a deviation that fails closed is no longer accepted while a confirmed or not yet judged test of the task has no pass on the lane's head. Rule 3 applies then: the task is returned, and the plan-hold known issue names the test.
- **The wave gate leaves such a task open.** When a finding is fixed but its task holds a test that no merge will run, the task stays `pending` or `returned` with a note, and `route_wave` can pick it. When the gate does close a finding's task that holds a confirmed test, `complete` is refused as unverified until a later merge has run that test.
- **An agreed review rule runs.** Every try of a task with a `review_rule` stopped at once with `unknown argument`. Now the rule's check has to fail once with the agreed line, before the executor of the first try with the rule starts. There is one exception: a lane that repairs a merge conflict skips this check while the conflict is not resolved or its setup fails. Later tries do not ask for the failure again while the recorded result that shows it is unchanged. Every try still needs exit 0 and the agreed passing line after the executor.
- **A single failing test counts with pytest and PHPUnit.** When the only test of a run failed, the container's judgment counted no test and never confirmed it. The failed test is counted now. An error, such as a file that does not load, is still not a failed test.
- **A reviewer's test that runs with Jest is not credited in the container.** When the build judges reviewers' tests in the container, such a test is never confirmed and never counted as passed, because Jest's output does not prove that the test's body ran.
- **An open build that holds a confirmed Jest test.** When the build judges reviewers' tests in the container, the test cannot pass there after the update. Retire it with `disposition_repro`, with the current `expected_revision` from `impl_status`, a `reason` and a `decision_ref`. Between waves the call is accepted when no lane of the task is `running`, `checking`, `attesting` or `interrupted`. It is also accepted, during a wave too, when the task has such a lane or a `held` one, and each of them is `checking`, `held`, or still `running` with a finished try whose usable result is not yet recorded. In that last case retire the test first, then call `record_lane_iteration`.
- **Workspace builds judge reviewers' tests on the host.** Jest is confirmed and credited there as before.
- **Open builds follow these rules too.** They are not set when a build is created.

## 0.46.0 — a guard's model is compared with the real code (review-tracker 1.45.0)

- **Replay.** `guard-replay.mjs` runs the real code of a commit through a guard's scenarios, logs each step, also the ones the code refused, and asks the pinned checker whether the guard's model allows each logged run. It ends with `agrees`, `disagrees` or `not established`. It runs the repo's own code, so it runs only after your Go. It compares the runs that the driver made and no others.
- **What `agrees` needs.** At least 100 different runs, every action of the model shown, and two controls: logs with a wrong value are rejected, and so is a run of the code with the guard removed. A guard needs a driver, a view and an edit for it, in `<slug>.conformance/<KI>/`; `property-checks.md` says how to write them.
- **A model that disagrees is not a pass.** `disagrees` takes back a pass that is shown, and the guard cannot be recorded as a pass until a later replay agrees. While a replay runs, and after one that was stopped or could not save its result, the next recording is blocked, and a pass that is shown stays: run the replay again.
- **After every replay, record the entry again and then run `guard-report.mjs`.** A replay that ends `agrees` or `not established` changes no shown text, so an old agreement would stay on show. `disagrees` takes back the guards section and the Status at once, but not the build's report. Do both also when the recording will be `blocked`.
- **Every guard says whether it was compared.** The guards section has a fourth evidence line, `model and code`, and each line in the build's report ends with the same information for the build's final commit. A guard without a driver is recorded as before and reads `model not compared with the code`.
- **Three guards of this repo have a driver.** KI-2, KI-14 and KI-20 of `monotonic-gate-convergence`. KI-69 of `guard-integrity` keeps its own harness, and its result shows on the same line.
- **A changed rule always needs approval.** This now holds for every guard, with or without `Coverage.json`, and after a failed first recording. Any edit of `Rules.tla` or of the description asks for one approval, also an edit of a comment. An edit of the model's other files does not ask, except a changed bound in `Normal.cfg`.
- **Past rule changes.** `guard-changes.mjs` lists recorded rule changes that had no approval. It writes nothing. It compares recorded attempts with each other and does not look at the files in the model folder. When the later attempt of a pair was approved with an earlier release, whose approval covers only the rules' own lines, and `Rules.tla` differs between the two attempts, the later one is listed once as `cannot be compared`. When neither attempt has a hash of a whole definition, that approval counts and nothing is listed.
- **Known defect, fixed in 0.46.1.** A reviewer's confirmed failing test could end up on a task that closed without running it. This happened when the task that held the test was closed with `landed_by` or `superseded_by` in favour of a task that was already done, or with `superseded_by` in favour of a task whose lane was held for a plan deviation that was then accepted. In both cases `open_risks` did not name the test. It also happened with `superseded_by` in favour of a task whose lane waited for its review on the last try, when `hold_policy: auto_policy` then accepted a deviation that failed closed; there `open_risks` named the test as a note. The guard of KI-14 covered none of them in this release.
- **The tracker did not change.** Open builds go on as they were.

## 0.45.0 — a check has to fail on a wrong answer (review-tracker 1.45.0)

- **A wrong answer under every pin.** A new plan has a line `Wrong answer: <text>` or `no twin: <reason>` under each pin, and `contract-check.mjs` refuses a plan without them (`twin_problems`). Plan reviewers judge whether the criterion's check would reject the wrong answer. A plan approved before this release still builds.
- **Must-fail twins.** For each wrong answer the lane hands over a small file of edits that make its finished code give that answer. The harness applies each one alone to a copy of the committed code, and the criterion's check must then fail in a test that passes without the edits. A test that accepts the wrong answer fails the iteration. The attester confirms each twin with a `TWIN` line, and a task is not closed by an attestation while one is `WRONG` or unanswered. This costs two or three more runs of the check per pin and iteration, plus one setup.
- **Which checks can have one.** Node tests, and Vitest, `encore test`, PHPUnit, Pest, `php artisan test` or pytest called directly. A script that starts another runner leaves its twins unchecked, and so does a check with several test files on Node 22 before 22.12. The pins of other checks need `no twin:`. These limits hold for a criterion that one step delivers. The pins of a criterion that several steps deliver may have a `Wrong answer:` whatever the check runs: no twin runs for them, and the gate asks for the test that would reject it.
- **A list of known false passes.** The attester and every gate lane get nine ways a check passes falsely, each with a command that finds it. `open_wave_gate` returns the text as `cheat_list` for the new `{{CHEAT_LIST}}` placeholder.
- **The report says how far its evidence goes.** Each section of "Evidence by class" has a label (`Tested`, `Trusted`, `Checked within bounds`, `Not applicable`, `Not established`), and `## Must-fail twins` shows how each pin's twin ended.
- **Guards cannot pass by checking less.** The runner refuses every configuration directive outside a short list, and `ASSUME`, `ASSUMPTION`, `AXIOM` and `TLCSet` in the model. A search that found no violation but stopped with states left is `NOT CHECKED`; one that found a violation is still `VIOLATED`. Changed constants need the operator's approval (`--approve-property`).
- **Guard results in the build report.** `guard-report.mjs` writes the recorded results into the closed build's report. A pass recorded before this release reads `not checked` there until it is recorded again.
- **Open builds keep their rules.** Twins and the list are set when a build is created. A build that was open before the update has neither.

## 0.44.0 — a fix to a plan is judged on the plan (review-tracker 1.44.0)

- **Fix verdicts from a plan line.** In a plan review with a deployment, FIXED, PARTIAL and NOT-FIXED on a finding with no pin were refused without a receipt that nobody could take, because the plan is never in the container. They now need a citation of the plan as it stands now (`plan:<line>`) and no receipt. A FIXED counts while the cited lines stand; an edit elsewhere in the plan is not noticed. The `attest` tool needs `snapshot` for such a verdict, and `record_result` rejects an answer about another plan revision. Wave gates and pull request reviews keep their receipt rules.
- **Adoption from a plan line.** A finding whose every report is marked `coverage: true` can be adopted on such a citation. A finding about how code behaves still needs a receipt or a pin.
- **The prompts ask for what is accepted.** For a landed fix with no pin, the attest prompt and `next_action` ask for plan lines and no longer for a receipt. For an open finding with the coverage mark, `next_action` names the plan line as a way to adopt it.
- **A second oracle heading is refused.** With two `## Reference oracles` headings one section was read and the other was ignored without a word. That is now a plan problem that quotes the headings: the preview lists it and `create_impl_run` refuses the plan.
- **Oracle declarations that are not read are refused.** A declaration under another heading, directly under an HTML tag line, or behind a comment after its list marker vanished, and the AC built with no oracle. Each one is now a plan problem that quotes the line as written. Text in a comment, in fenced code or in a table row stays ignored.
- **Test-edit flags across repos.** In a multi-repo build, a check of another repo's task was never held by an open flag, and a check of a task in the flag's repo was held wherever it ran. A check now counts by the repo it runs in, and a path through `$SPEC_RALPH_WS` or `../` leads to the repo it names. An absolute path into another repo is still not matched. Status is computed on read, so an open build made before this release can change too.

## 0.43.0 — a build says what a reviewer judged and what the operator accepted (review-tracker 1.43.0)

- **Unreadable oracle lines are refused.** A line in `## Reference oracles` that looks like a declaration but cannot be read (`- **AC-1**: ...`, a bullet with no colon) was dropped without a word, and the AC built with no oracle. The preview and `create_impl_run` now refuse it and quote the line.
- **Every delivering task counts.** A `verify: review` clause read as reviewed as soon as one of its tasks was attested FIXED. Now all of them count, and a task closed `on_base` or on filed notes keeps the clause `pending` until a new task re-judges it. Status is computed on read, so an open build made before this release can change too.
- **Accepted by the operator.** A clause with a step that the operator waived, or accepted without a FIXED attestation, has the new status `operator_accepted`. It does not block `complete`, it is never shown as reviewer judgment, and the report lists it with the operator's words in its own group. A re-judge lane that changed nothing and was accepted by the operator now reads this way too.
- **Flagged test files behind quotes, `cd` and later commands.** An open test-edit flag was missed when the check quoted the path, ran it after `cd`, or named it in a later command. All of these now hold the clause. A file named with a test selector (`file::test`, `file:12`) counts too. A glob, a directory or a package script is still not matched, and some rare shell forms are still missed.
- **PARTIAL and NOT-FIXED on a finding bound to a plan pin.** Both were refused without a receipt that nobody could take, because the plan is never in the container. They now need a citation of a plan line (`plan:<line>`) and no receipt.
- **The attest prompt says so.** For a finding bound to a plan pin, the prompt names the pin and asks for plan lines. The receipt rule is limited to the other findings.
- **Large experiment exports.** `experiment.mjs export` stopped with `Invalid string length` on a large archive. It now writes in pieces and leaves the revision histories out, with their count in `histories_omitted`; `--histories` writes everything.

## 0.42.1 — `failed=0` after another count is not a failure (review-tracker 1.42.1)

- **False failure in labelled counts.** A check that exited 0 and printed `passed=205 failed=0` was blocked with "runner reported a test failure", because the pattern read "205 failed". A number that belongs to the label before it no longer counts when the failure label is followed by 0. `passed=200 failed=5` is still reported, and so are ordinary summaries such as `2 failed, 3 passed`.

## 0.42.0 — replace an out-of-date finding check before retrying a failed merge (review-tracker 1.42.0)

- **Base-commit deployments.** `start_deployment` on an implementation run now accepts `base_sha`, and optionally `task_id` to include the base of any wave that task's lane ran in. It checks out only accepted base commits (never an arbitrary commit) in a detached worktree under the run's `base-worktrees/` directory, leaves integration and lane worktrees untouched, refuses `lane_id` together with `base_sha` or `task_id`, supports multi-repo runs, and keeps the approved environment, secret-file exclusion, and source fingerprint rules. `stop_deployment` and `close_impl_run` remove the detached worktree.
- **Replacing a finding check after a failed merge.** Before the wave gate opens, `replace_finding_check` now accepts a verified fixed receipt on the current merged head when the wave's merge is recorded with failing checks and the finding's own non-deferred check failed in that merge. It updates the matching merge check and clears the deterministic failure marker so `retry_wave_verification` runs the new check (subject to the wave's retry budget). Every existing rule still applies: verified receipts, matching procedure (`claim`, `service`, `argv`), different expected lines, same approved environment, and the decision fields.

## 0.41.0 — another model for the hardest build work (review-tracker 1.41.0)

- **What it does.** `/spec-settings` saves a second executor model for work that routing puts in the high tier (`set ralph-executor-high claude-opus-5-6@high`). Every other pass keeps the executor's own model. A task that turns out harder moves up on its next pass.
- **Only the executor.** Attesters, gate reviewers and visual lanes keep their models. The model must be of the executor's provider, so the attester is always another vendor.
- **Needs routing live.** Routing is what rates the work. With routing off or shadow, or when a rating fails, the executor's own model runs, and the run says the setting is not used.
- **Off by default.** An older plugin copy refuses a settings file that holds it, so update every copy first.

## 0.40.0 — a plan deviation no longer has to stop a build (review-tracker 1.40.0)

- **`ask_timeout`.** `--hold-policy ask_timeout` asks you about a plan deviation and sends the task back to the plan when you do not answer in 15 seconds (`ask_timeout:<seconds>` for 5 to 3600). The question is printed as text instead of a form, because a form waits until someone answers it. The answer is recorded as the policy's, never as your words.
- **`always_back`.** `--hold-policy always_back` never asks: every deviation goes back to the plan, and a task that still deviates on its last iteration is returned and filed as a known issue. Unlike `auto_policy`, it never accepted a deviation; since 0.51.0, rule 5 accepts one when the task would close without the deviation, the reviewer's `DEFECT-FILES:` line is a usable file list, every file on it is test or helper code, and nothing the tracker measured speaks against the close (see 0.51.0 above).
- **Settings.** `/spec-settings` saves either for new builds (`set hold-policy ask_timeout:30`); `set_hold_policy` changes a running build. The default stays `ask`. An older plugin copy refuses a settings file that holds the new values, so update every copy first.
- **Unattended builds.** The dispatcher waits the same time and goes on instead of pausing.
- **Not covered.** Other questions a build asks (a check replacement, a split, a contract change) still wait for you.

## 0.39.0 — opt-in host mounts in the environment recipe (review-tracker 1.39.0)

- **`host_mounts`.** `.spec-ralph/environment.json` can bind a host directory or file (`binds`) or one of its `secret_files` (`secrets`) read-only into a named service. Without the key nothing changes. The mounts reach every deployment of the recipe, lanes included.
- **Approval.** The approval records where each path resolved; a source that resolves elsewhere needs a new approval. `check-environment.mjs --approve` also needs `--allow-host-mounts`. The hash covers the declaration, not the mounted contents.
- **Redaction.** A mounted secret file is masked as a whole and by each JSON string value of 8 or more characters. This is best-effort.
- **Import.** `import-environment.mjs` does not import a recipe with `host_mounts`.

## 0.38.1 — Opus 5.6 and Sonnet 5.6 defaults, Gemini Helium (review-tracker 1.38.1)

- **Claude defaults.** `server/models.json` now uses `claude-sonnet-5-6` for the build executor, the Claude gate lane, and the Claude defaults of the visual, PR-review and deep-dive stages, and `claude-opus-5-6` for the executor advisor and the unattended decider. Effort settings are unchanged. The Sonnet 5.6 guidance text is copied from Sonnet 5.5 and has not been calibrated on 5.6.
- **Gemini Helium.** `gemini-helium` (low, medium, high, xhigh) can be picked as an `agy` model. The Gemini defaults stay on Neon and Carbon.
- **Runs pinned to 5.5.** The 5.5 models keep their routing entries, and Sonnet 5.5 keeps its guidance text.
- **Saved menus.** A `routing_menu` in your own `settings.json` replaces the shipped one. Add the new model ids to its `models`, or they route on that menu's provider tiers.

## 0.38.0 — the KI-69 recorder is replayed against its model (review-tracker 1.38.0)

- **Conformance (E4, KI-69).** `spec-guard/scripts/conformance/gen-traces.mjs` generates traces of the guard-integrity model with the pinned TLC, on the host. `spec-guard/scripts/conformance/run.mjs` replays them against the real `guard-record.mjs` step by step, runs six recorder mutants and the broken-configuration control, and writes `conformance.json` and `Conformance.md` to `.claude/specs/guard-integrity.conformance/KI-69/`. Replay needs only Node. The verdict is `conformance tested: <N> traces, <E>/1332 transitions, 0 discrepancies at <sha12>` or `conformance not established: <cause>`.
- **No new evidence class.** The guards section's implementation verifier line still reads `unavailable (no implementation verifier configured)`.
- **No dependency change.** The `package.json` and `package-lock.json` files are unchanged.

## 0.37.0 — read-only Codex lanes can read the network (review-tracker 1.37.0)

- **Codex permission profile for read-only lanes.** Review, verify, attest and other `task --read-only` Codex lanes run under a permission profile (`spec-lane-read`: the whole filesystem read-only, network on) instead of `sandbox_mode="read-only"`, which also blocked network and sockets. A lane can now use gh, Jira, Slack, Sentry, ssh and the OrbStack Docker socket to take runtime receipts, and still cannot write a file. Executor lanes keep `workspace-write` (or full access with `--full-access`).
- **Fallback to full access.** The companion checks the profile once per process with `codex sandbox ... -- true`. If this Codex rejects it, the lane runs with full access and says so in one stderr line.
- **Write-nothing rule in every companion.** Codex, Claude, Muse, Grok and Antigravity read-only prompts carry one shared rule: read anything, write nothing (no file writes, no HTTP POST/PUT/PATCH/DELETE, no docker run/rm/exec/volume/build, no messages, no remote-changing ssh, no MCP write tools). Network writes are held back by this rule only, not by the sandbox.

## 0.36.1 — gate lanes stop tagging diff_scope in unscoped cycles; tracker hints (review-tracker 1.36.1)

- **`diff_scope` only where a cycle is scoped.** The lane contract asks for `diff_scope` only when the prompt has a "Scope of this cycle" section (the plan-diff discover cycle and the fix-only gate verify cycle). Gate lanes had tagged every finding because every gate prompt shows the wave's diff, and the orchestrator then passed `ledger_add scope`, which an unscoped cycle refuses. `spec-ralph` and `spec-ralplan` say when `scope` is allowed. The `ledger_add` guard is unchanged.
- **Tool reload after a compaction.** `spec-ralph`, `spec-ralplan` and `spec-pr-review` say to re-run their `ToolSearch select:` call after a compaction, before the next tracker call.
- **Argument fixes.** The `run_claim_check` refusal hint names `deployment_id`; `route_wave` accepts a bare task id as `{task_id}`; `reconcile_review` says there is no `"mapped"` disposition.

## 0.31.0 — Gate findings prove their trigger can happen (review-tracker 1.31.0)

- **One opt-in flag per run.** `create_run` and `create_impl_run` take `reachability_rules: true`, store it on the run and echo it in their result; a build's wave-gate review run copies it from the build. It is fixed at creation: a resume never changes it, and a run created without it (every run opened before 1.31.0 included) keeps today's behaviour. `/spec-ralplan` and `/spec-ralph` pass it on every new run and stop before any lane when a fresh run's result does not echo it.
- **No must-fix on a static receipt.** On a flagged run, `adjudicate ADOPTED` of a CRITICAL/MAJOR behaviour finding is refused when its new receipt only inspects code (every command is inspect-only, such as `grep`, `sed` or `cat`, read from the receipt's own argv, never its `level`). Adopt it on a test run or on a call to the entry point as the stated caller, or rate it EDGE. Gate defects, findings marked `coverage: true`, pin bindings, re-adoptions on an existing receipt and operator rulings are untouched.
- **Lower ratings are kept and answered.** On a flagged run a lane that rates a CRITICAL/MAJOR defect MINOR/NOTE (or EDGE) no longer corroborates it: consensus lists it under `lower_rated_by`, `gate_status` and `reconcile_review` return `rating_disagreements`, and adopting such a defect needs a `note` that answers the lower-rated lanes.
- **Reachability on EXPECTED findings.** On a flagged run every EXPECTED behaviour finding is handed in with `reachability` (`entry_point`, `callers`, and `preconditions` each citing `path:line` or `plan:line`); lane `submit_review` and the `SPEC_FLOW_REVIEW` line both refuse one without it, and every served review skeleton states the rule. Unflagged skeletons are unchanged.
- **Gate tasks keep their AC.** On a flagged build a gate-finding task takes the ACs its CRITICAL/MAJOR requirement claims name (`"AC-7 / P-7.2"` gives `AC-7`), so its attester is held to the CITES contract and an uncited REPRO block is filed as a note.
- **Playwright proof batching.** `runtime-proof-batch.mjs` batches digest-verified `claim e2e <P-n.m>` pin checks and `claim cmd` Playwright file chains into separate JSON-reported Playwright runs with strict per-test verification (`status === "expected"`, `expectedStatus === "passed"`, single passed result), zero-exit batch credit, fail-fast on unexpected files or prebuild failure, and recursive bisection on test failures.

## 0.30.0 — Antigravity CLI (`agy`) support (review-tracker 1.30.0)

- **Native `agy` plugin packaging.** Added `.antigravity-plugin/plugin.json`, `mcp_config.json` (registering `tracker` and `orbstack` with `${PLUGIN_ROOT}`), and `rules/AGENTS.md` so `plugins/spec-workflow` installs and runs directly in Antigravity CLI (`agy plugin install ./plugins/spec-workflow`) alongside Claude Code.
- **Full `agy` companion and routing support.** Added `companions/agy/0.1.0/scripts/agy-companion.mjs` (`stream-json` transport, `SPEC_FLOW_TELEMETRY`, macOS `sandbox-exec` read-only enforcement, `spec-lane` MCP registration, worktree QA MCP staging, and Rex support) and wired `agy` into `review-tracker` as a reviewer, build executor, attester, and dynamic routing vendor (`AGY_COMPANION_MODEL`, `routing-menu.json`, `spec-settings.mjs`).

## Unreleased — a plan records the status of every service it builds on

- **Research, then ask.** Before a plan step, pin or check depends on a service or integration, `/spec-ralplan` researches its status read-only (code and configuration, production, meeting notes and chat, tickets, pull requests in this repo and the organization's others, including work in flight that would make a step redundant) and asks the operator with the findings in the question: in service, retired with the calls kept, retired with the calls removed, or not sure. No paid lane runs before every such service has an answer.
- **Not sure.** The skill offers to message the people who would know. Each message is drafted for the operator and goes only after approval. Until an answer comes the row reads `not known`, which blocks only a step that would differ between the two states.
- **The operator decides.** The operator's answer is recorded in their words, with the date, in the plan's new `## Service status` section, and it stands against the research. A retired service never drops an acceptance criterion.
- **Plan review.** The verify lens has a fifth item: a step that depends on a service with no row or no operator answer is a must-fix, and a finding that only disputes a recorded answer is a NOTE. A plan drafted before this change has no `## Service status` section, so its next review cycle reports that until the section is added.
- **Docs.** `docs/plan-format.md` ("Service status") has the format. `/spec-flow` names the step in the stage 2 brief and carries `not known` rows into the build brief.

## Unreleased — a Verification command has a lifecycle from preflight to completion

- **Preflight probing is the default.** `preflight_impl_run` runs the `runtime.checks` entry of every `## Verification` command in a deployment of the base and gives each one a disposition: `ready` (it passed, or it has no check and a manual procedure or operator reason covers it), `baseline-captured` (it fails on the base with recognized failures; those are stored as its baseline), `deferred` (it names a script a step declares in `Files:` and creates, or carries an `after step N` suffix, and waits for that step) or `blocked` (it cannot run at the base, fails with no recognized failure, needs git, has no check and nothing covering it, or names a missing path no step produces). Only `blocked` fails the preflight. Skipping the probe takes `preflight_verification: false` with `preflight_bypass_reason` in the operator's words; spec-ralph never proposes one and never passes one on an unattended run. The policy is bound to the pass record and shown in `impl_status` and the report (`Preflight verification: qualified` or `bypassed: <reason>`).
- **One comparator on the host and in the container.** A command that is red on the base is judged by delta at every merge on both paths, through the same `judgeDelta`: only new failure signatures count. Delta credit is refused, with the reason named, when a baseline was edited, a signature list was capped or cut, or the comparator or toolchain changed. Changed lockfiles and manifests are source, never a reason to refuse; receipts list them as `dependency_changes`.
- **Deferred checks.** A Verification bullet that names a missing path one step declares in `Files:` (producer inference: the program path, or an operand only when `Files:` declares it) or that names `after step N[, step M]` joins the merge that lands its last producer and is judged absolutely from then on. `complete` needs every bullet verified or waived by an operator reason; the old `skipped_verification` list is no longer produced for new runs.
- **Changed files without git.** Every place a Verification command runs sets `SPEC_RALPH_CHANGED_FILES` to the paths the checked revision changed; a container check that needs git history is `blocked` with a named reason instead of a generic exit code.
- **Docs.** `docs/plan-format.md` ("Verification") documents producer inference, the suffix, absolute deferred checks, `SPEC_RALPH_CHANGED_FILES` and the case of a check waiting on a service a later step adds (it needs a manual check or an operator reason). The review-tracker README lists the new receipt fields and the baseline threat model.

## 0.29.0 — a fix accepted on the operator's ruling; each lane on its own copy of the push hook (tracker 1.29.0)

- **`accept_fix`.** A fix that landed and was verified in an earlier cycle and is then carried into the current gate has no finding-check receipt for the gated head, so a runtime build could never attest it FIXED and the gate held for good. `accept_fix {run_id, finding_id, operator_decision}` records the operator's ruling, quoted, in place of the attestation: the finding reads as resolved, its claim as `user_decision`, and `gate_status` lists it under `operator_accepted_fixes`. It is refused for a finding that is not ADOPTED, has no landed fix, or was reported again after its fix. spec-ralph calls it only with the operator's words.
- **Each lane runs on its own copy of the push-blocking hook.** Every lane's `core.hooksPath` named the one tracked `hooks/no-push` directory, so a lane that rewrote or removed the directory it was given (a hooks-managing test suite run inside a lane did this on 2026-12-03) removed the push block for every lane on the machine. `lane-iter.mjs` now copies the hook into the lane's `<out-dir>/hooks` and points the lane there, and refuses to start a lane whose hooks directory has no readable `pre-push`.

## 0.25.0 — Local workflow reliability changes (tracker 1.28.0)

- Count fresh test execution for ordinary acceptance and surface masked runner failures.
- Allow exact, agreed lane evidence and require gate triage of separate discoveries. Record protected path approvals, reproduction retirements, finding check replacements and deferred known-issue links.
- Configure verification timeouts and exercise mapped container commands at preflight. Reuse deterministic unit output across claims during one deployment.
- Bind structured final manual proof to the accepted merge and artifact. Record resume notes at wave boundaries.

## 0.23.0 — `/spec-environment` creates environment recipes (tracker 1.26.0)

- **New command `/spec-environment <repo> | --workspace <root> [--plan <plan>] [--revise]`.** It surveys the repo, drafts an inline Compose recipe, shows it in full, writes `.spec-ralph/environment.json` on the operator's answer, then checks it, runs it once (setup commands and tools on the host, one deployment) and approves it after a full pass of that exact hash. A failed round is repaired and repeated; it stops and asks only after five failed rounds, when a fix would drop a service, tool or setup command or add a secret file, or when the repo's code cannot be built from the snapshot.
- **`review-tracker/bin/check-environment.mjs`.** The static check runs the file rules and the deploy-time rules (`docker compose config` on a snapshot of HEAD) and starts nothing; `--trial` runs the preflight on a recipe that has no approval yet; `--trial --approve` records the approval after a full pass. It adds no MCP tool and no tracker version.
- **Approval change.** An approval is recorded by the operator's terminal command or by `check-environment.mjs --trial --approve`. A build never approves a recipe, and spec-ralph still refuses to derive, write or edit one to make a build pass.
- spec-flow offers `/spec-environment` at the stage-3 precondition when a repo has no approved recipe.

## 0.22.0 — a build proves its work locally (tracker 1.26.0)

The release has six parts. Builds created by 1.26.0 follow them; a run opened before 1.26.0 resumes under its old rules, with no recipe, no proof gate and the property-pin rules, so an upgrade never changes a build in flight.

- **Local proof gate.** A build needs `runtime` and every acceptance criterion, pin, Verification command and plan step with no criterion needs a deployment receipt from the approved environment, a manual procedure, or an `unprovable` reason the operator gave at creation. `complete` is refused while a claim has no receipt, and the report opens with a `## Proof` table naming each receipt and the revision it ran on.
- **Environment recipe and its approval command.** One file per repo, `.spec-ralph/environment.json` (an inline Compose model, setup commands, services, tools, secret files). `/spec-environment` writes it, runs it once and approves it after a full pass; a hand-written recipe is approved by the operator with `node review-tracker/bin/approve-environment.mjs <repo>` in a terminal. The tracker has no tool that records an approval, and creation is refused until the recipe is approved and a preflight passed. Secret files are copied into the worktrees and never into a snapshot.
- **`Builds on:`.** A plan step names the paths it relies on; each must be in the base commit's tree or declared by a step it depends on. A step with no line gets a warning.
- **`spec-guard`.** A fourth stage after a build closed `complete`: it states a chosen known issue as a rule with bounds and a broken configuration, runs the model checker through a recording script, and writes the result to the guards file and the entry's status. Property pins move there; a new build refuses a plan with one.
- **Plan-review cap rule.** In a diff-scoped review's last allowed cycle, a must-fix that is new in that cycle and was fixed and attested by another lane no longer holds the gate; it is listed as `not_blind_reviewed` for the approval record. A run whose cap is 1 stays held.
- **Remote-ref scope.** A changed remote holds a wave only when the change touches the run (see KNOWN-ISSUES); a teammate's push from another clone is reported and holds nothing.

Also: a reproduction handed to a task follows it when `resolve_task` closes the task, and its merge row passes only when a test ran. When a reproduction's command is already a merge check, that row becomes the strict one, and a `node --test` run whose only TAP entries are files counts zero tests whatever the row's kind. Repo aliases keep underscores, the plan preview exits with one line outside a git repository, and tool descriptions no longer mention `red_first`.

**Legacy test rules (PD-1).** About 55 suites build runs with no recipe. They run under old rules through a setter only test code calls (`setLegacyRules`); the installed server never calls it, and such a run says `legacy rules (test harness)` in its state, `impl_status` and report.

**Migration rule.** A run opened before 1.26.0 resumes under the rules it was created with; only new builds need a recipe and a proof. Every skill now requires tracker 1.26.0.

## 0.21.0 — property pins (tracker 1.25.0)

- A pin may state a rule that a model checker decides: `- P-3.1 [property: model] <rule>` with a `Covers:` line, and a `## Property files` section that binds the files defining success (the rule, the bounds, the broken configuration and the runner) by sha256. `skills/spec-ralplan/scripts/tlc-check.sh` runs TLC and prints `P-3.1: holds` only when the rule holds, the witness (for example a timeout, a retry, then the late response) is reached, and the broken configuration, which differs only in the guard, violates the named rule. Otherwise it prints `VIOLATED` with the path or `NOT CHECKED` with the reason. It needs Java, locally or in a pinned container. Only the `model` kind exists. Method and a worked example: `skills/spec-ralplan/property-checks.md`.
- The build binds and credits per pin. Preflight takes a listed file from the repo only when it is committed at HEAD, otherwise from `.claude/specs/<slug>.model/` (a regular file, not a symlink), and refuses a listed file with no source and a bound file whose digest differs. The first iteration of each lane of the delivering task gets the files from there. A check whose AC has property pins hashes the bound files first: a missing, changed or symlinked file makes the row not accepted, names the file and pauses the run until the operator restores the files or revises the plan. The gate credits a pin on the gated head only when its check passed, its files matched, every task that delivers the AC has landed and the log says `P-3.1: holds`; the first gate that credits a pin always reviews it, and after that a credited pin whose model and covered files the wave did not touch gets no review. A property pin needs a `runtime.checks` entry expecting `P-3.1: holds` in a Compose service with a JRE, or a manual check.
- Skills: `/spec-interview` writes a "Never acceptable" promise over retries or event order as a promise AC, asks what must remain possible and offers a property pin; `/spec-ralplan` drafts and runs the model before `create_run`, adds the seam AC and records the digests; `/spec-ralph` asks the operator when the tracker pauses the run on a bound-file conflict or a step needs a bound file changed (an unattended run stays paused); `/spec-flow` briefs each property pin with its bounds. `docs/plan-format.md` now documents `## Stakes`, property pins and `## Property files`.

## 0.20.0 — review artifacts and build preflight (tracker 1.24.0)

- Plan review records cycle syntheses by run ID. Review launch commands carry the confirmed lane model and effort. Verify prompts receive the tracker’s current fix ledger.
- Build preflight reports invalid OrbStack checks, missing receipt procedures, and leftover worktrees before run creation. Plans with recorded research bases also check them against the proposed build commits.

## 0.19.0 — a fixed finding can be shown fixed (tracker 1.23.0)

- On a spec-ralph gate run, a FIXED attestation may cite the build's verified finding-check receipt for the finding (`runtime_evidence[F-NNN]`, recorded by the wave merge of the task that carries its `finding_checks` command) on the gated head, instead of replaying an adoption command that prints only while the defect exists. A cited id that does not qualify says why.
- `adjudicate rebaseline: true` (runtime runs, forced re-adoption of an ADOPTED finding) replaces the receipt a FIXED attestation must replay with a new verified receipt. Without it, a re-adoption citing a different receipt is refused instead of drifting silently.
- `run_claim_check` returns `warnings` on a finding receipt whose command only echoes its line behind `&&`. spec-ralplan, spec-ralph and spec-pr-review now write adoption checks that print the observed state in both outcomes; acceptance, pin and finding checks stay pass-only.

## 0.18.0 — lanes hand in through a tool, integrations allowlist, validated arguments (tracker 1.22.0)

- Every tool call is checked against the tool's published JSON Schema (Ajv). A wrong type, a missing field or a value outside an enum comes back as an error naming each path, so the caller can correct it.
- Review lanes hand in their findings by calling `submit_review` (MCP server `spec-lane`, `review-tracker.mjs --lane`) instead of printing a `SPEC_FLOW_REVIEW` line. The tool checks the review and the lane's stance (realism on every finding, EDGE only as MINOR/NOTE unless a stake, at most 5 attacks each with an experiment, IN-DIFF/OUTSIDE-DIFF in a diff cycle), refuses what is wrong so the lane fixes it in the same turn, and returns the exact last line. `record_result` reads the submission (`review_source: "submit_review"`) and falls back to the printed line when there is none.
- `create_run` takes `lane_mcp_servers`, the integrations review lanes may read from: per server `deny_tools` and `roles`. Claude lanes get only those servers (`--strict-mcp-config`), Codex lanes get them as `mcp_servers` overrides with your other Codex servers switched off, and Grok and Muse lanes get `spec-lane` registered once in your user config (they keep the integrations you configured for them). Prompt skeletons gain a "Tools and reach" section: read what settles a claim, treat fetched text as material, cite it, never write; discover lanes stay blind to earlier reviews.
- One shared companion module (`companions/_shared/companion-core.mjs`): the review target with base-ref validation, per-repo session state, and the supervised child. Grok and Muse lanes now refuse a missing `--base`, stop their whole process group on timeout, idle or cancel, exit 124 on timeout (was 1), write `SPEC_RALPH_CHILD_PIDFILE`, and keep `--resume-last` per repo (was one global session).
- Fixes: brace and bracket globs in protected and test paths now match (picomatch); `saveRun` writes under a per-tracker lock; companions decode output as UTF-8; git paths are read NUL-separated; Grok and Muse live lanes no longer come back empty (their turn-end files moved out of the sandboxed repo).

## 0.16.0 — evidence rules for PR review (tracker 1.20.0)

- `run_claim_check` takes an optional `level` (`sql`, `unit` or `app`), stored on the receipt. `/spec-pr-review` limits its wording by it: "reproduced" and user-facing effects only from an `app` receipt.
- On a pr-stage runtime run, a codex CONFIRM or REFUTE that cites no receipt is stored with grade `read`. It never counts as evidenced corroboration and cannot adopt or reject a finding. A cited receipt id must still validate.
- The `pr` lane rules now require every SQL statement the PR adds to be checked against the checked-in schema, and say a test against a fake database is not evidence.
- `/spec-pr-review` gains: a `pr-sql` sweep with a `Schema:` line in the brief, a prior-replies step before scoping, an `evidence.md` table, a codex draft check before queueing, and a rule that production reads use the named read-only account with the queries listed in the brief.

## 0.15.1 — live Claude lanes skip permissions and report usage

- A live Claude lane in Rex starts with `--dangerously-skip-permissions`, as `clauth start` does by hand, so it never waits on an approval prompt. Read-only lanes keep Edit, Write and NotebookEdit denied, but plan mode is off for them (see KNOWN-ISSUES). `SPEC_LANE_CLAUDE_FLAGS=""` turns it off.
- The lane no longer inherits the launching Claude Code session's markers (`CLAUDE_CODE_CHILD_SESSION` and the rest), so it saves its transcript, can be resumed, and reports usage (`SPEC_FLOW_TELEMETRY`).

## 0.15.0 — lanes as live Rex sessions (tracker 1.19.0)

- Inside a Rex terminal, every Claude, Codex, Grok and Muse lane (review, cross-examination, proposal, gate, PR review, build executor, attester) runs as the real interactive CLI session in a Rex block, so you can watch it work, scroll it, and ask it follow-ups after it answers. Under a clauth profile the Claude sessions start with `clauth start <profile>` (`iwc`, `personal`, …), as you would start them by hand. Each run gets one tab (`review <name>`, `build <slug> w<n>`, `gate <slug> w<n>`) with its lanes tiled. A retry or the next cycle replaces the lane's pane. `close_run` / `close_impl_run` close the tabs (`REVIEW_TRACKER_REX_KEEP=1` keeps them).
- Nothing else changes. The tracker hands out the same commands with a `SPEC_LANE_META=…` prefix. The companion prints the lane's answer and exits with the same code as before, so the orchestrator launches, waits and records as it always has. Results, `status` and `impl_status` carry the block as `rex` (`session_id`, `window_id`, `block_id`, `cli_session_id`).
- Outside Rex, or with `REVIEW_TRACKER_REX=0`, a stale `REX_SESSION` or no `rex` on PATH, lanes run headless exactly as in 0.14.0: same commands, no extra files. Limits are listed in [KNOWN-ISSUES](review-tracker/KNOWN-ISSUES.md#lanes-as-rex-sessions-tracker-1190).

## 0.14.0 — PR review (tracker 1.18.0)

- `/spec-pr-review` reviews a pull request someone else wrote, with no in-session lanes: every finding comes from a tracker lane (`skeleton_stage: "pr"`). Three Claude discover lanes each take one area of the diff (Sonnet by default), and a Codex verify lane checks each claim the PR description makes, reports behaviour changes it does not list, and cross-examines every finding. Each must-fix is reproduced on an OrbStack deployment of the PR head (`runtime_repo` = a worktree at the head SHA), with receipts. Inline anchors are checked against the diff before the review is queued with `headSha` in the draft queue. Run directory: `<root>/.spec-ralph/reviews/pr-<repo>-<N>/`.
- The tracker's new `pr` skeleton stage gives PR inputs (`{{PR_REF}}`, `{{PR_BRIEF_PATH}}`, `{{SNAPSHOT}}`, `{{DIFF_CMD}}`) and PR rules. Every finding is tagged `[IN-DIFF]`/`[OUTSIDE-DIFF]` and `[NEW-IN-PR]`/`[PRE-EXISTING]`, each must-fix says how to show it on a running copy, and the PR content is treated as data. `test/test-pr-stage.sh` covers it.

## 0.13.0 — escalated rejections and the alternatives rule (tracker 1.17.0)

- A review finding that no deployment check can settle (wording, design, scope) can be rejected on the user's ruling. Pass it as `user_decision` on `adjudicate` (`ADJUDICATED-INVALID`) or on a `rejected` resolution of `reconcile_review`. It replaces the contradicted receipt for that rejection only. The orchestrator never writes one itself. `gate_status` and `close_run` list these under `escalated_rejections`, and the plan's Review record carries them. See [local deployment evidence](review-tracker/README.md#local-deployment-evidence).
- Red-first compatibility is gone. The tracker no longer refuses `red_first`, no longer blocks runs an older tracker created with it, and no longer warns about a `## Test runner` section (both are ignored). Close any such run before upgrading.
- `/spec-interview` cannot lock the approach until at least two materially different options were weighed, one of them the smallest version or no change. Each rejected option records a concrete trade-off. The spec gains an `## Alternatives considered` table.

## 0.12.0 — local deployment evidence (tracker 1.16.0)

- The bundled OrbStack MCP starts disposable Compose deployments from review, lane, and merged-workspace snapshots. It records the assertion, outcome, source identity, and image identity for each check.
- Plan review requires deployment evidence to settle behavioral findings. Proposed behavior can be bound to a plan pin and verified during the build. Build acceptance requires fresh receipts for the applicable claims on the latest merged snapshot.
- Compose recipes can come from the project or be supplied inline. Projects without Compose use a recipe derived from their development tooling. See [local deployment evidence](review-tracker/README.md#local-deployment-evidence).

## 0.11.2 — review fixes on PR #11 (tracker 1.15.0)

- The dispatcher reads the run again before it starts a decider session and before it launches what a session assigned: a pause, a revoked `unattended` or a close made meanwhile means no session and no launch (`launch_skipped` in `dispatch.log`).
- A named test file is looked up only in the directory the command runs in (`cd`, `--prefix`, `-C`), or under a directory named like the workspace selector (`--filter`, `-w`, `nx run`). A same-named file in a sibling package no longer counts as present. A selector that names no directory (a scoped package name) still finds the file anywhere.
- Check commands are split with quotes respected, so `"tests/my feature.test.mjs"` is one path.
- A check that ran no test (a missing named test file) is listed in `record_lane_iteration`'s `failing` with its reason and `missing_tests`, and `all_passed` is false.
- Study analysis compares `red_first` again when an older protocol froze it, so a historical departure is still reported.

## 0.11.1 — instructions for the session that drives a build (tracker 1.15.0, unchanged)

Skill text only. spec-ralph has a new section 1a, "Driving the run from a live session": check for a live dispatcher before changing a run, do not end the turn while a worker is running or the tracker names a next step, record each finished lane at once, wait on notifications instead of polling, rebuild from `impl_status` after a compaction, and the short list of points where the turn may end. It does not apply to a headless decider. Resume checks for a dispatcher first, and spec-flow section 6 points to the section for plan-review lanes too.

## 0.11.0 — vacuous checks, test-edit fallback, smaller tracker, build orchestration, unattended builds (tracker 1.15.0)

- **Unattended builds with a decider.** `bin/dispatch.mjs` now takes the decisions as well as the mechanical steps, so a build can run to its end with no session open. At a wave gate, a replan, a failed lane or merge, a vanished worker, an idle run or the close as `complete`, it runs one headless Claude session (`claude -p`, loading this plugin, permission prompts denied, nobody to ask) that takes that one decision under the new "Unattended runs" section of the spec-ralph skill, waits for it, launches the workers the session assigned and goes on. A session that cannot go on calls `pause_impl_run`, which stops the dispatcher cleanly. `--decider '<template>'` and `SPEC_RALPH_DECIDER` replace the command, `--no-decider` restores stopping at every decision, `--max-decisions` (30), `--decider-timeout-sec` (3600) and `--decider-budget-usd` bound it, the default session is fixed to `claude-opus-5-5` at medium effort with subagents on `claude-haiku-5-5`, and two sessions in a row that leave the same decision pending pause the run (exit 2). A pause, a remote hold, the wave cap, a close other than `complete` and a revoked authorization stay with the operator. `impl_status` gains `plan_path`, `repo`, `lanes[].launch`, `lanes[].attest.command` and `waves[].merge_assigned.command`. The sessions are paid and nobody watches them, and the headless session itself has not been run end to end: see [KNOWN-ISSUES.md](review-tracker/KNOWN-ISSUES.md).

- **Reproduction handoff (`repro_handoff`, on by default).** When an attester answers PARTIAL or NOT-FIXED it may attach, for each defect it can demonstrate, a `REPRO R-n:` line, a `FILE:`, a `CMD:` and a fenced test file. `record_lane_attest` stores them on the task (`task.repros`, up to 5 per attestation). At the start of the task's next iteration `lane-iter` verifies each one and keeps it only if its command fails because a test failed. A kept reproduction is a check the executor must pass, is put back into a fresh lane, and becomes a merge check of its wave and later waves once it has passed on a lane that merges. An executor edit or deletion of a kept reproduction reaches the next attester as a `FLAG J-n` to answer; deleting it fails the iteration. A reproduction that is not kept reaches the executor as prose. The report gains a Reproductions section.
- **Replan signal (`replan_after`, default 2; `0` or `false` turns it off).** `review_streak` counts the reviews in a row that found defects on a task, across lanes. At the threshold `record_lane_attest` and `impl_status` return `replan` with the findings and an instruction: group them, name the rule they share and pass it as `operator_note` on the next `assign_lane_iteration` instead of another narrow fix. From the first rejection on, the executor and attester prompts list the earlier findings; the attester answers each with `PRIOR <lane>#<iter>`, and `impl_status.tasks[].review` shows which still stand. The report gains "Review streaks".
- **Ready-work timing, pause and unattended runs.** `impl_status.ready_time`, the report's "Time waiting" and `close_impl_run` show how long work sat ready and unclaimed, split into waiting on the orchestrator, on an operator decision and paused. `pause_impl_run {run_id, reason}` and `unpause_impl_run {run_id}` stop and resume new work (a paused run refuses `route_wave`, the `assign_*` tools, `retry_wave_verification` and `open_wave_gate`; paused time is not idle time). `unattended` (`create_impl_run` or `set_unattended`) records the operator's authorization for a dispatcher, and `impl_status.next_actions` lists `{tool, args, mechanical, why}` per step. `node review-tracker/bin/ready-time.mjs <tracker.json> [--json]` prints the timing of any run, and `bin/dispatch.mjs` is the dispatcher, which hands the decisions to headless sessions (see the [review-tracker README](review-tracker/README.md#dispatcher-unattended-runs)). The server has 49 tools, three more than before.
- **Skills.** `/spec-ralph` and `/spec-flow` take `--unattended`, `--replan-after N` and `--repro-handoff on|off`, and the spec-flow build brief shows the handoff, the replan threshold and an "Unattended" question. spec-ralph pauses a run when you say to wait, passes the grouped rule as `operator_note` on a replan, and reports ready time in its final summary. Its "Unattended runs" section says how the dispatcher is started after Go, what a headless session may decide alone and what it must leave to you, and spec-flow's "Unattended" line says what a yes means. spec-flow shows task-split warnings with the other plan warnings and lists review streaks and time waiting after a build.
- **Known limits.** Attester-written reproduction commands run without operator approval, in the lane worktree. A reproduction that passes at the merge without running a test is only caught in the lane. A closed task does not hand its reproductions to its replacement. An unattended build pays for headless sessions that nobody watches, runs attester-written commands with nobody there, and skips the QA pass for user-visible work. See [KNOWN-ISSUES.md](review-tracker/KNOWN-ISSUES.md).
- **Red-first removed.** The red phase, the red review, frozen red tests, disputes (`RED-DISPUTE`), the `red_first` and `red_iter_cap` parameters of `create_impl_run`, the `## Test runner` plan section and the validation kit are gone. One live pilot showed no measurable gain at 1.4 to 2.3 times the tokens. `create_impl_run` with `red_first: true` is refused with an error that says red-first was removed in 1.15.0. A plan's `## Test runner` is still accepted but ignored, with a plan warning. `## Pins` stays: pins are still parsed, linted and shown in the spec-flow preview, and the wave gate's verify lane now gets the pins of every AC that has any as required coverage (before, only for ACs several steps deliver). Closed runs that used red-first still load and report. An open run created with `red_first: true` cannot be resumed.
- A `[new]` test check that exits 0 on the base while test files it names do not exist is **vacuous**, not passed: the base row carries `vacuous` and `missing_tests`, the executor is told to create the files, and on any wave base it becomes a plan defect of kind `vacuous_on_base` (a real pass on the run's base stays `passed_on_base`). A green iteration that leaves a named test file missing fails the check. Paths resolve through `--prefix`/`cd` directories and workspace selectors (`pnpm --filter`, `npm -w`). The plan lint warns when a `[new]` check names a test file that does not exist and no step creates.
- Test-edit review without TypeSafe: `create_impl_run`, `impl_status` and the spec-flow preview report `test_edit_review` (TypeSafe available or not, how to configure it). Without TypeSafe, `record_lane_iteration` runs a deterministic heuristic over changed test hunks (removed, commented-out or loosened assertions, lowered assertion counts, added skip/only markers) and records the skip itself; its flags reach the attester as `FLAG J-n`. `jev:false` is no longer needed when TypeSafe is not configured.
- Smaller tracker: remote-ref snapshots are stored once, content-addressed, in `remote-refs/<sha256>.txt` next to `tracker.json`; the tracker keeps `{sha256, refs, file}` per remote and per-ref `changes` on incidents. Environment receipts are interned in `s.environments` and rows carry `environment_ref`. Older trackers are migrated when loaded. The tracker format changed: a 1.13.x server must not open a run written by 1.15.0.

## 0.9.2 — Claude and Codex review defaults (tracker 1.13.2)

- Plan reviews and full build gates default to Codex verification and Claude blind discovery. Light waves use only Codex verification. Task attestation stays cross-vendor.
- Standard plan review uses GPT 6.2 Sol and Claude Opus 5.5 at high effort. Standard builds use GPT 6.2 Sol at low effort (medium on light wave gates) and Claude Sonnet 5.5 at xhigh, with Claude Opus 5.5 available as the Claude executor advisor.
- Select attack review or extra providers explicitly with plan `--mode combo` / `--lanes` and build `--gate-lanes`. Build rosters are fixed at creation. Existing builds keep their saved choices.

## 0.9.1 — review reconciliation and acceptance fixes (tracker 1.13.1)

`reconcile_review` accepts a ledger severity below the lane's with `downgrade_evidence` (the realism downgrade the skills prescribe; never for stakes findings), defers a CRITICAL/MAJOR as a known issue the same way, and lists both under `retained_risks`. A FIX-FIRST count that disagrees with the structured list is accepted with `count_mismatch_evidence`. The `SPEC_FLOW_REVIEW` line is found when backticked, bulleted, bolded, fenced, pretty-printed or with CRLF (only at the start of a line; two different objects need `review_result`), and an abbreviated (7+ hex) commit or sha256 revision matches. `next_cycle` (and so `open_wave_gate`) refuses while a returned review has unreconciled findings; a `local_id` such as `constructor` is no longer treated as reconciled. `[new]` checks that pass on the base are recorded as plan defects again. Runner detection no longer tags `test -f vitest.config.ts` as a test run; wrapped runners (`env`, `npx --no-install`, `pnpm dlx`) stay behavioral; plain `go test` (not `-list`) and `dotnet test` (VSTest and Microsoft.Testing.Platform) summaries are counted, and an unaccepted check carries `acceptance_reason` into failing rows, lane prompts and fix tasks. Failure signatures keep plain failure lines next to compiler diagnostics (a baseline recorded by 1.13.0 can show those lines as new once). Wave setup runs again after the merge, so verification uses the merged tree's install; if that setup fails, the integration branch is restored to its pre-merge head. The claude companion keeps the CLI's error text on a non-zero exit. No claude lane inherits the operator's `advisorModel` any more (executors included); `create_impl_run executor_advisor_model` opts claude executors in, while attesters and gate reviews never get it. `next_action` asks for `approve_review_scope` instead of looping on `apply_consensus` when a corroborated finding proposes new scope.

## 0.9.0 — reliability and experiment readiness (tracker 1.13.0)

New review results reconcile every finding before the gate opens, with explicit scope and original-claim attestation. Lane and merge checks share execution receipts; empty test selections and infrastructure failures do not verify acceptance. Baselines retain setup/environment provenance and failure multiplicity, and verification gets two retries without spending implementation waves. Remote-ref movement creates recoverable publication holds; legacy remote-only aborts can resume with evidence. Capture failures preserve successful tracker mutations and pending snapshots for idempotent repair. Reduced review is opt-in, with broad cumulative review at fixed boundaries and completion; matched assignment, blinded packets and independent scoring/analysis tooling support a feasibility study. See [reliability contracts](../../docs/reliability.md) and [experiments](../../docs/experiments.md).

## 0.8.0 — experiment capture (tracker 1.12.0)

`/spec-flow`, `/spec-ralplan` and `/spec-ralph` accept `--experiment <manifest.json>`. A frozen study/task/arm/episode manifest links reviews, builds, retries and automatic gates. Opted-in runs preserve revision histories and content-addressed evidence under the persistent tracker state directory, independent of tracker-path reuse and worktree cleanup. `record_experiment_observation` records checkpoints, interventions, deviations, external evaluations, delivery and escaped defects, including after closure. `bin/experiment.mjs` initializes manifests and exports a versioned JSON dataset. Review assignments now retain timestamps; runners record execution timing. Missing usage stays null. This changes capture, not workflow policy. See [Experiment capture](../../docs/experiments.md).

## How lanes are held to test quality

Passing checks prove only as much as the checks do. Three layers keep the checks honest:

1. **The harness measures facts in plain code.** These facts cost nothing, are the same for the same commit, and a lane can't argue with them.
   - Each lane's checks run on the wave base before the coder starts, and any that already pass are named to the coder and the attester. A `[new]` test check that passes there only because its test files are missing is marked vacuous instead and fails until they exist.
   - Every iteration's diff is scanned for changed test files and for files the checks read. One test-path matcher serves the runner and the server; `## Test paths` extends it.
   - Editing a check's own script, or a file under `## Protected paths`, without the plan step naming it fails the iteration.
   - The repo-wide Verification commands are baselined before wave 1 and judged by delta: a failing command whose failure lines all match the baseline is pre-existing, and only new lines become a fix task. A wave whose only failures are pre-existing shows `pass*` in the report.
   - An AC's merge check runs only once every task that delivers it has landed. Before that it is expected to fail and would spawn an out-of-order fix task. `complete` is refused while any AC's check is still deferred, a task is open, or anything changed after the latest merge.
   - Failure signatures mask runner summary counts ("3 failed, 120 passed"), so adding an unrelated test doesn't re-charge an old failure as new.
   - A failing test an attester attached to a PARTIAL or NOT-FIXED verdict is verified by the harness before it counts (it must fail because a test failed), then it is a check the executor must pass and a merge check once it has passed on a lane that merges. An edit or deletion of it is recorded, and the next attester must answer it as a flag.
2. **TypeSafe flags test edits, and the attester answers.** For each changed test hunk TypeSafe (Jev) judges whether an assertion was weakened or a test disabled. A flag never fails an iteration: it becomes a note in the attester's prompt, and the attester answers every flag (`FLAG J-1: OK|PROBLEM`) before its verdict. A PROBLEM flag means not FIXED. This is the only model call the server makes itself. With no TypeSafe key or SDK a deterministic heuristic reads the same hunks instead (an assertion removed with nothing replacing it, commented out or reduced to a truthiness check, an assertion count lowered, a skip or `.only` marker added). Its flags start with `heuristic:` and reach the attester as `J-n` the same way. `create_impl_run` and `impl_status` report which one a build has (`test_edit_review`, with how to configure TypeSafe, plus a lint warning), and `record_lane_iteration` then needs no `jev` argument: it records the skip (`TypeSafe not configured: ...`) by itself, and the report lists those iterations and says the heuristic ran on them.
3. **Model lanes judge, given the facts.**
   - The attester gets a "Harness facts" section and explicit test-integrity rules.
   - Review and gate prompts are built from skeletons the tracker hands out, and the run refuses a prompt that drops the skeleton or leaves a placeholder.
   - Effort is set per lane: codex and muse `xhigh`, grok `high` with a 3600 s timeout.
   - grok and muse read-only lanes are enforced by the OS (Claude lanes still rely on plan mode plus disallowed edit tools, untested against shell writes). grok's deny rules and muse's `--disable-write` were measured letting `git commit`, `touch` and interpreter writes through. On macOS both now run under `sandbox-exec`, which denies every write except to temp and the CLI's own state, and always denies the repo and its git dir (muse's own nested sandbox is turned off for this). codex keeps its own sandbox.
   - grok lanes run on `grok-4.7` (grok's own default is now 4.6; `GROK_COMPANION_MODEL` overrides).
   - grok runs report its stop reason: a turn grok cancelled (for example a permission prompt a headless run can't answer, which still exits 0) or an empty answer now fails the lane instead of passing as a review.
   - Claude review lanes don't inherit the caller's MCP servers or `advisor` tool.

Upstream:
- `/spec-interview` asks that every AC fails on today's code, or says why it cannot (an absence check or a pure refactor).
- `/spec-ralplan` writes `## Pins` in place of a "fails today" column: per AC, `P-<ac>.<n>` behaviours, or `AC-n: no test: <refactor | absence | docs> — reason`. A pin is a behaviour the wave gate checks the tests cover, not a test written first: the gate's verify lane gets the pins of every AC that has any as required coverage.
- `parsePlan` warns about suite-wide runners, existence-only checks, greps that already pass, trivial commands, an AC whose check runs tests but has no pin, a plan with no `Depends on` line, and a step with no declared file. These warnings are shown in the spec-flow preview and at `create_impl_run`.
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

Running from Orca: `orca-plugin/` at the repo root adds a sidebar panel that shows the pipeline and starts the next stage (see its README).

## Requirements

| Needed for | What |
|---|---|
| Everything past the interview | Node >= 22 (the launcher checks `REVIEW_TRACKER_NODE`, then `PATH`, `~/.nvm`, Homebrew) |
| Lanes | Signed-in `claude` and `codex` for the default roster. A Claude blind discovery lane under Claude Code is same-vendor. `muse` and `grok` are optional. |
| `/spec-ralph` test-edit flags (optional) | A TypeSafe key (`TYPESAFE_API_KEY` or `~/.config/typesafe/api_key`; the SDK is vendored, `npm ci` in `review-tracker/server` if it is missing). Without it test edits get the heuristic check only; `create_impl_run` says so and how to enable TypeSafe, and the report lists the iterations recorded without the pass. Routing needs no model |
| `/spec-ralph` lane setup | Whatever the target repo's setup needs on your login PATH, e.g. `uv` for a `uv.lock` repo. An AC check whose program does not resolve makes `create_impl_run` refuse the plan |
| UI tasks | `npx` (lanes start `@playwright/mcp@0.0.83` for browser QA) |

State: the run index lives in `${XDG_STATE_HOME:-~/.local/state}/review-tracker/`. Review runs keep `review-run/` in the project; build runs keep `.spec-ralph/` in the repo. Both are added to the repo's `.git/info/exclude`. A workspace keeps everything under `<workspace>/.spec-ralph/` (`state.json`, `runs/<run8>/`, `reviews/<slug>/`), outside every repo. To keep `tracker.json` small, a build stores remote-ref snapshots as compact refs with the text in sidecar files (`remote-refs/<sha256>.txt` next to `tracker.json`), and check environment receipts once in `environments` (a check row carries `environment_ref`).

## Layout

```
.mcp.json                      review-tracker server (${CLAUDE_PLUGIN_ROOT}/review-tracker/bin/review-tracker.sh)
skills/spec-interview/
skills/spec-ralplan/           + reference.md (review-loop sections from adversarial-iteration-review)
skills/spec-ralph/
skills/spec-flow/              + scripts/preview_plan.mjs (build preview via spec-ralph's parser)
skills/spec-deep-dive/         trace, then interview; the fix loop for known issues
skills/spec-pr-review/         review someone else's PR: tracker lanes, codex cross-exam, local repro, draft queue
skills/spec-environment/       author, trial and approve an environment recipe (bin/check-environment.mjs)
review-tracker/                server/, bin/ runners, companions/, hooks/no-push, test/
```

Tests: run specific touched subsystem files with `node --test plugins/spec-workflow/review-tracker/test/<file>.test.mjs` (or `zsh plugins/spec-workflow/review-tracker/test/run-all.sh <file>.test.mjs`). The `no-test-run` PreToolUse hook (`review-tracker/companions/_shared/no-test-run.mjs`) enforces explicit file naming for agent lanes. A full suite run (`zsh plugins/spec-workflow/review-tracker/test/run-all.sh`) completes in ~14s (~7s for the 16 non-E2E files, 0.1–4.5s per single unit file) with zero external dependencies, no Docker, and no paid API calls (see `docs/development.md` for the file table).

Jev calibration for the test-integrity questions: `node review-tracker/server/jev-calibrate.mjs --qset test-integrity`. This makes live API calls and needs the TypeSafe key. It reports held-out precision and recall for the two questions still asked (a weakened assertion, a disabled test); fixture rows of the removed question kinds (mirror, path intent, check strength) are skipped and reported as `skipped_removed_kinds`. Both questions met the 0.95 bar on jev-1.14.0 (question set v3, synthetic mutations of real assertions): `likely_weakened` had 24 flags, P 1.0, R 0.889, and `test_disabled` had 21 flags, P 1.0, R 1.0. They are annotations the attester answers, not hard failures (`INTEGRITY_POLICY.hard_fail` is false). Re-calibrate when the Jev version changes and once live lane diffs exist.

## Unreleased: executor recovery and red-first fixes (review-tracker 1.11.2)

Red-first freezes only lines contributed by its cumulative red phase and accepts canonical pin IDs in comments attached to tests. Pre-existing test edits are shown to the attester. Build skills require tracker 1.11.2 so a session still running the previous tracker cannot silently use the old freeze behavior. Restart the Claude Code session after reinstalling the plugin.

Executor timeouts are configurable per run (`executor_timeout_sec`, default 1800 seconds) and recorded for reviewers. Executors can save a dispute in `$SPEC_RALPH_DISPUTES_FILE` before a timeout prevents their final message. Optional `operator_note` on `assign_lane_iteration` preserves assignment guidance in prompts, tracker state, reviewer context and the report.

## 0.7.0: realism, known issues and deep-dive

A run on a Slack alert card took 26 hours because every cycle and every wave gate adopted rare-coincidence defects and test gaps as must-fix: the plan grew from 10 to 16 steps, and six wave gates found no defect on the routine path. This release changes what blocks a ship.

**Realism.** Reviewer contracts (`server/prompts.mjs`) ask for `Realism: EXPECTED` or `Realism: EDGE` on every finding, judged against the workflow and scale the spec states. A weak check or missing test is rated by the behaviour it leaves unpinned; it is no longer a MAJOR by rule. The gate holds on the severity the orchestrator records, so `/spec-ralplan` (section 3) and `/spec-ralph`'s wave gates record an EDGE finding as MINOR: it holds nothing and makes no build task. A fix that would add a plan step or a new mechanism is asked about first, with "ship as a known issue" as the recommended answer.

**Stakes.** The spec has a `## Stakes` section (what is never acceptable, the routine scale and workflow, what may ship broken), asked in the interview and copied into the plan so gate reviewers see it. Damage on the never-acceptable list blocks at any realism. With none stated the defaults are money moved wrongly, data lost or corrupted, a security or privacy exposure, and anything that cannot be undone. The interview also offers to move an AC that outweighs the rest into a follow-up spec.

**Known issues.** `.claude/specs/<slug>.known-issues.md` lists what the build ships with: id, source finding, trigger, signal in production, fix if it happens, status. The plan review creates it and each wave gate appends to it (the plan is hash-locked during a build, so the list is its own file).

**`/spec-deep-dive`.** Modelled on oh-my-claudecode's `deep-dive` (trace, then interview, joined by a three-point injection): three hypotheses confirmed in one question, three parallel read-only `Agent` lanes (evidence for, evidence against, the critical unknown, a probe), a rebuttal round, then `/spec-interview --trace`, which takes the explanation as the idea, the trace as the fact base and the unknowns as its first questions. A report that matches a known issue skips the trace. It makes no paid lane call. `/spec-flow` routes problems and production reports to it as stage 0 and closes the known-issues entry when the fix build completes.

**Not verified live:** no paid lane has run with the new contracts, and no deep dive has run end to end. The tracker's version is unchanged (prompt text only; the gate model is untouched). Lanes of a run started before the upgrade keep the old contract until their next prompt is written.

## 0.6.0: multi-repo builds (review-tracker 1.11.0)

One spec, one plan and one build can now change several git repos: a backend and the frontend that calls it, a service and its SDK.

**Workspaces.** A workspace is a directory that holds the repos (it need not be a repo itself), marked by `.spec-workspace.json` at its root:

```
{"id": "acme", "repos": {"sdk": "packages/sdk"}}
```

Every immediate child directory that is a git repo is a repo of the workspace under its directory name; `repos` adds a deeper one or renames one. Specs and plans for cross-repo work live in the workspace's `.claude/specs/`. The stages find the workspace by walking up from the plan or the cwd.

**State.** `<workspace>/.spec-ralph/state.json` indexes the workspace, in the same spirit as an OMC workspace's state file: `builds` (per run: plan, tracker, status, outcome, report, and per repo the path, integration branch, base and head), `reviews` (plan review runs) and `claims` (which open build holds which repo). It is written under a lock, through a temp file and a rename, by the tracker at create, every merge and close; each run's own `tracker.json` stays the truth. spec-flow reads it to tell where a build stands without probing every repo.

**Plan format.** A `## Repos` section lists the aliases the plan changes (only those, not the whole workspace). Every step has `Repo: <alias>` and changes that repo only; work that spans repos is one step per repo with `Depends on` between them. A check runs in a repo: an AC delivered by steps of one repo runs there, any other check takes an `[alias]` tag (``[web] `npx playwright test e2e/checkout.spec.ts` ``), and so does a protected or test glob for one repo. A check that reads another repo uses `$SPEC_RALPH_WS`, the merged workspace. A plan without `## Repos` is a single-repo plan, exactly as before.

**Build.** `create_impl_run {workspace, ...}` in place of `repo`:
- Per repo: clean check, leftover-worktree check, remote-ref snapshot, base and an integration branch `spec-ralph/<slug>-<run8>/integration`.
- Every task and lane is bound to one repo; lanes run there. Each stored check starts `SR_REPO=<alias>`, so `npm test` in two repos is two checks.
- One wave merge covers every repo, in a merge worktree laid out like the workspace (`runs/<run8>/worktrees/_merge/<repo dir>`), and runs each check in its repo. A Verification command that newly fails while one repo's branch is held back by a conflict waits for the repair instead of becoming a fix task.
- One gate per wave over all repos: its snapshot names every repo's head, `diff_cmd` is one `git -C <repo dir> diff` per repo, and the skeleton asks reviewers to check the contract between repos. `record_wave_gate finding_repos` says where each new finding's fix goes.
- **Claims:** an open build holds the repos it lists. Another plan that lists one of them is refused, naming the holder, and so is a single-repo run on it; plans on other repos of the workspace run side by side.
- Refused for a workspace build: `--light`, nested repos, an alias the workspace does not have, and `resolve_task` hand-overs across repos.

**Plan review** of a multi-repo plan runs in `<workspace>/.spec-ralph/reviews/<slug>/` (`create_run workspace`), so one review never blocks another plan of the workspace.

Single-repo plans, open 1.10 runs and their state are untouched: a single-repo run is read through the same accessors as a one-repo view of its existing fields, so nothing is migrated.

**Not verified live:** a real workspace build with paid lanes, and the real muse and grok CLIs with a non-git cwd (the gate lanes of a workspace build start in the merged workspace, which is not a repo; `companions.sh` checks with a fake grok that the sandbox still denies writes there). `review-tracker/KNOWN-ISSUES.md` lists what is deferred.

## 0.5.1: a light path for trivial tasks

`/spec-flow <idea> --light` (or `/spec-ralplan <spec> --mode light` and `/spec-ralph <plan> --light` directly) runs the same three stages with one reviewer instead of an ensemble. It is the operator's choice, for one- or two-step changes that touch nothing safety-, security- or money-related and nothing irreversible; spec-flow may suggest it but never picks it.

- **Plan review:** one codex verify lane (`gpt-6-luna`, effort `high`, backup `muse-verify`), one cycle, consensus gate with `convergence_check: false`. With no second lane to cross-examine, the orchestrator checks every must-fix against the cited lines before adopting it, fixes the plan, and the same lane attests the fixes. There is no blind confirmation cycle, and the Review record says so.
- **Build:** one lane per wave, at most 3 waves and 3 iterations per lane, attester and gate codex at `high` on `gpt-6-luna`. `light_gate_max_lines` is raised to its cap, so every gate is codex verify alone unless a protected file changed or the diff cannot be measured; then the full three-lane gate runs and the run says why.
- **Cost:** about two or three paid calls for the plan, then per wave the executor iterations, one attester call per attempt and one gate lane.
- **Model:** the tracker has no per-lane model field yet, so the skills set `CODEX_COMPANION_MODEL=gpt-6-luna` on the codex commands they launch and check the companion's `model=` line. The codex, muse and claude companions now log the model they actually pass (an env override used to show as `model=default`; grok already did). Recording the model in run state (an attester model and `model` on review and gate lanes) is a follow-up.

Both checkpoints stay: the go-ahead before each paid stage and the plan approval. Default runs are unchanged.

## 0.5.0: builds and reviews that finish (review-tracker 1.10.0)

This release comes from an analysis of 22 recorded runs. Only the toy build ended `complete`; every real plan was approved by override. The causes were a plan review that could not open its gate, tasks that landed inside other tasks but could not be closed, a full gate paid on every wave, routing by a model that never improved an outcome, and checks that rarely decided anything.

**Models**
- The GLM backend and router are gone, with the GLM key preflight. TypeSafe is used for one optional annotation: flagging weakened or disabled test edits (see above). The check-strength review at create time, the mirror-test flag and the path-intent exemption are removed. A protected file or check script is exempt only when the plan step names it literally.
- `create_impl_run` makes no model call (its `jev` parameter is gone). `record_lane_iteration` takes `jev: false` only with a `jev_skip_reason` (the heuristic test-edit check runs then too); an unconfigured TypeSafe needs no `jev` argument, and a configured one that errors still refuses the record.

**Plan format** (`/spec-ralplan` writes it, `/spec-flow` previews it)
- Each step has `Depends on: step N, ...` and `Files: ...` lines. An unknown step or a cycle makes `create_impl_run` refuse the plan; a missing `Depends on` line or declared file is a warning.
- `## Pins` per AC (`P-<ac>.<n>` ids, or `AC-n: no test: <refactor | absence | docs> — reason`); optional `## Test runner` (a backticked command with `{files}`) and `## Test paths` (globs). The AC trace table drops its "Fails today because" column.
- `preview_plan.mjs` also prints `wave_1`, `depends_on`, `pins`, `red_first`, `merge_pins`, `unpinned_acs` and `test_runner`.

**Routing and waves**
- `route_wave` routes by rules and makes no model call: repair tasks first, then task id; a task waits until every dependency has landed on the integration branch, is deferred when it declares a file a picked task also declares, and is cut by `max_lanes`. With nothing ready it opens no wave (`routed: false`). `candidates: []` opens a wave without lanes to retry a branch that failed to merge, or to verify the run after tasks were resolved.
- A branch that conflicts holds its dependents until its repair task has merged. A repair lane merges before the branch it repairs. An AC's merge check waits while a task delivering it has not landed.
- A wave that landed nothing and awaits no attestation opens no gate (`no_review`). Carried findings no longer force a full gate: they need only their FIXED attestation, and the diff size, conflicts and protected files decide the scope.
- `resolve_task` closes a task that will not run (`landed_by`, `superseded_by`, `on_base`, `waived`) and hands over everything it held in the call: acceptance checks, findings, ACs and dependents. A closed task holds nothing and nothing follows links afterwards, with one exception: `on_base` and `waived` leave its reviewer's tests and filed notes on it, and the answer lists the tests under `repros_not_handed`. No merge runs a test that is still open then. Findings have one owner. Bundles let one task answer for several findings (`bundles`, `finding_ids`, `covers_findings`), and the gate closes a finding task whose finding was attested FIXED on the merged head. Since 0.46.1, a hand-over that would lose a reviewer's failing test is refused, and the gate leaves a finding task open while it holds a test that no merge will run.
- `complete` is refused while a task is open or anything changed after the latest merge was assigned; `impl_status.next` names a call the server accepts in every state, and the generated-sequence tests check it.
- An empty diff returns the task to routing with the hint to `resolve_task ... on_base` or re-plan. Baseline failures are judged by delta. Output goes to `.spec-ralph/<run8>/`. `min_server_version` on `create_run` and `create_impl_run` refuses an older bundled server; a 1.9.0 server ignores the parameter, so the skills read `server_version` from `list_runs` first (absent means older than 1.10.0) and stop. A hand-over keeps the stricter of two checks on one command and moves the closed task's pins to the task that takes over; a bundle that covers gate findings runs red-first like a gate-finding task; a gate finding reported again after its fix reopens its done owner.

**Red-first phase** (experimental, off by default, enabled with `red_first: true`): described above; `red_iter_cap` (default 2) is separate from the 5 green iterations.

**Plan review that can converge**
- A combo or adversary review defaults to `confirmation_scope: "diff"`: cycle 2 and later review the diff from the revision the previous cycle reviewed, and every finding is tagged `in_diff` or `outside_diff`. Snapshots carry `artifact_path`; the tracker keeps content-addressed copies under `review-run/snapshots/`. Only a new CRITICAL or an in-diff must-fix forces another cycle; a new outside-diff MAJOR that was fixed and attested FIXED is a late finding, listed at approval.
- `create_run carry_from=<closed run>` restarts a review with the old ledger. A re-report after a fix reopens the original. Convergence counts distinct defects.
- The plan-review gate decides from one event order and one view per defect, and `next_action` always has a step while the gate is not OPEN.
- `lane_stats all_runs` ignores implementation runs.

**Cost consequences**
- Waves that land nothing, or little, cost fewer gate lanes; routing costs nothing.
- With `red_first: true` (experimental), a pinned task adds a red iteration and a red review. Disputes add one attester call each.
- Confirmation cycles review a diff, not the whole plan, so a plan review is less likely to run into its cycle cap.

All of this is covered by the offline suites. It is not yet run through a full live `/spec-ralplan` and `/spec-ralph` pair.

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
- **Confirmation cycle.** A cycle that adopted new CRITICAL/MAJOR findings holds the gate for one more cycle, because nobody has reviewed those fixes blind (since 0.5.0 that cycle reviews the diff, and a fixed outside-diff MAJOR no longer holds it). Runs created with `convergence_check=false` skip this rule; spec-ralph's per-wave gate run is one of them.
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
- **Light gate.** A wave whose merged diff is at most `light_gate_max_lines` changed lines (default 150), or that changes only tests and docs, is gated by the verify lane alone. It gets the full gate whenever the merge had conflicts, a protected file changed, or the diff cannot be measured. (Carried findings forced a full gate until 0.5.0.)
- **Plan defects.** An AC check that passes on the run's original base is recorded as a plan defect (`kind: passed_on_base`): in `plan_defects`, the report, and `close_impl_run`. A `[new]` test check that exits 0 on the base only because the test files it names do not exist yet (the runner skipped them) is a `vacuous_on_base` defect on any base, with the missing files: the harness fails that check until the files exist, and plan lint warns up front when no step's `Files:` creates a file such a check names. spec-flow carries both back to `/spec-ralplan`. The run keeps going.
- **Autonomous run.** Weak-check warnings no longer stop the run to ask; they become residue.

**Hygiene**
- `close_run` requires a `reason` and records `gate_at_close`.
- `list_runs` hides runs tagged `smoke` and closed runs that never assigned work. `include_hidden` shows them.
- `create_run` refuses a `base_dir` inside a Claude Code session scratchpad unless `ephemeral=true`.

**Cost consequences**
- **Plan reviews take more cycles.** A plan review whose cycle 1 adopts a must-fix always runs a second cycle to review the fixed plan blind (0.5.0: on the diff only). With advisory's default cap of 2, that is the one allowed confirmation round, so budget at least two cycles of lane calls for any plan that has real findings.
- **Waves cost less.** A small or test/doc-only wave runs one gate lane instead of three (none if it landed nothing, since 0.5.0).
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

Verified: the tracker's contract tests (v13 to v16, close-run, impl, runners, generated sequences, gate model, Jev integrity, state dir, launcher, companions).

Verified live (0.3.0, 2026-11-07, `spec-ralph-toy`): one full `/spec-ralph` run reached `complete`.
- 4 waves, 6 tasks, all attested FIXED by codex, and 4 gate cycles all OPEN with codex, muse and grok.
- Two of the tasks came from gate findings.
- Facts recorded on real lanes: base checks (one AC passed on base and was flagged), changed test files, and Jev test-integrity reviews of two real test edits (no flags).
- grok and muse ran under the OS sandbox and returned full reviews.

Not yet verified live:
- Browser QA from a real UI task.
- A deferred merge check (the toy plan has none).
- `wave_cap`.

Known gap from that run: an AC cell with several commands runs only the first one that resolves, so the others are checked only by hand or by gate lanes.
