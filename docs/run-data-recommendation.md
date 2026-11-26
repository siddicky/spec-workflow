# Recommendation: fix harness friction before new features

**Stop adding features. Spend the next release on the harness friction that the run data shows is actually killing builds — then run the formal-verification pilot.**

## Evidence

- Of 29 live implement runs in `~/.local/state/review-tracker/`, 16 aborted and only 9 completed. Recurring causes are not code quality: merge-worktree setup (`_merge` with no `node_modules`, x2: `i-2577dabc`, `i-4775ebe1`), remote-ref false positives aborting merges (x2: `i-4775ebe1`, `i-2c98aa9a`), bad pre-dependency baselines (x4), and vacuous pins (x3).
- Every defect listed in `plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md` since tracker 1.15.0 / 1.23.0 is still live at HEAD (plugin 0.21.0 / tracker 1.25.0).
- New capability (property pins, plugin 0.21.0) shipped on top of those open defects.
- Run-data corpus behind this: 111 indexed runs (81 review, 30 implement), 2026-11-07 to 2026-11-25; 1,819 review findings; 468 OrbStack evidence files.

## Do, in this order

### 1. Fix the four recurring build-killers (one release)

- Run setup commands in the `_merge` worktree, not only in lanes.
- Scope the remote-ref backstop to `spec-ralph/*` refs (or warn-and-continue on unrelated refs) instead of aborting the merge.
- Take baselines *after* dependency install, and refuse a baseline recorded with hundreds of pre-dependency errors.
- Add an operator "close as landed" path so empty-diff / deferred-AC runs (`i-e501d462`) can end instead of hanging.

### 2. Clear the persisting tracker defects before any new feature

- Repro handoff at merge: apply the non-run rule to merge repro rows (`plugins/spec-workflow/review-tracker/server/impl.mjs`, `reproMergeRows`), and hand repros over in `closeTask`.
- FIXED attestation: `planObligation` returns `false` when `gate_for` is set (`plugins/spec-workflow/review-tracker/server/review-tracker.mjs:1172`) — since tracker 1.23.0.
- Replace the faked merge in `plugins/spec-workflow/review-tracker/test/orbstack.mjs:229` (writes `runtime_evidence` directly) with a real second-wave test.

These are known, small, and erode trust in every gate verdict until fixed.

### 3. Version hygiene in the same release

- Bump plugin/tracker for the unversioned post-0.21.0 work (gate-integrity, Rex, Pest fixes; PRs #25-27).
- Align stale skill `min_server_version` floors: spec-flow 1.15.0, spec-deep-dive 1.17.0, spec-pr-review 1.20.0 -> current (1.25.0).
- Tag the release. There has been exactly one git tag (`v0.5.0`) in 21 plugin releases.
- Note: phantom versions 0.8.0/1.12.0 and 0.9.2/1.13.2 appear in release notes but were never shipped; keep future notes to versions actually set in `plugin.json` / `SERVER_VERSION`.

### 4. Then the property-pin pilot

- Harden first: `Covers:` required (plan problem, not a warning) and a mechanical Normal/Broken config check (identical except one constant value) at preflight.
- Run one real ordering-sensitive AC through interview -> ralplan -> ralph, with the production-only mutation test: change only the production adapter (fresh key on retry); acceptance must fail on the seam AC while the model stays green.
- Keep the default interview offer for property pins off until the pilot passes; operator opt-in stays.

## Don't

- Don't mine the remaining review-lane census or build dashboards yet — the implement-side pattern is already decisive; more measurement won't change the first three actions.
- Don't expand formal verification (`generated` / `proof` kinds) until the pilot passes and step 2 is closed — a checker whose verdicts flow through a gate with documented fake-merge and repro gaps proves less than it claims.

## Success measure

Re-run two or three real builds after the next release and check the abort count against the current 16/29 — specifically zero aborts from remote refs, merge setup, or poisoned baselines.
