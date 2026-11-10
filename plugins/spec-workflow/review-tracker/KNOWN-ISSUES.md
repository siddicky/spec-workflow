# Known issues

## Workspace (multi-repo) builds, 0.6.0

Deferred from the first version; each is refused or documented rather than handled.

1. **Red-first is refused on workspace runs.** A pin's tests and the code they test can sit in different repos, and `redEvidence` reads one commit graph per lane. Fix: bind each pin to a repo and require the tests in the step's own repo.
2. **Hand-overs across repos are refused** (`resolve_task landed_by|superseded_by` between tasks of different repos): the handed checks run in the receiving lane's worktree, which is another repo. Fix: move a check with its repo, so it runs at the merge only.
3. **A finding that needs fixes in two repos** gets one task bound to one repo (`finding_repos`); the operator proposes the second fix as a `{new:{repo, covers_findings}}` task. A finding with no ref and no `finding_repos` gets a task with no repo, which `route_wave` refuses until the candidate names one.
4. **Concurrent workspace runs share lane ports** (`41000 + 10n` per run): two runs' lanes can bind the same dev-server port. Fix: a per-run port offset.
5. **Remote-ref abort covers every repo of the run.** A teammate's push to any listed repo during the run aborts it (as for a single repo, but likelier with more repos). Fix candidate: ignore refs outside `spec-ralph/*` for repos the run never pushes to.
6. **The read-only sandbox for gate lanes** started in the merged workspace (not a git repo) denies writes under that directory (`companions.sh` checks it with the fake grok, including a worktree under it), but it no longer names each repo's git common dir explicitly: a repo whose main checkout sits under a temp directory relies on the blanket deny alone. The real muse and grok CLIs have not been run with a non-git cwd.
7. **Lane checks reach other repos only at their last merged head** (`$SPEC_RALPH_WS` in a lane is the merged workspace, not the lane's own change plus the others): a cross-repo check is a merge check by design.

## Red-first phase (experimental, off by default)

Enabled per run with `create_impl_run red_first: true`; without it no lane starts red and the plan's `## Pins` and `## Test runner` are only parsed and linted. The gaps below were found in review of 0.5.0 and are left for 0.6. All are in `server/impl.mjs`, around the red evidence rule (`redEvidence`) and red assignment.

1. **A reset lane awaiting its red review inherits green without the review (CRITICAL).** `redEvidence` takes a red record with a sha and a matching pin as proof, but never checks that the red review finished; a WEAK review that still needs another red iteration counts too. After `reset_lane` the replacement lane starts green with `red.review: null`. Fix: evidence counts only after a completed red review (OK, or WEAK past the cap), and an unfinished red review is resumed.
2. **Starting from the wave base discards earlier branch-only red tests but still counts their pins as proven.** With P-1.1 proven only on `last_branch` and a newly acquired F-001 unproven, the new lane starts from the base with `red_pins: ["F-001"]`; P-1.1's tests never reach that base, and a later reset asks for P-1.1 again. Fix: evaluate evidence against the starting point actually chosen, preserving the earlier tests (start from the branch) or requiring red again for every pin missing from the base.
3. **A red phase for newly acquired pins still requires already satisfied acceptance checks to fail.** A reopened task with landed P-1.1 evidence and a new F-001 keeps its AC-1 check; a valid failing F-001 runner check next to a passing AC-1 check gives `red_ok: false`, rule `check-passes`, and the task can be returned indefinitely. Fix: distinguish the checks that prove the new pins (must fail red) from existing acceptance checks (kept for green verification).
4. **Conflict lanes bypass the evidence rule.** A pinned task superseded into a pending merge-conflict task hands over P-2.1, and the conflict exemption (`useConflict`) then starts the lane green with `red_skipped` although the pin has no evidence. Fix: check newly acquired pins before the conflict exemption, requiring their red proof, or refuse the transfer until it exists.
