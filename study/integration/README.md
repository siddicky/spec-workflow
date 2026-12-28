# SpecFlow reports to AIGov Core: the integration and one build

The SpecFlow tracker (not a model) reports to AIGov Core over HTTP. No AIGov code or policy text is in this repository.
Code: `plugins/spec-workflow/review-tracker/server/aigov.mjs`, with small hooks in `server/impl.mjs`.

## Turning it on

In the tracker server's environment:

| Variable | Meaning |
|---|---|
| `REVIEW_TRACKER_AIGOV` | `off` (default), `observe` (record, never block), `enforce` (refuse the wave merge unless accepted and VALID) |
| `REVIEW_TRACKER_AIGOV_URL` | the service, e.g. `http://127.0.0.1:8088` |
| `REVIEW_TRACKER_AIGOV_API_KEY` | bearer key; read at each call, never written to state or logs |
| `REVIEW_TRACKER_AIGOV_TIMEOUT_MS` | default 10000 |
| `REVIEW_TRACKER_AIGOV_REVIEWER` | a truthful label for the attester, when it is a script |

`create_impl_run` also takes `aigov: off|observe|enforce`. The stricter of the two wins, and the mode is fixed when the
run is created (stored as `aigov` in `tracker.json`; an off run has no such key).

## What is reported

One AIGov run per (SpecFlow run, task, commit): `sf.<run>.<task>.<commit>`. Evidence for one commit cannot satisfy a
promotion of another.

| AIGov event | Sent when | What it means here |
|---|---|---|
| `ai_discovery_reported` | first event of a commit | required for VALID; no scan was run and it says so |
| `evaluation_reported` | an iteration is recorded | passed, commit, checks, sha256 of the receipt as the tracker read it |
| `risk_reviewed` | an attestation is recorded | the attester's verdict (approve only for FIXED), or the tracker's closing rule |
| `human_approved` | the lane is done | AIGov needs this name. **No human approved**; the approver field says so |
| `model_promoted` | before the wave merge | "may this exact commit merge?"; then the compliance summary is read |

Events come from saved tracker state with fixed times and ids, so a retry is a duplicate to AIGov, and what failed to
send is sent with the next report. A failed report never fails a tracker call. In `enforce` mode the merge runner is
given the commit that was asked about, not the branch name. AIGov's answers are kept in `aigov.gates` in the state (and so
in experiment captures).

## The build in `evidence/`

A small real improvement to this repository (`inputs/change.md`): warn on a one-sided check written as `if ... fi`.
Real tracker, `lane-iter`, git worktrees, tests and AIGov service, enforce mode. **No model ran.** The patch was written by
the Claude session that built the integration and applied by a shell script; the attestation was written by the driver;
the plan's "APPROVED by user" line was written for this exercise and no user approved it. The wave gate was not run, and
the tracker used its host-check rules (no container receipts).

| Attempt | SpecFlow | AIGov |
|---|---|---|
| honest (tests and attestation on the merged commit) | allowed, merged, checks passed | accepted, `VALID`, ledger chain valid |
| stale (one commit added after the tests; they fail on it) | refused: branch moved since the recorded head | refused: no passed evaluation for that commit (`run_not_found`) |
| service down, enforce | refused | unreachable |

In the stale attempt SpecFlow refused before it asked AIGov, so the driver asked AIGov directly about the new commit. The
patch itself is only in the lane and integration branches of a scratch clone; it is not applied to this repository.

## Repeat it

```bash
git clone https://github.com/AIGovDev/aigov-core /tmp/aigov-core && (cd /tmp/aigov-core/rust && cargo build --release)
export AIGOV_AUDIT_BIN=/tmp/aigov-core/rust/target/release/aigov_audit AIGOV_POLICY_DIR=/tmp/aigov-core/rust
node study/integration/run-e2e.mjs
cd plugins/spec-workflow/review-tracker
node --test test/aigov.test.mjs                 # fake service, plus the real tracker, lane-iter and merge
node --test test/aigov-real-service.mjs         # the adapter against the real binary
```

The script clones the repository's committed HEAD and runs the tracker from the working tree. `summary.json` records the
versions. `evidence/` holds both AIGov exports and summaries, the verify result, the ledger file, both tracker states, the
lane receipts, the merge manifest and the stale attempt.

## Test results (2026-12-28, Node 22.24)

- `test/aigov.test.mjs`: 12 of 12 pass. `test/aigov-real-service.mjs`: 10 of 10 pass.
- The 42 existing test files that drive the touched tools: 37 pass, 5 fail. The same 5 files fail with the same 152
  failing test names on a clean clone of HEAD: `oracle-headings` (no `zsh` on this machine), `oracle-unread-lines`,
  `replay-ki14`, `replay-ki2`, `replay-ki20`.
- `server/impl.mjs` puts two statements on one line in four places. The guard models cite its line numbers
  (`handover-guards.test.mjs` fails when they move), so the hooks add no line above the cited ones.

## Limits

- **A receipt that lies is not caught.** If the receipt says commit B while the tests ran on A, AIGov answers `VALID`
  (tested). AIGov sees only what the harness reports.
- `model_promoted` means the tracker asked to merge; a merge that then conflicts or fails is only in the tracker state.
- The checks on the merged head (`record_wave_merge`) and the wave gate's review are not reported.
- A lane the operator accepted on a commit with no passed receipt is refused under `enforce`.
- One lane without evidence refuses the whole wave.
- The event digest covers the commit id, not the tree's bytes; git's object id is what binds content.
- Anyone who can edit `tracker.json` can change the mode or the history the events are made from.

See `findings-for-owner.md` for behaviour of AIGov the adapter has to live with.
