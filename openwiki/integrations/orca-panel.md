---
type: integration
title: Orca Panel Integration
description: How Orca projects the focused workspace’s workflow artifacts into a live board, status item, and notifications, and how Go hands control back to Claude Code through spec-flow.
tags: [orca, claude-code, workflow-state, integrations]
verified:
  - by: openwiki/0.11.0
    at: 2027-01-02T08:11:11.057Z
sources:
  - id: openwiki-source-f200388190fe6e2eadc65f34
    resource: repo://orca-plugin/lib/read-state.mjs
  - id: openwiki-source-787924a401ef215a20393ec8
    resource: repo://orca-plugin/lib/stage.mjs
  - id: openwiki-source-0e0a6144981eddcbe5a7f6bf
    resource: repo://orca-plugin/lib/worker-logic.mjs
  - id: openwiki-source-3e4edd106fa6a8bf23b2624b
    resource: repo://orca-plugin/main.mjs
  - id: openwiki-source-a9b63c87ee5e27be1f789e0b
    resource: repo://orca-plugin/orca-plugin.json
  - id: openwiki-source-d41a3949208265c1a92dcafc
    resource: repo://orca-plugin/panel/panel.js
  - id: openwiki-source-385e8348f9dc91e4d21d43b4
    resource: repo://orca-plugin/README.md
  - id: openwiki-source-6912e61a0496e3a23edeb34d
    resource: repo://orca-plugin/test/read-state.test.mjs
  - id: openwiki-source-f8f7485c982d16fb1dbda63a
    resource: repo://orca-plugin/test/worker.test.mjs
  - id: openwiki-source-85272c0d19b17d10c89f17c1
    resource: repo://plugins/spec-workflow/.mcp.json
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-0c4efbe2ba806ad39800e339
    resource: repo://plugins/spec-workflow/review-tracker/server/workspace.mjs
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
generated: { by: "openwiki/0.11.0", at: "2027-01-02T08:11:11.057Z" }
---

# Orca Panel Integration

Orca’s **Spec pipeline** sidebar is a read-only view of workflow state, not a second workflow engine. The separately installed Orca plugin reads local Markdown and JSON files. It does not write workflow artifacts, call the `review-tracker` MCP server, compute gates, or approve stages. The Claude Code plugin still supplies the skills and MCP server; the tracker owns run state and records gate results, and Claude Code applies the workflow’s human or automatic checkpoint rules. See [Tracker Runtime](../architecture/tracker-runtime.md) and [Spec Lifecycle](../workflows/spec-lifecycle.md).

Orca is separate from **OrbStack** and **Rex**. The Claude Code plugin registers [OrbStack MCP](../../plugins/spec-workflow/.mcp.json). The [build skill’s local deployment evidence rules](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md#local-deployment-evidence) describe how the workflow uses deployment tools, also exposed by the bundled OrbStack MCP, and which receipts the tracker requires for completion. The Orca panel neither starts deployments nor validates receipts. Rex is an optional terminal context: when `REX_BLOCK` is set, `spec-flow` keeps the Rex session and workflow windows named for the operator. That naming is done in Claude Code, not by the Orca worker.

## From focused workspace to board

The [worker](../../orca-plugin/main.mjs) resolves `workspace.readContext` against `workspace.list` to get a workspace ID and worktree path. It prefers the local entries when there are any, matching display name and branch first, then a unique name, then a unique branch. Activation and `workspace.changed` resolve focus and establish a new baseline. Panel requests wait for initial focus and retry resolution if there is no path. If focus is absent or unresolved, the board shows a reason rather than reading an arbitrary directory.

The [artifact reader](../../orca-plugin/lib/read-state.mjs) starts at the resolved worktree path and walks up to the nearest `.spec-workspace.json`; without one, the worktree is the project root. The board lists the workspace’s specs and the focused repo’s own specs, without duplicating the root if they coincide. It does **not** scan every member repo or create the workspace marker. If multi-repo work needs a workspace, `spec-flow` asks the operator before writing `.spec-workspace.json`; the tracker, not Orca, writes the workspace run index. Rows are keyed by scope plus slug, so workspace and repo rows can share a name. See [Multi-Repo Builds](../workflows/multi-repo-builds.md) for the workspace layout and repo claims.

| Input | What Orca reads |
|---|---|
| Stage files and known issues | In each scope’s `.claude/specs/`, Markdown filenames enumerate slugs after stripping `.trace`, `.plan`, or `.known-issues` suffixes. The trace, spec, and plan use line 2 (`> Status: ...`); known-issue entries come from `<slug>.known-issues.md`. |
| Plan review | Workspace: `.spec-ralph/reviews/<slug>/review-run/tracker.json` first, then the legacy root `review-run/tracker.json`. Repo: `review-run/tracker.json`. The reader skips implementation trackers and requires the `<slug>-plan` name or a matching plan artifact path. |
| Build | Repo: `.spec-ralph/tracker.json` only if it is an implementation tracker for that slug. Workspace: `.spec-ralph/state.json` locates the tracker for the newest matching build by `created_at`; the tracker, not the index row, supplies run status and outcome. The board carries repo claims from the index, but does not use them to authorize Go. |

Missing or unreadable files and invalid JSON are treated as absent. In particular, Orca does not infer a workspace build’s status from the index if its selected tracker cannot be read, nor does it search older builds in that case. Unexpected board-read failures surface as a message in place of the board.

## What the panel projects

The board draws five **artifact indicators**: **Trace, Spec, Plan, Review, Build**. These are not five skill stages. A trace file marks Trace done; a spec or plan marks its indicator done only if its status starts with `APPROVED by user`. An open review or build is active even if its recorded gate is `HELD`. A non-open review with a last gate of `HELD` is shown as held; a non-open build is done only with outcome `complete`, and otherwise held. Cards show residue such as an approval override, `PARTIAL` or `NOT-FIXED` findings, and still-open known issues.

The projected label and next-command preview are separate from those indicators. A `hit` known issue takes priority and suggests `spec-deep-dive`; a trace without a spec suggests resuming the deep dive; an unapproved spec suggests resuming `spec-interview`. For approved specs, the panel can suggest planning or resuming an open review, or building or resuming an open build, based on plan approval and tracker status. A `fixing in` issue adds a note rather than following the fix spec’s row. `## Repos` in a plan drives the multi-repo badge and, in workspace scope, the `--workspace` build preview. None of these hints is a preflight result.

The [canonical `spec-flow` stage table](../../plugins/spec-workflow/skills/spec-flow/SKILL.md) governs routing in Claude Code. It treats plan creation and review as one stage (`spec-ralplan`) and follows a `fixing in` entry to the fix spec. The panel does not project every step the skill can offer: for example, it neither checks for an approved environment recipe nor offers setup. If any repo in the plan lacks an approved `<repo>/.spec-ralph/environment.json`, `spec-flow` offers **Create the recipe** or **Stop** at the stage-3 checkpoint. On the operator’s choice to create it, `spec-flow` invokes `spec-environment`. With auto mode on, `spec-flow` can select **Create the recipe** itself only if the missing or unapproved recipe is the sole blocker. The approved recipe is the prerequisite; setting it up is neither a numbered stage nor a panel action.

Select a slug to open details. The panel requests `run.get` for the row’s scope and selected tab. Review detail shows lanes, findings grouped by severity (excluding merged findings), last attestation stances, and the last stored gate with reasons and warnings. Build detail shows waves newest first, with their lanes, merge-check results, and recorded gates. The build card uses the **last wave’s** gate, so a new wave can show no gate while older waves still have one in detail. Known issues shows the trigger, production signal, and status from the Markdown table.

## Refresh, status, and notifications

```mermaid
sequenceDiagram
    participant Host as Orca host
    participant Worker as Orca worker
    participant Disk as Workflow artifacts
    participant Panel as Spec pipeline panel
    participant Claude as Claude Code
    Worker->>Host: Resolve focused workspace context and path
    Panel->>Worker: board.get on open or Refresh
    Worker->>Disk: Read focused scopes
    Worker-->>Panel: Return board or reason
    Note over Worker,Disk: Debounced directory watch and periodic poll trigger signature checks
    opt Signature changed
        Worker->>Disk: Reread the focused board
        Worker-->>Panel: board.changed
        Worker->>Host: Update supported status item and send qualifying notices
    end
    Panel->>Worker: action.run on Go or paid confirmation
    Worker->>Disk: Reread board and validate the row
    Worker->>Host: List agents
    opt Idle Claude is available
        Worker->>Host: terminal.sendText with spec-flow
        Host-->>Worker: Report whether send was accepted
    end
    alt Send accepted
        Host->>Claude: Submit command in existing terminal
    else No idle Claude or send refused
        Worker->>Host: agent.launch with spec-flow prompt
        Host->>Claude: Start Claude in focused workspace
    end
    Claude->>Claude: Re-derive stage and run preflight
    Note over Claude: Brief the operator and omit stage Go when blocked
    Note over Claude: Stage authorization comes from spec-flow, not panel confirmation
    Note over Claude: Saved auto can select Go for eligible stages but cannot clear blockers
    Note over Claude: Unattended execution is a separate build choice
```
*The worker turns file changes into UI updates; Go hands off to Claude Code without approving a stage.*

The worker watches existing state directories and tracker parents, because tracker writers replace JSON by rename. Watch events are debounced for 250 ms. A two-second poll covers missing watches or missed events by comparing a signature of paths, modification times, and sizes. A focus change rebuilds the watch set; a change in signature entry count triggers another rebuild. Deactivation clears the poll, debounce timer, and watchers. The panel’s **Refresh** requests a fresh `board.get` without changing the notification baseline; the separate `specWorkflow.refresh` command re-resolves focus and resets it.

On a refresh tick, the worker posts `board.changed` and updates the status item if supported by the host. The item shows the first open build (wave and gate if present), otherwise the first open review (cycle and gate if present), otherwise a spec count with the number of Go-enabled rows. Notifications compare successive boards for the same root and existing scope/slug rows. They report a review gate-count increase without a run switch, a changed build gate timestamp, an open build closing, or a qualifying label change (ready to plan or build, review ended without approval, or an issue fired) when there was no gate or close notice for that row. Refocusing does not replay existing state. At most three notices are sent per refresh tick; this is a change summary, not a durable event log.

## What Go actually sends

The card previews a stage command, but Go sends **`/spec-workflow:spec-flow <spec path>`**, or **`/spec-workflow:spec-flow <slug>`** if the spec file does not exist. The path distinguishes repo and workspace specs with the same slug. The panel requires a second press within six seconds for paid planning, review, and build actions. The worker rereads the focused board on `action.run` and rejects a missing row, a row with no action, or a paid row without `confirmed: true`.

The worker asks Orca for agents and selects the most recently entered `waiting` or `done` Claude agent with a terminal from the returned list. It submits the command with `terminal.sendText` and Enter. If no agent qualifies or the host returns `accepted: false`, it uses `agent.launch` with the focused workspace ID and the command as the Claude prompt. A thrown host error is shown in the panel rather than treated as a refusal. Success here means the command was sent or an agent was launched—not that a review, build, or approval occurred. The panel’s paid confirmation authorizes only the handoff.

Inside Claude Code, `spec-flow` reads the artifacts again, resolves scope, checks blockers such as a repo claimed by another open build, and briefs the operator on the exact next command, inherited residue, cost, and preconditions. Normally it asks with `AskUserQuestion`: **Go** is omitted when there are blockers, and a go-ahead applies only to the stage and arguments in that brief. If the brief changes, the skill must ask again before launching with the changed settings. A **Ready to build** card or an **OPEN** gate in Orca is not that authorization. For an open plan review, the skill briefs the current cycle, lanes, next action, gate, and late findings, then offers **Continue** or **Close and restart**. Continuing uses the saved run settings and `--resume <run_id>`; closing requires the operator’s explicit approval, and restarting carries forward the previous review ledger.

Before the first checkpoint brief, `spec-flow` asks about optional flags and features once per invocation, including on resume. It offers only choices relevant to the stages ahead, marks command-line and saved choices as already on, and lets the operator turn them off. Those choices carry across the invocation; settings fixed by an open run, such as its lane roster, are shown rather than offered again. In auto mode, `spec-flow` skips the options question and prints the flags it resolved from the command line, saved settings, and defaults. This options step belongs to Claude Code, not the Orca panel.

The panel does not send an auto flag or expose an auto control. `spec-flow` resolves auto mode once from invocation flags or saved settings (default off), so a panel handoff can inherit saved auto mode. The skill forwards the resolved `--auto` or `--no-auto` to planning, environment setup (including verification-map follow-ups), and build invocations, including resumes. This keeps an explicit `--no-auto` from being overridden by a saved auto setting in a child skill. After spec approval, auto mode still prints the brief but can select **Go** for unblocked planning or building; it cannot auto-Go past held-gate residue that triggers **Patch plan first**. It also does not supply operator-only decisions such as reasons a claim cannot be proven locally, verification preflight bypass reasons, or approval of a held contract change. Deep dive, interview, and optional Guard remain interactive. The panel also sends no `--unattended` flag. For a new build, the manual stage-3 checkpoint asks about unattended execution alongside Go, with **No** recommended. Auto mode defaults that choice to **No** unless `--unattended` was explicitly passed to the skill. A resumed build uses its saved setting unless the operator requests a change.

For planning and building, including light runs, the [`spec-flow` checkpoint](../../plugins/spec-workflow/skills/spec-flow/SKILL.md#3-checkpoint) checks `list_runs` before the brief. The running tracker must report `server_version` of at least `1.53.0` and advertise `effort_only_routing`, `visual_verification_routing`, `auto_mode_audit`, `acceptance_contracts`, `evidence_ledger`, `ship_decision`, and `effect_surface`. The `effect_surface` check prevents a stale tracker from treating a plan step’s `Effects:` line as plain text; it does not add an Orca indicator. A missing or older version or any missing required capability blocks both manual and automatic stage Go, even if Orca offered the handoff. If the operator picked `--mutation off` for the build, the tracker must also advertise `mutation`. See [Recovery](../operations/recovery.md).

On build resume, a `resumed: true` response from `create_impl_run` means the run keeps its creation-time gate rules. `spec-ralph` reconstructs progress from `impl_status` and leaves the run alone if a dispatcher is already driving it. The panel’s **Build in progress** preview does not make that determination.

For a new build, the handoff leads to a separate set of checks in [`spec-ralph`](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md#local-deployment-evidence). Before creating the run, the build skill preflights the approved environment recipe and requires each claim that needs local proof to have an automatic check, a manual procedure, or an operator-given reason it cannot be shown locally. For Vitest checks, including through Encore, it uses structured definitions and stops before `create_impl_run` if the tracker does not advertise `strict_structured_checks`. Those checks require every named file to report at least one passing test and no failed, skipped, todo, or pending tests; a named pin also needs a passing test whose title names the pin. To close as `complete`, the tracker requires the latest receipt for each checked claim on the merged revision to be verified. Orca projects the recorded build state; its Go button does not run preflight or prove that any of these checks passed.

## After the build closes

When the panel projects a finished build, it shows `Build finished: <outcome>` with no next command or Go. An earlier routing rule, such as a `hit` known issue, can still take priority. The build details and close notification are not the workflow’s final brief. For a contracted spec, that brief separates tracker-run checks, reviewer judgment, operator-accepted clauses (with the tasks and the operator’s own words), and bounded-model evidence. It also names unverified assumptions and the obligations they affect, what is outside verification scope, and what was not established. The board’s recorded gate and outcome are not a substitute for that evidence breakdown.

In Claude Code, `spec-flow` rechecks that the build’s repo claims are gone and reports the outcome, integration branch and recent log for each affected repo, report path, QA receipts, and remaining issues such as plan defects or waived acceptance checks. It includes review streaks and time waiting when the report has them. For a multi-repo build, it explains that the branches belong together and should be merged in dependency order. Merging, pushing, and opening a PR are the operator’s steps. The final brief also includes a **Self-test** list for the plan’s `## Receipts` and affected real-app flows: where to run each check, what access it needs, and its result and evidence. The brief says to keep the PR in draft until every receipt has passed or is explicitly accounted for as not runnable, with a reason. A finished card is not a PR-readiness signal.

For runs recorded with `ship_decision: true`, [`spec-flow`](../../plugins/spec-workflow/skills/spec-flow/SKILL.md#L275-L286) asks the owner questions and records any required pull-request decision before the final brief, even in auto mode. It asks whether marked known issues should ship and asks about a pull request when the build did not converge or has a marked issue. A recorded decision may allow a pull request for a non-converged build, but only a `complete` build can be called PR-ready. Orca’s finished card does not report that decision.

For a complete build that changed a user-facing flow, the final brief also names which credited verification-map features QA ran, includes their execution records, and identifies uncovered flows. Claude Code can offer `spec-environment --verification` to add coverage or `--verification --maintain` after `procedure_drift`. These are separate operator-approved follow-ups, not Orca actions or shipping requirements.

After a build closes `complete`, the skill lists open known issues as deferred edge cases and offers optional stage 4 (`spec-guard`) for issues the operator chooses. Guard has its own Go checkpoint and is not a condition of shipping. Orca has no Guard indicator, does not project progress from guard artifacts, and offers no Guard action.

## Install and verify

Use Orca **1.4.248 or later** and install the Claude Code `spec-workflow` plugin separately. From the repository root, load the Orca UI as a development folder:

```sh
orca plugin validate orca-plugin
orca plugin dev watch orca-plugin   # prints the access it asks for and the --approve fingerprint
orca plugin open local.spec-workflow --panel pipeline
```

The [manifest](../../orca-plugin/orca-plugin.json) declares a trusted worker with host capabilities including workspace and agent reads, terminal send, agent launch, and notifications. The browser panel renders the worker’s payloads; the worker is where filesystem reads and host calls happen. When changing an artifact format or lifecycle rule, check the reader and stage projection separately from the Claude skill: the panel preview and notification rules do not update merely because the skill changes.

Run `node --test orca-plugin/test` for the focused suite. Temp-directory fixtures check workspace and repo discovery, tracker selection, recorded gates and residue, and finished-build behavior. Mock Orca tests check focus-to-status, paid confirmation, terminal reuse versus launch, and board push plus notification after a tracker update. These tests exercise the projection and handoff, not a live Claude stage. See [Test Suite](../testing/test-suite.md).
