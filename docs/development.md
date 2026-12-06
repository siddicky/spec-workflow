# Development

## Repository layout

```
.claude-plugin/marketplace.json       the local marketplace (spec-workflow-local)
docs/                                 these pages
plugins/spec-workflow/
  .claude-plugin/plugin.json          plugin manifest and version
  .mcp.json                           starts the review-tracker server
  README.md                           release notes, version by version
  skills/
    spec-interview/SKILL.md
    spec-ralplan/SKILL.md             + reference.md (review-loop mechanics)
    spec-ralph/SKILL.md
    spec-flow/SKILL.md                + scripts/preview_plan.mjs, workspace_info.mjs
    spec-guard/SKILL.md               + property-checks.md, scripts/tlc-check.sh, scripts/guard-record.mjs
  review-tracker/
    server/                           the MCP server (Node ESM, no build step)
      review-tracker.mjs              entry point, plan-review tools, gate
      impl.mjs                        build tools: plan parsing, routing, lanes, merges, gates
      environment.mjs                 the environment recipe: load, validate, hash, approval record, union of Compose models
      env-preflight.mjs               the preflight's end-to-end check of an approved recipe
      workspace.mjs                   workspace discovery, state.json, file locks
      ports.mjs                       lane port registry
      gate-model.mjs                  plan-review gate decisions
      orchestration.mjs               replan signal, next_actions, report sections (pure)
      ready-time.mjs                  ready-work timing arithmetic (pure)
      jev-integrity.mjs               optional TypeSafe test-edit flags
      test-paths.mjs                  the one test-file matcher
      calibration/                    test-edit flag calibration data and reports
    bin/                              deterministic runners
      approve-environment.mjs         the operator's command that approves a recipe
      lane-iter.mjs                   one execute-then-check iteration in a lane worktree
      wave-merge.mjs                  merge a wave and run its checks
      check-delta.mjs                 failure signatures, baseline delta
      ready-time.mjs                  read-only ready-time summary of a tracker file
      dispatch.mjs                    the unattended dispatcher
      decider.mjs                     its decider command, prompt and session runner
    companions/                       one script per lane CLI: claude, codex, grok, muse
    hooks/no-push/pre-push            copied into each lane's <out-dir>/hooks and injected into its executor; blocks every push
    test/                             contract suites (zsh) and the parallel runner
    KNOWN-ISSUES.md
```

The server's only dependency, `@typesafe-ai/sdk`, is vendored in `server/node_modules`; there is nothing to install.

## Running the tests

```
zsh plugins/spec-workflow/review-tracker/test/run-all.sh
```

It splits every suite into shards and runs them in parallel, each in a private temp root with its own tracker server. Options, as environment variables:

| Variable | Effect |
|---|---|
| `RT_JOBS=<n>` | shards at once (default 50) |
| `RT_ONLY=<text>` | only shards whose name contains the text |
| `RT_LOGS=<dir>` | where each shard's log goes (default: a new temp dir, kept) |
| `RT_KEEP=1` | keep a failing shard's temp root |

Any suite also runs on its own, for example `zsh plugins/spec-workflow/review-tracker/test/test-workspace.sh`.

| Suite | Covers |
|---|---|
| `test-reliability.sh` | fault injection, structured reconciliation/scope, runner receipts, historical remote/baseline recovery, verification retries and reduced-policy boundaries |
| `test-experiment.sh` | opt-in enrollment, immutable evidence, episode linkage, timing, gate inheritance and post-close evaluation |
| `test-impl.sh` | build tools against hand-written runner results |
| `test-runners.sh` | the real `lane-iter` and `wave-merge` against real git repos, with a fake executor |
| `test-workspace.sh` | a multi-repo build end to end with the real runners, lane ports and cross-repo attribution |
| `test-impl-seq.sh` | generated build sequences driven only by `impl_status.next[0]`, with invariants checked after every call |
| `test-gate-model.sh` | generated plan-review sequences against the gate model |
| `test-v13.sh` to `test-v19.sh`, `test-close-run.sh` | plan-review tools, version by version |
| `test-jev-integrity.sh` | test-edit flags against a fake TypeSafe client |
| `test-test-edit-fallback.sh` | TypeSafe availability and the heuristic test-edit check used without it |
| `test-vacuous-checks.sh` | a `[new]` test check that passes at base because its test files are missing |
| `test-repro-handoff.sh` | the finding-to-test handoff: parsing, storage, verification in the lane runner, merge checks, flags, the report |
| `test-orchestration.sh` | the replan signal, pause, the unattended flag, `next_actions` and legacy trackers |
| `test-ready-time.sh` | ready-work timing from explicit logs and from events |
| `test-ref-diffs.sh`, `test-env-dedupe.sh` | compact remote-ref sidecars, interned environment receipts |
| `test-integration-wiring.sh` | how those reach `create_impl_run`, `record_lane_iteration`, plan defects and the report |
| `companions.sh` | lane companions, including the read-only sandbox with a fake grok (macOS only) |
| `launcher.sh`, `state-dir.sh`, `run-all-selftest.sh` | the launcher, state-dir handling, the runner itself |

No suite makes a paid model call.

### Test files for the 1.26.0 rules

The new rules are tested by `node:test` files in `test/`, one top-level `test()` per pin, named with the pin id and a space (`P-6.1 ...`). Run one directly with a name pattern, not through `node --test`: on the installed Node a pattern that matches nothing makes `node --test` report the file as one passing test, while the direct run reports `tests 0`, which the check runner fails as a non-run.

```
node --test-name-pattern="^P-6\." plugins/spec-workflow/review-tracker/test/environment.test.mjs
```

| File | Covers |
|---|---|
| `environment*.test.mjs` | the recipe's validation, hash and approval record, the approval command, secret files and the workspace union |
| `creation-gate*.test.mjs` | `create_impl_run` refusals under the new rules: no `runtime`, unproven claims, no approved recipe, base branch, `unprovable` reasons |
| `env-preflight*.test.mjs` | the preflight's items, the pass record and cleanup, with a fake `docker` |
| `approved-deployment*.test.mjs` | deployments from the approved recipe only, receipts bound to its hash |
| `proof-report.test.mjs` | the `## Proof` table at the top of the report |
| `builds-on*.test.mjs`, `tamper-builds-on*.test.mjs` | the `Builds on:` rule: parsing, the base commit's tree, warnings and problems |
| `remote-ref-*.test.mjs`, `cap-rule.test.mjs` | the remote-ref hold scope and the plan review that can end open |
| `verify-grounding.test.mjs`, `no-property-pins.test.mjs` | the plan-review verify skeleton, and no property check in a new build |
| `spec-guard*.test.mjs` | the guard stage's recording script, with a fake checker |
| `skill-text.test.mjs` | the interview, plan-stage and flow skill text (`## Project state`, `Builds on:`, the guard stage row and brief) |
| `realign-e2e.test.mjs` | one scenario over the new rules, start to close |

New-rules tests import `test/helpers/realign.mjs` (a temp repo, an approved recipe, a plan writer, one function that creates a build, and a fake `docker` from `test/fixtures/fake-docker/`) and never call the old-rules setter.

### PD-1: old-rules runs and the existing suites

About 55 suites create builds with no `runtime` and no recipe, so they cannot produce deployment receipts. They keep running as the regression suite for runs created under the old rules. Old-rules creation has no environment variable and no tool parameter: it is switched on only by `setLegacyRules(true)`, exported by `server/review-tracker.mjs`, and only test code calls it. The shell suites start every server through `test/legacy-server.mjs`, which imports the server file, calls the setter and serves; each in-process suite that creates a build calls the setter after it imports the server. The installed server, started by its launcher or run directly, never calls it. A run created that way gets no `rules: 2` stamp and carries `rules_note: "legacy rules (test harness)"` in state, in `impl_status` and on the first line of its report. A suite that runs the server from a copy must copy every module of the server directory.

### Refused calls and the diagnostic allowlist

A refused tool call must leave a run's authoritative state byte-equal. Authoritative state is the tracker JSON minus the diagnostic fields, the top-level fields a refused call may still change (an error path can record an event and save before it throws). `test/diagnostic-fields.mjs` exports them as `DIAGNOSTIC_FIELDS`, and both `impl-seq.mjs` backends' `raw()` remove exactly those. Each field, with the line of `plugins/spec-workflow/review-tracker` that writes it:

- `events`: `server/review-tracker.mjs:494-505`, `pushEvent` appends the event.
- `revision`: `server/review-tracker.mjs:463`, `saveRunLocked` bumps it on every save.
- `ready_log`: `server/ready-time.mjs:253`, `recordEvent` (called from `pushEvent` for implement runs) steps through `explicitStore`, whose `open()` appends the row.
- `ready_ctx`: `server/ready-time.mjs:860`, `recordEvent` stores its machine state between events.
- `ready_log_dropped`: `server/ready-time.mjs:778`, `capLog` counts the rows it trims.

The `route_wave` proposal save (`server/impl.mjs:4213`) is not on the list. Every `route_wave` refusal before that save throws before it. After it the call can still be refused by a later Git lookup or the second save (`:4258`, `:4202-4292`), a post-save refusal window: proposals saved there are authoritative, not diagnostic. That window is known issue KI-1 and has no mechanism of its own. `test/refused-state.test.mjs` checks the list against the source, and runs the mutants `refusal-writes-authoritative` (killed) and `refusal-writes-diagnostic-only` (survives, "allowlisted diagnostic effect") in both backends.

### Property suites, tapes, mutants and the ordinary suite (S01)

**Property suites.** `zero-test-property.test.mjs` and `preflight-generation-model.test.mjs` run their properties through `test/helpers/pbt.mjs` (`runProperty`, fast-check), each on a pinned seed and run count, so `run-all.sh` is deterministic. The environment changes that only through these variables; any other value throws and names the variable:

| Variable | Effect |
|---|---|
| `RT_PBT_SEED=<int>` | the seed of every property (exploration: `RT_PBT_SEED=$RANDOM RT_PBT_RUNS=5000`) |
| `RT_PBT_RUNS=<n>` | the run count of every property |
| `RT_PBT_PATH=<path>` | replay one counterexample by its fast-check path (`12:0:3`); only with `RT_PBT_SEED` |
| `RT_PBT_NO_SHRINK=1` | stop at the first failure; only with `RT_PBT_SEED` |
| `RT_PBT_PROPERTY=<name>` | register only that property; only with `RT_PBT_SEED` |
| `RT_TRACKER_ROOT=<dir>` | run against another copy of `bin/` and `server/`. Honoured only with `RT_ALLOW_TRACKER_ROOT=1` and only for a private copy the process made with `makeTrackerCopy`: a directory under the temp dir holding the `.rt-tracker-copy` marker, registered by real path, device, inode and a random token. A child process gets such a copy through `RT_TRACKER_COPY_HANDOFF`. A developer's other checkout throws. |

A failing property prints one line, `PBT-REPLAY {"property":…,"seed":…,"path":…,"counterexample":…}`: set `RT_PBT_SEED`, `RT_PBT_PATH` and `RT_PBT_PROPERTY` from it to replay that case in a fresh process. Every child process a test starts gets `childEnv()` (`helpers/node-report.mjs`), which drops these variables, `RT_TD`, `RT_IMPL_SEQ_DIR`, the runner's own `RT_*` variables and `NODE_TEST_CONTEXT`.

**Tapes and the corpus.** `impl-seq.mjs` records every random draw of a sequence on a tape (stored inverted, so 0 is the calm draw). A failing sequence prints the command that replays its tape and, in-process, is shrunk first. `--tape <file>` replays a tape; `--record-tapes <dir>` keeps the tape of every passing sequence. A confirmed counterexample lives in `test/corpus/impl-seq/seed-<n>.json` as `{gen, seed, tape, trace, note}`, and `--corpus <dir>` replays each entry and prints one `CORPUS <id> pass|fail` line per file (an empty directory is an error, never a pass). `--gen 1` is the generator the pinned seeds were found with, `--gen 2` adds pause, unpause, `set_unattended` and `retry_wave_verification`.

**Mutants.** `test/mutants/<id>.json` is a negative control for the suites: `{id, file, find, replace, set, note, expect}`, with optional `corpus` (tapes that must still fail on the mutant) and `fix` (`{commit, ref, defect}` of the fix a history mutant reverses). `file` is a tracker file under `bin/`, `server/` or `companions/` (never `test/`), and `find` must occur in it exactly once. `set` is `tuning` (written against the suites as they stand), `history` (reverses a past fix) or `heldout`, which is reserved for S08 and holds nothing yet. `expect` binds every outcome: `{outcome: "killed", by: {kind: "node-test", file, test[, match]}}`, `{outcome: "killed", by: {kind: "impl-seq", mode, gen, from, count, match}}` or `{outcome: "survived", under: {...}, reason}`. `node test/mutants-run.mjs [--set tuning|history|heldout|all] [--only <id>] [--artifacts <dir>]` mutates a private copy of the tracker and runs the named suite on it; it exits non-zero on any outcome that differs from `expect`. `--clean-only` runs only the clean pass (every suite and probe on the unmutated copies, no mutant), which is how to check that the copy mechanism and the suites are sound before reading any mutant result.

**The ordinary suite under restriction.** `zsh test/ordinary-suite.sh <out-dir>` runs the whole ordinary suite with `env -i` and an allowlist: a private `HOME`, `PATH` and `SEQ_PATHENV` both set to a private bin dir of symlinks to `node`, `git`, `zsh`, `jq`, `perl` and `npm` plus `/usr/bin:/bin` (`npm` is the one addition to the first five: the S01 container has no `make` and `npm` sits outside `/usr/bin:/bin`, so without it too few wrappers reach a real shell for the P-6.4 calibration in `zero-test-property.test.mjs`; no model CLI and no Rust tool is linked, and the probe lists the bin dir to show it), `TMPDIR`, `LANG`, `REVIEW_TRACKER_JEV_FAKE=1` and `RT_ORDINARY_DRIVER=1`. No API key, no `CODEX_*`, `CLAUDE_*`, `MUSE_*`, `GROK_*` or `*_COMPANION_MODEL` variable, no `RT_TD`, `RT_TRACKER_ROOT`, `RT_ALLOW_TRACKER_ROOT` or `RT_PBT_*`, no `SEQ_INPROC` or `SEQ_REAL`. It checks that `claude`, `codex`, `muse`, `grok`, `cargo` and `rustc` do not resolve, in the driver and in a probe child started the way the tracker starts its children, and that the probe's environment holds none of the excluded names. The runs are: `run-all.sh` with `RT_ONLY` for `impl-seq`, `mutants`, `reliability`, `orchestration`, `state-dir` and `experiment`; `RT_ONLY=node-tests` from the repository root and from `test/`; `node --test` over `test/*.test.mjs` from the repository root; both property suites at `RT_PBT_SEED=101` and `202`; and impl-seq in-process seeds 5001-5040 under generator 1 and 2. They start concurrently, held to the CPU count by a weight per run. Each gets its own `RT_LOGS` and an explicit cwd. `RT_NODE_TAP=<file>` makes `node-tests.sh` keep its full, unfiltered TAP there; failure identities (file and test name) are read from those files and compared with `test/fixtures/d7-base-failures.json`. `clean-controls.test.mjs` runs the driver and asserts its `summary.json`; it is heavy, so it runs only with `RT_S01_HEAVY=1` and registers one skipped test otherwise (the driver counts that skip as allowed). The driver also counts the `KI-38 hang` diagnostics in its run logs and TAP files and reports them as `ki38_hangs` in `summary.json` and as the line `S01-KI38-HANGS <n>` in its output (see below). The ordinary suite runs once per container: the first `clean-controls.test.mjs` check runs the driver and saves its output directory under `/tmp/s01-ordinary-cache/<tree-hash>/` (`<tree-hash>` is the sha256 of the sorted paths and contents under `plugins/`, never mtimes; saved atomically, completion marker last, mkdir lock with stale-lock detection), and every later check, including a second whole-file run, loads that run and asserts only its own pin. It reruns the suite when the tree hash differs, the marker is missing or the saved run is incomplete. Each check prints `S01-ORDINARY run=<run-id> tree=<hash> reused|ran`. Delete the cache directory to force a fresh run. `no-rust-dependency.test.mjs` checks that nothing in the repository newly runs `cargo`, `rustc` or `ephyra`.

**KI-38 (parser livelock).** `sh-syntax` parses synchronously in WASM, and under heavy load that parse can livelock on a command nested about 2000 deep. `node-redirection-target-words.test.mjs` therefore runs its deep cases (the 2000-deep `"$(echo ` case and the 40000-deep cases) in a child `node` process with a `spawnSync` timeout. A timeout prints the TAP diagnostic `KI-38 hang: <case> after <ms> ms; retrying in a fresh process` and retries once; two hangs in a row fail the test. The ordinary-suite driver counts those lines, so a run that needed a retry is told apart from a clean one.

**`S01-OUT` artifact directories.** Every heavy or artifact-producing AC test (the driver, `counterexample-replay`, `shrink-predicate`, `mutants-tuning`, `mutants-history`, `refused-state`) makes a fresh directory with `s01Out()` (`helpers/s01-out.mjs`; under `RT_S01_OUT` or the temp dir) and prints `S01-OUT <ac> <dir> <HEAD> <clean|dirty>`. The directory holds its logs, seeds, counterexample files, original and shrunk tapes and mutant-result JSON, and a `bundle.json` listing every file it must hold; the test fails unless each listed file exists and is not empty. For the driver the bundle has one log, one receipt and one exit code per run, `summary.json`, the shard logs and both node-tests TAP files. A merge check's log keeps those lines, so the log of an accepted final merge check names the bundle that backed it.

**The 5 known node-tests failures (D7).** Run from `test/`, the `node-tests` shard fails 5 tests that fail the same way on the base commit 4c6a4fb: `guard-stage-output-pin.test.mjs` (`P-17.1 rejects a guards file written away from the spec`), `guard-stage-rooted-output-pin.test.mjs` (`P-17.1 rejects an unrelated absolute guard output path`), `plan-builds-on-approval-pin.test.mjs` (`P-12.3 rejects disclosure in place of withholding approval`) and `project-state-gate-deletion.test.mjs` (two `P-9.2` tests). Run from the repository root the base set is empty. They depend on the launcher's cwd, because `run-all.sh` hands its caller's cwd to the shard. The driver requires each `node-tests` run to fail with exactly the set in `test/fixtures/d7-base-failures.json` for its cwd, and every other run to fail nothing; a sixth failure, or one fewer, fails the driver.

### Platform

The suites are written for macOS: they use `/private/tmp`, BSD tools, and macOS's `sandbox-exec`. There is no CI: run `run-all.sh` locally before a PR (Node 22 and `uv`). On Linux most suites run after installing `zsh` and `jq`, but several shards fail on path differences, on `main` as well; compare against `main` rather than reading those as regressions. Two checks in `test-impl.sh` need `uv` on the login `PATH`.

## Conventions

- **The lifecycle lives in code.** Routing, merging, gating and every refusal are decided by the server, so they are testable without a model. Keep it that way: a new rule belongs in `impl.mjs` or a runner, with a contract test, not in skill prose alone.
- **`impl_status.next` must always name a call the server accepts.** The generated-sequence tests enforce it.
- **No pushes, ever.** Never put `git push` or `gh` in `impl.mjs`, `lane-iter.mjs` or `wave-merge.mjs`; a test greps for it.
- **Skills and server move together.** A skill passes `min_server_version`, and the server refuses when it is older. Bump `SERVER_VERSION` in `server/review-tracker.mjs` when a skill starts depending on new server behaviour.
- **Release notes** go in `plugins/spec-workflow/README.md`, newest first. Known gaps go in `review-tracker/KNOWN-ISSUES.md`, each with the fix it needs.
- **New server module:** the suites that run the server from a copy (`test-impl.sh`, `test-impl-v19.sh`, `test-impl-seq.sh`, `state-dir.sh`) copy every module of the server directory, so a new module reaches the copy without an edit.

## Test-edit flag calibration

```
node plugins/spec-workflow/review-tracker/server/jev-calibrate.mjs --qset test-integrity
```

This makes live TypeSafe calls and needs the key. See `server/calibration/README.md` for the fixture and how it was built.
