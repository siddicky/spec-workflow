---
type: testing guide
title: Testing the Workflow
description: Choose focused regressions, end-to-end fixtures, and release checks for tracker proof and orchestration changes. Distinguish offline coverage from live validation and build runtime evidence.
tags: [testing, review-tracker, runtime-evidence, orca]
verified:
  - by: openwiki/0.11.0
    at: 2027-01-02T08:11:11.057Z
sources:
  - id: openwiki-source-a3e38a5703bef1df7ae5be37
    resource: repo://.claude/specs/harness-realign.plan.md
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
  - id: openwiki-source-18c3333f3780edce71e433fb
    resource: repo://plugins/spec-workflow/review-tracker/test/build-effect-surface.test.mjs
  - id: openwiki-source-0ec6fb6a20489c7fc507e9a7
    resource: repo://plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs
  - id: openwiki-source-2bd168582eef22316ad984fb
    resource: repo://plugins/spec-workflow/review-tracker/test/build-loop-workspace-e2e.test.mjs
  - id: openwiki-source-3f85778d8785ca169d711edc
    resource: repo://plugins/spec-workflow/review-tracker/test/earlier-test-flags.test.mjs
  - id: openwiki-source-5dc6835fe869e375f8d32d46
    resource: repo://plugins/spec-workflow/review-tracker/test/edge-fakes-and-health.test.mjs
  - id: openwiki-source-8f6e7798da6ed4bf34155272
    resource: repo://plugins/spec-workflow/review-tracker/test/extend-existing-test.test.mjs
  - id: openwiki-source-88df4105f91f5cce4b71f3c2
    resource: repo://plugins/spec-workflow/review-tracker/test/failure-table-declaration-boundary.test.mjs
  - id: openwiki-source-f98e87fcd53172231f4f988d
    resource: repo://plugins/spec-workflow/review-tracker/test/flagged-check-across-repos.test.mjs
  - id: openwiki-source-991416edd6ae75db0a75d0ea
    resource: repo://plugins/spec-workflow/review-tracker/test/helpers/realign.mjs
  - id: openwiki-source-d204977dd60d1b5c29cfce1d
    resource: repo://plugins/spec-workflow/review-tracker/test/lifecycle-build.test.mjs
  - id: openwiki-source-c07489deab72229ed35a86c0
    resource: repo://plugins/spec-workflow/review-tracker/test/lifecycle-records.test.mjs
  - id: openwiki-source-7bafb958c706b86ddfdb6af4
    resource: repo://plugins/spec-workflow/review-tracker/test/migration-check.test.mjs
  - id: openwiki-source-2e1446f1b24cda19f9865760
    resource: repo://plugins/spec-workflow/review-tracker/test/named-test-catches-change.test.mjs
  - id: openwiki-source-177c77337ec5cad8401519d5
    resource: repo://plugins/spec-workflow/review-tracker/test/oracle-headings.test.mjs
  - id: openwiki-source-d3e3c6970b33166a97699cad
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs
  - id: openwiki-source-28be34796d2fd9a095b72d36
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-citation-verdict.test.mjs
  - id: openwiki-source-25ebbe1390460f9b35535671
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs
  - id: openwiki-source-bbe821fa652c790cde0e6813
    resource: repo://plugins/spec-workflow/review-tracker/test/remote-restoration-last-reading.test.mjs
  - id: openwiki-source-792cfdc621546173c3780ed0
    resource: repo://plugins/spec-workflow/review-tracker/test/replay-verdict.test.mjs
  - id: openwiki-source-fa6ee2cf5a5515717771fed5
    resource: repo://plugins/spec-workflow/review-tracker/test/routing-and-models.test.mjs
  - id: openwiki-source-e08c4e0ab178189ce06000b3
    resource: repo://plugins/spec-workflow/review-tracker/test/run-all.sh
  - id: openwiki-source-7ce183d918bc2d44b1682662
    resource: repo://plugins/spec-workflow/review-tracker/test/schema-and-protocol.test.mjs
  - id: openwiki-source-d19fb44d91b4d5e68d723d3f
    resource: repo://plugins/spec-workflow/review-tracker/test/ship-record.test.mjs
  - id: openwiki-source-3f8694856b08db2a6cc0ae11
    resource: repo://plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs
  - id: openwiki-source-c31adb2927d246b40e3f66c9
    resource: repo://plugins/spec-workflow/review-tracker/test/structured-receipt-credit.test.mjs
  - id: openwiki-source-13c816411ae9138056ffd936
    resource: repo://plugins/spec-workflow/review-tracker/test/temporary-tests.test.mjs
  - id: openwiki-source-df24feaf96b347ca60b29b5a
    resource: repo://plugins/spec-workflow/review-tracker/test/twin-isolation.test.mjs
  - id: openwiki-source-b29ac30d3daef3475fa078cf
    resource: repo://plugins/spec-workflow/review-tracker/test/workspace.test.mjs
generated: { by: "openwiki/0.11.0", at: "2027-01-02T08:11:11.057Z" }
---

# Testing the Workflow

Start with the invariant that changed. Routing, merging, gating, and refusals belong in tracker code and deterministic runners, not just in skill instructions. See [Tracker Runtime](../architecture/tracker-runtime.md).

## Run a focused test

From the repository root, use Node 22 or later and name the affected file:

```sh
node --test plugins/spec-workflow/review-tracker/test/workspace.test.mjs
zsh plugins/spec-workflow/review-tracker/test/run-all.sh workspace.test.mjs
```

The [wrapper](../../plugins/spec-workflow/review-tracker/test/run-all.sh) accepts explicit paths or filenames relative to its test directory. It defaults `SPEC_ROUTING` to `off`, unsets `TYPESAFE_API_KEY`, and uses `RT_TEST_CONCURRENCY` (default `8`). With no file arguments it runs every tracker `*.test.mjs` file. There are no `RT_ONLY` shards or `--regression`, `--heavy`, or `--live` tiers.

**Subagents and Claude lanes must run only the named files their change touches.** The [PreToolUse hook](../../plugins/spec-workflow/review-tracker/companions/_shared/no-test-run.mjs) rejects broad or ambiguous selections, including bare suite runs, directories, globs, missing paths, and overly long file lists. Leave full-suite runs to the operator outside those lanes. When filtering by test name, verify that the intended case actually ran. See [Development](../../docs/development.md#running-the-tests).

## Pick the boundary

| If you changed… | Start here |
|---|---|
| Plan parsing, `Builds on:`, or workspace discovery | [Plan parser](../../plugins/spec-workflow/review-tracker/test/plan-parser.test.mjs) for parsing and grounding; [workspace](../../plugins/spec-workflow/review-tracker/test/workspace.test.mjs) for aliases, discovery, and locks. |
| Routing policy or model selection | [Routing and models](../../plugins/spec-workflow/review-tracker/test/routing-and-models.test.mjs) exercises the router offline; use the workspace build loop below for routing and running lanes across repositories. See [Build Waves](../workflows/build-waves.md). |
| Review, consensus, or gate decisions | [Review lifecycle](../../plugins/spec-workflow/review-tracker/test/review-lifecycle.test.mjs) covers review creation, structured results, adjudication, and gate decisions. It is not the old PR-stage stdio contract. |
| Recipe approval, preflight, or creation refusals | [Environment](../../plugins/spec-workflow/review-tracker/test/environment.test.mjs) for recipes and approval; [deployments and preflight](../../plugins/spec-workflow/review-tracker/test/deployments-and-preflight.test.mjs) for fake-Docker readiness; [build creation](../../plugins/spec-workflow/review-tracker/test/build-creation.test.mjs) for missing approval, preflight, runtime coverage, and retired property-pin refusals. |
| Lane, merge, gate, or close | [Single-repo build loop](../../plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs) takes one task through close and checks the report for `## Proof` and `AC-1`. [Workspace build loop](../../plugins/spec-workflow/review-tracker/test/build-loop-workspace-e2e.test.mjs) runs two lane commands concurrently for distinct repos, then records, attests, merges, and closes. |
| Container failures, plan holds, or worktree governance | Use the build-loop fixture for [container failure](../../plugins/spec-workflow/review-tracker/test/build-loop-container-fail-e2e.test.mjs) (green host checks cannot mask a failed container check), [plan adherence](../../plugins/spec-workflow/review-tracker/test/build-loop-plan-adherence-e2e.test.mjs) (hold and manual resolution), or [governance](../../plugins/spec-workflow/review-tracker/test/build-loop-governance-e2e.test.mjs) (shared-file conflicts and lane reset). |
| Test execution credit or lane test restrictions | [Check delta](../../plugins/spec-workflow/review-tracker/test/check-delta.test.mjs) for zero-test and failure output; [test-selection hook](../../plugins/spec-workflow/review-tracker/test/no-test-run-hook.test.mjs) for command restrictions. |

For successful `rules: 2` fixtures, reuse the [realign helper](../../plugins/spec-workflow/review-tracker/test/helpers/realign.mjs). `makeRepo` installs and approves a recipe by default; `createNewRulesBuild` runs fake-Docker preflight and requires `ready: true` before creation, even with empty environment rows. For a creation refusal, call `create_impl_run` directly so the helper does not stop at preflight. Use the build-loop fixtures for end-to-end coverage; the old `realign-e2e.test.mjs` walkthrough is not in the current suite.

## Effects, reachability, and test changes

| If you changed… | Start here |
|---|---|
| Effect detection or declarations | [Effect surface](../../plugins/spec-workflow/review-tracker/test/effect-surface.test.mjs) checks changed-line imports and calls, dependency and lockfile changes, and non-effects. [Effects prose](../../plugins/spec-workflow/review-tracker/test/f031-effects-prose.test.mjs) checks that values without a word stay step prose and warn. |
| Effect enforcement or reporting | [Build effect surface](../../plugins/spec-workflow/review-tracker/test/build-effect-surface.test.mjs) follows declarations into lane recording, dependency approval, `FLAG E-n` attestation, prompts, and reports. It distinguishes an observed step from a declared step whose scan cannot run, checks repo-specific results for identical paths, and checks the PR scan on a diverged base. |
| Test reachability | [Reachability](../../plugins/spec-workflow/review-tracker/test/reachability.test.mjs) covers import forms, changed exports, conservative all-test results, and clause dependency sets. Use `node plugins/spec-workflow/review-tracker/bin/reachable-tests.mjs --repo .` to identify candidates, then run affected named files. |
| Extending an existing test | [Extend existing test](../../plugins/spec-workflow/review-tracker/test/extend-existing-test.test.mjs#L127-L260) covers the opt-in, eligibility of a base test file, and credit only for a new or changed test; a check for new behavior that already passes on the base remains a plan defect. |
| Launcher scope and selectors | [Multi-runner hook](../../plugins/spec-workflow/review-tracker/test/no-test-run-multi-runner.test.mjs) covers Vitest, Jest, pytest, PHPUnit, and Pest, including bare runs behind launchers, named files, selectors, and small repos. The [launcher boundary](../../plugins/spec-workflow/review-tracker/test/no-test-run-launcher-boundary.test.mjs) and [nested launcher boundary](../../plugins/spec-workflow/review-tracker/test/no-test-run-nested-launcher-boundary.test.mjs) fixtures check that counting stays inside the selected worktree and does not follow links out of a nested checkout. |
| Test doubles or cycle health | [Edge fakes and health](../../plugins/spec-workflow/review-tracker/test/edge-fakes-and-health.test.mjs) checks that guidance asks for injected edge fakes rather than mocks of the unit under test, and that cycle health flags added test lines that really sleep at least 50 ms or call a live host. |

## Verify planning, workspace, and delivery changes

- **Planning:** Start with [failure tables](../../plugins/spec-workflow/review-tracker/test/failure-tables.test.mjs) for refusal of a money-moving plan with a coverage gap. The [declaration boundary fixture](../../plugins/spec-workflow/review-tracker/test/failure-table-declaration-boundary.test.mjs#L5-L29) accepts `P-9.9` but rejects `P-9.9-old` and `P-9.9/P-9.10` as declarations for that row. Use [planning examples](../../plugins/spec-workflow/review-tracker/test/planning-examples.test.mjs) for template and documentation changes, and [environment verification](../../plugins/spec-workflow/review-tracker/test/planning-environment-verification.test.mjs) to check that environment annotations aren't scheduled as commands.
- **Workspace state:** Use [workspace](../../plugins/spec-workflow/review-tracker/test/workspace.test.mjs#L29-L110) for invalid markers, out-of-workspace overrides, overlapping repositories, atomic state updates, stale-lock recovery, and exclusion of closed claims. Use the workspace build loop above when the change affects execution across repositories rather than discovery or state storage.
- **Migration numbering:** Use [migration check](../../plugins/spec-workflow/review-tracker/test/migration-check.test.mjs#L72-L150) for clashes on the base, head, or another named branch, including a clash visible only after `--fetch`. An unreadable branch or missing migration directory returns exit `2`, not a clean result.
- **Ship decisions:** Use [ship record](../../plugins/spec-workflow/review-tracker/test/ship-record.test.mjs) when changing close reports or `record_ship_decision`. A wave-cap or aborted close needs an operator decision; `open_pull_request` requires a complete positive answer for every marked issue. The fixture also checks compatibility with older builds, preservation of decision history, and that the decision changes only the `Pull request` section of the report. Decisions for archived builds leave the later build's files alone; a failed record-copy refresh leaves the decision stored and records one failure event.

## Distinguish protocol, release, and instruction checks

[Schema and protocol](../../plugins/spec-workflow/review-tracker/test/schema-and-protocol.test.mjs) compiles schemas and spawns the server directly for `initialize`, tool discovery, and `list_runs`. Its release assertion compares the Claude manifest and marketplace versions; the stdio test checks that `server_version` is nonempty, not that it equals source `SERVER_VERSION`. Do not count this as a PR-stage version-equality check or an installed-plugin check.

The historical `realign-e2e.test.mjs`, `release.test.mjs`, and `skill-text.test.mjs` seed paths are absent from this checkout, so they are not runnable targets or evidence of current coverage. For release changes, [Citation docs](../../plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs#L105-L126) checks the root and three client manifests, marketplace metadata, and release notes against expected versions. It checks the server version through a direct `list_runs` call, then compares that value with the server package manifest, both lockfile version fields, and the tracker minimums in `spec-ralplan`, `spec-ralph`, and `spec-flow`. For this checkout, those assertions expect plugin `0.54.0` and tracker `1.53.0`. The fixture also checks that `list_runs` advertises `effect_surface` and `reachable_tests`, and that the three skills require `effect_surface` in their preflight guidance. It does not install a plugin. The same suite checks plan-line verdict wording in the skill, tracker README, and `attest` tool description; those targeted assertions do not replace the old `skill-text.test.mjs` mutation coverage.

The [archived harness-realign plan](../../.claude/specs/harness-realign.plan.md#L318-L328) describes P-25 as a two-criterion walkthrough: approval and preflight precede creation, both deployment receipts are required for `complete`, and the proof table names each receipt and revision. P-24 was a broader release checklist, including skill version floors and live-test integrity, not just metadata alignment. The same plan [records the PR-stage version change](../../.claude/specs/harness-realign.plan.md#L176-L183): `test-pr-stage.sh` was to read `SERVER_VERSION` from source instead of hard-coding the expected version. That script is also absent; the current nonempty stdio assertion is not equivalent.

## Test lifecycle coverage

- **Switch and compatibility:** Start with [lifecycle build](../../plugins/spec-workflow/review-tracker/test/lifecycle-build.test.mjs#L125-L154) when changing creation, resume, or close. With `test_lifecycle: true`, the build closes complete, the reviewer's test never appears in branch history, and only the merge that lands the fix runs it. Omitted and explicit `false` use the old behavior; an older build with no stored switch stays on the old behavior even when resumed with `true`. When building a fixture with `createNewRulesBuild`, opt in through `params`; the helper passes `false` by default.
- **Temporary reviewer tests:** Use [temporary tests](../../plugins/spec-workflow/review-tracker/test/temporary-tests.test.mjs#L594-L739) for isolation and merge handling. Executor commits keep their other changes but not the reviewer's test. The reviewed commit, not the lane's starting state, determines whether a test is kept. A stored test runs when its fix lands; a failure goes to a repair task and does not silently slip to a later merge.
- **Stored records:** Use [lifecycle records](../../plugins/spec-workflow/review-tracker/test/lifecycle-records.test.mjs) for run stage, duration, files, and test/code change counts, and for the report's breakdown of repeated work. These records are observational: adding them does not change the next step, completion blockers, or gate scope.
- **Named existing tests:** Use [named-test catches change](../../plugins/spec-workflow/review-tracker/test/named-test-catches-change.test.mjs#L201-L320) when a lane cites an existing test to answer a mutation. The unchanged named test must pass, fail by assertion with the change, and pass again after removal. A skip, runtime error, or changed test file is not equivalent evidence; an unsuccessful answer leaves the change open.
- **Routing:** [Routing and models](../../plugins/spec-workflow/review-tracker/test/routing-and-models.test.mjs#L100-L142) checks that routing returns no decision when off, uses a fake response to exercise live-mode decision logic, and falls back on malformed responses. It checks policy guards separately; it does not validate a live provider.

## Follow the regression invariant

### Plan citations and reference oracles

Start with [verdicts](../../plugins/spec-workflow/review-tracker/test/plan-citation-verdict.test.mjs) for `attest` and `record_result`: a plan-review finding without a live pin can take `FIXED`, `PARTIAL`, or `NOT-FIXED` from a plan citation. The fixtures check rejection of stale answers and whether the gate still credits a `FIXED` after a revision. An unrelated edit can preserve credit; changing or removing the cited line can reopen the finding. This is plan-review evidence, not build runtime proof. See [Plan Review](../workflows/plan-review.md).

Use [adoption](../../plugins/spec-workflow/review-tracker/test/plan-citation-adoption.test.mjs) for `ADOPTED` from a plan line when every report on the finding is marked `coverage`, and [prompts](../../plugins/spec-workflow/review-tracker/test/plan-citation-prompt.test.mjs) for what the attest prompt and `next_action` ask for.

Use [oracle headings](../../plugins/spec-workflow/review-tracker/test/oracle-headings.test.mjs) when changing section detection: preview reports one problem quoting all duplicate headings, and `create_impl_run` refuses the same plans. This includes case variants, suffixes, and underlined headings; headings inside comments or fences do not count. Use [unread declarations](../../plugins/spec-workflow/review-tracker/test/oracle-unread-lines.test.mjs) for declarations missed by the reader, as distinct from comments, fences, and table rows. The [prefix](../../plugins/spec-workflow/review-tracker/test/oracle-unread-repro-template-prefix.test.mjs) and [tag](../../plugins/spec-workflow/review-tracker/test/oracle-unread-repro-template-tags.test.mjs) fixtures isolate template-markup cases.

### Repo-aware test edits and handover

Use [flagged checks across repos](../../plugins/spec-workflow/review-tracker/test/flagged-check-across-repos.test.mjs) when changing how a pending test-edit flag holds an acceptance criterion or refuses `complete`. Match the file the check reaches, not just its relative name or the task's repo. A repo tag, `$SPEC_RALPH_WS`, or a `../` path can reach a flagged file in another repo; an unflagged file at the same relative path does not inherit the hold. Narrow fixtures cover [directory options](../../plugins/spec-workflow/review-tracker/test/flagged-directory-option.test.mjs), [quoted expansions](../../plugins/spec-workflow/review-tracker/test/flagged-quoted-expansion.test.mjs), and [paths through the workspace root's parent](../../plugins/spec-workflow/review-tracker/test/flagged-workspace-parent-option.test.mjs).

In a workspace build, a hold follows the check after `on_base` or `superseded_by`, including chained handovers and checks delivered at merge. If the handed-over check and the receiving task's check use the same command, both criteria can be held. A waived check no longer holds its criterion, but an identical check that still runs can hold its own.

The same fixture checks that repository aliases resolve to their configured folders, and that a workspace hold can still block `complete` after `on_base`. Do not generalize the handover rule to single-repo builds: the single-repo regression expects the hold to clear when the task is resolved `on_base`.

Use [earlier test flags](../../plugins/spec-workflow/review-tracker/test/earlier-test-flags.test.mjs) for acknowledgments in later lane reviews. A blockquoted or fenced `EARLIER …: OK` does not clear the flag. The fixture checks that an `OK` names the exact flag, appears in normal text before the verdict, and releases held clauses only after the repair lands. A `PROBLEM` outweighs an `OK` in the review.

### Plan holds and must-fail twins

Use [plan-hold test code](../../plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs) when changing automatic hold resolution. Rule 5 can close a deviation limited to eligible tests or check helpers, including on the last iteration. Product files disqualify the list; in a workspace, the lane's own repo determines which checks and `Product files` declarations apply. An accepted `DEFECT-FILES` list does not override unresolved evidence such as a `WRONG` twin or a test flag answered `PROBLEM`. The fixture also checks that a rule-5 close appears as a known issue in status, close output, and the report.

Use [twin isolation](../../plugins/spec-workflow/review-tracker/test/twin-isolation.test.mjs) when changing execution or cleanup. Twins for the same check share the initial control run, but timeout, setup failure, and injected runner errors must leave the lane and operator checkout unchanged. The runner fixture also checks interruption and leftover cleanup, that wrong-answer edits never enter lane history, and that twin receipts stay out of the lane QA directory without changing ordinary check results.

### Receipt credit and remote recovery

Use [structured receipt credit](../../plugins/spec-workflow/review-tracker/test/structured-receipt-credit.test.mjs) when changing how merge checks satisfy clauses. The `php-assert` and `vitest` fixtures credit a verified receipt at the merged head using synthesized arguments. A different file list, pin, service, expected line, or environment digest leaves the clause pending. For a check with explicit `argv`, the receipt must match that command; a check without a command gets no credit. See [Build Evidence](../workflows/build-evidence.md).

Use [remote restoration](../../plugins/spec-workflow/review-tracker/test/remote-restoration-last-reading.test.mjs) when changing `resolve_remote_hold`. The fixture acknowledges a newly readable push endpoint, then makes it unreadable again. Restoring the fetch endpoint alone must still refuse `verification_restored` rather than discard the last readable push snapshot. See [Recovery](../operations/recovery.md).

### Property guards and replay

[Spec guard](../../plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs) checks that missing `Property.md` exits `2` with `NOT CHECKED` without invoking Java, and covers guard recording, maintenance, and deterministic helpers.

For model-to-code replay, start with [trace checking](../../plugins/spec-workflow/review-tracker/test/replay-trace.test.mjs) for taken and refused steps, and [replay verdicts](../../plugins/spec-workflow/review-tracker/test/replay-verdict.test.mjs) for agreement, disagreement, and `not established`. Agreement needs more than matching traces: the changed logs and guard-removed controls must also be rejected. For changes to persisted evidence, check [recording](../../plugins/spec-workflow/review-tracker/test/guard-record-replay.test.mjs) and [reporting](../../plugins/spec-workflow/review-tracker/test/guard-report-replay.test.mjs) so an inconclusive replay is not reported as model-to-code agreement.

## What a pass proves

The tracker suite does not require Docker or make paid model calls. The replay and changed-model tests do require Java 11 or newer and `tla2tools-1.7.4.jar`, supplied through `TLA2TOOLS_JAR` or the default cache in `~/.cache/tlc/`. Those tests fail if the prerequisites are missing. See [Development](../../docs/development.md#running-the-tests).

- **Offline fixture:** A direct handler call tests a tracker decision; a stdio subprocess tests its wire contract. Build-loop fixtures run real Git and lane/merge paths with scripted worker output and fake Docker. They exercise evidence handling, not a running service or a model's judgment.
- **Live check:** Use the actual checker or service when changing its integration. Follow [Property Guards](../workflows/property-guards.md) for live TLC and [Approved Environments](../architecture/approved-environments.md) for actual deployment. The wrapper has no live tier.
- **Runtime evidence:** When the workflow requires proof, collect the check receipt from the deployment for the intended run and target. A green local suite or a simulated fixture receipt is not proof for that build. See [Build Evidence](../workflows/build-evidence.md) and the [Quickstart](../quickstart.md).

Orca runs separately: `node --test orca-plugin/test/*.test.mjs`. The disk fixtures check held-review resume commands and residue, latest workspace build selection from `state.json`, and no next command for a finished build. Worker tests use a mock host, not an installed [Orca panel](../integrations/orca-panel.md).
