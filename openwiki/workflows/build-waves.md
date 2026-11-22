---
type: workflow
title: Implementation Waves and Verification
description: How approved plans become dependency-routed worktree lanes, verified integration waves, review gates, and locally closed builds, including workspace safeguards and refusal conditions.
tags: [implementation, waves, verification, worktrees, review-gates]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-22T22:33:40.547Z
sources:
  - id: openwiki-source-0e11e55bb7db61651accf866
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-delta.mjs
  - id: openwiki-source-42f793cd665ef55d39602bce
    resource: repo://plugins/spec-workflow/review-tracker/bin/lane-iter.mjs
  - id: openwiki-source-493013bb844a0353f5b9c092
    resource: repo://plugins/spec-workflow/review-tracker/bin/wave-merge.mjs
  - id: openwiki-source-02f8dcdd9f8f39ae4a2ff2a8
    resource: repo://plugins/spec-workflow/review-tracker/server/gate-model.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-34ac943a7aba6fc3b02d4ed6
    resource: repo://plugins/spec-workflow/review-tracker/server/jev-integrity.mjs
  - id: openwiki-source-939c9b54d2b6526967de4edd
    resource: repo://plugins/spec-workflow/review-tracker/server/orchestration.mjs
  - id: openwiki-source-0c4efbe2ba806ad39800e339
    resource: repo://plugins/spec-workflow/review-tracker/server/workspace.mjs
  - id: openwiki-source-5077f548f21a4d8bd1c191a8
    resource: repo://plugins/spec-workflow/review-tracker/test/impl-invariants.mjs
  - id: openwiki-source-6dcb3e57dcf1d4ae71d3e012
    resource: repo://plugins/spec-workflow/review-tracker/test/repro-handoff.mjs
  - id: openwiki-source-f1b9a9d1363c4b5948612c1b
    resource: repo://plugins/spec-workflow/review-tracker/test/test-edit-fallback.mjs
  - id: openwiki-source-341c7bfdec72563f8474c96d
    resource: repo://plugins/spec-workflow/review-tracker/test/test-workspace.sh
  - id: openwiki-source-aa718eb330cd73cbfdc7afa5
    resource: repo://plugins/spec-workflow/review-tracker/test/vacuous-checks.mjs
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-22T22:33:40.547Z" }
---

# Implementation Waves and Verification

An approved plan is converted into tracked tasks, not executed as a single model prompt. The build tracker in `server/impl.mjs` owns the durable state and enforces transitions; `spec-ralph` is the operator-facing orchestration procedure. The runner commands returned by assignments must be launched and their results recorded. Routing and merge/check execution are deterministic; executors, attesters, and gate reviewers are separate paid calls. The output is local integration branches and a report, not a push or pull request.

```mermaid
flowchart TD
    Plan["Approved plan and clean repos"] --> Create["Create or resume run"]
    Create --> Route["Route ready tasks"]
    Route --> Lanes["Worktree iterations and checks"]
    Lanes --> Attest["Independent attestation"]
    Attest -->|"defects or cap"| Lanes
    Attest -->|"fixed or returned"| Merge["Merge and verify wave"]
    Route -->|"merge only"| Merge
    Merge --> Gate["Review merged snapshot"]
    Gate -->|"repair tasks remain"| Route
    Gate -->|"verified and open"| Close["Close complete"]
```

*Lifecycle: returned work can be routed in a later wave; merge conflicts, failed verification, and gate findings can create repair work rather than directly closing the run.*

## Create and route

`create_impl_run` in `server/impl.mjs` checks approval, clean tracked files, plan validity, workspace ownership and settings before creating a run. `parsePlan` requires numbered steps and an AC trace table, resolves the first runnable backticked verification command using `path_env`, skips trivial commands, rejects unknown dependencies and cycles, and warns about weak checks or undeclared files. Each step becomes a task; an AC delivered by one suitable step gets a lane-local check, while shared or cross-repo checks wait for merge. Pins, test-path globs, protected paths, and repo-wide Verification commands are also parsed. A task without a local check is `attest_only`. The parser warns rather than silently pretending that missing test files or oversized pin bundles are safe; `server/orchestration.mjs` supplies the split lint.

`route_wave` in `server/impl.mjs` gives repair tasks priority, then orders by task ID. A dependency must be done **and landed**, or resolved, before its dependent can run. The lane cap and overlapping declared files defer candidates. If no candidate is ready it returns `routed: false`; an empty candidate list opens a merge-only wave only when verification or an unmerged done branch requires it. Plan declarations limit conflict avoidance: undeclared file overlap is not predicted.

The tracker persists run, lane, wave and gate state under `.spec-ralph`; use `impl_status` and its `next`/`next_actions` on resume rather than reconstructing state from a conversation. `server/orchestration.mjs` marks actions requiring judgment, including proposals and repeated-review replans, non-mechanical. A pause prevents new routing, assignments and gate opening but permits recording work already running; `reset_lane` is for interrupted or recoverable lanes, not a reason to duplicate a live process. See [Recovery and Dispatch](../operations/recovery-and-dispatch.md).

## Iterate, check, and attest

`assign_lane_iteration` creates an assignment and command for a task's isolated worktree. `bin/lane-iter.mjs` prepares it, performs setup, runs the executor, commits its changes, executes checks and writes `result.json`. Exit 0 means the runner completed, not that checks passed; 75 means another instance holds its pidfile. The first iteration measures checks on the wave base. `record_lane_iteration` in `server/impl.mjs` reads the result and decides whether to iterate, return the task at its cap, or allow attestation.

Checks are not interchangeable:

- A `[new]` check already passing on base is reported as a potential `passed_on_base` plan defect. A new test check whose named files are absent can instead be `vacuous_on_base`; missing named tests and a successful test command that ran no tests cannot satisfy the iteration. `bin/check-delta.mjs` recognizes common non-run output, and `bin/lane-iter.mjs` records the evidence.
- Repo-wide Verification commands are baselined on the run base. `bin/check-delta.mjs` compares normalized failure signatures, so only newly introduced failures demand repair; timeouts, incomplete evidence, infrastructure failures or mismatched environments cannot safely be treated as baseline-only. AC checks do not receive this baseline exemption.
- `server/impl.mjs` refuses a passing iteration if a check's program script or a protected file was changed without the step naming its path **or basename**. Changed test hunks are assessed by TypeSafe when available, otherwise by the deterministic heuristic in `server/jev-integrity.mjs`. Flags are questions for the attester, not automatic check failures. A configured TypeSafe failure requires an explicit skip reason to proceed.

`assign_lane_attest` and `record_lane_attest` in `server/impl.mjs` arrange independent cross-vendor review of a passing iteration. The attester answers test-edit flags; the first missing answer requires reattestation, while a second miss is recorded. A `PROBLEM` flag prevents a `FIXED` verdict from closing the task. `PARTIAL` or `NOT-FIXED` returns to iteration or routing. `server/orchestration.mjs` counts consecutive defect reviews across lanes; by default two produce a `replan` signal with prior findings, so the operator can pass the shared behavioral rule as an `operator_note` rather than repeatedly assigning narrow fixes.

### Reproduction handoff

With `repro_handoff` enabled by default, `record_lane_attest` accepts up to five reproduction blocks from a non-fixed review. `server/impl.mjs` validates a new test path, protected-path exclusion and a command naming that file, and stores accepted proposals on the task, not the lane. Before the next executor runs, `bin/lane-iter.mjs` writes and runs them: only an actual failing test is kept; a pass, non-run, timeout or startup failure is rejected with a reason. Kept reproductions become mandatory lane checks; deletion fails and restores the file, and edits or deletion are flagged for attestation. A passing reproduction on a merged lane becomes a merge and later regression check. The reviewer's command runs in the worktree without separate operator approval; turning off `repro_handoff` removes this handoff. A merge reproduction is a static assertion, so the lane's non-run protection is important; reproductions do not transfer to a replacement task.

## Merge, review, and close

Once wave lanes are terminal, `assign_wave_merge` writes a manifest and `bin/wave-merge.mjs` merges done branches in order into integration worktrees, aborting an individual conflict and continuing with other branches. `record_wave_merge` in `server/impl.mjs` records heads, creates conflict or verification repair tasks as appropriate, and defers checks whose delivering work has not landed. A repair branch precedes the branch it repairs; held-back work is not certified. Setup failure prevents verification and restores pre-merge heads. `retry_wave_verification` handles eligible verification retries without spending a new implementation wave.

`open_wave_gate` opens a review run against the merged snapshot. A wave with nothing landed and no carried findings can return `no_review`; otherwise gate scope is light or full based on diff size and content, conflicts, protected files and whether the diff can be measured. The review skeleton includes ACs and required coverage pins. Carried findings need independent attestation against the merged head. Gate reviews are reconciled and adjudicated in the review tracker; `record_wave_gate` converts adopted critical or major findings into tasks, with optional finding checks and bundles, and preserves single ownership of each finding. A held gate is not an open gate. See [Plan Review](plan-review.md) for the review ledger and [Runtime Evidence](../integrations/runtime-evidence.md) for deployment receipts and claim checks.

`resolve_task` in `server/impl.mjs` explicitly handles work that will not run: `superseded_by` or `landed_by` transfers checks, AC delivery and findings to another task; `on_base` moves checks to the run and carries findings to gate review; `waived` records dropped checks. It refuses unsafe active-lane, dependency and cross-repo handoffs. Resolution makes the run unverified until another merge. `close_impl_run outcome=complete` refuses open tasks, deferred checks, merge errors, changes after the last assigned merge, or an unsatisfied gate/verification state. Other exits, such as `wave_cap` and `aborted`, retain residue in the report. The skill also prescribes a merged-worktree QA pass for user-visible flows before completing; unattended operation reports that it was not performed.

## Workspace and safety boundaries

A `## Repos` plan uses a `.spec-workspace.json` workspace and one repo per step. `server/workspace.mjs` and `server/impl.mjs` maintain claims on the listed repos until close; overlapping workspace or single-repo builds are refused, while disjoint repos may proceed. Creation also rejects nested or unknown repos, missing step bindings, ambiguous check locations, dirty repos, leftover worktrees and light workspace builds. Checks carry `SR_REPO=<alias>`; cross-repo checks run against the merged workspace using `$SPEC_RALPH_WS`. `bin/wave-merge.mjs` merges all repos before running checks and can attribute a new Verification failure by rerunning with individual repos reset to their wave bases; partial merges or inconclusive reruns cannot establish attribution.

The runners inject push prevention, and the tracker compares remote observations after merges. These are backstops, not a sandbox: executors have a full shell, can potentially evade client-side prevention, and remote movement alone does not prove attribution. An unresolved remote observation creates a recoverable hold; `resolve_remote_hold` requires attribution evidence. Neither the skill nor the tracker should be treated as authorization to publish.

## Focused tests

`test/impl-invariants.mjs` independently checks dependency acyclicity, single finding ownership, check ownership and merge-manifest/completion invariants across generated sequences. `test/repro-handoff.mjs` exercises real tracker and runner handoff with fake executors, including rejection and regression behavior. `test/vacuous-checks.mjs`, `test/test-edit-fallback.mjs`, and `test/test-workspace.sh` cover the corresponding check, heuristic and multi-repo boundaries. See [Test Suite](../testing/test-suite.md) for running the wider suite.
