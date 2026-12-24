---
type: workflow concept
title: Build Evidence and Acceptance Contracts
description: How acceptance clauses acquire, retain, and lose evidence across build waves, and how to read the Proof table alongside the obligation ledger.
tags: [spec-workflow, acceptance-contracts, build-evidence, reference-oracles]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-24T22:24:01.872Z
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
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-a30734f4e7a86e92bdb913fb
    resource: repo://plugins/spec-workflow/review-tracker/server/obligations.mjs
  - id: openwiki-source-b6ec4c483ee9899aa11111e5
    resource: repo://plugins/spec-workflow/review-tracker/server/reference-oracle.mjs
  - id: openwiki-source-2b73277f46a9c312a9428270
    resource: repo://plugins/spec-workflow/review-tracker/test/contract-complete.test.mjs
  - id: openwiki-source-3ee8cb5d97860ec4e808f57a
    resource: repo://plugins/spec-workflow/review-tracker/test/evidence-retry-reverted-dependency.test.mjs
  - id: openwiki-source-8ac911cd78a0e60c95f328d9
    resource: repo://plugins/spec-workflow/review-tracker/test/operator-accepted-report.test.mjs
  - id: openwiki-source-6a14de18ad39e16e617b740f
    resource: repo://plugins/spec-workflow/review-tracker/test/reference-oracle-freeze.test.mjs
  - id: openwiki-source-a4a0361a18c432f332528dc0
    resource: repo://plugins/spec-workflow/review-tracker/test/review-clause-handover-provenance.test.mjs
generated: { by: "openwiki/0.11.0", at: "2026-12-24T22:24:01.872Z" }
---

# Build Evidence and Acceptance Contracts

An acceptance contract describes what the build must establish. Evidence belongs to an obligation at a revision, not to a criterion forever. Use `impl_status.contract_obligations` to see what counts at the current integration head and why.

## Declare the obligations

In the [plan format](../../docs/plan-format.md), each numbered acceptance criterion (`AC-n`) states an observable outcome and includes a fenced YAML `contract`. The contract distinguishes `requires`, `ensures`, `invariants`, and `assumes`. Each `ensures` and `invariants` clause becomes an obligation and needs a citing retained test pin. A contract can designate an `ensures` clause for review rather than machine verification.

The [contract checker](../../plugins/spec-workflow/review-tracker/bin/contract-check.mjs) takes a spec and plan and reports missing or malformed contracts, unmapped obligations, unknown citations, and assumption registry errors. Undefined assumption IDs are warnings. The [coverage check](../../plugins/spec-workflow/review-tracker/server/contract.mjs) credits only retained pins: duplicate IDs and pins outside the trace table do not add coverage. Passing establishes that the plan maps the clauses, not that the implementation satisfies them. See [Plan Review](plan-review.md) and [Verification Maps](verification-maps.md).

## Evaluate evidence at the integration head

```mermaid
flowchart TD
    AC[Contract clauses] --> Pins[Retained pins for plan coverage]
    AC --> Machine[Tracker checks and receipts]
    AC --> Review[Aggregate review task standings]
    Freeze[Frozen reference and harness] --> Machine
    Review --> Landing[Landing revisions and operator rulings]
    Landing --> Ledger[Evaluate obligations at current head]
    Machine --> Ledger
    Merges[Final merge path history] --> Ledger
    Ledger --> Close[Contract completion gate]
    Ledger --> Classes[Evidence by class]
    Receipts[Last merge receipts and saved final manual receipts] --> Proof[Proof table]
```
The ledger drives the contract completion gate and the clause-level evidence report; the criterion-level Proof table uses recorded receipts instead.

### Aggregate reviewer judgment across tasks

For a `verify: review` clause, the tracker starts with every plan step delivering the criterion and qualifying proposed re-judges. It follows `landed_by` and `superseded_by` handovers to the current work holders. A task still open keeps the clause pending. Reviewer judgment requires a `FIXED` attestation whose snapshot matches the task's final lane head, and credit is anchored to the merge that lands the lane, not the attested commit. One landed judgment does not cover every contributing step. See [review aggregation](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L3488-L3616).

A waiver or an operator-accepted task can settle a review clause as `operator_accepted`, not as reviewer proof. A contributing task closed `on_base` without review, or done without a `FIXED` judgment of its final head, can leave the clause pending with `needs_rejudge`. Route a fresh proposed task explicitly for that AC. A qualifying re-judge is not a finding or failed-check repair; it must start after the work's landing or, for a closed task, after its resolution, and must itself land. A qualifying `FIXED` re-judge can replace an earlier ruling or fill a review gap; a qualifying operator-accepted re-judge can settle an unreviewed gap without supplying proof. Inheriting an AC through handovers does not make a task explicitly routed for another AC its re-judge or clear a separate waiver. See the [handover regression](../../plugins/spec-workflow/review-tracker/test/review-clause-handover-provenance.test.mjs#L65-L77).

### Carry or invalidate evidence after a merge

Ordinary passing tracker checks and landed reviewer judgments may carry from a recorded final wave merge. The ledger compares the obligation's dependency set with changed paths in subsequent final wave merges. A slash-terminated entry covers a directory subtree; other entries match exactly. A matching change makes the evidence stale. Carry fails closed if the origin is not a recorded final merge, the set is empty, a later final merge lacks changed paths, or the current head is not the last final merge head. An operator ruling can also go stale: if it has no landing revision, its anchor is the last final merge before the ruling sequence, or the run base if there is none. Receipt and oracle evidence require the current head rather than carrying. See the [ledger rules](../../plugins/spec-workflow/review-tracker/server/obligations.mjs#L94-L223).

A verification retry at the same head as the final merge can contribute rows to that head's ledger entry, with later rows taking precedence per command. Evidence at a different, non-final retry head cannot carry. The final path list is diffed from the previous final wave merge, not from the failed attempt: if a retry reverts an attempted dependency change, the dependency may be absent from that list, but the earlier check or judgment is still stale. See the [retry regression](../../plugins/spec-workflow/review-tracker/test/evidence-retry-reverted-dependency.test.mjs#L9-L47) and [Build Waves](build-waves.md).

## Freeze the reference before verifying production

The plan's `## Reference oracles` section uses one declaration bullet per AC, naming the reference step, reference and harness files, a separate corpus directory ending in `/`, and an interface. The optional positive `min cases` defaults to 100. The parser ignores ordinary prose but reports malformed list items and AC-led lines rather than silently skipping them. The reference step delivers no AC. Exactly one production step delivers the oracle-backed criterion, depends on the reference step, and does not list the reference files. Its trace check is exactly `node <harness>` or `python3 <harness>`. See [oracle parsing and validation](../../plugins/spec-workflow/review-tracker/server/reference-oracle.mjs#L25-L175).

The merge that lands the reference step freezes the files at the merged head, not at attestation time. Naming a frozen path in a task does not authorize editing it: an operator must use `approve_protected_edit` for the task and path at the current integration base. An approval at an older base does not carry forward; the merge landing an approved edit freezes the reference again. The corpus is append-only and is replayed by the harness. See the [freeze tests](../../plugins/spec-workflow/review-tracker/test/reference-oracle-freeze.test.mjs) and [tracker reference](../../plugins/spec-workflow/review-tracker/README.md).

A zero exit alone does not earn oracle credit. The [row judge](../../plugins/spec-workflow/review-tracker/server/reference-oracle.mjs#L197-L250) rejects reported counterexamples and reference files that change during the check or differ from the freeze outside approved paths. It also requires the `holds` line, a seed, at least the minimum number of cases, and a reported replay count equal to the tracked corpus size. An oracle-backed machine obligation is pending before the freeze and needs a qualifying tracker-run result at the current head and frozen digest to earn property-tested credit.

## Close the build and interpret the report

A hold or a violated linked assumption blocks an obligation even when evidence is present. For `close_impl_run` with `outcome: complete`, the [contract gate](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L3758-L3764) treats `satisfied` and `operator_accepted` as settled and blocks on any other status. A failed merge can leave clauses violated; a passing repair wave can clear that blocker. The outstanding-contract hint is diagnostic, not itself a runnable next action.

Runtime proof is a separate completion check. The [plan format](../../docs/plan-format.md#L267-L281) distinguishes claims with automatic checks or manual procedures from claims with an operator-supplied `unprovable` reason. Completion requires qualifying receipts on the current merged target, not just a passing merge. Close also rechecks claims recorded in the latest merge's runtime evidence. An `unprovable` reason explains why a claim is not shown locally; it is not evidence.

- **Proof** is the criterion-level view in a rules-2 report. It lists claims not shown locally and their reasons, then shows one row per AC in plan order. An explicit reason produces `not shown locally: <reason>`; otherwise the row uses the receipt recorded on the last merge, with saved final manual receipts taking precedence. It does not look up live receipts or fall back to earlier merges. Receipt rows show the merged revision (repository aliases and heads in a workspace). Without a reason or recorded receipt, the row says `no proof recorded`.
- **Evidence by class** is the [clause-level view](../../plugins/spec-workflow/review-tracker/server/evidence-report.mjs). It separates satisfied machine checks, satisfied reviewer judgments, and **Accepted by the operator**. An operator-accepted clause appears once, with its revision and ruling reason, not as reviewer proof or under **Not established**. Other unsettled clauses appear under **Not established** with status and reason. Unverified environmental assumptions are listed separately; waived checks, attest-only tasks, no-test criteria, and undefined assumptions are outside verification scope. Property-tested entries show the case count, seed, and reference digest prefix: evidence from a finite run, not a general proof.

Read the two views together. A Proof receipt does not establish every clause, and a clause can remain satisfied through carried evidence without producing a new Proof receipt. Model conformance is separate: spec-guard evidence does not populate the build report's bounded-model bucket. See [Property Guards](property-guards.md).
