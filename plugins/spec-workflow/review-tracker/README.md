# review-tracker (bundled with the spec-workflow plugin)

MCP server for `/spec-ralplan` review runs and `/spec-ralph` implementation runs. Standalone: no path under `~/.zcode` or an OMC install is read at runtime.

- **Review tools:** lanes, cycles, verdict/consensus gates, fix-ledger, attestations, `next_action`, Jev assist (`jev_find_duplicates`, `jev_check_evidence`; optional, TypeSafe), campaign mode. Plan-review gate decisions come from `server/gate-model.mjs` (one event order, one derived view per defect). `create_run` takes `carry_from`, `confirmation_scope`, `artifact_path` and `min_server_version`; `ledger_add` takes `scope`.
- **Implementation tools (17, `server/impl.mjs`):** `create_impl_run`, `route_wave`, `resolve_task`, `assign_lane_iteration`, `record_lane_iteration`, `assign_lane_attest`, `record_lane_attest`, `assign_wave_merge`, `record_wave_merge`, `open_wave_gate`, `record_wave_gate`, `close_impl_run`, `impl_status`, `reset_lane`, `resolve_remote_hold`, `resume_remote_held_run`, `retry_wave_verification`. Runs are `kind: "implement"`; the red-first phase is experimental and off by default (`create_impl_run red_first: true` opts in; known gaps, finished in 0.6); review tools refuse them and these tools refuse review runs. `route_wave` routes by rules (plan order, `depends_on`, declared files, `max_lanes`) with no model call. `impl_status.next` names a call the server accepts in every state.
- **Runners (`bin/`):** `lane-iter.mjs` (one execute→check iteration in a lane worktree; the red-first flags `--phase red`, `--pins`, `--test-runner`, `--red-sha`, `--red-files`, `--test-paths`) and `wave-merge.mjs` (merge done lanes, run Verification and the AC checks). `check-delta.mjs` holds the failure signatures, the baseline-delta judgment and the red-run validity rules both runners share; `server/test-paths.mjs` is the one test-file matcher. Deterministic Node, no model calls; the tracker only returns their commands.
- **Companions (`companions/<lane>/<version>/scripts/`):** claude, codex, grok, muse. The claude and codex ones gained `--full-access`, claude `--disallowed-tools/--mcp-config/--strict-mcp-config`, codex `-c k=v`, and write `SPEC_RALPH_CHILD_PIDFILE` for supervision.
- **`hooks/no-push/pre-push`:** injected into executors through `GIT_CONFIG_*`; blocks every push whatever the URL.

## Requirements
- Node >= 22 (launcher looks at `REVIEW_TRACKER_NODE`, then `PATH`, then `~/.nvm`, Homebrew).
- `REVIEW_TRACKER_COMPANION_ROOT` overrides the companion lookup (default: `companions/` here).
- TypeSafe (optional): the test-edit pass at `record_lane_iteration` (a weakened assertion, a disabled test), plus the Jev assist review tools, use TypeSafe's Jev (`TYPESAFE_API_KEY` or `~/.config/typesafe/api_key`; `REVIEW_TRACKER_JEV_FAKE=1` is the deterministic fake used by tests). Flags are annotations, never a failed iteration. Without a key or SDK the same hunks go through a deterministic heuristic (`heuristicTestEditFlags` in `server/jev-integrity.mjs`: assertions removed or loosened, skip markers added; its flags start `heuristic:`), and `record_lane_iteration` records the iteration as skipped (`TypeSafe not configured: ...`) without a `jev` argument. `jevAvailability()` (`server/jev.mjs`, synchronous, no network call) says whether TypeSafe can run and how to configure it; `create_impl_run` and `impl_status` return it as `test_edit_review`, and `create_impl_run` adds a lint warning when it is off. Nothing else in the server calls a model, and `create_impl_run` and `route_wave` never do.
- `min_server_version` (on `create_run`, `create_impl_run`): the skills pass the version they were written for, and the call is refused when the running server is older. A reinstalled plugin needs a new Claude Code session.

## State
The run index lives in `${XDG_STATE_HOME:-~/.local/state}/review-tracker/` (`REVIEW_TRACKER_STATE_DIR`). Review runs keep `tracker.json` in the project's `review-run/`; implementation runs keep `tracker.json`, `report.md`, `worktrees/` and `qa/` in `<repo>/.spec-ralph/` and each run's lane, wave and gate output (prompts, logs, QA artifacts) in `<repo>/.spec-ralph/<run8>/` (added to the repo's local `.git/info/exclude`). A run created before the per-run layout keeps `.spec-ralph/lanes|waves|gate`. Remote-ref snapshots are compact refs in `tracker.json` with the text in `remote-refs/<sha256>.txt` beside it, and check environment receipts are stored once in `environments` (a check row carries `environment_ref`); a tracker written before these keeps its inline copies and is read as before. A lane's baseline row for a `[new]` test check whose named test files were absent keeps `vacuous` and `missing_tests`; `plan_defects` entries carry a `kind` (`passed_on_base` or `vacuous_on_base`).

## Develop
- `zsh test/run-all.sh` — v13/v14/v15/v16, close-run, impl, red phase, generated sequences (`test-impl-seq.sh`, `test-gate-model.sh`), runners, Jev integrity, state dir, launcher, companions.
- `test/test-impl.sh` drives the tools with hand-written `result.json` files; `test/impl-invariants.mjs` is the standalone invariant checker the sequence tests use; `test/test-runners.sh` runs the real runners against real git repos with a fake executor.
- Never put a `git push`/`gh` invocation in `impl.mjs`, `bin/lane-iter.mjs` or `bin/wave-merge.mjs` (AC-10 grep gate).
- `server/node_modules` vendors the pinned `@typesafe-ai/sdk` (Jev is lazily loaded).

## Registration
The plugin's root `.mcp.json` starts this server as `review-tracker` (`${CLAUDE_PLUGIN_ROOT}/review-tracker/bin/review-tracker.sh`); Claude Code namespaces its tools as `mcp__plugin_spec-workflow_review-tracker__*`. Do not also register it with `claude mcp add`: remove any older user-scope copy with `claude mcp remove review-tracker -s user`.

## Experiment capture

`create_run` and `create_impl_run` accept `experiment_manifest` (absolute JSON path). Captures persist under `<state dir>/experiments/<study>/<episode>/`; gates inherit enrollment. `record_experiment_observation` appends independent outcomes and intervention evidence, including after closure. Initialize/export with `bin/experiment.mjs`. See [setup and data contract](../../../docs/experiments.md).

## Reliability contracts (1.13)

New review runs require structured receipts and reconcile_review before completion. approve_review_scope records explicit extensions; attestations retain original claims. Both runners use versioned acceptance receipts. resolve_remote_hold and resume_remote_held_run preserve builds across external publication incidents; retry_wave_verification reruns checks with an independent budget. retry_experiment_capture repairs degraded capture without replaying mutations. See [contracts, migrations and recovery](../../../docs/reliability.md).
