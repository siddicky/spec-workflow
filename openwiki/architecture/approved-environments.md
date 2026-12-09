---
type: architecture
title: Approved Environments and Deployments
description: How spec-workflow approves repository environment recipes, binds builds to a preflight pass, and provisions and cleans up run-owned OrbStack deployments.
tags: [spec-workflow, environment-approval, preflight, OrbStack, deployments]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-09T11:59:42.574Z
sources:
  - id: openwiki-source-559d848f779d36a3516345c2
    resource: repo://plugins/spec-workflow/review-tracker/bin/approve-environment.mjs
  - id: openwiki-source-552a575d1cf79b9b27935e6c
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-environment.mjs
  - id: openwiki-source-e5467a9617a3c3fa7352cdc5
    resource: repo://plugins/spec-workflow/review-tracker/bin/import-environment.mjs
  - id: openwiki-source-e579b167d76480c324eee9e3
    resource: repo://plugins/spec-workflow/review-tracker/server/env-preflight.mjs
  - id: openwiki-source-2aa3f04b18c443c70a627a36
    resource: repo://plugins/spec-workflow/review-tracker/server/environment.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-7901cde0abce7b014956c7d1
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployment-gate-run.test.mjs
  - id: openwiki-source-605e254ad7fab76e8d564446
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployments.test.mjs
  - id: openwiki-source-ffd0dd44d218326b42495323
    resource: repo://plugins/spec-workflow/review-tracker/test/deployment-snapshot-approved-setup.test.mjs
  - id: openwiki-source-b360f423ed7a5c92997530d1
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-import-provenance.test.mjs
  - id: openwiki-source-abe1bee3581ba6d068c63c8f
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-import.test.mjs
  - id: openwiki-source-efc3861f05f5a4bcda1147e1
    resource: repo://plugins/spec-workflow/skills/spec-environment/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-12-09T11:59:42.574Z" }
---

# Approved Environments and Deployments

A recipe approval, a build preflight pass, and a ready deployment answer different questions: **which recipe bytes may run**, **whether those bytes work for this build's inputs**, and **whether this particular snapshot is serving traffic**. None substitutes for the next.

## Obtain and approve a recipe

The local recipe is `.spec-ralph/environment.json` in the main checkout. A linked worktree shares that recipe location, not the main checkout's source revision. The recipe selects a `base_branch`, declares inline `compose` and the `services` that must come up, and can declare host `setup_cmds`, `tools`, and `secret_files`. Keep it untracked. Approval records live outside the checkout in tracker state (`REVIEW_TRACKER_STATE_DIR`, default `${XDG_STATE_HOME:-~/.local/state}/review-tracker`) and bind the checkout to the SHA-256 of the exact file bytes. Even a whitespace edit makes the current bytes unapproved.

| Entry point | What it does |
| --- | --- |
| `/spec-environment` | Surveys the repo, shows the full recipe and its host commands, and writes only on the operator's **Write it** answer. Static `check-environment.mjs` validates without executing recipe commands or starting services. The skill then trials the displayed hash via `--trial --expect <sha8>`; `--trial --expect <sha8> --approve` records approval only after a full pass and a hash recheck. A plain trial writes neither an approval nor a build preflight pass. Workspace trials test the combined model; a failing member prevents approval of the batch. |
| `approve-environment.mjs <repo>` | Operator path for a hand-written or imported recipe. It validates and displays the recipe path, services, host commands, secret paths, and digest, then requires the exact eight-character prefix on a terminal. It does not run a trial. The prompt is a deliberate confirmation, not proof of operator identity; the writer re-reads the recipe before recording the hash. |
| `import-environment.mjs <repo> --from <source>` | Copies recipe bytes from another checkout sharing a Git root commit, replacing only the top-level `base_branch` literal with the target's current branch. It refuses a detached target, an existing or tracked target recipe, or a target approval record. It leaves the source untouched, does not read or copy source secrets, and records import provenance, not approval. Supply missing secret files separately on the target before trialling. |

Author or revise outside a build. Do not change the recipe to get a failing lane through, or approve a new one from a build. A reapproval of different bytes is not a way to resume a build pinned to the old hash. See the [environment skill](../../plugins/spec-workflow/skills/spec-environment/SKILL.md) for the operator workflow and [verification maps](../workflows/verification-maps.md) for separately credited feature procedures.

## Preflight and build creation

`preflight_impl_run` refuses unapproved recipes before executing their commands. It makes detached temporary worktrees at the checked base commits, copies named secrets into them for host use, runs setup and tool probes, then starts one deployment to check service readiness and, when configured, mapped Verification commands. Cleanup is part of the result, not an afterthought. The build checkout is not used as a scratch tree.

A pass is tied to the recipe hash, base commit, `path_env`, and exact repo set. Where Verification preflight applies, the match also covers the plan, proof mappings, timeouts, and recorded baselines. Each preflight reserves a new generation per repo before checking; only the current generation can publish a pass. An older overlapping preflight cannot authorize a later build, and a successful `create_impl_run` consumes the pass. Rerun preflight after changing its inputs or after a failed or superseded attempt.

```mermaid
sequenceDiagram
    participant Op as Operator
    participant Check as Environment CLI
    participant Tracker as Build tracker
    participant PF as Environment preflight
    participant Store as Deployment store
    participant Docker as OrbStack Compose
    Op->>Check: Check and trial the expected recipe hash
    Check->>PF: Trial without requiring approval
    PF->>Store: Start from temporary worktrees
    Store->>Docker: Build and wait for services
    PF->>Store: Stop the trial deployment
    Check->>Check: On full pass with approve, record exact hash
    Op->>Tracker: preflight_impl_run
    Tracker->>PF: Check approved recipes and build inputs
    PF->>Store: Start, probe, and stop preflight deployment
    PF-->>Tracker: Return environment results
    Tracker->>Tracker: Publish pass for current generation
    Op->>Tracker: create_impl_run
    Tracker->>Tracker: Match and consume pass, pin recipe hashes
    Tracker->>Store: Start lane or gate target with pinned environment
    Store->>Docker: Start isolated project from snapshot
    Op->>Tracker: stop_deployment with run and deployment IDs
    Tracker->>Store: Stop owned deployment
    Store->>Docker: Remove project resources
```
*The skill trial and build preflight use the same deployment machinery, but only the build preflight publishes the pass consumed at creation. The diagram shows the successful path.*

## Choose the recipe and provision the snapshot

- **New-rules builds** resolve recipes at the checkouts where the build was created, not from recipe files in lane worktrees. A wave-gate review inherits the new-rules parent build's recipe locations and pinned environment hash while deploying the gate's own source target. Missing approval or a differently reapproved environment prevents startup; there is no Compose override.
- **Standalone reviews and legacy builds** use approved recipes if available. Only when none of the target repos has a currently approved recipe can these contexts use their legacy run recipe or Compose discovery. Once any workspace member has approval, a missing approval in another member or a merge conflict is a refusal, not a fallback.
- **Workspaces** merge the inline models, resolve each repo's paths relative to its snapshot directory, and reject duplicate resource names rather than picking a winner. The environment digest is SHA-256 over the sorted `alias:hash` lines joined with newlines. A single-repo deployment uses the recipe hash directly. Deployment receipts carry the environment digest so proof from a different recipe cannot satisfy a pinned build.

The deployment store copies the selected target's files and verifies the snapshot against the target fingerprint. Trial and preflight use clean base worktrees; the general snapshotter reads tracked and non-ignored untracked files from its target, not `git archive` of HEAD. It omits tracker metadata, declared secret paths and arbitrary ignored worktree files. Approved setup can deliberately contribute ignored outputs (for example, an installed executable): preflight inventories them before tools run, while other approved deployments run the approved setup in a clean scratch tree. Neither an existing lane cache nor a lane's edited recipe determines that output; setup extras do not change the target fingerprint.

`secret_files` are inputs to host commands, not container provisioning inputs. Their paths are excluded from snapshots and cannot be referenced by the approved Compose model. This is a file boundary, not a sandbox for host setup commands: review the commands before approving and keep failure logs private. Use inline Compose with test values, snapshot-local paths and read-only binds; use named volumes or tmpfs for container writes. Compose runs in the `orbstack` context without the checkout's `.env`; published ports are rewritten to loopback.

## Readiness, ownership, and recovery

Each deployment is a separate Compose project stored under its run and deployment IDs. Startup builds and waits (`up --build --wait`, with a 120-second readiness timeout inside the startup budget), then checks that every listed service has running containers and that any reported health is `healthy`. Startup failure attempts teardown and is not a ready deployment. `get_deployment_status` lists current and historical deployments and can show recent service logs for a ready deployment.

`stop_deployment` takes the owning `run_id` and `deployment_id`. It tears down the Compose project, including volumes, orphans, and local images, then drops the snapshot while retaining metadata and evidence. It refuses to interrupt startup while the recorded owner process is still alive. If teardown fails, Compose state is retained for retry, including across a tracker restart; use the IDs in the failure result, also for a failed preflight cleanup. See [recovery](../operations/recovery.md) and [tracker runtime](tracker-runtime.md).

Focused regression coverage includes [approved setup versus worktree setup](../../plugins/spec-workflow/review-tracker/test/deployment-snapshot-approved-setup.test.mjs), [trial and approval checks](../../plugins/spec-workflow/review-tracker/test/environment-check.test.mjs), [preflight invalidation](../../plugins/spec-workflow/review-tracker/test/env-preflight.test.mjs), and [gate deployment hash binding](../../plugins/spec-workflow/review-tracker/test/approved-deployment-gate-run.test.mjs). For the consuming workflows, see [build waves](../workflows/build-waves.md) and [PR review](../workflows/pr-review.md).
