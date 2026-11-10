# review-tracker (bundled with the spec-workflow plugin)

MCP server for `/spec-ralplan` review runs and `/spec-ralph` implementation runs. Standalone: no path under `~/.zcode` or an OMC install is read at runtime.

- **Review tools (24):** lanes, cycles, verdict/consensus gates, fix-ledger, attestations, Jev assist, campaign mode. Unchanged from 1.6.2.
- **Implementation tools (13, `server/impl.mjs`):** `create_impl_run`, `route_wave`, `assign_lane_iteration`, `record_lane_iteration`, `assign_lane_attest`, `record_lane_attest`, `assign_wave_merge`, `record_wave_merge`, `open_wave_gate`, `record_wave_gate`, `close_impl_run`, `impl_status`, `reset_lane`. Runs are `kind: "implement"`; review tools refuse them and these tools refuse review runs.
- **Runners (`bin/`):** `lane-iter.mjs` (one execute→check iteration in a lane worktree) and `wave-merge.mjs` (merge done lanes, run Verification and the AC checks). Deterministic Node, no model calls; the tracker only returns their commands.
- **Companions (`companions/<lane>/<version>/scripts/`):** claude, codex, grok, muse. The claude and codex ones gained `--full-access`, claude `--disallowed-tools/--mcp-config/--strict-mcp-config`, codex `-c k=v`, and write `SPEC_RALPH_CHILD_PIDFILE` for supervision.
- **`hooks/no-push/pre-push`:** injected into executors through `GIT_CONFIG_*`; blocks every push whatever the URL.

## Requirements
- Node >= 22 (launcher looks at `REVIEW_TRACKER_NODE`, then `PATH`, then `~/.nvm`, Homebrew).
- `REVIEW_TRACKER_COMPANION_ROOT` overrides the companion lookup (default: `companions/` here).
- System One (routing, check strength, test integrity, evidence and duplicate checks) runs on GLM (`server/glm.mjs`, `server/router.mjs`): `glm-5.3-flash` on Z.ai's Anthropic-compatible endpoint, structured output through one forced tool call, checked in code and re-asked once. Key and endpoint come from `~/.chelper/config.yaml` (`npx @z_ai/coding-helper`) or `REVIEW_TRACKER_GLM_{KEY,URL,MODEL}`. `REVIEW_TRACKER_JEV=typesafe` uses TypeSafe's Jev (`TYPESAFE_API_KEY` or `~/.config/typesafe/api_key`) and its calibrated hard-fail policy; `REVIEW_TRACKER_JEV_FAKE=1` is the deterministic fake used by tests.

## State
The run index lives in `${XDG_STATE_HOME:-~/.local/state}/review-tracker/` (`REVIEW_TRACKER_STATE_DIR`). Review runs keep `tracker.json` in the project's `review-run/`; implementation runs keep it, the lane worktrees, prompts, logs, QA artifacts and `report.md` in `<repo>/.spec-ralph/` (added to the repo's local `.git/info/exclude`).

## Develop
- `zsh test/run-all.sh` — v13/v14/v15/v16, close-run, impl, runners, state dir, launcher.
- `test/test-impl.sh` drives the tools with hand-written `result.json` files; `test/test-runners.sh` runs the real runners against real git repos with a fake executor.
- Never put a `git push`/`gh` invocation in `impl.mjs`, `bin/lane-iter.mjs` or `bin/wave-merge.mjs` (AC-10 grep gate).
- `server/node_modules` vendors the pinned `@typesafe-ai/sdk` (Jev is lazily loaded).

## Registration
The plugin's root `.mcp.json` starts this server as `review-tracker` (`${CLAUDE_PLUGIN_ROOT}/review-tracker/bin/review-tracker.sh`); Claude Code namespaces its tools as `mcp__plugin_spec-workflow_review-tracker__*`. Do not also register it with `claude mcp add`: remove any older user-scope copy with `claude mcp remove review-tracker -s user`.
