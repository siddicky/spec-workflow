# Reliability contracts and recovery

Plugin 0.9.0 / tracker 1.13.0 implements the reliability plan. Reduced review remains opt-in; no empirical result changes the default. See [the implementation plan](reliability-and-effectiveness-plan.md) and [experiment tooling](experiments.md).

## Review receipts and scope

New reviews use `review_contract_version: 1`. Existing runs without the field retain their legacy contract; version 0 is available for explicit legacy imports. Current skills require tracker 1.13 and use the new contract.

Each review returns one `SPEC_FLOW_REVIEW <JSON>` line before its final verdict:

```json
{
  "schema_version": 1,
  "reviewed_revision": "<assigned revision>",
  "findings": [{
    "local_id": "R1",
    "severity": "MAJOR",
    "description": "The approved behavior fails for the stated input",
    "evidence": "file:line and reproduction",
    "scope_kind": "requirement",
    "scope_ref": "AC-1",
    "trigger": "input or state that causes the failure",
    "consequence": "observable failure"
  }]
}
```

The count in `FIX-FIRST (N must-fix)` equals CRITICAL/MAJOR entries. Empty findings are valid. The tracker retains raw output and the structured result. Verify, discover and attack lanes all reconcile: `next_action` names `reconcile_review` until every report has a decision. A malformed or count-inconsistent result also holds the gate. Supply a corrected `review_result` to that tool; an identical receipt is idempotent, while a revised one invalidates earlier resolutions and keeps their history.

Use `ledger_add` to record a supported claim, including the scope fields for CRITICAL/MAJOR findings. `reconcile_review.resolutions` maps a `local_id` to disposition `new`/`duplicate` plus `finding_id`, or `rejected` plus evidence. MINOR/NOTE can be `deferred`. A blocking `new_scope` proposal can be deferred only with `override: true`; its risk remains recorded. A mapping does not adopt the claim. Adoption still needs evidence and the normal adjudication process. New scope in the ledger additionally requires `approve_review_scope`. Fix attestations retain the hash of the original claim; a newly discovered concern receives a separate finding and scope decision.

## Reviewer rosters

Plan review and full build gates default to Codex verification and Claude blind discovery. A light build gate uses the verify lane alone. The build freezes `gate_lanes` at creation and rejects an explicit roster change on resume. The roster is independent of `review_policy`, which controls when full or focused reviews run. Select an attack lane or extra providers explicitly. Existing runs continue with the roster they started with.

## Acceptance checks

Every real runner check carries contract version 1: kind, execution status, available selected/executed counts, expected acceptance IDs, result, evidence revision, command/cwd and environment receipt. Test output adapters prefer JSON (Jest/Vitest, Playwright, Go, pytest) and support common text summaries (Node TAP, unittest, cargo, pytest, Jest/Vitest, Mocha, RSpec, PHPUnit and dotnet). Unrecognized test coverage stays `unknown` and cannot verify acceptance. Explicit zero-selection/zero-execution, timeouts and infrastructure failures cannot verify acceptance. Static assertions need no test count.

In an AC trace table's Verified by cell, use `[behavioral_test]`, `[regression_check]` or `[static_assertion]`, and `[new]` or `[existing]`. These tags are outside the backticked command. A regression protecting existing behavior can pass on base. Only a check explicitly marked `[new]` is automatically reported as potential plan-defect residue for passing on the original base. Untagged legacy imports keep their earlier reporting contract.

An AC row may also include optional witness polarity tags `[required-behavior]`, `[forbidden-behavior]`, and `[state-preservation]` outside the backticked command (see [Spec and plan format](plan-format.md#ac-trace-table) and [Multi-agent reliability research](multi-agent-reliability-research.md)). When an AC carries `[forbidden-behavior]` without a paired `[required-behavior]` tag on the same AC, plan lint emits a non-blocking warning naming the AC and the risk of an over-restrictive implementation while leaving `problems` empty. Untagged plans keep their exact existing parse output with no `witness_polarity` field and zero new warnings.

A `[new]` behavioral or regression check can also pass on any base for a worse reason: it names test files that do not exist yet, and runners such as vitest or `encore test` skip a missing path and exit 0. The baseline marks that row vacuous (`vacuous`, `missing_tests`), the lane's answer lists it under `vacuous_on_base` rather than `passed_on_base`, a `vacuous_on_base` plan defect is recorded whatever the base, and the check fails until every named file exists (a green iteration that leaves one missing is a non-run). Plan lint warns before the build when a `[new]` check names a missing test file that no step's `Files:` creates.

The shared API also represents `manual_evidence`; it requires evidence explicitly bound to the checked revision. A populated receipt or count is evidence of execution, not proof that a test asserts the right behavior; review and attestation still judge that claim.

## Lane recovery and test-edit review

Each lane assignment records its attempt ID and effective executor timeout. A retry can override the run budget with `assign_lane_iteration.executor_timeout_sec` and `executor_timeout_reason`. Both resume paths reject a request to change the saved budget. The next prompt reads the previous recorded result from that attempt's artifact directory, including after an interrupted dispatch. A missing or mismatched recorded result stops assignment with its path.

If Jev is skipped (including when TypeSafe is not configured, where a heuristic check still flags what it can), the final attester must answer the required flags with evidence.

## Reproductions, replan signal, pause and ready time (unreleased, tracker 1.15.0)

These four features are on by default and add no required argument. A tracker of the same `tracker_format` written before them loads with the defaults and is adopted by its next event.

**Reproductions (`repro_handoff`, default true).** `record_lane_attest` parses the `REPRO R-n:` / `FILE:` / `CMD:` blocks and the fenced file of a PARTIAL or NOT-FIXED output, tolerantly (list markers, bold or backticks around keys, CRLF, a language tag or longer fence), and never refuses a verdict over them. A FIXED verdict stores nothing. Each kept block becomes `task.repros[]`, on the task so it survives a returned lane: `id` (unique per task, renumbered on a collision), `from_lane`, `from_iter`, `reviewed_sha`, `by`, `behaviour`, `file`, `cmd`, `content_sha256`, `content_file` (the file's text lives beside the run's output, never in `tracker.json`) and `status`. At most 5 are kept per attestation, at most 100 KB per file. A block is dropped with a note when its `FILE` is not a plain relative path to a new test file (it must match the run's test paths, stay out of `## Protected paths` and not exist at the reviewed commit), when its `CMD` is not one line naming that file, when the file is already a reproduction of the task, or when the block is malformed. The answer's `repros {stored, notes, then}` says what was kept.

The status moves from `proposed` to `verified` or `rejected` in two steps. `bin/lane-iter.mjs` decides it at the start of the task's next iteration, before the executor runs: the file is written into the lane worktree and the command runs on the lane's commit. `record_lane_iteration` writes the outcome to the task. It is verified only when the command exits non-zero because a test failed. A timeout, exit 126 or 127, a signal, a runner that found no test, an infrastructure failure, a command that names a test file that does not exist, a silent non-zero exit and a pass all reject it, with the reason. A fresh lane that does not start from the reviewed commit verifies on its own base (`same_commit: false`). A verified reproduction is put back into a worktree that lacks it, is a check of the iteration that must pass, and has its file hash compared at the end of the iteration. An edit is recorded and held for the next attester as a `FLAG J-n` (answered `OK` or `PROBLEM`, with the same re-attest rule as a test-edit flag); a deletion also fails the iteration, because a deleted file ran no test, and the file is put back. `assign_wave_merge` adds a verified reproduction that passed on a lane that merges (now, or earlier) to the wave's merge checks (`repro: <task>/<id>`), so it is a check of every later merge. A lane that conflicted or failed to merge adds none. The report has a Reproductions section with where each one ended.

A run created before the setting existed counts as on. `repro_handoff` is fixed at creation: a resume keeps the saved value and ignores a different one without an error.

**Replan signal (`replan_after`, default 2).** `s.replan_after` is an integer 1 to 20, or 0 for off (`create_impl_run` also reads `false` as 0 and refuses anything else). A resume that passes it replaces the saved value; a tracker without it reads as 2. The streak is the number of recorded attestations since the task's last FIXED that were PARTIAL or NOT-FIXED, counted across lanes in time order (`review_streak` in the `record_lane_attest` answer). At the threshold the answer and `impl_status` carry `replan: [{task, streak, findings, instruction}]` (the last 8 findings, summaries capped at 400 characters, read from the attester's output file when the record has none), and one `replan signal` event is recorded for each attestation that leaves the streak at or above the threshold. The executor and attester prompts list the earlier findings from the first rejection on; only the executor's "fix the rule, not the instance" paragraph waits for the threshold. The attester's `PRIOR <lane>#<iter>` lines are parsed tolerantly and stored; a missing or malformed line is never an error. With the setting off, no prompt section, no `review` board and no replan entry appear.

**Pause and unattended.** `pause_impl_run {run_id, reason}` stores `pause {since, reason, by}` and the window in `pauses`; pausing a paused run changes nothing. `route_wave`, `assign_lane_iteration`, `assign_lane_attest`, `assign_wave_merge`, `retry_wave_verification` and `open_wave_gate` refuse with one error while it holds; `record_*`, `reset_lane`, `resolve_task`, `impl_status` and `close_impl_run` work, and a worker already running is not stopped. The pause does not cover the gate run's own `assign_task`. `impl_status.next` leads with the `unpause_impl_run` call. `unattended` is a boolean flag (`create_impl_run unattended`, `set_unattended {run_id, unattended, reason}`, kept with its note in `unattended_note`); a resume that passes it overwrites the saved value. The tracker only records it. `impl_status.next_actions` is one `{tool, args, mechanical, why}` per `next` hint that names a call. `mechanical` is true only for `assign_lane_iteration`, `record_lane_iteration`, `assign_lane_attest`, `record_lane_attest`, `route_wave` with explicit candidates, `assign_wave_merge` and `record_wave_merge`, and false for every `assign_lane_iteration` and `route_wave` that names a task while it is listed in `replan`, for a `route_wave` without candidates, for a hint that says to fix a cause first, for any other tool (a gate, a hold, a reset, a retry, the close) and for every step of a paused run.

**Ready time.** `ready_log` holds `{action, lane?, wave?, ready_at, claimed_at?, claim?, waiting_on}` rows written by ordinary tool calls (500 rows kept; the oldest claimed rows go first). A tracker without it derives the same intervals from `events`, and a tracker that gains it part way through is `mixed`; `ready_time.source` says which (`derived`, `explicit` or `mixed`). The wall clock splits into worker time, ready time (`orchestrator`, `decision`, `paused`) and `other` (time no event accounts for; zero on a well-formed stream). `finished_at`, the modification time of a worker's output file, is stored on the history, attest or merge record that reads it, so the stretch from the worker finishing to the orchestrator recording it is ready time. A lane waiting for its next assignment while a sibling runs is not idle and is not added to the totals. `node bin/ready-time.mjs <tracker.json | run directory> [--json] [--now <iso>]` prints the summary read-only.

Three limits are open: see [KNOWN-ISSUES.md](../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md) (attester-written commands run unapproved in the lane worktree, a reproduction that passes at merge without running a test is only caught in the lane, and a closed task does not hand its reproductions to its replacement). No paid lane has run with these features; the subsystem suites (`test/check-delta.test.mjs`, `test/orchestration-and-timing.test.mjs`, `test/review-lifecycle.test.mjs`, `test/deployments-and-preflight.test.mjs`, and `test/build-loop-*-e2e.test.mjs`) use fake executors and hand-written attester output.

## Baselines and verification

Setup failure stops baseline capture and execution; failed setup receipts remain available. Baselines record base revision, command, cwd, setup and toolchain/dependency fingerprints. Nested tracked dependency manifests and common installation receipts are included. Environment evidence is bounded and is not a complete snapshot of external services or the host.

Comparison prefers structured failing-test identities and compiler codes/messages. Fallback normalized signatures retain multiplicity. Missing, oversized or truncated diagnostics cannot establish unchanged failures. Infrastructure failure and dependency/setup drift cannot qualify a new receipt as an unchanged baseline. Old receipts with incomplete provenance remain visible, and strict new runs treat them conservatively.

`retry_wave_verification {run_id}` preserves the prior merge assignment/result/gate and reruns required checks at the current integration revision. Each wave has two verification retries, independent of the implementation-wave cap. Typed failing receipts offer retry before creating repair tasks. Exhaustion leaves actionable failures or an explicit abort recovery step. Integration-revision or detected environment changes invalidate completion receipts. Checks handed over by `resolve_task`, including `on_base`, must still receive merged verification.

## Remote observations

Push-prevention layers remain active. Every fetch and distinct push URL is observed after merges, across every ref name. Changed or unavailable refs produce persistent incidents with before/after evidence, repository and any match to this run's commits. A nonmatching ref name does not prove external authorship. The tracker holds uncertain publication evidence instead of aborting the build. To keep `tracker.json` readable, each distinct ref snapshot is written once to `remote-refs/<sha256>.txt` beside it and the tracker keeps a compact ref (hash, ref count, file); incidents keep the per-ref changes. Likewise a check's environment receipt is stored once in the tracker's `environments` and rows point to it with `environment_ref`. Trackers written before either keep their inline copies.

Use `resolve_remote_hold {run_id, incident_id, resolution, evidence}`. Resolutions are `external_movement`, `verification_restored`, or `acknowledged_publication`; the last retains publication risk explicitly. Restoration requires an available snapshot, and unexplained changes across an outage require attribution. `verification_restored` stores the new reading of the incident's address only, so a change at another address still gives its own hold at the next merge. Repeated observations do not duplicate incidents. Continue the same build after resolution; `impl_status.next` supplies the recovery step.

**An address that cannot work is not watched.** A push address such as `no-push`, set so that nothing can be pushed, is a local path that leads to no repository. When a build is created, the tracker records each fetch or push address that could not be read and is such a path: it has no scheme and no host, does not start with `~`, and none of `<path>/.git`, `<path>/HEAD` and `<path>.git` exists. `create_impl_run` names them in `warnings`, and the report lists them under `## Addresses not watched`. A merge skips such an address only while it still cannot be read and all three are still missing for certain, and `verification_restored` does not wait for it. Once a repository appears there, the next merge gives a hold for it again. Every other address that cannot be read gives a hold: one with a scheme or a host, one that was readable before, one added after the start, and a path that cannot be checked. A build created before 1.47.1 has no such record and holds for every unreadable address.

`resume_remote_held_run {run_id, evidence}` recovers a legacy build already closed solely because remote refs moved. It preserves closure history, tasks, branches, checks and the linked gate, and refuses a conflicting open implementation run. It does not reopen arbitrary aborted builds. Recovery tests replay the recorded Clauth and workspace teammate-push incidents in isolated fixtures.

## Validation and review order

The implementation surfaces follow the plan's seven review areas:

1. `server/experiment.mjs`, tracker persistence and dispatch identities: durable pending capture, immutable archive publication, bounded evidence and archive export.
2. `server/gate-model.mjs`, review result ingestion and `reconcile_review`: complete review accounting.
3. `bin/check-delta.mjs`, both runners and plan parsing: shared acceptance execution receipts.
4. `server/impl.mjs` remote incident tools and recovery: attributable, recoverable holds.
5. Baseline provenance, failure comparison, verification attempts and completion checks.
6. Finding claims, scope decisions, attestation identity and prompt/skill contracts.
7. Opt-in reduced policy and `bin/study.mjs` (commands `assign`, `blind`, `evaluate`, `analyze`, `check-candidate`; schema 2 randomized multi-arm studies live in the `bin/study-*.mjs` modules): assignment, candidate check, blinded packets, independent-score validation bound to the delivered artifact and all-assigned analysis.

The current `review-tracker` `node:test` subsystem suites (`test/check-delta.test.mjs`, `test/orchestration-and-timing.test.mjs`, `test/review-lifecycle.test.mjs`, `test/deployments-and-preflight.test.mjs`, and `test/build-loop-*-e2e.test.mjs`) exercise these lifecycles through local git repositories and fake Docker/executors without making paid model calls. A real matched-task feasibility study and independent scoring are still needed before making an efficacy claim.
