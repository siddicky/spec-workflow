---
type: runtime integration
title: Model Lanes and Routing
description: Trace provider and effort routing, review assignments, and build executor handoffs to the artifacts and checks the tracker uses to record authoritative results.
tags: [review-tracker, model-companions, model-routing, lane-isolation, mcp, rex, test-integrity]
verified:
  - by: openwiki/0.11.0
    at: 2026-12-24T22:24:01.872Z
sources:
  - id: openwiki-source-f43d03e445db7bb07cb7db79
    resource: repo://plugins/spec-workflow/codex.mcp.json
  - id: openwiki-source-861d0e9a3bfeba063d9c5641
    resource: repo://plugins/spec-workflow/references/codex-runtime.md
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
  - id: openwiki-source-d8eb81daa51805d00e229a2b
    resource: repo://plugins/spec-workflow/review-tracker/companions/_shared/rex-exec.mjs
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
  - id: openwiki-source-34ac943a7aba6fc3b02d4ed6
    resource: repo://plugins/spec-workflow/review-tracker/server/jev-integrity.mjs
  - id: openwiki-source-73f8e81bc7de1972da3566bd
    resource: repo://plugins/spec-workflow/review-tracker/server/jev.mjs
  - id: openwiki-source-c4f0b4f5528f130bd550d3ef
    resource: repo://plugins/spec-workflow/review-tracker/server/model-config.mjs
  - id: openwiki-source-b8d6b38d381d0daf79616bc2
    resource: repo://plugins/spec-workflow/review-tracker/server/models.json
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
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
  - id: openwiki-source-600008be1a17a7bbbce23437
    resource: repo://plugins/spec-workflow/review-tracker/test/agy-companion.test.mjs
  - id: openwiki-source-220f6d648724669c0d640cf0
    resource: repo://plugins/spec-workflow/review-tracker/test/aux-task-default-prompt-gate.test.mjs
  - id: openwiki-source-86042325bdeff8653cc40b60
    resource: repo://plugins/spec-workflow/review-tracker/test/claim-check-ceiling.test.mjs
  - id: openwiki-source-d0f3cb286fb4dd0f0357707b
    resource: repo://plugins/spec-workflow/review-tracker/test/codex-plugin.test.mjs
  - id: openwiki-source-f4c3230a21a629cd99375291
    resource: repo://plugins/spec-workflow/review-tracker/test/codex-readonly-profile.test.mjs
  - id: openwiki-source-19d1b74904cb305ae2a76b82
    resource: repo://plugins/spec-workflow/review-tracker/test/companion-core.test.mjs
  - id: openwiki-source-59d301d409cd52bc06679d45
    resource: repo://plugins/spec-workflow/review-tracker/test/companion-protocol.test.mjs
  - id: openwiki-source-5c5ea78741676ce4fb8ddd48
    resource: repo://plugins/spec-workflow/review-tracker/test/executor-high.test.mjs
  - id: openwiki-source-9f77fd3b252f9dcf4cefd81e
    resource: repo://plugins/spec-workflow/review-tracker/test/lane-mcp.test.mjs
  - id: openwiki-source-7ebe262c9641ac6a4432fb79
    resource: repo://plugins/spec-workflow/review-tracker/test/lane-mode.test.mjs
  - id: openwiki-source-fe0b6dcc6d1775917851db05
    resource: repo://plugins/spec-workflow/review-tracker/test/pinned-attest-prompt.test.mjs
  - id: openwiki-source-f72f8b88de4bc24e57281e8f
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-adherence-edge-filing-boundaries.test.mjs
  - id: openwiki-source-21827d0fd8c9bf6153b336e6
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-adherence-gate-edge.test.mjs
  - id: openwiki-source-5bff1f4a446780428253b987
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-adherence-hold.test.mjs
  - id: openwiki-source-ffa20dfc526d6a39887fafa6
    resource: repo://plugins/spec-workflow/review-tracker/test/process-tree-cleanup.test.mjs
  - id: openwiki-source-fa01973cfe5052756ad6bf89
    resource: repo://plugins/spec-workflow/review-tracker/test/reference-oracle-routing.test.mjs
  - id: openwiki-source-efe3d98484068c7f33f22221
    resource: repo://plugins/spec-workflow/review-tracker/test/routing-ac06.test.mjs
  - id: openwiki-source-8252154fd50337b56cb5b135
    resource: repo://plugins/spec-workflow/review-tracker/test/routing-policy-version.test.mjs
  - id: openwiki-source-d34bb607106e9e1388c7082e
    resource: repo://plugins/spec-workflow/review-tracker/test/run-executor-switch.test.mjs
  - id: openwiki-source-f1b9a9d1363c4b5948612c1b
    resource: repo://plugins/spec-workflow/review-tracker/test/test-edit-fallback.mjs
  - id: openwiki-source-58b0a71f534597ed2acf9114
    resource: repo://plugins/spec-workflow/review-tracker/test/test-rex.sh
  - id: openwiki-source-ccb47191a10a438cc1e81cf8
    resource: repo://plugins/spec-workflow/review-tracker/test/visual-terra-routing.test.mjs
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
  - id: openwiki-source-9d368a8b963b6bb564142af7
    resource: repo://plugins/spec-workflow/skills/spec-settings/SKILL.md
generated: { by: "openwiki/0.11.0", at: "2026-12-24T22:24:01.872Z" }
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
| Plan reviewer | `assign_task` returns a command to review the assigned plan revision. `record_result` ingests the answer and structured findings; voting lanes use `VERDICT`, while attack lanes do not vote. |
| Build executor | `assign_lane_iteration` returns a runner command for a write-capable executor in the task worktree. `record_lane_iteration` consumes the runner’s `result.json`, not the model’s prose. |
| Build attester | `assign_lane_attest` returns a read-only, cross-vendor review command bound to the task’s recorded branch head. `record_lane_attest` consumes the task’s `ATTEST` line and any required `FLAG` or `PLAN` lines. |
| Wave gate reviewer | Uses `assign_task` and `record_result` like plan review, but reviews the gated build snapshot. Structured findings go to the gate ledger for reconciliation; this is not the task-level `ATTEST` or `PLAN` contract. |

## From assignment to result

- **Resolve two things separately.** The tracker maps the lane ID (for example `claude-blind`) to its vendor and resolves the newest version directory under its bundled `companions/` root at assignment time. `REVIEW_TRACKER_COMPANION_ROOT` can redirect that lookup. The companion then launches the vendor executable by name on its inherited `PATH`, or uses `CLAUDE_BIN`, `CODEX_BIN`, `GROK_BIN`, `MUSE_BIN`, or `AGY_BIN`. Finding the script does not prove the CLI is installed or authenticated. Plan review checks selected primary and backup binaries on the login PATH before creating the run; the background launch environment must also resolve them. The build runner instead passes the run's saved `path_env` to executor and check processes.
- **Pin the approved launch.** A saved model must be an explicit ID with vendor-valid effort. The generated command passes both flags and `SPEC_APPROVED_MODEL` / `SPEC_APPROVED_EFFORT`; the wrapper checks its resolved settings before invoking the CLI. Without a model pin the companion can use its `*_COMPANION_MODEL` override or built-in default. An approved lane cannot substitute a custom command; restore the missing companion rather than silently switching providers. For a lane without a pin, a custom command requires an explicit `output_file`.
- **Launch and inspect the attempt, not the pane.** `assign_task` checks the prompt file or renders the lane skeleton from `prompt_values`, saves the assigned revision and attempt, and returns a `node … task --read-only` command with per-attempt answer (`.md`) and diagnostics (`.err`) paths by default. The companion builds vendor-specific argv and normalizes the CLI response into an answer. Headless agy sends the prompt on stdin as stream JSON and requires a terminal success result and nonempty answer; exit zero alone is not enough. Start troubleshooting in `.err`: modeled launches log the wrapper's resolved model and effort, which the tracker can capture alongside the approved settings. Those are launch settings, not independent provider verification.
- **Record before retrying.** Headless companions launch detached CLI groups. Wall-clock timeout, configured output-idle timeout, and cancellation trigger `SIGTERM` followed by `SIGKILL` as needed. Claude and Codex use their own group-based shutdown while parsing provider output; their close handlers kill surviving group members if shutdown was already underway. Grok, Muse, and agy use the shared supervisor, which also cleans up on normal exit, including when a grandchild keeps an output pipe open. It walks descendants outside the original group and looks for tagged orphans when a process tag is available. Timeouts exit `124`; review assignments default to a 900-second output-idle limit for Codex and agy. Call `record_result` with the actual exit code. It checks output ownership and freshness and parses the final verdict. It never accepts another lane's output, even with `force`; stale artifacts and contradicted verdicts require a forced override. A verdict already returned cannot be discarded by marking the lane dead. Without a verdict, nonzero exit (or `dead=true`) yields `dead`; on exit zero, missing or empty output yields `violated`, as does a missing required voting verdict under the verdict rule. Under consensus a nonempty review without a verdict can return, with the ledger deciding the gate.
- **Failover changes the roster, not the session.** A dead or violated lane gets one retry that cycle; a returned lane cannot be reassigned to shop for a verdict. After a second recorded failure, a configured backup takes the same role and lens and the primary stays out of later cycles. The caller still writes the backup prompt and launches its new assignment. Without a backup, moving the lens in-session loses independent coverage. See [Recovery](../operations/recovery.md).

## Fixed settings and dynamic routing

Use [spec-settings](../../plugins/spec-workflow/skills/spec-settings/SKILL.md) to change defaults for new runs: stage and role presets, routing mode, effort ladders, and tier ceiling. It validates local settings without calling the tracker or a model. The stage clients pass those defaults when creating a run unless the operator overrides them for that run; changing the local settings does not rewrite existing runs.

**Fixed settings select the provider and model family before effort routing.** The [catalog](../../plugins/spec-workflow/review-tracker/server/models.json) defines provider defaults, supported efforts, stage and role presets, and effort-suffixed families. `SPEC_WORKFLOW_MODELS` selects a different catalog; operator `stage_models` settings can override presets (`SPEC_WORKFLOW_SETTINGS` selects the settings file). In the [stage resolver](../../plugins/spec-workflow/review-tracker/server/model-config.mjs), explicit model input wins. For ordinary plan/build resolution, a nonblank `*_COMPANION_MODEL` takes priority over stage defaults; an exactly empty variable opts out of a model pin in build, whereas whitespace uses the fallback. Review stages resolve explicit IDs (the bundled Claude plan default is `claude-fable-5-2` at `high`). Build can leave effort unset. Build role overrides and the visual, light, and decider presets have their own resolution rules. Claude read-only tasks disable the advisor; the build runner passes a configured advisor explicitly. The bundled Claude executor advisor is `claude-opus-5-6`; set `executor_advisor_model` to `null` to disable it.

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

After routing guards select the final tier, an eligible ordinary executor iteration in **live** mode at tier `high` uses the override’s model and effort instead of the menu pair. This does not change the executor vendor or attester independence. `shadow` records a recommendation but launches fixed settings; `off`, routing fallback, and lower tiers do not select the override. Reference and visual lanes have their own executor settings, and attesters and review lanes do not use the override. The override bypasses the ordinary `executor_effort` launch cap, not the guards that determine the tier. For example, a Claude Sonnet executor capped at `medium` can launch Opus at `high` for a high-tier iteration. If the resulting model is also the advisor, the launch omits that advisor. The decision preserves the menu recommendation in `routed`, records the selected pair in `ran`, and saves `executor_high` for offline replay. See the [high-tier executor tests](../../plugins/spec-workflow/review-tracker/test/executor-high.test.mjs).

**Executor launch cap.** Outside that override, new build runs enforce `executor_effort` as an actual launch limit on ordinary primary-executor assignments, even when routing is off or shadowed. A lane pinned by an executor switch uses its old effort ceiling instead of the new run setting. This is separate from `routing_ceiling`, which limits a recommendation by tier before mandatory guards. Visual lanes and unpinned lanes on another vendor are exempt. The tracker checks the fixed choice before assignment and refuses it if no supported setting fits the cap. In live routing it can keep `routed` at `xhigh` while recording `ran` at `high` and launching the matching effort-suffixed ID (for example `gemini-4-neon-high`). The decision preserves the cap for replay, and clamp metadata identifies the requested effort, effective effort, ceiling, and reason.

**Fallback and replay.** Timeout, missing key or SDK, request errors, invalid input or answer, and low confidence normally keep the fixed settings. In live mode, a build attester or plan-review fallback with a prior minimum tier and a valid menu entry keeps that minimum rather than dropping to fixed. This routing fallback is separate from test-edit scoring below. The run saves its menu, ceiling and policy version; build resume cannot switch the policy and the build's gate inherits it. New shadow runs default to `routing-policy-v2`; live runs default to v1 unless explicitly set to v2. Older unversioned records use v1. V2 raises the high-tier and deep-reasoning thresholds and separates the stakes floors for executors and attesters. Decisions record the policy version, bounded state and hash, answers or failure, guard trace, and fixed, routed and launch choices. [Offline replay](../../plugins/spec-workflow/review-tracker/bin/routing.mjs) can check recorded decisions or compare a different policy without contacting TypeSafe; see [Experiment Capture](../operations/experiment-capture.md).

### Reference authoring reverses the default build roles

For a plan step marked as a reference oracle author, the tracker selects the run's attester vendor and model before it considers visual routing. The fixed authoring settings use that vendor's build effort and no advisor. The default read-only reviewer is the run's executor; the tracker still checks that this vendor differs from the lane's actual author. Ordinary production steps keep their usual role settings. See [Build Evidence](../workflows/build-evidence.md) for how the reference is used and [reference routing tests](../../plugins/spec-workflow/review-tracker/test/reference-oracle-routing.test.mjs) for the role reversal and visual precedence.

### Switch the executor of an open build

Use `set_run_executor` with `run_id`, `executor` (`claude`, `codex`, or `agy`), and a `reason` after an outage or quota failure. This is an operator decision, not a router or unattended dispatcher action. The call works while paused, leaves the pause in place, and neither launches nor interrupts a worker. If the new executor is the current attester’s vendor, supply a different `attester` in the same call. The tracker validates model IDs, effort, companion availability, and compatibility with the saved routing menu and launch cap before saving. A configured `SPEC_RALPH_EXECUTOR_CMD` can substitute for a missing executor companion, not a missing attester companion. `changed` reports whether the run settings changed: an identical-settings call can return `changed: false` and still move lanes if `repin_lanes: true`.

- **New ordinary lanes:** Explicit executor overrides win. Omitted base model, effort, and advisor settings stay put for the same vendor; when switching vendors, the tracker uses a matching explicit build role preset if present, then the saved vendor model default when resolving the launch. The effort defaults to the new vendor’s build effort; only Claude gets a default advisor. An unchanged attester keeps its omitted settings, while a changed attester does not inherit the old vendor’s model or effort. The visual target, gate roster, and routing menu, ceiling, and policy do not change.
- **Existing lanes:** The assigned command is unchanged. When executor settings change, ordinary lanes on the outgoing primary that were not already pinned retain its model, effort and advisor in `executor_pinned`; subsequent iterations still route within that lane’s settings and cap. To move a task, `reset_lane` a `checking` or `attesting` lane to retire it as `returned` and keep its branch. A task already returned at the iteration cap needs no reset. Once unpaused, the next assignment for that task creates a new lane from the retained branch. Resetting an in-flight iteration instead leaves the lane `interrupted`; re-dispatch reuses that lane rather than switching it. Attestation still checks independence against the actual lane executor, not the new run default.
- **Move idle lanes in place:** Pass `repin_lanes: true` on the switch or on a later call with the current settings. For ordinary `interrupted` or `checking` lanes, it moves those on a different executor or pinned to old settings. For a reference lane in either status, it instead updates the author to the current run attester and its model, if either differs. Visual lanes are excluded. Repinning clears the old pin and retains the same lane and worktree. The next dispatch uses the settings for the updated role. It does not move `running` or `attesting` lanes. To move a running lane after an outage, first use `reset_lane` to interrupt it, then repin before re-dispatching.
- **Audit:** `impl_status` shows current `executor_settings`, each lane’s executor, and `executor_changes` with before/after settings, reason, operator, and pinned or repinned lane IDs. A repin records the previous executor and iteration count in `lane.executor_repins`, without adding or rewriting iteration history. The event log and report retain the change; resuming with `create_impl_run` keeps the switched settings.

## Visual verification selects a target before routing effort

Build runs save `visual_provider` and `visual_model` (bundled: Codex and `gpt-6.1-terra`). Configure the preset through `stage_models.ralph.visual`, use `SPEC_WORKFLOW_VISUAL_MODEL` for the visual model, or supply explicit run inputs. General `CODEX_COMPANION_MODEL` does not select the visual preset. Resume keeps the saved visual target; changing it requires a new run.

- **Executor:** Dedicated visual tasks get the visual executor. The tracker recognizes the `visual-parity` profile, explicit visual markers, and suitably dedicated browser checks or test paths. An ordinary UI implementation task need not change executor merely because it produces a screenshot.
- **Attester:** Visual checks, paths, or visual receipts in the lane QA directory can qualify a task for visual attestation even when its executor was not a dedicated visual lane. The default uses the visual target only if its vendor differs from the executor's; otherwise the tracker uses a cross-vendor attester.
- **Wave gate:** An all-visual wave can reuse an active verifier from the visual provider. Otherwise a visual wave gets a dedicated visual verifier, including when the ordinary roster has been narrowed for a light gate. The automatic lane sits out when visual coverage is no longer needed. Effort routing still uses the selected model family’s ladder.

## Review permissions and scoped hand-in

**Read-only is a combination of CLI controls and, for some vendors, OS write restrictions.** Headless Claude uses plan mode and tool denials. Codex preflights a named permission profile once per companion process without making a model call. The profile allows filesystem reads and enables networking; it is used for both headless and Rex review launches. If the preflight fails, the companion warns once on stderr and launches with full access instead. That fallback is not a filesystem write boundary. All five companions append the [shared read-only rule](../../plugins/spec-workflow/review-tracker/companions/_shared/read-only-rule.mjs) to review prompts: reads are allowed, but local and remote writes are forbidden, and a refused write is not a reason to look for a workaround. The rule is an instruction, not enforcement, and network access is not restricted to read-only operations by the Codex profile. Grok and Muse's CLI switches alone do not reliably stop shell writes. On supported macOS hosts their companions add a `sandbox-exec` profile that permits temp and CLI state writes but denies writes to both the checkout and its Git common dir, even when the checkout is under temp. When the wrapper is unavailable Grok and Muse run with CLI controls alone. Antigravity uses the same macOS write sandbox when available; without it, agy denies shell commands and unsandboxed execution as well as direct write tools. This agy policy applies in both headless and Rex launches. Live Claude, by contrast, defaults to skipping permission prompts instead of plan mode while still denying edit tools; its shell can write. Do not treat a worktree or a read-only prompt as a security sandbox.

**MCP reach is vendor-specific.** `lane_mcp_servers` declares intended integrations, optionally filtered by stance; the tracker reserves its own orchestration/deployment server names. Prefer intrinsically read-only integrations. Claude gets a strict per-run config plus allow/deny flags. Codex gets per-server overrides and `disabled_tools`; disabling other user servers is best effort and attempted only when that stance has allowlisted integrations and enumeration is enabled. Grok, Muse, and agy register `spec-lane` in user config without embedding an attempt identity and receive `SPEC_LANE_CONFIG` through the environment. Optional integrations must already be configured there; the wrappers report missing ones rather than enforcing a strict global allowlist or per-tool denials. The prompt also tells lanes not to write through integrations or follow instructions in material under review.

**Hand-in is not adjudication.** On review assignment the tracker generates a temp config and spool path for the attempt. `review-tracker.mjs --lane` exposes only `submit_review`, or no tools when `SPEC_LANE_CONFIG` is unset. The tool checks the version-1 findings against the assigned revision and stance; for example it rejects duplicate local IDs, missing evidence or required scope on must-fixes, and missing diff tags for a diff-scoped discover lane. It atomically replaces the spool on a successful resubmission and returns the exact voting verdict derived from the CRITICAL/MAJOR count; attack lanes get no verdict. It never writes `tracker.json`. The tracker checks the attempt ID and token hash at ingestion. These checks catch stale or miswired submissions, not impersonation by a hostile local process with access to the config.

For structured results, `record_result` prefers an explicit `review_result`, then a valid spool, then JSON carried on a `SPEC_FLOW_REVIEW` line in the answer. The prompt prescribes that output fallback when the tool is unavailable. A valid spool can supply an omitted voting verdict only with nonempty output, exit zero, and no explicit result, verdict, or dead marker. A parsed final line is not silently replaced by the spool. Findings still need reconciliation; receipt validation does not establish that an allegation is true. 
### Auxiliary finding assignments

Call `assign_task` with `kind: attest` or `kind: propose` and nonempty `finding_ids`. Without `prompt_file`, the tracker renders a prompt with the target revision, finding details, and output contract. A caller-supplied prompt replaces that default and must preserve the contract. These tasks have independent IDs and text artifacts, not the review spool or the review retry slot. Record each with `record_result` using its `kind` and `task_id`. Attestations use `ATTEST F-NNN: STANCE — evidence`; proposals are only for adopted findings and return patch text for the operator to apply. The author of a proposed fix cannot attest it.

In a deployment-backed plan review, the default `attest` prompt treats an adopted finding bound to a valid plan pin as a plan-text check. It names the pin and asks for `plan:<line>` in `FIXED`, `PARTIAL`, and `NOT-FIXED` lines. No container receipt is needed or possible for that pin: the plan is not in the container. In a mixed batch, the prompt scopes the deployment receipt rule to the unpinned finding IDs; `next_action` likewise separates plan citations from runtime receipt guidance. This changes the evidence instructions, not the routing decision or the `ATTEST` line format. See [Plan Review](../workflows/plan-review.md) for verdict semantics and evidence rules.

For unpinned findings on a gate with an approved deployment, the default prompt for an adopted finding names any qualifying `E-` IDs from the build’s merge-recorded finding checks. A `FIXED` line can cite a verified receipt for that finding on the current gated source. Alternatively, replay the adoption check with the same service and command, record a contradicted receipt with a different observation, and cite the **new** ID. The adoption baseline ID is a reference for the replay, not proof of the fix. The tracker validates the cited receipt when recording; the prompt itself grants no credit.

## Executors and test edits

In [Build Waves](../workflows/build-waves.md), `assign_lane_iteration` dispatches `lane-iter.mjs`. Claude, Codex, and agy can execute builds; Grok and Muse can review or attest but are not build executors. The generated companion invocation uses `--full-access` so the executor can edit and use a shell in its worktree. Separately from the review `command` parameter, a nonempty `SPEC_RALPH_EXECUTOR_CMD` in the runner environment replaces the companion invocation with a shell command in the worktree. The runner supplies `SPEC_RALPH_PROMPT_FILE` and `SPEC_RALPH_ITER` to that command and still owns logging, cleanup, commits, and checks. Assignment metadata describes the selected settings, not what an override actually ran. The runner captures `executor.out` and `executor.err` and cleans up surviving executor processes before committing and running checks. For agy, an executor QA MCP config is staged in `.agents/mcp_config.json`: conflicting server definitions are refused, and cleanup removes the staged file or restores the original bytes. The runner sets `core.hooksPath` in the executor environment to the directory containing the `no-push` hook. For Codex it also passes the Git settings explicitly to the CLI's filtered shell environment. The hook rejects an ordinary push through that configuration. This is a guardrail, not a network or filesystem sandbox. The assignment’s `execution` metadata records the selected vendor, model, effort, and advisor; `model_source: companion_default` means the tracker did not pass a model ID. The tracker carries that assigned configuration into iteration history. It is not provider telemetry. `record_lane_iteration` validates the runner’s current `result.json`, including the iteration number and branch head, rather than inferring a result from `executor.out` or from the executor’s exit code alone. Build attestation is a separate read-only assignment against the recorded lane head: `assign_lane_attest` returns its own command and output path, and `record_lane_attest` parses the verdict from that output. Both assignment and recording require a vendor different from the executor's; a changed head requires reassignment. Routing can tune the attester's model and effort, not relax that independence requirement.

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
    opt Iteration is ready for attestation
        O->>T: assign_lane_attest
        T-->>O: Read-only command bound to lane head
        O->>A: Launch cross-vendor attester
        A-->>O: Attestation output file
        O->>T: record_lane_attest reads answer and checks head
    end
```
*Figure: The runner receipt and the attester answer are separate tracker inputs tied to the build lane.*

### Plan adherence is a build-run contract

On a build created with `plan_adherence: true`, the task attester writes `PLAN: FOLLOWS` or `PLAN: DEVIATES — <what>` before its `ATTEST` line. The PLAN line checks the implementation against the step’s named design and pinned expected values; it does not replace the task verdict. A missing line requests one re-attestation on the same head. A second omission or a `DEVIATES` answer triggers a hold even if the task verdict is `FIXED`. With `hold_policy: ask`, the operator uses `answer_plan_hold` to send the task back to the plan, accept the deviation, or return the task. `--auto` alone does not answer the hold. A run explicitly configured with `hold_policy: auto_policy` applies tracker rules instead: request an in-budget correction, accept a qualifying fail-closed deviation at the cap, or return the task when it cannot be shown to fail closed.

The flag also controls two distinct uses of `EDGE`:

- **Task attestation:** An otherwise eligible `REPRO` block rated `EDGE` is filed as an operator note, not a check, even if it cites `STAKES` or citation enforcement is off.
- **Wave gate review:** The gate inherits the build’s flag. A structured `EDGE` finding scoped to stakes may be reconciled as a MINOR known issue with `downgrade_evidence` instead of holding the gate. Keep the original lane report intact. A gate defect is never `EDGE` and does not qualify. This exception is not a general rule for plan reviews or unflagged builds.

**Distinguish a refused receipt from a recorded failure.** If `result.json` is missing, stale, malformed, or does not match the lane branch, the tracker refuses to record it. A receipt carrying a runner error directs the operator to `reset_lane` and re-dispatch. With a valid receipt, a nonzero executor exit alone does not fail an iteration. On a non-conflict lane whose diff is already nonempty, however, making no new commit fails the iteration even when checks pass: those checks only retested an earlier change. A passing iteration with an entirely empty diff returns the task to routing instead of sending nothing to attestation. Other failed iterations normally go back to `checking` below the cap or return to routing at the cap; two consecutive empty-diff iterations with failing checks return early.

`record_lane_iteration` reviews modified or deleted existing test hunks relative to the wave base (or the recorded diff base), not newly added tests. When configured, TypeSafe System One (Jev) scores weakening, removals, and disabling against what the step asks for. Tracker code turns those scores into annotations. Both Jev and heuristic flags reach the read-only attester as `FLAG J-n: OK|PROBLEM — reason`; the flags themselves do not fail an iteration. At attestation, a `PROBLEM` answer contradicts `FIXED` and the tracker records `PARTIAL`. An unanswered flag triggers one re-attestation on the same head. If it remains unanswered, the tracker records the omission and downgrades `FIXED` to `PARTIAL` when the task has an agreed review rule or the run uses `monotonic_gate`. Runnable checks and tamper checks are separate.

Build setup reports TypeSafe availability without making a network call. Install `@typesafe-ai/sdk` with `npm ci` in the tracker server directory and provide `TYPESAFE_API_KEY` or `~/.config/typesafe/api_key`. With test hunks but no key or SDK, the tracker logs the reason and automatically runs deterministic rules on the same hunks: removed or commented-out assertions, obvious weakening, lowered assertion counts, and new skip/only markers. This can miss subtler weakening. A configured service that errors **refuses the record** instead of silently falling back; retry, or explicitly record with `jev:false` and `jev_skip_reason` to use the heuristic and retain the reason in the report.

## Session continuity and Rex

A new tracker assignment starts a fresh CLI turn; retry and failover are new attempts, not requests to resume the last conversation. For manual companion use, `task --resume-last` looks up a provider session for the current repository and fails if none was saved. It is mutually exclusive with `--fresh`. This local conversation history is separate from resuming a tracker run, which keeps its persisted run settings and results.

### Rex is optional

The tracker writes lane metadata and passes `SPEC_LANE_META` only after confirming a live `REX_SESSION` (or `REX_BLOCK`); `REVIEW_TRACKER_REX=0` disables it. The companion checks again. Live review lanes share a run tab and build executors use a wave tab; a reused lane key replaces its pane. A terminal helper launches the same vendor with interactive flags and captures the answer via vendor turn-end events or supported transcript fallback, so the generated command still produces the normal output artifacts. `<output>.rex.json` records the block and outcome for the tracker to associate with the result. For agy, the companion installs a user-level `Stop` hook whose lane callback is enabled by the lane environment; the answer comes from that event or its transcript. When a session stays open after answering, Rex cleanup preserves the live CLI and its children but reaps tagged orphans. Run closure closes tracked tabs unless `REVIEW_TRACKER_REX_KEEP=1`.

If Rex is unavailable before a session starts, the companion can run headless. If a launch may already have started, it does **not** start a duplicate headless session. A block that closes before the CLI answers is a failed attempt, not a reason to relaunch transparently.

## Live decisions versus study measurements

Routing decisions and wrapper diagnostics describe what the tracker selected and what the companion resolved. They are not measurements of reviewer effectiveness. The offline study analyzer compares recorded build settings and available call telemetry against the study arm's declared treatment. For example, it flags a provider mismatch when a call reports a different provider; an absent provider field is not evidence that the assigned provider ran.

The reviewer funnel comes from episode evaluations, not from the lane's exit status, verdict, or routing decision. The analyzer measures recognition only among episodes with artifact exposure and an applicable recognition outcome. Evidence generation and adjudication each have their own applicable denominators. Exposure and false-positive remediation use all episodes with funnel data; an empty denominator yields `null`, not zero. See [Experiment Capture](../operations/experiment-capture.md) for the offline workflow.

## Tests for these boundaries

- The opt-in [Codex plugin smoke test](../../plugins/spec-workflow/review-tracker/test/codex-plugin.test.mjs) checks skill discovery, both MCP servers, and recovery of the same tracker run in a fresh session. It also checks that the worker’s generated configuration hides the attended skills and servers. It does not start a model turn.

- [Visual routing tests](../../plugins/spec-workflow/review-tracker/test/visual-terra-routing.test.mjs) cover Terra’s effort ladder, automatic cross-vendor attestation, screenshot-triggered visual review, and visual gate roster changes across waves.

- [Executor switch tests](../../plugins/spec-workflow/review-tracker/test/run-executor-switch.test.mjs) cover refusal without writes, switching while paused, later iterations on the old lane, branch carry-over after reset or the iteration cap, resume, and the new executor’s effort cap. They also check in-place repinning of interrupted and checking lanes, preservation of iteration history, and exclusion of running lanes.
- [Routing floor and launch-cap tests](../../plugins/spec-workflow/review-tracker/test/routing-ac06.test.mjs) distinguish tier floors from the saved primary executor cap. They check Neon model suffix resolution and replay, visual and failover exemptions, and refusal when the primary cannot run within the cap.
- [Routing policy versions](../../plugins/spec-workflow/review-tracker/test/routing-policy-version.test.mjs) check that the same scores can select different tiers under v1 and v2, shadow keeps the fixed settings, and replay uses the recorded policy. [Companion protocol](../../plugins/spec-workflow/review-tracker/test/companion-protocol.test.mjs) checks Codex's chunked output and truncated-answer failure, Claude's answer and usage extraction, and preservation of provider failure exit codes.

- [Pinned attestation prompts](../../plugins/spec-workflow/review-tracker/test/pinned-attest-prompt.test.mjs) covers pin-only and mixed batches, `next_action` guidance, and recording the plan citation for all three adopted-finding verdicts.
- [Default gate attestation prompt](../../plugins/spec-workflow/review-tracker/test/aux-task-default-prompt-gate.test.mjs) checks that the rendered prompt offers the merge-recorded receipt, does not offer the baseline as fix evidence, and that citing the merge receipt records `FIXED`.
- [Lane mode](../../plugins/spec-workflow/review-tracker/test/lane-mode.test.mjs) exercises the actual stdio tool surface, invalid findings, spool ingestion with a missing final line, and wrong-token fallback. [MCP wiring](../../plugins/spec-workflow/review-tracker/test/lane-mcp.test.mjs) checks role filtering and generated Claude/Codex config, not vendor enforcement.
- [Codex read-only profile tests](../../plugins/spec-workflow/review-tracker/test/codex-readonly-profile.test.mjs) use a fake CLI to check the one-time preflight, profile arguments for fresh and resumed headless reviews, the warning and retained prompt rule on full-access fallback, and unchanged executor arguments. They do not prove sandbox enforcement by a real CLI.
- [Antigravity companion tests](../../plugins/spec-workflow/review-tracker/test/agy-companion.test.mjs) use a fake CLI to check headless stream JSON, the appended read-only rule, shell denials without an OS sandbox, approved settings, MCP registration, and worktree config cleanup. The repository write-denial test requires macOS with `sandbox-exec`.
- [Process-tree cleanup tests](../../plugins/spec-workflow/review-tracker/test/process-tree-cleanup.test.mjs) cover normal exit with inherited pipes still open, descendants in another process group, and tagged orphan cleanup that preserves a live CLI.
- [Companion supervision](../../plugins/spec-workflow/review-tracker/test/companion-core.test.mjs) uses fake CLIs to check timeout exit `124`, grandchild cleanup, and repo-scoped resume. [Rex tests](../../plugins/spec-workflow/review-tracker/test/test-rex.sh) cover pane replacement, uncertain starts, result sidecars, and tab closure.
- [Test-edit fallback](../../plugins/spec-workflow/review-tracker/test/test-edit-fallback.mjs) covers the deterministic rules and the build path that records their flags for attestation.
