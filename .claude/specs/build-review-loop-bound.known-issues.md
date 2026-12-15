# Known issues: Bound the build review loop
> Plan: `.claude/specs/build-review-loop-bound.plan.md`; review run r-e0668b86-b597-4cce-a6d8-f5a5cd0e5a79

Edge cases the review rated EDGE: they ship, and are fixed when they show up.

## KI-1 Executor aborts a conflicted integration merge (F-004)
- Status: open
- Trigger: a returned task's integration merge conflicts and the executor runs `git merge --abort` (or resets) instead of resolving it.
- Signal: the lane's `changed_files` lists deletions of files that earlier merges added; `integration.conflicted: true` on the same iteration.
- Fix: fail the iteration when `integrate_from` is not an ancestor of the lane head (`git merge-base --is-ancestor`).
- Evidence: E-4a34fc52f975a8b6740a370fd3f91bea (lane-iter has no ancestor check). A clean merge is committed before the executor (D6), so only the conflicted case is open.

## KI-2 STAKES exemption covers acceptable-to-ship lines (F-005)
- Status: open
- Trigger: an attester rates a block EDGE and cites a Stakes bullet from "Acceptable to ship and fix later".
- Signal: a kept reproduction whose CITES quotes an "Acceptable to ship" line.
- Fix: exempt from the EDGE filing only quotes from the "Never acceptable" bullets.
- Evidence: E-fa71ae0337f801e9aeb67a7bd98805c2 (`stakesLines` returns acceptable-to-ship bullets).

## KI-3 Returned conflict-repair task gets no integration merge (F-019)
- Status: open
- Trigger: a merge-conflict repair task (`conflict_branch` set) returns, and the integration head moves before its next lane.
- Signal: deletions of earlier-merged files in that lane's `changed_files`.
- Fix: apply the `--integrate` merge to a continuing repair branch too.
- Evidence: E-d2a00692784d42ef203daf7fd16f43ce.

## KI-4 Vendored staging picks up nested or pre-staged node_modules (F-029)
- Status: open
- Trigger: an install creates a nested `node_modules` under a vendored tree, or the executor pre-stages a file under a new `node_modules`.
- Signal: a lane commit has a file whose own `node_modules` directory had no files at HEAD.
- Fix: apply the vendored eligibility per file's own `node_modules` directory, including already-staged files.
- Evidence: E-bf8d232eb743e9d182cd8deabde0b056.

## KI-5 Setup commands run on a conflicted integration tree (cycle 3, claude-blind D5)
- Status: open
- Trigger: the integration merge conflicts on a file a setup command reads (package.json, a lockfile).
- Signal: repeated "environment setup failed; baseline and executor were not run" on a lane whose result has `integration.conflicted: true`.
- Fix: skip or defer setup while a merge is unresolved and run it after `commitWork` concludes the merge.
- Evidence: E-82e17f71ad9e20dc5f3e3d96d710b7d8. The paused build has no `setup_cmds`.

## KI-6 Conflict repair of an accepted lane merges the moved branch (cycle 3, codex V35)
- Status: open
- Trigger: an accepted branch moves after assignment and the pinned `accepted_head` conflicts in the wave merge.
- Signal: the repair worktree's `MERGE_HEAD` is not `accepted_head`, or the next assignment refuses because the lane ref moved.
- Fix: carry `accepted_head` into conflict repair as the merge target, keeping the branch name for tracker identity.
- Evidence: E-51b8459cb94c922ca23badc529b2abc0.

## KI-7 Accept uses proof for a check replaced after the iteration (cycle 3, codex V36)
- Status: open
- Trigger: a gate-finding task returns, the wave gate is recorded, and the operator replaces the finding's check before calling `accepted`.
- Signal: the task is accepted on the old command's result and receipt; the replacement first runs at the wave merge.
- Fix: refuse `accepted` when a mandatory check definition changed after the recorded iteration.
- Evidence: E-6ad151813e5a522dc780fc3d876fed4d.
