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

## Acceptance checks

Every real runner check carries contract version 1: kind, execution status, available selected/executed counts, expected acceptance IDs, result, evidence revision, command/cwd and environment receipt. Test output adapters prefer JSON (Jest/Vitest, Playwright, Go, pytest) and support common text summaries (Node TAP, unittest, cargo, pytest, Jest/Vitest, Mocha, RSpec, PHPUnit and dotnet). Unrecognized test coverage stays `unknown` and cannot verify acceptance. Explicit zero-selection/zero-execution, timeouts and infrastructure failures cannot verify acceptance. Static assertions need no test count.

In an AC trace table's Verified by cell, use `[behavioral_test]`, `[regression_check]` or `[static_assertion]`, and `[new]` or `[existing]`. These tags are outside the backticked command. A regression protecting existing behavior can pass on base. Only a check explicitly marked `[new]` is automatically reported as potential plan-defect residue for passing on the original base. Untagged legacy imports keep their earlier reporting contract.

The shared API also represents `manual_evidence`; it requires evidence explicitly bound to the checked revision. A populated receipt or count is evidence of execution, not proof that a test asserts the right behavior; review and attestation still judge that claim.

## Baselines and verification

Setup failure stops baseline capture and execution; failed setup receipts remain available. Baselines record base revision, command, cwd, setup and toolchain/dependency fingerprints. Nested tracked dependency manifests and common installation receipts are included. Environment evidence is bounded and is not a complete snapshot of external services or the host.

Comparison prefers structured failing-test identities and compiler codes/messages. Fallback normalized signatures retain multiplicity. Missing, oversized or truncated diagnostics cannot establish unchanged failures. Infrastructure failure and dependency/setup drift cannot qualify a new receipt as an unchanged baseline. Old receipts with incomplete provenance remain visible, and strict new runs treat them conservatively.

`retry_wave_verification {run_id}` preserves the prior merge assignment/result/gate and reruns required checks at the current integration revision. Each wave has two verification retries, independent of the implementation-wave cap. Typed failing receipts offer retry before creating repair tasks. Exhaustion leaves actionable failures or an explicit abort recovery step. Integration-revision or detected environment changes invalidate completion receipts. Checks handed over by `resolve_task`, including `on_base`, must still receive merged verification.

## Remote observations

Push-prevention layers remain active. Every fetch and distinct push URL is observed after merges, across every ref name. Changed or unavailable refs produce persistent incidents with before/after evidence, repository and any match to this run's commits. A nonmatching ref name does not prove external authorship. The tracker holds uncertain publication evidence instead of aborting the build.

Use `resolve_remote_hold {run_id, incident_id, resolution, evidence}`. Resolutions are `external_movement`, `verification_restored`, or `acknowledged_publication`; the last retains publication risk explicitly. Restoration requires an available snapshot, and unexplained changes across an outage require attribution. Repeated observations do not duplicate incidents. Continue the same build after resolution; `impl_status.next` supplies the recovery step.

`resume_remote_held_run {run_id, evidence}` recovers a legacy build already closed solely because remote refs moved. It preserves closure history, tasks, branches, checks and the linked gate, and refuses a conflicting open implementation run. It does not reopen arbitrary aborted builds. Recovery tests replay the recorded Clauth and workspace teammate-push incidents in isolated fixtures.

## Validation and review order

The implementation surfaces follow the plan's seven review areas:

1. `server/experiment.mjs`, tracker persistence and dispatch identities: durable pending capture, immutable archive publication, bounded evidence and archive export.
2. `server/gate-model.mjs`, review result ingestion and `reconcile_review`: complete review accounting.
3. `bin/check-delta.mjs`, both runners and plan parsing: shared acceptance execution receipts.
4. `server/impl.mjs` remote incident tools and recovery: attributable, recoverable holds.
5. Baseline provenance, failure comparison, verification attempts and completion checks.
6. Finding claims, scope decisions, attestation identity and prompt/skill contracts.
7. Opt-in reduced policy and `bin/study.mjs`: assignment, blinded packets, independent-score validation and all-assigned analysis.

`test/reliability.mjs` exercises these through real tool lifecycles and local git repositories, including fault injection, historical incident/baseline fixtures, generated reconciliation sequences, unavailable remotes, verification retry, task handover and reduced-policy boundaries. The existing generated gate/build and runner suites retain coverage of legacy versioned behavior. No contract test makes a paid model call. A real matched-task feasibility study and independent scoring are still needed before making an efficacy claim.

Validation result for this implementation: all 50 contract-test shards passed, including 20 reliability lifecycle cases and 19 experiment cases; `git diff --check` passed. The stale-revision retry regression confirms that a new gate cycle reviews changed integration code, while verification retries retain their separate budget and earlier evidence.
