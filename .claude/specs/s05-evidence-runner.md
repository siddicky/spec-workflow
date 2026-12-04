# S05: Independent executable evidence runner (reviewer reproductions in the approved environment)
> Status: APPROVED by user on 2026-12-03

## Goal

Give a reviewer's counterexample one trusted path to evidence: a reproduction (REPRO R-n) written by an attester is validated and run by the tracker inside a deployment of the approved environment recipe, started from the exact candidate revision, using the tracker's stored copy of the test (the oracle) rather than the worktree copy the executor can edit. Each run leaves a claim-check receipt that names the claim, oracle, environment, revision and attempt, and that the tracker can tell apart from a receipt it did not write. The run's outcome (confirmed, refuted, unresolved) feeds the existing reproduction handoff: only a confirmed reproduction becomes a check, and only a container receipt of the stored oracle passing on the current head lets it count as fixed or pass at a merge.

Program contract: S05 in `/Users/siddicky/Projects/spec-workflow-reliability-program/04-master-orchestrator-brief.md:338-362`. Session brief: `/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s05/SESSION-BRIEF.md`. One path, not every scope bullet: deferred bullets are listed under Non-goals with their reasons.

## Project state

- Work: existing. A change to the reproduction handoff and the deployment/claim-check store that ship today in review-tracker (plugin 0.28.0, server 1.28.0, base `4d0aed181b223a1716bfe663ed596423f7621669`).
- What exists that the change must fit (paths under `plugins/spec-workflow/review-tracker/`):
  - Reproduction storage: `storeRepros` keeps an attester's REPRO block as `proposed` with `content_sha256` and the bytes in `<run out>/repros/<task>/<id>.src`; it checks path, test globs, protected paths, size, command, and that the file is new at the reviewed commit; nothing checks that it fails (verified: `server/impl.mjs:4270-4326`).
  - Reproduction execution: `bin/lane-iter.mjs` writes a proposed reproduction into the lane worktree and runs it on the host with `/bin/sh -c` and the full `process.env` (verified: `bin/lane-iter.mjs:329-340`, `:729-770`); `reproVerdict` keeps it only if it fails with a reported failure and is not a timeout, 126/127, signal, non-run, infrastructure failure or missing file (verified: `bin/lane-iter.mjs:705-723`). After the executor, each kept reproduction runs from the worktree file, which the executor may have edited; an edit is only recorded as a hash change (verified: `bin/lane-iter.mjs:907-920`).
  - Merge: a reproduction that passed on a lane that merges becomes a strict behavioural merge check (`require_ran`), run from the merged head's file (verified: `server/impl.mjs:4416-4466`).
  - Statuses: `proposed | verified | rejected | retired | superseded`; `disposition_repro` retires or supersedes (agent-reported `server/impl.mjs:6627-6673`, not re-read).
  - Deployments and receipts: `start_deployment` starts only from the approved recipe for a new-rules build (verified: `server/impl.mjs:1613-1636`); a deployment snapshot copies the worktree's tracked and non-ignored bytes and records `git rev-parse HEAD` (verified: `server/orbstack.mjs:24-61`, `:370-420`). `run_claim_check` (`store.check`) runs `compose exec -T <service> argv` in the container, sets `verified` only on exit 0 + no non-run + no reported failure + the expected line, else `blocked`; it saves no raw output; the receipt is a plain JSON file `E-<32 hex>.json` under `<state>/orbstack/<run>/` with no hash or signature over it (verified: `server/orbstack.mjs:470-528`). Verdict values are `verified | contradicted` (verified: `server/orbstack.mjs:561-571`). The build counts a receipt only if its `source` equals the current fingerprint and, for `rules === 2`, its `environment_sha256` equals the approved hash (verified: `server/impl.mjs:1531-1546`). Build auto-checks start one deployment per lane or merge target and stop it after (verified: `server/impl.mjs:1592-1611`); they run from `record_lane_iteration` at the lane's `head_sha` and at the wave merge (verified: `server/impl.mjs:4753`, `:5419`).
  - Executors launch with `--full-access`; only `git push`, `gh pr`, `gh repo` and `--no-verify` are denied (verified: `bin/lane-iter.mjs:39-42`, `:957-964`). So an executor can write the state dir and the worktree.
  - `rules: 2` is stored at `create_impl_run` unless the server runs legacy rules (verified: `server/impl.mjs:2753-2757`, `:2619`). Main has no machine-readable citation on a REPRO block (`grep CITES server/impl.mjs`: no hits); PR #38 adds one.
  - S03 verification maps exist but nothing in `impl.mjs`, `review-tracker.mjs` or `orbstack.mjs` references them (agent-reported, `docs/verification-maps.md:350-352`).
- Limits:
  - S03's map contract (manifest schema v1, execution record, credit record, classification values) is consumed, never changed.
  - Existing tracker runs keep their behaviour; the new behaviour is fixed at `create_impl_run`.
  - Serialized shared files (orchestrator serializes; another build, model routing, is editing `impl.mjs` and `review-tracker.mjs` now): `review-tracker/server/impl.mjs`, `server/review-tracker.mjs`, `server/orbstack.mjs`, `test/run-all.sh`, `test/node-tests.sh`, `test/skill-text.test.mjs`, `docs/development.md`, `docs/how-it-works.md`, the spec-ralph skill, version and release pins. The plan names every one a step's `Files:` touches, and keeps hooks in them thin: new logic goes in a new module.
  - `server/orbstack.mjs` is necessarily touched: `check()` discards output and knows only `verified` or `blocked`, so the confirmed/refuted/unresolved classification has to happen inside the store before the output is dropped. Keep that change small and in one place.
  - PR #38 (open, `program/repro-cite`) edits the reproduction region of `impl.mjs` (`storeRepros`, prompts, report). S05 plans against main, does not change or merge #38, and must work with `repro_citations` on or off.
  - Prefer existing mechanisms (`run_claim_check`, deployment receipts, reproduction handoff); no new store, no new pin runner (reuse `test/helpers/require-pins.mjs` or plain `node --test`); test fixtures that create git repos go under `os.tmpdir()`.
  - No executor may weaken its own acceptance criteria or verifier.
  - The S05 build waits for the orchestrator's go before stage 3.

## Fact base

- Codebase: single repo, `/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s05/spec-workflow`, branch `program/s05-evidence-runner`, HEAD confirmed `4d0aed1`. Review-tracker `server_version` 1.28.0 (`list_runs`, 2026-12-03).
- Research (verified): the `verified:` lines under Project state, read in this session.
- Research (unverified): `disposition_repro` details (`server/impl.mjs:6627-6673`); `nonRunReason` zero-test detection (`bin/check-delta.mjs:165-174`); S03 contract field lists (`server/verification-map.mjs:25-60`); lane-level kept reproductions use `check_kind: "static_assertion"`, so a zero-test exit 0 relies on `nonRunReason` alone (`bin/lane-iter.mjs:912-922`, partly read).
- Process deviation: the three research subagents ran on Haiku, which the session brief's model list does not allow outside planning lanes; their claims stayed unverified unless re-read here. No further Haiku use.
- User (orchestrator under the operator's 2026-12-03 delegation): the answers recorded under Locked decisions; the session brief; PR #37 (on main: `proposal_gate`); PR #38 (open); S03 KI-53 and KI-54 (`.claude/specs/s03-verification-maps.known-issues.md:105-114`).

## Locked decisions

| # | Decision | Round | Why |
|---|---|---|---|
| D1 | One path only: reviewer reproduction → container run on the candidate revision in the approved environment → tamper-evident receipt → existing handoff. | brief | Session brief, "Delegation and how to run". |
| D2 | The tracker runs reproductions inside a deployment of the approved recipe started from the exact lane head (validation: the reviewed revision; fix runs: the lane head; merge: the merged head), with the reproduction file in the deployment's source replaced by the tracker's stored bytes (`content_sha256`). Reuses `start_deployment` and the claim-check store. | 1 | Meets the revision, environment and oracle criteria with existing mechanisms. |
| D3 | Forgery is tamper-evident, not prevented: only the tracker writes reproduction receipts; at write time it records each receipt's sha256 and the oracle sha256 in the run state, and refuses credit for any receipt whose bytes, oracle or binding differ, or that it has no record of. A full-shell rewrite of both run state and receipt is a known issue. | 1 | No change to executor launch; an OS sandbox is macOS-only and untested with codex. |
| D4 | S03 verification maps integration is deferred. | 1 | Separate path; no reproduction needs a map; the brief prefers one path. |
| D5 | Reviewer code is validated in the container before any host run: a proposed reproduction reaches the executor's worktree only after a container run classified it confirmed. | 1-2 | "Validated and appropriately isolated before execution". |
| D6 | Host runs of kept reproductions stay as the executor's working feedback and never count. Only a container receipt counts for a lane's FIXED and for a merge. | 2 | Executors keep fast feedback; credit comes only from the trusted run. |
| D7 | Stakes: no false credit (see Stakes). | 2 | Operator choice. |
| D8 | A Stakes-citing finding that cannot be executed (no runnable reproduction, or an unresolved run) stays on its task as an open Stakes risk, listed in `impl_status`, the report and the close result; it does not block `complete`. | 2 | Visible, not discarded, not a new gate. |
| D9 | Outcomes: confirmed (≥1 test executed and a test failed, on the reviewed revision), refuted (≥1 test executed, all passed), unresolved (everything else: no approved recipe, deployment failed, timeout, exit 126/127, zero tests, infrastructure failure, oracle or revision mismatch). Only confirmed becomes a check; refuted is rejected; unresolved stays visible and counts neither way. A fix run passes only with ≥1 executed test and no failure. | 3 | Operator accepted the proposal. |
| D10 | New behaviour applies to builds created after this change that are new-rules (`rules === 2`) with an approved recipe and `repro_handoff` on; it is recorded on the run at `create_impl_run`. Older runs keep host-only handling. | 3 | Brief: existing runs keep their behaviour. |
| D11 | KI-54 of s03-verification-maps (raw failure text and image ids in `orbstack.mjs` metadata) is deferred. | 3 | Not on the reproduction path; reproduction receipts store no raw output. |
| D13 | Open risks are citation-independent: every reproduction whose run was unresolved, and every REPRO block `storeRepros` dropped, stays listed on its task; with PR #38's `repro_citations`, its citation is shown beside it. | 4 | Main has no citation to key on; works with or without #38. |
| D12 | PR #38: S05 plans against main and runs on whatever reproductions the handoff keeps as checks, so it holds with `repro_citations` on or off; notes filed by #38 are not executed. | interview | Only feasible relation: the brief forbids changing #38, and it may land before or after S05. |

## Alternatives considered

| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Container run of stored bytes via deployments | Meets revision/environment/oracle criteria; reuses claim-check store; costs a deployment per lane check that has reproductions (batched with existing auto-checks). | Chosen | 1 |
| Host hardening only (restore stored bytes, sandbox-exec) | Smaller; no approved environment, no receipt, macOS only. Fails the environment and receipt criteria. | Rejected | 1 |
| Express each reproduction as an S03 map feature | Reuses map credit records; maps are app-level procedures, one map per repo; heavier and changes how maps are used. | Rejected | 1 |
| OS sandbox for executors (prevent forgery) | Real prevention; changes executor launch, macOS-only, codex nesting untested. | Rejected for S05 (known issue) | 1 |
| Container-only, no host runs | Simpler trust story; every executor feedback run needs a deployment, much slower iterations. | Rejected | 2 |
| Unresolved retried once automatically | Fewer false unresolved; hides flaky infrastructure and costs a deployment. | Rejected | 3 |

## Unconfirmed assumptions

- Workspace (multi-repo) builds: the existing multi-repo deployment target (`implRuntimeTarget`) is assumed to carry the oracle substitution into the reproduction's own repo. If the plan finds this costly, workspace builds may keep host-only handling as a stated known gap; the plan must say which.
- The deployment's reproduction run uses the approved recipe's verification service and runs the stored `CMD` inside it (for example `sh -c <cmd>` in the service). If a recipe has no service that can run the repo's tests, every run is unresolved; that is acceptable (counts neither way) and shows in the report.
- Batching reproduction runs into the deployment the build already starts for runtime checks at the same target is assumed to be possible without changing auto-check semantics.

## Acceptance criteria

Each criterion names an outcome a test can observe and that fails on today's code. Tests use fake or local Docker as the existing orbstack tests do, with git fixtures under `os.tmpdir()`.

- AC-1 (revision and environment). For a build under D10, every recorded reproduction run (validation, lane fix run, merge run) has a receipt whose source heads equal the exact revision it was for (the reviewed revision, the lane head, the merged head) and whose `environment_sha256` equals the build's approved hash; a run requested for any other revision, or when the recipe is unapproved or re-approved with other content, is recorded unresolved and no receipt from it counts. Fails today: reproductions run on the host and leave no receipt.
- AC-2 (oracle cannot be modified). If the executor edits or replaces the reproduction file in its worktree (for example, weakens the assertion so it passes), the container run still executes the tracker's stored bytes, and the reproduction does not pass unless the stored test passes. If the stored `.src` itself is changed so its sha256 no longer equals the recorded `content_sha256`, the run is unresolved and gives no credit. Fails today: the lane check runs the edited worktree file (`bin/lane-iter.mjs:907-920`).
- AC-3 (receipt cannot be forged). A reproduction receipt file written or altered by anything other than the tracker's own write (a hand-written `E-*.json` with outcome `verified`, a copied receipt from another reproduction, attempt or revision, or a real receipt with any byte changed) gives no credit: the lane cannot be attested FIXED on it and the merge does not count it. Fails today: there is no reproduction receipt and no record of which receipts the tracker wrote.
- AC-4 (reviewer code validated and isolated first). A proposed reproduction is first run only in the container on the reviewed revision; it is written into an executor's worktree, shown to an executor, or run on the host only after that run classified it confirmed. A proposed reproduction whose code would write a marker file on the host is never run on the host when its container run is refuted or unresolved. Fails today: lane-iter writes and runs proposed reproductions on the host first (`bin/lane-iter.mjs:745-763`).
- AC-5 (no credit from missing, zero-test, stale or failed infrastructure). For one reproduction, across every attempt, retry and order of runs the build allows, it is counted as passing (for FIXED or at a merge) only by the tracker's receipt of a run of the stored oracle on the current head that executed at least one test with no failure. A missing receipt, a run reporting zero tests, a receipt for an earlier head or earlier attempt, a timeout, a 126/127 exit or an infrastructure failure never counts. Fails today: lane-level reproduction checks are `static_assertion` and credit comes from host runs.
- AC-6 (normal path still works). A reproduction that fails on the reviewed revision, then passes after the executor's real fix, yields a confirmed validation receipt and a passing fix receipt on the lane head; the lane can be attested FIXED and the reproduction runs as a merge check that passes on the merged head with its own receipt. Fails today: no container receipts exist for reproductions.
- AC-7 (receipt identity). Every reproduction receipt names: the claim (task id and reproduction id), the oracle (file path and stored sha256), the environment (`environment_sha256`), the revision (source heads), the attempt (lane, iteration and attempt id, or wave merge attempt), and the run's class. A receipt missing any of these gives no credit. Fails today: claim-check receipts carry no oracle or attempt.
- AC-8 (outcomes stay distinct). Confirmed, refuted and unresolved are recorded as distinct classes on the reproduction and its receipt, shown distinctly in `impl_status` and the report; refuted is rejected with its receipt, unresolved is neither a check nor rejected-as-refuted, and no later step turns an unresolved run into confirmed or passing. Fails today: lane-iter records only `verified` or `rejected`, with refuted and could-not-run merged into `rejected`.
- AC-9 (handoff integration; partly a regression check). A confirmed reproduction enters the existing handoff: it is shown to the next executor as a check to make pass, `disposition_repro` can retire or supersede it as today, and it becomes a merge check after its lane merges. Fails today: confirmation is not required and the merge check runs on the host.
- AC-10 (non-executable risks stay visible). Every reproduction whose run was unresolved, and every REPRO block that `storeRepros` did not keep, is kept on its task as an open risk and appears in `impl_status`, the report and `close_impl_run`'s result, with its citation when the run has `repro_citations`; it does not block `complete`. Fails today: a dropped block is only a note line and a rejected reproduction is shown only as prose to the next executor.
- AC-11 (existing runs unchanged). A build created without the D10 conditions, or before this change (loaded from a saved tracker.json), runs reproductions exactly as today: host validation, host checks, host-based merge rows, no reproduction receipts required. Absence check plus a replay of the existing repro handoff tests unchanged.

## Stakes

- Never acceptable: false credit, against this threat model: the executor acts through its worktree (editing, replacing or deleting any file there, including the reproduction), or a single file outside it is tampered with (the stored oracle `.src`, or one receipt file, written, copied or altered). Under that model, a reproduction counts as passing (lane FIXED or a merge) without a tracker-written receipt of a container run of the tracker's stored oracle, on the exact current revision, in the approved environment, that executed at least one test. Plus the defaults: money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone.
- Routine scale and workflow: one or a few builds at a time per machine; a task gets 0 to 5 reproductions per attestation (`REPRO_MAX`), up to a few dozen per build; attesters return PARTIAL with reproductions on most early iterations; deployments of the approved recipe already start per lane check where runtime checks exist; OrbStack/Docker on macOS hosts, Linux containers.
- Outside the never-acceptable line, by decision D3: a process with a full shell that rewrites both the tracker's run state and the matching receipts consistently. Shipped as a known issue.
- Acceptable to ship and fix later: slower lanes and extra deployments; a defect that should have been confirmed landing as unresolved (a false refusal, no credit); an executor with a full shell rewriting both tracker run state and receipts (D3); a recipe whose service cannot run the tests (all unresolved); workspace builds kept host-only if the plan says so.

## Contract coverage

| Program acceptance bullet | Covered by | Extent |
|---|---|---|
| Exact candidate revision and approved environment | AC-1, AC-5 | Full for build reproductions under D10 |
| Executor cannot modify the oracle or forge the receipt | AC-2, AC-3 | Oracle: full. Receipt: tamper-evident, not prevented (D3) |
| Reviewer code validated and isolated before execution | AC-4 | Validated in the container first; once confirmed it still runs on the host as executor feedback with the host environment (D6) |
| Missing, zero-test, stale or infra-failed never verified | AC-5 | Full for reproductions |
| Receipts identify claim, oracle, environment, revision, attempt | AC-7 | Full for reproduction receipts; other claim-check receipts unchanged |
| Confirmed, refuted, unresolved distinct | AC-8 | Full for reproductions |
| Executable failures integrate with the handoff | AC-6, AC-9 | Full |
| Non-executable high-stakes risks visible | AC-10 | Citation-independent (D13) |
| Integration of S03 verification maps (scope bullet) | none | Deferred (D4) |

## Non-goals

- S03 verification maps connected to `run_claim_check` or the tracker (D4). Reason: a separate path; no reproduction needs a map; the brief puts one path first. A later spec.
- KI-54 of s03-verification-maps (D11) and KI-53 of s03-verification-maps (`source_paths` omit imported modules). Not on the reproduction path.
- Preventing forgery with an executor OS sandbox (D3).
- Changing PR #38 or its citation rule (D12); changing `proposal_gate` (PR #37).
- Changing gate-run finding receipts (`F-NNN` adoption receipts, `replace_finding_check`) or `run_claim_check` behaviour for review runs and non-reproduction claims.
- Reproductions on review runs (spec-ralplan); reproductions that are not tests (manual procedures).
- Removing host runs of reproductions (D6).
- Changing the S03 map contract, the scope model or the stakes model.

## Open items

- Which receipt store field carries the oracle and attempt (extend the claim-check receipt, or a reproduction-specific receipt written by the same store) is a plan decision; AC-7 fixes what it must name.
- Where the record of tracker-written receipt digests lives (run state in tracker.json is assumed) is a plan decision under D3; no new store.
- Workspace builds: carry or state as a gap (see Unconfirmed assumptions).
- Recovery: an unresolved fix or merge run must have a way out without a hand edit of tracker.json (the registry shows that pattern repeatedly): the plan gives a re-run as a new attempt, with its own receipt.
- Divergence: host passes and container fails has happened (S04, 2026-12-02). Receipts keep no output, so the executor and attester need the container failure tail from a lane log outside the receipt; the plan says where.

## Ambiguity

Score 3% (1/34), threshold 10% (source: default). Weight change: entity 16 (open-risk keying, W2) added in round 4 after finding main has no citation field. Final table:

| # | Entity | W | State | Basis |
|---|---|---|---|---|
| 1 | Scope / first slice | 3 | Locked | brief |
| 2 | Project state | 3 | Locked | verified reads |
| 3 | Approach | 3 | Locked | round 1 |
| 4 | Forgery model | 2 | Locked | round 1 |
| 5 | Reviewer-code isolation | 2 | Locked | rounds 1-2 |
| 6 | Receipt fields | 2 | Locked | program contract |
| 7 | Outcome classes | 2 | Locked | round 3 |
| 8 | No credit from missing/zero/stale/infra | 2 | Locked | program contract, round 3 |
| 9 | S03 maps integration | 2 | Locked | round 1 |
| 10 | Non-executable Stakes risks | 2 | Locked | round 2 |
| 11 | Stakes | 2 | Locked | round 2 |
| 12 | KI-54 | 1 | Locked | round 3 |
| 13 | PR #38 relation | 2 | Locked | D12 |
| 14 | Existing runs unchanged | 2 | Locked | round 3 |
| 15 | Handoff integration | 2 | Assumed | follows D2, D6; workspace builds open |
| 16 | Open-risk keying | 2 | Locked | round 4 |

## Challenge mode

None run. The brief already applied the Simplifier (one path over every scope bullet), and round 1 weighed the smaller host-only option against it.
