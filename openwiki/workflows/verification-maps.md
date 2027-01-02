---
type: workflow
title: Verification maps and runtime coverage
description: Turn approved plan claims into automatic checks, manual receipts, or operator-approved exceptions. Distinguish planning inputs and merged build proof from credit for a reusable feature procedure.
tags: [verification, deployments, evidence, credit, preflight]
verified:
  - by: openwiki/0.11.0
    at: 2027-01-02T08:11:11.057Z
sources:
  - id: openwiki-source-db1a3dcf4a011d7372a37d95
    resource: repo://docs/plan-format.md
  - id: openwiki-source-5e8e2037a14e5143060c3420
    resource: repo://docs/verification-maps-first-feature.md
  - id: openwiki-source-5ee992ca71126e66f4814fd0
    resource: repo://docs/verification-maps.md
  - id: openwiki-source-0e11e55bb7db61651accf866
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-delta.mjs
  - id: openwiki-source-552a575d1cf79b9b27935e6c
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-environment.mjs
  - id: openwiki-source-f2e7191bc284804d41a8366c
    resource: repo://plugins/spec-workflow/review-tracker/bin/verify-map.mjs
  - id: openwiki-source-a2344b5bfe40624b6b651164
    resource: repo://plugins/spec-workflow/review-tracker/README.md
  - id: openwiki-source-e579b167d76480c324eee9e3
    resource: repo://plugins/spec-workflow/review-tracker/server/env-preflight.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-a30734f4e7a86e92bdb913fb
    resource: repo://plugins/spec-workflow/review-tracker/server/obligations.mjs
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-5f65cecad6c2d6409248f953
    resource: repo://plugins/spec-workflow/review-tracker/server/verification-cleanup.mjs
  - id: openwiki-source-511f40d7bc72a563f579b310
    resource: repo://plugins/spec-workflow/review-tracker/server/verification-doctor.mjs
  - id: openwiki-source-4144ce48ae63e06ddd10da24
    resource: repo://plugins/spec-workflow/review-tracker/server/verification-evidence.mjs
  - id: openwiki-source-9f504e87a2e90336d251f351
    resource: repo://plugins/spec-workflow/review-tracker/server/verification-map.mjs
  - id: openwiki-source-a0a2376440d96bfb99d8de3a
    resource: repo://plugins/spec-workflow/review-tracker/server/verification-run.mjs
  - id: openwiki-source-f98e87fcd53172231f4f988d
    resource: repo://plugins/spec-workflow/review-tracker/test/flagged-check-across-repos.test.mjs
  - id: openwiki-source-a4489d20d9ef4cdd08ee40ff
    resource: repo://plugins/spec-workflow/review-tracker/test/planning-environment-verification.test.mjs
  - id: openwiki-source-c31adb2927d246b40e3f66c9
    resource: repo://plugins/spec-workflow/review-tracker/test/structured-receipt-credit.test.mjs
  - id: openwiki-source-efc3861f05f5a4bcda1147e1
    resource: repo://plugins/spec-workflow/skills/spec-environment/SKILL.md
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
generated: { by: "openwiki/0.11.0", at: "2027-01-02T08:11:11.057Z" }
---

An [approved environment](../architecture/approved-environments.md) defines what to start. A verification map defines how to exercise a user-facing feature and what would prove it worked. Approving a recipe does not credit a feature, and editing a map does not revoke recipe approval.

| Result | What it answers |
|---|---|
| Recipe trial and approval | Can this exact environment recipe launch successfully before it is approved for use? |
| Build preflight disposition | Can a plan’s Verification obligation run at the base, does it need a failure baseline, must it wait for a build step, or is it blocked? |
| Build runtime receipt | Did a specific claim verify on the required lane or merged snapshot under the approved recipe? |
| Verification-map credit | Which exact feature procedure earned credit on a known-good revision after an explicitly approved, clean pass? |

## Approve the recipe before authoring the map

For a missing or unapproved recipe, use the recipe workflow in [Approved Environments](../architecture/approved-environments.md). Its `check-environment.mjs <repo> --trial --expect <sha8> --approve` path can trial a valid recipe before approval. It uses the same environment runner as build preflight, but in trial mode: if the initial setup succeeds, it reruns setup in the same worktree to catch commands that would fail on a lane retry. Approval requires a successful trial and an unchanged recipe hash. The trial neither writes a build preflight pass nor exercises a mapped feature.

`/spec-environment --verification` is a separate mode. It requires an already-approved recipe and does not run the recipe-writing, trial, or approval steps. Its approval run credits a feature procedure, not the recipe. Builds start from approved recipes too, but must qualify their own checks through `preflight_impl_run`.

## Define and authorize a procedure

Schema v1 is single-repo. The git-excluded `.spec-ralph/verification/manifest.json` contains named feature entries. Each entry describes coverage (`covers`), relevant `source_paths`, a `procedure_doc` relative to the map directory (normally `features/<id>.md`), and optional executable helpers listed by path and SHA-256. Helpers must be tracked at `HEAD` and match their declared digests. Steps target services in `launch.services`, drawn from the environment recipe. That list scopes the feature's checks; deployment starts the approved recipe's services, not a separate feature-specific stack. A step specifies an argument vector, an expected line, and the observation that line supports. Evidence needs a visible observation and paired before/after checks for each declared side effect, or a reason in `side_effects.none` that the feature has no side effect. See the [manifest contract](../../docs/verification-maps.md#manifest-v1) for the field reference.

`check` collects schema and file problems rather than stopping at the first one. Unknown keys are rejected, step names must be unique within a feature, and step fields use the runtime claim-check validator with the claim ID `<feature>.<step>`. A workspace root with `.spec-workspace.json` is refused. Service membership is checked against the recipe file when it is valid; successful validation alone does not establish recipe approval.

Both hashes are SHA-256. The map hash covers the raw manifest bytes. The feature hash concatenates, without separators, the JSON of the recursively key-sorted feature entry, the procedure document bytes, and the declared `path:sha256` for each helper in manifest order. This separates the identity of one procedure from the identity of the whole manifest.

Use `/spec-environment <repo> --verification` on operator request or after the spec-flow Go, never from inside a build. Start with an approved recipe. Survey the user surface, existing harnesses, observable results, and isolation requirements without opening ignored environment files or secrets. Map the primary interface, prefer the repo's existing harnesses, and document if two deployments cannot run side by side. Drive the real user path and verify the resulting state rather than using a test-only setter. Use mocks only where production already isolates the external system, and prove what a dry run skips by observing it. If the seed data lacks a prerequisite, document it as a failure in `features/<id>.md`; do not weaken the procedure to pass. For a repo without a map, draft entries for the top three to five user-facing features and prove one before handoff; the others stay uncredited until they run.

Show the entry, procedure, and helpers with their digests before **Write it**. In interactive mode the operator can choose **Write it**, **Change**, or **Stop**. `--auto` overrides the saved environment-stage setting, and `--no-auto` forces interactive confirmations. Auto mode still shows the draft, logs its selection of **Write it**, and runs the required check and approval run; it does not bypass safety stops. **Write it** authorizes writing the map, not credit. Never stage `.spec-ralph/verification/` with `git add`. Run `check <repo>`, then `run <repo> --feature <id> --approve --expect <sha8>` with the feature hash prefix reported by `check`. The [review-run lifecycle example](../../docs/verification-maps-first-feature.md) drives `create_run` over MCP stdio and checks both `tracker.json` creation and the recorded run ID.

## Run and diagnose

Invoke `node plugins/spec-workflow/review-tracker/bin/verify-map.mjs` with one of these subcommands. Results are JSON on stdout; operator diagnostics go to stderr.

| Subcommand | Use |
|---|---|
| `check <repo>` | Validate the map and list features with their hashes and inventory status. |
| `status <repo>` | Inspect inventory, recipe approval and changes since credit, and the latest candidate per feature by `started_at` (not the latest control or the last pass). The execution summary includes revision, classification, control ID, and cleanup status when available. |
| `describe <repo> --feature <id>` | Read the procedure, ordered steps, run command, and evidence location. |
| `run <repo> --feature <id> [--rev <sha>] [--approve --expect <sha8>]` | Run at `HEAD` by default. Request credit explicitly with `--approve` and a matching feature hash prefix of at least eight hex characters. |
| `cleanup <repo> --execution <id>` | Retry cleanup of one recorded execution. |

```mermaid
sequenceDiagram
    participant CLI as verify-map
    participant Runner as Feature runner
    participant Deploy as Deployment store
    participant Records as Verification state
    CLI->>Runner: Run selected feature at requested revision
    Runner->>Runner: Validate map and check recipe approval
    alt Recipe not approved
        Runner->>Records: Save environment_blocked without deployment
    else Recipe approved
        Runner->>Records: Save running record with worktree path
        Runner->>Runner: Create detached checkout and prepare it
        Runner->>Deploy: Start approved recipe if preparation succeeds
        opt Launch succeeds
            Runner->>Runner: Doctor verifies identity and helpers
            Runner->>Deploy: Doctor checks readiness
            opt Doctor succeeds
                Runner->>Deploy: Before evidence, then Drive, then after evidence as allowed
            end
        end
        opt Action or evidence failure with prior credit
            Runner->>Runner: Run current procedure at credited revision
        end
        Runner->>Records: Save final candidate classification
        Runner->>Deploy: Clean up candidate and any control
        opt Clean pass with approval requested
            Runner->>Runner: Recheck map and feature identity
            Runner->>Records: Record credit if checks still match
        end
    end
    Runner-->>CLI: Return result
```
The runner records the classified result before cleanup and considers credit only after a clean pass with approval requested.

Launch resolves the requested revision to a commit and creates a fresh detached worktree; uncommitted changes in the operator's checkout are not the revision under test. It copies the declared secret files before running the approved host `setup_cmds` in order. Missing secrets or a failed setup command block deployment. Setup steps are recorded as `setup:1`, `setup:2`, and so on, with outcome, exit code, and timeout flag, not command text or output. Normally, setup runs once per execution: the deployment snapshot copies the inventoried setup output from that fresh worktree. If output inventory fails, the snapshot machinery falls back to its normal setup-output path. A control has its own worktree and Launch.

Doctor checks deployment ownership, revision and a freshly computed worktree snapshot digest, the currently approved recipe hash, helper bytes in that worktree, then readiness. These checks bind the receipts to the instance and revision actually tested. Evidence runs in manifest order within each phase and records all checks in that phase; a failed before check prevents Drive. Drive stops at its first failure, and after evidence runs only if Drive succeeds.

| Candidate result | Classification |
|---|---|
| Missing approved recipe, failed Launch, or Doctor environment/readiness failure | `environment_blocked` |
| Doctor ownership or revision mismatch | `instance_mismatch` |
| Doctor helper mismatch or failed Drive precondition | `procedure_drift` |
| Action or evidence failure without prior credit for the feature ID | `unclassified` |
| Action or evidence failure with prior credit | A control runs the **current procedure** at the credited revision. Control pass means `product_defect`; control Launch or Doctor failure means `environment_blocked`, except a control helper mismatch means `unclassified`. Other control failures mean `procedure_drift`. |
| All phases succeed | `pass` |

## Read evidence and recover safely

Under `<stateDir>/verification-maps/<sha256 of repo root>/`, `executions/<id>.json` records identity, revision, deployment, phase results, and the classification. The runner writes the worktree path before creating it and finishes the record before cleanup. Checks go through the deployment store and reference receipts under `<stateDir>/orbstack/<id>/E-*.json`. Records retain selected assertions and outcomes, not raw command output; host setup output is discarded. Declared evidence artifacts are a separate exception: a verified evidence step may reference a file created earlier, which must remain unchanged during the check. The runner copies it into `evidence/<id>/`, verifies its bytes against the receipt hash, checks the saved bytes again, and indexes it in `bundle.json`. Don't put secrets in artifacts or paste evidence contents into chat.

Cleanup looks under the execution's own run ID, including deployments not yet linked from an interrupted record. It checks the deployment's real on-disk location and expected project identity before running cleanup checks on ready deployments or stopping them. It removes only the recorded worktree, never the main checkout, and reports leftover containers, volumes, and networks rather than pruning them. `executions/<id>.cleanup.json` records what stopped, what remains, and whether the worktree was removed. Cleanup can be retried without rewriting classification; `status` shows a still-`running` record with a cleanup record as `interrupted`. A failed cleanup check can make `ok` false even with an empty residual list. If a run launched a control, inspect and retry its cleanup separately using `control_execution_id`. A run exits successfully only for a clean pass and, if requested, successful credit. See [Recovery](../operations/recovery.md).

## Credit is not a pass or build acceptance

`credit.json` records the credited feature hash, execution ID, revision, environment hash, and time per feature. A control cannot be credited. `recordCredit` requires a finished candidate with verified results for the current procedure, a clean cleanup record with no residuals, a valid map, an environment hash, and the exact current feature identity selected by `--expect`. The runner also refuses credit if the manifest or selected feature hash differs from the one it started with. A `pass` can therefore leave credit untouched, including when cleanup fails or `--approve` was omitted.

Inventory is `draft` without matching feature credit. With matching credit it is `credited` if `source_paths` are unchanged between the credited revision and `HEAD`, or `stale` if they differ or Git cannot compare them. A changed recipe is reported separately rather than changing this inventory rule.

## Maintain a map

Use `/spec-environment <repo> --verification --maintain [--feature <id>]`. Maintenance runs the current procedure without `--approve` before deciding whether to edit it. Without `--feature`, it runs every manifest feature once in manifest order and lists uncovered user-facing routes, commands, or screens changed since the map's last credit, with their source paths. Offer those gaps for authoring; maintenance does not write them.

```mermaid
flowchart TD
    A[Run current procedure without approval] --> B{Classification}
    B -->|product_defect| C[Report defect without editing]
    B -->|environment_blocked| D[Point to recipe revision]
    B -->|instance_mismatch or unclassified or pass| E[Report and stop without editing]
    B -->|procedure_drift| F[Show draft revision]
    F --> G{Write it selected?}
    G -->|Yes| H[Rerun revised procedure with approval]
    G -->|No| I[Do not write this draft]
    H --> J{All credit checks pass?}
    J -->|Yes| K[Record credit]
    J -->|No| L[Leave credit unchanged]
```
Maintenance classifies the current procedure first; only the drift branch can lead to a revised procedure and new credit.

For `procedure_drift`, show the revision before **Write it**; auto mode selects that option but still requires a new approval run. A `product_defect` is not permission to revise the map: the same procedure passed on the credited revision. For `environment_blocked`, point to `/spec-environment --revise`; for `instance_mismatch`, report and stop. Auto mode does not continue past these classifications.

In [the build workflow](build-waves.md), spec-flow lists credited coverage in the stage 3 brief without making it a blocker. Spec-ralph QA reruns credited features covering changed flows against the merged head, without crediting or editing maps. A pass covers that flow, a product defect goes back to bug routing, and uncovered flows or flows blocked by procedure, environment, or instance issues go to browser QA. Credit is a reusable known-good baseline, not acceptance of a new build.

## From plan obligations to build receipts

A [reviewed plan](plan-review.md) and a verification map answer different questions. Map credit identifies a known-good feature procedure on a particular revision. Build proof asks whether the current merged revision satisfies the plan. Build preflight qualifies the build's checks, not the map: `verify-map run` still uses its own Launch, Doctor, evidence, and credit flow, not the build's preflight pass or failure-signature baselines.

### Separate planning inputs from proof

The spec’s `## Environment` records variables by environment, grants, secrets that may be empty (names only), and migration numbers in use. The planner turns inputs the build depends on into steps, checks, or open items. These notes do not approve an environment recipe or schedule commands just because they contain backticks: the [export example regression test](../../plugins/spec-workflow/review-tracker/test/planning-environment-verification.test.mjs#L7-L19) checks that `STORE_URL`, `STORE_TOKEN`, and `export --json` are not scheduled as Verification commands from annotations. See the [spec format](../../docs/plan-format.md#L26-L32).

### Declare how each claim will be proved

Enter the build stage with a plan marked `APPROVED by user` and a clean tracked checkout in every affected repo. Before creating the build, check that the tracker reports `server_version` at least `1.53.0` and meets the [build-stage capability requirements](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md#1-start-or-resume). Pass `min_server_version: "1.53.0"` for new builds, including light builds.

At creation, provide proof coverage for every acceptance criterion (AC), pin, approved `## Verification` command, and open plan step with no local check, including steps with no AC or only ACs shared by several delivering steps. Use the task ID (`T-n`) for the step's own proof. A shared criterion runs at merge once all delivering tasks have landed; it does not replace that task-level proof. See the [AC trace table](../../docs/plan-format.md#ac-trace-table).

| Proof path | What to supply |
|---|---|
| Automatic | Put the assertion in `runtime.checks` to run it in the approved deployment. |
| Manual | Put the receipt procedure in `runtime.manual_checks`. A Verification bullet marked `[manual:name]` requires the corresponding manual procedure, not an automatic check or a waiver. An ordinary claim can pair an automatic check with a text-only manual procedure, but not with a structured manual procedure. Structured procedures use `phase: "each_merge"` or `phase: "final"`; the final form requires `artifact_path`. |
| Not shown locally | At creation, put the operator's reason in `unprovable`. Do not also define an automatic check or manual procedure for that claim. It is not a pass or a receipt. For a Verification command, its host check must still pass for the obligation to be waived. Do not invent a reason or start an unattended build that needs one. |

```mermaid
flowchart TD
    A[Claim requires local proof coverage] --> B{Explicit manual Verification item?}
    B -->|Yes| C[Define a manual receipt procedure]
    B -->|No| D{Can the claim be shown locally?}
    D -->|Yes| E[Define an automatic check or manual procedure]
    D -->|No| F{Operator supplied a reason at creation?}
    F -->|No| G[Stop before creating the build]
    F -->|Yes| H[Report as not shown locally]
    H --> I{Verification command?}
    I -->|Yes| J[Require passing host check for waiver]
    C --> K[Collect receipt on the required deployment]
    E --> K
```
The proof declaration determines whether the build needs a deployment receipt or reports an operator-approved exception.

### Qualify the checks at the base revision

Call `preflight_impl_run` with the proposed `create_impl_run` arguments, including `require_runtime_coverage: true` in both calls. Preflight first requires approved recipes. In detached worktrees of the base commits, it copies declared secret files, runs setup, and tries each declared tool. It then starts one tracked deployment (the union of the recipes for a workspace), reports service readiness, checks prerequisites, probes Verification obligations, and attempts cleanup. Fix all `ok: false` rows before creating the build. Setup and tool failure details point to local logs rather than embedding command output; treat those logs as sensitive. If deployment stop fails, use the returned run and deployment IDs to retry `stop_deployment`.

In `runtime.checks`, declare only inputs that must already exist at the base: `prerequisites.files` are readable files relative to the service's working directory; `prerequisites.executables` accepts names or objects with `name`, `version`, and optional `version_arg` (default `--version`). Keep build-produced files out of this list. Prerequisite probes are deduplicated per service and do not run the claim itself. When prerequisites are declared, preflight also looks up a bare `argv[0]`; an undeclared dependency yields a nonblocking `unknown` row, not proof that the dependency exists. Check these rows and the phase timings even when preflight is ready.

| Verification disposition | Meaning for the build |
|---|---|
| `ready` | The probe passed on the base, or a manual procedure or operator reason covers the obligation. This is not a receipt for the merged revision. |
| `baseline-captured` | An active check ran and produced recognized failures on the base. Later merges compare failure signatures against a baseline rather than requiring a clean exit alone. |
| `deferred` | The obligation waits on `waiting_on` steps. A missing named path or absent check definition skips the probe; otherwise the probe tests executability, not correctness. When the producing step lands, the check must pass absolutely at that merge and later ones. |
| `blocked` | Fix the named problem before creation: for example, the command cannot execute, depends on Git absent from the snapshot, has no recognized outcome, or lacks a check, manual procedure, or operator reason. |

```mermaid
flowchart TD
    A[Declare proof for plan claims] --> R{Recipe already approved}
    R -->|No| Q[Stop and obtain recipe approval separately]
    R -->|Yes| B[Preflight approved recipe at the base]
    B --> C[Check service readiness and declared prerequisites]
    C --> D{Verification probing enabled}
    D -->|Yes| E[Qualify Verification obligations]
    D -->|Operator requested bypass| F[No container baselines]
    E --> G{Any failed preflight row}
    F --> G
    G -->|Yes| H[Fix the reported blocker and rerun]
    G -->|No| I[Write a single use pass and create the build]
    I --> J{Required host proof accepted}
    J -->|No| M[Hold merge proof]
    J -->|Yes| N[Run applicable automatic checks on merged deployment]
    N --> P[Require due manual receipts on the same target]
    P --> K[Recheck latest qualifying receipts at closure]
```
The build path qualifies checks at the base, then evaluates host results and revision-bound receipts on the integration revision. Neither operation writes map credit.

If a deferred check's script already exists but needs a service a later step adds, an automatic probe can still run and fail with a connection refusal. Use a manual procedure at creation, or an operator reason when local proof is impossible. For checks that need the changed paths, read the file named by `SPEC_RALPH_CHANGED_FILES` instead of invoking `git diff`: the container snapshot has no `.git`, and the list is empty at preflight. See the [Verification plan format](../../docs/plan-format.md#verification).

The single-use pass is tied to the recipe, base commit, `path_env`, repo set, and probing policy. With probing enabled it also binds the plan, check definitions, and baseline digest. A bypassed preflight still binds the check inputs if any automatic or manual check declares prerequisites, but has no container baseline. `create_impl_run` copies captured container baselines into the build, so subsequent preflights cannot replace them. The host baseline is separate: the first merge runs the active commands on the base. Host and container checks use the same delta rule: compare failure signatures as a multiset, so an extra occurrence of an existing signature still counts as new. An incompatible, capped, truncated, or digest-mismatched baseline cannot earn delta credit. A delta verdict is not a clean pass, and the shared comparison does not make host and container proof interchangeable: for example, a clean host result can pass while the container receipt is blocked because its expected assertion line is absent. See the [container receipt decision](../../plugins/spec-workflow/review-tracker/server/orbstack.mjs#L1825-L1866).

Leave `preflight_verification` unset for normal builds. Only at the operator's request, in an attended run, pass `preflight_verification: false` and the operator's own `preflight_bypass_reason` in both calls. This skips Verification probing, not environment or prerequisite checks. It leaves no container baseline, so a red-on-base command that needs one is refused with `no container baseline: preflight was bypassed`. Do not use bypass to work around a blocked item.

### Use receipts at merge and closure

The tracker runs applicable automatic checks on lane and merged deployments. For ordinary runtime claims at merge, `record_wave_merge` runs the automatic checks after the required host checks pass (including Verification failures accepted by delta). When a manual check is due at merge, collect its receipt on the merged deployment before retrying `record_wave_merge`; for a lane receipt, target that lane explicitly. For a Verification obligation active at creation, the container uses that claim’s own captured base record for delta. A deferred obligation uses an absolute verdict once activated. Ordinary mapped steps do not use either build obligation strategy. See [strategy selection](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L3131-L3148). A manual procedure marked `phase: "final"` is skipped at lane and wave recording but requires a receipt on the final merged target. Keep the evidence IDs when reporting acceptance.

If merge recording returns `pending: true`, the runtime proof job is still running; this is not a recorded merge or an evidence verdict. Set `async: true` to return without waiting, or use `wait_sec` to bound the wait (900 seconds by default). Poll `record_wave_merge` again with the same run ID; the tracker uses the existing job for that merge attempt rather than starting another deployment for each poll.

To complete, the tracker checks the merged proof, including claims recorded in the latest wave's merge evidence. The latest qualifying receipt for a claim must be verified: a later failed receipt supersedes an older verified one, and receipts from another revision or environment cannot carry the claim. An evidence classification describes the execution, not the build's proof status. The report lists `unprovable` claims as “not shown locally” with their reasons, not as verified. Map QA can show that a user flow still works, but cannot substitute for any of these gates. See [Build Evidence](build-evidence.md#close-the-build-and-interpret-the-report) for how closure validates the latest receipts.

See the [preflight runner](../../plugins/spec-workflow/review-tracker/server/env-preflight.mjs#L108-L204) for disposition and prerequisite rules. The [receipt and baseline reference](../../plugins/spec-workflow/review-tracker/README.md#verification-receipts-and-baselines) explains the additional fields used for build Verification; mapped checks do not opt into that receipt lifecycle.

### Check flags and obligation credit

An open check-integrity flag can block an acceptance clause across repository boundaries. The hold follows the repository and file the check actually runs, not just the repository of the delivering task. For example, a flag in `web` can hold an `api` clause whose check runs the flagged file via `[web]`, `$SPEC_RALPH_WS/web`, or a sibling path. The same relative filename in `api` does not by itself trigger the hold. In a workspace, moving a check to a successor task or resolving its delivering task `on_base` does not clear the hold; a waived task's check no longer holds its clause. A still-blocked clause can prevent `close_impl_run` with outcome `complete`. See the [cross-repo flag cases](../../plugins/spec-workflow/review-tracker/test/flagged-check-across-repos.test.mjs#L165-L300).

For a clause backed by a structured runtime check, the tracker matches the receipt against the effective command. A `php-assert` or `vitest` definition need not store `argv`: the receipt carries the synthesized vector. A verified receipt with a different command (including a different file list or pin), service, expected line, or environment is not credit for that clause. A check with no effective command matches no receipt. The tracker takes the latest matching merge receipt by `finished_at`, not the latest successful one. A matching receipt from an earlier head does not carry forward as clause credit. See [receipt selection](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L3612-L3655) and [the receipt head rule](../../plugins/spec-workflow/review-tracker/server/obligations.mjs#L396-L407). Within a proof batch, eligible claims can share one command execution, whether it passes or fails, but each gets its own receipt and is judged against its own expected line. See the [structured credit cases](../../plugins/spec-workflow/review-tracker/test/structured-receipt-credit.test.mjs#L119-L191).

### Static and behavioral checks

In the AC trace table, put witness-polarity tags in the `Verified by` cell outside code spans and Markdown links: `[required-behavior]` for what must still work, `[forbidden-behavior]` for what must not happen, and `[state-preservation]` for state that must stay unchanged. These tags are separate from the check kind. The parser stores them as `witness_polarity` on the AC check: one tag is a string, multiple distinct tags are an ordered array, and untagged checks omit the field. A forbidden-behavior tag without a required-behavior tag for the same AC produces a nonblocking warning about over-restrictive implementations. The tags describe the intended witness; they are not receipts. See the [AC trace table](../../docs/plan-format.md#ac-trace-table).

A plan's `## Verification` commands are evaluated separately from mapped service steps. A recognized lint, format, or type-check command can still be inferred as a `static_assertion` behind a variable-path shell wrapper: a successful static check does not need a test count. A wrapped test runner or an unrecognized tool behind a variable-path shell wrapper is treated as a behavioral test unless explicitly classified otherwise; exit zero alone does not prove tests ran. Behavioral proof requires a recognized report with a positive executed-test count; an unknown count is not proof. An explicit `[static_assertion]` tag on a Verification bullet carries through to the merge manifest, but does not turn a Node report with zero executed tests into valid evidence. See the [wrapper classification rules](../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs#L1041-L1068) and the [test suite](../testing/test-suite.md).

Count executed tests, not selected tests or passing test files. Vitest's `Tests` summary counts passing and failing tests, not skips or todos; its separate `Test Files` row cannot prove a test ran. Node's report can likewise show a passing file when no test body matched. After file entries are subtracted, a recognized Node report with zero executed tests is a non-run even if a wrapper relays the report or the check is tagged static. The receipt evaluator also checks output independently of exit status: a reported non-run or test failure blocks an exit-zero deployment check. Deterministic unit proof additionally requires valid executed-test evidence before the expected stdout line can count. See [report counting](../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs#L1652-L1664) and [deployment receipt evaluation](../../plugins/spec-workflow/review-tracker/server/orbstack.mjs#L1830-L1859).

For an ordinary successful check, `expected` is the exact line that must appear on stdout; `observation` describes what that line demonstrates. A blocked `run_claim_check` response can include a redacted `output_tail` for diagnosis. The stored receipt keeps the selected assertion, observation, outcome, and scrubbed facts, not that output tail. Finding checks (`F-NNN`) that only print when the defect holds can generate a warning: write the procedure to report both states so it can later be replayed on a fix. Acceptance and pin checks are pass-only. See [receipt recording](../../plugins/spec-workflow/review-tracker/server/orbstack.mjs#L1871-L1893).

For implementation details, see [the Launch-to-snapshot handoff](../../plugins/spec-workflow/review-tracker/server/verification-run.mjs#L138-L162), [the credit guards](../../plugins/spec-workflow/review-tracker/server/verification-map.mjs#L685-L719), and [the cleanup ownership checks](../../plugins/spec-workflow/review-tracker/server/verification-cleanup.mjs#L59-L96).
