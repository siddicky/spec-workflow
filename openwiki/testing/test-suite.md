---
type: testing guide
title: Test Suite and Release Contracts
description: Choose the smallest review-tracker or Orca test that exercises a change. Distinguish the plugin 0.23.0 and tracker 1.26.0 release contracts from legacy fixtures, fake-Docker tests, and opt-in live checks.
tags: [testing, release-contracts, review-tracker, orca]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-27T04:18:25.655Z
sources:
  - id: openwiki-source-09160a15c85836458c6d2077
    resource: repo://.claude-plugin/marketplace.json
  - id: openwiki-source-70991026f1538e8215a8789e
    resource: repo://docs/development.md
  - id: openwiki-source-385e8348f9dc91e4d21d43b4
    resource: repo://orca-plugin/README.md
  - id: openwiki-source-6912e61a0496e3a23edeb34d
    resource: repo://orca-plugin/test/read-state.test.mjs
  - id: openwiki-source-f8f7485c982d16fb1dbda63a
    resource: repo://orca-plugin/test/worker.test.mjs
  - id: openwiki-source-097bc59f6e3da0207b021839
    resource: repo://plugins/spec-workflow/.claude-plugin/plugin.json
  - id: openwiki-source-98d71025b77487724cd7b4f3
    resource: repo://plugins/spec-workflow/README.md
  - id: openwiki-source-552a575d1cf79b9b27935e6c
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-environment.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-7901cde0abce7b014956c7d1
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployment-gate-run.test.mjs
  - id: openwiki-source-605e254ad7fab76e8d564446
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployments.test.mjs
  - id: openwiki-source-ea528ad27affa468ffcbf1ff
    resource: repo://plugins/spec-workflow/review-tracker/test/builds-on.test.mjs
  - id: openwiki-source-9f1851ba66a05bb4dbd928d4
    resource: repo://plugins/spec-workflow/review-tracker/test/env-preflight-cleanup-failure.test.mjs
  - id: openwiki-source-039c240340145cf189e8d6ee
    resource: repo://plugins/spec-workflow/review-tracker/test/env-preflight-direct-stop-retry.test.mjs
  - id: openwiki-source-e36eca066bfa699c6ef6f886
    resource: repo://plugins/spec-workflow/review-tracker/test/env-preflight-stop-retry.test.mjs
  - id: openwiki-source-ce4d663f000b20039654a310
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-approval-exact-input.test.mjs
  - id: openwiki-source-07504d716f548409b0b993dd
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-approval-update.test.mjs
  - id: openwiki-source-cbb86eef78984002a0315209
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-check.test.mjs
  - id: openwiki-source-84210b604dd07a1d963145fe
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-secret-env-file-symlink.test.mjs
  - id: openwiki-source-69e7c164ca116ce427fc07c4
    resource: repo://plugins/spec-workflow/review-tracker/test/environment.test.mjs
  - id: openwiki-source-98f59f458c0e95498106c89f
    resource: repo://plugins/spec-workflow/review-tracker/test/guard-stage-rooted-output-pin.test.mjs
  - id: openwiki-source-991416edd6ae75db0a75d0ea
    resource: repo://plugins/spec-workflow/review-tracker/test/helpers/realign.mjs
  - id: openwiki-source-087f024e84715ebe4b47c86e
    resource: repo://plugins/spec-workflow/review-tracker/test/legacy-server.mjs
  - id: openwiki-source-8109aa153be36f59790ef623
    resource: repo://plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs
  - id: openwiki-source-64a4b52e82f83b45a147a5a1
    resource: repo://plugins/spec-workflow/review-tracker/test/node-tests.sh
  - id: openwiki-source-bc86c7a63b5a441fea61ce62
    resource: repo://plugins/spec-workflow/review-tracker/test/orbstack.mjs
  - id: openwiki-source-33c2a324a45c2423a3bfbf28
    resource: repo://plugins/spec-workflow/review-tracker/test/orchestration.mjs
  - id: openwiki-source-3e57ba38bbb7b26e488fb47f
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-builds-on-approval-pin.test.mjs
  - id: openwiki-source-d6b02701dfd216b49a020655
    resource: repo://plugins/spec-workflow/review-tracker/test/project-state-gate-deletion.test.mjs
  - id: openwiki-source-a013ab626b658be44cc0c0a2
    resource: repo://plugins/spec-workflow/review-tracker/test/proof-report.test.mjs
  - id: openwiki-source-271422573082af3789cea4ec
    resource: repo://plugins/spec-workflow/review-tracker/test/property-manual-verification-prose.test.mjs
  - id: openwiki-source-65acea8be692ee9cae7e02b2
    resource: repo://plugins/spec-workflow/review-tracker/test/property-pin-prose-scope.test.mjs
  - id: openwiki-source-7ba7409729c2f116d763a29c
    resource: repo://plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs
  - id: openwiki-source-7ed42e1d9ce646b6b1be4455
    resource: repo://plugins/spec-workflow/review-tracker/test/release.test.mjs
  - id: openwiki-source-6dcb3e57dcf1d4ae71d3e012
    resource: repo://plugins/spec-workflow/review-tracker/test/repro-handoff.mjs
  - id: openwiki-source-09aa600086546941a265573d
    resource: repo://plugins/spec-workflow/review-tracker/test/repro-merge-strict.test.mjs
  - id: openwiki-source-93ec1b47c5ad38aaea4556f4
    resource: repo://plugins/spec-workflow/review-tracker/test/rt-persist.zsh
  - id: openwiki-source-60e77c0d9d8d73203399d033
    resource: repo://plugins/spec-workflow/review-tracker/test/rt-shard.zsh
  - id: openwiki-source-cb3055454b8d4dd00fe13ef6
    resource: repo://plugins/spec-workflow/review-tracker/test/run-all-selftest.sh
  - id: openwiki-source-e08c4e0ab178189ce06000b3
    resource: repo://plugins/spec-workflow/review-tracker/test/run-all.sh
  - id: openwiki-source-c38288e5129ee5cd4be7a080
    resource: repo://plugins/spec-workflow/review-tracker/test/skill-text-negated-rules.test.mjs
  - id: openwiki-source-6a1304fed1a89be37e1e11ff
    resource: repo://plugins/spec-workflow/review-tracker/test/skill-text.test.mjs
  - id: openwiki-source-3f8694856b08db2a6cc0ae11
    resource: repo://plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs
  - id: openwiki-source-4090646be7d9c0a50b3633d5
    resource: repo://plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs
  - id: openwiki-source-bd28943f63536f1f6ffc42cf
    resource: repo://plugins/spec-workflow/review-tracker/test/test-gate-model.sh
  - id: openwiki-source-85295bb28acca81888cb0d8b
    resource: repo://plugins/spec-workflow/review-tracker/test/test-impl-seq.sh
  - id: openwiki-source-9474c9489b3ec9d9accf978a
    resource: repo://plugins/spec-workflow/review-tracker/test/test-orchestration.sh
  - id: openwiki-source-bd4901b49f86573fdee11240
    resource: repo://plugins/spec-workflow/review-tracker/test/test-pr-stage.sh
  - id: openwiki-source-433eab39d8ea9e5e7212c384
    resource: repo://plugins/spec-workflow/review-tracker/test/test-runners.sh
  - id: openwiki-source-183506df03d580fe097703fa
    resource: repo://plugins/spec-workflow/review-tracker/test/tlc-live.sh
generated: { by: "openwiki/0.9.0", at: "2026-11-27T04:18:25.655Z" }
---

# Test Suite and Release Contracts

Start with the boundary that changed. A parser or refusal test can prove a specific rule; it cannot prove that MCP exposes it correctly or that a runner executes it. Add a broader test when the change crosses one of those boundaries. The lifecycle decisions belong in the tracker and deterministic runners, not just in skill instructions. See the [tracker runtime](../architecture/tracker-runtime.md) for those ownership boundaries.

## Pick the smallest meaningful test

| If you changed… | Start here and check… |
|---|---|
| Plan parsing, path grounding, or edit scope | [`builds-on.test.mjs`](../../plugins/spec-workflow/review-tracker/test/builds-on.test.mjs) checks the step's own repo at the base commit and files declared by direct or transitive dependencies. A missing `Builds on:` line warns; an invalid citation is a problem. A shared citation alone does not serialize routing. [`tamper-builds-on.test.mjs`](../../plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs) checks the other half: a read-only citation, including a continuation, does not exempt edits to a protected file or check script. |
| Property-check scope | [`no-property-pins.test.mjs`](../../plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs) checks that new builds refuse property markers, `## Property files`, or runnable TLC checks and point to `spec-guard`; it also checks that an unstamped historical run with pins can resume. For false positives in prose use the `property-*-prose.test.mjs` regressions; for guard recording use [`spec-guard.test.mjs`](../../plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs) with its fake checker. |
| Recipe validation, approval, creation, or preflight | Use the focused environment tests below to distinguish the drafted recipe, terminal approval, and build preflight. Call `create_impl_run` directly for a creation refusal (`creation-gate*.test.mjs`). For successful new-rules builds use the [realign helper](../../plugins/spec-workflow/review-tracker/test/helpers/realign.mjs): it provides temporary Git repos, plan and recipe writers, and a fake-Docker preflight that must return `ready: true` before creation. Empty environment rows do not make a refusal a pass. |
| Deployment provenance or gate inheritance | [`approved-deployments.test.mjs`](../../plugins/spec-workflow/review-tracker/test/approved-deployments.test.mjs) covers rejecting alternative Compose sources when a recipe is approved, workspace recipe union, unhealthy-start cleanup, and close refusing missing or wrong recipe hashes. [`approved-deployment-gate-run.test.mjs`](../../plugins/spec-workflow/review-tracker/test/approved-deployment-gate-run.test.mjs) checks that a rules-2 gate uses the build's pinned recipe and that editing or reapproving different content causes the same refusal as the parent build, before Docker runs. |
| Report output or merge check accounting | [`proof-report.test.mjs`](../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs) pins the opening `## Proof` table: plan order, receipt and revision from the **last** merge, workspace heads, `Not shown locally` reasons, and missing proof after an abort. [`repro-merge-strict.test.mjs`](../../plugins/spec-workflow/review-tracker/test/repro-merge-strict.test.mjs) checks that a reproduction sharing an acceptance check's command marks every matching row `require_ran` while preserving its criterion and carrying reproduction IDs. Exit zero with only a Node file-level TAP entry following `1..0` is not a pass; a real executed test is. Use [`test-repro-handoff.sh`](../../plugins/spec-workflow/review-tracker/test/test-repro-handoff.sh) for the broader finding-to-test handoff. |
| Legal transitions, ordering, or recovery | [`test-impl-seq.sh`](../../plugins/spec-workflow/review-tracker/test/test-impl-seq.sh) runs seeded build sequences in memory, then samples the same driver through a real server. It checks invariants after every call, non-mutation on refusal, and that issuing `impl_status.next[0]` can drive a run to `complete` or `wave_cap`. [`test-gate-model.sh`](../../plugins/spec-workflow/review-tracker/test/test-gate-model.sh) varies review arrival order and checks generated transitions against the expected hold state and `next_action`. For targeted fault injection and retries start with [`test-reliability.sh`](../../plugins/spec-workflow/review-tracker/test/test-reliability.sh). |
| Orchestration prompts, pause, or timing | [`test-orchestration.sh`](../../plugins/spec-workflow/review-tracker/test/test-orchestration.sh) locates [`orchestration.mjs`](../../plugins/spec-workflow/review-tracker/test/orchestration.mjs) via `RT_TD` or the wrapper's directory, runs it without forwarding arguments, and leaves the pass/fail summary to Node. It calls real handlers against legacy builds with hand-written worker output, not live lanes. It tests defect streaks across lanes, replan in status and prompts, optional `PRIOR` lines, ready-time accounting, assignment refusal while paused (recording still works), mechanical `next_actions` and their replan hold, the unattended flag, and older trackers without those fields. To select by name, pass a regex as the first argument to `node …/orchestration.mjs` itself and verify a positive pass count. |
| Runner execution, MCP, or startup | [`test-runners.sh`](../../plugins/spec-workflow/review-tracker/test/test-runners.sh) exercises the real lane and merge runners in real Git repos with a fake executor. For on-the-wire tool contracts use the shell suites: their [persistent harness](../../plugins/spec-workflow/review-tracker/test/rt-persist.zsh) sends JSON-RPC over stdio. By contrast, in-process tests set `REVIEW_TRACKER_NO_STDIO=1` before import and call `tools[name].run(args)` directly. Use the `launcher` or `state-dir` shard if the change is to startup or state location. |

For the underlying rules, see [Plan Review](../workflows/plan-review.md), [Build Waves](../workflows/build-waves.md), and [Recovery](../operations/recovery.md).

### Environment checks: draft, approval, and build readiness

- **Draft validation:** [`environment-check.test.mjs`](../../plugins/spec-workflow/review-tracker/test/environment-check.test.mjs) calls the `check-environment.mjs` entrypoint function in-process, capturing JSON and using fake Docker. Static mode accepts a valid unapproved recipe and runs Compose `config` on a snapshot, but neither runs recipe setup nor starts containers. The tests distinguish deploy-time model refusals, unresolved `${...}`, a HEAD that isn't the base tip, and workspace name collisions from warnings for tracked changes or an image-only listed service. They also check the workspace hash and recipe lookup from a linked worktree.
- **Trial:** The same file verifies that a wrong `--expect` or an invalid draft prevents setup. With the expected hash, the trial runs host setup and tool checks and starts and stops one simulated deployment, writing neither approval nor a preflight pass. A successful trial is not build readiness.
- **Trial approval:** `--trial --expect … --approve` records the trialled hash and excludes `.spec-ralph/`, but still writes no build preflight pass. The tests refuse failed setup, tool, or service checks, a tracked recipe, and edits during the trial. A workspace with a failing repo approves neither in the fixture; once both pass, both approvals appear.
- **Terminal approval and recipe loading:** [`environment.test.mjs`](../../plugins/spec-workflow/review-tracker/test/environment.test.mjs) checks byte-level hashes, non-terminal or wrong input, invalid recipes, Git exclusions, workspace path rebasing and union hashes, and absence of approval fields in MCP tool schemas. The narrower [`environment-approval-exact-input.test.mjs`](../../plugins/spec-workflow/review-tracker/test/environment-approval-exact-input.test.mjs) and [`environment-approval-update.test.mjs`](../../plugins/spec-workflow/review-tracker/test/environment-approval-update.test.mjs) rule out padded hash input and approval of bytes changed after the prompt. For path validation, use the closest targeted fixture; for example, [`environment-secret-env-file-symlink.test.mjs`](../../plugins/spec-workflow/review-tracker/test/environment-secret-env-file-symlink.test.mjs) proves that a Compose `env_file` referring to a declared secret is refused even via a symlink.
- **Build preflight:** `env-preflight*.test.mjs` exercise the fake-Docker preflight items, the separate pass record, and cleanup or retry. For example, [`env-preflight-direct-stop-retry.test.mjs`](../../plugins/spec-workflow/review-tracker/test/env-preflight-direct-stop-retry.test.mjs) checks that failed teardown leaves preflight not ready but returns deployment IDs that `stop_deployment` can retry under the direct server's default state configuration.

## Release contracts: plugin 0.23.0, tracker 1.26.0

[`realign-e2e.test.mjs`](../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs) shares one walkthrough across the **P-25** pins:

```mermaid
flowchart TD
    NoApproval["Unapproved recipe: creation refused"] --> Approval["Approve through the recipe module"]
    Approval --> NoPass["No matching preflight: creation refused"]
    NoPass --> Build["Pass preflight and create rules-2 build"]
    Build --> WaveOne["Route, merge, and gate the first wave"]
    WaveOne --> WaveTwo["Route, merge, and gate the dependent wave"]
    WaveTwo --> Refused["Replace AC-2 receipt hash: complete refused"]
    Refused --> Closed["Restore receipts and close complete"]
    Closed --> Proof["Assert the opening proof table"]
```

P-25 walks one two-criterion build from the creation refusals to its final report.

- **P-25.1** checks the full approval command in the refusal, no tracker creation on either refusal, and a stored `rules: 2` build with a passing preflight, the approved hash and clean `Builds on:` declarations. The fixture approves through the same module as `approve-environment.mjs`; it runs neither that CLI nor the environment-authoring trial in this walkthrough.
- **P-25.2** tampers with `AC-2`'s receipt hashes after two gated waves. The rejected close names `AC-2`, not `AC-1`, without closing `complete`; restoring the receipts lets it close. The last merge has an approved-recipe receipt for each criterion.
- **P-25.3** compares the exact opening `## Proof` block, including `Not shown locally: none`, criterion order, distinct receipt IDs and the last merge's revision. It also rejects duplicate criterion or receipt rows elsewhere, allowing receipt rows in the deployment evidence table.

P-25 uses real tracker/runner paths and Git, scripted executors, canned attestation and review output, and fake `docker` on `PATH`. It proves that the build lifecycle enforces and reports the simulated deployment evidence, not that a real service started or that a model found the right defects.

[`release.test.mjs`](../../plugins/spec-workflow/review-tracker/test/release.test.mjs) is **P-24**. The manifest and marketplace are pinned to `0.23.0` and `SERVER_VERSION` and stated skill floors to `1.26.0`. The README text assertion still targets the **0.22.0** local-proof notes, alongside the updated known-issue wording. The fixture also checks underscore aliases, the preview's one-line stderr and nonzero exit outside Git, absence of `red_first` in tool descriptions and schemas, and exclusion of `error.log`. It runs the `tlc-check` contract shard under a long temp path and checks the live OrbStack test's source for the second-wave receipt path with no direct build-state writes. A source check is not a live deployment.

[`test-pr-stage.sh`](../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh) reads `SERVER_VERSION` from `server/review-tracker.mjs` and compares it with stdio `list_runs`, rather than duplicating the release literal. It checks [PR Review](../workflows/pr-review.md) prompt skeletons and placeholder refusals, and assigns a lane in a fixture PR-head repo. There is no deployment: the test exercises missing-evidence refusals, the operator-ruling exception, and a receipt-free PR `CONFIRM` that is stored as `read` and counts for no evidenced confirmation. Citing a nonexistent receipt still fails.

[`skill-text.test.mjs`](../../plugins/spec-workflow/review-tracker/test/skill-text.test.mjs) checks wording in context: `Project state` follows `Goal` and blocks approval in both the entity block and the later instruction; every plan step gets `Builds on:` and preview warnings or problems block the approval offer; property-pin instructions move out of interview and plan; and the guard row requires a `complete` build and a rooted guards-file path. The final brief must actually offer guard, which starts only on the operator's Go. Separate pins in this **file** also cover 0.23.0: `/spec-environment` writes only on **Write it** and approves through the trial, while `spec-flow` only offers it and `spec-ralph` never writes or approves a recipe.

The in-memory reversals and [`skill-text-negated-rules.test.mjs`](../../plugins/spec-workflow/review-tracker/test/skill-text-negated-rules.test.mjs) keep those predicates honest. The child process substitutes text on read and must report exactly one executed test with `not ok` for the selected pin. Focused mutations delete either [Project state gate](../../plugins/spec-workflow/review-tracker/test/project-state-gate-deletion.test.mjs), replace withholding approval with [merely disclosing preview issues](../../plugins/spec-workflow/review-tracker/test/plan-builds-on-approval-pin.test.mjs), or move the [guard output to an unrelated root](../../plugins/spec-workflow/review-tracker/test/guard-stage-rooted-output-pin.test.mjs). These are text contracts, not tests of agent compliance.

## Run, isolate, and diagnose

From the repository root:

```sh
node --test-name-pattern="^P-6\." plugins/spec-workflow/review-tracker/test/environment.test.mjs
node plugins/spec-workflow/review-tracker/test/environment-check.test.mjs
RT_ONLY=pr-stage RT_JOBS=1 RT_KEEP=1 zsh plugins/spec-workflow/review-tracker/test/run-all.sh
zsh plugins/spec-workflow/review-tracker/test/run-all.sh
node --test orca-plugin/test
```

For a named pin, run the explicit `node:test` file **directly** with `--test-name-pattern`. A nonmatching pattern can look like one passing file under `node --test`; the direct invocation reports `tests 0`. Verify that the intended named test ran, not just that the command returned zero. For broad coverage, the [`node-tests`](../../plugins/spec-workflow/review-tracker/test/node-tests.sh) shard uses `node --test --test-reporter=tap` across `test/*.test.mjs`, prints a filtered output tail, and translates TAP totals into the shard summary while preserving Node's exit status. Use direct execution to see details if the tail isn't enough.

Orca is separate. [`read-state.test.mjs`](../../orca-plugin/test/read-state.test.mjs) projects fixture files into board and run views: for example, an open `HELD` review keeps its resume command and residue, a workspace picks its latest build from `state.json`, and a finished build has no next command. [`worker.test.mjs`](../../orca-plugin/test/worker.test.mjs) uses a mocked host. Neither substitutes for testing inside the [Orca panel](../integrations/orca-panel.md).

[`run-all.sh`](../../plugins/spec-workflow/review-tracker/test/run-all.sh) selects whole suites or groups of numbered sections. `RT_ONLY` matches a **shard name substring**, not a suite filename or Node pin; confirm the expected shard actually appears in the results. `RT_JOBS` limits parallel shards (default 50; `1` preserves the same shard boundaries). [`rt-shard.zsh`](../../plugins/spec-workflow/review-tracker/test/rt-shard.zsh) generates a script with remapped scratch paths under a private temp root, clears inherited tracker state location, and starts it in a separate process session. Numbered selections retain setup, helper definitions and the footer; keep sections that share state or run IDs together. Shards disable fsync, Rex and host port probing for isolation; that is not live coverage of those behaviors.

The runner is intended for local macOS testing (Node 22 and `uv`, with BSD tools and `sandbox-exec` for relevant fixtures). On Linux, install `zsh` and `jq` and compare path-sensitive failures against `main` before treating them as regressions. See [Development](../../docs/development.md) for platform details.

`RT_LOGS` picks the log directory; by default a new temp log directory is kept. Open `<shard>.log` for captured output and use `.rc` and `.sec` for exit status and duration. A shard needs a result from the current invocation, exit zero, and a last nonblank line with positive passes and zero failures. [`run-all-selftest.sh`](../../plugins/spec-workflow/review-tracker/test/run-all-selftest.sh) exercises missing, zero, diagnostic-only, trailing-output, unreadable, and stale-result cases. `RT_KEEP=1` preserves the private root when the shard process exits nonzero; it does not preserve roots for a summary-only failure with exit zero.

The **legacy switch is test-only**. Older shell fixtures start through [`legacy-server.mjs`](../../plugins/spec-workflow/review-tracker/test/legacy-server.mjs); older in-process build fixtures can call `setLegacyRules(true)`. That skips the new creation gate so the old fixture shape (no runtime or approved recipe) still works, and marks created runs with `rules_note: "legacy rules (test harness)"` instead of `rules: 2`. There is no production environment variable or tool parameter for this switch. Resuming an existing unstamped historical run is separate from creating a legacy fixture. New-rules fake-Docker tests leave the creation gate on and substitute Docker, not the tracker rules.

## When to go live

The normal suite avoids paid model calls and keeps the live checks out of `run-all.sh`. Use [`tlc-live.sh`](../../plugins/spec-workflow/review-tracker/test/tlc-live.sh) when changing the real checker boundary: it runs a pinned TLC jar with Java 11+ (or `FORCE_CONTAINER=1` with Docker), testing holds, violations, unreachable witnesses, and guard recording. Use [`orbstack.mjs`](../../plugins/spec-workflow/review-tracker/test/orbstack.mjs) for actual Compose/receipt behavior. It needs a running OrbStack context and local `nginx:latest`. It runs checks in containers and follows a gate finding into a second wave's real merge, checking that the finding receipt is bound to the merged head and can be cited by the `FIXED` attestation.

```sh
zsh plugins/spec-workflow/review-tracker/test/tlc-live.sh
node plugins/spec-workflow/review-tracker/test/orbstack.mjs
```
