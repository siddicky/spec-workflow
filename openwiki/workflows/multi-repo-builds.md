---
type: workflow
title: Multi-Repository Builds
description: How workspace scope controls repo claims, check routing, and test-integrity holds across repositories. Covers recipe preflight, combined deployments, and integration branch handoff.
tags: [workspace, multi-repo, builds, verification, recovery]
verified:
  - by: openwiki/0.11.0
    at: 2027-01-02T08:11:11.057Z
sources:
  - id: openwiki-source-869a05d7db16aad39c7c57de
    resource: repo://.claude/specs/test-lifecycle.known-issues.md
  - id: openwiki-source-f200388190fe6e2eadc65f34
    resource: repo://orca-plugin/lib/read-state.mjs
  - id: openwiki-source-98d71025b77487724cd7b4f3
    resource: repo://plugins/spec-workflow/README.md
  - id: openwiki-source-559d848f779d36a3516345c2
    resource: repo://plugins/spec-workflow/review-tracker/bin/approve-environment.mjs
  - id: openwiki-source-0e11e55bb7db61651accf866
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-delta.mjs
  - id: openwiki-source-552a575d1cf79b9b27935e6c
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-environment.mjs
  - id: openwiki-source-42f793cd665ef55d39602bce
    resource: repo://plugins/spec-workflow/review-tracker/bin/lane-iter.mjs
  - id: openwiki-source-493013bb844a0353f5b9c092
    resource: repo://plugins/spec-workflow/review-tracker/bin/wave-merge.mjs
  - id: openwiki-source-2791c59fa0612df59020bfee
    resource: repo://plugins/spec-workflow/review-tracker/server/defect-files.mjs
  - id: openwiki-source-e579b167d76480c324eee9e3
    resource: repo://plugins/spec-workflow/review-tracker/server/env-preflight.mjs
  - id: openwiki-source-2aa3f04b18c443c70a627a36
    resource: repo://plugins/spec-workflow/review-tracker/server/environment.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-82cd3fd763aee119d52d5485
    resource: repo://plugins/spec-workflow/review-tracker/server/ports.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-0c4efbe2ba806ad39800e339
    resource: repo://plugins/spec-workflow/review-tracker/server/workspace.mjs
  - id: openwiki-source-18c3333f3780edce71e433fb
    resource: repo://plugins/spec-workflow/review-tracker/test/build-effect-surface.test.mjs
  - id: openwiki-source-2bd168582eef22316ad984fb
    resource: repo://plugins/spec-workflow/review-tracker/test/build-loop-workspace-e2e.test.mjs
  - id: openwiki-source-f98e87fcd53172231f4f988d
    resource: repo://plugins/spec-workflow/review-tracker/test/flagged-check-across-repos.test.mjs
  - id: openwiki-source-9d22d31b0303c7387a2cfd14
    resource: repo://plugins/spec-workflow/review-tracker/test/flagged-quoted-expansion.test.mjs
  - id: openwiki-source-25ebbe1390460f9b35535671
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs
  - id: openwiki-source-bbe821fa652c790cde0e6813
    resource: repo://plugins/spec-workflow/review-tracker/test/remote-restoration-last-reading.test.mjs
  - id: openwiki-source-efc3861f05f5a4bcda1147e1
    resource: repo://plugins/spec-workflow/skills/spec-environment/SKILL.md
  - id: openwiki-source-60aaec09ac2d85756feeb7a9
    resource: repo://plugins/spec-workflow/skills/spec-flow/scripts/workspace_info.mjs
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
generated: { by: "openwiki/0.11.0", at: "2027-01-02T08:11:11.057Z" }
---

A [workspace build](../../docs/multi-repo.md#L53-L61) has **one plan and one run**, not a build per checkout. Each task changes one repo and each repo has its own integration branch. The wave merges lane branches into their respective integration branches in a workspace-shaped tree, runs checks against that tree, and records one gate decision for the combined revision.

## Pick the scope before writing the plan

Mark the workspace root with `.spec-workspace.json`, for example `{"id":"acme","repos":{"sdk":"packages/sdk"}}`. The root need not be a Git repo. Discovery walks up from the supplied path to the nearest marker. Eligible non-hidden immediate children that are Git roots are discovered under their directory names. Aliases must be 1–64 characters, start with an ASCII letter or digit, and contain only ASCII letters, digits, `.`, `_`, or `-`. Put one alias first in each `## Repos` bullet; duplicate aliases and an empty list are rejected. The `repos` map adds deeper roots or overrides a mapping by alias; it doesn't remove an existing alias merely because another one points at the same checkout. Use one stable alias per checkout across plans: workspace-to-workspace overlap is checked by alias, so two aliases for the same checkout are not interchangeable for claim checks. Mapped paths are resolved against the workspace, must stay inside it, and must be Git roots. A workspace build refuses nested repos among the selected roots.

Run the read-only [workspace probe](../../plugins/spec-workflow/skills/spec-flow/scripts/workspace_info.mjs) with a target path and optionally `--plan <plan.md>`. It reports aliases, the containing repo, indexed open builds and reviews, and unknown, held, nested, or tracked-dirty plan repos. It checks tracked dirt concurrently across known plan repos and reports aliases in plan order. Its `held` list is advisory: the probe keeps indexed claims whose tracker is still missing, while build admission applies the five-minute grace period. Without a marker it can suggest a root from sibling repos; it doesn't make one. A marker above the current repo doesn't make every plan a workspace plan.

| Artifact | Single repo | Workspace |
| --- | --- | --- |
| Spec and plan | `<repo>/.claude/specs/` | `<workspace>/.claude/specs/` |
| Plan review | Repo-scoped review state | `<workspace>/.spec-ralph/reviews/<slug>/review-run/` in the standard workflow; registered under `reviews` in `state.json` |
| Implementation tracker, report and worktrees | `<repo>/.spec-ralph/`; current single-repo lane, wave and gate output is under `<repo>/.spec-ralph/<run8>/` | All build artifacts under `<workspace>/.spec-ralph/runs/<run8>/`; `<workspace>/.spec-ralph/state.json` indexes the runs and claims |

Use `/spec-ralph <plan> --workspace <root>` for a workspace plan. The skill can discover the root above the plan when the flag is omitted; the tracker requires exactly one of `workspace` (the marked root itself) and `repo`. `## Repos` is required for the former and refused for the latter. The tracker refuses `light: true` for workspace builds; this is separate from the review scope a wave gate may select later. See [Plan Review](plan-review.md) for the preceding stage. In [`spec-flow`](../../plugins/spec-workflow/skills/spec-flow/SKILL.md#L136-L142), auto mode still prints the full checkpoint brief and build preview. It selects **Go** only when there are no blockers and `Patch plan first` was not triggered by a `HELD` gate. Auto-Go does not opt into unattended dispatch unless `--unattended` was explicitly supplied.

Before creation, `spec-ralph` reads `server_version` and `capabilities` from `list_runs`. It stops if the version is missing or below `1.53.0`, or if any of `effort_only_routing`, `visual_verification_routing`, `auto_mode_audit`, `plan_adherence`, `acceptance_contracts`, `ship_decision`, or `effect_surface` is missing. If a hold policy is set or saved, `hold_policy` is also required; `ask_timeout` and `always_back` additionally require `hold_timeout`. A configured `executor_high_model` requires `executor_high`; requesting `--mutation off` requires `mutation`. New builds pass `plan_adherence: true` and must echo it before routing; resumed builds retain their saved value. For structured Vitest runtime checks, it also requires `strict_structured_checks` so the tracker enforces per-file results and any named pins. The skill passes `min_server_version: "1.53.0"` as a second guard. If the running tracker is stale, start a new CLI session after reinstalling the plugin; reinstalling alone does not replace the running server.

## Give work and checks explicit homes

- **Work:** `## Repos` lists aliases, not paths; list only the repos the plan changes. Discovery alone does not add a dependency checkout to the build: unlisted repos are neither claimed nor staged in the merged tree or deployment. A selected repo with no lane in a particular wave still supplies its integration head to that wave. Every numbered step has `Repo: <alias>` and repo-relative `Files:` paths. Split a contract change into one step per repo and use `Depends on` to order it across repos. A dependency marked done still blocks routing until its work lands. Resolving it `on_base` or `waived` releases the dependency; a handoff instead makes the dependent wait for the receiving task. File overlap is keyed by repo and path, so `api:src/index.ts` doesn't block `web:src/index.ts`. `Builds on:` paths are checked against the step repo's base or files declared by dependencies in that same repo.
- **Checks:** An acceptance criterion (AC) check runs in the repo named by its `[alias]` tag, otherwise in the repo shared by its delivering steps, otherwise in the plan's sole repo if there is one. If none applies, a tag is required. Runnable `## Verification` bullets have no delivering steps to infer from, so tag them in a plan with several repos. Tag `## Protected paths` and `## Test paths` globs with `[alias]` (or use `alias:glob`) to limit them; untagged globs apply to every selected repo.
- **Timing and identity:** An AC check is lane-local only when one step delivers it and it runs in that step's repo. Otherwise it's a merge check. Stored commands use `SR_REPO=<alias>` for both routing and identity: `SR_REPO=api npm test` and `SR_REPO=web npm test` are different checks. Use the checkout's path relative to the workspace root, not its alias: for `"sdk": "packages/sdk"`, read `$SPEC_RALPH_WS/packages/sdk/…`, not `$SPEC_RALPH_WS/sdk/…`. A [lane](../../plugins/spec-workflow/review-tracker/bin/lane-iter.mjs#L2036-L2041) works in its own worktree; the variable points at `_merge`, which may not be populated before the first merge and never includes that lane's unmerged branch. Put checks that need both sides' new code at merge time (for example, an AC delivered by both steps). The parser classifies by delivering steps and check repo, not by looking for `$SPEC_RALPH_WS` in the command.

## Understand integrity holds across repos

An unresolved test-integrity flag can block an acceptance obligation even when the delivering task belongs to another repo. File declarations match by repo and path; check commands match from the repo where the check runs, against the flagged file's resolved workspace location. For a flag on `web:test/t.test.mjs`, an API task's `[web]` check `node test/t.test.mjs` matches, as does an API check naming `$SPEC_RALPH_WS/web/test/t.test.mjs`. An API check naming only its own copy does not match. A flag stays open until a current-iteration attestation answers `OK` for that exact flag, the operator explicitly accepts it, or a later landed review clears it. For later reviews, a `PROBLEM` in the newest relevant landing wave prevents clearance; an `OK` from work landed only through a conflict lane does not clear it. A single command can hold more than one AC when live obligations share it. These holds can prevent `close_impl_run` with `outcome: complete` even when the check passed. Resolving a workspace task `on_base` or handing it off does not remove the hold if its check still runs; a waived task's check does not hold its obligation.

The [matcher](../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs#L784-L817) follows parent-relative paths, `cd`, and supported directory options such as `pnpm -C../web` and `env -C "$SPEC_RALPH_WS/.."`. Use the checkout directory, not its alias: if `web` maps to `clients/site checkout`, quote the whole path, including any expansion, as in `node "$SPEC_RALPH_WS/clients/site checkout/$F"`. An uncertain path can count conservatively by filename when it could reach the flagged file; paths that resolve only to other files do not count. If the server cannot load the matcher, its fallback uses the filename and may also hold a command that mentions the workspace root but names the check repo's own copy. This is static matching, not a trace of what the command executed: an absolute sibling path alone does not meet the cross-repo check for a workspace-root reference or a parent segment, and directory-wide runs and package scripts that never name the file are not detected. See the [cross-repo tests](../../plugins/spec-workflow/review-tracker/test/flagged-check-across-repos.test.mjs) and [quoted-expansion tests](../../plugins/spec-workflow/review-tracker/test/flagged-quoted-expansion.test.mjs).

**Plan-hold defect lists use the lane’s repo, not the whole workspace.** When an attester writes `PLAN: DEVIATES` under `always_back` or `auto_policy`, it can supply one bare ``DEFECT-FILES: `path`, `path` `` line. List the files that need changing, relative to the lane’s repo root. The tracker checks that they are regular files tracked at the reviewed commit and classifies them using the lane’s test-path rules. For wrapper scripts, only recorded checks routed to the lane’s repo can establish helper status, and the check must have counted at least one test. Only `Product files:` declarations from steps in that same repo apply. In the [workspace regression](../../plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs#L344-L393), a script used as a test wrapper in `api` still qualifies as a helper even though `web` declares the same relative path as product code.

An accepted list does not itself clear the hold. Rule 5 accepts the deviation and files a known issue only if the verdict would otherwise close the task and the tracker has no measured evidence against closing it. An unusable list or a product-code defect leaves the decision to the policy’s other rules. See [Build Waves](build-waves.md#plan-holds-a-passing-check-does-not-approve-a-design-change).

## Approve the selected recipes and preflight them together

See [Approved Environments](../architecture/approved-environments.md) for recipe format and general deployment rules. In a workspace, the critical choice is which checkouts to validate together.

`spec-flow` checks environment readiness for the aliases in the plan's `## Repos`. If a recipe is missing, invalid, or unapproved, it offers [spec-environment](../../plugins/spec-workflow/skills/spec-environment/SKILL.md). In interactive mode the operator chooses whether to start it. With `--auto`, spec-flow selects the recipe offer without prompting only when the missing or unapproved recipe is the sole build blocker. Use `/spec-environment --workspace <root> --plan <plan.md>` for the plan's subset; without `--plan` the scope is the whole workspace. The skill stops if a build holds a target repo and warns about open reviews whose later deployments may be affected. Recipes live at `<repo>/.spec-ralph/environment.json` in the main checkouts, not in lane worktrees or in the workspace index. The skill shows the full draft before writing it. In interactive mode it waits for **Write it**; when auto mode is enabled, it logs and selects **Write it** itself, except that recipes declaring `host_mounts` still require explicit operator consent. Trial approval of such recipes also requires `--allow-host-mounts`. Auto mode does not skip the safety stops or the trial. Approval records live in the tracker state directory, keyed by checkout, and bind the SHA-256 of the exact recipe bytes. Editing the file invalidates approval until those bytes match again or the changed recipe is approved. For declared host mounts, approval also pins each resolved source path, not the contents at that path. A source that resolves elsewhere invalidates the approval.

1. **Static check.** Pass the selected aliases as positional arguments to [check-environment.mjs](../../plugins/spec-workflow/review-tracker/bin/check-environment.mjs) with `--workspace <root>`; the CLI does not read a plan itself. Its JSON reports each alias's recipe path, hash, approval, problems and warnings. It checks the recipe and `base_branch` tip, rejects unresolved `${...}` references, and validates the combined Compose model against a temporary snapshot of `HEAD` without running setup or starting containers. Union and Compose validation errors are shown across the selection; a warning for a listed service that neither builds from nor binds the snapshot is attributed to its repo. The check uses OrbStack even in static mode.
2. **Trial and approve.** `--trial --expect api:<sha8>,web:<sha8>` reruns static validation and checks each selected alias against the expected hash prefix before entering the shared preflight runner in trial mode. The trial accepts valid drafts without prior approval and does not write a build pass. With `--approve`, a failed trial or a recipe hash that changed during the trial prevents approval writes. On a full pass the CLI rechecks the hashes and writes approvals for the trialled bytes per repo. “Every repo or none” is the skill’s trial requirement, not a transaction guarantee: the CLI writes approvals separately, so a write error can leave a partial set. Check the reported `approved` aliases. The skill uses this path; `approve-environment.mjs` is the operator's terminal path for a hand-written recipe.
3. **Build preflight.** Call [`preflight_impl_run`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L6775-L6795) with the proposed `create_impl_run` arguments. Rules-2 builds require approval for every selected repo, `HEAD` at each recipe's `base_branch` tip, and runtime coverage (an automated check, manual procedure, or explicit `unprovable` reason) for each required claim. Setup comes from the recipes; build-request `setup_cmds`, `runtime.recipe`, and `runtime.compose_file` overrides are refused. Only after the new-build checks clear does preflight run the approved recipes together. A full pass rechecks that approvals and base commits still match, then records a pass per checkout. Creation needs matching recipe hashes, base commits, `path_env`, the set of checkouts tested together, and the same Verification policy. Rules-2 preflight probes configured container checks for Verification by default and binds the pass to the Verification inputs and baseline evidence. Setting `preflight_verification: false` requires a nonempty operator `preflight_bypass_reason` and skips only the Verification probes, not environment preflight or declared runtime-check prerequisite probes. Declared prerequisites check files, executables and versions inside the relevant service without running the claim itself. A failed prerequisite blocks qualification; missing declarations yield an `unknown` diagnostic. If prerequisites are declared, creation checks the preflight digest even with Verification probing bypassed. Preflighting repos separately doesn't qualify the combined build. A new preflight supersedes prior passes for its selected checkouts, even if refused early. If no valid repo list can be read for a workspace request, this can invalidate passes across the workspace. An in-flight preflight cannot qualify the build if a newer preflight or a successful build creation supersedes its reservation for any selected checkout. Successful creation consumes the passes. Resuming an open matching run does not require a new environment pass.

```mermaid
flowchart TD
    SCOPE["Plan selects workspace aliases"] --> STATIC["Static check of the recipe union"]
    STATIC --> TRIAL["Trial the expected recipes together"]
    TRIAL --> APPROVE["Record approvals per checkout after a full pass"]
    APPROVE --> PREFLIGHT["Build preflight on approved bases"]
    PREFLIGHT --> QUALIFIED{"Environment and required probes pass?"}
    QUALIFIED -->|No| DIAGNOSE["Use diagnostics and rerun preflight"]
    QUALIFIED -->|Yes| PASS["Recheck recipes and heads before recording passes"]
    PASS --> CREATE["Create one build and consume the passes"]
```
*Figure: The recipe-authoring path checks the same planned selection together, but only build preflight produces the passes that creation consumes.*

**Host setup is repo-by-repo.** Both trial and build preflight visit aliases in sorted order. For each alias they create a detached base worktree at its workspace-relative directory, copy declared secret files from the checkout, run `setup_cmds`, then run `tools` as argv, using the requested `PATH`. `SPEC_RALPH_WS` points at the temporary workspace, but later aliases may not have worktrees yet. Keep setup self-contained, and put checks that need running services in build `runtime.checks`, not in recipe tools. In a recipe trial only, if all of a repo’s setup commands pass, the runner repeats the sequence in the same worktree before running tools. A failed `setup_rerun` blocks approval: setup needs to tolerate a retry in a lane worktree. If the failure comes from a repo-owned script, flag it for the operator rather than weakening the recipe.

**Deployment and cleanup are scoped to the attempt.** Ordinary secret, setup, or tool failures are collected rather than stopping subsequent checks. If all worktrees exist and the union is valid, preflight starts one Compose project after the host checks, excluding declared secret files from its snapshot. In `environment`, recipe, worktree, secret-file, setup, tool, host-mount, and service rows created for a checkout carry `repo: <alias>`. Project start, stop, and union errors are shared, without a `repo` field. Container prerequisite rows identify the service and affected claims, and Verification probe rows identify the command and claim when available; neither uses the repo field for attribution. Each listed service is checked separately: a running sibling can still pass when another service fails readiness, and a running service without a health check is accepted. Command output stays in local logs rather than in result rows. Cleanup attempts to stop that project, force-remove the worktrees it created, and prune stale worktree metadata in the selected repos. Host command cleanup targets the spawned process group; it does not roll back arbitrary host side effects. Compose teardown does not sweep other Docker projects. Failed runs keep logs. If Compose teardown fails, build preflight is not ready and retains deployment state; use the reported run and deployment IDs with `stop_deployment` to retry once Docker is available, then rerun preflight.

## Start one build and merge one workspace per wave

Start from an approved plan. At creation, the tracker validates the plan and checks each selected repo for tracked changes and worktrees left by an earlier run of the same plan slug. It reserves the selected aliases together and records a base commit and remote-ref snapshot per repo. Each repo gets its own `spec-ralph/<slug>-<run8>/integration` branch from its own base. The branch name is shared; the refs and commits are not.

```mermaid
flowchart TD
    PLAN["Approved workspace plan"] --> ROUTE["Route tasks by repo and dependencies"]
    ROUTE --> API["API lanes and local checks"]
    ROUTE --> WEB["Web lanes and local checks"]
    API --> READY{"All wave lanes terminal?"}
    WEB --> READY
    READY -->|Plan hold| DECISION["Resolve the hold under the run's hold policy"]
    DECISION --> READY
    READY -->|Yes| ADMIT{"Merge assignment checks pass?"}
    ADMIT -->|No| BLOCKED["Resolve the reported blocker"]
    BLOCKED --> READY
    ADMIT -->|Yes| APIM["API integration worktree"]
    ADMIT -->|Yes| WEBM["Web integration worktree"]
    APIM --> TREE["One merged workspace with all selected repos"]
    WEBM --> TREE
    TREE --> SETUP{"Post-merge setup passes?"}
    SETUP -->|No| RESTORE["Restore all pre-merge heads"]
    SETUP -->|Yes| CHECKS["Run checks in their designated repo"]
    CHECKS --> RECORD["Record per-repo heads and failures"]
    RECORD --> NEXT{"What can proceed?"}
    NEXT -->|Remote hold| HOLD["Resolve remote hold with evidence"]
    HOLD --> NEXT
    NEXT -->|Verification retry| CHECKS
    NEXT -->|Gate ready| GATE["One wave gate on the combined snapshot"]
```
*Figure: Repo-bound lanes converge at the wave merge; checks and the gate assess the combined workspace rather than independent repo releases.*

```mermaid
sequenceDiagram
    participant Build as Build tracker
    participant Index as Workspace index
    participant Worker as Wave merge worker
    participant API as API repository
    participant Web as Web repository
    participant Remotes as Configured remote endpoints
    Build->>Index: Reserve api and web together
    Build->>API: Create integration ref from API base
    Build->>Web: Create integration ref from web base
    Build->>Index: Sync run for discovery
    Build->>Worker: Assign one manifest for both repos
    Worker->>API: Merge eligible API lanes in API worktree
    Worker->>Web: Merge eligible web lanes in web worktree
    Worker->>Worker: Run setup in the merged tree
    alt Setup fails
        Worker->>API: Restore pre-merge head
        Worker->>Web: Restore pre-merge head
        Worker-->>Build: Report setup failure without post-merge checks
    else Setup passes
        Worker->>Worker: Run Verification, merge, local, assumption and activated checks
        Worker-->>Build: Write result with both heads
        loop Each selected repo
            Build->>Remotes: List fetch and distinct push refs without fetching
            Remotes-->>Build: Ref snapshots or unavailable readings
        end
        Build->>Build: Record result and any remote incidents
        Build->>Index: Refresh indexed heads
    end
    Note over Build,Index: At close
    Build->>Build: Write report and save closed tracker with final heads
    Build->>Index: Refresh indexed outcome and release claims
```
*Figure: The workspace index reserves aliases and summarizes progress; the per-run tracker records the wave's actual repo heads.*

A lane held for a plan decision is not terminal, so one held lane blocks the shared wave merge even when every other repo's lanes are done. Under the default `ask` policy, follow `impl_status.next`: the operator answers with `answer_plan_hold`, even in auto mode. Under `ask_timeout`, call `answer_plan_hold` with `timed_out: true` after the deadline to take the `back_to_plan` path. With `always_back` or `auto_policy`, the tracker applies the configured rule without waiting for an operator. See [Plan holds in Build Waves](build-waves.md#plan-holds-a-passing-check-does-not-approve-a-design-change).

Terminal lanes are necessary, but not sufficient: [`assign_wave_merge`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L10270-L10329) also refuses if a picked task still needs a lane, an open contract change blocks work, or a mergeable branch has stale evidence or has moved from its recorded or accepted head. Once those checks clear, it writes one manifest with **every selected repo**, even those without a lane in the wave. The worker prepares `worktrees/_merge/<relative-repo-directory>`, captures the initial Verification baseline when needed, merges eligible lanes in each repo, then runs setup and checks. Checks run in their designated worktrees with `SPEC_RALPH_WS` set to `_merge`. After setup, the worker runs Verification, merge checks, local checks, assumption checks, and activated Verification in that order. Only the regular Verification list uses the configured check concurrency; the other groups run serially. A conflicting lane is aborted and recorded without stopping the other merges; a failed post-merge setup instead restores **all** integration refs to their pre-merge heads and leaves verification unrun.

`record_wave_merge` stores per-repo bases and heads. Treat the workspace revision as a vector of commits, not as one Git SHA: a head may be unchanged in one repo while another advances. Host check rows bind `evidence_revision` to the full alias-to-commit map for the tree they tested, even though each command runs in one repo. Baseline rows bind to the original run bases; post-merge rows bind to the merged heads. `open_wave_gate` uses one persistent gate run for the build: the wave snapshot joins `alias@<first 12 characters of head>` entries in alias order with `+`. If the label exceeds 300 characters, it becomes `repos@<SHA-256 of the label>`. The gate sees the repo diffs together; use the recorded per-repo heads, not the snapshot label, to identify Git commits. Reviewers can judge a cross-repo contract on that combined revision. An unchanged wave still records a gate outcome. It can skip opening a review cycle when no finding awaits attestation and no discovery is pending, subject to the review policy: reduced and adaptive policies do not skip at completion, and adaptive policy can escalate an empty wave with unresolved risk. A finding's fix and check go in one repo: specify `finding_repos` or a bundle repo, or let the tracker infer it from the finding's workspace-relative file reference or the only repo. If it can't infer an owner, bind the task in `route_wave` before it can run. If you supply a finding check, the owner must already be known when recording the gate. `resolve_task` refuses handoffs between tasks bound to different repos. See [Build Waves](build-waves.md) for routing and gate mechanics.

**Read the effect surface by repo.** The shared gate returns `effect_surface`. When a review cycle opens, the gate also includes that measurement in `ac_list`. The tracker compares each repo’s merged head with that repo’s review base: normally the wave base, but the original build base for full gates under `reduced` or `adaptive-v1`. The combined result has alias-to-commit `base` and `head` maps and qualifies paths as `alias: path`, including dependency manifests and files the scanner cannot read. If any comparison is unavailable, the combined result reports `not_measured` with the affected aliases rather than presenting a partial scan as complete.

The close report compares each repo’s original build base with its final head and groups measured effects, dependency changes, and lane review answers by repo. The [two-repo regression](../../plugins/spec-workflow/review-tracker/test/build-effect-surface.test.mjs#L617-L664) changes the same `src/price.mjs` path in both repos and checks that the API filesystem effect and the web clock effect stay distinct in the gate and report.

**Stored tests are not isolated from earlier checks across the workspace.** With `test_lifecycle` on (off by default), a stored reviewer test runs after the ordinary checks at the merge that lands its fix, and again if that merge is retried. The worker restores the test’s own checkout, not every sibling checkout. [KI-32](../../.claude/specs/test-lifecycle.known-issues.md#L34-L38) records a false pass: an earlier check left changes in a sibling repo, and a stored test reading it through `$SPEC_RALPH_WS` passed although the sibling’s committed file still failed. The recorded head map identifies the intended revision, not a guarantee of clean sibling contents at test time. KI-36 also covers ignored setup files rewritten before a stored test, even in single-repo builds. For a diagnostic replay, `temporary-run.mjs --commit` does not restore the historical sibling heads (KI-37); it is not acceptance evidence.

## Deploy the approved recipe union

The [recipe union](../../plugins/spec-workflow/review-tracker/server/environment.mjs#L1097) puts the repos' Compose models in one project. It rebases supported relative host paths (such as local build contexts, bind sources and `env_file`) under the repo's actual workspace directory. Relative paths that escape the repo, external Compose includes or file-backed `extends`, and duplicate names within services, networks, volumes, secrets or configs are errors, not overrides. These collision rules apply to the five named resource sections, not to every top-level key: for other keys the first definition in alias order wins, and top-level `name` and `version` are not copied. The workspace environment hash is SHA-256 over sorted `alias:hash` lines: aliases identify the recipes, while directories locate the files.

```mermaid
flowchart TD
    REVIEW["Standalone workspace review with runtime enabled"] --> DECLARED{"Does the artifact declare repos?"}
    DECLARED -->|Yes| ALIASES["Select declared aliases"]
    DECLARED -->|No| CHECKOUT{"Is runtime_repo supplied?"}
    CHECKOUT -->|Yes| MATCH{"Can the checkout be matched to a registered alias?"}
    MATCH -->|No| REFUSE["Refuse review creation"]
    CHECKOUT -->|No| ALL["Select all discovered repos"]
    ALIASES --> CODE{"Plan review with no code in the selected repos?"}
    MATCH -->|Yes| CODE
    ALL --> CODE
    CODE -->|Yes| TEXT["Record runtime skipped and review the plan text"]
    CODE -->|No| BASELINE["Save the runtime baseline"]
    BASELINE --> DEPLOY["Resolve current approvals for the saved target at deployment"]
```
*Figure: Review checkout selection fixes the runtime target; it does not claim repos or qualify a later build.*

- **Standalone review:** Deployment looks up current approvals for the review target's repos, not for a later build. A workspace-hosted plan is not necessarily a multi-repo plan. When runtime is enabled, `create_run` uses the plan artifact's `## Repos` aliases if present. For a single-repo plan stored at the workspace root with no `## Repos`, pass `workspace` and `runtime_repo` to select its checkout instead. A registered checkout matches by path; a linked worktree can match by a unique shared Git common directory. The snapshot uses the selected worktree and its HEAD under the registered alias and workspace-relative layout, not the primary checkout's HEAD. If neither selector is supplied, the baseline spans all discovered repos, so a snapshot problem in an unrelated checkout can block review creation. This selection applies to reviews, not build admission. For a plan-stage review (`ralplan`), if the selected checkouts contain only plan, spec, or documentation files (or no files), the tracker records `runtime_skipped` and adjudicates against the plan text instead of saving a deployment baseline. That exception does not apply to PR reviews or build gates.

  Review snapshots also consider registered repos nested under the selected roots. A Git submodule must be registered and checked out at its pinned commit; for a linked worktree, initialize it in that worktree rather than relying on the primary checkout's copy. This does not relax the workspace build's refusal of nested selected repos.

   For an older saved target without aliases, the tracker recovers them from the marker when all recipes are approved; a missing or ambiguous alias is a refusal, not a reason to hash the directory instead. Approving just the repos in a future build's plan can therefore block a broader review target whose other repos still lack approval. Once any target repo has an approved recipe, the whole target must use approved recipes: neither missing approvals nor union errors permit inline Compose, a Compose file override, or discovery. If none is approved, non-strict targets can still use the legacy source or discovery.
- **Rules-2 build and its wave gate:** The build pins the per-alias recipe hashes; `start_deployment` rechecks approvals at the original checkouts, not in lane worktrees. A wave gate uses its parent build's checkouts and pinned environment even though the gate is a review run. No fallback is allowed. Re-approving different content requires a new build rather than changing the existing one. Runtime receipts count only for the right target revision and approved environment hash. For [build evidence](build-evidence.md), receipt-backed obligations use the head rule: a receipt does not carry forward when the workspace head changes, even if the delivering task's repo is unchanged. The tracker maps receipt source heads back to the selected aliases and requires a head for every selected repo before it can identify the workspace revision. It uses the same alias-sorted snapshot label as the gate; a partial head map has no receipt revision. For example, changing `web` while leaving `api` fixed makes an earlier workspace receipt stale; the [revision resolver](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L2441-L2468) uses both heads. This applies to both automated and manual receipts.

For a lane runtime deployment, the target uses that lane's worktree plus sibling repos at the wave bases; a merge deployment uses the recorded or expected merged heads for every repo. This runtime snapshot is distinct from a lane's shell access through `SPEC_RALPH_WS`.

## Recover the run, not the index

**Check attribution is not repair ownership.** The first Verification baseline records all repo bases. The recorder discounts a failure as pre-existing when baseline evidence supports the [failure-signature comparison](../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs#L1-L15) and there are no new signatures; this does not apply to ordinary AC checks. The comparison counts repeated signatures, so repeating an existing failure more times than on the baseline can still be a regression. A capped signature list cannot establish that nothing new failed. For a new Verification failure, the worker can attribute it to the sole changed repo or rerun the command with one changed repo at a time restored to its wave base. If removing that repo's changes removes the new failure, it is named as an introducer; more than one repo can be named. A partial merge or a rerun that can't isolate the cause can yield `inconclusive`. Read `attribution` in the merge record, repair task or report as a diagnostic. If a check runs in `web` but points to an `api` change, the check-fix task still belongs to `web`.

**Repair missing branches before treating their checks as regressions.** A conflict produces a repair task in the branch's repo. Acceptance merge checks normally wait for their delivering work to land. If a branch unexpectedly fails to land, a failing acceptance check can be deferred rather than turned into a fix task; required reproduction checks are an exception. A newly failing workspace Verification check can also be deferred while an omitted branch has a pending repair or retry. Later merges retry eligible branches; a repair branch merges before the branch it repairs. If no branch conflicted or failed to merge, current check contracts can require `retry_wave_verification` on the same revision before opening check-fix tasks. The tracker preserves each attempt and allows up to two retries without consuming another implementation wave. If the same revision fails again with the same checks, exit codes and recognized failure lines, it opens repair tasks instead of spending the second retry. Timeouts, unrecognized or capped signatures, and service-connection or other infrastructure failures do not qualify for that shortcut. Follow `impl_status.next` rather than routing a speculative repair.

**Remote movement is not an automatic abort.** At merge recording the tracker observes remotes per repo, including distinct push URLs, without fetching. Unrelated movement is logged without a hold. Movement tied to the run's refs or commits, movement to a locally known non-base commit, or missing verification can hold the whole run. The run stays open and keeps its claims; routing and gating wait for `resolve_remote_hold` with evidence. Use `external_movement` for attributable external changes, `verification_restored` when remote reads work again and the affected ref snapshot matches the pre-outage evidence if available, or `acknowledged_publication` to retain the risk explicitly. Restoring one endpoint requires all currently configured endpoints in that repo to be readable, except for a provably missing local address that was already unreadable at creation and at the last reading. A distinct push URL that was readable at the last observation cannot use that exception, even if it has gone missing again. The [fetch and push recovery regression](../../plugins/spec-workflow/review-tracker/test/remote-restoration-last-reading.test.mjs#L44-L88) covers this case. The tracker preserves the incident and its restored snapshot, but advances the comparison baseline only for the endpoint being resolved, so readings of sibling endpoints are not silently accepted. `resume_remote_held_run` is only for legacy remote-aborted runs and refuses overlapping open builds. See [Recovery](../operations/recovery.md).

**Claims last until close, not until a wave finishes.** Workspace claims are reserved under `state.json.lock` before tracker creation; the index is replaced by rename. Overlapping workspace plans are refused by alias, while disjoint plans can run together. Workspace starts also check for open single-repo trackers in the selected checkouts; single-repo starts under a workspace check live claims by checkout path. A missing tracker gets a five-minute window for in-progress creation. Closed trackers or claims with a tracker still missing after the window are treated as stale on a live-claim check. The close path records final heads, writes the report and saves the closed tracker before refreshing the index to release claims. It does not push. If the refresh fails, the next live-claim check treats claims for the closed tracker as stale. Released claims do not remove old worktrees, which can still block a new run of the same plan. Inspect worktrees before removing them.

`<workspace>/.spec-ralph/state.json` is a discovery index, not the authority for a run's outcome. The authoritative state is `<workspace>/.spec-ralph/runs/<run8>/tracker.json`; the workspace index is refreshed at creation, resume, recorded merge and close, and an index write failure doesn't invalidate the tracker. Don't edit the index to free a repo. For concurrent builds, use the probe to list run IDs, then call `impl_status` for the specific run. Workspace status exposes `repos` keyed by alias with each integration branch and head, rather than a single integration head. Read `next` for human guidance and `next_actions` for structured tool calls with arguments and a `mechanical` flag. A bare wait has no corresponding action. An authorized dispatcher can issue mechanical actions without a live session; authorization does not make gates, remote holds, or other decisions mechanical. If the index and tracker disagree, inspect the tracker and use the run tools; same-plan resume checks the plan hash and can restore a missing entry in the separate tracker-server run index. [Orca](../integrations/orca-panel.md) uses the workspace index to find the newest build tracker for a slug. See [Tracker Runtime](../architecture/tracker-runtime.md) for the server index and tracker boundary.

Workspace and single-repo runs under the same tracker state directory share a separate, locked `ports.json`. Each reservation is a ten-port block; `$SPEC_RALPH_PORT` is its first port. An open tracker retains the reservation while the lane is running, checking, attesting, or interrupted. The allocator normally probes only the starting port, not every port in the block. If probing is disabled or fails, the registry alone decides. If allocation fails, the lane falls back to per-run numbering, which can collide; inspect the run event and the listener before retrying.

## Hand off the integration branches together

After `close_impl_run`, check the workspace index again for released claims. Use the close response's `repos` map to list each alias, checkout, integration branch and final head. In the handoff, include the outcome, report, QA receipts, unresolved work and a short log from **each** repo, not just the checkout where the session started. The heads are the result of one coordinated build, not independently approved releases. `spec-flow` tells the operator to merge the branches in dependency order; any merge into a destination branch, push, or PR is the operator's step, not part of closing the build.

## Focused regression coverage

- The [Rules-2 workspace end-to-end test](../../plugins/spec-workflow/review-tracker/test/build-loop-workspace-e2e.test.mjs#L19-L82) uses fake Docker and scripted executors to exercise two repo-bound lanes, attestation, merge, gate opening, and close without paid lanes. It configures separate `web-api` and `web-web` runtime checks and asserts that both tasks route, the shared merge checks pass, and the run closes as `complete`. It does not assert the per-alias final heads or reread the workspace index to check claim release; those behaviors are implemented in [the close path](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L14204-L14232) and [its index refresh](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L6085-L6120).
