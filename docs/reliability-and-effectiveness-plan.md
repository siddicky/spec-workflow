# Spec workflow reliability and effectiveness implementation plan

Status: Implemented in the local checkout for plugin 0.9.0 / tracker 1.13.0. The sections below retain the implementation requirements. See [contracts, recovery and validation](reliability.md) and [study tooling](experiments.md). The matched-task empirical comparison remains a future study; reduced review is opt-in.

Repair correctness and recovery first, then experiment with reducing review overhead. Changing review policy while fixing the harness would make the experiment difficult to interpret.

This plan follows the review of `stack_united/notes/specflow-data` and the local experiment-capture implementation. At review time the checkout was based on `3503c85`, with experiment-mode changes uncommitted. The review identified gate-reconciliation gaps, conditional zero-test detection, remote-ref aborts and lossy baseline comparison. The implementation now addresses these alongside experiment capture reliability.

The earlier 4/17 completion figure indicates workflow friction, not a defensible failure rate: the attempts include deliberate stops, rebuilds and a toy run.

Note: the red-first phase this plan mentions was removed in 0.11.0. The mentions below are kept as history.

## Implementation order

| Order | Change | Priority | Dependency |
|---|---|---|---|
| 1 | Harden experiment capture and export | P0 for measurement | Existing experiment changes |
| 2 | Require review findings to reconcile with the ledger | P0 for correctness | Independent of 1 |
| 3 | Validate that acceptance checks exercised behavior | P0 for correctness | Independent of 2 |
| 4 | Replace false remote aborts with attributable, recoverable holds | P1 | Independent |
| 5 | Make baselines reproducible and verification retryable | P1 | Check result contract from 3 |
| 6 | Bound blocking findings to agreed requirements and stakes | P1 | Reconciliation from 2 |
| 7 | Compare standard and reduced-review policies | Experimental | 1–6 validated and frozen |

Each row should be a separate reviewable change.

## 1. Harden experiment capture and export

The new mode addresses missing history, timestamps and episode linkage. Reinspection identified additional work:

- Give every dispatch a stable attempt ID. Export currently keys some calls by prompt path; reusing a prompt during retries can collapse distinct attempts.
- Preserve completed call metadata. Later snapshots can reread missing source logs and replace previously captured model/usage values with null. Export should resolve immutable evidence associated with the attempt.
- Record executor assignments without results. A killed or abandoned executor must remain visible even if it never writes `result.json`.
- Make archive writes atomic and recoverable. Exclusive file creation prevents replacement, but a crash during writing can leave a truncated file. Use temporary files, flush and atomic publication.
- Separate tracker success from capture failure. Persist a capture-pending record with the tracker mutation, retry capture idempotently, and expose degraded capture explicitly. An archive failure must not encourage replaying an already successful mutation.
- Use the archived manifest for gate inheritance and export. Continuing an enrolled build should not depend on the original manifest still existing at its initial path.
- Replace recursive discovery of arbitrary `*_path` fields with explicit evidence schemas. Resolve relative paths against their owning artifact, and bound traversal and bytes.
- Preserve protocol, skill, companion and runtime versions alongside intended and actual workflow settings.

**Acceptance:** Reused prompts produce distinct attempts; completed and interrupted calls survive source deletion; a crash during capture can be repaired without rerunning work; missing/corrupt evidence produces diagnostics; export works from the archive alone.

**Validation:** Add fault-injection, repeated-dispatch, interrupted-executor and source-removal tests. Existing passing tests do not cover these cases.

**Primary implementation surface:** `review-tracker/server/experiment.mjs`, `server/review-tracker.mjs`, `server/impl.mjs`, `bin/experiment.mjs`, companion telemetry and experiment contract tests. Paths are relative to `plugins/spec-workflow/`.

## 2. Require review findings to reconcile with the ledger

Keep finding-based consensus, but require a complete accounting of every review.

Implement a versioned structured review result containing local finding IDs, severity, evidence and reviewed revision. Recording a result retains its raw output and creates pending reconciliation entries. Each finding must map to one of:

- A new ledger finding.
- An existing finding as a duplicate.
- An explicit rejection with evidence.
- A permitted deferred item.

The gate stays held while any returned review is unreconciled. A `FIX-FIRST` count inconsistent with its finding list is a contract error. A valid zero-finding review can reconcile immediately.

Apply this to discover, verify and attack lanes. Model allegations must not become automatically adopted defects.

**Acceptance:** The pilot scenario—`FIX-FIRST (2)` with an empty ledger—cannot offer completion. Duplicate ingestion is idempotent; rejected findings do not continue blocking; revised output invalidates its earlier reconciliation.

**Validation:** Exercise the complete tool lifecycle, not just `gateHolds()`, and extend generated gate sequences.

**Primary implementation surface:** Review result ingestion, `server/gate-model.mjs`, `next_action`, review prompt contracts and stage skills.

## 3. Validate acceptance evidence in every build mode

Introduce a shared check-result contract covering:

- Check kind: behavioral test, static assertion, regression check or manual evidence.
- Execution status: ran, did not run, infrastructure failure or unknown.
- Selected/executed test counts where supported.
- Expected test or acceptance identifiers.
- Result and evidence revision.

Apply it to ordinary green builds, red-first builds and merged verification. Current successful-but-empty detection is conditional on a prior red phase.

Use structured runner reports where available. Explicitly identified test commands selecting zero tests cannot satisfy acceptance. Unknown execution coverage stays unknown; static commands must not be rejected merely because they have no test count.

Classify whether an acceptance check protects existing behavior or proves new behavior. Passing on the base is not automatically a plan defect.

**Acceptance:** Zero matched tests cannot produce verified acceptance; legitimate static checks and existing-behavior regression tests remain valid; merge checks enforce the same rules as lane checks.

**Validation:** Test each supported runner adapter, zero-selection exit-zero cases, unknown output, static checks, existing-behavior checks and consistency between lane and merge results.

**Primary implementation surface:** `bin/check-delta.mjs`, `bin/lane-iter.mjs`, `bin/wave-merge.mjs`, plan parsing and completion predicates in `server/impl.mjs`.

## 4. Replace arbitrary remote movement as an abort condition

Retain existing push-prevention mechanisms. Treat remote changes as observations requiring attribution.

Record before/after refs, affected repository and available evidence of publication by this run. Distinguish external remote movement, possible publication by the run and unavailable remote verification.

Use a persistent, recoverable hold for unresolved publication evidence. Resolving it records evidence and permits the same build to continue. Missing network access is not a clean remote check.

Do not fix this by watching only `spec-ralph/*`: that misses publication under other names. Stronger execution isolation is a separate architectural option; attribution alone cannot provide prevention.

**Acceptance:** The two recorded teammate-push incidents can resume without rebuilding or losing work. Suspected publication remains visible and requires resolution. Repeated checks do not create repeated incidents.

**Validation:** Replay unrelated branch/PR ref movement, suspicious run-associated movement, unavailable snapshots, repeated observations, resolution and process restart.

**Primary implementation surface:** Remote snapshots, merge recording, abort/hold state, recovery tools and `impl_status.next` in `server/impl.mjs`.

## 5. Make baselines reproducible and verification retryable

Capture baselines only after environment setup succeeds. Record the base commit, command, working directory, toolchain, dependency fingerprints and setup result.

Prefer stable test IDs and structured compiler diagnostics. For fallback text signatures, preserve multiplicity, expose truncation, refuse an automatic unchanged conclusion when evidence is incomplete, and distinguish infrastructure failures from application failures.

Add a bounded verification retry at the same integration revision. Preserve prior attempts, rerun required checks, and consume a verification-attempt budget rather than an implementation wave. Relevant code, check or environment changes invalidate the earlier receipt.

Keep task supersession and `on_base` resolution already present in the code. Validate them against the old failed runs rather than implementing them again.

**Acceptance:** Unchanged baseline failures remain distinguishable from new failures; dependency/setup drift cannot silently qualify as a baseline; a transient check failure can recover without fabricated repair tasks or another implementation wave.

**Validation:** Replay the dependency-installation baseline failure and transient Docker failure; test repeated normalized failures, truncated diagnostics, changed environments, stale revision receipts, retry exhaustion and resolved tasks awaiting verification.

**Primary implementation surface:** Setup/baseline capture, shared check comparison, wave merge state, verification attempts and completion predicates.

## 6. Enforce review scope

Extend blocking findings with a requirement or stakes reference, trigger, consequence and evidence. Keep new scope distinct from violations of the approved contract.

The deterministic layer validates required fields and allowed dispositions. Human or model judgment still determines whether evidence supports a claim; a populated field is not proof.

Fix attestation addresses the original claim. Newly discovered concerns receive separate finding IDs and their own scope decision. Explicit overrides retain unresolved risk rather than rewriting it as fixed.

Keep the interview ambiguity score as a discussion aid. Do not present it as calibrated confidence or use it as an experimental quality outcome.

**Acceptance:** Successive attestations cannot silently expand a task's contract; genuine release-blocking risks can still enter the ledger; deferred scope remains traceable.

**Validation:** Cover acceptance violations, stakes violations, unsupported claims, new scope raised during attestation, deferred items and explicit overrides.

**Primary implementation surface:** Finding schema, adjudication, prompt contracts, spec stakes and review/build stage instructions.

## 7. Compare review policies after stabilizing the harness

Compare two explicit policies on the same harness version:

- **Standard:** Existing review schedule.
- **Reduced review:** Deterministic checks on every merge, focused task attestation, and broad review at predefined integration boundaries and final completion.

Keep red-first fixed across both arms initially. Test it separately later. Keep model settings, budgets, initial task/base and evaluation protocol comparable.

Use matched tasks, randomized arm assignment and an evaluator blind to the arm. Include every assigned episode, including aborts and failures to deliver.

Primary outcomes are verified delivery rate and independently measured important defects, reported together so an arm cannot look good simply by failing to deliver difficult tasks. Secondary outcomes are elapsed time, provider usage, measured human intervention and recovery attempts. Predefine evaluation windows and treatment of missing measurements.

Start with a small feasibility pilot to validate capture and scoring. Use its variability to choose the comparison's sample size; do not claim efficacy from a few ceiling-scoring tasks.

**Acceptance:** The assigned arm, actual settings, departures, all attempts, final revisions and independent evaluations can be reconstructed for every episode. Missing data is explicit. Outcome comparisons include non-delivery and capture failures.

**Primary implementation surface:** Explicit policy configuration, experiment protocol and dataset validation, independent evaluator and analysis tooling.

## Release criteria

Ship correctness fixes once their reproductions and regression suites pass. Ship reduced review as an opt-in policy until the comparison supports changing the default.

Keep versioned contracts for legacy runs and export schemas. Ensure `next_action` always provides a valid recovery step for every newly introduced hold. Keep existing evidence and unresolved risk intact during migrations.

Implementation coverage follows all seven rows: durable capture/retry and archive-only export; versioned review reconciliation; shared check receipts; attributable remote holds and legacy-abort recovery; provenance-aware baselines and bounded verification retry; explicit finding scope and original-claim attestation; and opt-in reduced policy plus randomized matched assignment, blinded evaluator packets, independent-score validation and all-assigned analysis.

Validation uses the existing complete contract suite plus experiment and reliability lifecycle tests, including archived historical incident/baseline fixtures and generated reconciliation sequences. No paid lane calls are made by these tests. The external feasibility pilot, sample-size choice and efficacy comparison require actual matched tasks and independent evaluations; no result is inferred from contract-test success.

Validation result: all 50 contract-test shards passed, including 20 reliability lifecycle cases and 19 experiment cases. `git diff --check` passed. Changes remain local and uncommitted.
