---
type: architecture
title: Approved execution environments
description: How spec-workflow approves recipes and read-only host mounts, qualifies builds in preflight, and deploys run-owned OrbStack snapshots. Explains required local proof coverage, which receipts qualify, and what the close report records.
tags: [spec-workflow, environment-approval, preflight, OrbStack, deployments, runtime-proof]
verified:
  - by: openwiki/0.11.0
    at: 2027-01-02T08:11:11.057Z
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
  - id: openwiki-source-14fa111af02cb71aeb5df0c5
    resource: repo://plugins/spec-workflow/review-tracker/server/repro-container.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-69f1926ef5628a81ab93e133
    resource: repo://plugins/spec-workflow/review-tracker/server/runtime-proof-batch.mjs
  - id: openwiki-source-c31adb2927d246b40e3f66c9
    resource: repo://plugins/spec-workflow/review-tracker/test/structured-receipt-credit.test.mjs
  - id: openwiki-source-efc3861f05f5a4bcda1147e1
    resource: repo://plugins/spec-workflow/skills/spec-environment/SKILL.md
generated: { by: "openwiki/0.11.0", at: "2027-01-02T08:11:11.057Z" }
---

# Approved execution environments

A recipe approval, a build preflight pass, and a ready deployment answer different questions: **which recipe bytes and host mount paths may be used**, **whether the recipe works for this build's inputs**, and **whether the listed services are running and healthy on this particular snapshot**. None substitutes for the next. A ready deployment is not proof of a claim: the check must earn a qualifying receipt tied to that run, source, and environment.

## Obtain and approve a recipe

The local recipe is `.spec-ralph/environment.json` in the main checkout. A linked worktree shares that recipe location, not the main checkout's source revision. The recipe selects a `base_branch`, declares inline `compose` and the `services` that must come up, and can declare host `setup_cmds`, `tools`, and `secret_files`. Keep it untracked. Approval records live outside the checkout in tracker state (`REVIEW_TRACKER_STATE_DIR`, default `${XDG_STATE_HOME:-~/.local/state}/review-tracker`) and bind the checkout to the SHA-256 of the exact file bytes. Even a whitespace edit makes the current bytes unapproved.

| Entry point | What it does |
| --- | --- |
| `/spec-environment` | Surveys the repo, shows the full recipe and its host commands, and writes after **Write it** is selected (by the operator, or automatically in auto mode if there are no host mounts). Static `check-environment.mjs` validates without executing recipe commands or starting services. The skill then trials the displayed hash via `--trial --expect <sha8>`; `--trial --expect <sha8> --approve` records approval only after a full pass and a hash recheck. A plain trial writes neither an approval nor a build preflight pass. Workspace trials test the combined model and take an `alias:prefix` for each member. A failing trial or a hash mismatch at the post-trial recheck prevents any approval writes. The subsequent writes are sequential, not transactional: if a later write fails, the result lists the members already approved. |
| `approve-environment.mjs <repo>` | Operator path for a hand-written or imported recipe. It [validates and displays the recipe path, services, host commands, secret paths, and digest](../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs#L65-L98), then requires the exact eight-character prefix on a terminal. It does not run a trial. The prompt is a deliberate confirmation, not proof of operator identity; the writer re-reads the recipe before recording the hash. |
| `import-environment.mjs <repo> --from <source>` | Copies recipe bytes from another checkout sharing a Git root commit, replacing only the top-level `base_branch` literal with the target's current branch. It refuses a detached target, an existing or tracked target recipe, or a target approval record. It leaves the source untouched, does not read or copy source secrets, and records import provenance, not approval. The record includes the source approval status, source and imported hashes, and the branch change. If the record cannot be written, the importer attempts to remove the new recipe but does not undo the Git exclude edit. Supply missing secret files separately on the target before trialling. |

### Opt in to read-only host mounts

By default, containers use the snapshot, not live host files. At the operator’s request, `host_mounts.binds` can name a `source`, `service`, and `target`; `host_mounts.secrets` instead names a `file` already listed in `secret_files`, plus its `service` and `target`. The Compose model itself names neither source. A bind source must be an existing regular file or directory, absolute or relative to the main checkout (no `~`). It cannot be inside or contain the repo, contain the home directory, or overlap tracker state or protected container-engine paths. Targets must be normalized absolute paths below `/`, outside `/spec-ralph`, and cannot duplicate a mount target in that service. Mounted secrets must be regular files no larger than 4 MiB when present.

The skill shows each resolved path and what it exposes and asks before writing or approving a mount, even in auto mode. Ask again before adding or changing a mount during repairs. Trial approval requires `--allow-host-mounts` after the operator agrees to the warnings; without it, `--trial --approve` stops before running. A plain trial can still mount the files. Manual approval displays the same warnings before asking for the hash prefix. Import refuses recipes with a `host_mounts` key; author the target recipe separately.

Approval pins the exact recipe bytes **and where each mount resolves**, not the contents. Approval recording rechecks the resolved paths, and later approval lookup refuses a path that resolves elsewhere even if the bytes did not change. Every deployment using the recipe, including trial, lanes, merge, gate, and PR review, can read the mounted files for its services. Read-only does not prevent code, including reviewed PR code, from sending the contents over the network. Do not treat live mounted contents as part of the approved snapshot.

A recipe trial tests whether setup can be repeated, not just whether it works in a fresh checkout. If all setup commands pass on the first run in a repo, the trial reruns them in order in that same detached worktree, before running tools. A failed `setup_rerun` row names the command and blocks trial approval. Build preflight does not perform this second run. Lanes rerun setup after a failed iteration, so fix the command to tolerate outputs that already exist. If the command calls a repo-owned script or package task, flag it for the operator rather than rewriting it during recipe repair.

For trial failures, inspect only the tail of the log named by the failed item. Report the command and the diagnosis, not the log text: host setup can print secrets. Do not copy the output into chat or another file, or open ignored env files or declared secrets while surveying or repairing a recipe.

Before the first trial, classify any listed service that neither builds from nor binds the snapshot. A third-party backing image is fine; a service running repo code must build from or bind the snapshot, not use a host-built tag. Auto mode classifies known backing images but asks about ambiguous services. `--no-auto` overrides saved auto mode. Auto mode still shows the draft, requires the trial, and stops for active plan mode, unavailable OrbStack, an open build, or a tracked recipe. It asks after five failed repair rounds or before dropping a service, tool, or setup command or adding a secret file. It never invokes the manual approval CLI.

Author or revise outside a build. Do not change the recipe to get a failing lane through, or approve a new one from a build. A reapproval of different bytes is not a way to resume a build pinned to the old hash. See the [environment skill](../../plugins/spec-workflow/skills/spec-environment/SKILL.md) for the operator workflow and [verification maps](../workflows/verification-maps.md) for separately credited feature procedures.

## Map local proof before creating a build

Rules 2 requires a proof disposition for every acceptance criterion, pin, and Verification obligation, including deferred ones. New builds also require a disposition keyed by task ID (`T-n`) for each open plan task with no local check of its own. A shared criterion does not replace that disposition. This coverage is mandatory even without `require_runtime_coverage`.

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
    Op->>Tracker: preflight_impl_run for a new build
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
        opt Request comes from a wave gate of a new-rules build
            Tracker->>Tracker: Use parent build for recipe lookup and pin
        end
        Tracker->>Tracker: Check approval and mount resolution at build checkout
        Tracker->>Tracker: Match pinned recipe hash
        opt Source target needs materialization
            Tracker->>Tracker: Materialize the requesting run's target
        end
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
            opt Artifact required
                Store->>Docker: Hash the artifact before execution
            end
            Store->>Docker: Execute the targeted check
            Store->>Store: Judge the exit and exact stdout assertion
            opt Artifact required and check otherwise qualifies
                Store->>Docker: Recheck the artifact hash before awarding credit
            end
            Store->>Store: Persist the source-bound receipt without output tails
            Store-->>Tracker: Return the receipt
            opt Blocked or contradicted with command output available
                Store-->>Tracker: Include a redacted diagnostic tail in the response
            end
        end
        Op->>Tracker: stop_deployment with run and deployment IDs
        Tracker->>Store: Stop owned deployment
        Store->>Docker: Remove project resources
    end
```
*Approval records the recipe digest, preflight qualifies it for build creation, and each run checks its own deployment to produce source- and environment-bound receipts.*

## Resume an existing build

For an open build of the same plan, `preflight_impl_run` can return `ready: true` with `resume: <run_id>` without running environment preflight. `create_impl_run` then resumes the saved run instead of consuming a new pass or replacing its recipe pin. This applies to [single-repo builds](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L6455-L6484) and [workspace builds](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L6051-L6085). A resume response is not a fresh environment qualification. A later `start_deployment` still checks the currently approved recipe against the saved pin, whether the request comes from the resumed build or its wave gate.

## Choose the recipe and provision the snapshot

- **New-rules builds** resolve recipes at the checkouts where the build was created, not from recipe files in lane worktrees. For a wave-gate review of a new-rules build, `startDeployment` uses the parent build to look up the recipes and check the pinned environment hash, before materializing the gate's own source target if needed. Missing approval or a differently reapproved environment prevents startup; there is no Compose override.
- **Standalone reviews and legacy builds** use approved recipes if available. Only when none of the target repos has a currently approved recipe can these contexts use their legacy run recipe or Compose discovery. Once any workspace member has approval, a missing approval in another member or a merge conflict is a refusal, not a fallback.
- **Workspaces** merge the inline models, resolve each repo's paths relative to its snapshot directory, and reject duplicate resource names rather than picking a winner. The environment digest is SHA-256 over the sorted `alias:hash` lines joined with newlines. A single-repo deployment uses the recipe hash directly. Deployment receipts carry the environment digest so proof from a different recipe cannot satisfy a pinned build. See [multi-repo builds](../workflows/multi-repo-builds.md) for the workspace workflow.

The deployment store copies the selected target's files and verifies the snapshot against the target fingerprint. Trial and preflight use clean base worktrees; the general snapshotter reads tracked and non-ignored untracked files from its target, not `git archive` of HEAD. It omits tracker metadata, declared secret paths and arbitrary ignored worktree files. Approved setup can deliberately contribute ignored outputs (for example, an installed executable): preflight inventories them before tools run, while other approved deployments run approved setup in a clean scratch tree or reuse the output of an equivalent successful clean run. Neither an existing lane cache nor a lane's edited recipe determines that output; setup extras do not change the target fingerprint.

The tracker’s `setup-cache` is best effort. Reuse requires a recognized lockfile, a known approved environment digest, and readable in-repo secret-file inputs. The key includes recipe and command inputs, secret names and content digests, effective PATH, platform and Node version, target HEAD, and snapshot content. A miss runs setup in scratch; the cache stores generated outputs, not the declared secret files.

`secret_files` are Git-ignored, repo-relative inputs to host commands by default. A missing declared file fails its preflight check. Declared paths are excluded from snapshots and cannot be referenced by the approved Compose model. The explicit exception is `host_mounts.secrets`: the tracker injects the live file as a read-only bind after validating Compose. Trial and build preflight report a `host_mount` row per source. At deployment start the tracker checks existence and resolution again before injecting the binds, without asking Docker to create missing sources. A repointed source therefore prevents startup, including for lane deployments.

Mounted-secret redaction is best effort: the tracker masks whole text and JSON string values of at least eight characters. For deployment output it considers current file values and, while available in memory, the values read at startup. Ordinary host binds do not receive this content masking. Keep logs private even with redaction enabled. This is a file boundary, not a sandbox for host setup commands: review the commands before approving and keep failure logs private. Use inline Compose with literal test values. The tracker rejects snapshot-escaping paths in the Compose model and external Compose resources, forces bind mounts read-only, and allows named volumes or tmpfs for container writes. Compose runs in the `orbstack` context with `--env-file /dev/null` rather than loading the checkout's `.env`. The tracker clears fixed host port numbers and binds published ports to `127.0.0.1`.

## Readiness, ownership, and recovery

Each deployment is a separate Compose project stored under its run and deployment IDs. Startup uses `up --wait` with a 120-second readiness timeout inside the startup budget. It adds `--build` when a build service has no reusable image, then checks that every approved listed service has running containers and that any reported health is `healthy`.

Eligible build services get a shared `specwf-img:` tag in the resolved Compose model, not in the approved recipe. The key includes the service name, normalized build configuration, full on-disk context (before `.dockerignore` filtering), any Dockerfile outside that context, file-backed build secret digests, and service platform. Explicit images or pull policies and contexts the tracker cannot fully hash are left alone. If a previously present tag disappears and startup without a build fails, the tracker retries once with a build. Containers, networks, and volumes remain project-scoped; shared images have separate best-effort recency cleanup. Startup failure attempts teardown and is not a ready deployment. `get_deployment_status` lists current and historical deployments and can show recent service logs for a ready deployment.

`stop_deployment` takes the owning `run_id` and `deployment_id`. It tears down the Compose project, including volumes and orphans, and requests removal of local images when a build service lacks a shared tag. Once teardown succeeds, it drops the snapshot but retains metadata and evidence. It refuses to interrupt startup while the recorded owner process is still alive. If teardown fails, Compose state is retained for retry, including across a tracker restart; retry with the `run_id` and `deployment_id` returned in `deployment` by `preflight_impl_run`. A failed preflight stop makes the preflight not ready. The temporary Git worktrees are still removed, but the deployment snapshot and Compose state survive in the running tracker's deployment store, so the same `stop_deployment` tool can retry without the worktrees. This also works for a direct tracker launch without `REVIEW_TRACKER_STATE_DIR`: [preflight uses the tracker's deployment state directory](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L5285-L5291), even when recipe approvals live elsewhere. A successful retry cleans up resources but does not grant a preflight pass; run preflight again before creating the build. The [preflight teardown regression test](../../plugins/spec-workflow/review-tracker/test/deployments-and-preflight.test.mjs#L137-L179) checks that a failed teardown leaves no pass record and that a fresh successful preflight records one. See [recovery](../operations/recovery.md) and [tracker runtime](tracker-runtime.md).

## From runtime checks to receipts

A wave gate inherits its new-rules parent build’s recipe locations and pinned digest, but [starts a deployment under the gate’s own run ID and source target](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L3364-L3395). Use a `deployment_id` owned by the `run_id` you pass to `run_claim_check`. If the ID belongs to another run, the refusal names the owner; if no run holds it, the refusal says it was not found in the requested run. Both suggest `start_deployment` for the requested run and list its ready deployment IDs if any exist. A lookup refusal happens before command execution and produces neither a claim receipt nor an `output_tail`. Looking up a specific ID with `get_deployment_status` uses the same ownership check. Start a separate deployment for the gate even if the parent build already has a ready deployment.

`run_claim_check` runs against a ready deployment and requires exactly one healthy container for the chosen service. The store reads service state via Compose and inspects image IDs for healthy containers together where possible, matching by container ID and falling back to individual inspections if the results cannot be matched. Concurrent non-batch checks share only an in-flight snapshot; a proof batch retains a successful snapshot for that deployment for the life of the batch. Failed snapshots are not retained.

A check defaults to `timeout_sec: 120`. New build requests default to a 600-second `claim_check_ceiling_sec`; set an explicit ceiling (120–86,400 seconds) in preflight and creation for longer configured checks. This is separate from the host `check_timeout_sec`; the ceiling is part of the preflight digest when check inputs are bound. An incoming check cannot raise its own limit. A saved run without a ceiling uses the greater of 600 seconds and the longest saved runtime or manual check timeout. A wave gate uses its parent build's ceiling.

The stored receipt records the supplied `expected` assertion and `observation` alongside the judged outcome, exit code, and any scrubbed reason. These fields are not a transcript of stdout or stderr.

For ordinary command checks, exit zero is not enough: stdout must contain the exact expected line, and reported test failures or non-runs block credit. If an artifact is required, the tracker hashes it in the selected container before the check and rechecks it before awarding credit. A changed artifact or failed recheck blocks verification rather than certifying the file.

A lifecycle `baseline-delta` check can verify a recognized nonzero test failure when comparison with the bound baseline finds only pre-existing failures. New failures, timeouts, execution errors, and non-runs do not earn delta credit. The comparator uses the command observation before display redaction; receipts store scrubbed diagnostics rather than the raw output.

When `run_claim_check` returns a blocked or contradicted result and command output is available, its `output_tail` reports up to the last 4,000 characters of each stream and whether either original stream exceeded that limit. The tracker redacts before slicing, including masking passwords in connection URLs. The tail is response-only: verified results and internal checks omit it, and the stored receipt never contains it.

### Which proof does a build accept?

A receipt must match the run, target key, and current source fingerprint. A new-rules build also requires the environment digest to match its pin and that recipe to remain approved. The newest qualifying receipt decides: a newer blocked receipt is not rescued by an older verified receipt.

- **Configured checks** (`runtime.checks`) run automatically when proof is missing. The tracker validates all missing configured checks against the run ceiling before starting a deployment, prewarms eligible checks per service, and writes a receipt for each claim. Independent services run concurrently, while claim checks within a service run in order. The tracker attempts to stop the deployment in `finally`.
  For contract-clause credit, a configured check’s merge receipt must also match its service, command arguments, and expected line. For a structured check, the tracker compares the synthesized arguments, so a receipt for a different file list or pin does not count. See the [receipt credit tests](../../plugins/spec-workflow/review-tracker/test/structured-receipt-credit.test.mjs#L127-L172).
- **Manual procedures** are run by the operator rather than by automatic proof. A structured procedure only accepts a receipt matching its service, command, expected line, and observation; if it declares an artifact, the receipt must also bind that path and its digest. A procedure marked `phase: final` is not required at lane recording.
- **Unprovable claims** with an operator reason saved at creation do not require a runtime receipt. For a Verification obligation, this waives only container proof: the host check must still pass.
- **Replay** fills a gap in automation, not in proof. If a claim that needs proof has neither a configured check nor a manual procedure, the tracker can replay the command from a verified, non-repro receipt cited by a recorded iteration or merge in the same run. New-rules builds also require that receipt to match the still-approved pinned environment. The replay runs on the current snapshot and writes a fresh receipt whose `replayed_from` points to the earlier one; the earlier verdict does not carry forward. An uncited receipt is not a replay source, and a failed replay is a failed check on the current target, not a request to supply a missing receipt. See the [build replay logic](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L2874-L2932).

**Review adoption is separate from build proof.** With `reachability_rules` enabled, a verified receipt from an inspect-only command is not enough to newly adopt a non-exempt must-fix finding. Use a test run or exercise the deployed entry point as the stated caller and observe the reported behavior. If another lane rates the must-fix finding lower, adoption also needs a note answering that disagreement. See the [reachability checks](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs#L4330-L4344) and [receipt enforcement](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs#L4453-L4460).

A wave gate inherits its parent build's approved recipe pin for deployment, not its receipts. A [deployed plan review](../workflows/plan-review.md) has a different exception: it can adopt a plan coverage finding without a runtime receipt by citing a current gated-plan line (`plan:<line>`), but only if every report of the finding is marked as coverage. That citation cannot reject a finding and does not count as runtime proof. For proposed behavior, binding a finding to a current plan pin with `runtime_obligation` instead makes it a build evidence obligation. See [adjudication](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs#L4357-L4393) and [build evidence](../workflows/build-evidence.md).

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
            Store->>Store: Reuse matching command result if eligible and available
            opt No reusable execution
                Store->>Docker: Run original command
            end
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

A rules 2 `report.md` opens with **Proof**. **Not shown locally** lists claims with a recorded reason. The criterion table follows plan order and uses the last recorded merge’s receipt IDs and integration revision, not receipts from an earlier wave or a fresh search of the receipt store. A workspace row shows each repo as `alias@head`. If any Verification obligation is waived, the Proof section also lists the verified obligations and their evidence IDs where available.

A structured final manual procedure requires an artifact path. On a complete close, the tracker requires the final manual receipts on the current integration target and overlays those IDs on the last merge’s evidence for the report. A criterion with a recorded reason reads `not shown locally: <reason>`; a criterion with neither a reason nor recorded evidence reads `no proof recorded`, which can occur on an aborted run. Legacy reports omit the Proof section. See the [report writer](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L13856-L13910) for how the rows are assembled.

### When checks can share execution

Automatic configured checks and eligible replays share a deployment for the target. Container reproductions are different: each runnable reproduction starts a separate approved single-repo deployment, installs only that reproduction’s saved test into the snapshot, checks the requested HEAD and environment, and attempts teardown in `finally`. The test overlay does not modify the checkout.

A proof batch can also reuse one ordinary command execution for multiple claims with the same execution key. Each claim still gets its own verdict against its own expected line. Artifact checks, baseline-delta checks, and checks requesting a non-verifying verdict do not use this command cache.

The file-level path requires a proof batch. It accepts structured `runner` and `files` definitions without `pins`, or narrowly recognized command shapes such as Encore/Vitest, PHP assertion, and Playwright wrapper chains. Artifact checks, non-verifying verdicts, and baseline-delta checks are not decomposed. Unrecognized commands stay on the ordinary command path, which checks for the exact expected stdout line and rejects reported test failures or non-runs.

| Runner | Credit and fallback |
| --- | --- |
| Encore/Vitest | Group by runner, working directory, and prefix. Credit requires a zero exit and a JSON report showing a nonempty pass for each credited file. Retry missing or failing files individually (all files after a nonzero batch exit), but block the group without retry if unrequested files ran. Encore runs serially within a service to avoid conflicts over its test databases. A multi-file invocation gets the larger of the check timeout and 30 seconds per file, capped at the larger of the run ceiling and 900 seconds. Solo invocations use the unscaled timeout supplied to prewarming (automatic prewarming uses the longest configured timeout for that service's selected checks). |
| Bash and PHP | Recognized Bash self-tests run serially and require exit zero. PHP scripts require exit zero and a positive assertion count with zero failures; automatic proof limits PHP script concurrency per service with `REVIEW_TRACKER_PHP_CONCURRENCY` (default 2). |
| Playwright | For recognized `claim e2e` pins or `claim cmd` file chains, require an allowlisted digest for `/usr/local/bin/claim` and the presence of `/app/web`; otherwise run the original command. Eligible file and pin groups run separately. Credit requires zero exit and strict JSON results: each credited test must be expected to pass and have exactly one passed result. Split ordinary failed groups to isolate failures; unexpected files or a failed Next.js prebuild block the group without bisection. |

The step key combines service and runner selectors with a fingerprint of target, source (HEADs and content digest), resolved recipe digest, environment digest, and sorted container/image identities. Without usable image IDs the tracker cannot memoize file steps. A step result may back multiple claims in the batch, but each claim gets its own `E-*` receipt with deployment and source identity, per-step results, and reuse references where applicable. At completion the tracker selects the latest qualifying receipt per claim for the current target and source. New-rules builds additionally require the pinned, still-approved environment hash. A cached execution is therefore not transferable proof for a different revision.

For the consuming workflows, see [build waves](../workflows/build-waves.md) and [PR review](../workflows/pr-review.md).
