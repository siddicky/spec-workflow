---
type: planning contract
title: Specs, plans, pins, and checks
description: Explains how approved specs express observable acceptance criteria and how implementation plans map those criteria to tasks, dependencies, files, behavioral pins, and executable checks. Covers parsing, warnings, wave routing, and preview-based validation.
tags: [specification, planning, acceptance-criteria, testing, build-workflow]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T19:59:27.810Z
sources:
  - id: openwiki-source-db1a3dcf4a011d7372a37d95
    resource: repo://docs/plan-format.md
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-939c9b54d2b6526967de4edd
    resource: repo://plugins/spec-workflow/review-tracker/server/orchestration.mjs
  - id: openwiki-source-33c2a324a45c2423a3bfbf28
    resource: repo://plugins/spec-workflow/review-tracker/test/orchestration.mjs
  - id: openwiki-source-aa718eb330cd73cbfdc7afa5
    resource: repo://plugins/spec-workflow/review-tracker/test/vacuous-checks.mjs
  - id: openwiki-source-fce4728ddc5e02abc2e2e380
    resource: repo://plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs
  - id: openwiki-source-9cade3496b085f2b84ecf51f
    resource: repo://plugins/spec-workflow/skills/spec-interview/SKILL.md
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-22T19:59:27.810Z" }
---

# Specs, plans, pins, and checks

A spec records the user's intended outcome; a plan makes that intent actionable by linking each acceptance criterion (AC) to implementation work and a check. The contract is deliberately explicit: the build reads structured portions of the plan rather than inferring task boundaries or test intent from prose. The spec-interview and spec-ralplan skills create these artifacts, while the implementation tracker parses plans and enforces their routing and verification consequences. See [Spec lifecycle](../workflows/spec-lifecycle.md), [Build waves and gates](../workflows/build-waves-and-gates.md), and [Test strategy](../testing/test-strategy.md) for the broader workflow and testing context.

## Spec: decision and outcome contract

A spec lives as `.claude/specs/<slug>.md` (or in the workspace's `.claude/specs/` for a multi-repository change). It is written through `/spec-interview`; planning must not proceed from an unapproved draft. Its status line is `DRAFT — unapproved` until the user approves it, then records `APPROVED by user on <YYYY-MM-DD>`. The interview captures the goal, factual basis, locked decisions, assumptions, acceptance criteria, non-goals, open items, ambiguity score and challenge mode. Decisions should be grounded in repository facts where possible; preferences and unresolved product choices belong to the user, not to implementation guesses.

Each numbered `AC-n` states an externally observable outcome and should fail against current behavior, unless it explicitly explains why an executable behavior test is inapplicable (for example, an absence condition or pure refactor). This makes acceptance criteria useful to both implementation and verification, rather than merely restating design intent. The approval boundary is substantive: `/spec-ralplan` refuses a spec whose status is not approved.

## Plan: executable work contract

The companion `.plan.md` is authored by `/spec-ralplan` after research and review. Its `## Steps` section divides work into numbered tasks. Each step should be one independently judged acceptance decision, with `Depends on:` declaring prerequisite steps and `Files:` listing paths the step creates or edits. An explicit dependency is considered satisfied only once prerequisite work has merged. Tasks that declare an overlapping file are kept out of the same wave. Unknown dependency references or dependency cycles make plan creation refuse the plan. Missing dependency declarations or file paths are allowed but produce warnings and weaken the tracker's ability to route safely.

The `## AC trace table` has the contract `| AC | Delivering step | Verified by |`. Each criterion must map to its delivering step or steps and a backticked command that resolves on the user's login `PATH`. The first runnable command is used. One delivering step makes the AC check local to that task's lane, where it runs after iterations and again at merge; an AC delivered by multiple steps becomes a merge check, deferred until all delivering tasks have landed. The command must be capable of failing when the criterion is absent: suite-wide commands without a selector, trivial commands such as `true` or `echo`, existence-only checks, and already-passing greps are surfaced as weak checks.

A `[new]` check that names test files must be backed by the task's `Files:` declaration. Some test runners silently skip nonexistent files and return success; the plan preview warns when no step declares such a file, and the implementation runner can fail a vacuous check until the file exists. This prevents a command that looks targeted from passing without exercising the new test.

```mermaid
flowchart TD
    Spec["Approved spec with observable ACs"] --> Plan["Plan maps ACs to steps and checks"]
    Plan --> Parse["Tracker parses dependencies, files, checks, and pins"]
    Parse --> Route["Tasks route into waves"]
    Route --> Local["Single-step AC checks run in task lane"]
    Route --> Merge["Multi-step AC checks wait for merged work"]
    Local --> Gate["Wave gate checks required pins"]
    Merge --> Gate
```

The diagram shows how a criterion's mapping affects task-local verification, merge checks, and wave-gate coverage.

## Pins make required behavior explicit

`## Pins` records behaviors tests must cover, associated with an AC by identifiers such as `P-3.1` and `P-3.2`. A pin describes the expected behavior—not a test-first task—and the wave gate receives pins belonging to each AC as required coverage. For an AC that legitimately has no test, use a reasoned exception such as `AC-7: no test: refactor — pure rename, behavior unchanged`; supported kinds are `refactor`, `absence`, and `docs`.

Pins are parsed against the AC trace table. Malformed or duplicate identifiers, pins for absent ACs, ACs with tests but no pins or no-test rationale, and pins whose checks do not run tests can produce warnings. A plan without pins remains buildable, but loses this explicit gate coverage. The check should run the tests that assert the pin's behavior. Pins are not proof by themselves: they specify what the gate must look for in tests on the merged result.

Task size matters because an attester judges a task's complete diff as one decision. Independent behaviors should therefore be split into separate steps with their own AC checks and pins. Shared state code should have a single owning step, with consumers depending on it, and an integrated scenario can form a final step depending on the pieces. The tracker warns when one task carries more than eight pins, or at least five pins spanning at least three file areas; these are warnings, not automatic plan refusals.

## Optional scope and operational sections

`## Verification` contains repository-wide commands run at each merge. Their results are baselined before the first wave and evaluated by delta, so existing failures do not automatically become new task failures. `## Protected paths` lists globs such as golden fixtures that lanes may not change unless the responsible step names the path. `## Test paths` extends the built-in test-file matcher for repositories with unusual conventions.

For multi-repository work, `## Repos` lists workspace aliases. Each step must declare exactly one `Repo: <alias>` and keeps paths relative to that repository; checks that cannot be localized to a single delivering repository need an `[alias]` tag. Cross-repository checks run at merge, where the workspace view is available. `## Test runner` is legacy: accepted but ignored, and warned about; omit it from new plans.

Before a build, inspect the plan using:

```sh
node plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs .claude/specs/<slug>.plan.md
```

The preview uses the implementation tracker's own parser and reports tasks, dependencies, wave-one candidates, checks, pins shown to the gate, unpinned ACs, warnings, protected paths, and structural problems. It is a read-only view, not a build. Resolve warnings and problems before review/build rather than treating parse success as evidence that every check is meaningful.

## Implementation and focused tests

The tracker owns plan interpretation: it parses numbered steps, AC trace rows, pins, test paths, verification commands, and protected paths into tasks, local checks, and merge checks. The orchestration layer handles split-size warnings. It does not launch build processes itself; assignments return ready-to-run commands for the skill-driven lane workflow. This boundary means plan syntax controls routing and declared coverage, while the lane runners and wave gate execute and judge the work.

Focused regression coverage is in `plugins/spec-workflow/review-tracker/test/vacuous-checks.mjs` and `test/test-vacuous-checks.sh` for missing named tests, `test/test-orchestration.sh` for task-split warnings, and the implementation tests such as `test/test-impl.sh` and `test/test-workspace.sh` for parsing/build routing and multi-repository behavior. These are more useful when changing the plan contract than broad review-tracker inventory tests.
