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

Two further requirements, both off by default (`1` turns one on; anything but `0`, `1` or empty is an error). They act only
in `observe` or `enforce`, and only `enforce` blocks. A run created with one keeps it; the environment can add one later,
never remove it.

| Variable | Meaning |
|---|---|
| `REVIEW_TRACKER_AIGOV_REQUIRE_ATTESTED` | a passed evaluation is reported, and the merge allowed, only with a signed receipt for that run, task, commit and tree, for the configured command, with exit 0 |
| `REVIEW_TRACKER_AIGOV_ATTEST_PUBLIC_KEY` | ed25519 public key (PEM file); unset refuses |
| `REVIEW_TRACKER_AIGOV_ATTEST_DIR` | folder of receipts; unset refuses |
| `REVIEW_TRACKER_AIGOV_TEST_COMMAND` | the one command a receipt must have run, byte for byte; unset refuses |
| `REVIEW_TRACKER_AIGOV_REQUIRE_CURRENT_BASE` | the target branch must be where the tests and review saw it, and contained in the commit; unreadable or not noted refuses |
| `REVIEW_TRACKER_AIGOV_TARGET_BRANCH` | the target: a branch name or `refs/...`; default the run's integration branch |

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

## Attested receipts and the target branch

`server/attested-runner.mjs` fetches one full commit id into a new temporary folder, runs the command there with only
`PATH`, a fresh `HOME` and `TMPDIR`, and `LANG`, and signs run, task, commit, tree, command digest, exit code and times.

```bash
openssl genpkey -algorithm ed25519 -out ~/attest.pem && openssl pkey -in ~/attest.pem -pubout -out ~/attest.pub.pem
node server/attested-runner.mjs --repo <repo> --commit <full id> --command "$REVIEW_TRACKER_AIGOV_TEST_COMMAND" \
  --run <run id> --task <task id> --key ~/attest.pem --out "$REVIEW_TRACKER_AIGOV_ATTEST_DIR"
```

Nothing starts the runner for you: run it for each lane's head before `assign_wave_merge`. The tracker verifies the
signature with the public key and takes the tree from git, not from the receipt.

With the requirements on (and `enforce`), each of these is refused, and each is accepted with them off
(`test/aigov-attest.test.mjs`): a receipt for commit A relabelled B; an edited exit code; a receipt signed by another key;
a receipt replayed for another task or run, or made with another command; tests that pass only in a dirty tree; a target
branch moved after approval.

**What this does not stop.**

- **There is no isolation.** The runner and the code it tests run as the same OS user. Any process of that user that can
  read the private key can sign any receipt, including the tested commit's own code. Leaving the key out of the test's
  environment only stops it being handed over. To get more, run the runner as another user or on another machine, with a
  key and a receipt folder the harness and the tested code cannot write; this code does not do that for you.
- The same user can also change the server's environment at its next start, the public key file, the runner, this code,
  git's objects, or `tracker.json` (which holds the noted target commits and the repository's path).
- The command comes from the operator, but the tests it runs come from the commit. A commit that weakens its tests passes.
- The receipt says nothing about the machine: tools, installed packages, services, network. The checkout has no
  dependencies or submodules; the command has to set them up. Receipts do not expire.
- The review is not attested: the gate still believes the harness about who reviewed what and with what verdict.
- The target check reads the local ref at the moment of the gate. It does not fetch, so a remote branch that moved is
  unseen, and a move between the gate and the merge (or by another lane of the same wave) is not caught.
- The target commit is noted when the tracker records a result, not when the tests ran; that the commit contains the
  target's tip is what covers the gap. A requirement added to a run already going notes earlier rows at the next report.
- With the default target, a retry after a partly merged wave finds the integration branch moved and refuses the
  remaining lanes; run them again.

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
node --test test/aigov-attest.test.mjs          # the attacks, with the real runner and a real repository
node --test test/aigov-real-service.mjs         # the adapter against the real binary
```

The script clones the repository's committed HEAD and runs the tracker from the working tree. `summary.json` records the
versions. `evidence/` holds both AIGov exports and summaries, the verify result, the ledger file, both tracker states, the
lane receipts, the merge manifest and the stale attempt.

## Test results (2026-12-28, Node 22.24)

- `test/aigov.test.mjs`: 13 of 13 pass. `test/aigov-attest.test.mjs`: 11 of 11. `test/aigov-real-service.mjs`: 11 of 11.
- The build in `evidence/` was made before the two requirements existed and ran without them.
- The 42 existing test files that drive the touched tools: 37 pass, 5 fail. The same 5 files fail with the same 152
  failing test names on a clean clone of HEAD: `oracle-headings` (no `zsh` on this machine), `oracle-unread-lines`,
  `replay-ki14`, `replay-ki2`, `replay-ki20`.
- `server/impl.mjs` puts two statements on one line in four places. The guard models cite its line numbers
  (`handover-guards.test.mjs` fails when they move), so the hooks add no line above the cited ones.

## Limits

- **By default a receipt that lies is not caught** (see "Attested receipts" for the opt-in check). If the receipt says commit B while the tests ran on A, AIGov answers `VALID`
  (tested). AIGov sees only what the harness reports.
- `model_promoted` means the tracker asked to merge; a merge that then conflicts or fails is only in the tracker state.
- The checks on the merged head (`record_wave_merge`) and the wave gate's review are not reported.
- A lane the operator accepted on a commit with no passed receipt is refused under `enforce`.
- One lane without evidence refuses the whole wave.
- The event digest covers the commit id, not the tree's bytes; git's object id is what binds content.
- Anyone who can edit `tracker.json` can change the mode or the history the events are made from.

See `findings-for-owner.md` for behaviour of AIGov the adapter has to live with.
