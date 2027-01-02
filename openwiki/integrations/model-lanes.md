---
type: runtime integration
title: Model lanes and companion runners
description: Configure model and effort defaults for new runs, and trace how the tracker selects, launches, and records review and build lanes.
tags: [review-tracker, model-companions, model-routing, lane-isolation, mcp, rex, test-integrity]
verified:
  - by: openwiki/0.11.0
    at: 2027-01-02T08:11:11.057Z
sources:
  - id: openwiki-source-f43d03e445db7bb07cb7db79
    resource: repo://plugins/spec-workflow/codex.mcp.json
  - id: openwiki-source-861d0e9a3bfeba063d9c5641
    resource: repo://plugins/spec-workflow/references/codex-runtime.md
  - id: openwiki-source-064d3bba44cc671e44ea92f2
    resource: repo://plugins/spec-workflow/review-tracker/bin/dispatch.mjs
  - id: openwiki-source-42f793cd665ef55d39602bce
    resource: repo://plugins/spec-workflow/review-tracker/bin/lane-iter.mjs
  - id: openwiki-source-246cfc81e6d6d16d1827763a
    resource: repo://plugins/spec-workflow/review-tracker/bin/routing.mjs
  - id: openwiki-source-5c3b0c63570b03fcee63fd5e
    resource: repo://plugins/spec-workflow/review-tracker/bin/study-analyze.mjs
  - id: openwiki-source-3d740f1a6105c92219473f2b
    resource: repo://plugins/spec-workflow/review-tracker/bin/study-packet.mjs
  - id: openwiki-source-44ed5b3da233eeea4837f1ab
    resource: repo://plugins/spec-workflow/review-tracker/companions/_shared/companion-core.mjs
  - id: openwiki-source-f9d20e79d88fddb5865607f8
    resource: repo://plugins/spec-workflow/review-tracker/companions/_shared/lane-mcp.mjs
  - id: openwiki-source-96a9b2328eb6dcd076526563
    resource: repo://plugins/spec-workflow/review-tracker/companions/_shared/process-tree.mjs
  - id: openwiki-source-6652b961d06871e16b471160
    resource: repo://plugins/spec-workflow/review-tracker/companions/_shared/read-only-rule.mjs
  - id: openwiki-source-6760366df3ded0843527fc52
    resource: repo://plugins/spec-workflow/review-tracker/companions/_shared/read-only-sandbox.mjs
  - id: openwiki-source-843d3cfd12291fc33b46e0a3
    resource: repo://plugins/spec-workflow/review-tracker/companions/_shared/rex-lane.mjs
  - id: openwiki-source-ed364424b0b1fcf67d5b13c9
    resource: repo://plugins/spec-workflow/review-tracker/companions/agy/0.1.0/scripts/agy-companion.mjs
  - id: openwiki-source-36cf7440324caadefe07e0b1
    resource: repo://plugins/spec-workflow/review-tracker/companions/claude/2.1.0/scripts/claude-companion.mjs
  - id: openwiki-source-67fb25748a60ada2b7b753a3
    resource: repo://plugins/spec-workflow/review-tracker/companions/codex/2.1.0/scripts/codex-companion.mjs
  - id: openwiki-source-c9f15f6ed5449c77ed653fd1
    resource: repo://plugins/spec-workflow/review-tracker/companions/grok/0.3.0/scripts/grok-companion.mjs
  - id: openwiki-source-587c1846bd281e1b74ca2426
    resource: repo://plugins/spec-workflow/review-tracker/companions/muse/0.3.0/scripts/muse-companion.mjs
  - id: openwiki-source-4952668feefb158bbd8a44e0
    resource: repo://plugins/spec-workflow/review-tracker/hooks/no-push/pre-push
  - id: openwiki-source-2c3117895af03a973b245392
    resource: repo://plugins/spec-workflow/review-tracker/server/executor-guidance.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-c4f0b4f5528f130bd550d3ef
    resource: repo://plugins/spec-workflow/review-tracker/server/model-config.mjs
  - id: openwiki-source-124f71bf75c5b2f0ac29e7ed
    resource: repo://plugins/spec-workflow/review-tracker/server/model-family.mjs
  - id: openwiki-source-b8d6b38d381d0daf79616bc2
    resource: repo://plugins/spec-workflow/review-tracker/server/models.json
  - id: openwiki-source-68daf2083f8cb63a71d3da8b
    resource: repo://plugins/spec-workflow/review-tracker/server/mutation.mjs
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-939c9b54d2b6526967de4edd
    resource: repo://plugins/spec-workflow/review-tracker/server/orchestration.mjs
  - id: openwiki-source-c83c0c761a4bb47ab4a27be8
    resource: repo://plugins/spec-workflow/review-tracker/server/prompts.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-82100d32991159c8500510f6
    resource: repo://plugins/spec-workflow/review-tracker/server/rex.mjs
  - id: openwiki-source-7597bb00168f1b7e1a60bc3b
    resource: repo://plugins/spec-workflow/review-tracker/server/router-request.mjs
  - id: openwiki-source-d5481bdecf58c6170abf618b
    resource: repo://plugins/spec-workflow/review-tracker/server/router-schema.mjs
  - id: openwiki-source-13b12a9979c96393e430c484
    resource: repo://plugins/spec-workflow/review-tracker/server/router.mjs
  - id: openwiki-source-7006ddb7ac0422de80402a72
    resource: repo://plugins/spec-workflow/review-tracker/server/routing-menu.json
  - id: openwiki-source-10323b1a8353b00dcc047f83
    resource: repo://plugins/spec-workflow/review-tracker/test/defect-lenses.test.mjs
  - id: openwiki-source-e66475a31c0a56abcc92f6e7
    resource: repo://plugins/spec-workflow/review-tracker/test/muse-execution.test.mjs
  - id: openwiki-source-61e31f90ffd026255ec4946e
    resource: repo://plugins/spec-workflow/review-tracker/test/muse-routing.test.mjs
  - id: openwiki-source-3245d813ddce4949cc5c1c89
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-citation-prompt.test.mjs
  - id: openwiki-source-fa6ee2cf5a5515717771fed5
    resource: repo://plugins/spec-workflow/review-tracker/test/routing-and-models.test.mjs
  - id: openwiki-source-38573771e1a1d9125f966e9a
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/mutation-review.mjs
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
  - id: openwiki-source-9d368a8b963b6bb564142af7
    resource: repo://plugins/spec-workflow/skills/spec-settings/SKILL.md
generated: { by: "openwiki/0.11.0", at: "2027-01-02T08:11:11.057Z" }
---

The **tracker owns assignments and recorded outcomes**. The orchestrator launches the command it gets back; a **companion** adapts that command to Claude, Codex, Grok, Muse, or Antigravity (`agy`) and supervises the CLI. `spec-lane` is a narrow channel for submitting review findings, not a second tracker. Rex changes how a CLI session is presented and how its answer is captured, not who records the result. See [Tracker Runtime](../architecture/tracker-runtime.md) for the state owner and [Plan Review](../workflows/plan-review.md) and [PR Review](../workflows/pr-review.md) for the review procedures.

```mermaid
sequenceDiagram
    participant O as Orchestrator
    participant T as Review tracker
    participant C as Companion
    participant V as Vendor CLI
    participant S as Scoped hand-in server
    O->>T: assign_task with prompt file or template values
    T-->>O: Command and attempt artifact paths
    alt Explicit command on an unpinned lane
        O->>O: Run override and collect its explicit output file
    else Generated companion command
        O->>C: Launch in background
        C->>C: Append shared read-only rule
        opt Codex review
            C->>V: Preflight read-only profile with networking
            V-->>C: Profile accepted or preflight failed
            C->>C: Select profile or warn and use full access
        end
        alt Live Rex available
            C->>V: Start interactive CLI in a Rex block
        else Headless
            C->>V: Spawn CLI with vendor flags
        end
        opt Structured MCP hand-in available
            V->>S: submit_review
            S->>S: Validate and write attempt spool
            S-->>V: Final line contract
        end
        V-->>C: CLI output or Rex turn-end event
        C-->>O: Exit status with answer and diagnostics in files
    end
    O->>T: record_result with actual exit code
    T->>T: Check artifacts and persist outcome
    T-->>O: Result status and backup assignment hint if applicable
```
*Figure: A tracker-assigned review. The lane can write a submission but only the main tracker ingests it into the run.*

## Attended host versus worker

When Codex hosts the attended workflow, it follows the stage skills, obtains operator approvals, and calls the tracker. A tracker-assigned Codex worker instead executes its lane prompt in a separate CLI invocation; its companion disables the local spec-workflow plugin in both headless and Rex launches. A separate Codex review can read independently, but it is still same-vendor if Codex authored the plan. Keep the configured roster and disclose that overlap in the brief. This is distinct from build attestation, where the tracker requires a different vendor from the executor. See [Codex runtime conventions](../../plugins/spec-workflow/references/codex-runtime.md).

The [Codex MCP manifest](../../plugins/spec-workflow/codex.mcp.json) starts `review-tracker` and `orbstack` through the bundled launcher. In an attended session, check that the required tool schemas and server version are available before creating a run. If they are missing, check `/mcp` or `codex mcp list` in a fresh session with the plugin enabled. Claude skill metadata does not grant Codex tool permissions.

## Which role produces which input?

| Role | Launch and recording contract |
| --- | --- |
| Plan reviewer | `assign_task` binds the attempt to the plan snapshot. Verify sees the fix ledger; discover works blind and uses the current plan diff when the cycle is diff-scoped. `record_result` ingests the answer and structured findings. Voting lanes use `VERDICT`; attack lanes do not vote. |
| PR reviewer | Uses the same assignment and recording calls, but the PR skeleton supplies a checked-out PR head, its brief, and the diff against its base rather than a plan snapshot and plan diff. |
| Build executor | `assign_lane_iteration` returns a runner command for a write-capable executor in the task worktree. `record_lane_iteration` consumes the runner’s `result.json`, not the model’s prose. |
| Build attester | `assign_lane_attest` returns a read-only, cross-vendor review command bound to the task’s recorded branch head. `record_lane_attest` consumes the task’s `ATTEST` line and any required `FLAG` or `PLAN` lines. |
| Wave gate reviewer | Uses `assign_task` and `record_result` like plan review, but reviews the gated build snapshot. Structured findings go to the gate ledger for reconciliation; this is not the task-level `ATTEST` or `PLAN` contract. `open_wave_gate` includes the measured wave effect surface in the `AC_LIST` prompt input. |

## Unattended build dispatch

[Dispatch](../../plugins/spec-workflow/review-tracker/bin/dispatch.mjs) is an MCP client of the tracker, not a second scheduler or a model router. Each round starts with `impl_status`; the run must be open, authorized for unattended work, and not paused. `--once` does only mechanical work and does not wait for newly launched workers. A decision such as a wave gate or replan goes to a separate headless decider unless disabled. The dispatcher waits for that session before making more tracker calls; already detached workers can continue running. The dispatcher does not itself switch executors or unpause a run.

```mermaid
sequenceDiagram
    participant D as Dispatcher
    participant T as Tracker
    participant W as Detached worker
    participant J as Decider session
    D->>T: Read impl_status
    T-->>D: Run status and next actions
    alt Mechanical worker assignment
        D->>T: Assign iteration, attestation, or merge
        T-->>D: Saved launch command
        D->>W: Launch returned command
        D->>T: Record when worker is done
    else Judgment needed and decider enabled
        D->>J: Start session for one decision
        J->>T: Act under unattended workflow rules
        J-->>D: Session exits
        D->>W: Launch any assigned but unstarted workers
    end
```
*Figure: The unattended dispatcher drives tracker actions and launches workers without making the judgment call itself.*

## How the tracker builds review prompts

Use the current lane skeleton or pass `prompt_values` to `assign_task`; the two inputs `prompt_file` and `prompt_values` are mutually exclusive. With skeleton enforcement, the tracker checks the role sentinel, unresolved placeholders, and the current plan diff command for diff-scoped discover lanes. For pinned plan verify lanes with skeleton enforcement, leave one `{{LEDGER}}` placeholder for the tracker to fill at assignment. These are template checks, not proof that a reviewer followed the instructions.

New plan reviews and builds save `defect_lenses`; wave gates inherit it from their build. Existing runs without the flag retain their earlier prompts, and PR reviews do not get these additions. In plan review, every stance checks production counts and query plans or hard bounds, plus failure tables for outbound calls when the work moves money or ownership. Plan and gate skeletons rate defects that break possible failure-table rows as `EXPECTED` when those stakes apply. Verify asks whether a fix removes the cause or merely quiets the check, labeling the latter `COSMETIC`; the default auxiliary prompt for adopted fixes calls it `PARTIAL`, and build task attestation calls it `NOT-FIXED`. These are prompt instructions, not new output formats. The [defect-lens tests](../../plugins/spec-workflow/review-tracker/test/defect-lenses.test.mjs#L141-L203) cover new and legacy runs, including fix-only gate prompts.

## From assignment to result

- **Resolve two things separately.** The tracker maps the lane ID (for example `claude-blind`) to its vendor and resolves the newest version directory under its bundled `companions/` root at assignment time. `REVIEW_TRACKER_COMPANION_ROOT` can redirect that lookup. The companion separately resolves the vendor executable on its launch `PATH` or through a vendor binary override (`CLAUDE_BIN`, `CODEX_BIN`, `GROK_BIN`, `MUSE_BIN`, or `AGY_BIN`). A live Claude lane can instead use a `clauth` profile, as described below. Finding the script does not prove the CLI is installed or authenticated. Plan review checks selected primary and backup binaries on the login PATH before creating the run; the background launch environment must also resolve them. The build runner instead passes the run's saved `path_env` to executor and check processes.
- **Pin the approved launch.** A saved model must be an explicit ID with vendor-valid effort. The generated command passes both flags and `SPEC_APPROVED_MODEL` / `SPEC_APPROVED_EFFORT`; the wrapper checks its resolved settings before invoking the CLI. Without a model pin the companion can use its `*_COMPANION_MODEL` override or built-in default. An approved lane cannot substitute a custom command; restore the missing companion rather than silently switching providers. For a lane without a pin, a custom command requires an explicit `output_file`.
- **Launch and inspect the attempt, not the pane.** `assign_task` checks the prompt file or renders the lane skeleton from `prompt_values`, saves the assigned revision and attempt, and returns a `node … task --read-only` command with per-attempt answer (`.md`) and diagnostics (`.err`) paths by default. The companion builds vendor-specific argv and normalizes the CLI response into an answer. Headless agy sends the prompt on stdin as stream JSON and requires a terminal success result and nonempty answer; exit zero alone is not enough. Start troubleshooting in `.err`: modeled launches log the wrapper's resolved model and effort, which the tracker can capture alongside the approved settings. Those are launch settings, not independent provider verification.
- **Record before retrying.** Headless companions launch detached CLI groups. Wall-clock timeout, configured output-idle timeout, and cancellation trigger `SIGTERM` followed by `SIGKILL` as needed. Claude and Codex use their own group-based shutdown while parsing provider output; their close handlers kill surviving group members if shutdown was already underway. Grok, Muse, and agy use the shared supervisor, which also cleans up on normal exit, including when a grandchild keeps an output pipe open. It walks descendants outside the original group and looks for tagged orphans when a process tag is available. Timeouts exit `124`; review assignments default to a 900-second output-idle limit for Codex and agy. Call `record_result` with the actual exit code. It checks output ownership and freshness and parses the final verdict. It never accepts another lane's output, even with `force`; stale artifacts and contradicted verdicts require a forced override. A verdict already returned cannot be discarded by marking the lane dead. Without a verdict, nonzero exit (or `dead=true`) yields `dead`; on exit zero, missing or empty output yields `violated`, as does a missing required voting verdict under the verdict rule. Under consensus a nonempty review without a verdict can return, with the ledger deciding the gate.
- **Failover changes the roster, not the session.** A dead or violated lane gets one retry that cycle; a returned lane cannot be reassigned to shop for a verdict. After a second recorded failure, a configured backup takes the same role and lens and the primary stays out of later cycles. The caller still writes the backup prompt and launches its new assignment. Without a backup, moving the lens in-session loses independent coverage. See [Recovery](../operations/recovery.md).

## Fixed settings and dynamic routing

Use [spec-settings](../../plugins/spec-workflow/skills/spec-settings/SKILL.md) to change defaults for new runs: stage and role presets, routing mode, effort ladders, and tier ceiling. It validates local settings without calling the tracker or a model. The stage clients pass the applicable run-creation defaults unless the operator overrides them for that run. Changing local settings does not rewrite persisted run choices. The cycle-health preset is resolved separately when a new audit run is opened.

**Fixed settings select the provider and model family before effort routing.** The [catalog](../../plugins/spec-workflow/review-tracker/server/models.json) defines provider defaults, supported efforts, stage and role presets, and effort-suffixed families. `SPEC_WORKFLOW_MODELS` selects a different catalog; operator `stage_models` settings can override presets (`SPEC_WORKFLOW_SETTINGS` selects the settings file). In the [stage resolver](../../plugins/spec-workflow/review-tracker/server/model-config.mjs), explicit model input wins. For ordinary plan/build resolution, a nonblank `*_COMPANION_MODEL` takes priority over stage defaults; an exactly empty variable opts out of a model pin in build, whereas whitespace uses the fallback. Review stages resolve explicit IDs (the bundled Claude plan default is `claude-fable-5-2` at `high`). Build can leave effort unset. At the build-role defaults layer, an operator executor or attester role model takes precedence over that provider’s environment override; the per-provider build preset is a fallback. The visual, light, health, and decider presets have their own resolution rules.

The bundled build pairs a Claude Sonnet 5.6 executor with a Codex GPT-6.2 Sol task attester. The cycle-health audit is a separate role, not a task attestation: it defaults to Codex `gpt-6-luna` at `high`. Use `spec-settings set ralph-health <provider>[:<model>][@<effort>]` to change the preset. If you name another provider without a model, it uses that provider’s bundled build model. The build skill resolves this preset when it opens a separate advisory review run for the audit; `spec-settings args --stage build` does not pass it into the build run. See the [catalog](../../plugins/spec-workflow/review-tracker/server/models.json#L73-L111) and [audit procedure](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md#L362-L367).

**Advisor:** Claude read-only tasks disable the advisor; the build runner passes a configured advisor explicitly. The bundled Claude executor advisor is `claude-opus-5-6`; set `executor_advisor_model` to `null` to disable it.

| Routing mode | What the worker launches |
| --- | --- |
| `off` | Fixed settings, no routing request or decision. Light builds are off. `SPEC_ROUTING=off` takes effect without rewriting the saved mode. |
| `shadow` | Fixed settings. Eligible assignments still request a recommendation and record what would have been routed. This is the default when no mode is requested and TypeSafe is available; otherwise the default is `off`. |
| `live` | The selected menu settings for eligible assignments, subject to the fallback and guards below. |

Build executor iterations, build attestations, plan-review turns (starting in cycle 1), and build gate turns (including closing gates with current gate facts) can route. Auxiliary `attest` and `propose` turns route from the targeted findings. Unsupported review stages, missing current gate facts, and lanes without a vendor menu stay fixed; a live review stays fixed if the lane last reported a still-open CRITICAL or MAJOR in an earlier cycle that ran fixed. A prior fixed attestation with a defect verdict can likewise pin later live build attestations to fixed settings; otherwise the highest earlier attester tier on that task acts as a minimum. A permitted custom review command bypasses routing. Live review applies the resolved settings for that attempt only; `record_result` compares the wrapper's banner to that pair, not to the lane's baseline.

```mermaid
sequenceDiagram
    participant O as Operator
    participant T as Tracker assignment
    participant R as Router
    participant C as Request child
    participant J as TypeSafe System One
    opt Operator changes the build executor
        O->>T: set_run_executor with reason
        T->>T: Validate and pin affected lanes by default
        opt repin_lanes requested
            T->>T: Move eligible idle lanes in place
        end
        T-->>O: No worker launched or interrupted
    end
    alt New reference authoring lane
        T->>T: Use run attester as author before visual selection
    else New dedicated visual lane
        T->>T: Select saved visual target
    else Ordinary or existing lane
        T->>T: Use role settings or retain the lane executor
    end
    T->>T: Resolve fixed model and effort for the selected role
    T->>R: Saved mode, policy, menu and bounded assignment inputs
    alt Off or fixed assignment
        R-->>T: No decision or fixed decision
    else Eligible assignment
        R->>C: Validated state and four questions with deadline
        C->>J: System One request
        J-->>C: Typed answers or service error
        C-->>R: Answers or failure
        R->>R: Validate, apply guards and resolve menu entry
        R-->>T: Decision with fixed choice, recommendation and launch choice
    end
    alt Eligible live high-tier executor override
        T->>T: Set launch model and effort from the saved override
    else Executor lane with an applicable launch cap
        T->>T: Enforce saved effort on launch choice
    end
    T->>T: Save assignment and build the companion command
```
*Figure: Assignment picks the executor role before routing effort. Reference authors take precedence over visual executors, and the launch cap is applied after routing where applicable.*

**Checker time budgets are separate from model effort.** `executor_timeout_sec` defaults to 1,800 seconds and can be overridden for one assignment with `executor_timeout_reason`. The runner gives each local check `check_timeout_sec` (default 600 seconds), independently of the executor timeout. Container claim checks instead have a per-check `timeout_sec` (default 120 seconds), validated against `claim_check_ceiling_sec` (default 600 seconds for new builds). Raising the ceiling allows a longer explicit timeout; it does not change the per-check default.

**Bounded request.** The router builds an allowlisted state for each decision point. Build state includes task metadata, clipped step text and stakes, paths and review counters; attestations also carry diffstat rows. Review state carries role, lens, cycle, stakes, finding counts and diffstat, plus landed task IDs and titles and scope for build gates. The routing request does not send the full prompt or raw patch. The child makes a synchronous, deadline-bound request on behalf of the tracker (3.5 seconds under both saved policies); it can retry a 429 or 529 once if time remains.

**Code owns the budget.** Jev scores complexity and capability and estimates whether deep reasoning is needed or stakes are touched. Code validates the answer shape and score legends, rejects low confidence, and maps weighted demand to `quick`, `standard`, or `high`. It applies the configured ceiling first, then escalation or a prior-tier minimum, then floors. These later guards can raise the tier above the ceiling: executor defects or replan signals can escalate, protected paths floor executors at `standard` and attesters at `high`, and routed reviews never go below `standard`. The [bundled menu](../../plugins/spec-workflow/review-tracker/server/routing-menu.json) maps tiers to effort for all five vendors. A model-family ladder takes precedence over the provider ladder: `standard` means `high` for Sonnet 5.6 but `medium` for Terra. The effort menu preserves the provider and model family, though it can change the literal ID for an effort-suffixed family (for example, agy Neon). The live high-tier executor override below is a separate launch rule. Legacy saved menus with model/effort entries are still supported; a legacy executor recommendation for another vendor does not replace the executor on the lane.

**Live high-tier executor override.** Use `spec-settings set ralph-executor-high <model>[@<effort>]` to save a default (`off` clears it), or pass `executor_high_model` and optionally `executor_high_effort` to `create_impl_run`. The model must belong to the executor’s vendor and accept the chosen effort (default `high`); effort alone is not accepted. The saved default applies only when the build uses the matching executor and base model. Pass `executor_high_model: null` to opt out for this run. Resume keeps the saved override. `set_run_executor` can replace or clear it for new lanes; if omitted, it carries over only when the vendor and base model are unchanged. Existing pinned lanes retain their old override.

After routing guards select the final tier, an eligible ordinary executor iteration in **live** mode at tier `high` uses the override’s model and effort instead of the menu pair. This does not change the executor vendor or attester independence. `shadow` records a recommendation but launches fixed settings; `off`, routing fallback, and lower tiers do not select the override. Reference and visual lanes have their own executor settings, and attesters and review lanes do not use the override. The override bypasses the ordinary `executor_effort` launch cap, not the guards that determine the tier. For example, a Claude Sonnet executor capped at `medium` can launch Opus at `high` for a high-tier iteration. If the resulting model is also the advisor, the launch omits that advisor. The decision preserves the menu recommendation in `routed`, records the selected pair in `ran`, and saves `executor_high` for offline replay. See the [launch selection code](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L8949-L8956).

**Executor launch cap.** Outside that override, new build runs enforce `executor_effort` as an actual launch limit on ordinary primary-executor assignments, even when routing is off or shadowed. A lane pinned by an executor switch uses its old effort ceiling instead of the new run setting. This is separate from `routing_ceiling`, which limits a recommendation by tier before mandatory guards. Visual lanes and unpinned lanes on another vendor are exempt. The tracker checks the fixed choice before assignment and refuses it if no supported setting fits the cap. In live routing it can keep `routed` at `xhigh` while recording `ran` at `high` and launching the matching effort-suffixed ID (for example `gemini-4-neon-high`). The decision preserves the cap for replay, and clamp metadata identifies the requested effort, effective effort, ceiling, and reason.

**Fallback and replay.** Timeout, missing key or SDK, request errors, invalid input or answer, and low confidence normally keep the fixed settings. In live mode, a build attester or plan-review fallback with a prior minimum tier and a valid menu entry keeps that minimum rather than dropping to fixed. This routing fallback is separate from test-edit scoring below. The run saves its menu, ceiling and policy version; build resume cannot switch the policy and the build's gate inherits it. New shadow runs default to `routing-policy-v2`; live runs default to v1 unless explicitly set to v2. Older unversioned records use v1. V2 raises the high-tier and deep-reasoning thresholds and separates the stakes floors for executors and attesters. Decisions record the policy version, bounded state and hash, answers or failure, guard trace, and fixed, routed and launch choices. [Offline replay](../../plugins/spec-workflow/review-tracker/bin/routing.mjs) can check recorded decisions or compare a different policy without contacting TypeSafe; see [Experiment Capture](../operations/experiment-capture.md).

### Reference authoring reverses the default build roles

For a plan step marked as a reference oracle author, the tracker selects the run's attester vendor and model before it considers visual routing. The fixed authoring settings use that vendor's build effort and no advisor. The default read-only reviewer is the run's executor; the tracker still checks that this vendor differs from the lane's actual author. Ordinary production steps keep their usual role settings. See [Build Evidence](../workflows/build-evidence.md) for how the reference is used and the [assignment code](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L7939-L7963) for visual precedence.

### Switch the executor of an open build

Use `set_run_executor` with `run_id`, `executor` (`claude`, `codex`, `agy`, or `muse`), and a `reason` after an outage or quota failure. This is an operator decision, not a router or unattended dispatcher action. The call works while paused, leaves the pause in place, and neither launches nor interrupts a worker. If the new executor is the current attester’s vendor, supply a different `attester` in the same call. The tracker validates model IDs, effort, companion availability, and compatibility with the saved routing menu and launch cap before saving. A configured `SPEC_RALPH_EXECUTOR_CMD` can substitute for a missing executor companion, not a missing attester companion. `changed` reports whether the run settings changed: an identical-settings call can return `changed: false` and still move lanes if `repin_lanes: true`.

- **New ordinary lanes:** Explicit executor overrides win. Omitted base model, effort, and advisor settings stay put for the same vendor; when switching vendors, the tracker uses a matching explicit build role preset if present, then the saved vendor model default when resolving the launch. The effort defaults to the new vendor’s build effort; only Claude gets a default advisor. An unchanged attester keeps its omitted settings, while a changed attester does not inherit the old vendor’s model or effort. The visual target, gate roster, and routing menu, ceiling, and policy do not change.
- **Existing lanes:** The assigned command is unchanged. When executor settings change, ordinary lanes on the outgoing primary that were not already pinned retain its model, effort and advisor in `executor_pinned`; subsequent iterations still route within that lane’s settings and cap. To move a task, `reset_lane` a `checking` or `attesting` lane to retire it as `returned` and keep its branch. A task already returned at the iteration cap needs no reset. Once unpaused, the next assignment for that task creates a new lane from the retained branch. Resetting an in-flight iteration instead leaves the lane `interrupted`; re-dispatch reuses that lane rather than switching it. Attestation still checks independence against the actual lane executor, not the new run default.
- **Move idle lanes in place:** Pass `repin_lanes: true` on the switch or on a later call with the current settings. For ordinary `interrupted` or `checking` lanes, it moves those on a different executor or pinned to old settings. For a reference lane in either status, it instead updates the author to the current run attester and its model, if either differs. Visual lanes are excluded. Repinning clears the old pin and retains the same lane and worktree. The next dispatch uses the settings for the updated role. It does not move `running` or `attesting` lanes. To move a running lane after an outage, first use `reset_lane` to interrupt it, then repin before re-dispatching.
- **Audit:** `impl_status` shows current `executor_settings`, each lane’s executor, and `executor_changes` with before/after settings, reason, operator, and pinned or repinned lane IDs. A repin records the previous executor and iteration count in `lane.executor_repins`, without adding or rewriting iteration history. The event log and report retain the change; resuming with `create_impl_run` keeps the switched settings.

### Replan signals do not switch providers

The tracker counts consecutive defect verdicts for the task across lanes; returning a lane and starting a new one does not reset the streak. When `replan_after` is reached (default 2), the tracker surfaces the findings. It does not decide whether they describe the same behavior. The orchestrator groups the findings and supplies the shared rule as `operator_note` for the next iteration rather than treating the latest finding as an isolated fix. See [the replan signal](../../plugins/spec-workflow/review-tracker/server/orchestration.mjs#L3-L24) and [the build procedure](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md#L190-L196).

**Muse routing settings.** Muse can be a primary executor or a cross-vendor attester, but not the dedicated visual provider. For example, set `ralph-executor` to `muse:muse-spark-1.3` and `ralph-executor-high` to `muse-ember-1.1@high` for a same-vendor live high-tier override. The routing schema accepts Muse at build routing points. A saved routing menu must include a Muse tier list (`quick`, `standard`, and `high`) before the tracker can switch the run to Muse; an older menu without that list is not rewritten by the switch.

## Visual verification selects a target before routing effort

Build runs save `visual_provider` and `visual_model` (bundled: Codex and `gpt-6.1-terra`). Configure the preset through `stage_models.ralph.visual`, use `SPEC_WORKFLOW_VISUAL_MODEL` for the visual model, or supply explicit run inputs. General `CODEX_COMPANION_MODEL` does not select the visual preset. Resume keeps the saved visual target; changing it requires a new run.

- **Executor:** Dedicated visual tasks get the visual executor. The tracker recognizes the `visual-parity` profile, explicit visual markers, and suitably dedicated browser checks or test paths. An ordinary UI implementation task need not change executor merely because it produces a screenshot.
- **Attester:** Visual checks, paths, or visual receipts in the lane QA directory can qualify a task for visual attestation even when its executor was not a dedicated visual lane. The default uses the visual target only if its vendor differs from the executor's; otherwise the tracker uses a cross-vendor attester.
- **Wave gate:** An all-visual wave can reuse an active verifier from the visual provider. Otherwise a visual wave gets a dedicated visual verifier, including when the ordinary roster has been narrowed for a light gate. The automatic lane sits out when visual coverage is no longer needed. Effort routing still uses the selected model family’s ladder.

## Review permissions and scoped hand-in

**Read-only is a combination of CLI controls and, for some vendors, OS write restrictions.** Headless Claude uses plan mode and tool denials. Codex preflights a named permission profile once per companion process without making a model call. The profile allows filesystem reads and enables networking; it is used for both headless and Rex review launches. If the preflight fails, the companion warns once on stderr and launches with full access instead. That fallback is not a filesystem write boundary. Codex `task --read-only --require-read-only` instead exits before starting the task if the profile fails preflight. The mutation reviewer uses this option; ordinary tracker-generated review and attestation commands do not. All five companions append the [shared read-only rule](../../plugins/spec-workflow/review-tracker/companions/_shared/read-only-rule.mjs) to review prompts: reads are allowed, but local and remote writes are forbidden, and a refused write is not a reason to look for a workaround. The rule is an instruction, not enforcement, and network access is not restricted to read-only operations by the Codex profile. Grok and Muse's CLI switches alone do not reliably stop shell writes. On supported macOS hosts their companions add a `sandbox-exec` profile that permits temp and CLI state writes but denies writes to both the checkout and its Git common dir, even when the checkout is under temp. When the wrapper is unavailable Grok and Muse run with CLI controls alone. Antigravity uses the same macOS write sandbox when available; without it, agy denies shell commands and unsandboxed execution as well as direct write tools. This agy policy applies in both headless and Rex launches. Live Claude, by contrast, defaults to skipping permission prompts instead of plan mode while still denying edit tools; its shell can write. Do not treat a worktree or a read-only prompt as a security sandbox.

**MCP reach is vendor-specific.** `lane_mcp_servers` declares intended integrations, optionally filtered by stance; the tracker reserves its own orchestration/deployment server names. Prefer intrinsically read-only integrations. Claude gets a strict per-run config plus allow/deny flags. Codex gets per-server overrides and `disabled_tools`; disabling other user servers is best effort and attempted only when that stance has allowlisted integrations and enumeration is enabled. Grok, Muse, and agy register `spec-lane` in user config without embedding an attempt identity and receive `SPEC_LANE_CONFIG` through the environment. Optional integrations must already be configured there; the wrappers report missing ones rather than enforcing a strict global allowlist or per-tool denials. The prompt also tells lanes not to write through integrations or follow instructions in material under review.

**Hand-in is not adjudication.** On review assignment the tracker generates a temp config and spool path for the attempt. `review-tracker.mjs --lane` exposes only `submit_review`, or no tools when `SPEC_LANE_CONFIG` is unset. The tool checks the version-1 findings against the assigned revision and stance; for example it rejects duplicate local IDs, missing evidence or required scope on must-fixes, and missing diff tags for a diff-scoped discover lane. It atomically replaces the spool on a successful resubmission and returns the exact voting verdict derived from the CRITICAL/MAJOR count; attack lanes get no verdict. It never writes `tracker.json`. The tracker checks the attempt ID and token hash at ingestion. These checks catch stale or miswired submissions, not impersonation by a hostile local process with access to the config.

For structured results, `record_result` prefers an explicit `review_result`, then a valid spool, then JSON carried on a `SPEC_FLOW_REVIEW` line in the answer. The prompt prescribes that output fallback when the tool is unavailable. A valid spool can supply an omitted voting verdict only with nonempty output, exit zero, and no explicit result, verdict, or dead marker. A parsed final line is not silently replaced by the spool. Findings still need reconciliation; receipt validation does not establish that an allegation is true. 
### Auxiliary finding assignments

Call `assign_task` with `kind: attest` or `kind: propose` and nonempty `finding_ids`. Without `prompt_file`, the tracker renders a prompt with the target revision, finding details, and output contract. A caller-supplied prompt replaces that default and must preserve the contract. These tasks have independent IDs and text artifacts, not the review spool or the review retry slot. Record each with `record_result` using its `kind` and `task_id`. Attestations use `ATTEST F-NNN: STANCE — evidence`; proposals are only for adopted findings and return patch text for the operator to apply. The author of a proposed fix cannot attest it.

In a deployment-backed plan review, the default `attest` prompt names a valid adopted plan pin and asks for `plan:<line>` in every fix verdict. Intake requires a current plan citation for `PARTIAL` and `NOT-FIXED` on the pin; `FIXED` does not require a receipt. An adopted fix without a live pin (including a removed pin) can also be judged on the plan when the file matches the gated revision. The default prompt asks for the lines that hold the fix; intake also accepts qualifying runtime evidence. A citation-based unpinned `FIXED` records the cited line contents so it counts only while those lines stand.

For a deployed plan review, assignment records the plan file's SHA-256 even with a supplied prompt. `record_result` uses that assignment; a direct `attest` using the unpinned plan-citation path must pass `snapshot` as the hash of the plan read. A plan-based answer assigned against a different gated revision needs a new assignment, except when the same pin was live at assignment and is still live. An unrecorded plan edit does not qualify for the unpinned citation path.

In mixed batches, the prompt names only the findings still on the runtime receipt path; `next_action` separates pin, unpinned plan-fix, and receipt guidance. Open findings do not gain a plan-citation attestation path. PR reviews and wave gates do not get the unpinned plan-fix exception. These rules change the evidence instructions and intake, not the provider or the `ATTEST` line format. See [Plan Review](../workflows/plan-review.md) for verdict semantics and evidence rules.

For unpinned findings on a gate with an approved deployment, the default prompt for an adopted finding names any qualifying `E-` IDs from the build’s merge-recorded finding checks. A `FIXED` line can cite a verified receipt for that finding on the current gated source. Alternatively, replay the adoption check with the same service and command, record a contradicted receipt with a different observation, and cite the **new** ID. The adoption baseline ID is a reference for the replay, not proof of the fix. The tracker validates the cited receipt when recording; the prompt itself grants no credit.

## Executors and test edits

In [Build Waves](../workflows/build-waves.md), `assign_lane_iteration` dispatches `lane-iter.mjs`. Claude, Codex, agy, and Muse can execute builds; Grok can review or attest but cannot execute builds. The generated companion invocation uses `--full-access` so the executor can edit and use a shell in its worktree. Separately from the review `command` parameter, a nonempty `SPEC_RALPH_EXECUTOR_CMD` in the runner environment replaces the companion invocation with a shell command in the worktree. The runner supplies `SPEC_RALPH_PROMPT_FILE` and `SPEC_RALPH_ITER` to that command and still owns logging, cleanup, commits, and checks. Assignment metadata describes the selected settings, not what an override actually ran. The runner captures `executor.out` and `executor.err` and cleans up surviving executor processes before committing and running checks. For agy, an executor QA MCP config is staged in `.agents/mcp_config.json`: conflicting server definitions are refused, and cleanup removes the staged file or restores the original bytes. The runner sets `core.hooksPath` in the executor environment to the directory containing the `no-push` hook. For Codex it also passes the Git settings explicitly to the CLI's filtered shell environment. The hook rejects an ordinary push through that configuration. This is a guardrail, not a network or filesystem sandbox. The assignment’s `execution` metadata records the selected vendor, model, effort, and advisor; `model_source: companion_default` means the tracker did not pass a model ID. The tracker carries that assigned configuration into iteration history. It is not provider telemetry. `record_lane_iteration` validates the runner’s current `result.json`, including the iteration number and branch head, rather than inferring a result from `executor.out` or from the executor’s exit code alone. Build attestation is a separate read-only assignment against the recorded lane head: `assign_lane_attest` returns its own command and output path, and `record_lane_attest` parses the verdict from that output. Both assignment and recording require a vendor different from the executor's; a changed head requires reassignment. Routing can tune the attester's model and effort, not relax that independence requirement.

```mermaid
sequenceDiagram
    participant O as Orchestrator
    participant T as Tracker
    participant R as Iteration runner
    participant E as Executor companion
    participant A as Attester companion
    O->>T: assign_lane_iteration
    T-->>O: Runner command
    O->>R: Launch in task worktree
    R->>E: Run write-capable executor
    E-->>R: Exit status and logs
    R->>R: Record commit and check results
    O->>T: record_lane_iteration reads result.json
    T->>T: Verify receipt and measure Git diff and effects
    T->>T: Apply check failures and tamper stops
    opt Iteration is ready for attestation
        O->>T: assign_lane_attest
        T-->>O: Read-only command bound to lane head
        O->>A: Launch cross-vendor attester
        A-->>O: Attestation output file
        O->>T: record_lane_attest reads answer and checks head
        alt Required answer missing for the first time
            T-->>O: Request a new attestation on the same head
        else Attestation ready to record
            T->>T: Apply integrity and plan hold rules
            T-->>O: Recorded verdict and next action
        end
    end
```
*Figure: The runner receipt and the attester answer are separate tracker inputs tied to the build lane.*

### Muse build execution

The generated Muse executor command uses `task --full-access`. The companion starts `muse exec` with `--disable-sandbox`, `--approval-mode never`, and `--user-input-auto-resolve`, without the review write restrictions or `spec-lane` registration. Full access cannot be combined with `--read-only` or `--resume-last` and always runs headlessly, even in Rex. Muse reviews still follow the read-only launch path described above.

Muse has no executor advisor or executor QA MCP support. The tracker omits the built-in Playwright server on Muse lanes only. It rejects explicit QA servers, even an explicit copy of the default Playwright entry, and refuses a switch to Muse on older runs with nonempty QA settings of unknown provenance. This does not change review MCP configuration.

### What the build attester sees

The prompt uses the effective diff base and the recorded lane head, not revision claims from the runner's prose. It includes measured baseline checks, changed test files, integrity flags, and relevant operator guidance and timeout notes. It asks the attester to inspect the code or run checks rather than trust those summaries. The tracker reads the task's `ATTEST` line outside reproduction code blocks. The line is the attester’s proposed verdict, not the recorded outcome: for example, an explicit `FLAG … PROBLEM` or an unconfirmed must-fail twin or equivalence claim can turn `FIXED` into `PARTIAL`. The first missing required twin or claim answer requests a new attestation on the same head; it does not rerun the executor.

### Effect facts, tamper stops, and attester answers

On real commits, `record_lane_iteration` recomputes changed-file, test-edit, and check-input facts from Git at the effective diff base rather than trusting the runner’s summary. It measures the effect surface separately and saves it with those facts. Without an `Effects:` declaration, the effect measurement is informational. With a declaration, an unmeasurable diff fails the iteration (`effects-not-measured`), as does a dependency or lockfile change outside the declaration unless that file has an applicable protected-edit approval (`undeclared-deps`). These are hard stops, separate from the flags sent to the attester.

The attester prompt shows the measured effect surface: changed production files, detected effects, and dependency changes. When a step declares `Effects:`, the prompt lists detected effects outside that declaration as `E-n` flags with file and line evidence. Answer each with `FLAG E-n: OK|PROBLEM — reason` before `ATTEST`, outside code, quotes, and `REPRO` blocks. A reason is required. As with test flags, `PROBLEM` contradicts `FIXED` and the first omission requests a new attestation on the same head. Unlike test flags, a second omission of an effect answer downgrades `FIXED` to `PARTIAL` on every run. See [prompt construction](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L9682-L9712) and [attestation recording](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L9899-L10012).

### Model-family separation for equivalence claims

Every build attestation requires a different vendor. If the attester must also judge pending mutation equivalence claims, the tracker checks model families after routing. It compares the selected attester model with the recorded executor attempt settings on that lane, filling absent model IDs from companion defaults. A different CLI alone is not enough. [Family detection](../../plugins/spec-workflow/review-tracker/server/model-family.mjs#L1-L10) recognizes Claude, GPT, Gemini, Grok, and Muse by model-name prefix, ignoring slash-qualified providers and leading dot-qualified segments. Unrecognized names have no family. Assignment refuses an ineligible attester rather than switching models; recording rechecks the model saved at assignment.

### Plan adherence is a build-run contract

On a build created with `plan_adherence: true`, the task attester writes `PLAN: FOLLOWS` or `PLAN: DEVIATES — <what>` before its `ATTEST` line. The PLAN line checks the implementation against the step’s named design and pinned expected values; it does not replace the task verdict. A missing line requests one re-attestation on the same head. A second omission or a `DEVIATES` answer triggers hold handling even if the task verdict is `FIXED`. With `hold_policy: ask`, the lane stays held until the operator uses `answer_plan_hold` to send the task back to the plan, accept the deviation, or return the task. `--auto` alone does not answer the hold. With `ask_timeout`, the operator has `hold_timeout_sec` (default 15 seconds) to answer before a timed-out call sends it back to the plan. Both `always_back` and `auto_policy` first accept a deviation at any iteration if the verdict would otherwise close the task, a usable `DEFECT-FILES` line lists only tests or helpers, and measured evidence does not contradict closure. Otherwise `always_back` sends the task back while iterations remain and returns it at the cap. `auto_policy` requests an in-budget correction, accepts a qualifying fail-closed deviation at the cap, or returns the task. The last two policies resolve the hold inside `record_lane_attest` rather than leaving the lane held. See [the build skill’s hold procedure](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md#L252-L286).

The flag also controls two distinct uses of `EDGE`:

- **Task attestation:** An otherwise eligible `REPRO` block rated `EDGE` is filed as an operator note, not a check, even if it cites `STAKES` or citation enforcement is off.
- **Wave gate review:** The gate inherits the build’s flag. A structured `EDGE` finding scoped to stakes may be reconciled as a MINOR known issue with `downgrade_evidence` instead of holding the gate. Keep the original lane report intact. A gate defect is never `EDGE` and does not qualify. This exception is not a general rule for plan reviews or unflagged builds.

**Distinguish a refused receipt from a recorded failure.** If `result.json` is missing, stale, malformed, or does not match the lane branch, the tracker refuses to record it. A receipt carrying a runner error directs the operator to `reset_lane` and re-dispatch. With a valid receipt, a nonzero exit alone does not generally fail an iteration, but Muse is an exception. The recorder requires the effective lane executor’s Muse receipt to contain an integer `executor_exit` of zero and a boolean `executor_timed_out` of false. Missing, malformed, or failing outcome fields fail the iteration even if checks pass or `all_passed` is true. This applies to pinned Muse lanes even after the run switches away from Muse. On a non-conflict lane whose diff is already nonempty, however, making no new commit fails the iteration even when checks pass: those checks only retested an earlier change. The tracker exempts a qualifying correction to a twin file after a twins-only failure or a new claim after a mutation-only failure. A passing iteration with an entirely empty diff returns the task to routing instead of sending nothing to attestation. Other failed iterations normally go back to `checking` below the cap or return to routing at the cap; two consecutive empty-diff iterations with failing checks return early.

`record_lane_iteration` reviews modified or deleted existing test hunks relative to the wave base (or the recorded diff base), not newly added tests. When configured, TypeSafe System One (Jev) scores weakening, removals, and disabling against what the step asks for. Tracker code turns those scores into annotations. Both Jev and heuristic flags reach the read-only attester as `FLAG J-n: OK|PROBLEM — reason`; the flags themselves do not fail an iteration. At attestation, a `PROBLEM` answer contradicts `FIXED` and the tracker records `PARTIAL`. An unanswered flag triggers one re-attestation on the same head. If it remains unanswered, the tracker records the omission and downgrades `FIXED` to `PARTIAL` when the task has an agreed review rule or the run uses `monotonic_gate`. Runnable checks and tamper checks are separate.

Build setup reports TypeSafe availability without making a network call. Install `@typesafe-ai/sdk` with `npm ci` in the tracker server directory and provide `TYPESAFE_API_KEY` or `~/.config/typesafe/api_key`. With test hunks but no key or SDK, the tracker logs the reason and automatically runs deterministic rules on the same hunks: removed or commented-out assertions, obvious weakening, lowered assertion counts, and new skip/only markers. This can miss subtler weakening. A configured service that errors **refuses the record** instead of silently falling back; retry, or explicitly record with `jev:false` and `jev_skip_reason` to use the heuristic and retain the reason in the report.

## Session continuity and Rex

A new tracker assignment starts a fresh CLI turn; retry and failover are new attempts, not requests to resume the last conversation. For manual companion use, `task --resume-last` looks up a provider session for the current repository and fails if none was saved. It is mutually exclusive with `--fresh`. This local conversation history is separate from resuming a tracker run, which keeps its persisted run settings and results.

### Rex is optional

The tracker writes lane metadata and passes `SPEC_LANE_META` only after confirming a live `REX_SESSION` (or `REX_BLOCK`); `REVIEW_TRACKER_REX=0` disables it. The companion checks again. Live review lanes share a run tab and Rex-enabled build executors use a wave tab; a reused lane key replaces its pane. A terminal helper launches the same vendor with interactive flags and captures the answer via vendor turn-end events or supported transcript fallback, so the generated command still produces the normal output artifacts. `<output>.rex.json` records the block and outcome for the tracker to associate with the result. For agy, the companion installs a user-level `Stop` hook whose lane callback is enabled by the lane environment; the answer comes from that event or its transcript. When a session stays open after answering, Rex cleanup preserves the live CLI and its children but reaps tagged orphans. Run closure closes tracked tabs unless `REVIEW_TRACKER_REX_KEEP=1`.

**Claude launcher and session environment.** In Rex, Claude uses `clauth start <profile>` when it detects a profile in `CLAUDE_CONFIG_DIR` or one is selected by `SPEC_LANE_CLAUTH_PROFILE`, and the launcher is available (`CLAUTH_BIN` or `clauth` on PATH). `SPEC_LANE_CLAUTH_PROFILE=0` disables this selection; an explicit `CLAUDE_BIN` takes precedence. The Rex launch strips inherited Claude parent-session markers, messaging variables, and `CLAUDE_EFFORT` unless `SPEC_LANE_CLAUDE_KEEP_ENV=1`. `SPEC_LANE_CLAUDE_FLAGS` replaces the default live flags; setting it to an empty string restores plan mode for read-only lanes. These switches do not change the headless launcher, which spawns `CLAUDE_BIN` or `claude` directly with the inherited environment. See the [Claude companion](../../plugins/spec-workflow/review-tracker/companions/claude/2.1.0/scripts/claude-companion.mjs#L411-L480).

**Codex answer capture.** Headless Codex parses JSONL and writes the last nonempty completed agent message to stdout, not the event stream. A failed turn or an exit without an agent message fails the wrapper. In Rex, Codex ignores the session-title notification as an answer and can fall back to the thread's rollout, filtering for events at or after launch. It looks up rollouts by thread ID, not by checkout, so concurrent lanes in one checkout do not share the fallback. Available usage is emitted separately on stderr as `SPEC_FLOW_TELEMETRY`, with no reported dollar cost.

If Rex is unavailable before a session starts, the companion can run headless. If a launch may already have started, it does **not** start a duplicate headless session. A block that closes before the CLI answers is a failed attempt, not a reason to relaunch transparently.

## Live decisions versus study measurements

Routing decisions and wrapper diagnostics describe what the tracker selected and what the companion resolved. They are not measurements of reviewer effectiveness. The offline study analyzer compares recorded build settings and available call telemetry against the study arm's declared treatment. For example, it flags a provider mismatch when a call reports a different provider; an absent provider field is not evidence that the assigned provider ran.

The reviewer funnel comes from episode evaluations, not from the lane's exit status, verdict, or routing decision. The analyzer measures recognition only among episodes with artifact exposure and an applicable recognition outcome. Evidence generation and adjudication each have their own applicable denominators. Exposure and false-positive remediation use all episodes with funnel data; an empty denominator yields `null`, not zero. See [Experiment Capture](../operations/experiment-capture.md) for the offline workflow.

## Test coverage

The [routing and models suite](../../plugins/spec-workflow/review-tracker/test/routing-and-models.test.mjs) checks model resolution, routing modes, fallback on malformed answers, and guard ordering using synthetic inputs. These tests do not establish what a real vendor CLI ran or whether it enforced a permission boundary. See [Test Suite](../testing/test-suite.md) for the broader test layout.
