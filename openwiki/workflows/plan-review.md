---
type: workflow
title: Plan Format and Review Gates
description: How an approved spec becomes a reviewed plan, and how the tracker turns plan steps, acceptance criteria, and pins into build tasks and proof obligations.
tags: [planning, review-gates, acceptance-criteria, build-proof]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-26T19:28:40.996Z
sources:
  - id: openwiki-source-db1a3dcf4a011d7372a37d95
    resource: repo://docs/plan-format.md
  - id: openwiki-source-02f8dcdd9f8f39ae4a2ff2a8
    resource: repo://plugins/spec-workflow/review-tracker/server/gate-model.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-939c9b54d2b6526967de4edd
    resource: repo://plugins/spec-workflow/review-tracker/server/orchestration.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-ea528ad27affa468ffcbf1ff
    resource: repo://plugins/spec-workflow/review-tracker/test/builds-on.test.mjs
  - id: openwiki-source-867376aa25d14fa93130dea5
    resource: repo://plugins/spec-workflow/review-tracker/test/cap-rule.test.mjs
  - id: openwiki-source-8109aa153be36f59790ef623
    resource: repo://plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs
  - id: openwiki-source-271422573082af3789cea4ec
    resource: repo://plugins/spec-workflow/review-tracker/test/property-manual-verification-prose.test.mjs
  - id: openwiki-source-65acea8be692ee9cae7e02b2
    resource: repo://plugins/spec-workflow/review-tracker/test/property-pin-prose-scope.test.mjs
  - id: openwiki-source-11a60ec2906ae90d49f85f02
    resource: repo://plugins/spec-workflow/review-tracker/test/property-plan-command-scope.test.mjs
  - id: openwiki-source-4090646be7d9c0a50b3633d5
    resource: repo://plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs
  - id: openwiki-source-fce4728ddc5e02abc2e2e380
    resource: repo://plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs
  - id: openwiki-source-24921fbc2a6510b48eebaafd
    resource: repo://plugins/spec-workflow/skills/spec-guard/SKILL.md
  - id: openwiki-source-9cade3496b085f2b84ecf51f
    resource: repo://plugins/spec-workflow/skills/spec-interview/SKILL.md
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-26T19:28:40.996Z" }
---

# Plan Format and Review Gates

The approved spec says **what must be true**. The plan says **which steps deliver it and how to tell**. The review gate decides whether the plan still has unresolved defects; the operator decides whether to approve it. Neither a gate result nor approval proves that the implementation works. The build checks the approved plan again and collects evidence on the revisions it actually builds.

## From spec to task declarations

`/spec-interview` writes `.claude/specs/<slug>.md`. Immediately after `## Goal`, the template's `## Project state` records whether the work is new or existing, the modules, interfaces, data or conventions it must fit (with `path:lines`), and the limits it must respect. It is a weight-3 interview entity: settle it before offering the spec for approval. If nothing exists yet, say so explicitly. `/spec-ralplan` requires an approved spec and checks each step against those limits; ignoring one is a plan defect. It writes `.claude/specs/<slug>.plan.md` and copies `## Stakes` into it so wave reviewers can judge findings without needing the spec. See the [spec lifecycle](spec-lifecycle.md) and the [format reference](../../docs/plan-format.md).

Number the top-level steps under `## Steps`. Each becomes one `T-n` task with one acceptance decision, so split independently testable behaviors rather than putting them in one diff that must be accepted or rejected as a whole. Give shared code one writer and make consumers depend on that step.

| Author in every step | How the tracker uses it |
|---|---|
| `Depends on: step 2, step 4` or `Depends on: none` | `route_wave` waits for dependencies to land (or be skipped). Ranges such as `steps 3-5` parse; unknown step numbers and cycles block creation. A plan with no dependency lines at all warns and routes by plan order and file overlap rather than inferred dependencies. |
| `Files:` with backticked repo-relative paths to create or edit | Use this explicit write declaration, including continuation bullets if useful. `route_wave` keeps two tasks with overlapping stored paths in the same repo out of one wave, subject also to `max_lanes`. A step with no recognized path warns: routing cannot infer its overlap. |
| `Builds on:` with backticked repo-relative paths, or `Builds on: nothing (new)` | Cite what the step relies on, not what it writes. Put line ranges or symbol notes **outside** the path's backticks. Each citation must be in the step repo's base commit tree or on the `Files:` line of a direct or transitive dependency in that repo. Untracked or checkout-only files, another repo's tree, and unrelated steps' declarations do not count. |

A missing `Builds on:` line is a parser **warning**, not a creation error; a malformed or unresolved citation is a **problem** that blocks creation. The authoring and approval rule is stricter: `/spec-ralplan` must not offer the plan until the preview has neither kind of `Builds on:` diagnostic. Preview checks the recipe's `base_branch` tip, or the checked-out commit without a readable recipe, and reports the commit it used. Creation checks the build head, which new builds require to be that branch tip. Record the source research separately under `## Research bases` as `Repo | Ref | Commit` with full SHAs; preflight reports changed paths on drift, except for a change that only records the plan and optionally its matching spec. For workspace plans, see [multi-repo builds](multi-repo-builds.md).

**Lane text is not routing or tamper state.** `parsePlan` stores task `files` and `names_text` from the full step body before clipping `step_text` for lanes and attesters. `files` comes from recognized backticked path mentions outside `Builds on:`, not just from `Files:`; the citation resolver, by contrast, uses only a dependency's explicit `Files:` declarations. `names_text` removes `Builds on:` and its continuation bullets. Tamper protection fails an iteration that edits a protected path or modifies or deletes a check's program script unless the step names the path or basename in that text. A read citation cannot grant that exemption or serialize two readers, even when its line crosses the clip boundary. Older stored tasks without the derived fields fall back to `step_text`.

## Checks, pins, and proof

- **`## AC trace table`** uses `| AC | Delivering step | Verified by |`. Map every spec `AC-n` to its delivering step(s) and an observable check. The parser selects the first eligible backticked command whose program resolves on the login `PATH`; a row with no runnable check is a problem. One delivering step with a check in its own repo gets a local check on each iteration and a rerun at merge once it has landed. A multi-step check waits at merge until its delivering work lands; a check running in a different repo from its sole step is also merge-only. Tag intent (`[behavioral_test]`, `[regression_check]`, `[static_assertion]`) and whether it covers `[new]` or `[existing]` behavior. A regression check can legitimately pass on base. For new behavior, choose a selector that would fail without it, not a bare suite, an existence test, or `true`. Declare the test files a `[new]` check names in the delivering work: the preview warns about missing or misrouted files, and a runner's exit zero with a named test missing is not proof.
- **`## Pins`** records concrete assertions, one `- P-<ac>.<n> <behaviour>` per line, or `- AC-<n>: no test: <refactor | absence | docs> — <reason>` when no test can pin the criterion. A pin is required test coverage for the verify lane on the merged head, not a test that a review lane writes first. Make the AC's check run those tests. Pin lint does not make the section a parser prerequisite. It can flag malformed or dangling pins and overloaded steps: more than eight pins, or at least five spanning files in at least three areas, is a signal to split.
- **`## Verification`** lists repo-wide checks such as the full suite, type-check, or lint. They run at merge and are compared against base failure signatures so pre-existing failures do not create repair tasks. A unique `[manual:device]`-style bullet instead names a manual claim; its prose is not executed. Supply its procedure in `runtime.manual_checks` and record a receipt on the merged revision. Optional `## Test paths` extends test-file recognition, and `## Protected paths` names globs guarded against undeclared edits.

Before offering approval, run the read-only preview (used by `/spec-flow` as well):

```sh
node plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs .claude/specs/<slug>.plan.md
```

It uses the build's `parsePlan` and reports checks, task dependencies, dependency-free wave-one candidates, coverage pins, diagnostics, and the base checked for citations. The candidates are not a final schedule: actual routing also applies file overlap and the lane limit.

### Property checking is not a new-build gate

For new builds (1.26.0 and later), `propertyPlanProblems` rejects a `[property: ...]` marker immediately after a pin ID, a `## Property files` section, or a tracker-run check that names `tlc-check.sh`. It looks at selected AC and Verification commands and `runtime.checks` argv, not incidental mentions in prose, pin descriptions, or manual bullets. It is a command-text check, not an inspection of scripts called indirectly by project commands.

Use [`/spec-guard`](../../plugins/spec-workflow/skills/spec-guard/SKILL.md) after a build closes `complete`: the operator picks known issues, then the guard checks bounded rules and records results (including counterexamples) in `<slug>.guards.md` and the known-issue status. This never gates the build or edits implementation code. Open legacy builds resume under their original rules: a property pin's static-assertion runner needs the `P-n.n: holds` output, and missing, altered, or symlinked bound property files can invalidate evidence and pause the run. Legacy parsing is not permission to put property checks in a new plan.

## Review cycle and gate decision

`/spec-ralplan` previews the draft and confirms the paid review configuration with the operator before `create_run`. In default `adversary` mode the verify lane sees the ledger and checks the AC trace, check strength, and past fixes; the discover lane is blind to earlier findings. `combo` adds attack coverage. `light` is an operator-selected one-verifier run with no blind follow-up; `advisory` is attack-only and has no merits gate, though missing reconciliation or runtime evidence can still produce `HELD`. See [model lanes](../integrations/model-lanes.md) for dispatch and failover.

```mermaid
flowchart TD
    Draft["Draft and preview plan"] --> Review["Verify with ledger and discover blind"]
    Review --> Ledger["Reconcile reports and deduplicate defects"]
    Ledger --> Decision["Adjudicate with evidence and approve new scope"]
    Decision --> Fix["Land adopted fixes and attest independently"]
    Decision --> Gate{"Gate status"}
    Fix --> Gate
    Gate -->|Needs work under cap| Again["Repair or run a confirmation cycle"]
    Again -->|Repair| Fix
    Again -->|New cycle| Review
    Gate -->|Open or held at cap| Approval["Operator approval or explicit override"]
    Approval -->|Approved and build authorized| Build["Build validates plan and collects proof"]
```
*Plan-review cycle in the normal gated modes: tracker decisions drive revisions and confirmation, while approval and build proof are separate.*

1. **Record and reconcile.** `next_action` drives the cycle through assignment, return and follow-up. A version-1 `SPEC_FLOW_REVIEW` receipt identifies the reviewed revision and each local finding; CRITICAL/MAJOR entries include scope, trigger and consequence. `reconcile_review` maps every local ID to a new or duplicate ledger finding, an evidenced rejection, or a permitted deferral. It does not adopt findings. A mismatch between the verdict count and structured count requires an explanation, and replacing the structured result invalidates its prior resolutions. Unreconciled output holds the gate and prevents advancing the cycle.
2. **Count defects, not reports.** `ledger_add duplicate_of` records rediscovery; `link_duplicate` merges already recorded findings. The pure `gate-model.mjs` derives one defect view from the ordered events across all merged members. The strongest live severity and strictest live diff scope apply. A live report after the fix reopens it; a later report of a dismissed defect needs adjudication again. Restarting with `carry_from` preserves the ledger and unresolved holds without treating the carried history as new findings.
3. **Settle the claim.** Adopting `new_scope` needs explicit `approve_review_scope`, which records the scope decision but does not adopt the finding. In runtime review, settle observed behavior with a deployment receipt; use the operator's quoted ruling for rejection only when no runtime check can settle it. For future behavior, `adjudicate runtime_obligation` can bind adoption to an observable pin in the gated plan. `EDGE` risks outside routine conditions can become known issues; a lower severity or ordinary blocking deferral needs `downgrade_evidence`. Stakes findings and flagged gate defects (such as a test that can pass without running any tests) cannot be downgraded or deferred.
4. **Land, attest, and confirm.** After editing, update the SHA-256 snapshot with `gate_status`, record the landed fix with `cycle_fixed`, then get a non-author lane's `FIXED` attestation on the original claim. Runtime replay uses the same adoption command and service with a different observed result; a future-behavior obligation instead attests the plan's pin. `PARTIAL` or `NOT-FIXED` still holds. A stale attestation on a current-cycle CRITICAL holds; for a MAJOR it warns. Fix attestation is not confirmation: a returned voting review must target a revision declared after the fix. Diff-scoped follow-up reviews compare stored snapshots and cover changed hunks and affected context; re-reports tagged in-diff count with the original. If new distinct must-fixes stop declining, the tracker can switch to a propose cycle and require a post-proposal snapshot before dispatching review lanes.

The consensus gate needs final voting lanes and at least one live return; `SHIP` and `FIX-FIRST` are calibration, not a majority vote. Unadjudicated must-fixes, unresolved adopted fixes, missing evidence, and required confirmation keep it `HELD`. A resolved MAJOR reported only outside the diff is a `late_findings` item, not a reason for another cycle. **Cap exception:** in the last allowed diff-scoped cycle, from cycle 2 onward, a must-fix new in that cycle that is fixed and attested `FIXED` by a non-author can drop the blind-confirmation hold. It is listed as `not_blind_reviewed` in the gate and close record and should be named at approval. This does not waive other holds, older unconfirmed fixes, or confirmation in full-scope or cap-one runs that require it.

## Approval and build handoff

The plan's Review record summarizes the run, coverage, gate result, and unreviewed residue. Keep shipping risks in `.claude/specs/<slug>.known-issues.md` separately so builds can update the list without editing the hash-locked plan. The operator can approve, request changes, or cancel; approving a held gated plan is an explicit, recorded override, not a change to the gate verdict. Close the review with the result and residue. Only operator approval sets `> Status: APPROVED by user on <YYYY-MM-DD>`; starting the build is a separate go-ahead.

`create_impl_run` checks the plan status and parser problems and binds the run to the plan hash. A new build also needs an approved environment recipe per repo and a matching preflight pass. For each AC, pin, runnable Verification command, and plan step with no AC, supply an automatic `runtime.checks` definition, a `runtime.manual_checks` procedure, or an operator-given `unprovable` reason at creation. A reason cannot coexist with a check or procedure for that claim; explicitly manual Verification needs a procedure, not an automatic check. Review receipts and overrides cannot substitute for build receipts. The build must produce qualifying receipts from its approved environment on the relevant revision to finish `complete`; reasons are reported as **not shown locally**. A future-behavior pin bound during review remains a build obligation, not runtime proof from the review. See [build waves](build-waves.md) and [tracker runtime](../architecture/tracker-runtime.md).

## Regression checks for maintainers

- [`builds-on.test.mjs`](../../plugins/spec-workflow/review-tracker/test/builds-on.test.mjs) contrasts commit-tree hits and transitive `Files:` declarations with untracked paths, unrelated steps, the wrong base, and the wrong repo. [`tamper-builds-on.test.mjs`](../../plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs) exercises protected paths and check scripts cited only for reading, including continuations and clipped lane text.
- [`no-property-pins.test.mjs`](../../plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs) checks new-build refusals and legacy resume; [`property-plan-command-scope.test.mjs`](../../plugins/spec-workflow/review-tracker/test/property-plan-command-scope.test.mjs) checks that a prose mention alongside an ordinary command is not a refusal.
- [`cap-rule.test.mjs`](../../plugins/spec-workflow/review-tracker/test/cap-rule.test.mjs) checks both opening with recorded `not_blind_reviewed` residue and remaining held for unresolved fixes, missing independent attestations, older fixes, or ineligible cycles.
