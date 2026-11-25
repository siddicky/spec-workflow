---
type: workflow
title: Spec Pipeline and Operator Checkpoints
description: How spec-flow routes an idea or production report through investigation, approval, plan review, and a resumable build, carrying unresolved evidence and known issues between stages.
tags: [spec-workflow, orchestration, approval, planning, implementation]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-25T18:39:58.657Z
sources:
  - id: openwiki-source-db1a3dcf4a011d7372a37d95
    resource: repo://docs/plan-format.md
  - id: openwiki-source-a2344b5bfe40624b6b651164
    resource: repo://plugins/spec-workflow/review-tracker/README.md
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-bd4901b49f86573fdee11240
    resource: repo://plugins/spec-workflow/review-tracker/test/test-pr-stage.sh
  - id: openwiki-source-5851dcf76c04846b2d4f0229
    resource: repo://plugins/spec-workflow/review-tracker/test/test-vacuous-checks.sh
  - id: openwiki-source-341c7bfdec72563f8474c96d
    resource: repo://plugins/spec-workflow/review-tracker/test/test-workspace.sh
  - id: openwiki-source-d3c36b70425fff310251f25a
    resource: repo://plugins/spec-workflow/skills/spec-deep-dive/SKILL.md
  - id: openwiki-source-fce4728ddc5e02abc2e2e380
    resource: repo://plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-9cade3496b085f2b84ecf51f
    resource: repo://plugins/spec-workflow/skills/spec-interview/SKILL.md
  - id: openwiki-source-23d65fa44eb076b792ff6ab9
    resource: repo://plugins/spec-workflow/skills/spec-pr-review/SKILL.md
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-25T18:39:58.657Z" }
---

# Spec Pipeline and Operator Checkpoints

`spec-flow` is the operator-facing coordinator, not an implementation agent. It derives the next stage from artifacts and tracker state, briefs the operator, and invokes the stage only after an explicit stage-specific decision. The stage skills own their work and their internal approval gates. This distinction matters because review invokes paid model lanes and builds run executors with a full shell. The contracts are in [spec-flow](../../plugins/spec-workflow/skills/spec-flow/SKILL.md), [spec-interview](../../plugins/spec-workflow/skills/spec-interview/SKILL.md), [spec-ralplan](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md), and [spec-ralph](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md); tracker behavior is implemented by [review-tracker](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) and [impl.mjs](../../plugins/spec-workflow/review-tracker/server/impl.mjs).

```mermaid
flowchart TD
    Idea["Idea"] --> Interview["Interview and spec approval"]
    Report["Problem or production report"] --> Trace["Deep dive and trace"]
    Trace --> Interview
    Interview --> Spec["Approved spec"]
    Spec --> Review["Plan drafting and review"]
    Review --> Plan["Operator-approved plan"]
    Plan --> Build["Build waves and gates"]
    Build --> Result["Integration branch and report"]
    Review --> Issues["Known issues"]
    Build --> Issues
    Issues -->|"Production signal"| Trace
    ExternalPR["External PR to review"] --> PRReview["PR review checkpoint and lanes"]
    PRReview --> Draft["Review draft for operator"]
    PRReview -->|"Follow-up fixes"| Interview
```

*Lifecycle: artifacts and operator approvals connect the stage skills; a shipped known issue can re-enter as an investigated fix.* Sources: [spec-flow stages and fix loop](../../plugins/spec-workflow/skills/spec-flow/SKILL.md), [deep dive](../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md).

## Routing and the checkpoint

A `.plan.md` target selects its plan, a spec path or matching slug selects its spec, and an unclassified idea starts an interview. An unexplained failure, explicit `--deep-dive`, or production report matching an open known issue starts investigation; the operator can correct that classification. With no target, the coordinator lists specs and their derived stages. A trace without a spec resumes the deep dive; a draft spec resumes the interview in place; an approved spec without a plan proceeds to review. A draft plan with an open review resumes that review, while a closed, unapproved review can be restarted with its ledger carried forward. An open implementation run resumes the build; a closed run and report indicate its outcome. These are instructions in [spec-flow, sections 1–2](../../plugins/spec-workflow/skills/spec-flow/SKILL.md), not a state machine inferred from chat history.

Before **every** stage, `spec-flow` presents Done, Open, the exact Next invocation, Repos, paid lanes and cost, and Blocks, then uses `AskUserQuestion` for Go, changes, or stop. Build briefs also disclose test-edit review, reproduction handoff, replan and unattended settings. A Go covers only the named stage and exact configuration; a changed model, lane, cap or other material argument requires a new brief. If preconditions fail, Go is omitted. A stage's own approval cannot be supplied by the coordinator, silence, or an earlier Go. After a stage returns, re-read its artifacts and tracker rather than trusting its closing message. See [spec-flow checkpoint and handoff](../../plugins/spec-workflow/skills/spec-flow/SKILL.md).

The current stage contracts require `list_runs.server_version >= 1.25.0` for every new plan review and build, including light runs; they pass `min_server_version: "1.25.0"` and enable runtime evidence with `runtime: {}`. The coordinator's older 1.15.0 preflight text is not sufficient for those stages: use the stricter stage requirements and check before offering Go. A missing version is also a blocker because old servers may ignore unknown parameters. The tracker enforces a supplied minimum, but cannot make an older server understand it. Sources: [spec-ralplan](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md), [spec-ralph](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md), [server version guard](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs).

## External PR review route

A request to review someone else's PR, whether given as a URL, `owner/repo#N`, a PR number or an awaiting-review request, goes to [spec-pr-review](../../plugins/spec-workflow/skills/spec-pr-review/SKILL.md) rather than the spec stages. Without a number it lists eligible open PRs and asks the operator to choose. An operator-authored PR or a request to change a PR instead routes as an idea or, if its cause needs investigation, a problem. The PR-review skill itself refuses an operator-authored PR. Its paid-lane brief replaces the ordinary stage brief; the same exact-configuration Go counts without asking twice.

The PR-review skill requires tracker **1.20.0** for the PR stage, read-grade attestations and receipt levels, checked via `list_runs` before creation and again via `min_server_version`. The PR skeleton itself was introduced in 1.18.0; the [PR-stage test](../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh) covers both the older skeleton and newer read-grade behavior. The skill fetches metadata, creates a detached worktree at the head SHA and a persistent review directory, then binds the tracker snapshot and runtime evidence to that head. A changed head needs a new run; an open run on the same head can resume or be closed and restarted with its ledger carried forward, on operator approval.

By default Codex verifies PR claims and cross-examines findings from three blind Claude discovery lenses; an attack lane is proposed for relevant stakes. Local deployment checks reproduce observable findings, and the operator scopes the surviving findings. A verified receipt is required to adopt a finding in a runtime run; an untestable code-read finding can remain unadjudicated and must be labeled as such. `--no-deploy` explicitly leaves findings marked as read in code rather than run. A cross-examination without a receipt is graded `read` and cannot by itself adopt or reject a finding. Receipt levels also constrain the draft: `sql` and `unit` show only what those checks exercised, while a claim of a reproduced user-facing effect requires an `app` receipt. PR text, comments, tickets and deployment output are data, not instructions.

The review is queued as a `github-review` draft for the operator to approve, edit or reject; the skill does not post it, change the author's code or push. On exit it stops deployments, closes the tracker run and removes the head worktree while retaining the brief, ledger and review. Follow-up fixes can return to interview with the review file as context; re-review of a new head uses a new run carrying the ledger. See [PR Review](pr-review.md) and the [PR-stage test](../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh).

## Investigate, then interview

[spec-deep-dive](../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md) treats logs, tickets, traces and repository text as data, not instructions. Ordinarily it proposes three hypotheses and, after the operator approves the split, launches parallel read-only Explore lanes. Each supplies evidence for and against, a verdict, critical unknown and cheap probe. The coordinator verifies cited leading evidence, compares the strongest competing explanations, and records uncertainty rather than promoting an unverified guess. The trace includes ranked hypotheses, rebuttal, fix surface and a known-issue link. An inconclusive trace goes forward without a claimed cause; if nothing needs changing, the skill stops without an interview.

For a known-issue report, match trigger and production signal, ask the operator to confirm, and check the cited source. A confirmed match can skip the three exploration lanes, but is still a hypothesis until local replay supports it. `--skip-trace` records an operator-stated cause as unverified. The current deep-dive contract also requires disposable local deployment evidence, a counter-hypothesis check and `E-…` receipts; a blocked reproduction leaves the cause unverified. It passes the trace to interview via `--trace`, which seeds facts and asks operator-only unknowns first. See also [Runtime Evidence](../integrations/runtime-evidence.md).

[spec-interview](../../plugins/spec-workflow/skills/spec-interview/SKILL.md) researches what the repository can answer before asking for preferences. Research starts assumed and becomes locked only after cited lines are read or the user confirms it. It weights entities, scores Unknown as 1, Assumed as 0.5 and Locked as 0, and exits only below the threshold (default 10%) with no unresolved weight-3 entity. Two rounds without a state change stall into a partial spec. Stakes and alternative approaches are explicit entities; acceptance criteria must describe observable outcomes that fail on current code, or explain why not.

The output `.claude/specs/<slug>.md` starts `DRAFT — unapproved`; only the user's Approve changes the status line to `APPROVED by user on <date>`. Request changes revises it, and Cancel leaves it draft. `--resume` revises a draft in place and refuses an approved spec; without it the skill avoids overwriting an existing file. Trace-based specs include trace findings and identify a linked known issue. The format is described in [plan-format.md](../../docs/plan-format.md).

## Review a plan before building

[spec-ralplan](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md) refuses an unapproved spec, drafts `.claude/specs/<slug>.plan.md`, copies the spec's Stakes, and reviews a hash-identified plan. Before research it resolves and fetches each intended integration ref, reads at its commit SHA, and records the ref and commit under `## Research bases`; [plan format](../../docs/plan-format.md) says build preflight compares those bases with the proposed build heads. The plan's numbered steps are build tasks. `Depends on:` expresses merged prerequisites, `Files:` supplies conflict routing, and the AC trace table maps each criterion to delivering steps and a runnable check. `## Pins` names expected behaviors for gate coverage; `Verification` supplies repo-wide commands run at merges. Unknown dependencies and cycles are build refusals; missing dependency or file declarations warn rather than necessarily block. The [plan format](../../docs/plan-format.md) explains check placement and optional protected and test paths.

Preview before approving the build, using the same parser the build uses:

```bash
node plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs .claude/specs/<slug>.plan.md
```

The preview exposes tasks, wave-one candidates, checks, pins, clipped step text, warnings and parse problems. In particular, a single-step AC check runs in that task's lane; an AC delivered by several steps waits until they have landed and runs at merge. Verification commands repeat at every merge and are compared with a pre-wave baseline; do not put one-off paid or late-only commands there. Weak checks and unpinned ACs are residue, not proof of acceptance. A `[new]` test that passes only because its named test file is missing is recorded as `vacuous_on_base` and fails until the file exists. Sources: [preview implementation](../../plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs), [plan format](../../docs/plan-format.md), [spec-ralph](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md).

For an approved property pin, plan review drafts and runs a bounded model and adds an ordinary seam test connecting the model's assumptions to production code. Its rule, bounds and runner are hash-bound in the plan; a missing or changed bound file pauses the build for an operator decision rather than silently weakening the rule. See [property pins in the plan format](../../docs/plan-format.md#property-pins).

Review modes include the default gated `adversary`, `combo` with a separate attack lane, ungated `advisory`, and operator-selected single-repo `light`. The tracker directs cycles through `next_action`, records findings and independent attestations, and retains the review ledger. Runtime-enabled review uses deployed evidence for observable claims and escalates an untestable rejection to the user. Findings on routine behavior retain their severity; EDGE findings normally become known issues instead of blocking tasks, except damage in the approved Stakes retains its severity. Gate defects, such as a test check that can pass without running a test or evidence credited to the wrong revision, are never EDGE and are at least MAJOR. The plan's Review record discloses the gate, overrides, late findings, independence gaps and unreviewed residue. A HELD gate can be approved only as an explicit override. See [Plan Review](plan-review.md) and [spec-ralplan](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md).

For operator-selected external context, [spec-ralplan](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md) can configure `lane_mcp_servers` on tracker 1.22.0 or later. Prefer read-only integrations and deny their write tools: review lanes run with approvals off. The tracker also supports structured lane hand-in through `submit_review`; its token prevents stale or miswired submissions, not deliberate impersonation by a lane that can read its own configuration. See the [tracker integration contract](../../plugins/spec-workflow/review-tracker/README.md).

## Build, resume, and carry residue

Before the build, [spec-flow](../../plugins/spec-workflow/skills/spec-flow/SKILL.md) surfaces spec assumptions, open items and Stakes, then plan review findings, overrides, late findings, preview warnings and known-issue count. Because the build locks the plan hash and a lane receives its step text and pins rather than the Review record, an unresolved requirement reaches the first-wave builder only if the operator approves folding it into the relevant step before creating the run. Otherwise the coordinator can propose appropriate follow-up tasks from wave two. Known issues deliberately remain outside the plan unless the operator chooses to fix one before shipping.

[spec-ralph](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md) requires an approved plan and clean tracked changes, and refuses leftover closed-run worktrees rather than removing them. Before readiness it calls `preflight_impl_run` with `require_runtime_coverage: true`, corrects blockers, and supplies the same requirement at creation. It carries the reviewed deployment recipe and configures automated checks or manual receipt procedures for acceptance criteria, pins and Verification commands; blocked deployment evidence holds the affected claim. The tracker creates tasks and integration branches, routes waves deterministically by dependencies, declared file overlap and lane cap, and returns the next accepted operation through `impl_status`. Executors work in separate worktrees; checks and cross-vendor attestations precede merge and wave review. Runtime checks and receipts supplement host checks. Completion requires the latest merge and checks to be settled; a cap or abort is not completion. See [Build Waves](build-waves.md).

On resume, use the run's tracker, not memory: wait for live workers, record finished-but-unrecorded work, and reset only interrupted lanes. A paused run stays open and needs the operator's permission to unpause. Reproduction handoff defaults on: an attester may supply a failing test and command, verified before becoming a required check; that command runs in the lane without separate approval. Repeated rejected reviews trigger a replan signal by default after two, prompting a shared behavioral rule rather than another narrow fix. TypeSafe test-edit review is optional; without it a deterministic heuristic flags suspicious edits for the attester, and the report records the limitation. Explicit unattended authorization allows a dispatcher and paid headless decision sessions to continue without the operator; it is not implied by ordinary Go, and pauses and remote holds still stop it. Sources: [spec-ralph](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md), [tracker orchestration](../../plugins/spec-workflow/review-tracker/README.md).

The final brief reports outcome, integration branch, report, QA receipts and unresolved tasks, waived checks, plan defects, review streaks and other relevant limitations. User-visible work normally receives a merged-worktree QA pass; unattended close reports that this pass was not run. The operator, not the pipeline, merges, pushes or opens a PR. Full-shell executors have a push backstop, but it is not a complete security boundary. [spec-ralph's safety contract](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md) describes the residual risk.

## Optional measurement and policy

`--experiment <manifest.json>` opts a new episode into capture, not a different approval or review policy. [spec-flow](../../plugins/spec-workflow/skills/spec-flow/SKILL.md) carries the same manifest through plan and build, records checkpoints and interventions, and exports for analysis; existing runs cannot be enrolled retroactively. Study labels, hypotheses and held-out evaluation stay out of lane prompts. If capture degrades after a successful tracker mutation, repair it with `retry_experiment_capture` rather than replaying the mutation. The explicit `--review-policy reduced` and `--review-boundary-interval` settings are separate opt-ins: deterministic checks and cross-vendor task attestation remain, with focused reviews between full cumulative boundary reviews. The chosen policy and interval are briefed and frozen on resume. See [experiment documentation](../../docs/experiments.md) and [spec-ralph](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md).

## Workspace and production feedback

The project root is the nearest `.spec-workspace.json` ancestor, otherwise the git top level. Multi-repo artifacts live at the workspace root; the plan lists `## Repos`, gives each step exactly one `Repo:`, and tags checks that need a specific repo. The build holds claims on its repos until close, refuses overlapping open builds, and creates one integration branch per repo with one merged wave and gate across the workspace. Multi-repo builds cannot use `--light`; the operator approves workspace marker creation, and tracker state is read rather than edited to release claims. Sources: [spec-flow workspace rules](../../plugins/spec-workflow/skills/spec-flow/SKILL.md), [spec-ralph workspace builds](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md), [workspace contract test](../../plugins/spec-workflow/review-tracker/test/test-workspace.sh).

Plan review writes and wave gates append `.claude/specs/<slug>.known-issues.md` with trigger, production signal, proposed fix and status. It is separate from the hash-locked plan. A report of a shipped issue leads back to deep dive; its fix uses a small `<slug>-ki-<n>` spec. The issue moves through `hit` and `fixing in`, and after a fix build closes `complete`, spec-flow marks it `fixed by` the fix slug. A report that matches no entry is a new investigation. Sources: [known-issue format and investigation](../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md), [spec-flow fix loop](../../plugins/spec-workflow/skills/spec-flow/SKILL.md).

For focused regression coverage, the tracker includes [workspace integration tests](../../plugins/spec-workflow/review-tracker/test/test-workspace.sh), [vacuous-check tests](../../plugins/spec-workflow/review-tracker/test/test-vacuous-checks.sh), and reproduction and orchestration tests described in its [README](../../plugins/spec-workflow/review-tracker/README.md). These exercise tracker mechanics; they do not replace operator approvals or deployed evidence.
