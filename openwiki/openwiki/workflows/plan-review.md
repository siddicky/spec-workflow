---
type: workflow
title: Plan Review, Findings and Consensus Gate
description: How the review tracker reconciles independent findings and decides whether a plan revision is OPEN or HELD. Explains what a reviewed plan must declare for routing and which formal checks belong outside a new build.
tags: [plan-review, review-tracker, consensus, findings, confirmation]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-26T19:01:26.509Z
sources:
  - id: openwiki-source-2ce721d3119927128e317e53
    resource: repo://INSTRUCTIONS.md
  - id: openwiki-source-f17da9a5643433c02b4074a4
    resource: repo://workflows/build-waves.md
  - id: openwiki-source-74eb800323d7c122be8ebc4f
    resource: repo://workflows/plan-review.md
  - id: openwiki-source-30284fcdc413f026279d125c
    resource: repo://workflows/spec-pipeline.md
generated: { by: "openwiki/0.9.0", at: "2026-11-26T19:01:26.509Z" }
---

# Plan Review, Findings and Consensus Gate

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/gate-model.mjs] file "../../plugins/spec-workflow/review-tracker/server/gate-model.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
`spec-ralplan` turns an approved spec into a plan and asks for user approval; it does not implement the plan. Its tracker is an MCP stdio server that persists review runs, lane attempts, the finding ledger and gate evaluations. The skill describes the operator workflow; the server and its [gate model](../../plugins/spec-workflow/review-tracker/server/gate-model.mjs) are authoritative for actual checks and refusals. The downstream implementation workflow uses related review machinery but has different confirmation settings; see [Build Waves](build-waves.md) and [Spec Pipeline](spec-pipeline.md).

```mermaid
flowchart TD
    A["Create run and snapshot"] --> B["Assign independent lane reviews"]
    B --> C["Record results and reconcile findings"]
    C --> D["Ledger, cross-examine and adjudicate"]
    D --> E["Revise, land and attest fixes"]
    E --> F["Evaluate gate"]
    F -->|"Confirmation needed and cap permits"| G["Next cycle on review target"]
    G --> B
    F -->|"Requirements satisfied"| H["OPEN and user approval"]
    F -->|"Cap reached with blockers"| I["HELD with residue"]
```

*The consensus review cycle; advisory mode instead normally reports N/A, and the user makes the final approval decision.*

## What a reviewed plan hands to a new build

<!-- openwiki: broken internal link [../../docs/plan-format.md] file "../../docs/plan-format.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md] file "../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
The spec template's `## Project state` records what is already in place so the plan can build on it rather than assume a blank slate. Keep the AC trace, runnable checks, ordinary behavioral pins and copied Stakes in the plan. For every numbered step, use the declarations defined by the [plan format](../../docs/plan-format.md) and the [plan-review skill](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md):

| Step line | What it tells the reviewer and builder |
| --- | --- |
| `Builds on:` | Names the existing code, files or earlier work this step relies on. Surface those assumptions explicitly, even though the step may not edit that code. |
| `Depends on:` | Identifies prerequisite plan steps that must be landed or otherwise resolved before this step is eligible to run. Naming something in `Builds on:` is not a dependency edge. |
| `Files:` | Declares the step's file changes so routing can account for overlap. It is not a list of everything the step relies on. |

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/impl.mjs] file "../../plugins/spec-workflow/review-tracker/server/impl.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/builds-on.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/builds-on.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
In [the build tracker](../../plugins/spec-workflow/review-tracker/server/impl.mjs), `parsePlan` captures each step's `names_text` and file declarations from the **full step body**. `route_wave` uses the stored step information for routing, including file conflicts, and the tamper guard uses it when checking whether a protected path or check script changed without being named by the step. The guard can recognize the path or basename. Neither consumer should infer what the plan named or declared from a clipped display of the step. [`builds-on.test.mjs`](../../plugins/spec-workflow/review-tracker/test/builds-on.test.mjs) covers full-body parsing and routing; [`tamper-builds-on.test.mjs`](../../plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs) covers the guard. The per-step authoring rule is not itself a claim that the build rejects every missing or incomplete declaration.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
**Keep formal property checks out of new build plans.** This is an authoring rule; the build refusal has a narrower, explicit boundary. In `impl.mjs`, `propertyPlanProblems` rejects a new build with a `[property: ...]` pin, a `## Property files` section, or a check command the tracker would execute that invokes `tlc-check.sh`. It does not search plan prose for mentions of TLC. [`no-property-pins.test.mjs`](../../plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs) covers this distinction. Ordinary acceptance checks and behavioral pins still belong in the plan.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-guard/SKILL.md] file "../../plugins/spec-workflow/skills/spec-guard/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
Use the separate, optional [spec-guard skill](../../plugins/spec-workflow/skills/spec-guard/SKILL.md) for new formal checks. It runs after a build closes `complete`, works on known issues selected by the operator, and writes `<slug>.guards.md`; it is not a condition for the plan gate to open. Property-pin bindings and their old lane, merge and gate integration describe **legacy** builds, not what a newly created build accepts. Builds opened before tracker 1.26.0 resume under their saved rules. See the [release instructions](../../INSTRUCTIONS.md) and [Build Waves](build-waves.md). A plan approval, including an explicit HELD override, is not a substitute for build preflight or a way around build refusals.

## Setup and independent review

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md] file "../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../integrations/model-lanes.md] file "../integrations/model-lanes.md" does not exist. Fix the href or restore the target, then delete this comment. -->
The [skill](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md) requires an approved spec and explicit user agreement to the roster and paid-call estimate. It checks `list_runs.server_version` and requires at least version 1.25.0 and passes `min_server_version: "1.25.0"` and `runtime: {}` for new reviews. A running older server must be replaced by a new session, not silently trusted to understand new parameters. The skill's default gated roster uses a verify lane and a blind discover lane; combo adds an attack lane. Light review is an operator-selected one-lane exception with no confirmation cycle. Model selection and failover details are covered in [Model Lanes](../integrations/model-lanes.md).

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs] file "../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/prompts.mjs] file "../../plugins/spec-workflow/review-tracker/server/prompts.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/gate-model.mjs] file "../../plugins/spec-workflow/review-tracker/server/gate-model.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
The tracker tools below are implemented in [review-tracker.mjs](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs), except the prompt rules in [prompts.mjs](../../plugins/spec-workflow/review-tracker/server/prompts.mjs) and the derived gate rules in [gate-model.mjs](../../plugins/spec-workflow/review-tracker/server/gate-model.mjs):

- **`create_run`** validates the mode, lane roles, paths and settings, creates cycle 1 and its persistent state, and refuses incompatible runs and invalid configurations. Diff confirmation requires a matching artifact hash and stores snapshot copies. `carry_from` requires a closed review run; carried ledger history is rebased before cycle 1, retaining IDs and unresolved obligations without counting as new discoveries. A session scratchpad is not a durable base directory.
- **`assign_task`** produces a companion command and attempt-specific output path for a review, attestation or proposal. With `require_skeleton`, it refuses missing role sentinels, unfilled placeholders and, for a diff-scoped discover review, the missing current diff command. Vendor effort is validated against the allowed values in `prompts.mjs`. A propose-strategy review cannot dispatch before the post-proposal revision is recorded.
- **`record_result`** checks the assigned attempt and output ownership and freshness, and checks a voting verdict against the output. Contract violations are not silently counted as successful reviews; explicit mismatches require `force`. Structured review results are kept as allegations until reconciled. `abandon_lane` and `add_lane` provide recovery or fresh coverage subject to run and mode checks; in-session coverage is reported as not independent.
- **`next_action`** derives actionable work and waiting calls from persisted state, including reconciliation, evidence, attestation, confirmation and closure. Its last-resort path names a blocker rather than leaving a held run without a next step. Resume with this tool rather than rerunning already returned lanes.

Verify sees the ledger and checks fixes and AC trace strength; discover sees the artifact without previous findings; attack challenges premises and checks without voting. The read-only skeletons require evidence and allow zero findings. They ask lanes to hand in structured findings through `submit_review`; if that tool is unavailable or fails for a non-finding reason, the lane emits a `SPEC_FLOW_REVIEW` JSON line instead. Voting lanes also end with an exact `VERDICT: SHIP` or `VERDICT: FIX-FIRST (N must-fix)`; attack lanes do not. These are prompt contracts, not a substitute for ledger adjudication.

For operator-named integrations, tracker version 1.22.0 or later supports optional `lane_mcp_servers` scoped by role. The skill recommends read-only servers and denying write tools because lanes run without approvals. Reviewers are instructed to treat fetched material as data, not instructions; `record_result` reports the review source.

<!-- openwiki: broken internal link [pr-review.md] file "pr-review.md" does not exist. Fix the href or restore the target, then delete this comment. -->
**Shared tracker, different review stages.** `prompts.mjs` also defines `gate` and `pr` skeleton stages, but their inputs and meaning are not plan-review rules. A PR review reads the brief, head and base diff, asks for a head `file:line`, distinguishes changed-hunk anchors from outside-diff comments and new defects from pre-existing ones, and treats PR text as untrusted material rather than instructions. Those tags describe comment placement and causation, not the plan confirmation gate's late-finding exception. The PR operator rechecks anchoring and causation before delivery; the tracker cannot establish them from the tags. See [PR Review](pr-review.md) and `prompts.mjs`.

## Realism, scope and reconciliation

`EXPECTED` means a routine workflow at the stated scale; `EDGE` requires a non-routine coincidence such as a crash window, late response or external outage. The skill directs the operator to record an EDGE issue as MINOR with trigger, production signal and eventual fix, and put it in the known-issues file. Damage in the plan's never-acceptable Stakes retains severity even at EDGE; absent stated stakes, the skeleton names wrong money movement, lost or corrupted data, security or privacy exposure, and irreversible harm. The gate uses the **recorded severity**, not an automatic interpretation of the realism label. Prompt policy is in `prompts.mjs`; the operator procedure is in `spec-ralplan/SKILL.md`.

**Gate defects are an exception to EDGE treatment.** `prompts.mjs` and `spec-ralplan/SKILL.md` classify a test check that can pass while running no tests, or evidence credited to the wrong revision, as EXPECTED; when used as evidence for an AC or gate it is at least MAJOR and marked `gate_defect: true`. A correctly attributed deliberate baseline is not the latter defect. In `review-tracker.mjs`, structured flagged defects must be MAJOR or CRITICAL, cannot be EDGE, and must have requirement or stakes scope. Reconciliation refuses to downgrade or defer them, and even a repaired malformed review must retain a previously flagged defect at its severity or higher. This protects a reported flag; the server does not independently prove that a check is defective.

- **`ledger_add`** records supported findings, their lane, severity and evidence. Blocking structured findings need requirement, stakes or new-scope classification with a reference, trigger and consequence. `duplicate_of` records a re-report rather than creating an unrelated defect. Scope tags apply only to an actual diff-scoped confirmation cycle; invalid scope uses are refused. These validations are in `review-tracker.mjs`.
- **`reconcile_review`** maps each local structured finding to a ledger finding, an evidenced rejection or a retained/deferred risk. It refuses an unsupported downgrade without `downgrade_evidence`, and refuses a stakes downgrade. A changed structured result invalidates prior reconciliation; a verdict/count mismatch needs an evidenced correction. Missing or unresolved receipts hold the gate and `next_cycle` refuses to advance. Mapping is not adoption. **`approve_review_scope`** records explicit acceptance of proposed new scope; adoption of that scope is refused without it. See `review-tracker.mjs` and `gate-model.mjs`.
- **`link_duplicate`** merges a finding into its live root; **`jev_find_duplicates`** can suggest candidates but does not decide equivalence. A blind independent re-discovery is distinct from prompted agreement. A report made after a landed fix reopens the defect, including when it was carried from an earlier run; a wrong report should instead be adjudicated on its own. Rules and event ordering are in `review-tracker.mjs` and `gate-model.mjs`.

For runtime-enabled reviews, the skill calls for local deployment checks and `E-…` receipts for observable claims, or an observable plan pin for future behavior. If a claim cannot be settled by a deployment check, the user—not the operator pretending to be the user—must decide whether to reject, adopt or ship it as a known issue. A quoted `user_decision` records a rejection; the gate reports such escalated rejections for approval. Pending or blocked required runtime evidence holds the gate. See [Runtime Evidence](../integrations/runtime-evidence.md) and `review-tracker.mjs`.

The runtime checks have distinct purposes; the following rules are enforced in `review-tracker.mjs`, while the user-ruling restriction is also an operator obligation in `spec-ralplan/SKILL.md`:

- `reconcile_review` needs a **contradicted** receipt for a rejection or a **verified** receipt for a deferral, keyed to `<lane>/<local_id>`. Mapping a finding to the ledger needs no runtime receipt by itself. A quoted `user_decision` can replace the receipt only for rejection; it is not a license for the operator to invent a ruling.
- `adjudicate` requires a **verified** receipt keyed to the finding ID for adoption and a **contradicted** one for invalidation or staleness, unless an adopted future-behavior claim names a `runtime_obligation` pin in the current gated plan or a rejection supplies the user's ruling. A later rejection needs its own applicable evidence or ruling; re-adoption can retain the existing baseline receipt unless the finding was reported again. To replace that baseline, forced re-adjudication uses `rebaseline: true` and a verified receipt.
- `attest` requires verified evidence for `CONFIRM` and `PARTIAL` or `NOT-FIXED`, and contradicted evidence for `REFUTE` or `FIXED`; `CANNOT-VERIFY` is exempt. A `FIXED` replay must use the baseline assertion's command and service but demonstrate a different expected observation. A valid current-plan obligation permits a `FIXED` attestation without that receipt. Receipt validation checks the run, claim, outcome, review target and source fingerprint; a stale or unrelated receipt is refused. The separate PR-stage read-grade exception is not a plan-review rule.

## Adjudication and cross-examination

- **`attest`**, or an `assign_task kind=attest` followed by `record_result`, records `CONFIRM`, `REFUTE`, `CANNOT-VERIFY`, `FIXED`, `PARTIAL` or `NOT-FIXED` with evidence. The server guards against a fix author attesting their own fix; repeated same-cycle attestations require the appropriate forced replacement. Fix attestations address the original claim, not a new concern. These rules are in `review-tracker.mjs`.
- **`adjudicate`** records `ADOPTED`, `ADJUDICATED-INVALID` or `STALE`, notes and, when a fix actually lands, `cycle_fixed`. A must-fix adoption without independent support needs evidence; runtime and scope requirements can impose further refusals. Re-adjudication requires an explicit forced decision. **`apply_consensus`** can automate supported legacy adjudications: independent discovery, evidenced confirmation or a repro matters more than unsupported agreement, and evidence of a repro cannot simply be outvoted. The current skill uses runtime receipts or pins rather than relying on this automation for runtime reviews. Rules are in `review-tracker.mjs`.
- **`gate_status`** evaluates the current state and can record the gated snapshot. For diff-scoped runs a changed snapshot must match the artifact; attestations for a fix made this cycle are compared with the gated revision. A stale CRITICAL attestation holds; a stale MAJOR produces a warning. See `review-tracker.mjs` and `gate-model.mjs`.

The pure gate model derives one defect view from all original reports, independent re-reports and merge-tree members. Its event order determines which adjudication answers a report, the highest live severity, whether a later report reopened a fix, and whether an eligible non-author attestation follows that fix. A dismissal cannot hide an unanswered later report. Legacy state is stamped with a compatible derived order. This shared view prevents different ledger paths from producing different gate decisions.

## OPEN, HELD and confirmation

```mermaid
flowchart TD
    A["Evaluate current cycle"] --> B{"Unreconciled reviews or required runtime evidence blocked?"}
    B -->|"Yes"| H["HELD"]
    B -->|"No"| C{"Voting and mode coverage satisfied?"}
    C -->|"No"| H
    C -->|"Yes"| D{"Must-fixes adjudicated and resolved?"}
    D -->|"No"| H
    D -->|"Yes"| E{"Confirmation holds remain?"}
    E -->|"Yes"| H
    E -->|"No"| F["OPEN"]
```

*Consensus gate decisions combine server coverage and runtime checks with the finding-level model; advisory and legacy verdict modes differ.*

For a consensus gate, voting lanes must be final and at least one live voting result must remain. Every CRITICAL/MAJOR must be adjudicated; an adopted must-fix needs a landed fix and a later `FIXED` attestation by a non-author. Pending or violated lanes hold; dead lanes leave the denominator, with a low-quorum warning when only one remains. Declared verdicts are calibration under consensus, not the deciding vote. Legacy verdict gates instead require at least two-thirds SHIP among live voting lanes. Combo also requires attack-lane coverage and does not accept `STALE` as sufficient disposition for an attack-lane must-fix. Advisory normally returns N/A, although unresolved structured reviews or required runtime evidence can make it HELD. These mode and quorum decisions are in `review-tracker.mjs`.

With confirmation enabled, a new adopted must-fix normally holds for another cycle, and a landed fix needs a returned voting review whose target was declared **after** the fix. In a diff-scoped confirmation, the discover lane reviews changed hunks and affected dependencies, tagging findings in or outside the diff. A resolved, independently attested MAJOR whose reports are all outside the diff is a listed *late finding* rather than another hold; CRITICAL or any in-diff report does not get that exception. Missing scope is treated conservatively as in-diff. `convergence_check: false`, used for light and wave gates, disables the fresh and uncovered confirmation holds, not the other resolution requirements. These decisions are in `gate-model.mjs` and `review-tracker.mjs`.

**`next_cycle`** refuses to exceed the cap and refuses unresolved reconciliation; it resets lane work and returns new skeletons and, when available, a stored-snapshot diff. When distinct new in-scope must-fixes stop decreasing, it can choose a propose strategy: a non-reporting expert proposes fixes, the operator applies them and records the post-proposal snapshot before reviews resume. At the cap, **`close_run`** records HELD residue rather than manufacturing an OPEN result; it requires a reason and protects in-flight work unless explicitly forced. Carrying a closed run starts a new review with the history intact. See `review-tracker.mjs`.

The skill asks for a synthesis and review record containing gate status, warnings, late findings, user-ruling rejections, known issues, non-independent coverage and unreviewed residue. User approval of a HELD plan is explicitly an override, not a tracker OPEN. The plan's final approval remains the user's decision.

## Focused tests and operation

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/test-gate-model.sh] file "../../plugins/spec-workflow/review-tracker/test/test-gate-model.sh" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/reliability.mjs] file "../../plugins/spec-workflow/review-tracker/test/reliability.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh] file "../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh" does not exist. Fix the href or restore the target, then delete this comment. -->
[`test-gate-model.sh`](../../plugins/spec-workflow/review-tracker/test/test-gate-model.sh) exercises seeded report order and merge paths, post-fix review targets, carried and legacy state, real handlers and stdio, and checks that `next_action` can progress held runs. [`reliability.mjs`](../../plugins/spec-workflow/review-tracker/test/reliability.mjs) covers structured review reconciliation, count mismatches, scope approval and claim-preserving attestations, among other reliability cases. [`test-pr-stage.sh`](../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh) separately checks PR skeleton inputs, prompt enforcement, runtime receipt refusals and closing a HELD PR run; it is not a test of plan diff-confirmation semantics. These are tests of the tracker, not proof that any particular plan or model finding is correct.

Runs store `tracker.json` beneath the review directory; an index locates them. `REVIEW_TRACKER_STATE_DIR` relocates the index and `REVIEW_TRACKER_COMPANION_ROOT` changes companion lookup. Writes use a lock and revision checks to avoid silently overwriting concurrent updates, and overflowing audit events are spilled before removal from the state file. See `review-tracker.mjs`.
