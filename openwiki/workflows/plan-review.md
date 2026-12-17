---
type: workflow
title: Plan Format and Review
description: How the tracker parses plans into tasks and proof obligations, and how the review ledger, fix evidence, and confirmation rules determine whether a plan is ready for operator approval.
tags: [planning, review-gates, acceptance-criteria, build-proof]
verified:
  - by: openwiki/0.10.0
    at: 2026-12-17T08:12:32.121Z
sources:
  - id: openwiki-source-db1a3dcf4a011d7372a37d95
    resource: repo://docs/plan-format.md
  - id: openwiki-source-42f793cd665ef55d39602bce
    resource: repo://plugins/spec-workflow/review-tracker/bin/lane-iter.mjs
  - id: openwiki-source-5c3b0c63570b03fcee63fd5e
    resource: repo://plugins/spec-workflow/review-tracker/bin/study-analyze.mjs
  - id: openwiki-source-3d740f1a6105c92219473f2b
    resource: repo://plugins/spec-workflow/review-tracker/bin/study-packet.mjs
  - id: openwiki-source-e579b167d76480c324eee9e3
    resource: repo://plugins/spec-workflow/review-tracker/server/env-preflight.mjs
  - id: openwiki-source-02f8dcdd9f8f39ae4a2ff2a8
    resource: repo://plugins/spec-workflow/review-tracker/server/gate-model.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-3819f8de309ecbbbdcfbd053
    resource: repo://plugins/spec-workflow/review-tracker/test/accept-fix.test.mjs
  - id: openwiki-source-b001524c430d1dcdd95ffc31
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployment-source-table.test.mjs
  - id: openwiki-source-e5d4e95d8296b4496452dd15
    resource: repo://plugins/spec-workflow/review-tracker/test/builds-on-clipped-routing.test.mjs
  - id: openwiki-source-ea528ad27affa468ffcbf1ff
    resource: repo://plugins/spec-workflow/review-tracker/test/builds-on.test.mjs
  - id: openwiki-source-867376aa25d14fa93130dea5
    resource: repo://plugins/spec-workflow/review-tracker/test/cap-rule.test.mjs
  - id: openwiki-source-45001b2e6e8708c4c6fe83ac
    resource: repo://plugins/spec-workflow/review-tracker/test/ledger-add-must-fix-fields.test.mjs
  - id: openwiki-source-7f4f3cd459e62e268a45d1cc
    resource: repo://plugins/spec-workflow/review-tracker/test/monotonic-gate-model.test.mjs
  - id: openwiki-source-8109aa153be36f59790ef623
    resource: repo://plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs
  - id: openwiki-source-2af751ec97abca133374c467
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-witness-polarity.test.mjs
  - id: openwiki-source-91a502ac9eadb83f475dafd5
    resource: repo://plugins/spec-workflow/review-tracker/test/reach-static-refusal.test.mjs
  - id: openwiki-source-4090646be7d9c0a50b3633d5
    resource: repo://plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs
  - id: openwiki-source-47224a85eb8b042f0a1dd7ea
    resource: repo://plugins/spec-workflow/review-tracker/test/verification-deferred-lifecycle.test.mjs
  - id: openwiki-source-49a8721f6b11baddc0bb0c39
    resource: repo://plugins/spec-workflow/review-tracker/test/verification-obligations-parse.test.mjs
  - id: openwiki-source-fce4728ddc5e02abc2e2e380
    resource: repo://plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs
  - id: openwiki-source-24921fbc2a6510b48eebaafd
    resource: repo://plugins/spec-workflow/skills/spec-guard/SKILL.md
  - id: openwiki-source-9cade3496b085f2b84ecf51f
    resource: repo://plugins/spec-workflow/skills/spec-interview/SKILL.md
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
generated: { by: "openwiki/0.10.0", at: "2026-12-17T08:12:32.121Z" }
---

# Plan Format and Review

The approved spec says **what must be true**. The plan says **which steps deliver it and how to tell**. The review gate decides whether the plan still has unresolved defects; the operator decides whether to approve it. Neither a gate result nor approval proves that the implementation works. The build checks the approved plan again and collects evidence on the revisions it actually builds.

## From spec to task declarations

[`/spec-interview`](../../plugins/spec-workflow/skills/spec-interview/SKILL.md#2-ambiguity-model) writes `.claude/specs/<slug>.md`. Immediately after `## Goal`, the template's `## Project state` records whether the work is new or existing, the modules, interfaces, data or conventions it must fit (with `path:lines`), and the limits it must respect. It is a weight-3 interview entity: settle it before offering the spec for approval. If nothing exists yet, say so explicitly. [`/spec-ralplan`](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md#0-preflight) refuses a spec without user approval. When [drafting the plan](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md#1-draft-the-plan), it checks each step against those limits; ignoring one is a plan defect. It writes `.claude/specs/<slug>.plan.md` and copies `## Stakes` verbatim (or writes `None stated: defaults apply`) so wave reviewers can judge findings without needing the spec. See the [spec lifecycle](spec-lifecycle.md) and the [format reference](../../docs/plan-format.md#spec-slugmd).

Before drafting steps or launching paid review, settle `## Service status` for external services that steps, pins, or checks depend on. Research read-only, then record the operator's dated answer, the evidence, and the dependencies. An unknown status blocks only steps that would differ depending on the answer. A missing row or operator answer is a review must-fix, not a parser error. Retirement does not remove an approved AC: check the replacement behavior or return to the operator for a spec change. If nothing depends on a service, say `None: no step depends on a service.`

Number the top-level steps under `## Steps` (the parser also accepts `### Step n: Title` headings, which take precedence over numbered lists). Each becomes one `T-n` task with one acceptance decision, so split independently testable behaviors rather than putting them in one diff that must be accepted or rejected as a whole. Give shared code one writer and make consumers depend on that step. State an `Acceptance condition:` and a `Falsifying example:` for each step. For failure handling, add a `Failure invariant:` over observable state and a `Failure sweep:` with a backticked test command that exercises each relevant failure point and a successful control.

| Author in every step | How the tracker uses it |
|---|---|
| `Depends on: step 2, step 4` or `Depends on: none` | `route_wave` waits for dependencies to land (or be skipped). Ranges such as `steps 3-5` parse; unknown step numbers and cycles block creation. A plan with no dependency lines at all warns and routes by plan order and file overlap rather than inferred dependencies. |
| `Files:` with backticked repo-relative paths to create or edit | Use this explicit write declaration, including continuation bullets if useful. `route_wave` keeps two tasks with overlapping stored paths in the same repo out of one wave, subject also to `max_lanes`. A step with no recognized path warns: routing cannot infer its overlap. |
| `Builds on:` with backticked repo-relative paths, or `Builds on: nothing (new)` | Cite what the step relies on, not what it writes. Put line ranges or symbol notes **outside** the path's backticks. Each citation must be in the step repo's base commit tree or on the `Files:` line of a direct or transitive dependency in that repo. Untracked or checkout-only files, another repo's tree, and unrelated steps' declarations do not count. |

A missing `Builds on:` line is a parser **warning**, not a creation error; a malformed or unresolved citation is a **problem** that blocks creation. The [authoring rule](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md#1-draft-the-plan) is stricter: fix either diagnostic, rerun the preview, and show a clean `Builds on:` result before offering approval. Preview checks the recipe's `base_branch` tip, or the checked-out commit without a readable recipe, and reports the commit it used. Creation checks the build head, which new builds require to be that branch tip.

[Research bases](../../docs/plan-format.md#research-bases) record where the source research was done, separately from the preview's citation check. Before reading source, resolve the intended integration ref for each repo; use its fetched commit for reads and line citations. Record full SHAs in `## Research bases` as `Repo | Ref | Commit`, using `repo` for a single repo or the workspace aliases. Preflight reports changed paths on drift, except for a change that only records the plan and optionally its matching spec. For workspace plans, see [multi-repo builds](multi-repo-builds.md).

**Lane text is not routing or tamper state.** [`parsePlan`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L479-L530) derives task `files` and `names_text` from the full step body before clipping `step_text` for lanes and attesters. `files` comes from recognized backticked path mentions outside `Builds on:`, not just from `Files:`; the citation resolver, by contrast, uses only a dependency's explicit `Files:` declarations. `names_text` removes `Builds on:` and its continuation bullets. [`route_wave`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L1477-L1518) uses the stored paths; [tamper protection](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L1519-L1537) fails an iteration that edits a protected path or modifies or deletes a check's program script unless `names_text` names the path or basename, or the path has an applicable approved edit. A read citation alone does not declare an edit, grant that exemption, or serialize two readers, even when the citation is at or beyond the clip boundary. Older stored tasks without the derived fields fall back to `step_text`.

## Checks, pins, and proof

- **`## AC trace table`** uses `| AC | Delivering step | Verified by |`. Map every spec `AC-n` to its delivering step(s) and an observable check. The parser selects the first eligible backticked command whose program resolves on the login `PATH`; a row with no runnable check is a problem. One delivering step with a check in its own repo gets a local check on each iteration and a rerun at merge once it has landed. A multi-step check waits at merge until its delivering work lands; a check running in a different repo from its sole step is also merge-only. Tag intent (`[behavioral_test]`, `[regression_check]`, `[static_assertion]`) and whether it covers `[new]` or `[existing]` behavior. A regression check can legitimately pass on base. For new behavior, choose a selector that would fail without it, not a bare suite, an existence test, or `true`. For a `[new]` behavioral or regression check, list the named test files in `Files:` for the step that creates them. The preview can warn about missing or misrouted files; the build does not credit exit zero if the runner silently skipped a missing named test.
- **Witness polarity (optional).** In `Verified by`, add standalone `[required-behavior]`, `[forbidden-behavior]`, or `[state-preservation]` tags alongside the check tags, outside code spans and Markdown links. For example, an export check can show that valid records are exported, malformed records are rejected, and rejection leaves stored records unchanged. `parsePlan` stores `witness_polarity` on `acs[].check` and carries it into the corresponding local or merge check. One unique tag is a string; multiple unique tags form an array in first-appearance order. Untagged checks omit the field entirely. A declared repo alias with the same name takes precedence over a polarity tag.
- **Pair negative and positive checks.** A `[forbidden-behavior]` tag without `[required-behavior]` on the same AC ID produces a non-blocking warning, not a plan problem: a check that only tests rejection can miss an implementation that rejects valid inputs too. The required tag can be in the same cell or another row for that AC; a state-preservation tag or a required tag on another AC does not satisfy the lint. These tags describe what the plan check should show; they do not add a command or supply proof. [Study evaluation witnesses](../../plugins/spec-workflow/review-tracker/bin/study-packet.mjs#L223-L235) are separate records with a witness ID, AC ID, polarity, pass/fail outcome, and evidence basis; the study analyzer counts their outcomes by polarity, not from the plan tags.
- **`## Pins`** records concrete assertions, one `- P-<ac>.<n> <behaviour>` per line, or `- AC-<n>: no test: <refactor | absence | docs> — <reason>` when no test can pin the criterion. A pin is required test coverage for the verify lane on the merged head, not a test that a review lane writes first. Make the AC's check run those tests. Pin lint can flag malformed or dangling pins, but the section is not a parser prerequisite. The skill expects each AC to have pins or a `no test:` rationale before lane review. There is no pin-count limit per step: split by independently verifiable behavior, not by merging or dropping pins to meet a quota.
- **`## Verification`** lists repo-wide checks such as the full suite, type-check, or lint. Preflight probes active commands against the base. Recognized failures become a baseline, so only new failure signatures create repair work. Checks can wait for the unique step that declares a missing script in `Files:`, or for explicit dependencies written as `after step N` after the command. Once their last prerequisite lands, deferred checks run at that merge and subsequent merges and must pass outright, without a baseline. See the [Verification reference](../../docs/plan-format.md#verification) for producer inference and preflight blockers. A unique `[manual:device]`-style bullet instead names a manual claim; its prose is not executed. Supply its procedure in `runtime.manual_checks` and record a receipt on the merged revision. Optional `## Test paths` extends test-file recognition, and `## Protected paths` names globs guarded against undeclared edits.

Before dispatching review lanes, run the [read-only preview](../../docs/plan-format.md#previewing-a-plan) (also used by `/spec-flow` in its pre-build brief):

```sh
node plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs .claude/specs/<slug>.plan.md
```

It does not start a build or deploy an environment, but it is not a sandbox for untrusted plans: AC lint can execute a selected `grep`, `rg`, or `egrep` command in the repo to see whether it already passes. The preview uses the build's `parsePlan` and reports checks, task dependencies, coverage pins, `warnings`, `problems`, and `builds_on_checked_in` (commit and source per repo). Preview and live routing share `selectWave`: `wave_1` shows the tasks picked after dependency, same-repo file overlap, and lane-limit checks, and `wave_1_reasons` explains why each task was picked or deferred. Use `--max-lanes=N` to preview a different capacity; this is not a reservation or a schedule for subsequent waves. If the recipe names a branch that cannot be resolved, preview reports a problem instead of silently checking `HEAD`. Read the diagnostics in the JSON: producing a preview does not mean the plan passed.

### Property checking is not a new-build gate

For new builds (`rules: 2`, introduced in 1.26.0), [`propertyPlanProblems`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L3678-L3730) refuses a `[property: ...]` marker immediately after a pin ID, a `## Property files` section, or a check that names `tlc-check.sh` in the command text it scans. The scan covers selected AC commands, the parser's **active** Verification commands (not deferred or blocked obligation text), and `runtime.checks` argv. It ignores ordinary pin descriptions, criterion prose, manual bullets, and top-level shell comments; it does not inspect the bodies of indirectly invoked scripts. The refusal points to `spec-guard`. This is a new-build admission check, not a migration of saved runs.

Use [`/spec-guard`](../../plugins/spec-workflow/skills/spec-guard/SKILL.md) after a build closes `complete`: the operator picks known issues, then the guard checks bounded rules and records results (including counterexamples) in `<slug>.guards.md` and the known-issue status. This never gates the build or edits implementation code. [Saved legacy builds](../../docs/plan-format.md#property-pins-in-runs-created-before-1260) resume under their original rules: a property pin's static-assertion runner needs the `P-n.n: holds` output, and missing, altered, or symlinked bound property files can invalidate evidence and pause the run. Legacy parsing is not permission to put property checks in a new plan. See [property guards](property-guards.md) for the separate post-build workflow.

## Review cycle and gate decision

[`/spec-ralplan` run setup](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md#2-run-setup) confirms the paid review configuration with the operator before `create_run`. In default `adversary` mode the verify lane sees the ledger and checks the AC trace, check strength, and past fixes; the discover lane is blind to earlier findings. `combo` adds attack coverage. Both normally use diff-scoped confirmation and a cap of three cycles. `advisory` defaults to two cycles and is attack-only with no merits gate, though missing reconciliation or runtime evidence can still produce `HELD`. `--cycles` sets the cap for normal runs; operator-selected `light` uses one verifier, one full-scope cycle, and no blind confirmation. See [model lanes](../integrations/model-lanes.md) for dispatch and failover.

New plan reviews, including light reviews, [require tracker 1.29.0 or later and enable runtime evidence](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md#local-deployment-evidence). Before creation, `list_runs` must also report `effort_only_routing` and `auto_mode_audit`; a version check alone is not enough. If `auto` is passed, a fresh run must echo that boolean before any lane is dispatched. Review deployments use the approved `.spec-ralph/environment.json` when available and refuse inline `recipe` or `compose_file` overrides. If no target repo has an approved recipe, review can discover Compose or use a disposable recipe for test-only evidence. A workspace with some approvals but no usable combined recipe fails rather than falling back. This review fallback is not available to new builds.

### Round artifacts and revision scope

The tracker stores SHA-256 plan copies under `review-run/snapshots/`. In diff-scoped runs, `create_run`, a revision-changing `gate_status`, and `next_cycle` check the supplied hash against the plan file. A follow-up compares the revision reviewed by the preceding cycle with the revision declared for the new cycle, not with an arbitrary checkout diff. If the required copy is missing, the tracker warns and falls back to whole-plan review; diff-scope labels are not accepted for that cycle.

Copy the tracker-returned skeleton file from `review-run/<run_id>/c<N>/skeletons/` into a separate lane prompt under that cycle's `prompts/` directory. Fill the placeholders as directed, preserving the stance and output contract. Use `next_cycle`'s skeletons for follow-up, or the ones returned by `gate_status` after landing proposals in a propose cycle. Do not reuse cycle-one prompts: the tracker inserts the current diff command and can refuse a prompt missing the required sentinel or diff command. Pass either `prompt_file` or `prompt_values` to `assign_task`, not both. With a configured model and required skeleton, a plan verify prompt file must leave exactly one `{{LEDGER}}` for the tracker to fill; for `prompt_values`, omit that key. The assignment saves the review target and returns the launch command and output path. Launch the ready lanes in parallel and hand each result back with `record_result`. On resume, `next_action` continues from saved returns rather than rerunning a lane that already reported.

```mermaid
flowchart TD
    Draft["Draft plan and clear citation diagnostics"] --> Assign["Assign approved lanes to the current revision"]
    Assign --> Review["Record structured lane returns"]
    Review --> Ledger["Reconcile reports into distinct defects"]
    Ledger --> View["Derive one defect per report group"]
    View -->|Needs adjudication| Decision["Adjudicate on evidence or bind a future pin"]
    View -->|Capped hardening| Gate
    View -->|Unreconciled report| Ledger
    Decision -->|Adopted must-fix| Fix["Land fix and attest on gated revision"]
    Decision -->|No fix needed| Gate{"Gate status"}
    Fix --> Gate
    Gate -->|Unresolved evidence or fix| Decision
    Gate -->|Confirmation needed under cap| Review
    Gate -->|Open| Approval{"Operator decision"}
    Gate -->|Cap reached with unresolved residue| Approval
    Approval -->|Approve or explicitly override| Finalize["Close against expected hash and gate"]
    Finalize -->|Hash or gate changed| Approval
    Finalize -->|Close succeeds| Handoff["Write approval status and Review record"]
    Approval -->|Small edits disclosed as unreviewed| Approval
    Approval -->|Material changes if cap allows| Review
    Approval -->|Cancel| Stop["No build"]
    Handoff -->|Separate build go-ahead| Build["Validate plan and collect build proof"]
```
*Plan-review cycle in the normal gated modes: tracker decisions drive revisions and confirmation, while approval and build proof are separate.*

1. **Record and reconcile.** `next_action` drives the cycle through assignment, return and follow-up. A version-1 `SPEC_FLOW_REVIEW` receipt identifies the reviewed revision and each local finding; CRITICAL/MAJOR entries include scope, trigger and consequence. `reconcile_review` maps every local ID to a new or duplicate ledger finding, an evidenced rejection, or a permitted deferral. It does not adopt findings. A mismatch between the verdict count and structured count requires an explanation, and replacing the structured result invalidates its prior resolutions. Unreconciled output holds the gate and prevents advancing the cycle.
2. **Count defects, not reports.** On a version-1 review, every CRITICAL or MAJOR `ledger_add` needs nonempty `scope_kind`, `scope_ref`, `trigger`, `consequence`, and `evidence`, including a `duplicate_of` re-report. `scope_kind` is `requirement`, `stakes`, or `new_scope`. The refusal lists all missing fields together. `ledger_add duplicate_of` records rediscovery; `link_duplicate` merges already recorded findings. The pure `gate-model.mjs` derives one defect view from the ordered events across all merged members. The strongest live report sets the uncapped severity; the defect is outside the diff only if all live reports are outside the applicable diff. Caps can lower the effective severity used by the gate. A live report after the fix reopens it; a later report of a dismissed defect needs adjudication again. Restarting with `carry_from` preserves the ledger and unresolved holds without treating the carried history as new findings.
3. **Settle the claim.** Adopting `new_scope` needs explicit `approve_review_scope`, which records the scope decision but does not adopt the finding. In runtime review, cite the full `E-` receipt ID for the current target and source. For adjudication, check the finding ID: `verified` supports adoption; `contradicted` supports rejection or `STALE`. A `duplicate_of` re-report needs a verified receipt for the original finding even at lower severity. For reconciliation, check `<lane>/<local_id>`: use `contradicted` for rejection and `verified` for deferral; ledger mappings do not themselves require receipts. Use the operator's quoted ruling for rejection only when no runtime check can settle it. For future behavior, `adjudicate runtime_obligation` can bind adoption to an observable pin in the gated plan. Rate realism against the approved workflow, scale, and Stakes, not the reviewer's confidence. `EXPECTED` findings keep their severity; `EDGE` risks outside routine conditions can become known issues. A lower severity or ordinary blocking deferral needs `downgrade_evidence`. Explicit guarantees still apply to rare triggers. Stakes findings and flagged gate defects (such as a test that can pass without running any tests) cannot be downgraded or deferred; a defect in the evidence for an AC or gate is at least MAJOR.
   **Reachability before adoption.** New reviews, including light, pass `reachability_rules: true` and stop before dispatch if creation does not echo it; resumed reviews keep their saved rules. For a CRITICAL/MAJOR behavior finding, name the entry point, who can call it, and where each precondition is established. Adopt observed behavior on a test or entry-point receipt showing the wrong result as that caller. The tracker refuses a new inspect-only receipt as the sole adoption evidence for a non-exempt must-fix, even if it is labelled `unit`. Mark test, check, and wording findings `coverage: true`; coverage and gate defects are exempt from the reachability rule, not from evidence requirements. When lanes disagree on severity or realism, check reachability and answer the lower rating in the adoption note. For behavior not yet implemented, cite the planned caller and preconditions and bind the pin instead.
4. **Land, attest, and confirm.** After editing, update the SHA-256 snapshot with `gate_status`, record the landed fix with `cycle_fixed`, then get a non-author lane's `FIXED` attestation on the original claim. For runtime `FIXED`, cite a `contradicted` receipt on the gated target with the exact adoption argv and service but a different observed assertion line. Use an adoption check that prints the observed state both before and after the fix: a check that only prints while the defect exists can warn and cannot show the corrected state. To replace such a replay baseline, re-adjudicate `ADOPTED` with `force: true`, a note, `rebaseline: true`, and a new verified receipt on the current review target while it still exhibits the defect. A replacement baseline taken on the already-fixed head cannot demonstrate that the observation changed. A future-behavior obligation instead attests the plan's pin. `PARTIAL` or `NOT-FIXED` still holds. For a landed fix verified in an earlier cycle that cannot produce a receipt on the gated head, `accept_fix` records the operator's quoted ruling in place of a lane attestation. Disclose it at approval: it is neither independent verification nor a receipt, and a later report can reopen the defect. A stale attestation on a current-cycle CRITICAL holds; for a MAJOR it warns. Fix attestation is not confirmation: a returned voting review must target a revision declared after the fix. Diff-scoped follow-up reviews compare stored snapshots and cover changed hunks and affected context; re-reports tagged in-diff count with the original. 
### What counts toward convergence

The gate uses **effective live severity** to decide what blocks. Convergence instead uses **highest reported severity**, even if a report was later dismissed or capped. It counts distinct newly surfaced CRITICAL/MAJOR defects, not lane verdict totals: duplicates count once, and a report after a landed fix can make a defect count again. Diff-scoped runs tally outside-diff defects separately. With convergence enabled, if the positive count does not decrease from the previous cycle, `next_cycle` switches to `propose` for open adopted must-fixes and requires a post-proposal snapshot before dispatching review lanes.

New `/spec-ralplan` reviews, including light, request `monotonic_gate: true` and stop before dispatch if creation does not echo it. Resumes retain their saved flag. A critique that only recommends strengthening an already-passing, non-vacuous test is `test_hardening`: record it as MINOR or NOTE, without `gate_defect`. A pure hardening defect is non-blocking, needs no reachability receipt or adjudication, and belongs in known issues. A test that can pass by running no tests is a gate defect, not hardening.

The **fix-only scope lock** applies to [build wave gates](build-waves.md), not plan confirmation cycles. New `/spec-ralph` builds request the same flag and pass it to their wave gates. A nonempty wave that routed and merged only gate-finding fixes gets a light verify-only lock only if a completed full gate already covered the last feature work, a verify lane is available, and no escalation applies. For example, a merge conflict or a protected change sends that wave to full review instead. In a locked cycle, a MAJOR can become effectively MINOR if all reports are from that cycle and every live report is coverage, test hardening, or outside the diff. CRITICAL, stakes, gate defects, and carried defects are not capped; an ordinary in-diff regression still blocks. `record_wave_gate` settles capped findings without creating fix tasks. The settlement covers the recorded report set and survives later gates unless invalidated, for example by a new blocking production report. This severity cap is separate from the plan review's cycle-cap exception below.

The consensus gate needs final voting lanes and at least one live return; `SHIP` and `FIX-FIRST` are calibration, not a majority vote. Unadjudicated must-fixes, unresolved adopted fixes, missing evidence, and required confirmation keep it `HELD`. A resolved MAJOR reported only outside the diff is a `late_findings` item, not a reason for another cycle. **Cap exception:** in the last allowed diff-scoped cycle, from cycle 2 onward, a must-fix new in that cycle that the gate considers resolved can drop the blind-confirmation hold. The gate can then open if nothing else holds it. It lists those fixes by ID, severity, and title as `not_blind_reviewed`, and `close_run` preserves that list in `gate_at_close`. Name them at approval, even if the gate is `OPEN`. This exception does not waive other holds, older unconfirmed fixes, or confirmation in full-scope or cap-one runs that require it. `next_cycle` refuses past the cap; if the gate remains `HELD`, close the run with the unresolved residue.

## Approval and build handoff

The plan's [Review record](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md#4-approval-gate) is the operator-facing account: run ID and mode, lanes and failover, cycles and strategies, confirmation scope, gate result and warnings, and any late findings, escalated rejections, non-independent coverage or unreviewed residue. Record a synthesis after each cycle with `record_synthesis` and link the returned path from the Review record. Keep shipping risks in `.claude/specs/<slug>.known-issues.md` separately so builds can update the list without editing the hash-locked plan.

The operator can approve, request changes, or cancel. With `--auto`, the skill can approve an OPEN gate (or advisory review without unresolved blockers) and records that approval as automatic. A HELD gate always needs an explicit operator override, even with `--auto`; approval does not change the gate verdict. On every exit, `close_run` records the reason and saves the computed gate snapshot separately from the plan's Review record. On the approval path, pass `expected_snapshot` and `expected_gate` when closing, **before** adding the Review record or approval status. A changed hash or gate result requires reevaluation and renewed approval. Then set `> Status: APPROVED by user on <YYYY-MM-DD>` with the auto-approval annotation when applicable; [starting the build](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md#5-close-and-hand-off) is a separate go-ahead.

`create_impl_run` checks the plan status and parser problems and binds the run to the plan hash. A new build also needs an approved environment recipe per repo and a matching preflight pass. [`preflight_impl_run`](../../docs/plan-format.md#the-environment-recipe) checks the environment in a temporary worktree at the base commit and records a pass for one build. Verification probing is on by default. Skipping the probes requires `preflight_verification: false` and the operator's `preflight_bypass_reason`; it does not skip the environment checks or waive build proof. The recipe is the only deployment source: `create_impl_run` rejects `runtime.recipe`, `runtime.compose_file`, and `setup_cmds`. Build deployments must use the recipe hash saved at creation; changing and reapproving the recipe does not authorize a fallback or change that run's proof source.

For each AC, pin, Verification command (including deferred ones), and open plan task with no local check, supply an automatic `runtime.checks` definition, a `runtime.manual_checks` procedure, or an operator-given `unprovable` reason at creation. The unchecked task's claim is `T-n`, even if an AC names that step but its check only runs at merge. A reason cannot coexist with a check or procedure for that claim; explicitly manual Verification needs a procedure, not an automatic check. Review receipts and overrides cannot substitute for build receipts. Wave gates reuse the defect ledger and non-author attestation rules, but a wave-gate `FIXED` attestation can also cite the build's qualifying finding-check receipt for that defect on the merged head, rather than replaying the gate's original assertion. The build must produce qualifying receipts from its approved environment on the relevant revision to finish `complete`; reasons are reported as **not shown locally**. A future-behavior pin bound during review remains a build obligation, not runtime proof from the review. See [build waves](build-waves.md) and [tracker runtime](../architecture/tracker-runtime.md).

## Regression checks for maintainers

- [`monotonic-gate-model.test.mjs`](../../plugins/spec-workflow/review-tracker/test/monotonic-gate-model.test.mjs) checks that unflagged runs preserve their behavior, merging hardening into a blocker cannot hide it, and a settled cap survives reload but yields to a later blocking production report.
- [`plan-witness-polarity.test.mjs`](../../plugins/spec-workflow/review-tracker/test/plan-witness-polarity.test.mjs) checks tag order and deduplication, local and merge metadata, unchanged output for untagged plans, and same-AC pairing. It also checks that code, links, and colliding repo aliases do not supply a polarity tag.
- [`builds-on.test.mjs`](../../plugins/spec-workflow/review-tracker/test/builds-on.test.mjs) contrasts commit-tree hits and transitive `Files:` declarations with untracked paths, unrelated steps, the wrong base, and the wrong repo. The [approval test](../../plugins/spec-workflow/review-tracker/test/plan-builds-on-approval-pin.test.mjs) guards against replacing refusal with mere disclosure. The [clipped routing test](../../plugins/spec-workflow/review-tracker/test/builds-on-clipped-routing.test.mjs) and [`tamper-builds-on.test.mjs`](../../plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs) cover routing and tamper behavior independently of prompt clipping.
- [`no-property-pins.test.mjs`](../../plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs#L56-L112) checks refusal of property syntax and selected checker commands, plus legacy resume. The [criterion prose](../../plugins/spec-workflow/review-tracker/test/property-plan-command-scope.test.mjs), [ordinary pin prose](../../plugins/spec-workflow/review-tracker/test/property-pin-prose-scope.test.mjs), and [manual Verification prose](../../plugins/spec-workflow/review-tracker/test/property-manual-verification-prose.test.mjs) tests check that those mentions do not trigger refusal.
- The [deployment source table](../../plugins/spec-workflow/review-tracker/test/approved-deployment-source-table.test.mjs) tests review fallback, the strict build path, and refusal rather than discovery when an approved workspace source cannot be assembled.
- [`cap-rule.test.mjs`](../../plugins/spec-workflow/review-tracker/test/cap-rule.test.mjs) checks both opening with recorded `not_blind_reviewed` residue and remaining held for unresolved fixes, missing independent attestations, older fixes, or ineligible cycles.
