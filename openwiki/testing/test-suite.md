---
type: testing guide
title: Testing the Harness
description: Select focused local tests for the review tracker and distinguish offline fixture coverage from live checks and runtime evidence.
tags: [testing, review-tracker, runtime-evidence, orca]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-25T08:11:52.194Z
sources:
  - id: openwiki-source-70991026f1538e8215a8789e
    resource: repo://docs/development.md
  - id: openwiki-source-385e8348f9dc91e4d21d43b4
    resource: repo://orca-plugin/README.md
  - id: openwiki-source-6912e61a0496e3a23edeb34d
    resource: repo://orca-plugin/test/read-state.test.mjs
  - id: openwiki-source-f8f7485c982d16fb1dbda63a
    resource: repo://orca-plugin/test/worker.test.mjs
  - id: openwiki-source-071ad884985c7e6e13f90804
    resource: repo://plugins/spec-workflow/review-tracker/companions/_shared/no-test-run.mjs
  - id: openwiki-source-87c45e0d18792bb4bb407bc3
    resource: repo://plugins/spec-workflow/review-tracker/test/build-creation.test.mjs
  - id: openwiki-source-0ec6fb6a20489c7fc507e9a7
    resource: repo://plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs
  - id: openwiki-source-2bd168582eef22316ad984fb
    resource: repo://plugins/spec-workflow/review-tracker/test/build-loop-workspace-e2e.test.mjs
  - id: openwiki-source-991416edd6ae75db0a75d0ea
    resource: repo://plugins/spec-workflow/review-tracker/test/helpers/realign.mjs
  - id: openwiki-source-e08c4e0ab178189ce06000b3
    resource: repo://plugins/spec-workflow/review-tracker/test/run-all.sh
  - id: openwiki-source-7ce183d918bc2d44b1682662
    resource: repo://plugins/spec-workflow/review-tracker/test/schema-and-protocol.test.mjs
  - id: openwiki-source-3f8694856b08db2a6cc0ae11
    resource: repo://plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs
generated: { by: "openwiki/0.11.0", at: "2026-12-25T08:11:52.194Z" }
---

# Testing the Harness

Start with the boundary that changed. Routing, merging, gating, and refusals belong in the tracker and deterministic runners, not just in skill instructions. See [Tracker Runtime](../architecture/tracker-runtime.md).

## Run a focused test

From the repository root, use Node 22 or later and name the affected file:

```sh
node --test plugins/spec-workflow/review-tracker/test/workspace.test.mjs
zsh plugins/spec-workflow/review-tracker/test/run-all.sh workspace.test.mjs
```

The [wrapper](../../plugins/spec-workflow/review-tracker/test/run-all.sh) accepts explicit paths or names relative to its test directory. It defaults `SPEC_ROUTING` to `off`, unsets `TYPESAFE_API_KEY`, and runs Node with `RT_TEST_CONCURRENCY` (default `8`). With no file arguments it runs every tracker `*.test.mjs` file. The old `RT_ONLY` shards and `--regression`, `--heavy`, and `--live` tiers are not supported by this wrapper.

**Subagents and Claude lanes must run only the named files their change touches.** The [PreToolUse hook](../../plugins/spec-workflow/review-tracker/companions/_shared/no-test-run.mjs) rejects broad or ambiguous selections, including bare suite runs, directories, globs, missing paths, and overly long file lists. Leave full-suite runs to the operator outside those lanes. See [Development](../../docs/development.md#running-the-tests). When filtering by test name, check that the intended case actually ran rather than relying on exit status alone.

## Pick the subsystem

| If you changed… | Start here |
|---|---|
| Plan parsing, `Builds on:`, or workspace discovery | [`plan-parser.test.mjs`](../../plugins/spec-workflow/review-tracker/test/plan-parser.test.mjs) for parsing and grounding; [`workspace.test.mjs`](../../plugins/spec-workflow/review-tracker/test/workspace.test.mjs) for aliases, discovery, and locks. |
| Schemas, MCP startup, or release metadata | [`schema-and-protocol.test.mjs`](../../plugins/spec-workflow/review-tracker/test/schema-and-protocol.test.mjs) compiles MCP schemas and spawns the server directly for `initialize`, tool discovery, and `list_runs`. Its release assertion compares the Claude manifest and marketplace versions; it neither installs a plugin nor compares the returned `server_version` with source `SERVER_VERSION`. |
| Review, consensus, or gate decisions | [`review-lifecycle.test.mjs`](../../plugins/spec-workflow/review-tracker/test/review-lifecycle.test.mjs) for review creation, structured results, adjudication, and gate decisions. This is not the old PR-stage stdio contract. |
| Recipe approval, preflight, or creation refusals | [`environment.test.mjs`](../../plugins/spec-workflow/review-tracker/test/environment.test.mjs) for recipes and approval; [`deployments-and-preflight.test.mjs`](../../plugins/spec-workflow/review-tracker/test/deployments-and-preflight.test.mjs) for fake-Docker deployment and readiness; [`build-creation.test.mjs`](../../plugins/spec-workflow/review-tracker/test/build-creation.test.mjs) for direct creation refusals, including missing approval, preflight, runtime coverage, and retired property pins. |
| Lane, merge, gate, or close | [`build-loop-e2e.test.mjs`](../../plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs) takes one single-repo task through close and checks the report for `## Proof` and `AC-1`. [`build-loop-workspace-e2e.test.mjs`](../../plugins/spec-workflow/review-tracker/test/build-loop-workspace-e2e.test.mjs) runs two lane commands concurrently for distinct repos, then records, attests, merges and closes. |
| Container failures, plan holds, or worktree governance | Use the corresponding build-loop fixture: [container failure](../../plugins/spec-workflow/review-tracker/test/build-loop-container-fail-e2e.test.mjs) for green host checks that cannot mask a failed container check, [plan adherence](../../plugins/spec-workflow/review-tracker/test/build-loop-plan-adherence-e2e.test.mjs) for a hold and manual resolution, or [governance](../../plugins/spec-workflow/review-tracker/test/build-loop-governance-e2e.test.mjs) for shared-file conflicts and lane reset. |
| Test execution credit or lane test restrictions | [`check-delta.test.mjs`](../../plugins/spec-workflow/review-tracker/test/check-delta.test.mjs) for zero-test and failure output; [`no-test-run-hook.test.mjs`](../../plugins/spec-workflow/review-tracker/test/no-test-run-hook.test.mjs) for the command-selection hook. |
| Property guards | [`spec-guard.test.mjs`](../../plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs) checks that missing `Property.md` exits `2` with `NOT CHECKED` without invoking Java. It also covers guard recording, maintenance, and deterministic helpers. |

For successful `rules: 2` fixtures, reuse [the `realign` helper](../../plugins/spec-workflow/review-tracker/test/helpers/realign.mjs). It prepares a recipe and requires `ready: true` before creation; empty environment rows don't turn a refusal into a pass. For a creation refusal, call `create_impl_run` directly so the helper doesn't stop the test at preflight. The helper survives; the old P-25 `realign-e2e.test.mjs` walkthrough does not. The standalone release test, PR-stage shell contract, and skill-text mutation fixtures also aren't in the current test tree. Don't infer their old assertions from a green subsystem run.

## What a pass proves

- **Offline fixture:** A direct handler call tests a tracker decision; a stdio subprocess tests its wire contract. The build-loop fixtures go further by running real Git and lane/merge paths, but substitute scripted worker output and fake Docker. They exercise evidence handling, not a running service or a model's judgment.
- **Live check:** Use the actual checker or service when changing its integration. Follow [Property Guards](../workflows/property-guards.md) for live TLC and [Approved Environments](../architecture/approved-environments.md) for actual deployment. There is no live tier in the wrapper.
- **Runtime evidence:** When the workflow requires proof, use the deployment for the intended run and target and collect the check receipt there. A local green suite or a simulated fixture receipt is not proof for that build. See [Tracker Runtime](../architecture/tracker-runtime.md) and the [Quickstart](../quickstart.md).

Orca is separate: `node --test orca-plugin/test/*.test.mjs` runs the plugin fixtures, not an installed [Orca panel](../integrations/orca-panel.md).
