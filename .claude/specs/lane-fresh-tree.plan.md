# A new try never commits what an interrupted try writes late: plan
> Status: APPROVED by user on 2027-01-01

## Context

Spec: `.claude/specs/lane-fresh-tree.md` (approved 2027-01-01). Plan 1 of 2.

A lane has one worktree and one branch for all its tries. When a runner is killed, its builder can live on and write into that worktree, and the next try commits what it finds there. The same happens when the stored command is launched a second time without a reset. Both were reproduced on the base commit with the real tracker and the real runner.

The change: such a try gets a new worktree, and the lane's branch goes back to the last head that a recorded try reported. Commits that this drops are kept under a backup ref first. The old worktree stays on disk, detached, so that its writer harms nobody. No process is signalled that is not signalled today.

How the parts fit:

- **The tracker offers, the runner acts.** `assign_lane_iteration` passes the facts with every command: a path for a new worktree, the recorded head, the name of the backup ref, and whether the last try was interrupted. The runner decides, moves the lane, and writes the worktree that it used to `result.json`. The tracker takes that path over.
- **Fixed order in the runner:** refuse if it must; mark the launch; end what `child.pid` names, as today; retire the old tree; put the branch back; make the new tree; go on as today.
- **State owners.** `tracker.json` has one writer, the tracker. The runner writes only its output folder, its worktree, the lane's branch and the backup refs of its own try. Within a lane, only the runner and its builder commit on the lane's branch; the tracker and the wave merge never move it.

Assumptions that would change the design if false, all tried in a throwaway repo:

- `git --git-dir=<the worktree's own folder> update-ref --no-deref HEAD <sha>`, started from the main repo, detaches a worktree without touching its files or index, also while a writer lives in it and also when the folder is gone.
- After that, `git worktree add --force <new path> <branch>` takes the branch, also when an empty folder stands at the new path, and also when the old tree stands in the middle of a rebase or a bisect of that branch. Without `--force` Git refuses the last two. A rebase that goes on in the old tree afterwards, or a `git bisect reset`, can take the branch there again. Git lists a worktree in that state as detached and does not name the branch; `rebase-merge/head-name`, `rebase-apply/head-name` or `BISECT_START` in the worktree's own folder names it. When `rebase-merge`, `rebase-apply` and `BISECT_*` are removed from the worktree's own folder before it is detached, the rebase ends with an error, and the branch and the detached `HEAD` stay as they are. This was tried for both kinds of rebase and for a bisect, each with the branch moved and not moved.
- `git update-ref <ref> <sha> ""` fails when the ref exists.

Limits for every step: no new package, no change of `TRACKER_FORMAT`, no edit of `bin/check-delta.mjs`, no `git push`, no new signal to any process. No Git command runs with its folder inside a retired worktree. Tests use fake builders and make no model call. They end only processes that they started, by recorded id, never by name. They set `REVIEW_TRACKER_REX=0`. Each new test file stays under 45 s for one run, and no single test takes more than 60 s; cases share one build where they can. The whole suite is never run.

## Research bases

| Repo | Ref | Commit |
|---|---|---|
| repo | `main` on the hosted repository | `137b4cc464b95a72c8344e2eaee03be0d7b69afc` |

The checkout is 0 ahead and 0 behind.

## Service status

| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| Codex, one paid review for guard KI-20 | in service | "at most one paid Codex review for KI-20, only if needed." (2027-01-01) | the last three refreshes each needed one | R-3 only |
| Docker on the developer's machine (local deployments of a lane, `server/orbstack.mjs`) | in service | "Yes, record Docker on this machine and TypeSafe as in service, provided you checked both answer now." (2027-01-01) | checked on 2027-01-01: Docker server 29.10.2 ran a container | Step 1 changes which folder a deployment copies and adds no call. P-1.12 uses the fake `docker` of `test/helpers/realign.mjs`. Without Docker a deployment fails as today, and lanes run as today. |
| Rex (lane windows) | in service | "Rex is in service." (2027-01-01) | the same answer, given for the larger plan that this one was cut from | Step 1 adds no call. An assignment and a close open and end windows as today. Every test sets `REVIEW_TRACKER_REX=0`. |
| TypeSafe (the optional review of test edits when a try is recorded) | in service | "Yes, record Docker on this machine and TypeSafe as in service, provided you checked both answer now." (2027-01-01) | checked on 2027-01-01: one request with made-up text was answered (model jev-1.14.0). It needs a key; without one the tracker uses its own rules | Step 1 adds no call. The record passes it the diff of the tree that the try used. Most tests have no key and make no call. The ones that load `test/helpers/realign.mjs` do call it on a machine with a saved key file (KI-10). The behaviour is the same with and without it. |

No step calls a service. Git and Node are local programs, and so is the model checker of R-3: Java 27 and the pinned `tla2tools-1.7.4.jar` in the user's cache folder are on the machine that runs it. R-3 looks for both first and stops with a report when one is missing. It downloads nothing and starts no container.

## Stakes

- Never acceptable: a commit that holds writes of an earlier try without any sign; a signal to a process that the lane did not start; a change in the operator's own checkout.
  - Accepted by the operator until plan 2 ships, because today's code has them too and this change does not make them worse: (a) a try ends normally and leaves a hidden process, and what that process writes later is in the next iteration's commit; (b) an agy, grok or muse companion ends an unrelated process that has the same inherited tag; (c) the Rex cleanup at a close ends an unrelated process that got the process id of a lane window that had ended.
- Routine scale and workflow: 1 to 8 lanes at once, several builds on one machine, macOS first, Linux in containers. A lane is stopped or dies a few times in a build.
- Acceptable to ship and fix later: a left process that writes outside the lane's worktree; an old worktree that stays on disk until cleanup; setup that runs again after an unclean end; a launch that asks for a reset although the tree was clean.
- Moves money or ownership: no
- Owner of money, compliance and trust and safety: the operator

## Steps

1. **A new worktree after an interrupted try or a second launch, and the branch back to its recorded head.**
   Depends on: none
   Files: `plugins/spec-workflow/review-tracker/server/lane-retry.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs`, `plugins/spec-workflow/review-tracker/bin/cycle-health.mjs`, `plugins/spec-workflow/review-tracker/test/lane-fresh-tree.test.mjs`, `plugins/spec-workflow/review-tracker/test/lane-relaunch.test.mjs`, `plugins/spec-workflow/review-tracker/test/lane-ordinary-retry.test.mjs`, `plugins/spec-workflow/review-tracker/test/same-path-tests.test.mjs`, `plugins/spec-workflow/review-tracker/test/temporary-tests.test.mjs`, `plugins/spec-workflow/skills/spec-ralph/SKILL.md`
   Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (assign_lane_iteration, record_lane_iteration, rerun_lane_checks, reset_lane, implRuntimeTarget, leftoversIn, close_impl_run, writeReport), `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs` (runMain, takePidfile, laneIter, moveBranchBack, prepareWorktree), `plugins/spec-workflow/review-tracker/bin/cycle-health.mjs`, `plugins/spec-workflow/review-tracker/bin/dispatch.mjs` (adopt)
   Product files: `plugins/spec-workflow/review-tracker/server/lane-retry.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs`, `plugins/spec-workflow/review-tracker/bin/cycle-health.mjs`
   Effects: fs, process
   Size: the worktree list of the development repo has 4 entries (counted). A build adds one for each lane, 19 in the largest one so far, and one for each reset and second launch, a few in a build by the Stakes: about 30. Resets have no limit, so this number has none. Backup refs: at most two for each try. Hard bound: 1,000 entries for each of the four lists (the worktrees, their own folders below the common Git folder, the backup refs, the history rows of one lane), and 10 s and 64 MB for the Git call behind the first and the third. At the bound the runner ends with an error before it changes a ref; the tracker writes an event, uses nothing of that list, goes on, and reads it again at the next assignment, record or close. A close report then says that its list is not complete. Each list is read once into a map, with at most four small files for a folder; a path or ref is then one lookup: at most 4,000 file reads in all and 1,000 lookups a list.

   *What the tracker passes*
   - `assign_lane_iteration` adds to the arguments of every try, a lane's first one included: `--next-worktree <worktrees folder>/L-n-<run8>-t<m>`, where `m` counts the lane's assignments from 2, so that no path is used twice; `--recorded-head`, the last head that a recorded try of the lane reported, or the commit that the lane starts from when none did; `--dropped-ref refs/spec-ralph/dropped/<run8>/<lane>/<attempt id>`. It adds `--after-interrupt 1` when the lane has been assigned before and its last try was interrupted. The lane keeps the offered paths in its state. When the last try was interrupted, the `worktree` in the answer of `assign_lane_iteration` is the offered path.
   - A lane that goes on from an earlier lane of its task starts today at the tip of that lane's branch. It now starts at the last head that a recorded try of that lane reported, or at that lane's own start when none did. When no lane has the task's `last_branch`, the tip counts, as today. The earlier branch is not moved. When its tip is another commit, the new lane's history names the branch and that commit. The lane keeps the earlier branch's name in a field of its own, for the prompt line of a conflict lane.

   *What the runner does*
   - It takes `lane.pid` first. While a live runner holds it, the launch ends with exit code 75 as today and writes nothing. `takePidfile` says when it replaced the record of a runner that has ended. Then, before it ends or changes anything and before it removes an earlier `result.json`, a launch that is not `--checks-only` looks at its `--out-dir`, which every assignment has for itself:
     - A `result.json` without an `error` is there: an earlier launch has finished. The runner ends with an error and leaves the file as it is.
     - It is a second launch when `launched`, `hooks`, `executor.out` or a `lane.pid` of a runner that has ended is there; one of them is enough. Every runner, older ones included, makes its copy of the Git hooks in `hooks` before it touches a tree, and opens `executor.out` right before it starts the builder. It removes neither. It does remove `lane.pid` when SIGTERM ends it, and a builder can remove `hooks`.
     - It is a third launch when `launched-again` is there too. The runner ends with an error.
     - A second launch without `--next-worktree`, which means that an older tracker wrote the command, ends with an error.
     - A new worktree whose path exists already is an error.
     - Each of these errors names `reset_lane`, and the one for a finished result names `record_lane_iteration` too. None of them changes a tree or a ref. `result.json` gets the error only when no `result.json` is there, so that `reset_lane` accepts the lane.
   - Otherwise, before it changes a tree or a ref, it creates `launched` (a second launch also `launched-again`).
   - A run with `review_contract_version` 0 uses the same output folder again after a reset. `assign_lane_iteration` then removes all these traces there, as it removes `result.json` today.
   - It takes a new worktree for one of three reasons: `--after-interrupt`, a second launch, or a tip of the lane's branch that is not `--recorded-head`. A branch that does not exist yet is no reason. A first launch uses the offered path. A second launch uses that path with `-again` at its end and the backup ref with `-again` at its end. Without a reason the runner uses `--worktree` as today.
   - It writes the worktree that it uses to `result.json` as `worktree`, and with a reason also `moved`: the reason and the recorded head, in an error result too once they are known.
   - `moveBranchBack` (test lifecycle) runs after the lane has been moved, and only on the tree that this try uses.
   - `prepareWorktree` makes the new tree as for a first try, with `--force`: setup runs again, and a conflict lane starts its merge again.

   *`lane-retry.mjs`* exports one function for the move, with the function that runs Git as a parameter:
   - In `git worktree list --porcelain -z` of the main repo it finds the worktrees that have the lane's branch checked out, and those whose own folder names it in `rebase-merge/head-name`, `rebase-apply/head-name` or `BISECT_START`. When one is outside the build's own worktrees folder, such as the main checkout, it ends with an error that names the path and changes nothing.
   - It finds each such worktree's own folder below the repo's common Git folder by comparing the `gitdir` files with the path, removes these two folders and `BISECT_*` there, and detaches it at the branch's tip with `git --git-dir=<that folder> update-ref --no-deref HEAD <sha>`, started from the main repo. It never starts Git in the old tree and never reads that tree's `.git` file.
   - It reads the tip again, so that a commit made in between counts. When the tip is not the recorded head, it creates the backup ref with the tip, and then moves the branch to the recorded head, each with the expected old value. When the branch has moved in between, the command fails and the try ends with an error.
   Failure invariant: at every moment, each commit that the lane's branch held is reachable from the branch or from a backup ref, and the main checkout's `HEAD`, index and files are as before.
   Failure sweep: `node --test plugins/spec-workflow/review-tracker/test/lane-fresh-tree.test.mjs`

   *What the tracker takes over*
   - One function says which worktree a lane has: for a lane whose try is not recorded yet, the `worktree` of its `result.json` when that is the lane's current path, the path offered to this try or that path with `-again`; in every other case the lane's current path. A result with any other path is refused when it is recorded. `implRuntimeTarget`, `rerun_lane_checks` and `record_lane_iteration` use this function before they read anything from the lane's tree. So a claim check before the record looks at the right tree too.
   - `record_lane_iteration` stores the path as the lane's worktree, and the lane's history gets a row with the old and the new path and the reason.
   - `rerun_lane_checks` leaves out the four new arguments and sets `--worktree` to the lane's worktree.
   - The lane's history gets a row with ref and commit for each ref under `refs/spec-ralph/dropped/<run8>/<lane>/` that it does not hold yet. This happens when a try is assigned, when one is recorded and when the run is closed, with one `git for-each-ref` for each repo of the run.

   *Cleanup and texts*
   - The close result and the report name every worktree of every lane that is still on disk, old ones included, with its lane, as things to remove.
   - The check for leftovers before a new build finds worktrees by their branch. It now also reports a detached one named `L-<number>` in the repo's own `.spec-ralph/worktrees` folder, without running Git in it.
   - `cycle-health.mjs` counts a lane's current, old and offered worktrees, and the twin and mutation folders beside the current one, as its own.
   - The texts of `reset_lane` and `set_run_executor` that say "same worktree" say what now happens. The skill says briefly that a lane can have several worktrees, where the cleanup list and dropped commits are, and what a refused launch needs.

   *Code that the guards cover*
   - The guards KI-2, KI-14 and KI-20 are bound to ranges of `server/impl.mjs`, listed in the `Coverage.json` files under `.claude/specs/*.guards/`. This step changes no line inside such a range, for example the rows that set the lane's status in `record_lane_iteration`. Their line numbers move; step 2 writes the new ones.

   *Tests*
   - `lane-fresh-tree.test.mjs` holds AC-1, `lane-relaunch.test.mjs` holds AC-2, and `lane-ordinary-retry.test.mjs` holds AC-3, which also passes on the base commit: its builders write down the folder they run in, and it reads nothing that this step adds. All three drive the real tracker and the real runner through the commands that the tracker returns.
   - `lane-relaunch.test.mjs` imports nothing that this step adds, so that the same file also runs on the base commit, where P-2.1 fails because the late file is in the commit (R-2).
   - Two existing files pin what this change replaces. Only the assertions named here change:
     - `temporary-tests.test.mjs`: four calls of `git log --all` ask whether a commit holds a reviewer's stored test after a try was stopped. They ask it of the branches now (`--branches`), because a backup ref, which is local and never merged or pushed, keeps the commits of a stopped try. And `fixedBefore` in P-5.1 becomes empty: the fix that a stopped try of T-5, T-6 or T-7 had committed is no longer on the branch when the next try starts, so the stored test fails there before the fix, as for the other lanes.
     - `same-path-tests.test.mjs`: `interruptedTry` brings other bytes to a test's path in the commit of a stopped try and expects the next try to find them. Such a commit no longer stays on the branch. The tries that bring these bytes end by themselves and are recorded instead, so that every refusal and credit that the file asserts stays asserted.
   - A builder that lives on waits at most 60 s for a file of a later builder, writes its late files and ends. The later builder waits for them, so that no test depends on a sleep.

   Acceptance condition: after the audit's reproduction and after a second launch without a reset, the commit holds only the later try's files.
   Falsifying example: the late file is in the later try's commit.

2. **Release: versions, notes and docs.**
   Depends on: step 1
   Files: `plugins/spec-workflow/plugin.json`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `plugins/spec-workflow/.codex-plugin/plugin.json`, `plugins/spec-workflow/.antigravity-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/server/package.json`, `plugins/spec-workflow/review-tracker/server/package-lock.json`, `plugins/spec-workflow/README.md`, `plugins/spec-workflow/review-tracker/README.md`, `plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md`, `docs/development.md`, `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`, `.claude/specs/build-close-fixes.guards/KI-2/Coverage.json`, `.claude/specs/build-close-fixes.guards/KI-2/EarlierFlag.tla`, `.claude/specs/monotonic-gate-convergence.guards/KI-2/Coverage.json`, `.claude/specs/monotonic-gate-convergence.guards/KI-2/Settle.tla`, `.claude/specs/monotonic-gate-convergence.guards/KI-14/Coverage.json`, `.claude/specs/monotonic-gate-convergence.guards/KI-14/Converge.tla`, `.claude/specs/monotonic-gate-convergence.guards/KI-20/Coverage.json`, `.claude/specs/monotonic-gate-convergence.guards/KI-20/Attest.tla`
   Builds on: `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`, `plugins/spec-workflow/README.md`, `plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md`, `docs/development.md`
   Effects: none
   - Plugin 0.54.1 and review-tracker 1.53.1 in every place that holds the current version. The skills keep 1.53.0 as their minimum: they need nothing new. The version test therefore reads two tracker versions, the current one and the skills' minimum.
   - Release notes in the style of the earlier ones, in generic words: when a lane gets a new worktree, where dropped commits are and how to read them, that old worktrees stay until they are removed and where they are listed, that a second launch can be refused and that `reset_lane` is the answer, also for a command of an older version that was launched before the update. They tell the reader to start a new session after the update, because an older session can go on with the older runner, which does not refuse.
   - Release notes and `KNOWN-ISSUES.md` list the four open items in plain words: (1) a try that ends normally can leave a hidden process, and its late file can be in the next iteration's commit without any sign; (2) a builder whose runner was killed goes on running and costs money, and can hold the lane's port or write into its QA folder, or into the logs and test reports of a try that is launched again; (3) the agy, grok and muse companions can end an unrelated process that has the same inherited tag; (4) the Rex cleanup at a close can end an unrelated process that got a recorded process id. Both texts say that items 1, 3 and 4 must never happen, and that they stay open until a later release because the earlier versions have them too and this one does not make them worse.
   - The line numbers in the four `Coverage.json` files and in the `mirrors:` comments of the four models follow the code that step 1 landed, as in the 0.54.0 release. Nothing else in them changes. The check of this step has a test that fails while a line number is stale. The model checker runs later, in R-3.
   - `plan-citation-docs.test.mjs` also asserts that the 0.54.1 release notes and `KNOWN-ISSUES.md` each hold one fixed phrase of each of the four open items, and that the release notes name `reset_lane`.
   - The tracker README says in a few sentences how a lane is moved to a new worktree. `docs/development.md` names the new module and the three test files.

   Acceptance condition: one plugin version and one tracker version everywhere, and the four open items in the release notes and in the known issues.
   Falsifying example: the root `plugin.json` still says 0.54.0.

## Critical files

`plugins/spec-workflow/review-tracker/server/impl.mjs` and `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs` are written by step 1 only.

Indirect consumers: `bin/wave-merge.mjs` uses `runMain` and `takePidfile` too; the look at an earlier launch is the lane runner's alone and does not change the merge runner. `bin/twin-run.mjs` and `bin/mutation-run.mjs` name their throwaway folders after the worktree that they are given. `bin/dispatch.mjs` launches the stored command again and is not changed: a refused launch leaves an error result, which it treats as a failed lane. The attester's command, the cheat list and the plan-hold check read `lane.worktree` after the record.

## Reused utilities

`git` and `branchExists` of `bin/lane-iter.mjs`; `git` with `allowFail` of `server/impl.mjs`; `createNewRulesBuild`, `makeRepo`, `installFakeDocker` and `drivers` of `test/helpers/realign.mjs`. A test file that uses `setupTestEnv` restores `NODE_TEST_CONTEXT` before it registers a hook or test, as `test/build-loop-e2e.test.mjs` does; otherwise the runner reports no test names and its wrong answers cannot be checked. Each test's name starts with the id of its pin.

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/lane-fresh-tree.test.mjs` |
| AC-2 | 1 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/lane-relaunch.test.mjs` |
| AC-3 | 1 | [regression_check] [new] `node --test plugins/spec-workflow/review-tracker/test/lane-ordinary-retry.test.mjs` |
| AC-4 | 2 | [regression_check] [extends] `node --test plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs` |

AC-2's check is the failing test of the bug fix: on the base commit it fails at P-2.1, because the second launch's commit holds the late file, and it passes on the finished code. AC-4's clause is judged by a reviewer; its command checks the versions, the guards' line numbers and that each open item is named.

## Pins

- P-1.1 [AC-1.E1, AC-1.E2] the audit's sequence: try 1's runner alone is killed while its builder runs, then `reset_lane`, then try 2, during which the first builder writes `src/late.txt` by its relative and by its absolute path: try 2 ends with 0 in another folder, no commit of the lane's branch holds `src/late.txt`, the tip holds try 2's own `src/f1.txt`, the lane's check ran on it and passed, `record_lane_iteration` succeeds, and the reviewer's command that `assign_lane_attest` then returns starts in the new folder
  Wrong answer: try 2 runs in the same folder, and its commit holds `src/late.txt`
- P-1.2 [AC-1.E1, AC-1.E3] the same when try 1's builder had committed `src/early.txt` on the lane's branch before the kill: after try 2 no commit of the branch holds it, `refs/spec-ralph/dropped/<run8>/<lane>/<attempt>` of try 2 names the commit that does, and the lane's history holds that ref with its commit, and the old and the new path; `git worktree list --porcelain` shows the old path as detached; then the first builder, which still lives, commits `src/late-commit.txt` in the old folder, and the lane's branch, every other branch and the main checkout are as before
  Wrong answer: the branch holds `src/early.txt`, and there is no backup ref
- P-1.3 [AC-1.I1] before and after P-1.1 and P-1.2 the main checkout has the same bytes in `.git/HEAD`, in `.git/index` and in every file outside `.git` and the build's own folder, its `HEAD` resolves to the same commit, and the list of all local branches with their commits, a second branch of the operator with a commit of its own included, is the same except for the lane's own branch
  Wrong answer: the main checkout's `HEAD` holds a commit id
- P-1.4 [AC-1.E1, AC-1.E3] a recorded first iteration, then an interrupted second one whose builder committed and then left the tree in the middle of a `git rebase --apply` of the lane's branch, which would take the branch back at its end also after the branch was moved: the next try ends with 0, its branch holds the first iteration's file and starts at the head that it reported, and the backup ref names the second one's commit; then `git rebase --continue` in the old folder ends with an error, the lane's branch is as before, and `git worktree list --porcelain` shows the old folder as detached
  Wrong answer: the next try starts at the commit that the lane was made from
- P-1.5 [AC-1.E1, AC-1.E3] try 1 ends by itself with a failed check and is recorded; then a process of the test commits `src/foreign.txt` in the lane's tree: the next iteration runs in another folder, no commit of the branch holds the file, and a backup ref in the lane's history names the commit that does; the process had also left the tree in a `git bisect` of the branch with a commit in the middle checked out, and `git bisect reset` in the old folder afterwards leaves the lane's branch as it is and the old folder detached
  Wrong answer: the lane's branch holds `src/foreign.txt`, because only an interrupt leads to a new worktree
- P-1.6 [AC-1.E3] the runner of that next iteration is killed after its builder has committed `src/second.txt`, so that it never reported: after the try that follows, one backup ref names the foreign commit and another one the builder's commit, and the lane's history holds both
  Wrong answer: the lane's history holds only the ref of the last try
- P-1.7 [AC-1.E4] try 1 is recorded, a process of the test commits `src/foreign.txt` on the lane's branch, `reset_lane` returns the task, and the next assignment makes another lane: that lane's branch starts at the head that try 1 reported, no commit of it holds the file, and its history names the earlier branch and the commit that was left out
  Wrong answer: the new lane's branch holds `src/foreign.txt`
- P-1.8 [AC-1.E2] a try in a new worktree ends with a failed check; `rerun_lane_checks` with `accept_unclassified` returns a command; it ends with 0, its check ran in the new worktree (the check writes down its folder), and the try is recorded afterwards
  Wrong answer: the rerun's check runs in the old folder
- P-1.9 [AC-1.E2, AC-1.I1] a dispatched try is reset before its runner was started, so that its worktree was never made, and an empty folder stands at its path: the next try ends with 0 in the offered new folder and commits its own file, the old folder is still empty, and the main checkout is as before
  Wrong answer: the next try runs in the old folder
- P-1.10 [AC-1.E3, AC-1.I1] the move, called in the test's own process with a Git function that fails at its n-th call, once for each call that the move makes: after each failure, and again after a second move with the real Git function and another backup ref, the commit that the branch held is reachable from the branch or from a backup ref; after the second move the branch is at the recorded head, and the main checkout's `HEAD` and index are as before; the test also asserts that every injected failure was reached
  Wrong answer: after a failure between the two ref changes the commit is reachable from no ref, because the branch is moved first
- P-1.11 [AC-1.E5] a try that has moved its lane is killed before it reports, and the build is closed as `aborted`: the close result and the report name as things to remove exactly the worktrees of the lane that are on disk, the old one and the one that the killed try made
  Wrong answer: the worktree that the killed try made is missing, because the list is built from recorded tries only
- P-1.12 [AC-1.E2] after a try in a new worktree has ended and before it is recorded, `start_deployment` for the lane names the head that the try reported, and the folder that it takes its copy from is the new worktree
  Wrong answer: it takes its copy from the old worktree
- P-2.1 [AC-2.E1] a lane's first try, whose builder has made no commit: its runner alone is killed while the builder lives on, and no `reset_lane` is called; the command that `impl_status` gives back is the first one and holds no `--after-interrupt`; it is launched again, and during that launch the first builder writes `src/late.txt` by its relative and by its absolute path: the second launch ends with 0 in another folder, the head that it reports holds its own `src/f1.txt`, no commit of the lane's branch holds `src/late.txt`, and `record_lane_iteration` succeeds
  Wrong answer: the second launch runs in the same folder, and its commit holds `src/late.txt`
- P-2.2 [AC-2.E1] the command of a try that follows a reset is launched, so that it already uses a new worktree; its runner is killed after its builder has committed `src/early.txt`, and the command is launched again: the second launch ends with 0 in a third folder, no commit of the branch holds `src/early.txt`, and a backup ref names the commit that does; `git worktree list --porcelain` shows the second folder as detached; then its builder, which still lives, commits `src/late-commit.txt` there, and the lane's branch is as before
  Wrong answer: the second launch ends with an error, because its new worktree exists already
- P-2.3 [AC-2.E2] the runner of a second launch is killed too, and the command is launched a third time: it ends with an error that names `reset_lane`; every ref of the repo with its commit, the list of worktrees, and the files in every worktree of the repo are as before; `reset_lane` then accepts the lane
  Wrong answer: the third launch runs in the folder of the second one
- P-2.4 [AC-2.E2] the same command without the new arguments and without the file `launched`, as an older tracker and an older runner leave it, after a launch whose runner was killed: it ends with an error that names `reset_lane`, and every ref with its commit, the list of worktrees and the files in every worktree of the repo are as before
  Wrong answer: the launch runs in the same folder and commits
- P-2.5 [AC-2.E3] a try has finished and is not recorded, and its command is launched again: the launch ends with an error, `result.json` has the same bytes as before, and `record_lane_iteration` records it
  Wrong answer: `result.json` is gone or holds an error
- P-2.6 [AC-2.I1] before and after P-2.1 to P-2.4 the main checkout has the same bytes in `.git/HEAD`, in `.git/index` and in every file outside `.git` and the build's own folder, and its `HEAD` resolves to the same commit
  Wrong answer: the main checkout's `HEAD` holds a commit id
- P-2.7 [AC-2.E2] the same as P-2.4 when the first runner was ended by SIGTERM, so that it has removed its `lane.pid` and left no `result.json`, and its builder had removed the folder `hooks`: the second launch ends with an error that names `reset_lane`, and every ref with its commit, the list of worktrees and the files in every worktree of the repo are as before
  Wrong answer: the launch runs in the same folder, because neither `lane.pid` nor `hooks` is there
- P-3.1 [AC-3.E1] after a try that ended by itself with a failed check and was recorded, the next iteration uses the same folder, and the setup command, which appends a line to a file outside the repo, has run once in all since the lane was assigned
  Wrong answer: the setup command has run twice
- P-3.2 [AC-3.E1] the same after a try whose checks passed and whose reviewer answered PARTIAL
  Wrong answer: the next iteration uses another folder
- P-3.3 [AC-3.I1] a lane whose command has none of the new arguments, as an older tracker wrote it, and was not launched yet: it runs to its end with exit 0 in the lane's folder, is recorded, and the lane gets its next iteration
  Wrong answer: the try ends with an error that names `reset_lane`
- P-4.1 [AC-4.E1] the release notes and the known issues name the four open items; the release notes say that the first one can still put a foreign file into a commit, say that items 1, 3 and 4 stay open because earlier versions have them too and this one does not make them worse, and say that a second launch can refuse and that `reset_lane` is the answer
  no twin: a text, which a reviewer judges

## Verification

One file per command. These are the existing tests nearest to the changed code. The whole suite is never run.

- [regression_check] `node --test plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs`
- [regression_check] `node --test plugins/spec-workflow/review-tracker/test/build-effect-surface.test.mjs`
- [regression_check] `node --test plugins/spec-workflow/review-tracker/test/mutation-isolation.test.mjs`
- [regression_check] `node --test plugins/spec-workflow/review-tracker/test/schema-and-protocol.test.mjs`

## Verification profile

Profile: bug-fix
- failing-before: AC-2
- passing-after: AC-2

## Receipts (run once, by hand)

- R-1, on the final code, on macOS, with `REVIEW_TRACKER_REX=0`: `node .spec-ralph/repro/repro.mjs "$PWD/plugins/spec-workflow/review-tracker" kill` (the audit's case) and `node .spec-ralph/repro/repro4.mjs "$PWD/plugins/spec-workflow/review-tracker" <plain|real>` (the second launch without a reset; `real` uses the real Claude companion with a fake CLI). Git ignores the scripts. On the base commit all three end with 1, because the late files are committed. On the final code both variants of `repro4.mjs` end with 0. `repro.mjs kill` also asks that no builder lives after the reset, which this plan does not promise; there the second try's commit must hold no late file. For each of the three runs the late file must also stand in the old folder; otherwise the run shows nothing and is done again.
- R-2: `lane-relaunch.test.mjs` is copied into a throwaway checkout of the base commit and run there once: P-2.1 fails at the assertion about `src/late.txt`, not at an import. On the final code the file passes. `lane-ordinary-retry.test.mjs` is copied into the same checkout and run there once too: all its tests (P-3.1 to P-3.3) run and pass, without any file of step 1.
- R-3, on the final code: refresh the guards KI-2, KI-14 and KI-20 and the coverage of KI-2 of `build-close-fixes`, as after earlier builds, because they cite lines of `server/impl.mjs`. It runs the model checker with the local files named under Service status and the repo's own code, and may take one paid Codex review for KI-20, only when the refresh leaves open changes, at most once. Afterwards `connected-guards-current.test.mjs` and `mutation-connected.test.mjs` pass.
- R-4, on the merged head of step 1 and before the build is closed: each existing test file that resets a lane and launches a real try runs once, two at a time, none of them at every merge because of their length. These are `same-path-tests` and `temporary-tests` (about 65 s each on the base commit, all tests pass there), `accepted-test-flags`, `build-loop-governance-e2e`, `handover-allowed`, `handover-closings`, `handover-refused`, `review-rule`, `same-path-proposed-handover`, `twin-iteration` and `twin-report`. A failure is fixed in the next wave. The whole suite is not run.
- R-5, before the branch is reported: every added line is searched for company names, ticket ids, emails, home paths and personal details, with a word list kept outside the repo.

## Known limits

- A conflict lane merges the branch of another lane by its name. A commit that somebody puts on that branch after its review comes along. Today's code does the same.
- `prepareWorktree` runs `git worktree prune` for the whole repo, as today.
- A session whose tracker was started before the update goes on without the new arguments. Its first launches run as today, and a second launch without a reset is refused when the new runner stands in its folder; an older copy of the runner does as before. The release notes ask for a new session.
- The four open items of step 2.

## Review record

- Run `r-e2a66ec3-2f9c-4161-b1f9-d52b81d34c73`, mode adversary, two cycles of two, both with strategy review. Codex `gpt-6.2-sol` high (verify), Claude `claude-fable-5-2` high (discover, blind, the same vendor as the plan's author). Two lanes, so fewer than three. Cycle 2 reviewed the changes only.
- Gate OPEN on `ce1112ff4d47bed8eba31536792526dd28a36b76a80def1e7480568f40cdd100`. The operator's go of 2027-01-01 was: the build starts if the gate opens.
- Cycle 1: nine must-fixes (F-001 to F-009), fixed and attested FIXED. Cycle 2: the blind lane said SHIP; Codex reported four (F-019 to F-022), all about tests and plan text, fixed and attested FIXED by Codex, F-022 after two PARTIAL answers.
- Not blind-reviewed, because the cap left no cycle: the fixes of F-019, F-020, F-021 and F-022, and of F-027 (a builder killed in the middle of a rebase or bisect; attested FIXED after one PARTIAL answer).
- The other MINOR findings and notes with a text change (F-010 to F-015, F-017, F-018, F-023, F-024, F-026, F-028 to F-030) were fixed and not attested.
- Late findings: none. Rejected findings: none. No lens ran in the author's session.
- Two service rows (Docker, TypeSafe) read "not known" at the approval. The operator answered during the build; the rows were changed after the build closed.
- Known issues: `.claude/specs/lane-fresh-tree.known-issues.md`, 9 entries at the approval, 18 after the build.

## Build record

- Closed `complete` on 2027-01-02 after three waves, on `e61862a49976`. All three wave gates were OPEN, with no must-fix.
- Step 1 took four tries. Codex sent the first three back because parts of the design or of the pins were missing, and accepted the fourth.
- One reviewer's test, `lane-legacy-replay.test.mjs`, was deleted on the operator's decision: other tests cover its pins.
- The operator allowed step 2 to change `server/package-lock.json`: only the tracker's own version, in two places.
- R-1: on the final code the second try's commit holds only its own file in all three runs, and the late files stand in the old folder. `repro.mjs kill` still ends with 1, because its builder lives on after the reset (KI-2).
- R-2: on the base commit P-2.1 fails at the assertion about `src/late.txt`; `lane-ordinary-retry.test.mjs` passes there.
- R-3: the three guards agree with the code and passed again; KI-20 took the one paid review. Both guard tests pass.
- R-4: all eleven files pass, run with an empty home folder (KI-10).
- R-5: no private detail in the added lines.
- After the gate only the status line and this record were added.
