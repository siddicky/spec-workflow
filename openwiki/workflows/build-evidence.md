---
type: workflow concept
title: Acceptance Contracts, Evidence Ledger, and Reference Oracles
description: How acceptance clauses become build obligations, how the tracker judges evidence at a revision, and what the completion report establishes.
tags: [spec-workflow, acceptance-contracts, build-evidence, reference-oracles]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-21T08:14:08.306Z
sources:
  - id: openwiki-source-db1a3dcf4a011d7372a37d95
    resource: repo://docs/plan-format.md
  - id: openwiki-source-5d92cc3f94124a65f41cba13
    resource: repo://plugins/spec-workflow/review-tracker/bin/contract-check.mjs
  - id: openwiki-source-a2344b5bfe40624b6b651164
    resource: repo://plugins/spec-workflow/review-tracker/README.md
  - id: openwiki-source-19a29c2a8a8a2a89bda81b2b
    resource: repo://plugins/spec-workflow/review-tracker/server/contract.mjs
  - id: openwiki-source-eb9640afef6c6f7b340210e5
    resource: repo://plugins/spec-workflow/review-tracker/server/evidence-report.mjs
  - id: openwiki-source-a30734f4e7a86e92bdb913fb
    resource: repo://plugins/spec-workflow/review-tracker/server/obligations.mjs
  - id: openwiki-source-b6ec4c483ee9899aa11111e5
    resource: repo://plugins/spec-workflow/review-tracker/server/reference-oracle.mjs
  - id: openwiki-source-2b73277f46a9c312a9428270
    resource: repo://plugins/spec-workflow/review-tracker/test/contract-complete.test.mjs
  - id: openwiki-source-6a14de18ad39e16e617b740f
    resource: repo://plugins/spec-workflow/review-tracker/test/reference-oracle-freeze.test.mjs
generated: { by: "openwiki/0.11.0", at: "2026-12-21T08:14:08.306Z" }
---

# Acceptance Contracts, Evidence Ledger, and Reference Oracles

An acceptance contract describes what the build must establish. Evidence is recorded against an obligation and a revision, not treated as a permanent pass for the whole acceptance criterion.

## Declare the obligations

In the [plan format](../../docs/plan-format.md), each numbered acceptance criterion (`AC-n`) states an observable outcome and includes a fenced YAML `contract`. The contract distinguishes `requires`, `ensures`, `invariants`, and `assumes`. Every `ensures` and `invariants` clause becomes an obligation, and every such clause needs a citing retained test pin. A contract may designate an `ensures` clause for review rather than machine verification.

The [contract checker](../../plugins/spec-workflow/review-tracker/bin/contract-check.mjs) takes a spec and a plan and reports missing or malformed contracts, unmapped obligations, unknown citations, and assumption registry errors. Undefined assumption IDs are warnings. The [coverage check](../../plugins/spec-workflow/review-tracker/server/contract.mjs#L473-L502) only credits retained pins: duplicate IDs and pins outside the trace table do not add coverage. Passing this check establishes that the plan maps the clauses, not that the implementation satisfies them.

```mermaid
flowchart TD
    AC[Spec contract clauses] --> Pins[Retained plan pins]
    AC --> Ledger[Obligation status at current head]
    Ref[Reference step lands] --> Freeze[Frozen reference and harness]
    Freeze --> Run[Tracker-run oracle check]
    Run --> Ledger
    Review[Accepted reviewer attestation at landing revision] --> Ledger
    Ledger --> Report[Evidence by class]
```
The diagram shows how plan coverage is checked separately from the evidence that reaches the build report.

## Freeze the reference before verifying production

The plan’s `## Reference oracles` section names the reference step, reference and harness files, a separate corpus directory, an interface, and optionally a minimum case count (default 100). The reference step delivers no acceptance criterion. Exactly one production step delivers the oracle-backed criterion, depends on the reference step, and does not list the reference files. Its trace row runs exactly `node <harness>` or `python3 <harness>`. See the [oracle declaration and validation](../../plugins/spec-workflow/review-tracker/server/reference-oracle.mjs#L38-L174).

The merge that lands the reference step freezes the files at the merged head, not at attestation time. Naming a frozen path in a task does not authorize editing it: an operator must use `approve_protected_edit` for the task and path at the current integration base. An approval at an older base does not carry forward; the merge landing an approved edit freezes the reference again. The corpus is append-only and is replayed by the harness. See the [freeze tests](../../plugins/spec-workflow/review-tracker/test/reference-oracle-freeze.test.mjs) and [tracker reference](../../plugins/spec-workflow/review-tracker/README.md#L74).

A zero exit alone does not earn oracle credit. The [row judge](../../plugins/spec-workflow/review-tracker/server/reference-oracle.mjs#L228-L250) rejects reported counterexamples and reference files that change during the check or differ from the freeze outside approved paths. It also requires the `holds` line, a seed, at least the minimum number of cases, and a reported replay count equal to the tracked corpus size. An oracle-backed machine obligation is pending before the freeze and needs a qualifying tracker-run result at the current head to earn property-tested credit.

## Read the evidence at the current head

The [obligation ledger](../../plugins/spec-workflow/review-tracker/server/obligations.mjs) distinguishes tracker-run checks and receipts from accepted reviewer attestations. When review evidence is tracked by landing revision, an accepted attestation remains pending until its lane lands. Receipt and reference-oracle evidence count only at the head where they were taken.

For evidence eligible to carry, the tracker compares the obligation's dependency set with the changed paths of subsequent final wave merges. A dependency ending in `/` covers paths below that directory; other entries match exact paths. A matching change invalidates the evidence. Carry also fails closed if the originating head is not a recorded final merge, the dependency set is empty, a later final merge lacks changed paths, or the current head is not the last final merge head.

## Close the build and interpret the report

A hold or a violated linked assumption blocks an obligation even when check evidence is present. Before requesting `close_impl_run` with `outcome: complete`, consult `impl_status` for completion blockers. A failing merge can leave clauses violated and prevent completion; a passing repair wave can clear the blocker. The outstanding-contract hint is diagnostic, not itself a runnable next action. See the [completion tests](../../plugins/spec-workflow/review-tracker/test/contract-complete.test.mjs#L104-L147) and [Build Waves](build-waves.md).

The [evidence report](../../plugins/spec-workflow/review-tracker/server/evidence-report.mjs) separates satisfied machine obligations from satisfied reviewer judgments; other obligations go under **Not established** with their status and reason. Unverified environmental assumptions are listed separately. Waived checks, attest-only tasks, no-test criteria, and undefined assumptions are outside verification scope. Property-tested entries report the case count, seed, and a reference digest prefix. This is evidence about a finite run, not a general proof. Post-build bounded modeling belongs to [Property Guards](property-guards.md); spec-guard evidence is not included in the build report's bounded-model bucket.
