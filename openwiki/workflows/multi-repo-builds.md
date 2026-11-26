---
type: workflow
title: Workspace and Multi-Repo Builds
description: How workspace scope controls plan ownership, check routing, approved deployments, and wave recovery across Git repositories.
tags: [workspace, multi-repo, builds, verification, recovery]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-26T19:28:40.996Z
sources:
  - id: openwiki-source-f200388190fe6e2eadc65f34
    resource: repo://orca-plugin/lib/read-state.mjs
  - id: openwiki-source-42f793cd665ef55d39602bce
    resource: repo://plugins/spec-workflow/review-tracker/bin/lane-iter.mjs
  - id: openwiki-source-493013bb844a0353f5b9c092
    resource: repo://plugins/spec-workflow/review-tracker/bin/wave-merge.mjs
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
  - id: openwiki-source-7901cde0abce7b014956c7d1
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployment-gate-run.test.mjs
  - id: openwiki-source-bbc0ecd595e2b112170049db
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployment-workspace-union.test.mjs
  - id: openwiki-source-69e7c164ca116ce427fc07c4
    resource: repo://plugins/spec-workflow/review-tracker/test/environment.test.mjs
  - id: openwiki-source-886a34dc9e6c486a418ec29f
    resource: repo://plugins/spec-workflow/review-tracker/test/remote-ref-scope.test.mjs
  - id: openwiki-source-341c7bfdec72563f8474c96d
    resource: repo://plugins/spec-workflow/review-tracker/test/test-workspace.sh
  - id: openwiki-source-60aaec09ac2d85756feeb7a9
    resource: repo://plugins/spec-workflow/skills/spec-flow/scripts/workspace_info.mjs
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-26T19:28:40.996Z" }
---

A workspace build has **one plan and one run**, not a build per checkout. Each task changes one repo and each repo has its own integration branch. The wave merges those branches into a workspace-shaped tree, runs checks against that tree, and records one gate decision for the combined revision.

## Pick the scope before writing the plan

Mark the workspace root with `.spec-workspace.json`, for example `{"id":"acme","repos":{"sdk":"packages/sdk"}}`. The root need not be a Git repo. Discovery walks up from the supplied path to the nearest marker. Eligible non-hidden immediate children that are Git roots are discovered under their directory names. The `repos` map adds deeper roots or overrides a mapping by alias; it doesn't remove an existing alias merely because another one points at the same checkout. Use one stable alias per checkout in a plan. Mapped paths are resolved against the workspace, must stay inside it, and must be Git roots. A workspace build refuses nested repos among the selected roots.

Run the read-only [workspace probe](../../plugins/spec-workflow/skills/spec-flow/scripts/workspace_info.mjs) with a target path and optionally `--plan <plan.md>`. It reports aliases, the containing repo, indexed open builds and reviews, and unknown, held, nested, or tracked-dirty plan repos. Without a marker it can suggest a root from sibling repos; it doesn't make one. A marker above the current repo doesn't make every plan a workspace plan.

| Artifact | Single repo | Workspace |
| --- | --- | --- |
| Spec and plan | `<repo>/.claude/specs/` | `<workspace>/.claude/specs/` |
| Plan review | Repo-scoped review state | `<workspace>/.spec-ralph/reviews/<slug>/review-run/` in the standard workflow; registered under `reviews` in `state.json` |
| Implementation tracker, report and worktrees | `<repo>/.spec-ralph/`; current single-repo lane, wave and gate output is under `<repo>/.spec-ralph/<run8>/` | All build artifacts under `<workspace>/.spec-ralph/runs/<run8>/`; `<workspace>/.spec-ralph/state.json` indexes the runs and claims |

Use `/spec-ralph <plan> --workspace <root>` for a workspace plan. The skill can discover the root above the plan when the flag is omitted; the tracker requires exactly one of `workspace` (the marked root itself) and `repo`. `## Repos` is required for the former and refused for the latter. The tracker refuses `light: true` for workspace builds; this is separate from the review scope a wave gate may select later. See [Plan Review](plan-review.md) for the preceding stage.

## Give work and checks explicit homes

- **Work:** `## Repos` lists aliases, not paths; list only the repos the plan changes. Every numbered step has `Repo: <alias>` and repo-relative `Files:` paths. Split a contract change into one step per repo and use `Depends on` to order it across repos. A dependency must have landed or been skipped before its dependent can route; file overlap is keyed by repo and path, so `api:src/index.ts` doesn't block `web:src/index.ts`. `Builds on:` paths are checked against the step repo's base or files declared by dependencies in that same repo.
- **Checks:** An acceptance criterion (AC) check runs in the repo named by its `[alias]` tag, otherwise in the repo shared by its delivering steps, otherwise in the plan's sole repo if there is one. If none applies, a tag is required. Runnable `## Verification` bullets have no delivering steps to infer from, so tag them in a plan with several repos. Tag `## Protected paths` and `## Test paths` globs with `[alias]` (or use `alias:glob`) to limit them; untagged globs apply to every selected repo.
- **Timing and identity:** An AC check is lane-local only when one step delivers it and it runs in that step's repo. Otherwise it's a merge check. Stored commands use `SR_REPO=<alias>` for both routing and identity: `SR_REPO=api npm test` and `SR_REPO=web npm test` are different checks. Use `$SPEC_RALPH_WS/<repo-relative-directory>/…` to read another checkout, not the alias unless it is also the directory name. A lane works in its own worktree; the variable points at `_merge`, which may not be populated before the first merge and never includes that lane's unmerged branch. Put checks that need both sides' new code at merge time (for example, an AC delivered by both steps). The parser classifies by delivering steps and check repo, not by looking for `$SPEC_RALPH_WS` in the command.

## Start one build and merge one workspace per wave

Creation checks the approved plan and each selected repo for tracked changes and worktrees left by an earlier run of the same plan slug. It reserves the selected aliases together and records a base commit and remote-ref snapshot per repo. Each repo gets its own `spec-ralph/<slug>-<run8>/integration` branch from its own base. The branch name is shared; the refs and commits are not.

```mermaid
flowchart TD
    PLAN["Approved workspace plan"] --> ROUTE["Route tasks by repo and dependencies"]
    ROUTE --> API["API lanes and local checks"]
    ROUTE --> WEB["Web lanes and local checks"]
    API --> APIM["API integration worktree"]
    WEB --> WEBM["Web integration worktree"]
    APIM --> TREE["One merged workspace with all selected repos"]
    WEBM --> TREE
    TREE --> CHECKS["Run checks in their designated repo"]
    CHECKS --> RECORD["Record merge results and heads"]
    RECORD --> NEXT{"What can proceed?"}
    NEXT -->|Remote hold| HOLD["Resolve remote hold with evidence"]
    HOLD --> NEXT
    NEXT -->|Verification retry| CHECKS
    NEXT -->|Gate ready| GATE["One wave gate on the combined snapshot"]
```
*Figure: Repo-bound lanes converge at the wave merge; checks and the gate assess the combined workspace rather than independent repo releases.*

When lanes are terminal, `assign_wave_merge` writes one manifest with **every selected repo**, even those without a lane in the wave. The worker prepares `worktrees/_merge/<relative-repo-directory>`, captures the initial Verification baseline when needed, merges eligible lanes in each repo, then runs setup and checks. Checks run in their designated worktrees with `SPEC_RALPH_WS` set to `_merge`. A conflicting lane is aborted and recorded without stopping the other merges; a failed post-merge setup instead restores **all** integration refs to their pre-merge heads and leaves verification unrun.

`record_wave_merge` stores per-repo bases and heads. `open_wave_gate` uses one persistent gate run for the build: the wave snapshot combines the heads in alias order (hashing the combined label when long), and the gate sees the repo diffs together. Reviewers can judge a cross-repo contract on that combined revision. An unchanged wave with no carried finding still records a gate outcome but needn't open a review cycle. A finding's fix and check go in one repo: specify `finding_repos` or a bundle repo, or let the tracker infer it from the finding's workspace-relative file reference or the only repo. If it can't infer an owner, bind the task in `route_wave` before it can run. `resolve_task` cannot hand work to a task in another repo. See [Build Waves](build-waves.md) for routing and gate mechanics.

## Deploy the approved recipe union

For a new rules-2 build, every selected repo needs an approved environment recipe and must be checked out at the tip commit of its recipe's `base_branch`. Setup comes from the recipe, not `setup_cmds`; `runtime.recipe` and `runtime.compose_file` aren't accepted. The request needs runtime coverage (an automated check, manual procedure, or explicit `unprovable` reason) for each required claim. Run `preflight_impl_run` with the same arguments before creating the build. It checks secret files, setup and tool commands in temporary detached worktrees, starts **one** deployment on the approved bases and checks each listed service, then stops it and removes the worktrees. A full pass is recorded per repo against the recipe hash, base commit, `path_env` and checkout set. Starting a new preflight clears the previous records for its request; successful creation consumes them.

The [recipe union](../../plugins/spec-workflow/review-tracker/server/environment.mjs#L359-L504) puts the repos' Compose models in one project. It rebases supported relative host paths (such as local build contexts, bind sources and `env_file`) under the repo's actual workspace directory. Relative paths that escape the repo, external Compose includes or file-backed `extends`, and duplicate names within services, networks, volumes, secrets or configs are errors, not overrides. If any repo in a deployment target has an approved recipe, neither a missing approval in another repo nor a union error permits fallback to inline Compose or discovery. Legacy targets with no approved recipe may still use discovery; new rules-2 builds may not.

The build pins the per-alias recipe hashes; the workspace environment hash is SHA-256 over sorted `alias:hash` lines. Deployment reads approvals from the original checkouts, not from a lane's edits, and the gate inherits the parent build's pinned environment. Re-approving different content calls for a new build rather than silently changing the existing one. Runtime receipts count only for the right target revision and approved environment hash. For a lane runtime deployment, the target uses that lane's worktree plus sibling repos at the wave bases; a merge deployment uses the recorded or expected merged heads for every repo. This runtime snapshot is distinct from a lane's shell access through `SPEC_RALPH_WS`.

## Recover the run, not the index

**Check attribution is not repair ownership.** The first Verification baseline records all repo bases. The recorder discounts a failure as pre-existing when baseline evidence supports the failure-signature comparison and there are no new signatures; this does not apply to ordinary AC checks. For a new Verification failure, the worker can attribute it to the sole changed repo or rerun the command with one changed repo at a time restored to its wave base. If removing that repo's changes removes the new failure, it is named as an introducer; more than one repo can be named. A partial merge or a rerun that can't isolate the cause can yield `inconclusive`. Read `attribution` in the merge record, repair task or report as a diagnostic. If a check runs in `web` but points to an `api` change, the check-fix task still belongs to `web`.

**Repair missing branches before treating their checks as regressions.** A conflict produces a repair task in the branch's repo. AC checks wait for their delivering work to land; a newly failing workspace Verification check can also be deferred when a repo was left out and its repair or failed branch is still pending. Later merges retry eligible branches; a repair branch merges before the branch it repairs. On a conflict-free merge with a failing check, current check contracts can require `retry_wave_verification` on the same revision (up to two retries, without consuming an implementation wave) before generating check-fix tasks. Follow `impl_status.next` rather than routing a speculative repair.

**Remote movement is not an automatic abort.** At merge recording the tracker observes remotes per repo, including distinct push URLs, without fetching. Unrelated movement is logged without a hold. Movement tied to the run's refs or commits, movement to a locally known non-base commit, or missing verification can hold the whole run. The run stays open and keeps its claims; routing and gating wait for `resolve_remote_hold` with evidence. Use `external_movement` for attributable external changes, `verification_restored` when remote reads work again and the affected ref snapshot matches the pre-outage evidence if available, or `acknowledged_publication` to retain the risk explicitly. Resolution preserves the incident. `resume_remote_held_run` is only for legacy remote-aborted runs and refuses overlapping open builds. See [Recovery](../operations/recovery.md).

**Claims last until close, not until a wave finishes.** Workspace claims are reserved under `state.json.lock` before tracker creation; the index is replaced by rename. Overlapping workspace plans are refused by alias, while disjoint plans can run together. Workspace starts also check for open single-repo trackers in the selected checkouts; single-repo starts under a workspace check live claims by checkout path. A missing tracker gets a five-minute window for in-progress creation. Closed trackers or claims with a tracker still missing after the window are treated as stale on a live-claim check. The close path records final heads, writes the report and releases the run's claims; it does not push. Released claims do not remove old worktrees, which can still block a new run of the same plan. Inspect worktrees before removing them.

`state.json` is a discovery index, not the authority for a run's outcome. The tracker is authoritative; the workspace index is refreshed at creation, resume, recorded merge and close, and an index write failure doesn't invalidate the tracker. Don't edit the index to free a repo. If the board and tracker disagree, inspect the tracker and use the run tools; same-plan resume checks the plan hash and can restore a missing entry in the separate tracker-server run index. [Orca](../integrations/orca-panel.md) uses the workspace index to find the newest build tracker for a slug. See [Tracker Runtime](../architecture/tracker-runtime.md) for the server index and tracker boundary.

Concurrent runs also share a separate, locked `<tracker state dir>/ports.json` for lane port blocks. Reservations are reclaimed based on the owning tracker and lane, and the allocator normally probes the block's starting port for an existing listener. If allocation fails, the lane falls back to per-run numbering, which can collide; inspect the run event and the listener before retrying.

## Focused regression coverage

- [Workspace integration harness](../../plugins/spec-workflow/review-tracker/test/test-workspace.sh) exercises plan parsing, claims and closure, two waves with a cross-repo check, conflict deferral, check attribution versus task ownership, and port allocation across runs.
- [Environment merge tests](../../plugins/spec-workflow/review-tracker/test/environment.test.mjs#L329-L349) cover path rebasing, collisions and deterministic hashing. The [workspace review deployment test](../../plugins/spec-workflow/review-tracker/test/approved-deployment-workspace-union.test.mjs) checks that supplying a Compose file cannot bypass conflicting approved recipes; the [gate deployment test](../../plugins/spec-workflow/review-tracker/test/approved-deployment-gate-run.test.mjs#L112) covers refusal after re-approval changes a parent workspace build's recipe hash.
- [Remote ref scope tests](../../plugins/spec-workflow/review-tracker/test/remote-ref-scope.test.mjs) distinguish unrelated changes from changes that hold the run and from unavailable verification.
