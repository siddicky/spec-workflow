---
type: guide
title: Test Suite and Sharding
description: Choose a review-tracker shard or focused 0.22.0 regression, interpret runner failures, and distinguish fixture coverage from live OrbStack, TLC, and Orca integration.
tags: [testing, review-tracker, contract-tests, orca, orbstack]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-26T19:01:26.509Z
sources:
  - id: openwiki-source-2ce721d3119927128e317e53
    resource: repo://INSTRUCTIONS.md
  - id: openwiki-source-42bd705a9b9cebf20bd08f09
    resource: repo://testing/test-suite.md
generated: { by: "openwiki/0.9.0", at: "2026-11-26T19:01:26.509Z" }
---

# Test Suite and Sharding

The tracker contract suites exercise server-owned lifecycle rules without paid model calls. They range from in-process checks to packaged-server tests with real local Git repositories and fake executors. The Orca panel has a separate Node suite, and live tooling checks are separate from the tracker shard run.

The runner details below come from the [previous suite reference](../../testing/test-suite.md); the 0.22.0 test changes come from the [release update notes](../../INSTRUCTIONS.md). The scripts were not available to recheck in this snapshot. Use the active checkout's `run-all.sh` records when exact shell shard membership matters.

## Run and target tracker contracts

From the repository root:

```sh
zsh plugins/spec-workflow/review-tracker/test/run-all.sh
RT_ONLY=impl-seq RT_JOBS=1 zsh plugins/spec-workflow/review-tracker/test/run-all.sh
zsh plugins/spec-workflow/review-tracker/test/test-workspace.sh
```

`RT_ONLY` matches a substring of **shard names**, not file names or section numbers; it can select multiple shards. Running a shell suite directly runs its whole file rather than the runner's selected sections. The runner lists long shards first and dispatches the selected records through `xargs`.

| Environment variable | Meaning |
| --- | --- |
| `RT_JOBS` | Maximum concurrent shards; default 50. Set to 1 for sequential execution of the same shards. |
| `RT_ONLY` | Select names containing this text. |
| `RT_LOGS` | Directory for per-shard `.log`, `.rc`, `.sec`, and `.run` files; defaults to a new retained `rt-logs.*` directory under the physical `TMPDIR` (or `/tmp`). |
| `RT_KEEP` | A nonempty value retains a shard root when its process exits nonzero; it does not retain a zero-exit shard that later fails summary validation. |
| `RT_SHARDS` | Newline-separated `name|file|sections|arguments` records replace the built-in list; intended for the runner self-test. |

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/run-all.sh] file "../../plugins/spec-workflow/review-tracker/test/run-all.sh" does not exist. Fix the href or restore the target, then delete this comment. -->
Each record selects a whole file or numbered `print "== ` sections. In the documented layout, `workspace-*` splits `test-workspace.sh` into 1–5, 6–7 plus 11, and 8–10; `runners-*` splits `test-runners.sh` into 12–16, 1–2 plus 6, 3–5, 10–11 plus 17–18, and 7–9, repeating section 19 in every group. `test-impl.sh` also has explicit section groups. Section numbers are not necessarily reflected in shard names. The shard generator retains the preamble, footer from `#### FOOTER`, and helper functions from unselected sections. Keep sections that share state together when editing [the records](../../plugins/spec-workflow/review-tracker/test/run-all.sh).

```mermaid
flowchart TD
    A["Built-in or RT_SHARDS records"] --> B["Filter names with RT_ONLY"]
    B --> C["Dispatch with xargs"]
    C --> D["Generate isolated shard script"]
    D --> E["Run in private session and collect result"]
    E --> F["Validate run marker, exit and summary"]
```

The runner selects records, isolates each script, and validates its recorded result.

`rt-shard.zsh` rewrites fixed test paths into a private temporary root, runs the generated script in its own session, clears inherited `REVIEW_TRACKER_STATE_DIR`, and sets the companion root. It disables fsync, host port probing, and inherited Rex sessions for parallel tests. These runs therefore do not establish durability or real port behavior; `test-rex.sh` separately covers the Rex path. Tests using `rt-persist.zsh` reuse a server with a private state index; handlers reread disk, and calls with a changed relevant environment use a one-shot server instead. Failed generation or an empty generated script is an error.

### What counts as a pass

Each shard needs a result marker from the current invocation, exit status zero, and a final nonempty log line of the form `N passed, 0 failed` with `N > 0` (a literal leading `\n` is also accepted). A quoted summary in a diagnostic, a zero-check run, or output after the summary does not count. The runner clears old selected results and checks a unique run ID. An `xargs` status of at least 124 fails the run; status 123 is resolved by checking individual results. Inspect the per-shard log for full diagnostics; `run-all-selftest.sh` exercises missing, stale, and misleading results.

The documented development setup targets macOS with Node 22 and `uv`; the suites use `/private/tmp`, BSD tools, and in some cases `sandbox-exec`. On Linux, install `zsh` and `jq` and compare path-sensitive failures with `main`. Two `test-impl.sh` checks need `uv` on the login `PATH`. The server dependency is vendored.

## Choose a 0.22.0 regression

The whole-file `node-tests` shard runs the tracker test directory's `*.test.mjs` glob with Node's TAP reporter, converts its pass/fail counts into the runner summary, and propagates the Node exit status. This puts the release and focused `.test.mjs` files under one shard, not one shard per file. Use `RT_ONLY=node-tests` for that group; to isolate a single file, invoke Node directly and read TAP rather than the shell shard summary:

```sh
node --test plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs
node --test plugins/spec-workflow/review-tracker/test/builds-on.test.mjs plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs
```

| Change | Regression to run |
| --- | --- |
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
| Cross-stage build proof | [`realign-e2e.test.mjs`](../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs) is P-25, the end-to-end regression for the realigned workflow. Start here when a change spans approved environment, preflight, and completion evidence rather than one refusal. This is not the live OrbStack smoke test. |
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/release.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/release.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
| Release contract | [`release.test.mjs`](../../plugins/spec-workflow/review-tracker/test/release.test.mjs) is P-24. Run it for release changes as well as the PR-stage shell check when tracker version reporting changes. |
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/skill-text.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/skill-text.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
| Operator skill instructions | [`skill-text.test.mjs`](../../plugins/spec-workflow/review-tracker/test/skill-text.test.mjs) and its mutation checks cover the written contract. Mutation checks ask whether altered text is caught, not whether a model follows the intact skill or whether the tracker enforces it. Pair them with behavioral tests when changing a server rule. |
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/builds-on.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/builds-on.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
| `Builds on:` parsing and enforcement | [`builds-on.test.mjs`](../../plugins/spec-workflow/review-tracker/test/builds-on.test.mjs) for parsing step names and file declarations from the full step body and using the stored data in routing; [`tamper-builds-on.test.mjs`](../../plugins/spec-workflow/review-tracker/test/tamper-builds-on.test.mjs) for the tamper guard. See [Plan Review](../workflows/plan-review.md). |
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
| New-build property refusal | [`no-property-pins.test.mjs`](../../plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs) for the refusal boundary: a `[property: ...]` pin, a `## Property files` section, or an executable tracker check invoking `tlc-check.sh` is rejected; ordinary prose is not a check command. |
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/repro-handover.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/repro-handover.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/repro-merge-strict.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/repro-merge-strict.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
| Reproduction ownership and strict proof | [`repro-handover.test.mjs`](../../plugins/spec-workflow/review-tracker/test/repro-handover.test.mjs) for transfer when a task is closed or superseded; [`repro-merge-strict.test.mjs`](../../plugins/spec-workflow/review-tracker/test/repro-merge-strict.test.mjs) for running reproductions as strict rows at every merge. A successful process exit alone is not proof: `check-delta.mjs` refuses Node file-only output after an unindented `1..0`, cached or count-less Go output, and all-skipped runs. See [Build Waves](../workflows/build-waves.md). |
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
| Completion report | [`proof-report.test.mjs`](../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs) for the opening proof table in `report.md`, which `proofSection` derives from the last merge, rather than from lane prose. |

### Property tests answer different questions

`test-property-pins.sh` covers the **legacy** build path: model-file digest binding and integration with lanes, merges, gates, and preflight. It is not evidence that a new build accepts property pins. For the current refusal use `no-property-pins.test.mjs`. For new formal guards, use the separate, optional `/spec-guard` stage **after** a build closes `complete`: it works on operator-selected known issues and writes `<slug>.guards.md`. See [Spec Pipeline](../workflows/spec-pipeline.md). The guard workflow is not a build gate.

The shell `test-tlc-check.sh` checks outcome and evidence handling with captured TLC output and fake tooling, without Java, Docker, or network access. The separate `tlc-live.sh` checks real TLC and is not part of `run-all.sh`. Passing a property-pin or TLC fixture does not demonstrate a live guard run.

### PR-stage contracts

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh] file "../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh" does not exist. Fix the href or restore the target, then delete this comment. -->
The whole-file `pr-stage` shard runs [`test-pr-stage.sh`](../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh) against the packaged server with a private index. Its version assertion reads `SERVER_VERSION` from server source rather than hard-coding the expected version. It checks PR discover and verify skeletons: PR content is data, plan and acceptance-criteria inputs are absent, and `require_skeleton` refuses unfilled placeholders or missing sentinels. Unknown stages are refused.

<!-- openwiki: broken internal link [../workflows/pr-review.md] file "../workflows/pr-review.md" does not exist. Fix the href or restore the target, then delete this comment. -->
A local Git PR-head fixture checks lane working directory without deploying a runtime. Mapping a report as new is allowed without receipts; rejection, deferral, adoption, and invalidation are subject to evidence or operator rulings. The suite also covers MINOR cross-examination and closing with a HELD gate for an unadjudicated must-fix. Receiptless PR runtime `CONFIRM` is read-grade rather than evidenced; a nonexistent cited receipt or a receiptless confirm on a non-PR runtime run is refused. See [PR Review](../workflows/pr-review.md).

## Pick shell coverage by boundary

| Change | Useful starting point |
| --- | --- |
| Build routing, resolution, and completion | `test-impl.sh` for hand-built states; `test-impl-seq.sh` and `impl-invariants.mjs` for generated lifecycle sequences. |
| Runners and workspaces | `test-runners.sh` uses real Git repos and a fake executor; `test-workspace.sh` covers multi-repo builds, ports, and attribution. |
| Plan gates and closing | `test-gate-model.sh`, the versioned suites, and `test-close-run.sh`. |
| Failure and evidence handling | `test-reliability.sh`, `test-repro-handoff.sh`, `test-jev-integrity.sh`, `test-test-edit-fallback.sh`, and `test-vacuous-checks.sh`. `test-repro-handoff.sh` is a separate shell suite, not the Node task-transfer regression. |
| Orchestration and telemetry | `test-orchestration.sh`, `test-ready-time.sh`, `test-ref-diffs.sh`, `test-env-dedupe.sh`, and `test-integration-wiring.sh`. |
| Runner infrastructure | `run-all-selftest.sh`, `launcher.sh`, `state-dir.sh`, and `companions.sh`. |

The sequence test uses fixed seeds, 400 in-process sequences by default, retained regression seeds, and a sample through a real server. It checks after each call that refusals leave state unchanged and that the first `impl_status.next` action is accepted. Its independent reader checks acyclic dependencies, unique finding ownership, preservation or waiver of acceptance checks, and monotonic change sequences. It checks merge manifests for premature acceptance checks and closed-task branches. Completion requires no open tasks or later changes, a clean latest merge with all owed checks passing, and an OPEN gate. Add cross-operation invariants to the independent checker and add representative transitions or regression seeds to the sequence driver. Use a focused test for a single refusal. When adding a server module, check suites that copy server files to temporary directories.

## Separate fixture and live integration runs

**Orca panel:** `node --test orca-plugin/test` runs temporary fixtures without a live Orca host. `read-state.test.mjs` checks projection of runs, workspace scope, gates, residue, and stage selection. `worker.test.mjs` uses a mock host to check focused-workspace reads, paid-stage confirmation, dispatch to an idle Claude terminal versus launching one, and change notifications. See [Orca Panel](../integrations/orca-panel.md).

**OrbStack:** the live smoke test is outside the standard shard list. Run it explicitly with a running OrbStack Docker context and a local `nginx:latest` image:

```sh
node plugins/spec-workflow/review-tracker/test/orbstack.mjs
```

It uses temporary Git repositories and real deployments to check verified, blocked, and contradicted claims, source freshness, review obligations, and build and workspace evidence. It stops deployments in cleanup and removes the temporary root. See [Runtime Evidence](../integrations/runtime-evidence.md) for what receipts prove.

**TypeSafe:** `jev-calibrate.mjs --qset test-integrity` makes live calls and requires a key. Ordinary integrity contracts use fakes.
