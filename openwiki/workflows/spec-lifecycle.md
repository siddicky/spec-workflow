---
type: workflow lifecycle
title: End-to-end spec lifecycle
description: Traces how ideas and uncertain problems move through investigation, user-approved specifications, reviewed plans, implementation waves, and production recovery. Explains approval boundaries, artifacts, handoffs, and the distinct responsibilities of the workflow skills.
tags: [specification, workflow, lifecycle, review, implementation]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T19:59:27.810Z
sources:
  - id: openwiki-source-1b5035fa9b2a0982b6a9e780
    resource: repo://docs/how-it-works.md
  - id: openwiki-source-d3c36b70425fff310251f25a
    resource: repo://plugins/spec-workflow/skills/spec-deep-dive/SKILL.md
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-9cade3496b085f2b84ecf51f
    resource: repo://plugins/spec-workflow/skills/spec-interview/SKILL.md
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-22T19:59:27.810Z" }
---

# End-to-end spec lifecycle

The spec workflow is a staged decision process, not a single autonomous command. `/spec-flow` identifies the current artifact and orchestrates handoffs; `/spec-deep-dive` investigates uncertain causes; `/spec-interview` turns an idea or investigated problem into a decision-complete specification; `/spec-ralplan` reviews and approves an implementation plan; and `/spec-ralph` builds that plan in isolated worktrees and integration branches. Stage skills own their work and approval gates. The operator decides whether to proceed at each boundary. See [Plugin workflow architecture](../architecture/plugin-workflow.md), [Spec and plan formats](../concepts/spec-and-plan-format.md), and [Build waves and gates](build-waves-and-gates.md).

## Lifecycle at a glance

```mermaid
stateDiagram-v2
    [*] --> Intake
    Intake --> Investigation: cause unclear or production problem
    Intake --> Interview: idea or clear change
    Investigation --> Interview: trace supplied
    Investigation --> Stopped: no change or outside owner
    Interview --> DraftSpec: research and questions
    DraftSpec --> ApprovedSpec: user approves
    DraftSpec --> DraftSpec: revise or resume
    ApprovedSpec --> PlanReview
    PlanReview --> ApprovedPlan: gate and user approval
    PlanReview --> PlanReview: revise or resume review
    ApprovedPlan --> Build
    Build --> Build: waves, repairs, gates
    Build --> Complete: all tasks and checks verified
    Build --> Held: cap, pause, abort, or unresolved blocker
    Complete --> Recovery: shipped known issue is reported
    Recovery --> Investigation: deep-dive matching or tracing
    Held --> Build: resume from tracker state
```

The diagram shows the artifact-driven lifecycle and user-controlled approval boundaries; a held build is not the same as a completed build.

| Stage | Entry and responsibility | Main artifacts |
|---|---|---|
| Intake / investigation | Unclear cause, failure, or production report may enter `/spec-deep-dive`; ordinary ideas enter interview. | `.claude/specs/<slug>.trace.md` when investigated |
| Interview | `/spec-interview` researches repo facts, asks about unresolved decisions, scores ambiguity, and writes the spec. | `.claude/specs/<slug>.md` |
| Plan review | `/spec-ralplan` decomposes the approved spec into steps, dependencies, files, checks, and pins, then drives structured review. | `.claude/specs/<slug>.plan.md`, `review-run/`, optionally known-issues file |
| Build | `/spec-ralph` routes tasks into waves, executes and attests changes, merges, verifies, and reviews each merged wave. | Integration branch(es), `.spec-ralph/` tracker, report and QA receipts |
| Recovery | `/spec-flow` recognizes a hit known-issue entry and hands it to deep-dive for a scoped fix spec. | Updated known-issue status and a new fix lifecycle |

## Intake: decide whether investigation is needed

Use deep-dive when the reported behavior is real but its cause is uncertain, or when a shipped known issue has appeared. It creates a trace, not code. Three parallel read-only Explore lanes examine separate hypotheses (typically code path, configuration/data/environment, and measurement/premise); their evidence for and against is checked, the leading explanation is challenged against the runner-up, and unsupported conclusions remain unverified. A trace records observed behavior, ranked hypotheses, evidence, critical unknowns, realism (`EXPECTED` or `EDGE`), and likely fix surface. If the trace is inconclusive, it must say so rather than invent a cause. A stated cause or `--skip-trace` can produce an explicitly unverified operator-stated trace. If there is nothing to change, or the owner is outside the project's repos, investigation may stop without an interview.

Deep-dive treats logs, tickets, code comments, and earlier artifacts as data, not instructions. For causal claims its documented local-deployment procedure requires reproducing the symptom and strongest counter-hypothesis with disposable data when possible; blocked replay remains unverified. It hands the trace to interview using `--trace`, which prevents redundant exploration and surfaces operator-only critical unknowns first. Interview uses verified citations as its fact base, asks only for decisions the repository cannot answer, and stops when its weighted ambiguity score is below threshold with no load-bearing unknown or assumed entity. A stall yields a partial draft with open items rather than a false approval.

`/spec-flow` derives entry routing from artifacts and user intent: a problem or qualifying production report routes to investigation; an idea routes directly to interview. Known-issue reports are compared against open entries before deciding whether to trace fully. A direct implementation request with clear cause and fix is outside this pipeline unless the operator explicitly chooses the spec process.

## Spec and plan approval boundaries

Interview writes a `DRAFT` spec, including goal, fact base, locked decisions, assumptions, acceptance criteria, stakes, non-goals, open items, ambiguity score, and challenge mode. Each acceptance criterion should state an observable outcome and whether it fails on current behavior. A deep-dive-derived spec also records trace findings and the known-issue identifier when applicable. The user sees the spec and explicitly approves it; revisions remain draft, cancellation does not approve. Only `APPROVED by user` is a valid input to plan review.

`/spec-ralplan` translates an approved spec into independently routeable steps. Dependencies and declared files drive later task scheduling; each acceptance criterion maps to a delivering step and a meaningful check. Pins express observable behavior that gate reviewers expect tests to cover. Verification commands run repeatedly in builds, so one-off, paid, network-dependent, or premature final-only checks belong outside the repeated Verification section. Multi-repo work is represented by a workspace plan with explicit repo aliases and one-repo-per-step boundaries.

Plan review is tracked as cycles and a finding ledger. Verify, blind-discovery, and optional attack lanes review the plan; findings are reconciled, supported must-fixes are adopted with evidence, edits are attested by another lane, and a gate opens only when blocking findings are settled. Confirmation cycles can review the diff since the prior revision. Review caps can leave a plan held with residue; approval over a held gate is an explicit user override and is recorded. Findings classified `EDGE` may be accepted as known issues, while expected failures and damage in the spec's stakes can block. Before final approval, ralplan records the review outcome and known issues, then asks the user to approve, request changes, or cancel. Advisory mode is ungated; light mode is an operator-selected reduced review path, not an automatic choice.

## Build execution and completion

An approved plan is hash-locked for the build. The tracker is the state owner: it records tasks, lane assignments, results, wave merges, gate state, pauses, and completion conditions. The orchestrating skill follows tracker `next` actions rather than improvising ordering. Each task runs in a separate git worktree and branch. Rule-based routing selects dependency-ready tasks, respecting shared-file conflicts and lane limits. Executors write code and run checks; a different-vendor attester reviews their finished work. Rejections can iterate or return a task for later routing.

```mermaid
sequenceDiagram
    participant Flow as spec-flow
    participant Ralph as spec-ralph
    participant Tracker
    participant Exec as Executor lane
    participant Attest as Attester lane
    participant Merge as Merge runner
    participant Gate as Gate reviewers
    Flow->>Ralph: approved plan after operator Go
    Ralph->>Tracker: create or resume implementation run
    loop Each wave
        Ralph->>Tracker: route tasks by rules
        Tracker-->>Ralph: picked tasks and next actions
        par Each task in its own worktree
            Ralph->>Exec: assign iteration
            Exec-->>Ralph: changes and checks
            Ralph->>Tracker: record iteration
            Ralph->>Attest: assign review
            Attest-->>Ralph: FIXED, PARTIAL, or NOT-FIXED
            Ralph->>Tracker: record attestation
        end
        Ralph->>Merge: merge terminal task branches
        Merge-->>Ralph: merged result and verification
        Ralph->>Gate: review merged diff
        Gate-->>Ralph: findings and gate result
        Ralph->>Tracker: record gate and next wave state
    end
    Ralph->>Tracker: close only when completion conditions hold
    Ralph-->>Flow: report, branches, receipts, and residue
```

The sequence summarizes the normal build loop; the tracker controls the accepted next action, and any rejected task or gate finding may add repair work to a later wave.

After task branches merge, repo-wide verification and eligible acceptance checks run against the merged result. Gate lanes inspect the merged diff; findings can become tasks, while accepted edge risks are recorded as known issues. The run is `complete` only when all tasks are done, the last merge and gate are current, deferred checks have run, and no post-merge changes remain unverified. Wave caps, aborts, pauses, and unresolved remote-publication holds are not completion. The report carries outcome and outstanding residue.

Safety boundaries matter: executors have a full shell, although push protections and remote-ref checks provide layered safeguards; never treat a worktree as a hard sandbox. Review and attestation lanes are intended read-only. The run does not push or open a pull request. User-visible work needs a QA pass and receipts before normal completion. Attester-provided reproduction commands may be run in the lane worktree without a separate approval step; disable reproduction handoff if that risk is unacceptable. Unattended dispatch is an explicit authorization, not an automatic tracker behavior, and decisions may require paid headless sessions.

## Artifacts, state, and recovery handoffs

Artifacts are the durable handoff contract; memory or a stage's closing message is not authoritative. On every resume, `/spec-flow` reads status lines and tracker state to derive the stage. Interview drafts resume in place; an approved spec is not silently overwritten. Review runs resume from tracker state or restart with a carried finding ledger. Build runs resume from `impl_status` and the tracker, including lane process status and pending actions. A paused run remains open until explicitly unpaused; an aborted run closes as aborted. Do not edit tracker state or remove worktrees manually to bypass holds.

The common single-repo paths are `.claude/specs/<slug>.md`, `.claude/specs/<slug>.plan.md`, `.claude/specs/<slug>.trace.md`, `.claude/specs/<slug>.known-issues.md`, `review-run/`, and `.spec-ralph/`. Workspace builds keep workspace-level run state and per-repository integration branches; repo claims prevent concurrent builds from modifying the same repo while allowing independent repos to proceed.

A known-issues file is separate from the plan because the plan is locked during implementation. Plan review creates entries for accepted residual risks; wave gates append further risks. Each entry describes trigger, production signal, and intended fix, with status such as `open`, `hit`, `fixing`, or `fixed`. A production report matching an open entry begins a focused deep-dive fix (often without a full trace when the cause is already established), which produces a new spec rather than modifying shipped code ad hoc. After that fix build closes complete, the orchestrator updates the entry's status. Reports that match no entry start a fresh investigation.

## Operator checkpoints and cost

The most important invariant is explicit user authorization at each stage boundary: no approved spec means no plan review; no approved plan means no build; a previous Go authorizes only the brief it answered. `/spec-flow` presents the exact next stage, inherited open items, repositories, lanes, cost, and blockers before invoking it. The operator may change arguments or stop. Stages own their internal approval gates; the orchestrator does not substitute its judgment for those approvals.

Interview and deep-dive use no paid review lanes as described in the workflow overview. Plan review and build use paid model lanes, with costs driven by review cycles, task iterations, and wave gates. Build routing and deterministic checks are not model review calls. Reduced/light paths limit work but do not remove user approval gates. For operational safeguards, pauses, unattended runs, verification, and recovery holds, see [Safety and recovery](../operations/safety-and-recovery.md).
