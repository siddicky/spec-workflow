---
type: guide
title: Test Suite and Sharding
description: Run and target review-tracker contract shards and Orca tests, interpret their results, and choose coverage for lifecycle invariants and live runtime evidence.
tags: [testing, review-tracker, contract-tests, orca, orbstack]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-25T18:39:58.657Z
sources:
  - id: openwiki-source-70991026f1538e8215a8789e
    resource: repo://docs/development.md
  - id: openwiki-source-385e8348f9dc91e4d21d43b4
    resource: repo://orca-plugin/README.md
  - id: openwiki-source-6912e61a0496e3a23edeb34d
    resource: repo://orca-plugin/test/read-state.test.mjs
  - id: openwiki-source-f8f7485c982d16fb1dbda63a
    resource: repo://orca-plugin/test/worker.test.mjs
  - id: openwiki-source-5077f548f21a4d8bd1c191a8
    resource: repo://plugins/spec-workflow/review-tracker/test/impl-invariants.mjs
  - id: openwiki-source-64a4b52e82f83b45a147a5a1
    resource: repo://plugins/spec-workflow/review-tracker/test/node-tests.sh
  - id: openwiki-source-bc86c7a63b5a441fea61ce62
    resource: repo://plugins/spec-workflow/review-tracker/test/orbstack.mjs
  - id: openwiki-source-93ec1b47c5ad38aaea4556f4
    resource: repo://plugins/spec-workflow/review-tracker/test/rt-persist.zsh
  - id: openwiki-source-60e77c0d9d8d73203399d033
    resource: repo://plugins/spec-workflow/review-tracker/test/rt-shard.zsh
  - id: openwiki-source-cb3055454b8d4dd00fe13ef6
    resource: repo://plugins/spec-workflow/review-tracker/test/run-all-selftest.sh
  - id: openwiki-source-e08c4e0ab178189ce06000b3
    resource: repo://plugins/spec-workflow/review-tracker/test/run-all.sh
  - id: openwiki-source-85295bb28acca81888cb0d8b
    resource: repo://plugins/spec-workflow/review-tracker/test/test-impl-seq.sh
  - id: openwiki-source-bd4901b49f86573fdee11240
    resource: repo://plugins/spec-workflow/review-tracker/test/test-pr-stage.sh
  - id: openwiki-source-a329295f7984f68d8f53b804
    resource: repo://plugins/spec-workflow/review-tracker/test/test-property-pins.sh
  - id: openwiki-source-82564d3c7dab93b8823a96ad
    resource: repo://plugins/spec-workflow/review-tracker/test/test-tlc-check.sh
  - id: openwiki-source-4432b2db8a55ee61297596e8
    resource: repo://plugins/spec-workflow/review-tracker/test/test-workflow-preflight.sh
generated: { by: "openwiki/0.9.0", at: "2026-11-25T18:39:58.657Z" }
---

# Test Suite and Sharding

The tracker suites exercise server-owned lifecycle rules without paid model calls. The parallel runner uses the packaged review-tracker server, while individual suites range from pure model checks to real Git repositories and fake executors. The Orca panel has a separate Node test suite. See [Build Waves](../workflows/build-waves.md), [Plan Review](../workflows/plan-review.md), and [Orca Panel](../integrations/orca-panel.md) for the behaviors under test.

## Run and target tracker contracts

From the repository root:

```sh
zsh plugins/spec-workflow/review-tracker/test/run-all.sh
RT_ONLY=impl-seq RT_JOBS=1 zsh plugins/spec-workflow/review-tracker/test/run-all.sh
zsh plugins/spec-workflow/review-tracker/test/test-workspace.sh
```

`RT_ONLY` is a substring match against **shard names**, not file names or section numbers; it can select multiple shards. A standalone suite runs its whole file rather than the runner's selected section groups. The runner lists long shards first and dispatches the selected list in parallel with `xargs`.

| Environment variable | Meaning |
| --- | --- |
| `RT_JOBS` | Maximum concurrent shards; default 50. Set to 1 for sequential execution of the same shards. |
| `RT_ONLY` | Select names containing this text. |
| `RT_LOGS` | Directory for per-shard `.log`, `.rc`, `.sec`, and `.run` files; defaults to a new retained `rt-logs.*` directory under the physical `TMPDIR` (or `/tmp`). |
| `RT_KEEP` | A nonempty value retains a shard root when its process exits nonzero; it does not retain a zero-exit shard that later fails summary validation. |
| `RT_SHARDS` | Newline-separated `name|file|sections|arguments` records replace the built-in list; intended for the runner self-test. |

Each record selects a whole file or numbered `print "== ` sections. The shard generator retains the preamble, footer from `#### FOOTER`, and helper functions from unselected sections. Sections sharing state must be grouped together when editing the list. The built-in rules in [`run-all.sh`](../../plugins/spec-workflow/review-tracker/test/run-all.sh) are:

| Runner rule | Source test file and section selection |
| --- | --- |
| `workspace-*` | `test-workspace.sh`: 1–5, 6–7 plus 11, and 8–10. |
| `runners-*` | `test-runners.sh`: 12–16, 1–2 plus 6, 3–5, 10–11 plus 17–18, and 7–9; each group also runs section 19. |
| `impl-*` section shards | `test-impl.sh`: 5–6 plus 9–16, 7–8, 38, 39, 18–23, 35–37, 32–34, 30–31, 27–29, 24–26, 40–41, 1–4, and 17. |
| Whole-file shards | `test-dispatch.sh`, `test-repro-handoff.sh`, `test-v19.sh`, `test-orchestration.sh`, `test-reliability.sh`, `test-gate-model.sh`, `test-integration-wiring.sh`, `test-ref-diffs.sh`, `test-audit-fixes.sh`, `test-env-dedupe.sh`, `test-experiment.sh`, `test-vacuous-checks.sh`, `test-impl-seq.sh`, `test-impl-v19.sh`, `test-executor-recovery.sh`, `test-pins-and-lanes.sh`, `test-escalation.sh`, `companions.sh`, `test-test-edit-fallback.sh`, `test-rex.sh`, `test-v13.sh` through `test-v16.sh`, `test-close-run.sh`, `test-pr-stage.sh`, `launcher.sh`, `test-jev-integrity.sh`, `test-ready-time.sh`, `state-dir.sh`, `node-tests.sh`, `run-all-selftest.sh`, `test-workflow-preflight.sh`, `test-tlc-check.sh`, and `test-property-pins.sh`. |

All these source files live in `plugins/spec-workflow/review-tracker/test/`. Names do not always encode every selected section: notably, section 19 of `test-runners.sh` is repeated in every runner shard. Consult the records before changing section boundaries. The `node-tests` shard runs all `*.test.mjs` files in that directory with Node's TAP reporter, extracts its pass and fail counts into the shard summary, and propagates the Node process exit status.

```mermaid
flowchart TD
    A["Built-in or RT_SHARDS records"] --> B["Filter names with RT_ONLY"]
    B --> C["Dispatch with xargs"]
    C --> D["Generate isolated shard script"]
    D --> E["Run in private session and collect result"]
    E --> F["Validate run marker, exit and summary"]
```

The runner selects records, isolates each script, and validates its recorded result.

`rt-shard.zsh` rewrites fixed test paths into a private temporary root, starts the generated script in its own session, clears inherited `REVIEW_TRACKER_STATE_DIR`, and sets the companion root. It disables fsync and host port probing for parallel tests, so these runs do not test durability or real port probing. It also sets `REVIEW_TRACKER_REX=0` to prevent a developer's Rex terminal from turning lanes into live sessions; `test-rex.sh` covers that path. Tests using `rt-persist.zsh` reuse a server with a private state index; handlers reread disk, and calls with a changed relevant environment fall back to a one-shot server. A failed script-generation pipeline or empty generated script is an error.

### What counts as a pass

For every selected shard, the runner requires a result marker from the current invocation, exit status zero, and a final nonempty log line exactly of the form `N passed, 0 failed`, with `N > 0` (the runner also accepts the literal leading `\n` emitted by some test print helpers). A quoted summary in a diagnostic, a zero-check run, or output after the summary is not a pass. It removes old selected results before dispatch and checks a unique run ID, so stale successes cannot mask a crash. Dispatcher failures with `xargs` status at least 124 fail the run; status 123 is resolved by checking each shard. Failure output includes a diagnostic and the tail of non-`PASS` log lines. `run-all-selftest.sh` exercises these failure modes, including missing input and stale results.

The expected platform is macOS: suites use `/private/tmp`, BSD tools, and in some cases `sandbox-exec`. The development guide says there is no CI and asks contributors to run the suite locally before a PR with Node 22 and `uv`. On Linux, install `zsh` and `jq` and compare platform-related failures with `main`; some path-sensitive shards fail there. Two `test-impl.sh` checks need `uv` on the login `PATH`. The server dependency is vendored; no installation step is needed for it.

## Choosing coverage

| Change or invariant | Useful starting point |
| --- | --- |
| Build routing, resolution, checks and completion | `test-impl.sh` for hand-built states; `test-impl-seq.sh` and `impl-invariants.mjs` for generated lifecycle sequences. |
| Runner and workspace behavior | `test-runners.sh` uses real Git repos and a fake executor; `test-workspace.sh` covers multi-repo builds, ports and attribution. |
| Plan review and gates | `test-gate-model.sh`, the selected versioned suites, and `test-close-run.sh`. |
| PR review stage | `test-pr-stage.sh`, included as the whole-file `pr-stage` shard. |
| Failures and evidence | `test-reliability.sh`, `test-repro-handoff.sh`, `test-jev-integrity.sh`, `test-test-edit-fallback.sh`, and `test-vacuous-checks.sh`. |
| Orchestration and telemetry | `test-orchestration.sh`, `test-ready-time.sh`, `test-ref-diffs.sh`, `test-env-dedupe.sh`, and `test-integration-wiring.sh`. |
| Runner infrastructure | `run-all-selftest.sh`, `launcher.sh`, `state-dir.sh`, and `companions.sh`. |
| Workflow preflight and property pins | `test-workflow-preflight.sh`, `test-property-pins.sh`, and `test-tlc-check.sh`. |

The property-pin contracts cover model-file digest binding and integration with lane, merge, gate and preflight behavior. `test-tlc-check.sh` exercises the TLC runner's outcome and evidence rules with captured TLC output and fake tooling, without Java, Docker or network access. The separate `tlc-live.sh` runs against real TLC and is not in `run-all.sh`.

### PR-stage contracts

[`test-pr-stage.sh`](../../plugins/spec-workflow/review-tracker/test/test-pr-stage.sh) runs the packaged server with a private index. It creates a `skeleton_stage=pr` adversarial run with discover lenses and a verify lane, and checks PR inputs, review rules, and the instruction to treat PR content as data rather than instructions. PR skeletons omit plan and acceptance-criteria inputs. With `require_skeleton`, assignment rejects unfilled placeholders and missing sentinels; an unknown stage is also refused.

The test then creates a real local Git PR-head fixture and checks that assignment starts in that worktree. Without deployment receipts, mapping a report as new is allowed, but rejecting or deferring it and adopting or invalidating findings require the appropriate runtime evidence, subject to an explicit operator ruling. It also checks MINOR cross-examination and closing a run while an unadjudicated must-fix keeps the gate HELD. A PR runtime `CONFIRM` without a receipt is stored as a read-grade attestation and does not count as an evidenced confirm; a nonexistent cited receipt is refused, as is a receiptless confirm on a non-PR runtime run. These are contract checks without a live deployment; see [PR Review](../workflows/pr-review.md) for the workflow.

The sequence test uses fixed seeds, 400 in-process sequences by default, retained regression seeds, and a sample through a real server. It checks after each call that refused calls do not change state and that the first `impl_status.next` action is accepted. Its independent tracker reader checks, among other things, acyclic dependencies, unique finding ownership, preservation or waiver of acceptance checks, and monotonic change sequences. Its merge-manifest check prevents premature AC checks and merging closed-task branches. Completion requires no open tasks or later changes, a clean latest merge with all owed checks passing, and an OPEN gate. Add new cross-operation invariants to this independent checker and add representative transitions or regression seeds to the sequence driver; use focused contract tests for specific refusal and boundary cases.

A new server module may also need to be added to the copy commands in suites that stage server files in temporary directories. Keep new lifecycle rules in server or runner code with contract coverage, rather than only in skill prose; tests also enforce the no-push rule.

## Orca panel tests

```sh
node --test orca-plugin/test
```

These tests build temporary fixtures and clean them up. `read-state.test.mjs` checks board and run derivation, workspace scope, stored gates, residue and stage selection. `worker.test.mjs` supplies a mock Orca host and checks focused-workspace reads, paid-stage confirmation, sending to an idle Claude terminal versus launching one, and change notifications. Extend fixtures and reader tests for state projection changes; extend worker tests for host calls and action policy. They do not require a live Orca host.

## Live integration is separate

The standard `run-all.sh` shard list does **not** include the live OrbStack smoke test. Run it explicitly only with a running OrbStack Docker context and a locally available `nginx:latest` image:

```sh
node plugins/spec-workflow/review-tracker/test/orbstack.mjs
```

It creates temporary Git repositories and real deployments, tests verified, blocked and contradicted claims, source freshness, review obligations, build and workspace evidence, and stops deployments in a `finally` cleanup. It writes tracker state under its temporary root and removes that root afterward. This is a live container integration test, not a parallel shard or a paid model test; see [Runtime Evidence](../integrations/runtime-evidence.md). Separately, the documented `jev-calibrate.mjs --qset test-integrity` calibration makes live TypeSafe calls and requires a key; ordinary integrity contracts use fakes.
