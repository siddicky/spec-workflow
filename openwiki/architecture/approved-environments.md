---
type: architecture
title: Approved Environments and Local Proof
description: How spec-workflow approves recipes and read-only host mounts, qualifies builds in preflight, and deploys run-owned OrbStack snapshots. Explains required local proof coverage, which receipts qualify, and what the close report records.
tags: [spec-workflow, environment-approval, preflight, OrbStack, deployments, runtime-proof]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-24T22:24:01.872Z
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
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-69f1926ef5628a81ab93e133
    resource: repo://plugins/spec-workflow/review-tracker/server/runtime-proof-batch.mjs
  - id: openwiki-source-7901cde0abce7b014956c7d1
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployment-gate-run.test.mjs
  - id: openwiki-source-605e254ad7fab76e8d564446
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployments.test.mjs
  - id: openwiki-source-86042325bdeff8653cc40b60
    resource: repo://plugins/spec-workflow/review-tracker/test/claim-check-ceiling.test.mjs
  - id: openwiki-source-cb0b11df169ec97a04746b69
    resource: repo://plugins/spec-workflow/review-tracker/test/claim-check-output-tail.test.mjs
  - id: openwiki-source-91c7a8852a7da4bded7d0bdb
    resource: repo://plugins/spec-workflow/review-tracker/test/claim-check-unknown-deployment.test.mjs
  - id: openwiki-source-9871435f4473db7079b38308
    resource: repo://plugins/spec-workflow/review-tracker/test/container-memory-preflight.test.mjs
  - id: openwiki-source-039c240340145cf189e8d6ee
    resource: repo://plugins/spec-workflow/review-tracker/test/env-preflight-direct-stop-retry.test.mjs
  - id: openwiki-source-8d53f459267d98c4950a03cd
    resource: repo://plugins/spec-workflow/review-tracker/test/env-preflight.test.mjs
  - id: openwiki-source-cbb86eef78984002a0315209
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-check.test.mjs
  - id: openwiki-source-686b584176e27c42c6ccdde8
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-host-mounts-build.test.mjs
  - id: openwiki-source-b360f423ed7a5c92997530d1
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-import-provenance.test.mjs
  - id: openwiki-source-abe1bee3581ba6d068c63c8f
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-import.test.mjs
  - id: openwiki-source-a03151b678f5b6dadc99332d
    resource: repo://plugins/spec-workflow/review-tracker/test/finding-claim-replay.test.mjs
  - id: openwiki-source-b3796fcff5ecb7b77fa51979
    resource: repo://plugins/spec-workflow/review-tracker/test/preflight-policy.test.mjs
  - id: openwiki-source-a013ab626b658be44cc0c0a2
    resource: repo://plugins/spec-workflow/review-tracker/test/proof-report.test.mjs
  - id: openwiki-source-b72e1333f498bbcc64fe080e
    resource: repo://plugins/spec-workflow/review-tracker/test/reach-f034-replay.test.mjs
  - id: openwiki-source-2fe1d2066591a4d3d8f25112
    resource: repo://plugins/spec-workflow/review-tracker/test/verification-container-delta-merge.test.mjs
  - id: openwiki-source-efc3861f05f5a4bcda1147e1
    resource: repo://plugins/spec-workflow/skills/spec-environment/SKILL.md
generated: { by: "openwiki/0.11.0", at: "2026-12-24T22:24:01.872Z" }
---

# Approved Environments and Local Proof

A recipe approval, a build preflight pass, and a ready deployment answer different questions: **which recipe bytes may run**, **whether those bytes work for this build's inputs**, and **whether this particular snapshot is serving traffic**. None substitutes for the next.

## Obtain and approve a recipe

The local recipe is `.spec-ralph/environment.json` in the main checkout. A linked worktree shares that recipe location, not the main checkout's source revision. The recipe selects a `base_branch`, declares inline `compose` and the `services` that must come up, and can declare host `setup_cmds`, `tools`, and `secret_files`. Keep it untracked. Approval records live outside the checkout in tracker state (`REVIEW_TRACKER_STATE_DIR`, default `${XDG_STATE_HOME:-~/.local/state}/review-tracker`) and bind the checkout to the SHA-256 of the exact file bytes. Even a whitespace edit makes the current bytes unapproved.

| Entry point | What it does |
| --- | --- |
| `/spec-environment` | Surveys the repo, shows the full recipe and its host commands, and writes after **Write it** is selected (by the operator, or automatically in auto mode if there are no host mounts). Static `check-environment.mjs` validates without executing recipe commands or starting services. The skill then trials the displayed hash via `--trial --expect <sha8>`; `--trial --expect <sha8> --approve` records approval only after a full pass and a hash recheck. A plain trial writes neither an approval nor a build preflight pass. Workspace trials test the combined model and take an `alias:prefix` for each member. A failing trial or a hash mismatch at the post-trial recheck prevents any approval writes. The subsequent writes are sequential, not transactional: if a later write fails, the result lists the members already approved. |
| `approve-environment.mjs <repo>` | Operator path for a hand-written or imported recipe. It validates and displays the recipe path, services, host commands, secret paths, and digest, then requires the exact eight-character prefix on a terminal. It does not run a trial. The prompt is a deliberate confirmation, not proof of operator identity; the writer re-reads the recipe before recording the hash. |
| `import-environment.mjs <repo> --from <source>` | Copies recipe bytes from another checkout sharing a Git root commit, replacing only the top-level `base_branch` literal with the target's current branch. It refuses a detached target, an existing or tracked target recipe, or a target approval record. It leaves the source untouched, does not read or copy source secrets, and records import provenance, not approval. Supply missing secret files separately on the target before trialling. |

### Opt in to read-only host mounts

By default, containers use the snapshot, not live host files. At the operator’s request, `host_mounts.binds` can name a `source`, `service`, and `target`; `host_mounts.secrets` instead names a `file` already listed in `secret_files`, plus its `service` and `target`. The Compose model itself names neither source. A bind source must be an existing regular file or directory, absolute or relative to the main checkout (no `~`). It cannot be inside or contain the repo, contain the home directory, or overlap tracker state or protected container-engine paths. Targets must be normalized absolute paths below `/`, outside `/spec-ralph`, and cannot duplicate a mount target in that service. Mounted secrets must be regular files no larger than 4 MiB when present.

The skill shows each resolved path and what it exposes and asks before writing or approving a mount, even in auto mode. Ask again before adding or changing a mount during repairs. Trial approval requires `--allow-host-mounts` after the operator agrees to the warnings; without it, `--trial --approve` stops before running. A plain trial can still mount the files. Manual approval displays the same warnings before asking for the hash prefix. Import refuses recipes with a `host_mounts` key; author the target recipe separately.

Approval pins the exact recipe bytes **and where each mount resolves**, not the contents. Approval recording rechecks the resolved paths, and later approval lookup refuses a path that resolves elsewhere even if the bytes did not change. Every deployment using the recipe, including trial, lanes, merge, gate, and PR review, can read the mounted files for its services. Read-only does not prevent code, including reviewed PR code, from sending the contents over the network. Do not treat live mounted contents as part of the approved snapshot.

A recipe trial tests whether setup can be repeated, not just whether it works in a fresh checkout. If all setup commands pass on the first run in a repo, the trial reruns them in order in that same detached worktree, before running tools. A failed `setup_rerun` row names the command and blocks trial approval. Build preflight does not perform this second run. Lanes rerun setup after a failed iteration, so fix the command to tolerate outputs that already exist. If the command calls a repo-owned script or package task, flag it for the operator rather than rewriting it during recipe repair.

For trial failures, inspect only the tail of the log named by the failed item. Report the command and the diagnosis, not the log text: host setup can print secrets. Do not copy the output into chat or another file, or open ignored env files or declared secrets while surveying or repairing a recipe.

Before the first trial, classify any listed service that neither builds from nor binds the snapshot. A third-party backing image is fine; a service running repo code must build from or bind the snapshot, not use a host-built tag. Auto mode classifies known backing images but asks about ambiguous services. `--no-auto` overrides saved auto mode. Auto mode still shows the draft, requires the trial, and stops for active plan mode, unavailable OrbStack, an open build, or a tracked recipe. It asks after five failed repair rounds or before dropping a service, tool, or setup command or adding a secret file. It never invokes the manual approval CLI.

Author or revise outside a build. Do not change the recipe to get a failing lane through, or approve a new one from a build. A reapproval of different bytes is not a way to resume a build pinned to the old hash. See the [environment skill](../../plugins/spec-workflow/skills/spec-environment/SKILL.md) for the operator workflow and [verification maps](../workflows/verification-maps.md) for separately credited feature procedures.

## Map local proof before creating a build

Rules 2 requires a proof disposition for every acceptance criterion, pin, Verification command, and step that lacks a criterion of its own. Use the task ID (`T-n`) for a step with no mapped criterion or one covered only by criteria shared across steps. This coverage is mandatory even without `require_runtime_coverage`.

Map each item to an automatic `runtime.checks` entry, an operator-run `runtime.manual_checks` procedure, or an `unprovable` reason recorded at creation. An unprovable reason documents what local proof cannot show; it is not a passing check and does not waive a Verification obligation’s host check.

## Preflight and build creation

`preflight_impl_run` refuses unapproved recipes before executing their commands. For new-rules builds, each checkout's HEAD must equal the tip of the recipe's local `base_branch`. Preflight makes detached temporary worktrees at the checked commits, copies named secrets into them for host use, and runs setup and tool probes. It starts one deployment for service readiness, then checks runtime prerequisites and, under the probing policy, mapped Verification obligations. Cleanup is part of the result. The build checkout is not used as a scratch tree.

Before startup, preflight uses OrbStack VM memory and running-container stats to estimate how much memory remains. Less than 4 GiB of estimated headroom or running Encore `sqldb-*-test` containers produce a warning, not a failed row. The diagnostic never removes containers; if Docker cannot answer, preflight omits the diagnostic. Actual service readiness and cleanup failures still block the pass.

- **Prerequisites** check the deployed environment without running the claim command. Declare readable files and executables on the check, with optional executable versions. The tracker also looks up a bare command name from `argv[0]` when prerequisites are declared. It deduplicates probes by service and prerequisite; a failed probe blocks the pass, while an undeclared set is reported as `unknown` without blocking. This applies to configured runtime and manual checks, even when Verification probing is bypassed.
- **Verification** probes active mapped commands on the base. A result can be `ready`, `baseline-captured` for a recognized failure on the base, or `blocked`. An active obligation without a container check can be ready if covered by a manual procedure or operator reason. Deferred obligations with missing named paths or no check definition are not probed; otherwise preflight checks executability, not whether the future feature passes. A blocked obligation prevents a pass; a deferred one is not completion evidence.
- **Policy** defaults to probing for new-rules builds. An operator can skip Verification probes with `preflight_verification: false` and a nonempty `preflight_bypass_reason`. Creation must use the same probing policy as preflight. The bypass does not waive approval, setup, readiness, prerequisite probes, cleanup, or later proof requirements. The run records the bypass and reason, and adopts no container baseline; a later red-on-base check cannot earn container delta credit without one. Legacy rules are a separate compatibility path, not a way to request bypass for a new build.

A pass matches the current generation, approved recipe hash, base commit, `path_env`, exact repo set, and probing policy. When Verification is probed or prerequisites are declared, the match also binds the plan, proof mappings and timeouts, and the baseline file digest when captured under the probing policy. Before publishing, the tracker rechecks approved hashes and HEADs. Each preflight reserves a new generation per repo before checking; only the current generation can publish, and a workspace attempt superseded in any member rolls back the pass records it wrote. Successful `create_impl_run` consumes the pass and pins each recipe hash. Under the probing policy, it copies the captured container baselines into run state; later checks read that copy rather than a file another preflight can overwrite. Rerun preflight after changing its inputs or after a failed or superseded attempt.

```mermaid
sequenceDiagram
    participant Op as Operator
    participant Check as Environment CLI
    participant Tracker as Build tracker
    participant PF as Environment preflight
    participant Store as Deployment store
    participant Docker as OrbStack Compose
    alt Trial approval
        Op->>Check: Validate recipe and supply expected hash
        opt Trial approval with host mounts
            Op->>Check: Explicitly consent with allow-host-mounts
        end
        Check->>PF: Trial without requiring approval
        PF->>PF: Run setup in detached worktrees
        opt All first-run setup commands pass in a repo
            PF->>PF: Rerun setup in the same worktree before tools
        end
        PF->>Store: Start from temporary worktrees
        Store->>Docker: Build if needed and wait for services
        PF->>Store: Stop the trial deployment
        Check->>Check: With approve and full pass, recheck and record hash and resolved paths
    else Manual CLI approval
        Op->>Check: Confirm the displayed hash prefix on a terminal
        Check->>Check: Recheck and record hash and resolved paths without trial
    end
    Op->>Tracker: preflight_impl_run
    Tracker->>Tracker: Reserve generations and validate build inputs
    Tracker->>PF: Qualify approved recipes at checked base commits
    PF->>PF: Copy host secrets, run setup and tools in detached worktrees
    PF->>Store: Start snapshot and check service readiness
    PF->>Store: Probe declared runtime prerequisites
    opt Verification probing enabled
        PF->>Store: Probe mapped Verification commands
    end
    PF->>Store: Stop preflight deployment
    alt Checks and cleanup pass
        PF-->>Tracker: Return results and any baseline captures
        Tracker->>Tracker: Recheck hashes and HEADs, publish only for current generations
    else Teardown fails
        PF-->>Tracker: Return failure and deployment IDs
        Op->>Tracker: Retry stop_deployment with returned IDs
        Tracker->>Store: Retry teardown from retained state
    else Other checks fail
        PF-->>Tracker: Return failure without a pass
    end
    opt Current matching preflight pass
        Op->>Tracker: create_impl_run
        Tracker->>Tracker: Match policy and inputs, pin hashes, adopt baselines if probing
        Tracker->>Tracker: Consume pass on successful creation
        Op->>Tracker: start_deployment for the requesting run and target
        Tracker->>Tracker: Check approval and mount resolution at build checkout
        Tracker->>Tracker: Match pinned recipe hash
        Note over Tracker: A wave gate inherits the parent's recipe pin, not its deployment
        Tracker->>Store: Start under the requesting run ID from that run's source target
        Store->>Store: Validate Compose against snapshot
        opt Declared host mounts
            Store->>Store: Recheck paths and inject read-only binds
        end
        Store->>Docker: Start isolated project from snapshot
        Op->>Tracker: run_claim_check on the ready deployment
        Tracker->>Store: Look up the deployment under the requested run
        alt Deployment belongs to another run or is unknown
            Store-->>Tracker: Refuse and suggest start_deployment for the requested run
        else Owned deployment is not ready or lacks exactly one healthy container for the service
            Store-->>Tracker: Refuse without running the check
        else Owned deployment is ready and has one healthy container for the service
            Store->>Docker: Execute the targeted check
            Store-->>Tracker: Persist and return a source-bound receipt
        end
        Op->>Tracker: stop_deployment with run and deployment IDs
        Tracker->>Store: Stop owned deployment
        Store->>Docker: Remove project resources
    end
```
*Approval records the recipe digest, preflight qualifies it for build creation, and each run checks its own deployment to produce source- and environment-bound receipts.*

## Choose the recipe and provision the snapshot

- **New-rules builds** resolve recipes at the checkouts where the build was created, not from recipe files in lane worktrees. A wave-gate review inherits the new-rules parent build's recipe locations and pinned environment hash while deploying the gate's own source target. Missing approval or a differently reapproved environment prevents startup; there is no Compose override.
- **Standalone reviews and legacy builds** use approved recipes if available. Only when none of the target repos has a currently approved recipe can these contexts use their legacy run recipe or Compose discovery. Once any workspace member has approval, a missing approval in another member or a merge conflict is a refusal, not a fallback.
- **Workspaces** merge the inline models, resolve each repo's paths relative to its snapshot directory, and reject duplicate resource names rather than picking a winner. The environment digest is SHA-256 over the sorted `alias:hash` lines joined with newlines. A single-repo deployment uses the recipe hash directly. Deployment receipts carry the environment digest so proof from a different recipe cannot satisfy a pinned build. See [multi-repo builds](../workflows/multi-repo-builds.md) for the workspace workflow.

The deployment store copies the selected target's files and verifies the snapshot against the target fingerprint. Trial and preflight use clean base worktrees; the general snapshotter reads tracked and non-ignored untracked files from its target, not `git archive` of HEAD. It omits tracker metadata, declared secret paths and arbitrary ignored worktree files. Approved setup can deliberately contribute ignored outputs (for example, an installed executable): preflight inventories them before tools run, while other approved deployments run approved setup in a clean scratch tree or reuse the output of an equivalent successful clean run. Neither an existing lane cache nor a lane's edited recipe determines that output; setup extras do not change the target fingerprint.

The tracker’s `setup-cache` is best effort. Reuse requires a recognized lockfile, a known approved environment digest, and readable in-repo secret-file inputs. The key includes recipe and command inputs, secret names and content digests, effective PATH, platform and Node version, target HEAD, and snapshot content. A miss runs setup in scratch; the cache stores generated outputs, not the declared secret files.

`secret_files` are Git-ignored, repo-relative inputs to host commands by default. A missing declared file fails its preflight check. Declared paths are excluded from snapshots and cannot be referenced by the approved Compose model. The explicit exception is `host_mounts.secrets`: the tracker injects the live file as a read-only bind after validating Compose. Trial and build preflight report a `host_mount` row per source. At deployment start the tracker checks existence and resolution again before injecting the binds, without asking Docker to create missing sources. The [build regression](../../plugins/spec-workflow/review-tracker/test/environment-host-mounts-build.test.mjs) covers read-only lane mounts and refusal before startup when a source is repointed.

Mounted-secret redaction is best effort: the tracker masks whole text and JSON string values of at least eight characters. For deployment output it considers current file values and, while available in memory, the values read at startup. Ordinary host binds do not receive this content masking. Keep logs private even with redaction enabled. This is a file boundary, not a sandbox for host setup commands: review the commands before approving and keep failure logs private. Use inline Compose with literal test values. The tracker rejects snapshot-escaping paths in the Compose model and external Compose resources, forces bind mounts read-only, and allows named volumes or tmpfs for container writes. Compose runs in the `orbstack` context with `--env-file /dev/null` rather than loading the checkout's `.env`. The tracker clears fixed host port numbers and binds published ports to `127.0.0.1`.

## Readiness, ownership, and recovery

Each deployment is a separate Compose project stored under its run and deployment IDs. Startup uses `up --wait` with a 120-second readiness timeout inside the startup budget. It adds `--build` when a build service has no reusable image, then checks that every approved listed service has running containers and that any reported health is `healthy`.

Eligible build services get a shared `specwf-img:` tag in the resolved Compose model, not in the approved recipe. The key includes the service name, normalized build configuration, full on-disk context (before `.dockerignore` filtering), any Dockerfile outside that context, file-backed build secret digests, and service platform. Explicit images or pull policies and contexts the tracker cannot fully hash are left alone. If a previously present tag disappears and startup without a build fails, the tracker retries once with a build. Containers, networks, and volumes remain project-scoped; shared images have separate best-effort recency cleanup. Startup failure attempts teardown and is not a ready deployment. `get_deployment_status` lists current and historical deployments and can show recent service logs for a ready deployment.

`stop_deployment` takes the owning `run_id` and `deployment_id`. It tears down the Compose project, including volumes and orphans, and requests removal of local images when a build service lacks a shared tag. Once teardown succeeds, it drops the snapshot but retains metadata and evidence. It refuses to interrupt startup while the recorded owner process is still alive. If teardown fails, Compose state is retained for retry, including across a tracker restart; retry with the `run_id` and `deployment_id` returned in `deployment` by `preflight_impl_run`. A failed preflight stop makes the preflight not ready. The temporary Git worktrees are still removed, but the deployment snapshot and Compose state survive in the running tracker's deployment store, so the same `stop_deployment` tool can retry without the worktrees. The [direct-start regression](../../plugins/spec-workflow/review-tracker/test/env-preflight-direct-stop-retry.test.mjs) exercises this with no `REVIEW_TRACKER_STATE_DIR` override. A successful retry cleans up resources but does not grant a preflight pass; run preflight again before creating the build. See [recovery](../operations/recovery.md) and [tracker runtime](tracker-runtime.md).

## From runtime checks to receipts

A wave gate inherits the build’s recipe, not its deployment. Use a `deployment_id` owned by the `run_id` you pass to `run_claim_check`. If the ID belongs to another run, the refusal names the owner; if no run holds it, the refusal says it was not found in the requested run. Both suggest `start_deployment` for the requested run and list its ready deployment IDs if any exist. A lookup refusal happens before command execution and produces neither a claim receipt nor an `output_tail`. Looking up a specific ID with `get_deployment_status` uses the same ownership check. The [ownership regression test](../../plugins/spec-workflow/review-tracker/test/claim-check-unknown-deployment.test.mjs) covers both a build deployment passed to its gate and an unknown ID.

`run_claim_check` runs against a ready deployment and requires exactly one healthy container for the chosen service. The store reads service state via Compose and inspects image IDs for healthy containers together where possible, matching by container ID and falling back to individual inspections if the results cannot be matched. Concurrent non-batch checks share only an in-flight snapshot; a proof batch retains a successful snapshot for that deployment for the life of the batch. Failed snapshots are not retained.

A check defaults to `timeout_sec: 120`. New build requests default to a 600-second `claim_check_ceiling_sec`; set an explicit ceiling (120–86,400 seconds) in preflight and creation for longer configured checks. This is separate from the host `check_timeout_sec`; the ceiling is part of the preflight digest when check inputs are bound. An incoming check cannot raise its own limit. A saved run without a ceiling uses the greater of 600 seconds and the longest saved runtime or manual check timeout. A wave gate uses its parent build's ceiling.

When `run_claim_check` returns a blocked or contradicted result and command output is available, its `output_tail` reports up to the last 4,000 characters of each stream and whether either original stream exceeded that limit. The tracker redacts before slicing, including masking passwords in connection URLs. The tail is response-only: verified results and internal checks omit it, and the stored receipt never contains it.

### Which proof does a build accept?

A receipt must match the run, target key, and current source fingerprint. A new-rules build also requires the environment digest to match its pin and that recipe to remain approved. The newest qualifying receipt decides: a newer blocked receipt is not rescued by an older verified receipt.

- **Configured checks** (`runtime.checks`) run automatically when proof is missing. The tracker validates all missing configured checks against the run ceiling before starting a deployment, prewarms eligible checks per service, and writes a receipt for each claim. Independent services run concurrently, while claim checks within a service run in order. The tracker attempts to stop the deployment in `finally`.
- **Manual procedures** are run by the operator rather than by automatic proof. A structured procedure only accepts a receipt matching its service, command, expected line, and observation; if it declares an artifact, the receipt must also bind that path and its digest. A procedure marked `phase: final` is not required at lane recording.
- **Unprovable claims** with an operator reason saved at creation do not require a runtime receipt. For a Verification obligation, this waives only container proof: the host check must still pass.
- **Replay** fills a gap in automation, not in proof. If a claim that needs proof has neither a configured check nor a manual procedure, the tracker can replay the command from a verified, non-repro receipt cited by a recorded iteration or merge in the same run. New-rules builds also require that receipt to match the still-approved pinned environment. The replay runs on the current snapshot and writes a fresh receipt whose `replayed_from` points to the earlier one; the earlier verdict does not carry forward. An uncited receipt is not a replay source, and a failed replay is a failed check on the current target, not a request to supply a missing receipt. See the [finding replay tests](../../plugins/spec-workflow/review-tracker/test/finding-claim-replay.test.mjs).

**Gate adoption has a separate evidence rule.** With `reachability_rules` enabled, a verified receipt from an inspect-only command is not enough to newly adopt a non-exempt must-fix finding. Use a test run or exercise the deployed entry point as the stated caller and observe the reported behavior. If another lane rates the finding lower, the adoption also needs a note answering that disagreement. The [F-034 regression](../../plugins/spec-workflow/review-tracker/test/reach-f034-replay.test.mjs#L228-L262) demonstrates both refusals. See [build evidence](../workflows/build-evidence.md) for how receipts are consumed.

```mermaid
sequenceDiagram
    participant Tracker as Build tracker
    participant Store as Deployment store
    participant Docker as OrbStack Compose
    Tracker->>Store: Start deployment for missing claims
    Tracker->>Store: Prewarm eligible checks by service
    Store->>Docker: Read service state and live image IDs
    Store->>Docker: Run selected file or pin groups
    loop Each claim in the service
        Tracker->>Store: Check claim with the proof batch
        alt Eligible step results available
            Store->>Store: Evaluate selected steps
        else Ordinary check or wrapper fallback
            Store->>Docker: Run original command
        end
        Store-->>Tracker: Write and return claim receipt
    end
    Tracker->>Store: Stop deployment
    Tracker->>Store: Read receipts for the current merge target
    Tracker->>Tracker: Select newest qualifying receipt per claim
    Tracker->>Tracker: Record verified evidence on the merge
    opt Complete close with final manual claims
        Tracker->>Store: Require final manual receipts on the integration target
    end
    Tracker->>Tracker: Write Proof from last merge and final manual evidence
```
*Automatic proof shares execution within a deployment, while the close report uses recorded merge and final manual evidence.*

### Read the proof report at close

A rules 2 `report.md` opens with **Proof**. **Not shown locally** lists claims with a recorded reason. The criterion table follows plan order and uses the last recorded merge’s receipt IDs and integration revision, not receipts from an earlier wave or a fresh search of the receipt store. A workspace row shows each repo as `alias@head`.

A structured final manual procedure requires an artifact path. On a complete close, the tracker requires the final manual receipts on the current integration target and overlays those IDs on the last merge’s evidence for the report. A criterion with a recorded reason reads `not shown locally: <reason>`; a criterion with neither a reason nor recorded evidence reads `no proof recorded`, which can occur on an aborted run. The [proof-report tests](../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs) cover multi-wave selection, workspace revisions, and the legacy report, which keeps QA receipts but has no Proof section.

### When checks can share execution

The file-level path requires a proof batch. It accepts structured `runner` and `files` definitions without `pins`, or narrowly recognized command shapes such as Encore/Vitest, PHP assertion, and Playwright wrapper chains. Artifact checks, non-verifying verdicts, and baseline-delta checks are not decomposed. Unrecognized commands stay on the ordinary command path, which checks for the exact expected stdout line and rejects reported test failures or non-runs.

| Runner | Credit and fallback |
| --- | --- |
| Encore/Vitest | Group by runner, working directory, and prefix. Credit requires a zero exit and a JSON report showing a nonempty pass for each credited file. Retry missing or failing files individually (all files after a nonzero batch exit), but block the group without retry if unrequested files ran. Encore runs serially within a service to avoid conflicts over its test databases. A multi-file invocation gets the larger of the check timeout and 30 seconds per file, capped at the larger of the run ceiling and 900 seconds. Solo invocations use the unscaled timeout supplied to prewarming (automatic prewarming uses the longest configured timeout for that service's selected checks). |
| Bash and PHP | Recognized Bash self-tests run serially and require exit zero. PHP scripts require exit zero and a positive assertion count with zero failures; script concurrency is bounded by `REVIEW_TRACKER_PHP_CONCURRENCY` (default 2). |
| Playwright | For recognized `claim e2e` pins or `claim cmd` file chains, require an allowlisted digest for `/usr/local/bin/claim` and the presence of `/app/web`; otherwise run the original command. Eligible file and pin groups run separately. Credit requires zero exit and strict JSON results: each credited test must be expected to pass and have exactly one passed result. Split ordinary failed groups to isolate failures; unexpected files or a failed Next.js prebuild block the group without bisection. |

The step key combines service and runner selectors with a fingerprint of target, source (HEADs and content digest), resolved recipe digest, environment digest, and sorted container/image identities. Without usable image IDs the tracker cannot memoize file steps. A step result may back multiple claims in the batch, but each claim gets its own `E-*` receipt with deployment and source identity, per-step results, and reuse references where applicable. At completion the tracker selects the latest qualifying receipt per claim for the current target and source. New-rules builds additionally require the pinned, still-approved environment hash. A cached execution is therefore not transferable proof for a different revision.

Focused regression coverage includes [warning-only VM diagnostics](../../plugins/spec-workflow/review-tracker/test/container-memory-preflight.test.mjs), [check ceilings and batch timeouts](../../plugins/spec-workflow/review-tracker/test/claim-check-ceiling.test.mjs), [response-only redacted output tails](../../plugins/spec-workflow/review-tracker/test/claim-check-output-tail.test.mjs), [runtime proof batching](../../plugins/spec-workflow/review-tracker/test/runtime-proof-batch.test.mjs) (empty and unexpected reports, wrapper fallback, Playwright bisection, and service concurrency), [approved setup versus worktree setup](../../plugins/spec-workflow/review-tracker/test/deployment-snapshot-approved-setup.test.mjs), [trial and approval checks](../../plugins/spec-workflow/review-tracker/test/environment-check.test.mjs), [preflight invalidation and prerequisite failures](../../plugins/spec-workflow/review-tracker/test/env-preflight.test.mjs), [preflight policy matching and proof after bypass](../../plugins/spec-workflow/review-tracker/test/preflight-policy.test.mjs), and [gate deployment hash binding](../../plugins/spec-workflow/review-tracker/test/approved-deployment-gate-run.test.mjs). For the consuming workflows, see [build waves](../workflows/build-waves.md) and [PR review](../workflows/pr-review.md).
