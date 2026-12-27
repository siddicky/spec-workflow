---
type: testing guide
title: Test Suite and Regression Map
description: Choose focused offline tests for the review tracker and Orca, and identify when a change needs a live check or runtime evidence.
tags: [testing, review-tracker, runtime-evidence, orca]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-27T08:11:18.580Z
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
  - id: openwiki-source-f98e87fcd53172231f4f988d
    resource: repo://plugins/spec-workflow/review-tracker/test/flagged-check-across-repos.test.mjs
  - id: openwiki-source-991416edd6ae75db0a75d0ea
    resource: repo://plugins/spec-workflow/review-tracker/test/helpers/realign.mjs
  - id: openwiki-source-177c77337ec5cad8401519d5
    resource: repo://plugins/spec-workflow/review-tracker/test/oracle-headings.test.mjs
  - id: openwiki-source-d3e3c6970b33166a97699cad
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs
  - id: openwiki-source-28be34796d2fd9a095b72d36
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-citation-verdict.test.mjs
  - id: openwiki-source-e08c4e0ab178189ce06000b3
    resource: repo://plugins/spec-workflow/review-tracker/test/run-all.sh
  - id: openwiki-source-7ce183d918bc2d44b1682662
    resource: repo://plugins/spec-workflow/review-tracker/test/schema-and-protocol.test.mjs
  - id: openwiki-source-3f8694856b08db2a6cc0ae11
    resource: repo://plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs
generated: { by: "openwiki/0.11.0", at: "2026-12-27T08:11:18.580Z" }
---

# Test Suite and Regression Map

Start with the boundary that changed. Routing, merging, gating, and refusals belong in tracker code and deterministic runners, not just in skill instructions. See [Tracker Runtime](../architecture/tracker-runtime.md).

## Run a focused test

From the repository root, use Node 22 or later and name the affected file:

```sh
node --test plugins/spec-workflow/review-tracker/test/workspace.test.mjs
zsh plugins/spec-workflow/review-tracker/test/run-all.sh workspace.test.mjs
```

The [wrapper](../../plugins/spec-workflow/review-tracker/test/run-all.sh) accepts explicit paths or filenames relative to its test directory. It defaults `SPEC_ROUTING` to `off`, unsets `TYPESAFE_API_KEY`, and uses `RT_TEST_CONCURRENCY` (default `8`). With no file arguments it runs every tracker `*.test.mjs` file. It does not support `RT_ONLY` shards or `--regression`, `--heavy`, and `--live` tiers.

**Subagents and Claude lanes must run only the named files their change touches.** The [PreToolUse hook](../../plugins/spec-workflow/review-tracker/companions/_shared/no-test-run.mjs) rejects broad or ambiguous selections, including bare suite runs, directories, globs, missing paths, and overly long file lists. Leave full-suite runs to the operator outside those lanes. When filtering by test name, verify that the intended case actually ran. See [Development](../../docs/development.md#running-the-tests).

## Pick the subsystem

| If you changed… | Start here |
|---|---|
| Plan parsing, `Builds on:`, or workspace discovery | [Plan parser](../../plugins/spec-workflow/review-tracker/test/plan-parser.test.mjs) for parsing and grounding; [workspace](../../plugins/spec-workflow/review-tracker/test/workspace.test.mjs) for aliases, discovery, and locks. |
| MCP schemas, startup, or release metadata | [Schema and protocol](../../plugins/spec-workflow/review-tracker/test/schema-and-protocol.test.mjs) compiles schemas and spawns the server directly for `initialize`, tool discovery, and `list_runs`. Its release assertion compares the Claude manifest and marketplace versions; the stdio test checks that `server_version` is nonempty, not that it equals source `SERVER_VERSION`. Neither installs a plugin. |
| Review, consensus, or gate decisions | [Review lifecycle](../../plugins/spec-workflow/review-tracker/test/review-lifecycle.test.mjs) covers review creation, structured results, adjudication, and gate decisions. It is not the old PR-stage stdio contract. |
| Recipe approval, preflight, or creation refusals | [Environment](../../plugins/spec-workflow/review-tracker/test/environment.test.mjs) for recipes and approval; [deployments and preflight](../../plugins/spec-workflow/review-tracker/test/deployments-and-preflight.test.mjs) for fake-Docker readiness; [build creation](../../plugins/spec-workflow/review-tracker/test/build-creation.test.mjs) for missing approval, preflight, runtime coverage, and retired property-pin refusals. |
| Lane, merge, gate, or close | [Single-repo build loop](../../plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs) takes one task through close and checks the report for `## Proof` and `AC-1`. [Workspace build loop](../../plugins/spec-workflow/review-tracker/test/build-loop-workspace-e2e.test.mjs) runs two lane commands concurrently for distinct repos, then records, attests, merges, and closes. |
| Container failures, plan holds, or worktree governance | Use the build-loop fixture for [container failure](../../plugins/spec-workflow/review-tracker/test/build-loop-container-fail-e2e.test.mjs) (green host checks cannot mask a failed container check), [plan adherence](../../plugins/spec-workflow/review-tracker/test/build-loop-plan-adherence-e2e.test.mjs) (hold and manual resolution), or [governance](../../plugins/spec-workflow/review-tracker/test/build-loop-governance-e2e.test.mjs) (shared-file conflicts and lane reset). |
| Test execution credit or lane test restrictions | [Check delta](../../plugins/spec-workflow/review-tracker/test/check-delta.test.mjs) for zero-test and failure output; [test-selection hook](../../plugins/spec-workflow/review-tracker/test/no-test-run-hook.test.mjs) for command restrictions. |
| Property guards | [Spec guard](../../plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs) checks that missing `Property.md` exits `2` with `NOT CHECKED` without invoking Java, and covers guard recording, maintenance, and deterministic helpers. |

For successful `rules: 2` fixtures, reuse the [realign helper](../../plugins/spec-workflow/review-tracker/test/helpers/realign.mjs). It prepares a recipe and requires `ready: true` before creation, even with empty environment rows. For a creation refusal, call `create_impl_run` directly so the helper does not stop at preflight. The helper remains, but the old `realign-e2e.test.mjs` walkthrough is not in the current suite.

## Focused regression families

### Plan citations

Start with [verdicts](../../plugins/spec-workflow/review-tracker/test/plan-citation-verdict.test.mjs) for `attest` and `record_result`: a plan-review finding without a live pin can take `FIXED`, `PARTIAL`, or `NOT-FIXED` from a plan citation. The fixtures check rejection of stale answers and whether the gate still credits a `FIXED` after a revision. An unrelated edit can preserve credit; changing or removing the cited line can reopen the finding. This is plan-review evidence, not build runtime proof. See [Plan Review](../workflows/plan-review.md).

Use [adoption](../../plugins/spec-workflow/review-tracker/test/plan-citation-adoption.test.mjs) for `ADOPTED` from a plan line when every report on the finding is marked `coverage`, and [prompts](../../plugins/spec-workflow/review-tracker/test/plan-citation-prompt.test.mjs) for what the attest prompt and `next_action` ask for. The old skill-text mutation fixtures are absent, but [citation docs](../../plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs) checks current wording in the skill, tracker README, and tool description. There is no standalone release test; citation docs also checks version agreement across plugin manifests, marketplace metadata, the direct `list_runs` result, and release notes. That is not a stdio-to-source version comparison or an installed-plugin check.

### Reference oracle parsing

Use [oracle headings](../../plugins/spec-workflow/review-tracker/test/oracle-headings.test.mjs) when changing section detection: preview reports one problem quoting all duplicate headings, and `create_impl_run` refuses the same plans. This includes case variants, suffixes, and underlined headings; headings inside comments or fences do not count. Use [unread declarations](../../plugins/spec-workflow/review-tracker/test/oracle-unread-lines.test.mjs) for declarations missed by the section reader, as distinct from comments, fences, and table rows. The [prefix](../../plugins/spec-workflow/review-tracker/test/oracle-unread-repro-template-prefix.test.mjs) and [tag](../../plugins/spec-workflow/review-tracker/test/oracle-unread-repro-template-tags.test.mjs) fixtures isolate template-markup cases.

### Repo-aware test edits

Use [flagged checks across repos](../../plugins/spec-workflow/review-tracker/test/flagged-check-across-repos.test.mjs) when changing how a pending test-edit flag holds an acceptance criterion or refuses `complete`. Match the file the check reaches, not just its relative name or the task's repo. A repo tag, `$SPEC_RALPH_WS`, or a `../` path can reach a flagged file in another repo; a check of an unflagged file at the same relative path does not inherit the hold. Narrow fixtures cover [directory options](../../plugins/spec-workflow/review-tracker/test/flagged-directory-option.test.mjs), [quoted expansions](../../plugins/spec-workflow/review-tracker/test/flagged-quoted-expansion.test.mjs), and [paths through the workspace root's parent](../../plugins/spec-workflow/review-tracker/test/flagged-workspace-parent-option.test.mjs).

## What a pass proves

- **Offline fixture:** A direct handler call tests a tracker decision; a stdio subprocess tests its wire contract. Build-loop fixtures run real Git and lane/merge paths with scripted worker output and fake Docker. They exercise evidence handling, not a running service or a model's judgment.
- **Live check:** Use the actual checker or service when changing its integration. Follow [Property Guards](../workflows/property-guards.md) for live TLC and [Approved Environments](../architecture/approved-environments.md) for actual deployment. The wrapper has no live tier.
- **Runtime evidence:** When the workflow requires proof, collect the check receipt from the deployment for the intended run and target. A green local suite or a simulated fixture receipt is not proof for that build. See [Build Evidence](../workflows/build-evidence.md) and the [Quickstart](../quickstart.md).

Orca runs separately: `node --test orca-plugin/test/*.test.mjs`. The disk fixtures check held-review resume commands and residue, latest workspace build selection from `state.json`, and no next command for a finished build. Worker tests use a mock host, not an installed [Orca panel](../integrations/orca-panel.md).
