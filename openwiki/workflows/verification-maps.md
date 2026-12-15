---
type: workflow
title: Verification Map Authoring and Maintenance
description: Author and maintain feature procedures for approved deployments. Interpret deployment evidence and failure classifications, and know when a clean pass earns hash-bound credit.
tags: [verification, deployments, evidence, credit]
verified:
  - by: openwiki/0.9.0
    at: 2026-12-15T04:40:53.789Z
sources:
  - id: openwiki-source-5e8e2037a14e5143060c3420
    resource: repo://docs/verification-maps-first-feature.md
  - id: openwiki-source-5ee992ca71126e66f4814fd0
    resource: repo://docs/verification-maps.md
  - id: openwiki-source-0e11e55bb7db61651accf866
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-delta.mjs
  - id: openwiki-source-f2e7191bc284804d41a8366c
    resource: repo://plugins/spec-workflow/review-tracker/bin/verify-map.mjs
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
  - id: openwiki-source-44d618b817e1af5f22f50bbd
    resource: repo://plugins/spec-workflow/review-tracker/test/verification-map-cleanup-ownership.test.mjs
  - id: openwiki-source-c5c65bf0fc2a321cfeaaa9b9
    resource: repo://plugins/spec-workflow/review-tracker/test/verification-map-credit.test.mjs
  - id: openwiki-source-ba4dfebeb0b78f377c5b4af5
    resource: repo://plugins/spec-workflow/review-tracker/test/verification-map-independence.test.mjs
  - id: openwiki-source-e0f2e571ba0f35df246de2b0
    resource: repo://plugins/spec-workflow/review-tracker/test/verification-run-setup-once.test.mjs
  - id: openwiki-source-4cd70bb8c3b343618434f881
    resource: repo://plugins/spec-workflow/review-tracker/test/verification-static-wrapper.test.mjs
  - id: openwiki-source-efc3861f05f5a4bcda1147e1
    resource: repo://plugins/spec-workflow/skills/spec-environment/SKILL.md
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-12-15T04:40:53.789Z" }
---

An [approved environment](../architecture/approved-environments.md) defines what to start. A verification map defines how to exercise a user-facing feature and what would prove it worked. Approving a recipe does not credit a feature, and editing a map does not revoke recipe approval.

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
flowchart TD
    A[Load map and check recipe approval] -->|Approved| B[Record worktree path and create detached checkout]
    B --> S[Copy secret files and run setup then start deployment]
    A -->|Not approved| H[Finish as environment blocked without deployment]
    S -->|Launch succeeds| C[Doctor checks instance and readiness]
    C -->|Doctor succeeds| D[Before evidence then Drive then after evidence]
    D --> E[Classify results]
    B -->|Checkout fails| E
    S -->|Launch fails| E
    C -->|Doctor fails| E
    E -->|Action or evidence failure with prior credit| F[Run current procedure at credited revision]
    F --> G[Finish execution record]
    E -->|No control needed| G
    G --> I[Clean up owned resources]
    I --> J{Pass and clean and approval requested?}
    J -->|Yes| K[Recheck map and feature identity before writing credit]
    J -->|No| L[No new credit]
```
The flow shows how the runner classifies a candidate, cleans up the candidate and any control, and considers credit only after a clean, explicitly approved pass.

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

### Plan verification is a separate gate

A plan's `## Verification` commands are evaluated separately from mapped service steps. A recognized lint, format, or type-check command can still be inferred as a `static_assertion` behind a variable-path shell wrapper: a successful static check does not need a test count. A wrapped test runner or an unknown wrapped program is treated as a behavioral test unless explicitly classified otherwise; exit zero alone does not prove tests ran. An explicit `[static_assertion]` tag on a Verification bullet carries through to the merge manifest, but does not turn a Node report with zero executed tests into valid evidence. See the [static wrapper regression tests](../../plugins/spec-workflow/review-tracker/test/verification-static-wrapper.test.mjs) and the [test suite](../testing/test-suite.md).

For regression coverage, see the [setup-once test](../../plugins/spec-workflow/review-tracker/test/verification-run-setup-once.test.mjs) for the Launch-to-snapshot handoff, the [credit tests](../../plugins/spec-workflow/review-tracker/test/verification-map-credit.test.mjs) for independent feature edits, stale hash prefixes, mid-run manifest changes, and residual volumes, and the [cleanup ownership tests](../../plugins/spec-workflow/review-tracker/test/verification-map-cleanup-ownership.test.mjs) for the owned-resource boundary.
