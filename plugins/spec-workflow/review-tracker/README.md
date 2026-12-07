# review-tracker (bundled with the spec-workflow plugin)

MCP server for `/spec-ralplan` review runs and `/spec-ralph` implementation runs. Standalone: no path under `~/.zcode` or an OMC install is read at runtime.

- **Review tools:** lanes, cycles, verdict/consensus gates, fix-ledger, attestations, `next_action`, Jev assist (`jev_find_duplicates`, `jev_check_evidence`; optional, TypeSafe), campaign mode. Plan-review gate decisions come from `server/gate-model.mjs` (one event order, one derived view per defect). `create_run` takes `carry_from`, `confirmation_scope`, `artifact_path` and `min_server_version`; `ledger_add` takes `scope`.
- **Implementation tools (20, `server/impl.mjs`; 49 tools in the whole server):** `create_impl_run`, `route_wave`, `resolve_task`, `assign_lane_iteration`, `record_lane_iteration`, `assign_lane_attest`, `record_lane_attest`, `assign_wave_merge`, `record_wave_merge`, `open_wave_gate`, `record_wave_gate`, `close_impl_run`, `impl_status`, `reset_lane`, `resolve_remote_hold`, `resume_remote_held_run`, `retry_wave_verification`, `pause_impl_run`, `unpause_impl_run`, `set_unattended`. Runs are `kind: "implement"`; review tools refuse them and these tools refuse review runs. `route_wave` routes by rules (plan order, `depends_on`, declared files, `max_lanes`) with no model call. `impl_status.next` names a call the server accepts in every state; `impl_status.next_actions` gives the same steps as `{tool, args, mechanical, why}`.
- **Runners (`bin/`):** `lane-iter.mjs` (one execute→check iteration in a lane worktree, which also verifies and runs a task's reproductions) and `wave-merge.mjs` (merge done lanes, run Verification and the AC checks). `check-delta.mjs` holds the failure signatures and the baseline-delta judgment both runners share; `server/test-paths.mjs` is the one test-file matcher. Deterministic Node, no model calls; the tracker only returns their commands. `ready-time.mjs`, `dispatch.mjs` and `decider.mjs` (the dispatcher's decider command and prompt) are not lane runners: see "Orchestration signals" below. `bin/spec-settings.mjs` is no runner either: it holds the operator's saved settings, the TypeSafe API key and the routing arguments, and reads no run (see "Routing" below).
- **Companions (`companions/<lane>/<version>/scripts/`):** claude, codex, grok, muse. The claude and codex ones gained `--full-access`, claude `--disallowed-tools/--mcp-config/--strict-mcp-config`, codex `-c k=v`, and write `SPEC_RALPH_CHILD_PIDFILE` for supervision.
- **`hooks/no-push/pre-push`:** `lane-iter.mjs` copies it into each lane's `<out-dir>/hooks` and injects that copy into the executor through `GIT_CONFIG_*`; it blocks every push whatever the URL. A lane started with a hooks directory that has no readable `pre-push` is refused, so no lane runs without it.

## Requirements
- Node >= 22 (launcher looks at `REVIEW_TRACKER_NODE`, then `PATH`, then `~/.nvm`, Homebrew).
- `REVIEW_TRACKER_COMPANION_ROOT` overrides the companion lookup (default: `companions/` here).
- Rex (optional): when the server runs inside a live Rex session (`REX_SESSION` set and confirmed by the Rex server), Claude, Codex, Grok and Muse lanes run as live interactive sessions in Rex blocks, one tab per run. An assignment then writes `<output>.lane.json` and prefixes its command with `SPEC_LANE_META=<file>`; the companion (`companions/_shared/rex-lane.mjs`) opens or splits the run's tab, starts the CLI's TUI with the same flags as the headless run, auto-accepts the CLI's trust prompt for the lane's own folder, waits for the turn-end hook (Claude's Stop hook, Codex's notify; Codex's rollout file as backstop; Grok's Stop hook from one env-gated file in `~/.grok/hooks`; Muse's Stop hook from a per-lane file passed as `-c managed_hooks_path`), prints the answer and exits as before, and writes `<output>.rex.json`, which `record_result`, `record_lane_iteration` and `record_lane_attest` copy onto the result as `rex`. `REVIEW_TRACKER_REX=0` turns it off; `REVIEW_TRACKER_REX_KEEP=1` keeps the tabs after `close_run` / `close_impl_run`; `REX_BIN` names the `rex` binary. A session running under a clauth profile (`CLAUDE_CONFIG_DIR` inside `~/.clauth/profiles/<profile>/`) starts its Claude lane sessions with `clauth start <profile>` (iwc → `clauth start iwc`, personal → `clauth start personal`); `SPEC_LANE_CLAUTH_PROFILE` names another profile or `0` turns it off, `CLAUTH_BIN` names the binary, and an explicit `CLAUDE_BIN` starts `claude` directly. Headless lanes already inherit the profile's `CLAUDE_CONFIG_DIR`. A live Claude lane starts with `--dangerously-skip-permissions` (`SPEC_LANE_CLAUDE_FLAGS` overrides; `""` keeps plan mode on read-only lanes) and without the launching session's markers (`CLAUDE_CODE_CHILD_SESSION`, its session id, messaging socket and effort; `SPEC_LANE_CLAUDE_KEEP_ENV=1` keeps them), so it saves its transcript and reports usage. Outside Rex commands and files are unchanged.
- TypeSafe (optional): the test-edit pass at `record_lane_iteration` (a weakened assertion, a disabled test), plus the Jev assist review tools, use TypeSafe's Jev (`TYPESAFE_API_KEY` or `~/.config/typesafe/api_key`; `REVIEW_TRACKER_JEV_FAKE=1` is the deterministic fake used by tests). Flags are annotations, never a failed iteration. Without a key or SDK the same hunks go through a deterministic heuristic (`heuristicTestEditFlags` in `server/jev-integrity.mjs`: assertions removed or loosened, skip markers added; its flags start `heuristic:`), and `record_lane_iteration` records the iteration as skipped (`TypeSafe not configured: ...`) without a `jev` argument. `jevAvailability()` (`server/jev.mjs`, synchronous, no network call) says whether TypeSafe can run and how to configure it; `create_impl_run` and `impl_status` return it as `test_edit_review`, and `create_impl_run` adds a lint warning when it is off. Nothing else in the server calls a model, and `create_impl_run` and `route_wave` never do.
- `min_server_version` (on `create_run`, `create_impl_run`): the skills pass the version they were written for, and the call is refused when the running server is older. A reinstalled plugin needs a new Claude Code session.

## FIXED attestations (1.23.0)
- **Gate finding-check receipts.** On a spec-ralph gate run, `attest` FIXED accepts the build's verified receipt for the finding that a wave merge recorded in `waves[].merge.runtime_evidence[<F-id>]` (a task carrying the finding's check from `record_wave_gate` `finding_checks`), when it was taken on the gated head's source. The replay of the adoption command still works. A cited id that is neither says why it did not qualify (no merge recorded it for the finding, another claim, not verified, another source).
- **`adjudicate rebaseline`.** Runtime run, forced re-adjudication of an ADOPTED finding (`disposition: ADOPTED`, `force`, `note`): `rebaseline: true` replaces the receipt a FIXED attestation must replay with the verified receipt cited in `evidence`. Use it when the adoption command prints its line only while the defect exists.
- **No silent drift.** Without `rebaseline`, a re-adoption citing a different `E-` id than the kept replay receipt is refused, naming the receipt that stays.
- **One-sided check warning.** `run_claim_check` adds `warnings` to a receipt for a finding claim (`F-NNN`) whose last `&&` step only echoes the expected line: adopted on that receipt, the finding could never be shown fixed. Acceptance, pin and other checks carry no warning.

## Operator-accepted fixes (1.29.0)
- **`accept_fix`.** A landed fix that was verified in an earlier cycle and carried into the current one has no finding-check receipt for the gated head, so a runtime run's claim stays `blocked` and the gate holds on `OrbStack evidence pending` although the finding-level rule is satisfied. `accept_fix {run_id, finding_id, operator_decision}` records the operator's ruling, quoted, as an attestation of lane `operator` (grade `operator`): the finding then reads as resolved, its claim as `user_decision` (no receipt), and it is listed under `operator_accepted_fixes` in `gate_status`, in the `status` gate preview and in `gate_at_close`, with a warning to list it at approval. It records no lane's verdict and takes no receipt.
- **What it refuses.** A finding that is not ADOPTED, one with no landed fix (`cycle_fixed` unset), and one reported again after its fix.
- **A later report reopens it.** As for any fix: a report recorded after the acceptance makes the defect unresolved again, and the acceptance is no longer listed.

## Lane hand-in and integrations (1.22.0)
- **Argument validation.** `tools/call` checks arguments against the tool's schema (`server/schema.mjs`, Ajv strict, no coercion or defaults; extra properties stay accepted) and returns problems as `isError` text, one `path: problem` per line. `test/schema.test.mjs` compiles every tool schema in strict mode.
- **`submit_review`.** `assign_task` (kind=review) writes `<tmpdir>/review-tracker-lanes/<run>/<lane>-c<cycle>-a<n>/`: `lane.json` (run, lane, role, stage, attempt, target, a token), `mcp.json` and, once the lane submits, `review.json`. The command gets `SPEC_LANE_CONFIG=<lane.json>` and `assign_task` returns `lane_config`. `review-tracker.mjs --lane` serves only `submit_review` (none without `SPEC_LANE_CONFIG`) and never touches tracker state. It runs `reviewReceipt` and the stance rules, writes the spool atomically and returns `final_line`. `record_result` takes the spool when its attempt and token match (`review_source`: `submit_review`, `argument` or `output`), and the verdict from it when the answer has no verdict line. The token stops mis-wired and stale submissions, not a lane that sets out to impersonate another (it can read its config).
- **`lane_mcp_servers`** (`create_run`): `{name: {command, args, env, deny_tools, roles}}`. `review-tracker`, `orbstack` and `spec-lane` are refused. Claude: `--mcp-config <mcp.json> --strict-mcp-config`, `--disallowed-tools` with `mcp__<server>__<tool>` and the tracker's servers. Codex: `--config mcp_servers.<name>.*` per server, `disabled_tools` for denied tools, and `enabled=false` for each of the user's servers (`codex mcp list --json`) when the run declares an allowlist (`REVIEW_TRACKER_CODEX_MCP_LIST=0` skips the listing). Grok and Muse: `companions/_shared/lane-mcp.mjs` registers `spec-lane` in the user config (`grok mcp add --scope user`, `muse mcp add --env-var SPEC_LANE_CONFIG --user`), idempotently, and reports allowlisted servers that CLI has not configured.

## State
The run index lives in `${XDG_STATE_HOME:-~/.local/state}/review-tracker/` (`REVIEW_TRACKER_STATE_DIR`). Review runs keep `tracker.json` in the project's `review-run/`; implementation runs keep `tracker.json`, `report.md`, `worktrees/` and `qa/` in `<repo>/.spec-ralph/` and each run's lane, wave and gate output (prompts, logs, QA artifacts) in `<repo>/.spec-ralph/<run8>/` (added to the repo's local `.git/info/exclude`). A run created before the per-run layout keeps `.spec-ralph/lanes|waves|gate`. Remote-ref snapshots are compact refs in `tracker.json` with the text in `remote-refs/<sha256>.txt` beside it, and check environment receipts are stored once in `environments` (a check row carries `environment_ref`); a tracker of the same `tracker_format` written before these keeps its inline copies and is read as before. A lane's baseline row for a `[new]` test check whose named test files were absent keeps `vacuous` and `missing_tests`; `plan_defects` entries carry a `kind` (`passed_on_base` or `vacuous_on_base`). An implementation tracker also keeps `repro_handoff`, `replan_after`, `unattended` (with `unattended_note`), `pause` and `pauses`, `ready_log`, and per task `repros[]`; the text of each reproduction file is stored in `<run8>/repros/<task>/<id>.src`, never in `tracker.json`. A history, attest or merge record carries `finished_at` when the worker's output file was written before the orchestrator recorded it. A tracker of the same `tracker_format` written before any of these loads with the defaults (the handoff on, `replan_after` 2, not unattended, not paused, ready time derived from the events).

**Tracker format.** Every tracker carries `tracker_format` (currently 1), the format of the state it saves. A run's saved state is read only by the format that wrote it: a tool call that loads a tracker whose `tracker_format` is absent or differs from the server's refuses it with one error (it names the tracker, its format and the server version that wrote it) before it reads or changes anything. Nothing is migrated or guessed. An open run cannot be continued across a `tracker_format` change: go back to the plugin version that created it to finish it, or start a new run. The number is raised only when saved state changes incompatibly.

## Orchestration signals (unreleased, 1.15.0)

Three build-orchestration features, all on by default. `server/orchestration.mjs` holds the pure parts (replan signal, `next_actions`, two report sections) and `server/ready-time.mjs` the ready-time arithmetic; `server/impl.mjs` wires them in. Tests: `test/repro-handoff.mjs`, `test/orchestration.mjs`, `test/ready-time.mjs` (fake executors, hand-written attester output, no model call).

- **Reproduction handoff** (`create_impl_run repro_handoff`, default true). A PARTIAL or NOT-FIXED attester may attach `REPRO R-n:` / `FILE:` / `CMD:` blocks and one fenced test file each; `record_lane_attest` stores up to 5 per attestation on the task (`task.repros`) and answers `repros {stored, notes, then}`. `bin/lane-iter.mjs` verifies each at the start of the task's next iteration (kept only if the command fails because a test failed), then runs it as a check the executor must pass, puts it back into a fresh lane, and reports an edit or deletion (`record_lane_iteration` answers `repros {verified, rejected, restored, passed, failed, edited, deleted}`). An edit or deletion reaches the next attester as a `FLAG J-n`; a deletion fails the iteration. `assign_wave_merge` adds a verified reproduction that passed on a lane that merges as a merge check (`repro: <task>/<id>`) of that wave and the later ones. Rejected reproductions reach the executor as prose; the report gains a Reproductions section; `impl_status.tasks[].repros` counts them by status. With `repro_citations` (default true for a new run, stored as `repro_cite` with the plan's Stakes lines in `stakes`), a block needs a `CITES:` line that names a pin or acceptance criterion of its task, or `STAKES`, and quotes at least 12 characters that stand in that text (case, markdown marks and spacing aside); a block without one is filed as `task.repro_notes` (`repros.filed`, the count `filed`, the report's "Filed as notes") and never becomes a check. The quote check is by text: it cannot tell whether the defect really contradicts the words it quotes, so the prompt carries that rule and the reviewer's citation is recorded for the operator to read. Limits are in [KNOWN-ISSUES.md](KNOWN-ISSUES.md).
- **Replan signal** (`replan_after`, default 2, integer 1 to 20, `0` or `false` off). `review_streak` counts the reviews in a row that found defects on a task since its last FIXED, across lanes. At the threshold `record_lane_attest` and `impl_status` return `replan: [{task, streak, findings, instruction}]` and an event is recorded: the instruction is to group the findings, name the rule they share and pass it as `operator_note` on the next `assign_lane_iteration`. From the first rejection on, executor and attester prompts list the earlier findings (the last 8) and the attester answers `PRIOR <lane>#<iter>` lines; `impl_status.tasks[].review` shows which earlier findings still stand. The report gains "Review streaks"; `close_impl_run` returns `review_streaks`.
- **Ready-work timing, pause and unattended.** `impl_status.ready_time` `{source, total_wall_minutes, worker_minutes, ready_minutes: {orchestrator, paused, decision}, other_minutes, open, longest}`, the report's "Time waiting" and `close_impl_run`'s `ready_time` show how long work sat ready and unclaimed. `pause_impl_run {run_id, reason}` / `unpause_impl_run {run_id}`: a paused run refuses `route_wave`, `assign_lane_iteration`, `assign_lane_attest`, `assign_wave_merge`, `retry_wave_verification` and `open_wave_gate`; records, `reset_lane`, `resolve_task` and `close_impl_run` still work, and paused time is not counted as idle. `unattended` is a run flag (`create_impl_run unattended: true`, or `set_unattended {run_id, unattended, reason}`) that only records the operator's authorization; `impl_status.next_actions` lists `{tool, args, mechanical, why}` per `next` hint, `mechanical: true` where no judgement is needed. CLI: `node bin/ready-time.mjs <tracker.json | run directory> [--json] [--now <iso>]` (read-only; an open run is measured to now or `--now`, a closed run to its close).

### Dispatcher (unattended runs)

`bin/dispatch.mjs` continues a build while no chat session is live. It takes the mechanical steps itself and hands each step that needs judgement to a headless Claude session, the decider, so the build can run to its end with nobody at the keyboard. The dispatcher itself makes no model call; it is a client of the tracker server (MCP over stdio, in a server process of its own on the same state directory). You start it, or `/spec-ralph` does when you said so after Go; no tracker call does. The flags are in the file header (there is no `--help`; a wrong flag prints the usage line):

```
node bin/dispatch.mjs --run <run_id> [--state-dir <dir>] [--once] [--max-actions N] [--poll-sec S] [--dry-run]
                      [--no-decider | --decider '<command template>'] [--max-decisions N] [--decider-timeout-sec S]
                      [--decider-budget-usd N]
```

`--state-dir` defaults to `$REVIEW_TRACKER_STATE_DIR`, else `${XDG_STATE_HOME:-~/.local/state}/review-tracker`. On a laptop put `caffeinate -i` in front: a sleeping machine stops the build.

**Mechanical steps.** Each round it reads `impl_status`. It acts only while the run is open, `unattended` is true (checked every round) and the run is not paused. If every entry of `next_actions` is `mechanical: true`, it takes the first one that is ready (`route_wave` with candidates, `assign_lane_iteration`, `record_lane_iteration`, `assign_lane_attest`, `record_lane_attest`, `assign_wave_merge` or `record_wave_merge`) and reads `impl_status` again. An assign call returns a worker command (executor, attester or merge runner); the dispatcher launches it detached and makes the matching record call once the worker is done, and it picks up a worker that a chat session launched in the same way. It never calls `close_impl_run`, a gate tool, `resolve_*`, `reset_lane`, `set_unattended` or `unpause_impl_run` itself. Its one tracker call beyond the mechanical ones is `pause_impl_run`, when the decider makes no progress (below).

**Decisions.** A `next_actions` entry that is not mechanical (the wave gate, a task with a replan signal, a lane to reset, a failed merge, a `route_wave` that needs a proposal), a worker that vanished (not running, nothing to record), an idle run (open, no next action, no worker running) and the close as `complete` go to the decider. The dispatcher makes no tracker call while a session runs and only waits, and the workers it launched earlier keep running, unrecorded until the session returns. The decider command runs in the repo (the workspace root of a multi-repo run) with the prompt on stdin. The default is the Claude Code CLI in print mode:

```
claude -p --plugin-dir <this plugin> --permission-mode dontAsk --permission-prompts none
  --allowedTools 'mcp__plugin_spec-workflow_review-tracker__*' Read Grep Glob Bash Edit Write Skill ToolSearch
  --disallowedTools AskUserQuestion 'Bash(git push *)' 'Bash(gh pr *)' 'Bash(gh repo *)' 'Bash(git worktree remove *)'
  --add-dir <run output dir> <plan dir> --output-format stream-json --verbose [--model M] [--max-budget-usd N] < <prompt file>
```

The prompt (`decider-<n>.prompt.md`, built in `bin/decider.mjs`) names the run, the plan, the repo, the stop reason, the pending `next_actions` and, for a replan, the findings with the attest output files. It tells the session to load the spec-ralph skill, follow its "Unattended runs" section, take exactly that one decision, never ask the operator and exit; when it cannot go on it calls `pause_impl_run` with the reason. A session may assign a lane, an attester or a merge, but the dispatcher launches what it assigned and left unlaunched (the commands are in `impl_status`: `lanes[].launch`, `lanes[].attest.command`, `waves[].merge_assigned.command`) once the session has exited, then reads `impl_status` again and goes on. The gate lanes' own commands the session runs itself, in the foreground; the session's Bash timeouts are set to the session timeout for that.

Overrides, strongest first: `--no-decider` (stop at every decision, as before); `--decider '<template>'`; env `SPEC_RALPH_DECIDER`; the default. A template is run with `/bin/sh -c`; `{prompt_file}`, `{run_id}`, `{output_dir}`, `{plan_dir}`, `{plugin_dir}`, `{cwd}`, `{state_dir}` and `{n}` are replaced by shell-quoted values (any other `{name}` is a usage error), and the session's environment has `REVIEW_TRACKER_STATE_DIR`, `SPEC_RALPH_RUN_ID`, `SPEC_RALPH_PROMPT_FILE`, `SPEC_RALPH_OUTPUT_DIR`, `SPEC_RALPH_DECISION` and `SPEC_RALPH_STOP_KIND`. The program the command starts with must be on PATH, or the dispatcher refuses to start (exit 2, before it touches the run). The default command is fixed to `claude-opus-5-5` at medium effort, and any subagent the session starts runs on `claude-haiku-5-5` (`CLAUDE_CODE_SUBAGENT_MODEL`). `--decider-budget-usd` (no default) only adds `--max-budget-usd` to the default command. `--once` never starts a decider: a tick does mechanical work only. `--dry-run` prints the command it would run.

**Guards.** `--max-decisions N` (default 30) caps the sessions for the run in all, counted from the `decider-<n>.log` files in the run dir, so a restarted dispatcher does not start again from zero. `--decider-timeout-sec S` (default 3600) kills a session and its whole process group when it runs longer. One session runs at a time. Two sessions in a row that leave the same decision pending (same stop kind, same calls and arguments that need a decision; a session that fails or times out counts) mean no progress: the dispatcher calls `pause_impl_run` with a reason and exits 2. Partial progress inside one decision, such as half a gate, does not change what is pending, so it counts as none.

**What stays with the operator**, with or without a decider (the dispatcher stops, writes the stop file and exits 0, 2 or 3): a pause, which is also how a session says it cannot go on; `unattended` revoked (3); a remote hold; the wave cap and any close other than `complete`; `--max-decisions` reached; and no progress after two sessions. It also stops for an error (a tracker error, a record call the tracker refused, a lock held by another dispatcher).

One dispatcher runs a run at a time (`<run dir>/dispatch.lock`). The run dir holds `dispatch.log` (one JSON line per action; a decider session adds a `start` row, a `launch` row for each worker it left unlaunched and an `end` row with the exit code, the duration, the stop before and after and, when the session's log has a result line, its cost and turns), `decider-<n>.prompt.md`, `decider-<n>.log` (the session's stdout and stderr) and, at every stop, `dispatch-stop.json` with the reason and the next actions. Exit codes: 0 stopped (a decision with `--no-decider`, a pause, the close, `--once`, `--max-actions`, `--max-decisions`, a signal), 2 error or no progress, 3 the run is not authorized for unattended work.

Limits are in [KNOWN-ISSUES.md](KNOWN-ISSUES.md): the sessions are paid and unwatched, the headless session itself has not been run end to end, a sleeping machine stops the build.

## Routing

Routing picks the model and effort of an executor iteration, an attestation, a gate lane and a plan-review lane in cycles 2 and 3, from a menu, one request per decision. `create_run` and `create_impl_run` take `routing`, `routing_menu` and `routing_ceiling`; skills pass them only when the operator set them.

- **Modes.** `off` runs the fixed settings and makes no request. `shadow` decides and records each choice but runs the fixed settings. `live` runs the routed choice. A decision that cannot be made (no key, no SDK, a timeout, a bad answer) falls back to the fixed settings and records the reason, with one exception: a `live` attestation or plan-review lane keeps the minimum tier set by an earlier still-open defect, so it can run above its fixed tier. Mandatory minimums (escalation after a rejected task, the review floor of `standard`, protected paths) win over the ceiling.
- **Kill switch.** `SPEC_ROUTING=off` in the tracker's environment turns routing off for every run, whatever its saved mode.
- **Menu and vendor map.** The menu is `server/routing-menu.json`, or `routing_menu` when the operator gives one: per CLI (`claude`, `codex`) a list of `{tier, model, effort}` for `quick`, `standard` and `high`, and `executor_vendor`, the vendor map: which CLI runs the executor at each tier (`claude`, `codex`, or `run` for the run's own executor). The menu a run starts with is saved with it and cannot change on resume.
- **What is sent to TypeSafe.** Each request carries a fixed list of fields for its decision point, and nothing else. An executor or attester (build-lane) request carries the task id and title, the text of the plan step clipped to 4,000 characters, the `Files:` paths, the Stakes lines clipped to 1,500 characters, the role, the iteration, the task's review count, defect streak and test-integrity flag count, and, for an attester, the diffstat (paths with added and removed line counts) and whether the change touches only tests or docs. A gate request carries the role and lens, the cycle, the diffstat, the landed task ids and titles, the gate scope, the open finding counts by severity, the number awaiting attestation and the Stakes lines; a plan-review request carries the same without the landed tasks and gate scope. No point sends diff hunks, finding text, task or executor output, secrets or environment values.
- **`bin/routing.mjs`.** `node bin/routing.mjs replay <tracker.json> [--policy <file>]` recomputes each stored decision with no request and exits 1 when a stored choice or reason differs; with `--policy` it prints the counterfactual choices and exits 0. `node bin/routing.mjs export <tracker.json>` prints each stored decision as one JSON line. `impl_status` and the build report (`## Routing`) carry the per-point summary.
- **`bin/spec-settings.mjs` and `/spec-settings`.** The operator's saved settings live outside every run and reach it as ordinary arguments. The settings file (`SPEC_WORKFLOW_SETTINGS`, else `$XDG_CONFIG_HOME/spec-workflow/settings.json`, else `~/.config/spec-workflow/settings.json`) holds `routing`, `routing_menu` and `routing_ceiling` under the argument names; the TypeSafe API key stays in `~/.config/typesafe/api_key`, the file `jev.mjs` reads. `node bin/spec-settings.mjs args` prints the saved arguments as one JSON object (`{}` when none), which spec-flow, spec-ralplan and spec-ralph pass unless the operator set routing differently for that run. `show [--json]` prints the saved settings and what a new run will use; `set routing`, `set routing-ceiling`, `set routing-menu` and `set executor-vendor` change them and `unset` removes one; `key set <file|->`, `key clear` and `key status` manage the key, which no command prints. Every value is checked with the server's own validators before it is written, atomically and with mode 600. The server reads no settings file (only `jev.mjs` reads the key file, as it always did), so a developer's real settings never reach the test suite. `/spec-settings` is the menu over these commands.

## Develop
- `zsh test/run-all.sh` (from the repo root) — the DEFAULT tier: essential node files (`test/node-tests.sh --default`, the list in `test/default-node.txt`) plus the fast contract shards (v13/v14/v15/v16, close-run, impl sections 1-4, state dir, pins, ref diffs, preflight). Opt-in: `--regression` (per-fault node families), `--property` (`test-impl-seq.sh`, `test-mutants.sh` and the slow node files), `--integration` (the rest of the server-spawning shards: full impl, runners, workspace, dispatch, gate model, companions, launcher), `--live` (real Java/Docker, by hand), `--all` (the full suite, only when explicitly required). `RT_ONLY=<name>` still selects named shards from the full table; the node tier flags live only in `test/node-tests.sh`.
- `test/test-impl.sh` drives the tools with hand-written `result.json` files; `test/impl-invariants.mjs` is the standalone invariant checker the sequence tests use; `test/test-runners.sh` runs the real runners against real git repos with a fake executor.
- Never put a `git push`/`gh` invocation in `impl.mjs`, `bin/lane-iter.mjs` or `bin/wave-merge.mjs` (AC-10 grep gate).
- `server/node_modules` vendors the pinned `@typesafe-ai/sdk` (Jev is lazily loaded).

## Property suites and the ordinary suite
- `zero-test-property.test.mjs` and `preflight-generation-model.test.mjs` run fast-check properties through `test/helpers/pbt.mjs`, on a pinned seed. Only `RT_PBT_SEED`, `RT_PBT_RUNS`, `RT_PBT_PATH` (replay one counterexample), `RT_PBT_NO_SHRINK` and `RT_PBT_PROPERTY` change that; `RT_TRACKER_ROOT` points them at another tracker copy only with `RT_ALLOW_TRACKER_ROOT=1` and only for a private copy that holds the `.rt-tracker-copy` marker. A failing property prints a `PBT-REPLAY` line with what a fresh process needs.
- `test/impl-seq.mjs` records each sequence on a tape; confirmed counterexamples are kept in `test/corpus/impl-seq/` and replayed with `--corpus`.
- `test/mutants/<id>.json` (`file`, `find`, `replace`, `set`, `note`, `expect`, and `fix` for a history mutant) are negative controls run by `node test/mutants-run.mjs`. `set` is `tuning`, `history` or `heldout` (reserved for S08). `--clean-only` runs the clean pass without any mutant.
- `zsh test/ordinary-suite.sh <out-dir>` runs the ordinary suite under `env -i` with an allowlisted environment, no model CLI and no Rust tool, (its private bin dir holds `node`, `git`, `zsh`, `jq`, `perl` and, as the one approved addition, `npm`) and writes `summary.json`, per-run receipts, the shard logs and the node-tests TAP files there, plus `ki38_hangs`, the count of `KI-38 hang` retries of the parser-livelock guard in `node-redirection-target-words.test.mjs`. The checks of `clean-controls.test.mjs` share one run per container, saved under `/tmp/s01-ordinary-cache/<tree-hash>/` and reused only for the same tree and a complete run; each prints `S01-ORDINARY run=… reused|ran`. `test/clean-controls.test.mjs` (with `RT_S01_HEAVY=1`) asserts it. The tests that produce such artifacts print an `S01-OUT` line naming a fresh directory and list its files in `bundle.json`.
- Run from `test/`, the `node-tests` shard has 5 failures that the base commit has too (D7, `test/fixtures/d7-base-failures.json`); from the repository root it has none. See `docs/development.md` for the list.

## Registration
The plugin's root `.mcp.json` starts this server as `review-tracker` (`${CLAUDE_PLUGIN_ROOT}/review-tracker/bin/review-tracker.sh`); Claude Code namespaces its tools as `mcp__plugin_spec-workflow_review-tracker__*`. Do not also register it with `claude mcp add`: remove any older user-scope copy with `claude mcp remove review-tracker -s user`.

## Experiment capture

`create_run` and `create_impl_run` accept `experiment_manifest` (absolute JSON path). Captures persist under `<state dir>/experiments/<study>/<episode>/`; gates inherit enrollment. `record_experiment_observation` appends independent outcomes and intervention evidence, including after closure. Initialize/export with `bin/experiment.mjs`. See [setup and data contract](../../../docs/experiments.md).

## Reliability contracts (1.13)

New review runs require structured receipts and reconcile_review before completion. approve_review_scope records explicit extensions; attestations retain original claims. Both runners use versioned acceptance receipts. resolve_remote_hold and resume_remote_held_run preserve builds across external publication incidents; retry_wave_verification reruns checks with an independent budget. retry_experiment_capture repairs degraded capture without replaying mutations. See [contracts, migrations and recovery](../../../docs/reliability.md).

## Local deployment evidence

Spec-ralplan and spec-ralph enable OrbStack evidence on new runs. Start OrbStack
and make its local Docker context available as `orbstack`. The same deployment
tools are available through the bundled `orbstack` MCP or the review tracker.
Existing tracker runs retain their original contract. For direct tracker calls,
pass `runtime: {}` to enable the contract when creating a run.

1. Call `start_deployment` with the tracker run ID. For a build iteration, also
   pass its `lane_id` after the iteration runner has written its result. A build
   deployment without `lane_id` uses the current wave's merged worktree.
2. The runner discovers a root Compose file, uses a snapshot-relative
   `compose_file`, or accepts an inline Compose `recipe` object. When the repo has an
   approved environment recipe (`.spec-ralph/environment.json`), the deployment starts from it and takes no inline recipe or `compose_file`;
   `/spec-environment` creates one. Otherwise, if the project has no suitable recipe, derive one from the runtime and lockfiles. Use a
   snapshot-local build context or mount the source read-only. An app can start
   its usual dev service with test dependencies and a health check. A library
   or CLI can run a long-lived harness service with the runtime and dependencies
   installed, then invoke a targeted public API or CLI test with `exec`.
   Published ports are assigned dynamically on loopback. Project namespaces and
   volumes are disposable. Use fixture data and test-only environment values.
3. Call `run_claim_check` with the deployment ID, a claim ID, Compose service,
   argv array, the observation being tested, and the exact expected stdout line.
   Print that line only after a targeted assertion executes and passes. A green
   exit with no assertion output yields a blocked receipt. The exception is the
   command a finding is adopted on: a FIXED attestation replays it and must
   show a different line, so it prints the observed state in both outcomes
   (`n=$(grep -c ...); echo "assertions: $n; harness: $h"`), not
   `cond && echo <defect line>`. A finding receipt of that one-sided shape
   comes back with `warnings` (1.23.0): rewrite the command before adopting. For example, a test
   can check the status and body returned by the deployed API, then print
   `P-1.1 observable behavior passed`. Raw subprocess output is discarded.
   Optional `level` (1.20.0: `sql`, `unit` or `app`) records what the check
   exercised and is stored on the receipt; a PR review may claim a user-facing
   effect only from an `app` receipt.
4. Use the returned `E-…` ID in review evidence. A confirmed finding uses
   `verdict: "verified"`. A refutation or fix replay supplies a positive
   assertion for what contradicts the original claim and sets
   `verdict: "contradicted"`. Stop the deployment once checks finish. A
   finding already adopted on a one-sided receipt is re-adopted with
   `adjudicate` `rebaseline: true` and a two-sided verified receipt. On a
   spec-ralph gate run, FIXED may instead cite the merge's finding-check
   receipt for the finding (`runtime_evidence[F-NNN]` from `record_wave_merge`).

Pin IDs (`P-n.n`) and acceptance IDs (`AC-n`) get separate evidence. A scenario
can cover several IDs when it prints a distinct expected assertion for each.
A step without an AC or named check uses its task ID (`T-n`). The tracker
reports IDs for other checks as `check-…`. Set `runtime.checks` at
build creation to automate checks for those IDs using the same tool arguments
(`service`, `argv`, `expected`, `observation`, optional `timeout_sec`). The
runner reuses those definitions at the lane and merged-wave stages and tears
down the automatic deployments. Manually run checks for any IDs missing from
that mapping. After a restart, call `get_deployment_status` for the run to
recover deployment IDs and `stop_deployment` to finish cleanup if necessary.
`get_deployment_status` can return a bounded log tail for a named test service.
Run the live integration fixture with `node test/orbstack.mjs` from this directory
when OrbStack is running and `nginx:latest` is available locally.

Some claims cannot be observed at runtime: ambiguous wording, a design objection,
a disagreement about scope. To reject one, ask the user and pass their ruling,
quoted, as `user_decision` on `adjudicate` (`ADJUDICATED-INVALID`) or on a
`rejected` resolution of `reconcile_review`. It replaces the contradicted receipt
for that rejection only. A later adjudication of the finding needs its own
receipt or ruling. `gate_status` and `close_run` list these under
`escalated_rejections`. Adopting, `STALE` and deferring still need a receipt.

A landed fix is the other case a ruling can settle: `accept_fix` accepts it
in place of a FIXED attestation when no receipt can be shown for the gated
head (see "Operator-accepted fixes" above).

Plan reviewers can attach a future-behavior finding to a pin on the gated
plan. Approval records that obligation and the merged build must demonstrate
the pin. A finding about currently deployed behavior needs execution evidence.
Source citations can document how a hypothesis arose.

The lifecycle and container-exec operations were adapted in design from
[Rhevin/orbstack-cursor-mcp at d708bea](https://github.com/Rhevin/orbstack-cursor-mcp/tree/d708beaff588ddabc0709b0ef1ef508ea6d29172).
The plugin implements these operations in Node using the existing MCP
launcher and structured Docker arguments.

### Verification receipts and baselines

A Verification claim's container check passes `lifecycle: true` (build Verification claims, the preflight probe and the live smoke harness). Its receipt keeps every existing field and adds:

| Field | Meaning |
|---|---|
| `strategy` | `baseline-delta` for a command active at creation, `absolute` for one that was deferred, `null` when the call passed none. |
| `observation_class` | `passed`, `recognized-failure` (a compiler, test or lint failure), `execution-error` (killed, exit 126 or 127, an infrastructure failure, or any other non-zero exit with no recognized failure) or `not-executed` (no test ran). |
| `failure_signatures` | The failure signatures of this run, redacted as the logs path redacts them. Raw output is never stored. |
| `new_signatures` | The signatures not in the baseline (multiset difference); `[]` when not judged by delta. |
| `signatures_capped` | True when the run had 200 or more signatures; a capped list is never given delta credit. |
| `comparator_version` | The comparator that judged it (`1`). A baseline recorded under another version gets no delta credit (`comparator changed`). |
| `dependency_changes` | Dependency files (lockfiles, manifests) the checked revision changed relative to the base. They are source and never refuse delta. |
| `baseline_digest` | Present only when the receipt was judged by delta: the digest of the baseline it was compared with. |

A check without `lifecycle: true` (verification maps and every other caller) keeps its old receipt keys, outcomes and reasons exactly.

**Baselines.** The preflight probe writes one record per `baseline-captured` claim to `<stateDir>/baselines/<preflight key>.json` beside the pass record: `{claim, base_commit, sigs, capped, truncated, environment, comparator, digest}`, where `digest` is the sha256 of the canonical JSON of the other seven fields and the file's own digest goes into the pass record. `create_impl_run` copies them into run state as `verification_baseline_container`, and the container check reads them only from there, never from the preflight's file. The host baseline (the first wave merge's run of each command) carries the sha256 of its log as `digest` and the `comparator`. Neither is captured again later. Before using a baseline the tracker recomputes its digest; a mismatch, another `base_commit` or `claim`, a capped or truncated record, another comparator or another environment gets no delta credit, with that reason. A build created with a preflight bypass has no container baselines, so a red-on-base command's container check is refused with `no container baseline: preflight was bypassed`.

**Threat model.** Executors run with `--full-access`, and the digests live in the same writable state directory as the records they cover. A digest therefore catches an accidental or partial edit, a stale file and a record reused for another claim or commit; it does not stop a process that can write the state directory and recompute the digest. It is conditional tamper-evidence, not a security boundary.

## Verification maps

A repo can keep a separately approved verification map (`.spec-ralph/verification/manifest.json`) that drives one feature of the running application and records what it observed. `bin/verify-map.mjs` has `check`, `status`, `describe`, `run` and `cleanup`; a feature is credited only by a passing `run --approve`, and the map never touches the recipe's approval. The manifest, records, classifications and guarantees are in [verification maps](../../../docs/verification-maps.md).
