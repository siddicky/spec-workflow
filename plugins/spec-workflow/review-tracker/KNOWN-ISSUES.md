# Known issues

## Workspace (multi-repo) builds, 0.6.0

Deferred from the first version; each is refused or documented rather than handled.

1. **Red-first is refused on workspace runs.** A pin's tests and the code they test can sit in different repos, and `redEvidence` reads one commit graph per lane. Fix: bind each pin to a repo and require the tests in the step's own repo.
2. **Hand-overs across repos are refused** (`resolve_task landed_by|superseded_by` between tasks of different repos): the handed checks run in the receiving lane's worktree, which is another repo. Fix: move a check with its repo, so it runs at the merge only.
3. **A finding that needs fixes in two repos** gets one task bound to one repo (`finding_repos`); the operator proposes the second fix as a `{new:{repo, covers_findings}}` task. A finding with no ref and no `finding_repos` gets a task with no repo, which `route_wave` refuses until the candidate names one.
4. **A failing Verification command is traced to a repo, not to a lane or a commit.** When several repos changed in a wave, `wave-merge` reruns the command with one changed repo at a time put back on its wave base and names the repo(s) without whose change the failure is gone (`attribution` on the merge's Verification row, the fix task and the report). It is `inconclusive` when no single repo accounts for the failure (two changes each bring it alone, or it was there before this wave), when a rerun times out, or when a branch was left out of the merge. The fix task stays bound to the repo the command runs in. Each traced failure costs one rerun of the command per changed repo (`wave-merge --attribute 0` turns the tracing off; the server does not pass it). Lane ports: a port block is reserved per lane in `<state dir>/ports.json` across every run of that state dir, and a port something is listening on is skipped; two tracker servers with different state dirs (`REVIEW_TRACKER_STATE_DIR`) share no registry and rely on that probe alone.
5. **Remote-ref abort covers every repo of the run.** A teammate's push to any listed repo during the run aborts it (as for a single repo, but likelier with more repos). Fix candidate: ignore refs outside `spec-ralph/*` for repos the run never pushes to.
6. **The read-only sandbox for gate lanes** started in the merged workspace (not a git repo) denies writes under that directory (`companions.sh` checks it with the fake grok, including a worktree under it), but it no longer names each repo's git common dir explicitly: a repo whose main checkout sits under a temp directory relies on the blanket deny alone. The real muse and grok CLIs have not been run with a non-git cwd.
7. **Lane checks reach other repos only at their last merged head** (`$SPEC_RALPH_WS` in a lane is the merged workspace, not the lane's own change plus the others): a cross-repo check is a merge check by design.

## Red-first phase (experimental, off by default)

Enabled per run with `create_impl_run red_first: true`; without it no lane starts red and the plan's `## Pins` and `## Test runner` are only parsed and linted. The four gaps found in review of 0.5.0 (a reset lane inheriting green without its red review, branch-only red tests counted after the branch was dropped, satisfied acceptance checks required to fail, conflict lanes bypassing the evidence rule) are fixed; `test/test-red.sh` sections 25 to 28 cover them. What is left:

1. **Not verified live.** The phase has only run against the contract tests (hand-written `result.json` files) and `test-runners.sh`; no build with paid lanes has used it.
2. **Refused on workspace runs** (item 1 above).
3. **A resumed red phase runs the executor once more.** A lane reset before its red review finished is resumed from its red commit by a new red iteration (the executor may change nothing), not by re-assigning the review alone. Across waves it is not resumed: the new lane starts from the wave base.
4. **A red lane drops the task's branch.** When a task with reviewed tests on an unmerged branch acquires a new pin, the new lane starts from the wave base and proves every pin again; the earlier implementation on that branch is not continued.
5. **A merge-conflict task cannot take unproven pins.** `resolve_task` refuses the hand-over; the operator names another task or finishes the repair first.
