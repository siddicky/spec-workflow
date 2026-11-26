---
type: workflow
title: Implementation Waves and Verification
description: How an approved plan and environment become dependency-routed worktree lanes, verified merges, a review gate, and a local completion report backed by receipts.
tags: [implementation, waves, verification, worktrees, review-gates]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-26T19:01:26.509Z
sources:
  - id: openwiki-source-2ce721d3119927128e317e53
    resource: repo://INSTRUCTIONS.md
  - id: openwiki-source-595990d64d42e3f4deecd81a
    resource: repo://integrations/runtime-evidence.md
  - id: openwiki-source-f17da9a5643433c02b4074a4
    resource: repo://workflows/build-waves.md
  - id: openwiki-source-30284fcdc413f026279d125c
    resource: repo://workflows/spec-pipeline.md
generated: { by: "openwiki/0.9.0", at: "2026-11-26T19:01:26.509Z" }
---

# Implementation Waves and Verification

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/impl.mjs] file "../../plugins/spec-workflow/review-tracker/server/impl.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-ralph/SKILL.md] file "../../plugins/spec-workflow/skills/spec-ralph/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
An approved plan becomes tracked tasks, not a single model prompt. [`server/impl.mjs`](../../plugins/spec-workflow/review-tracker/server/impl.mjs) owns durable build state and enforces transitions; [`spec-ralph`](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md) describes how to drive them. Launch the runner commands returned by assignments and record their results. Routing and merge/check execution are deterministic; executors, attesters, and gate reviewers are separate paid calls. The output is local integration branches and a report, not a push or pull request.

```mermaid
flowchart TD
    Plan["Approved plan and clean repos"] --> Approve["Approve repository environment recipe"]
    Approve --> Preflight["preflight_impl_run"]
    Preflight -->|"blockers"| Fix["Correct inputs and coverage"]
    Fix --> Preflight
    Preflight -->|"pass"| Create["create_impl_run saves rules: 2"]
    Create --> Route["Route ready tasks"]
    Saved["Existing run"] --> Resume["Resume under saved rules and next actions"]
    Resume -.->|"if routing is next"| Route
    Route --> Lanes["Worktree iterations and checks"]
    Lanes --> Attest["Independent attestation"]
    Attest -->|"defects below cap"| Lanes
    Attest -->|"fixed or returned"| Merge["Merge and verify wave"]
    Route -->|"merge only"| Merge
    Merge --> Gate["Review merged snapshot"]
    Gate -->|"repair work remains"| Route
    Gate -->|"ready to close"| Close["Recheck completion requirements"]
    Close -->|"pass"| Report["Complete and write report"]
```

*New builds pass approval and preflight before creation. Existing builds resume at their saved next action, which may already be inside a lane, merge, or gate.*

## Approve, preflight, and route

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs] file "../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
For a new build, approve the repository's environment recipe with [`bin/approve-environment.mjs`](../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs). Supplying a recipe is not approval. In the `spec-ralph` procedure, run `preflight_impl_run` with `require_runtime_coverage: true` and the intended proof configuration, resolve the blockers, and only then call `create_impl_run`. Preflight does not create state, branches, worktrees, or deployments. Creation checks approval, clean tracked files, plan validity, workspace ownership, and settings. `newRulesProblems` and the runtime-coverage checks in `server/impl.mjs` enforce the new-run requirements. New builds save `rules: 2`; runs opened before tracker 1.26.0 resume under their saved rules, rather than acquiring the new proof contract on upgrade. See [Tracker Runtime and State](../architecture/tracker-runtime.md).

### Cover each claim before creation

The runtime-coverage checks in `server/impl.mjs` require an explicit disposition for **every acceptance criterion (AC), every pin, every approved Verification command, and every plan step with no criterion**:

| Disposition | What it means |
| --- | --- |
| `runtime.checks` | An automatic assertion in the approved environment. The mapping specifies the service, argv, expected line, and observation. The tracker can deploy and run mapped checks when it needs missing proof. |
| `runtime.manual_checks` | A procedure for obtaining proof, not evidence that it passed. Execute it on the applicable deployment and obtain a receipt with `run_claim_check`. A manual Verification item takes no automatic check. |
| `unprovable` | An operator-supplied reason the claim cannot be proved. It takes no check and does not count as a verified receipt. |

Host checks and approved-environment evidence are separate. Recording a passing iteration or merge can require verified receipts for the applicable claims on that snapshot; a host pass does not satisfy a failed or missing runtime check. Lane attestation uses the recorded lane evidence, and gate recording checks freshness against the merged worktree (`server/impl.mjs`). See [Runtime Evidence](../integrations/runtime-evidence.md) for receipt commands, target and source matching, and cleanup.

### Turn the plan into waves

`parsePlan` in `server/impl.mjs` requires numbered steps and an AC trace table, resolves the first runnable backticked AC command using `path_env`, skips trivial commands, and rejects unknown dependencies and cycles. It parses pins, test-path globs, protected paths, and repo-wide Verification commands. Each step becomes a task. An AC delivered by one suitable step gets a lane-local check; shared and cross-repo checks wait for merge. A task without a local check is `attest_only`, not exempt from runtime coverage. The parser warns about weak checks, missing test files, or undeclared files; `server/orchestration.mjs` supplies the split lint for oversized work.

`route_wave` gives repair tasks priority, then orders by task ID. A dependency must be done **and landed**, or resolved; the lane cap and overlapping declared files defer candidates. A `Builds on:` line describes existing code the step builds on, not a task dependency. `parsePlan` stores `names_text` and declared files from the full step body for routing and the tamper guard. Undeclared overlap is not predicted. If nothing is ready the tracker returns `routed: false`; a wave with no lanes is opened only when verification or an unmerged done branch requires a merge. See [Plan Review](plan-review.md) for the plan contract.

Run, lane, wave, and gate state is persisted under `.spec-ralph`. On resume, follow `impl_status` and its `next`/`next_actions`, not the conversation history. `server/orchestration.mjs` distinguishes mechanical actions from decisions such as proposals and repeated-review replans. A pause blocks new work but allows recording already running work; use `reset_lane` for recovery, not to duplicate a live process. See [Recovery and Dispatch](../operations/recovery-and-dispatch.md).

## Iterate, check, and attest

```mermaid
flowchart TD
    Assign["Assign iteration"] --> Execute["Prepare worktree and run executor"]
    Execute --> Check["Commit and run checks"]
    Check -->|"checks fail below cap"| Assign
    Check -->|"checks pass"| Review["Cross-vendor attestation"]
    Review -->|"fixed"| Done["Task done"]
    Review -->|"not fixed below cap"| Assign
    Check -->|"cap reached"| Return["Return to routing"]
    Review -->|"not fixed at cap"| Return
```

*The tracker records runner results and attestation verdicts. Returned tasks can be routed again.*

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/bin/lane-iter.mjs] file "../../plugins/spec-workflow/review-tracker/bin/lane-iter.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
`assign_lane_iteration` returns an assignment and command for an isolated worktree. [`bin/lane-iter.mjs`](../../plugins/spec-workflow/review-tracker/bin/lane-iter.mjs) prepares it, runs setup and the executor, commits the changes, executes checks, and writes `result.json`. Exit 0 means the runner finished, not that checks passed; 75 means another instance holds its pidfile. A fresh lane's first iteration measures checks on the wave base. A lane continuing earlier work or resolving a conflict may have no such baseline. `record_lane_iteration` in `server/impl.mjs` reads the result and decides whether to iterate, return the task at its cap, or allow attestation.

- **New checks:** A `[new]` check already passing on base is a potential `passed_on_base` plan defect. A new test check whose named files are absent can instead be `vacuous_on_base`. Missing named tests and detected non-runs do not satisfy an iteration.
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs] file "../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
- **Repo-wide Verification:** Commands are baselined on the run base. [`bin/check-delta.mjs`](../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs) provides shared signature and delta logic for `bin/lane-iter.mjs`, `bin/wave-merge.mjs`, and `server/impl.mjs`. A failing delta check can pass only with acceptable evidence and no failure-signature occurrences beyond the baseline. Ordinary AC checks get no such exemption, and a successful exit must still meet the check's acceptance contract.

`check-delta.mjs` strips ANSI codes and masks volatile values such as timing, identifiers, temporary paths, locations, and runner-summary counts. It removes certain optional summary categories but preserves individual failures and assertion differences such as `expected 3 got 4`. Structured test and compiler diagnostics are combined with uncovered plain failure lines; fallback signatures come from failure-looking lines or the last 20 nonempty lines. Signatures are sorted, **not deduplicated**: `signatureDelta` consumes baseline occurrences one by one, so an extra identical failure is new.

Timeouts, missing logs or signatures, incomplete or truncated evidence, recognized infrastructure failures, incomplete baseline or dependency traversal, and drift from the recorded baseline environment fingerprint prevent baseline-only acceptance. The environment receipt covers tool identities and versions, PATH, setup, and dependency manifests and installation receipts. A failed comparison guard means the tracker cannot establish a baseline-only result; it does not by itself identify a new code defect.

`server/impl.mjs` refuses a passing iteration if a check's program script or a protected file changed without the step naming its path or basename. Changed test hunks are assessed by TypeSafe when available, otherwise by the deterministic heuristic in `server/jev-integrity.mjs`. Flags are questions for the attester, not automatic check failures. A configured TypeSafe failure needs an explicit skip reason.

`assign_lane_attest` and `record_lane_attest` arrange independent cross-vendor review of a passing iteration. The first missing answer to a test-edit flag requires reattestation; a second miss is recorded. A `PROBLEM` flag prevents a `FIXED` verdict from closing the task. `PARTIAL` or `NOT-FIXED` returns it to iteration or routing. Consecutive defect reviews count across lanes and, by default, two produce a `replan` signal with earlier findings. Use those findings to give a behavior-level `operator_note`, rather than repeatedly assigning narrow fixes (`server/impl.mjs`, `server/orchestration.mjs`).

### Reproduction handoff and strict merge checks

With `repro_handoff` enabled (the default), `record_lane_attest` accepts up to five reproduction blocks from a non-fixed review. `server/impl.mjs` validates a new test path, excludes protected paths, requires the command to name the test file, and stores accepted proposals on the task. Before the next executor runs, `bin/lane-iter.mjs` writes and runs them. Only a demonstrated failing test is kept: a pass, non-run, timeout, or startup failure is rejected with a reason. Kept reproductions become mandatory lane checks; deletion fails and restores the file, and edits or deletion are flagged for attestation. Review-supplied commands run in the worktree without separate approval; set `repro_handoff: false` to disable this handoff.

`closeTask` in `server/impl.mjs` carries reproductions forward when the owning task is closed or superseded, so replacement does not silently discard them. `reproMergeRows` emits the carried reproductions as **strict checks at every merge**, not permissive static assertions. `bin/check-delta.mjs` refuses Node file-only results (a file entry after an unindented `1..0`), cached or count-less Go output, and all-skipped runs. Exit zero does not certify any of these as a test pass. See the [proof limits and recovery guidance](../operations/recovery-and-dispatch.md#reproductions-and-approved-environment-proof) for KI-53 (zero-test credit can still occur for some `static_assertion`-tagged Node checks or extensionless test files) and KI-42 (a host-passing lane that fails in the approved environment cannot be recorded).

## Merge, review, and close

```mermaid
flowchart TD
    Merge["Record wave merge"] --> Gate["Open wave gate"]
    Gate -->|"nothing landed and no carried findings"| None["Record no review"]
    Gate -->|"review required"| Scope["Select review scope and lanes"]
    Scope --> Review["Review merged snapshot and carried findings"]
    Review --> Reconcile["Reconcile and adjudicate findings"]
    Reconcile -->|"held"| Hold["Resolve gate holds"]
    Hold --> Reconcile
    Reconcile -->|"adopted major findings"| Repair["Create or reuse repair tasks"]
    Repair --> Route["Route later wave"]
    Reconcile -->|"open and verified"| Close["Check completion blockers"]
    None --> Close
```

*Gate control flow follows `open_wave_gate`, the review ledger, and `record_wave_gate`. An open gate alone does not satisfy completion checks.*

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/bin/wave-merge.mjs] file "../../plugins/spec-workflow/review-tracker/bin/wave-merge.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
Once wave lanes are terminal, `assign_wave_merge` writes a manifest. [`bin/wave-merge.mjs`](../../plugins/spec-workflow/review-tracker/bin/wave-merge.mjs) merges done branches in order into integration worktrees, aborting individual conflicts and continuing with other branches. `record_wave_merge` records heads, creates conflict or verification repair tasks as appropriate, and defers checks whose delivering work has not landed. A repair branch precedes the branch it repairs; held-back work is not certified. Setup failure prevents verification and restores pre-merge heads. `retry_wave_verification` in `server/impl.mjs` handles eligible retries without spending another implementation wave.

`open_wave_gate` starts a review run for the merged snapshot. A wave with nothing landed and no carried findings can return `no_review`. Under the default `standard` policy, light or full scope depends on diff size and content, conflicts, protected files, and whether the diff is measurable. The review skeleton includes ACs and required pins. Carried findings need independent attestation against the merged head. `record_wave_gate` converts adopted critical or major findings into tasks, with optional finding checks and bundles, and preserves single ownership of each finding. A held gate is not open. The opt-in `reduced` policy uses focused verify review between boundaries, escalates on conflicts or a missing verify lane, and requires full cumulative review at configured boundaries and final completion. The interval defaults to two waves; neither policy nor interval can change on resume (`server/impl.mjs`).

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs] file "../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
A new-rules gate has its own review run, but `startDeployment` in `server/impl.mjs` binds the gate to the **parent build's approved recipe**. For a merge-backed `FIXED` attestation, cite the **merge's receipt for that finding**. `gateFindingCheck` in [`server/review-tracker.mjs`](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) checks that the recorded verified receipt matches the finding and the gated source. An unrelated receipt does not establish the fix. See [Plan Review](plan-review.md) for the review ledger.

`resolve_task` in `server/impl.mjs` explicitly handles work that will not run: `superseded_by` or `landed_by` transfers checks, AC delivery, and findings to another task; `on_base` moves checks to the run and carries findings to gate review; `waived` records dropped checks. Unsafe active-lane, dependency, and cross-repo handoffs are refused. Resolution makes the run unverified until another merge.

### Completion and the proof table

`close_impl_run` with `outcome: complete` refuses open tasks, deferred checks, merge errors, changes since the last assigned merge, or an unsatisfied gate/verification state. For `rules: 2`, it also **revalidates the latest wave's merge evidence**. The latest receipt for each claim that requires proof must be verified for the applicable target and current source; an earlier verified receipt does not rescue a later blocked one. Other exits such as `wave_cap` and `aborted` retain residue in the report. The `spec-ralph` skill also calls for merged-worktree QA for user-visible flows before completing; unattended operation reports that it was not performed.

`proofSection` in `server/impl.mjs` reads the **last merge** into the opening proof table in `report.md`. The table presents recorded proof; it is not an independent check or a substitute for completion revalidation.

### Formal properties are a separate stage

<!-- openwiki: broken internal link [../../plugins/spec-workflow/skills/spec-guard/SKILL.md] file "../../plugins/spec-workflow/skills/spec-guard/SKILL.md" does not exist. Fix the href or restore the target, then delete this comment. -->
Ordinary pins still need claim coverage. For new builds, `propertyPlanProblems` in `server/impl.mjs` refuses `[property: ...]` pins, a `## Property files` section, and runnable checks that invoke `tlc-check.sh`. A mention in ordinary plan prose is not a runnable check. Take new formal property work to the optional [`spec-guard`](../../plugins/spec-workflow/skills/spec-guard/SKILL.md) stage after a `complete` build, on known issues the operator selects; it writes `<slug>.guards.md`. Do not add a formal-property check to a new build plan to satisfy runtime coverage.

## Configuration and workspace boundaries

Build defaults are three concurrent lanes, five iterations per lane, and eight waves. `path_env` supplies the user's login PATH for command resolution and runners; `setup_cmds`, executor and attester settings, gate roster, and per-lane QA MCP servers are configurable. `replan_after` defaults to two and `unattended` defaults off. Unattended authorizes a dispatcher to issue mechanical actions; the tracker does not launch the worker processes itself, and gate and close decisions remain non-mechanical (`server/impl.mjs`, `server/orchestration.mjs`).

A `## Repos` plan uses `.spec-workspace.json` and binds each step to one repo. `server/workspace.mjs` and `server/impl.mjs` maintain claims on listed repos until close: overlapping workspace or single-repo builds are refused, while disjoint repos can proceed. Creation also rejects nested or unknown repos, missing step bindings, ambiguous check locations, dirty repos, leftover worktrees, and light workspace builds. Checks carry `SR_REPO=<alias>`; cross-repo checks run against the merged workspace using `$SPEC_RALPH_WS`. `bin/wave-merge.mjs` merges all repos before checking and can attempt attribution of a new Verification failure by rerunning with individual repos reset to their wave bases. Partial merges and inconclusive reruns cannot establish attribution.

The runners inject push prevention and the tracker compares remote observations after merges. These are backstops, not a sandbox: executors have a full shell and remote movement alone does not prove attribution. An unresolved remote observation creates a recoverable hold; `resolve_remote_hold` requires attribution evidence. Neither the skill nor tracker authorizes publication.

## Focused tests

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
- [`proof-report.test.mjs`](../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs) covers the opening proof table; [`realign-e2e.test.mjs`](../../plugins/spec-workflow/review-tracker/test/realign-e2e.test.mjs) covers the realigned workflow end to end.
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/repro-handover.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/repro-handover.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/repro-merge-strict.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/repro-merge-strict.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
- [`repro-handover.test.mjs`](../../plugins/spec-workflow/review-tracker/test/repro-handover.test.mjs) covers transfer; [`repro-merge-strict.test.mjs`](../../plugins/spec-workflow/review-tracker/test/repro-merge-strict.test.mjs) covers strict merge checks. `test/repro-handoff.mjs` exercises reviewer-to-runner handoff, rejection, and regression behavior with fake executors.
- `test/test-runners.sh` exercises both runners' shared signatures and delta checks. `test/reliability.mjs` covers multiplicity, incomplete and infrastructure evidence, environment drift, adapters, and verification retry. `test/vacuous-checks.mjs`, `test/test-edit-fallback.mjs`, and `test/test-workspace.sh` exercise the corresponding check, heuristic, and multi-repo boundaries.
- `test/test-impl.sh` exercises tracker contracts with synthetic runner results. `test/test-impl-seq.sh` drives fixed-seed sequences in-process and against a real server, checking that refusals leave state unchanged and suggested next calls are accepted. `test/impl-invariants.mjs` checks dependency acyclicity, single finding ownership, check ownership, and merge/completion invariants across those sequences.

See [Test Suite](../testing/test-suite.md) for the wider suite.
