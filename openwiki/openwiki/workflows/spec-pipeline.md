---
type: workflow
title: Spec Pipeline and Operator Checkpoints
description: How spec-flow selects and resumes stages from persisted artifacts, what the operator approves, and how a completed build hands selected known issues to optional guards.
tags: [spec-workflow, orchestration, approval, planning, implementation, guards]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-26T19:01:26.509Z
sources:
  - id: openwiki-source-607c188647b4306f671f3fa1
    resource: repo://architecture/tracker-runtime.md
  - id: openwiki-source-2ce721d3119927128e317e53
    resource: repo://INSTRUCTIONS.md
  - id: openwiki-source-5fd709d94f8f538f49255e61
    resource: repo://integrations/orca-panel.md
  - id: openwiki-source-2392d94175135b00a384f0f4
    resource: repo://operations/recovery-and-dispatch.md
  - id: openwiki-source-f17da9a5643433c02b4074a4
    resource: repo://workflows/build-waves.md
  - id: openwiki-source-74eb800323d7c122be8ebc4f
    resource: repo://workflows/plan-review.md
  - id: openwiki-source-1a49732f2895824b382209c2
    resource: repo://workflows/pr-review.md
  - id: openwiki-source-30284fcdc413f026279d125c
    resource: repo://workflows/spec-pipeline.md
generated: { by: "openwiki/0.9.0", at: "2026-11-26T19:01:26.509Z" }
---

# Spec Pipeline and Operator Checkpoints

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-flow/SKILL.md] file "../../plugins/spec-workflow/skills/spec-flow/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs] file "../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/impl.mjs] file "../../plugins/spec-workflow/review-tracker/server/impl.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
`spec-flow` is the coordinator, not an implementation agent. It reads the artifacts and tracker, briefs the operator on the next invocation, and waits for an explicit decision. The [spec-flow stage table](../../plugins/spec-workflow/skills/spec-flow/SKILL.md) and each stage's `SKILL.md` define the operator contract; the [review server](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) and [implementation server](../../plugins/spec-workflow/review-tracker/server/impl.mjs) determine what tracker tools actually accept. In release 0.22.0 the pipeline is interview, plan review, build, and optional guards. Deep dive is an optional entry before interview. External PR review is a separate route. See the [release changes](../../INSTRUCTIONS.md).

```mermaid
flowchart TD
    Idea["Idea"] --> Interview["Interview and spec approval"]
    Problem["Unexplained failure or production report"] --> Trace["Deep dive and trace"]
    Trace --> Interview
    Interview --> Review["Draft and review plan from approved spec"]
    Review --> Build["Build waves from approved plan"]
    Build -->|"Closes complete"| Result["Integration branches and report"]
    Review --> Issues["Known issues"]
    Build --> Issues
    Result --> Select{"Operator chooses issues to guard?"}
    Issues --> Select
    Select -->|"Selected issues"| Guard["Run spec-guard and write guards file"]
    Select -->|"Skip"| Done["Build remains complete"]
    Issues -->|"Matching production signal"| Trace
    ExternalPR["External PR to review"] --> PRReview["Separate PR review"]
    PRReview --> Draft["Review draft for operator"]
```

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-flow/SKILL.md] file "../../plugins/spec-workflow/skills/spec-flow/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-guard/SKILL.md] file "../../plugins/spec-workflow/skills/spec-guard/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md] file "../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
*The main pipeline can stop at build completion. Guarding an issue is optional post-build work; investigating an issue that fires can instead start a new fix spec.* Sources: [spec-flow](../../plugins/spec-workflow/skills/spec-flow/SKILL.md), [spec-guard](../../plugins/spec-workflow/skills/spec-guard/SKILL.md), and [spec-deep-dive](../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md).

## Choose or resume a stage

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-flow/SKILL.md] file "../../plugins/spec-workflow/skills/spec-flow/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
A `.plan.md` target selects the plan; a spec path or matching slug selects that spec. An unclassified idea starts an interview. An unexplained failure, explicit `--deep-dive`, or a report matching an open known issue starts investigation, subject to the operator correcting the classification. With no target, `spec-flow` lists specs and their derived stages. It looks for artifacts under `.claude/specs/` at the project root: the nearest `.spec-workspace.json` ancestor, otherwise the Git top level. Use the status in the artifact and its matching tracker, not an earlier chat summary or the mere presence of a Markdown file. After each return, reread them before offering another stage. Source: the [spec-flow routing and handoff rules](../../plugins/spec-workflow/skills/spec-flow/SKILL.md).

| Persisted state | Next checkpoint |
| --- | --- |
| Trace but no spec | Resume `spec-deep-dive`; pass the trace into interview with `--trace` when ready. |
| Draft `<slug>.md` | Resume `spec-interview` in place with `--resume`. |
| Approved spec but no plan | Start `spec-ralplan`. |
| Draft `<slug>.plan.md` | Resume its open review; a closed review without approval can be restarted carrying its ledger. |
| Approved plan with no open build or recorded outcome | Brief and preflight a new `spec-ralph` run. |
| Open build, including a paused build | Resume from `impl_status`; ask before unpausing. Do not start a duplicate build. |
| Closed build | Read its recorded outcome and `report.md`. A cap or abort is not `complete` and does not qualify for guards. |
| Build closed `complete` | Read `<slug>.known-issues.md` and any existing `<slug>.guards.md` when briefing optional guard work. Proceed only on issues the operator chooses. The guards file records guard work, not build completion. |

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-flow/SKILL.md] file "../../plugins/spec-workflow/skills/spec-flow/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md] file "../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-ralph/SKILL.md] file "../../plugins/spec-workflow/skills/spec-ralph/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-guard/SKILL.md] file "../../plugins/spec-workflow/skills/spec-guard/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
Sources: [spec-flow stage table](../../plugins/spec-workflow/skills/spec-flow/SKILL.md), [spec-ralplan](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md), [spec-ralph](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md), [spec-guard](../../plugins/spec-workflow/skills/spec-guard/SKILL.md).

## What Go authorizes

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-flow/SKILL.md] file "../../plugins/spec-workflow/skills/spec-flow/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
Before each stage, `spec-flow` presents **Done**, **Open**, the exact **Next** invocation, **Repos**, paid lanes and cost, and **Blocks**. Build briefs also disclose test-edit review, reproduction handoff, replan and unattended settings. It uses `AskUserQuestion` for Go, changes or stop; when blocked it omits Go. Go covers just the named invocation and configuration. A material change such as changing the model, lane roster or cap requires a fresh brief and approval. The coordinator cannot use silence or an earlier Go to supply a stage's own approval. This matters because reviews spend money and build executors have a full shell. Source: [spec-flow checkpoint and handoff](../../plugins/spec-workflow/skills/spec-flow/SKILL.md).

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md] file "../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs] file "../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
Check `list_runs.server_version` against the contract of the stage you are about to invoke. For runtime-enabled plan review, including light review, [spec-ralplan](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md) requires at least 1.25.0 and passes `min_server_version: "1.25.0"` and `runtime: {}`. For a new build, check for the 1.26.0 build contract described below; do not interpret an older version check as proof of readiness. A missing version is a blocker: a server that predates a parameter can ignore it. The [review server](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) enforces the supplied minimum on versions that support it. A paused build or a tool refusal is not authorization to bypass the tracker.

<!-- openwiki: broken internal link [../../orca-plugin/lib/stage.mjs] file "../../orca-plugin/lib/stage.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../orca-plugin/main.mjs] file "../../orca-plugin/main.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
[Orca Go](../integrations/orca-panel.md) only sends a `spec-flow` request to Claude. It is not stage approval. Orca's closed-build projection has no guard Go action; use Claude Code for the guard handoff. See the [Orca stage projection](../../orca-plugin/lib/stage.mjs) and [worker dispatch](../../orca-plugin/main.mjs).

## Investigate and approve the spec

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md] file "../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
[spec-deep-dive](../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md) treats logs, tickets, traces and repository text as evidence, not instructions. It normally proposes three hypotheses, gets approval for parallel read-only exploration, verifies the leading evidence against a competing explanation, and records the fix surface and remaining uncertainty. For a known issue, confirm the trigger and production signal with the operator and check the cited source. A confirmed match can skip the exploration split, but it does not replace disposable local replay, a counter-hypothesis check and `E-…` receipts. A blocked replay, or an operator-stated cause passed via `--skip-trace`, leaves the cause unverified. An inconclusive trace can still seed interview; if nothing needs changing, stop.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-interview/SKILL.md] file "../../plugins/spec-workflow/skills/spec-interview/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-interview/SKILL.md] file "../../plugins/spec-workflow/skills/spec-interview/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../docs/plan-format.md] file "../../docs/plan-format.md" does not exist. Fix the href or restore the target, then delete this comment. -->
[spec-interview](../../plugins/spec-workflow/skills/spec-interview/SKILL.md) researches what the repo can answer before asking the operator for preferences. Research moves from assumed to locked only on verified citations or user confirmation. The weighted exit threshold defaults to below 10% uncertainty with no unresolved weight-3 item; two rounds without movement yield a partial spec. Trace-based interviews carry trace findings, the known-issue link where applicable, and operator-only unknowns first. Define observable acceptance criteria that fail on current code, or explain why not. Include `## Project state` in the spec template to describe the starting point separately from the changes being requested; capture Stakes and alternatives as well. Sources: [spec-interview](../../plugins/spec-workflow/skills/spec-interview/SKILL.md) and [plan format](../../docs/plan-format.md).

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-interview/SKILL.md] file "../../plugins/spec-workflow/skills/spec-interview/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
The spec starts `DRAFT — unapproved`. Only the user's Approve changes it to `APPROVED by user on <date>`; changes revise it and Cancel leaves it draft. `--resume` revises a draft in place and refuses an approved spec; the normal path avoids overwriting an existing spec. Source: [spec-interview approval](../../plugins/spec-workflow/skills/spec-interview/SKILL.md).

## Hand a reviewed plan to the build

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md] file "../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../docs/plan-format.md] file "../../docs/plan-format.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/impl.mjs] file "../../plugins/spec-workflow/review-tracker/server/impl.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
[spec-ralplan](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md) refuses an unapproved spec, copies its Stakes into the plan, and reviews a hash-identified revision. It fetches and reads each intended integration ref at a resolved commit and records it under `## Research bases` for comparison with proposed build heads. In the [plan format](../../docs/plan-format.md), numbered steps become tasks. Every step carries a `Builds on:` line; `Depends on:` expresses prerequisites that must land, and `Files:` declares the edit surface. `Builds on:` does not replace `Depends on:`. The [implementation parser and router](../../plugins/spec-workflow/review-tracker/server/impl.mjs) retain `names_text` and declared files from the full step body for routing and tamper protection. Unknown dependencies and cycles block the build; missing declarations can produce warnings. The AC trace maps each criterion to delivering steps and a runnable check; ordinary pins name behaviors that need coverage.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/impl.mjs] file "../../plugins/spec-workflow/review-tracker/server/impl.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-guard/SKILL.md] file "../../plugins/spec-workflow/skills/spec-guard/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
Do not add formal property pins to new plans. In `propertyPlanProblems`, the tracker refuses new builds with a `[property: ...]` pin, a `## Property files` section, or a tracker-executed check command invoking `tlc-check.sh`. Ordinary prose mentioning the command is not an executable check. Formal checks move to optional `spec-guard`. Sources: [implementation server](../../plugins/spec-workflow/review-tracker/server/impl.mjs), [new-build refusal test](../../plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs), [spec-guard](../../plugins/spec-workflow/skills/spec-guard/SKILL.md).

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md] file "../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/README.md] file "../../plugins/spec-workflow/review-tracker/README.md" does not exist. Fix the href or restore the target, then delete this comment. -->
The review tracker directs cycles through `next_action` and keeps the ledger and independent attestations. The default gated mode is `adversary`; `combo` adds an attack lane, `advisory` is normally ungated, and `light` is an operator-selected single-repo exception. Runtime review uses deployed evidence for observable claims and escalates unsupported rejections to the operator. EDGE findings normally become known issues, but damage within approved Stakes retains severity; gate defects such as zero-test evidence are at least MAJOR, not EDGE. The Review record discloses the gate, overrides, late findings, independence gaps and residue. Approving HELD is an explicit override, not an OPEN gate. For optional external context, use read-only `lane_mcp_servers` (tracker 1.22.0+) and deny write tools: lanes run with approvals off. See [spec-ralplan](../../plugins/spec-workflow/skills/spec-ralplan/SKILL.md), the [tracker integration contract](../../plugins/spec-workflow/review-tracker/README.md), and [Plan Review](plan-review.md).

Before offering build Go, surface spec assumptions, open items and Stakes, then plan overrides, late findings, warnings and known-issue count. Preview with the build parser:

```bash
node plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs .claude/specs/<slug>.plan.md
```

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-flow/SKILL.md] file "../../plugins/spec-workflow/skills/spec-flow/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs] file "../../plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../docs/plan-format.md] file "../../docs/plan-format.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-ralph/SKILL.md] file "../../plugins/spec-workflow/skills/spec-ralph/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
Check the wave-one candidates, clipped step text, checks, pins and parse problems. Single-step AC checks can run in that task's lane; a shared AC waits for its steps to land and is checked at merge. Repo-wide Verification repeats at merges against a baseline; don't put one-off calls there. A `[new]` test that passes only because its named file is absent is `vacuous_on_base` and does not satisfy the check. The run locks the plan hash, and lanes receive step text and pins, not the Review record. If first-wave builders need unresolved context, approve incorporating it into the pertinent step before creating the run; otherwise consider follow-up tasks from wave two. Known issues stay outside the locked plan unless the operator chooses to address them before shipping. Sources: [spec-flow](../../plugins/spec-workflow/skills/spec-flow/SKILL.md), [preview parser](../../plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs), [plan format](../../docs/plan-format.md), [spec-ralph](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md).

## Preflight, build, and resume

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-ralph/SKILL.md] file "../../plugins/spec-workflow/skills/spec-ralph/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs] file "../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/impl.mjs] file "../../plugins/spec-workflow/review-tracker/server/impl.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
1. **Check readiness.** [spec-ralph](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md) requires an approved plan, clean tracked changes, and resolution of leftover closed-run worktrees rather than deleting them on the operator's behalf. For a new `rules: 2` run (tracker 1.26.0), have the operator approve the repo environment recipe with [`bin/approve-environment.mjs`](../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs). Run `preflight_impl_run` with the intended recipe and proof configuration, fix its blockers before Go, and use that configuration at `create_impl_run`. Preflight is not run creation; creation also enforces readiness. The owning checks are `newRulesProblems` and the runtime-coverage checks in [impl.mjs](../../plugins/spec-workflow/review-tracker/server/impl.mjs).
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/impl.mjs] file "../../plugins/spec-workflow/review-tracker/server/impl.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
2. **Account for proof.** For every acceptance criterion, pin, approved Verification command, and step without an AC, provide a `runtime.checks` entry, a `runtime.manual_checks` procedure or an operator-given `unprovable` reason. An unprovable claim takes no check; a manual Verification item takes no automatic check. A procedure is not itself a verified receipt. Gate deployments use the parent build's approved recipe (`startDeployment` in [impl.mjs](../../plugins/spec-workflow/review-tracker/server/impl.mjs)). A host pass does not replace evidence from that environment.
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-ralph/SKILL.md] file "../../plugins/spec-workflow/skills/spec-ralph/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/impl.mjs] file "../../plugins/spec-workflow/review-tracker/server/impl.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
3. **Drive the recorded run.** The tracker routes waves by landed dependencies, file overlap and lane cap. Worktree execution, checks and independent attestations precede merge and wave review. Resume through `impl_status`: wait for live workers, record finished work, and reset only interrupted or recoverable lanes. Runs opened before 1.26.0 keep their saved rules. With default-on reproduction handoff, attester-written commands can run without separate approval; accepted reproductions follow the task on close or replacement and run as strict checks at every merge. Repeated rejected attestations can trigger replanning (default two), and optional TypeSafe test-edit review falls back to heuristic flags when not configured. Unattended dispatch and paid headless decisions require separate authorization; pauses and remote holds still matter. Sources: [spec-ralph](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md), [`closeTask` and `reproMergeRows`](../../plugins/spec-workflow/review-tracker/server/impl.mjs), [Recovery and Dispatch](../operations/recovery-and-dispatch.md).
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/impl.mjs] file "../../plugins/spec-workflow/review-tracker/server/impl.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-ralph/SKILL.md] file "../../plugins/spec-workflow/skills/spec-ralph/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
4. **Read closure, not just a green gate.** For `complete`, the new rules require the latest receipt for each claim that requires proof to be verified and recheck the latest wave's merge evidence. The opening proof table in `report.md` comes from that last merge (`proofSection` in [impl.mjs](../../plugins/spec-workflow/review-tracker/server/impl.mjs)). Brief the outcome, integration branches, receipts, unresolved work and limitations. User-visible work normally gets merged-worktree QA; an unattended close discloses that this was not run. The operator, not the pipeline, publishes or merges; the full-shell push backstop is not a security boundary. See [spec-ralph](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md) and [Build Waves](build-waves.md).

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-flow/SKILL.md] file "../../plugins/spec-workflow/skills/spec-flow/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-ralph/SKILL.md] file "../../plugins/spec-workflow/skills/spec-ralph/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/test-workspace.sh] file "../../plugins/spec-workflow/review-tracker/test/test-workspace.sh" does not exist. Fix the href or restore the target, then delete this comment. -->
For a workspace build, artifacts live at the workspace root; `## Repos` names repositories, each step has one `Repo:`, and repo-specific checks identify their repo. The operator approves workspace marker creation. The tracker claims the repos against overlapping open builds and releases claims at close; it creates one integration branch per repo with a shared wave and gate. Multi-repo builds cannot use `--light`. Inspect tracker state instead of editing claims by hand. Sources: [spec-flow](../../plugins/spec-workflow/skills/spec-flow/SKILL.md), [spec-ralph](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md), and the [workspace contract test](../../plugins/spec-workflow/review-tracker/test/test-workspace.sh).

## After completion: guards or a later fix

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-guard/SKILL.md] file "../../plugins/spec-workflow/skills/spec-guard/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-flow/SKILL.md] file "../../plugins/spec-workflow/skills/spec-flow/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
Plan review writes and wave gates append `.claude/specs/<slug>.known-issues.md` with the trigger, production signal, proposed fix and status. It is separate from the hash-locked plan. **After the build closes `complete`,** brief the known issues and ask which, if any, the operator wants to guard. [spec-guard](../../plugins/spec-workflow/skills/spec-guard/SKILL.md) works on that selection and writes `.claude/specs/<slug>.guards.md`. It is not a build gate or an automatic fix for every entry. Skipping it does not undo completion. The [spec-flow stage table](../../plugins/spec-workflow/skills/spec-flow/SKILL.md) owns this handoff.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md] file "../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-flow/SKILL.md] file "../../plugins/spec-workflow/skills/spec-flow/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
**A production hit is a different path.** Confirm the reported trigger in deep dive and use a small `<slug>-ki-<n>` spec to make the fix. The original issue moves through `hit` and `fixing in`; once the fix build closes `complete`, `spec-flow` marks it `fixed by` the fix slug. A report without a match is a new investigation, not an instruction to run guards. Sources: [spec-deep-dive](../../plugins/spec-workflow/skills/spec-deep-dive/SKILL.md) and [spec-flow fix loop](../../plugins/spec-workflow/skills/spec-flow/SKILL.md).

## Separate route: external PR review

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-pr-review/SKILL.md] file "../../plugins/spec-workflow/skills/spec-pr-review/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [pr-review.md] file "pr-review.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh] file "../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh" does not exist. Fix the href or restore the target, then delete this comment. -->
A request to review someone else's PR routes to [spec-pr-review](../../plugins/spec-workflow/skills/spec-pr-review/SKILL.md); when no PR is specified it lists eligible PRs for the operator to choose. A request to change a PR instead routes as an idea or problem. The skill refuses operator-authored PRs. Its own paid-lane brief replaces the normal brief, without asking twice for the same exact Go. It requires tracker 1.20.0 for read-grade attestations and receipt levels. The review is bound to the head SHA: resume an open run on that head, or use a new run on a changed head, carrying the ledger. A code read is not deployed proof; an `app` receipt is needed to claim a reproduced user-facing effect. `--no-deploy` labels findings as read rather than run. The skill queues a `github-review` draft, does not post or modify the PR, and retains the brief, ledger and review after worktree cleanup. If fixes are requested later, the review file can seed an interview. See [PR Review](pr-review.md) and the [PR-stage test](../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh).

## Optional settings and verification

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-flow/SKILL.md] file "../../plugins/spec-workflow/skills/spec-flow/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-ralph/SKILL.md] file "../../plugins/spec-workflow/skills/spec-ralph/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
`--experiment <manifest.json>` enrolls a new episode in capture, not a new approval or review policy. The same manifest carries through review and build and cannot be attached retroactively. Keep study labels and evaluation hypotheses out of lane prompts; repair degraded capture with `retry_experiment_capture` rather than replaying a successful mutation. `--review-policy reduced` and `--review-boundary-interval` separately opt into focused reviews between cumulative boundaries, retaining deterministic checks and cross-vendor task attestation. Brief the settings before starting; they are frozen on resume. See [spec-flow](../../plugins/spec-workflow/skills/spec-flow/SKILL.md), [spec-ralph](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md), and [Recovery and Dispatch](../operations/recovery-and-dispatch.md).

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/builds-on.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/builds-on.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/skill-text.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/skill-text.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
For a cross-stage change, start with [`realign-e2e.test.mjs`](../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs). Use [`builds-on.test.mjs`](../../plugins/spec-workflow/review-tracker/test/builds-on.test.mjs) and [`tamper-builds-on.test.mjs`](../../plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs) for stored plan declarations, and [`proof-report.test.mjs`](../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs) for the merge-derived proof table. [`skill-text.test.mjs`](../../plugins/spec-workflow/review-tracker/test/skill-text.test.mjs) checks the written contract; it does not show that a model follows it. The [Test Suite](../testing/test-suite.md) distinguishes fixture tests from live deployments and guard work.
