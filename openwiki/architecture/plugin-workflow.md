---
type: architecture overview
title: Plugin workflow architecture
description: Explains how the spec-workflow Claude Code plugin composes five stage skills with bundled MCP services, which artifacts cross stage boundaries, and how model judgment is separated from deterministic tracker enforcement.
tags: [claude-code, plugins, workflow, skills, orchestration]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T19:59:27.810Z
sources:
  - id: openwiki-source-85272c0d19b17d10c89f17c1
    resource: repo://plugins/spec-workflow/.mcp.json
  - id: openwiki-source-98d71025b77487724cd7b4f3
    resource: repo://plugins/spec-workflow/README.md
  - id: openwiki-source-408ad654b07714433fba8689
    resource: repo://plugins/spec-workflow/review-tracker/test/test-dispatch.sh
  - id: openwiki-source-bd28943f63536f1f6ffc42cf
    resource: repo://plugins/spec-workflow/review-tracker/test/test-gate-model.sh
  - id: openwiki-source-85295bb28acca81888cb0d8b
    resource: repo://plugins/spec-workflow/review-tracker/test/test-impl-seq.sh
  - id: openwiki-source-df7b97b136c15cac19495f8a
    resource: repo://plugins/spec-workflow/review-tracker/test/test-repro-handoff.sh
  - id: openwiki-source-b5f83ba70233039595df23ed
    resource: repo://plugins/spec-workflow/review-tracker/test/test-test-edit-fallback.sh
  - id: openwiki-source-341c7bfdec72563f8474c96d
    resource: repo://plugins/spec-workflow/review-tracker/test/test-workspace.sh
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

# Plugin workflow architecture

The `spec-workflow` Claude Code plugin is a skill-driven pipeline, not a single autonomous agent. Five skills divide investigation, specification, planning, implementation, and lifecycle coordination. The bundled `review-tracker` MCP server owns durable review/build state and enforces mechanical invariants; model calls provide analysis and judgments at explicitly defined points. `/spec-flow` sequences the skills and exposes stage boundaries to the operator, while `/spec-deep-dive` is an optional investigation stage for unexplained failures.

## Composition and entrypoints

The plugin manifest names the plugin `spec-workflow`; its `.mcp.json` launches two services through `${CLAUDE_PLUGIN_ROOT}/review-tracker/bin/review-tracker.sh`: `review-tracker` for workflow tracking and `orbstack` for local deployment evidence. Claude Code discovers the skills under `plugins/spec-workflow/skills`; the principal commands are `/spec-interview`, `/spec-ralplan`, `/spec-ralph`, `/spec-flow`, and `/spec-deep-dive`.

| Skill | Architectural responsibility | Primary artifact/output |
|---|---|---|
| `spec-deep-dive` | Optional evidence-led diagnosis, using read-only investigation lanes; hands a trace into the interview | `.claude/specs/<slug>.trace.md` |
| `spec-interview` | Turn an idea into a decision-complete, user-approved scope and observable acceptance criteria | `.claude/specs/<slug>.md` |
| `spec-ralplan` | Convert an approved spec into a dependency/file-aware plan and conduct model review before user approval | `.claude/specs/<slug>.plan.md`, `review-run/`, known-issues file |
| `spec-ralph` | Execute an approved plan through persisted tasks, isolated worktree lanes, merges, checks, and gates | local integration branch and `.spec-ralph/report.md` |
| `spec-flow` | Resolve current lifecycle state from artifacts, brief/checkpoint each stage, invoke the next skill, and carry residue | No stage artifact of its own; reads and coordinates the others |

The direct stage commands are available, but the intended safe orchestration path is `/spec-flow`: it reads artifact status rather than trusting conversation history, preflights conditions, explains cost and open items, and obtains an explicit go-ahead before paid stages. A stage's own approval remains separate: approval of a spec or plan does not authorize the next paid operation. Nothing in the documented build flow pushes changes or opens a pull request; the result is a local branch for operator review.

## Lifecycle and handoffs

```mermaid
flowchart TD
    Problem["Unexplained problem or production report"] --> Deep["spec-deep-dive"]
    Deep --> Trace["trace.md evidence and unknowns"]
    Trace --> Interview["spec-interview with trace"]
    Idea["Idea"] --> Interview
    Interview --> Spec["spec.md draft and user approval"]
    Spec --> Plan["spec-ralplan"]
    Plan --> PlanDoc["plan.md plus review and known issues"]
    PlanDoc --> Build["spec-ralph"]
    Build --> Result["local integration branch and report"]
    Result -->|"production issue matches known issue"| Deep
    Flow["spec-flow: resolve, brief, checkpoint, invoke"] -.-> Interview
    Flow -.-> Plan
    Flow -.-> Build
```
*The lifecycle shows the optional diagnosis path, artifact handoffs, and spec-flow's coordinating role.*

Artifacts are the boundary contract, and normally live beneath `.claude/specs/` in the project root (or the workspace root for multi-repository work). The interview emits numbered acceptance criteria and records assumptions, open items, and stakes. The plan adds `Depends on:` and `Files:` per step, an AC-to-check trace, and `## Pins` describing behaviors gate reviewers require tests to cover. A plan can name `## Repos` for workspace builds; each step still belongs to one repository. The build produces run state and a report alongside a local integration branch (one branch per repo in a workspace).

At each handoff, `/spec-flow` derives the next stage from files and tracker state. It carries unresolved interview questions into planning, plan findings/warnings and known issues into build review, and build residue (such as plan defects or remaining checks) back to planning. The plan is hash-locked during a build; known issues therefore live in a separate file. A production report matching an open known-issue trigger re-enters diagnosis and can become a focused fix spec.

## Stage boundaries and state ownership

`spec-flow` owns sequencing and operator communication, not the stage work. Its brief identifies the artifact/status, inherited residue, exact next invocation, repository scope, lane roster/cost, and blockers. It asks for a go-ahead at the boundary. Interview approval changes a spec from DRAFT to user-approved; plan review also ends with explicit plan approval. `/spec-ralplan` and `/spec-ralph` make paid model calls, and build executors have a full shell in their worktrees, so approval is not implicit in invoking `/spec-flow`.

The tracker is the source of truth for run progress. Review state is persisted under `review-run/`; implementation state is recorded in tracker files (including `tracker.json` and reports), with a workspace index for multi-repo builds. On resume, skills read tracker status and next-action information rather than reconstructing state from memory. Spec-flow likewise checks artifacts and tracker state after each stage. It does not make review or implementation decisions on behalf of the stage skill.

For plan reviews, tracker tools provide run creation, assignments, result recording, ledger reconciliation, gate state, and next-action steps. Skills draft plans and lane prompts and interpret findings, while tracker state controls the review cycle and refuses invalid transitions. For implementation, tracker routing chooses tasks by plan order, dependencies, shared files, and lane limits without a model call. The skill launches the assigned workers, records outcomes, resolves judgments and gate findings, and advances according to tracker-returned state.

## Model judgment versus deterministic enforcement

Models are used where interpretation matters: interviewing for user decisions, investigating hypotheses, drafting and reviewing plans, executing implementation tasks, and attesting/reviewing behavior. The exact roster is configurable for plan review and gates; selected model calls incur cost. The workflow's skill instructions specify prompts, outputs, and when a human checkpoint is mandatory.

The tracker and harness enforce facts that should not be negotiable by a lane. Representative deterministic controls include:

- Rule-based task routing and dependency/wave constraints rather than model-selected scheduling.
- Baselines and check execution, comparing new failures against the baseline; checks that pass vacuously because named new test files are missing are not accepted.
- Diff inspection for changed tests and check scripts, protected-path controls, and deterministic fallback heuristics for weakened/disabled test edits when TypeSafe is unavailable.
- Verification of reviewer-attached reproduction tests before they become required checks, and subsequent enforcement that kept reproductions pass.
- Persisted run state, legal transition checks, gate/close prerequisites, and workspace repository claims.

These controls complement rather than replace model review: a passing check proves only what the check actually asserts, and reviewers assess behavior and uncovered defects. Some checks are intentionally heuristic; test-edit flags are passed to an attester rather than automatically treated as a failed iteration. The tracker does not autonomously run paid analysis just because a run is created; skills launch companion CLIs, with optional unattended dispatch explicitly authorized at build start.

## Configuration, operation, and failure boundaries

Install the plugin through Claude Code's marketplace/plugin commands and start a new Claude Code session after installation or upgrade so the bundled MCP server and skill content are current. The plugin requires Node 22 or newer for the workflow beyond interview; the default lane setup also requires signed-in Claude and Codex CLIs. Optional providers, TypeSafe test-edit review, and browser QA have additional requirements. The tracker state directory is configurable through `XDG_STATE_HOME`/`REVIEW_TRACKER_STATE_DIR` as described in the project documentation.

Stages validate prerequisites and stop rather than silently substituting: an unapproved spec or plan, dirty repository, unavailable required runner, stale tracker server, workspace conflict, or unresolved operational hold can block progress. The skill and tracker versions must agree: current stage skills perform a server-version preflight because older servers may ignore unknown parameters. Review and build runs can be resumed from persistent artifacts; a stale or missing server generally requires restarting Claude Code after updating the plugin. Multi-repo builds use a workspace marker, one integration branch per participating repository, and tracker-held repo claims that prevent competing builds.

## Focused tests and further reading

The plugin README identifies `review-tracker/test/run-all.sh` as the suite entrypoint. Focused tests cover generated implementation sequences and invariants (`test-impl-seq.sh`, `test-impl.sh`), plan-review gate behavior (`test-gate-model.sh`), multi-repo wiring (`test-workspace.sh`), fallback test-edit checking (`test-test-edit-fallback.sh`), reproduction handoff (`test-repro-handoff.sh`), and dispatcher behavior (`test-dispatch.sh`). These tests exercise tracker/harness guarantees; the documented offline coverage should not be mistaken for proof that every paid provider workflow has been run live.

Related: [Review tracker architecture](review-tracker.md), [Spec lifecycle](../workflows/spec-lifecycle.md), and [Orca panel integration](../integrations/orca-panel.md).
