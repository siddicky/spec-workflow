# A new try never commits what an interrupted try writes late
> Status: APPROVED by user on 2027-01-01

## Goal

When a lane's runner is stopped or dies before its try is recorded, the next try of that lane, or a second launch of the same command, never commits writes that it did not make.

This is plan 1 of 2. It keeps late writes out of the next commit. It does not stop the processes that write them; that is plan 2 (`lane-orphan-writes.md`, approved earlier and kept as its starting point).

**One case that must never happen stays open until plan 2.** A try that ends normally, with nothing killed, can leave a hidden process in the lane's worktree. What that process writes later can still be in the next iteration's commit, without any sign. This spec does not close that case. Two rare cases in which the plugin ends a process that the lane did not start stay open too. See "Known issues that ship".

## Project state

- Work: existing. A change to the lane runner and to the tracker's lane assignment and record, in plugin 0.54.0 (review-tracker 1.53.0), base `137b4cc4`.
- What exists that the change must fit (paths relative to `plugins/spec-workflow/review-tracker/`):
  - A lane has one worktree, `worktrees/L-n`, and one branch for all its tries (`server/impl.mjs:8750-8780`).
  - A try after an interrupted one gets a new output folder, and the same worktree and branch (`server/impl.mjs:8790-8793`). `prepareWorktree` resets that tree to the branch's tip (`bin/lane-iter.mjs:1777-1797`).
  - `reset_lane` ends what `lane.pid` and `child.pid` name, and says that the next try runs "in the same worktree" (`server/impl.mjs:13025-13036`).
  - The tracker keeps the launch arguments of a try. `impl_status` builds the command from them again, and an unattended build's dispatcher launches it when the lane counts as running and no runner or builder of it lives (`bin/dispatch.mjs:488-505`).
  - `rerun_lane_checks` copies the stored launch arguments, the worktree included (`server/impl.mjs:12739-12744`).
  - A lane that goes on from an earlier lane of its task starts at the tip of that lane's branch (`server/impl.mjs:8758`).
  - The runner takes `lane.pid` in its output folder and removes it when it ends. A runner that is killed leaves it there (`bin/lane-iter.mjs:253-280`).
- Limits:
  - Nothing new is signalled. `reset_lane`, an abort, a close and the companions end the same processes as today.
  - No Git command runs inside an old worktree. The operator's own checkout is never written.
  - No new npm package. No change to the tracker format. `bin/check-delta.mjs` stays as it is.
  - Open builds go on.
  - Guards KI-2, KI-14 and KI-20 cite line numbers of `server/impl.mjs`; renew them when lines move.

## Fact base

- Codebase: single repo, this one.
- Research (verified by running the real tracker and the real lane runner of `137b4cc4` on macOS, with fake builders and no model call):

| What happened | Late file committed on today's code |
|---|---|
| The audit's case: runner killed while the builder runs, `reset_lane`, next try | **yes** |
| F-064, plain builder: runner of the first try killed, the same command launched again without a reset | **yes**, both late files |
| F-064, real Claude companion with a fake CLI that ends by itself and leaves a detached shell: same sequence | **yes**, both late files |
| Runner gets SIGTERM | no |
| Nothing killed: the builder ends by itself and leaves a detached `/bin/sh` | **yes**, in iteration 2. Not closed by this spec |

  In both F-064 runs the command that `impl_status` gave back was the first try's own, the dispatcher's conditions for launching it again held, and the second launch ended with 0 in the same folder. The dispatcher itself was not run; the script checked its conditions and launched the command.
- Research (verified with plain Git in a throwaway repo): the old worktree was detached through its own folder under `.git/worktrees`, the branch went back to its base, and a new worktree took the branch, all while a writer lived on in the old one. The writer then wrote a file and committed it there. The branch held only the new try's file, the earlier commit was reachable from the backup ref, and the main checkout's `HEAD` and index were unchanged.
- Research (verified by a run of the function that the close calls, with one throwaway process): the Rex cleanup at a close takes a recorded process id without comparing its start time. A record with a start time of 2001 and the id of an unrelated process ended that process.
- Research (read from the code, not run): a builder can commit on the lane's branch itself, and the next try then starts from that commit. A lane keeps one port and one QA folder for all its tries. A second launch of the same command writes its logs and test reports into the first launch's output folder.
- User: the audit's reproduction as the acceptance test, the backup ref, the reset of the branch also after a normally finished try, the F-064 path, the split and the place of the hidden-process case are the operator's decisions of 2027-01-01.

## Locked decisions

| # | Decision | Round | Why |
|---|---|---|---|
| S-1 | The next try gets a new worktree when the last try was interrupted, when the same command was launched before, or when the lane's branch holds a commit that no recorded try made. Every other iteration keeps its tree. | R1, split | A writer that lives on then writes into a folder that nothing commits from. A new tree for every try would repeat setup each time. |
| S-2 | The old worktree stays on disk with a detached `HEAD` until the build is cleaned up. The close and the report name it. | R1 | A leftover `git` call in it must not act on the enclosing repo. |
| S-3 | With a new worktree, the lane's branch goes back to the last head that a recorded try reported. Commits that this drops are kept first under a backup ref named for the lane and the try, and the lane's history names the ref, also when the try that wrote it never reported. | R1 | A commit by a killed builder is a write that the next try did not make. Nothing may be lost silently. |
| S-4 | A new lane that goes on from an earlier lane of its task starts at that lane's last recorded head. | R1 | Otherwise an unrecorded commit passes to the new lane. |
| S-5 | A launch that cannot get a clean worktree refuses with an error that names `reset_lane`. It changes no tree and no ref, and keeps a result that an earlier launch left. This holds for a third launch of one command, and for a command of an older version that was launched before. | F-064, F-078, F-080 | It is better to ask for a reset than to commit in doubt. |
| S-6 | This change adds no signal to any process, and changes none that exists. | split | That is plan 2. So this change cannot stop a wrong process. |
| S-7 | The known-issues file and the release notes list the four open items below in plain words. | split | The operator has to know what is not closed. |

## Alternatives considered

| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Both halves in one plan | Closes everything at once, but five review cycles ended with the gate held, each time on text that the last fixes added | Rejected | split |
| This half, with the hidden process after a normal end | Closes the last never-acceptable case now, but must tell a hidden writer from a reviewer that is still open, which brings back part of the process handling | Rejected, first step of plan 2 | split |
| This half alone | Closes the audit's defect with two steps and no new signalling; four items stay open | Chosen | split |
| Leave as is | No code, but the wrong commit is silent | Rejected | R1 |

## Unconfirmed assumptions

None

## Assumptions

None

## Environment

None: the change runs on the developer's machine with Node and Git, which the plugin already needs. No variables, grants, secrets or migrations.

## Acceptance criteria

AC-1 The audit's reproduction, as a regression test: try 1's runner is killed, the lane is reset, try 1's builder writes a file late, try 2 runs. Try 2's commit holds only try 2's files. It also holds when try 1 had committed on the branch: those commits stay reachable under the backup ref, and the lane's history names it.
```contract
ac: AC-1
requires:
  R1: "an interrupted try whose builder writes a file, or has made a commit, that the next try did not make; or a commit on the lane's branch that no recorded try made"
ensures:
  E1: "no commit on the lane's branch after the next try holds that file or that commit"
  E2: "the next try's own files are committed in a new worktree, and its checks, a rerun of its checks and its record use that worktree"
  E3: "commits that the branch no longer holds are reachable from a backup ref named for the lane and the try, and the lane's history holds that ref, also when the try that wrote it was killed before it reported"
  E4: "a new lane that goes on from this lane starts at the last recorded head, without that commit"
  E5: "the close of the build lists the old worktree among the things to remove"
invariants:
  I1: "the operator's own checkout and every branch other than this lane's are unchanged"
assumes: []
```

AC-2 The same command launched again without a reset, also for a lane's first try, does not commit what the first launch's builder writes late.
```contract
ac: AC-2
requires:
  R1: "a launched command whose runner died before its try was recorded"
ensures:
  E1: "a second launch of that command runs in a new worktree, also when nothing else points to an earlier launch, and its commit holds only its own files"
  E2: "a launch for which no unused worktree was offered, such as a third one or one of a command that an older version wrote and launched, ends with an error that names reset_lane, and changes no tree and no ref"
  E3: "a launch that finds the finished, unrecorded result of an earlier launch ends with an error, and that result can still be recorded"
invariants:
  I1: "the operator's own checkout is unchanged"
assumes: []
```

AC-3 Ordinary work stays as it was: an iteration after a recorded one keeps its worktree and does not repeat setup. Cannot fail on today's code; it is a regression check.
```contract
ac: AC-3
requires:
  R1: "a recorded try, and a lane branch that stands at the head that this try reported"
ensures:
  E1: "the next iteration uses the same worktree and runs no setup command"
invariants:
  I1: "a command that an older version wrote and that was not launched yet runs to its end, is recorded, and its lane gets its next iteration"
assumes: []
```

AC-4 The operator can read what is not closed. Text only, so a reviewer judges it.
```contract
ac: AC-4
requires: {}
ensures:
  E1: "the release notes name the four open items of this spec, say that the first one can still put a foreign file into a commit, and say that a second launch can refuse and that reset_lane is the answer"
invariants: {}
assumes: []
verify: {E1: review}
```

## Stakes

- Never acceptable: a commit that holds writes of an earlier try without any sign; a signal to a process that the lane did not start; a change in the operator's own checkout.
  - Accepted by the operator until plan 2 ships, because today's code has them too and this change does not make them worse: (a) a try ends normally and leaves a hidden process, and what that process writes later is in the next iteration's commit; (b) an agy, grok or muse companion ends an unrelated process that has the same inherited tag; (c) the Rex cleanup at a close ends an unrelated process that got the process id of a lane window that had ended.
- Routine scale and workflow: 1 to 8 lanes at once, several builds on one machine, macOS first, Linux in containers. A lane is stopped or dies a few times in a build.
- Acceptable to ship and fix later: a left process that writes outside the lane's worktree; an old worktree that stays on disk until cleanup; setup that runs again after an unclean end; a launch that asks for a reset although the tree was clean.
- Moves money or ownership: no
- Owner of money, compliance and trust and safety: the operator

## Known issues that ship

These four are open until plan 2 ships. The known-issues file and the release notes list them.

| # | What stays open | How it shows |
|---|---|---|
| 1 | **Never acceptable, and still possible:** a try ends normally and leaves a hidden process in the lane's worktree. What it writes later can be in the next iteration's commit. | A file in an iteration's commit that its builder did not write. |
| 2 | A builder whose runner was killed goes on running and costs money. It writes into its old worktree, but it can still hold the lane's port, or write into the lane's QA folder or, after a second launch of the same command, into that try's logs and test reports. | A builder process in `ps` after `reset_lane`; a check that finds its port in use; log lines of two runs in one file. |
| 3 | The agy, grok and muse companions can end an unrelated process that has the same inherited tag. | A reviewer or a helper that ends with SIGTERM at the moment another reviewer answers. |
| 4 | The Rex cleanup at a close uses a recorded process id without its start time. If the system gave that id to another process in the meantime, the close ends it. | An unrelated process that ends with SIGTERM when a build or a review closes. |

## Non-goals

- Stopping processes: the record, the guard, the proof, what a reset, an abort or a close ends, the companions and Rex. All of that is plan 2, and its first step is the hidden process after a normal end.
- Plan 2 is not started until this change has shipped and the operator says so.
- A builder that deliberately moves the lane's branch from outside, or writes into another try's folder by its path.
- A separate project that rebuilds this tool.

## Open items

Follow-ups from the audit, not part of this build:

- A push of the unchanged base commit closes `complete` and is only noted as `external_movement` (R1).
- The tracker cannot prove that a reviewer ran; it only requires a fresh file in a fixed format at a path it assigned (R2).
- No test runs in CI, only a docs job.

## Ambiguity

Score 0%, threshold 10% (source: default). Weight changes: none.

| # | Entity | W | State | Basis |
|---|---|---|---|---|
| 1 | Approach | 3 | Locked | S-1, S-6 |
| 2 | Scope: what goes to plan 2 | 3 | Locked | the operator's decision |
| 3 | Project state | 3 | Locked | read and run |
| 4 | Commits of a killed try | 2 | Locked | S-3, S-4 |
| 5 | Stakes, and the accepted exception | 2 | Locked | the operator's decision |
| 6 | Environment | 2 | Locked | checked on this machine |
| 7 | Acceptance | 2 | Locked | the audit's case and F-064, both run on today's code |

## Challenge mode

Simplifier: what is the smallest version that still meets the goal? It is this spec: a new folder and a branch reset, without any process handling.
