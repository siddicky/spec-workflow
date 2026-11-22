# Development

## Repository layout

```
.claude-plugin/marketplace.json       the local marketplace (spec-workflow-local)
.github/workflows/test.yml            CI: every test suite on macOS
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
  review-tracker/
    server/                           the MCP server (Node ESM, no build step)
      review-tracker.mjs              entry point, plan-review tools, gate
      impl.mjs                        build tools: plan parsing, routing, lanes, merges, gates
      workspace.mjs                   workspace discovery, state.json, file locks
      ports.mjs                       lane port registry
      gate-model.mjs                  plan-review gate decisions
      orchestration.mjs               replan signal, task-split lint, next_actions, report sections (pure)
      ready-time.mjs                  ready-work timing arithmetic (pure)
      jev-integrity.mjs               optional TypeSafe test-edit flags
      test-paths.mjs                  the one test-file matcher
      calibration/                    test-edit flag calibration data and reports
    bin/                              deterministic runners
      lane-iter.mjs                   one execute-then-check iteration in a lane worktree
      wave-merge.mjs                  merge a wave and run its checks
      check-delta.mjs                 failure signatures, baseline delta
      ready-time.mjs                  read-only ready-time summary of a tracker file
      dispatch.mjs                    the unattended dispatcher
      decider.mjs                     its decider command, prompt and session runner
    companions/                       one script per lane CLI: claude, codex, grok, muse
    hooks/no-push/pre-push            injected into executors; blocks every push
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
| `test-orchestration.sh` | the replan signal, the task-split lint, pause, the unattended flag, `next_actions` and legacy trackers |
| `test-ready-time.sh` | ready-work timing from explicit logs and from events |
| `test-ref-diffs.sh`, `test-env-dedupe.sh` | compact remote-ref sidecars, interned environment receipts |
| `test-integration-wiring.sh` | how those reach `create_impl_run`, `record_lane_iteration`, plan defects and the report |
| `companions.sh` | lane companions, including the read-only sandbox with a fake grok (macOS only) |
| `launcher.sh`, `state-dir.sh`, `run-all-selftest.sh` | the launcher, state-dir handling, the runner itself |

No suite makes a paid model call.

### Platform

The suites are written for macOS: they use `/private/tmp`, BSD tools, and macOS's `sandbox-exec`. CI runs them on `macos-15` with Node 22 and `uv`. On Linux most suites run after installing `zsh` and `jq`, but several shards fail on path differences, on `main` as well; compare against `main` rather than reading those as regressions. Two checks in `test-impl.sh` need `uv` on the login `PATH`.

## Conventions

- **The lifecycle lives in code.** Routing, merging, gating and every refusal are decided by the server, so they are testable without a model. Keep it that way: a new rule belongs in `impl.mjs` or a runner, with a contract test, not in skill prose alone.
- **`impl_status.next` must always name a call the server accepts.** The generated-sequence tests enforce it.
- **No pushes, ever.** Never put `git push` or `gh` in `impl.mjs`, `lane-iter.mjs` or `wave-merge.mjs`; a test greps for it.
- **Skills and server move together.** A skill passes `min_server_version`, and the server refuses when it is older. Bump `SERVER_VERSION` in `server/review-tracker.mjs` when a skill starts depending on new server behaviour.
- **Release notes** go in `plugins/spec-workflow/README.md`, newest first. Known gaps go in `review-tracker/KNOWN-ISSUES.md`, each with the fix it needs.
- **New server module:** test suites copy the server files they need into a temp directory, so add the new file to the `cp` lines of the suites that start a server.

## Test-edit flag calibration

```
node plugins/spec-workflow/review-tracker/server/jev-calibrate.mjs --qset test-integrity
```

This makes live TypeSafe calls and needs the key. See `server/calibration/README.md` for the fixture and how it was built.
