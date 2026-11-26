---
type: workflow
title: Spec Flow, Interviews and Post-Build Guards
description: Follow spec-flow from an idea or production report through spec approval, plan review, and build. Learn how deferred known issues can be checked with bounded models after a completed build or taken back through the workflow as fix specs.
tags: [spec-workflow, interviews, operator-approval, known-issues, model-checking]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-26T19:28:40.996Z
sources:
  - id: openwiki-source-0e0a6144981eddcbe5a7f6bf
    resource: repo://orca-plugin/lib/worker-logic.mjs
  - id: openwiki-source-f8f7485c982d16fb1dbda63a
    resource: repo://orca-plugin/test/worker.test.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-3f8694856b08db2a6cc0ae11
    resource: repo://plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs
  - id: openwiki-source-183506df03d580fe097703fa
    resource: repo://plugins/spec-workflow/review-tracker/test/tlc-live.sh
  - id: openwiki-source-d3c36b70425fff310251f25a
    resource: repo://plugins/spec-workflow/skills/spec-deep-dive/SKILL.md
  - id: openwiki-source-fce4728ddc5e02abc2e2e380
    resource: repo://plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs
  - id: openwiki-source-60aaec09ac2d85756feeb7a9
    resource: repo://plugins/spec-workflow/skills/spec-flow/scripts/workspace_info.mjs
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-9bc8c103944d13881aa6bbaf
    resource: repo://plugins/spec-workflow/skills/spec-guard/property-checks.md
  - id: openwiki-source-26c0a8a17e67aec4c8b9a443
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs
  - id: openwiki-source-73115b274a7b714e0da1da9f
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh
  - id: openwiki-source-24921fbc2a6510b48eebaafd
    resource: repo://plugins/spec-workflow/skills/spec-guard/SKILL.md
  - id: openwiki-source-9cade3496b085f2b84ecf51f
    resource: repo://plugins/spec-workflow/skills/spec-interview/SKILL.md
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-26T19:28:40.996Z" }
---

`spec-flow` is the operator's entry point for taking a spec forward or resuming one. It determines the next stage, briefs the operator, and invokes the stage with the approved arguments. The stage does the work and owns its own approval gate. **Go starts one stage; it does not approve the artifact that stage produces.** A guard is optional after a completed build, never a build or shipping gate.

## The stage contract

| Stage | Input | Handoff |
|---|---|---|
| 0 · `spec-deep-dive` (optional) | Problem with no established cause, or a production report | `.claude/specs/<slug>.trace.md`; passes it to the interview with `--trace` when there is a change to spec. |
| 1 · `spec-interview` | Idea, optionally informed by a trace | `.claude/specs/<slug>.md`, marked `APPROVED by user` after explicit approval. |
| 2 · `spec-ralplan` | Approved spec | `.claude/specs/<slug>.plan.md` with per-step `Depends on:` and `Files:` and a `## Pins` section; approval status, `review-run/` artifacts, and `.claude/specs/<slug>.known-issues.md`. See [Plan Review](plan-review.md). |
| 3 · `spec-ralph` | Approved plan | Local `spec-ralph/<slug>-<run8>/integration` branch, `<repo>/.spec-ralph/report.md`, and per-run output in `<repo>/.spec-ralph/<run8>/`. A workspace build has one integration branch per repo and keeps its run artifacts in `<workspace>/.spec-ralph/runs/<run8>/`. See [Build Waves](build-waves.md). |
| 4 · `spec-guard` (optional) | Build closed `complete` and operator-selected known issues | `.claude/specs/<slug>.guards.md`, one model directory per chosen issue under `<slug>.guards/`, and updates to the selected known-issue Status cells for conclusive outcomes. |

```mermaid
flowchart TD
    Idea["Idea"] --> Interview["Spec interview"]
    Problem["Unexplained problem"] --> Trace["Deep dive"]
    Trace -->|Trace with a change to spec| Interview
    Interview -->|Approved spec| Plan["Plan review"]
    Plan -->|Approved plan| Build["Build waves"]
    Plan -->|Deferred findings| Issues["Known issues"]
    Build -->|Deferred wave findings| Issues
    Build -->|Closed complete| Brief["Final build brief"]
    Issues --> Brief
    Brief -->|Optional Go on selected issues| Guard["Post-build guard"]
    Guard -->|Record pass or failure| Issues
    Guard -->|Counterexample and fix offer| Fix["Proposed fix spec"]
    Issues -->|Matching production report| Trace
    Fix -->|Operator Go| Trace
```
*Stage handoffs use approved artifacts; a production report or a guard counterexample can bring a deferred issue back through the spec flow.*

## Find the next stage and ask for Go

A plan path, spec path, or matching slug selects existing work. An unexplained problem, a known-issue report, or `--deep-dive` selects investigation; a new idea starts at the interview. With no argument, the flow lists specs and their derived stages. Reviewing someone else's pull request goes through the separate [`spec-pr-review` skill](pr-review.md), with its own brief and Go; its suggested follow-up fixes can return as ideas for a new spec.

Read the artifacts and each run's own tracker before acting, including after a stage returns. Conversation history, `list_runs`, and workspace `state.json` are not authoritative substitutes. Common resume cases:

- **Trace without a spec:** resume `spec-deep-dive --resume <trace path>` at the first `pending` section, or go straight to its interview if the trace is finished. **DRAFT spec:** resume `spec-interview --resume <spec path>` to revise it in place; a fresh interview does not overwrite it.
- **Approved spec without a plan:** start planning. **DRAFT plan with an open review:** resume `spec-ralplan --resume <run_id>` using `next_action` and the saved mode, lanes, and cycle settings. If the run is closed, read its syntheses and brief the residue before offering a restart with `carry_from=<run_id>` to retain findings, dispositions, and attestations. An unrelated open review blocks only within the same review base directory; do not close it without permission.
- **Approved plan:** build, carrying any recorded override and residue. An open build for the same plan resumes via `create_impl_run`. A closed run and report lead to the final build brief; `wave_cap` and `aborted` do not qualify for a guard. See [Recovery](../operations/recovery.md) for inspecting stalled runs.

Before each brief, `workspace_info.mjs` checks scope rather than assuming the current repo owns the work. Multi-repo artifacts live under the root with `.spec-workspace.json`; creating that marker needs approval. Workspace plan reviews use `<workspace>/.spec-ralph/reviews/<slug>/` as their base, and multi-repo builds pass `--workspace <root>`, never `--light`. An open workspace build holds its repos even against a single-repo build. Report held, unknown, nested, or dirty plan repos as blockers; do not edit `state.json` to free a claim.

Brief the previous output, inherited `Open:` items, exact `Next:` invocation, repos, paid lanes and cost, and `Blocks:`. Planning and building preflight the running review-tracker at version 1.26.0 or later; building also checks for approved environment recipes, clean tracked files, and no leftover worktrees from a closed run. Use `AskUserQuestion` for **Go / Change args / Stop**, omitting Go if blocked. If approved arguments, model, effort, or roster must change, re-brief and ask again before launching. Automatic tracker failover after a lane dies mid-cycle is reported at the next status update instead. The assistant invokes the stage; it does not ask the operator to run it. The [Orca panel](../integrations/orca-panel.md) hands off to `spec-flow`, which still performs its own preflight and checkpoint.

## Establish the cause, then approve the change

A full deep dive runs three read-only lanes in parallel, each testing a different hypothesis. It checks cited evidence, pits the strongest alternative against the leading explanation, and records critical unknowns and the likely fix surface. The lead session uses local OrbStack deployment evidence and tracker receipts to validate causal claims with disposable data; if replay is blocked, the cause remains unverified. A matching known issue can skip the lanes and seed a trace from its existing explanation, but the match is still a hypothesis until replay supports it. An inconclusive trace hands the interview evidence and unknowns, not a guessed cause. If nothing needs to change, the deep dive stops without an interview.

The interview looks in the repository before asking the operator. With `--trace`, it starts from the trace's evidence and asks the unresolved questions only the operator can answer first. Delegated or trace findings do not become **Locked** merely because a prior report says they are verified: the interview reads the cited lines or gets operator confirmation. It recomputes ambiguity each round as `Σ(weight × state) / Σ(weight)`, with weights 3/2/1 and Unknown/Assumed/Locked values 1/0.5/0. It exits questioning only below the threshold (default 10%, adjustable with `--threshold`) and with every weight-3 entity Locked. Two rounds without a state change yield a partial spec with open items, not approval.

**Project state** is a weight-3 decision: what already exists, what the work must fit, and what it must not break. An empty, `None`, or unresolved `## Project state` cannot go to approval; genuinely new work says explicitly that nothing exists yet. The spec also records observable acceptance criteria and `## Stakes` (unacceptable damage, routine scale and workflow, and what can be deferred). At the approval checkpoint, **Approve** writes `> Status: APPROVED by user on <YYYY-MM-DD>`, **Request changes** revises the same file and asks again, and **Cancel** leaves it DRAFT.

## Carry review residue without turning every edge into a task

- **Spec → plan:** brief open items, unconfirmed assumptions, Project state, and Stakes before paying for review. The plan review records its gate and remaining findings; approving a HELD gate in combo or adversary mode is an explicit override, not a passing gate.
- **Plan → build:** read the Review record and tracker close evidence for overrides, PARTIAL or NOT-FIXED findings, late findings, unreviewed changes, and non-independent coverage. Run the read-only `preview_plan.mjs`, which uses the build's own parser to show task dependencies, checks, wave verification, pins, and warnings. Recommend **Patch plan first** when there is residue: a lane gets its step text and pins, not the Review record, and build creation locks the plan hash. With approval, fold relevant requirements into the affected steps and record those edits as unreviewed. If building as-is, propose unresolved findings as follow-up tasks from wave 2; wave 1 takes only plan task IDs.
- **Known issues are separate:** findings are rated `EXPECTED` for the stated workflow and scale or `EDGE` for exceptional combinations. Stakes damage and defects in the gate itself are not downgraded away as edges. Planning writes deferred edges and accepted residue into the known-issues table; wave gates append to it without changing the locked plan. Each row names the trigger, production signal, and candidate fix. Brief deferred entries as risks, not blockers or build tasks. If the operator chooses to address one before shipping, patch its step and mark the row `dropped <date>: fixed before ship`.
- **Build → operator:** report the outcome, integration branches, report path, QA receipts, and remaining failures, waivers or check gaps. Send defective plan checks back to planning rather than treating a green but ineffective check as evidence. A completed build is a local integration result; merging, pushing, and opening a PR are the operator's steps.

## Check selected known issues after the build

Only offer `/spec-guard <slug>` after the build's tracker shows `status: closed` and `outcome: complete`. Use `<repo>/.spec-ralph/tracker.json`, or `<workspace>/.spec-ralph/runs/<run8>/tracker.json` for a workspace build. Show the candidate KI IDs with their triggers and signals; run only the ones the operator selects, on a direct request or a spec-flow Go. The flow preflight checks `java -version` or `docker info`; the runner itself requires usable Java 11+ or working Docker.

For each selected issue, agree on a product rule where damage is observable, the bounds (such as number of attempts and which responses can arrive late), and the assumptions. Under `.claude/specs/<slug>.guards/<KI id>/`, put the shipped behavior's actions in `<Body>.tla`, the invariant and reachability predicate `Witness` in `Rules.tla`, the bounds and invariant names in `Normal.cfg`, and the same configuration with only the modeled guard disabled in `Broken.cfg`. A result is about this model, not a proof of the running application.

```sh
node ${CLAUDE_SKILL_DIR}/scripts/guard-record.mjs <specs dir> <slug> <KI id> <specs dir>/<slug>.guards/<KI id> <tracker file> [<fix slug>]
```

[`guard-record.mjs`](../../plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs) checks the last matching run in the supplied tracker, the issue row, and the required model files before invoking the bundled `tlc-check.sh` on pin `P-<n>.1`. The runner uses private temporary copies and rejects symlinks and other special files in the model directory. It prefers local Java, falling back to a version-pinned JRE container with networking disabled during TLC. The default tla2tools 1.7.4 jar is cached and SHA-256 checked; `TLA2TOOLS_JAR` supplies a jar, `TLC_FORCE_CONTAINER=1` forces Docker, and `TLC_CMD` is a test hook.

The runner reads TLC's output, not just its process exit code. To report `holds`, the normal run must finish cleanly and explore at least one state, the normal bounds must reach `Witness` (TLC violates `NotWitness`), and `Broken.cfg` must violate an invariant named in `Normal.cfg`. This rules out a pass that never reaches the relevant scenario or still holds when the guard is off. A normal-run violation returns its counterexample immediately; a deadlock or parser error is not a rule violation.

| Result | Recorder exit | `<slug>.guards.md` | Selected Status cell |
|---|---:|---|---|
| `holds` | 0 | `pass`, with rule, bounds, and date | `guarded <date>` |
| `VIOLATED` | 1 | `failed`, with rule, bounds, date, and counterexample trace | `guard failed <date>: <fix slug>` |
| `NOT CHECKED` | 2 | No write; diagnose the reason and retry | Unchanged |
| Refused | 3 | No write; correct the inputs, e.g. the wrong tracker or missing issue | Unchanged |

A conclusive rerun replaces only the selected issue's section and Status cell. The [recorder tests](../../plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs) replay captured TLC output to check per-issue model isolation, unchanged rows and sections, and no writes on refusal or unchecked results. The [live checker test](../../plugins/spec-workflow/review-tracker/test/tlc-live.sh) runs the recorder against real TLC for both a failure with a trace and a pass.

### Feed a failure back into a fix spec

Explain the counterexample in product terms and offer the fix slug (default `<slug>-ki-<n>`). On Go, route it through spec-flow to deep dive and then interview; the guard itself neither edits code nor starts the fix. A `guarded` entry is still open to a production report. If a reported trigger and signal match an entry, deep dive can mark it `hit <date>: <what was seen>`, then `fixing in <slug>` once the fix starts. An unmatched report starts a fresh trace. The fix is its own spec, plan, and build; `--light` can be offered for a small single-repo fix that does not touch Stakes, but the operator chooses. Only when the fix build closes `complete` does spec-flow mark the original entry `fixed by <slug> on <date>`.
