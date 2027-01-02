---
type: workflow
title: Build Waves and Gates
description: How Spec Ralph takes an approved plan through environment preflight, isolated worktree lanes, plan-adherence holds, and merged verification to a local branch and a revision-bound proof report.
tags: [spec-workflow, build-waves, verification, local-deployment]
verified:
  - by: openwiki/0.11.0
    at: 2027-01-02T08:11:11.057Z
sources:
  - id: openwiki-source-559d848f779d36a3516345c2
    resource: repo://plugins/spec-workflow/review-tracker/bin/approve-environment.mjs
  - id: openwiki-source-0e11e55bb7db61651accf866
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-delta.mjs
  - id: openwiki-source-552a575d1cf79b9b27935e6c
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-environment.mjs
  - id: openwiki-source-42f793cd665ef55d39602bce
    resource: repo://plugins/spec-workflow/review-tracker/bin/lane-iter.mjs
  - id: openwiki-source-2c20e74023f483646477a4b3
    resource: repo://plugins/spec-workflow/review-tracker/bin/reachable-tests.mjs
  - id: openwiki-source-493013bb844a0353f5b9c092
    resource: repo://plugins/spec-workflow/review-tracker/bin/wave-merge.mjs
  - id: openwiki-source-2791c59fa0612df59020bfee
    resource: repo://plugins/spec-workflow/review-tracker/server/defect-files.mjs
  - id: openwiki-source-e579b167d76480c324eee9e3
    resource: repo://plugins/spec-workflow/review-tracker/server/env-preflight.mjs
  - id: openwiki-source-60ec10e67190850ac680457d
    resource: repo://plugins/spec-workflow/review-tracker/server/hold-policy.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-5a72974a076970a0ac908bd1
    resource: repo://plugins/spec-workflow/review-tracker/server/repro-evidence.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-69f1926ef5628a81ab93e133
    resource: repo://plugins/spec-workflow/review-tracker/server/runtime-proof-batch.mjs
  - id: openwiki-source-d204977dd60d1b5c29cfce1d
    resource: repo://plugins/spec-workflow/review-tracker/test/lifecycle-build.test.mjs
  - id: openwiki-source-25ebbe1390460f9b35535671
    resource: repo://plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs
  - id: openwiki-source-388c3eedaf6b592d0e041bf9
    resource: repo://plugins/spec-workflow/review-tracker/test/quoted-earlier-ok.test.mjs
  - id: openwiki-source-d19fb44d91b4d5e68d723d3f
    resource: repo://plugins/spec-workflow/review-tracker/test/ship-record.test.mjs
  - id: openwiki-source-efc3861f05f5a4bcda1147e1
    resource: repo://plugins/spec-workflow/skills/spec-environment/SKILL.md
  - id: openwiki-source-fce4728ddc5e02abc2e2e380
    resource: repo://plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
generated: { by: "openwiki/0.11.0", at: "2027-01-02T08:11:11.057Z" }
---

`/spec-ralph` takes an approved plan and hands back a **local integration branch**, not a publication. The [Spec Ralph skill](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md) drives the loop; the [tracker](../architecture/tracker-runtime.md) owns the task, lane, wave, and gate state. An assignment prepares files and returns a command. Launching the command produces an artifact; the matching `record_*` call validates it and advances tracker state. A worker exiting successfully is not itself an acceptance verdict.

```mermaid
sequenceDiagram
    participant O as Orchestrator
    participant T as Tracker
    participant L as Lane runner
    participant A as Independent attester
    participant M as Merge runner
    participant G as Wave gate review
    alt New build
        Note over O,T: Plan and recipes approved before build
        O->>T: Preflight approved bases
        O->>T: Create build after preflight passes
    else Resume an open build
        O->>T: Read saved status and next actions
    end
    loop Until complete or stopped
        O->>T: Route ready tasks by rules
        alt No wave opened
            T-->>O: Report blocked candidates
        else Wave opened, possibly merge-only
        loop Per picked lane until terminal
            O->>T: Assign iteration
            O->>L: Launch lane runner
            Note over L: Baseline lane checks, run executor, then run assigned checks
            L-->>O: Iteration result
            O->>T: Record iteration and collect applicable proof
            Note over O,T: Replay eligible cited checks on the current target
            opt Recording refused for missing or unqualified proof
                O->>T: Collect qualifying receipts on the lane snapshot
                O->>T: Retry record without relaunching executor
            end
            alt No new commit on a non-conflict lane with an existing diff
                Note over O,T: Fail iteration even if checks are green
            else Empty non-conflict diff with passing checks
                Note over O,T: Return task without attestation
            else Checks or qualifying container proof failed
                Note over O,T: Retry or return according to tracker status
            else Checks and proof accepted
                O->>T: Assign lane attestation
                O->>A: Review the lane revision
                A-->>O: Verdict and evidence
                O->>T: Record attestation
                Note over T,A: Earlier flag answers do not change the current verdict
                opt First missing PLAN line or integrity answer
                    T-->>O: Request re-attestation on the same head
                    O->>A: Ask for the missing line or answers
                    A-->>O: Replacement verdict and answers
                    O->>T: Record replacement attestation
                end
                opt Plan deviation or second missing PLAN line
                    alt ask
                        T-->>O: Hold lane for the operator
                        O->>T: Record operator answer
                    else ask_timeout
                        T-->>O: Hold lane and give timed wait
                        O->>T: Record answer or timeout back to plan
                    else auto_policy or always_back
                        T->>T: Try rule 5 before other automatic rules
                        T-->>O: Close with known issue or apply policy fallback
                    end
                end
            end
        end
        Note over T,L: Handover moves reproductions and notes, not new execution credit
        O->>T: Assign wave merge
        alt Default reproduction lifecycle
            Note over T,M: Snapshot strict checks for this and later merges
        else Opt-in stored tests
            Note over T,M: Run tests due at this landing merge after other checks
        end
        O->>M: Merge eligible branches and run checks
        M-->>O: Merged revision and check results
        O->>T: Record merge and collect applicable proof
        Note over O,T: Replay eligible cited checks on the merged target
        Note over T,M: Eligible landed EARLIER answers can clear contract holds
        opt First receipt or manual procedure required
            O->>T: Check deployed merge snapshot and retry record
        end
        opt Tracker offers a verification retry
            O->>T: Request retry in the same wave
            O->>M: Launch replacement merge verification command
            M-->>O: New check results
            O->>T: Record replacement merge evidence
        end
        Note over O,T: Equivalent remaining check failures may share a repair
        opt Obsolete adopted check blocked merge
            O->>T: Submit original-base defect and merged fix receipts
            O->>T: Replace finding check and retry verification
        end
        O->>T: Open wave gate on merged revision
        alt Fix-only scope lock
            O->>G: Verify carried fixes and fix-diff regressions
        else Regular review needed
            O->>G: Run the selected full or light review
        else No review needed
            Note over O,T: No review workers launched. Record the standing gate verdict if one exists
        end
        opt Carried fix cites build merge evidence
            G->>T: Cite the recorded receipt for the finding
            Note over T,G: Tracker checks the finding and gated source
        end
        O->>T: Record wave gate and route remaining fixes
        end
    end
    O->>T: Close with outcome
    alt Complete requested but blockers remain
        T-->>O: Refuse complete and report blockers
    else Close accepted
        T-->>O: Local branch and report
        opt Operator decision needed after close
            O->>T: Record ship decision and owner answers
            T-->>O: Update the report without publishing
        end
    end
```
*Figure: Tracker record calls validate lane, merge, and gate evidence before the orchestrator can proceed to the next wave or close.*

## Before opening a build

Start from a plan marked `APPROVED by user`, with no tracked checkout changes. Pass the operator's login `PATH` as `path_env` so command resolution and the workers use the same environment. The skill checks `list_runs.server_version` and passes `min_server_version: "1.53.0"` for new builds. It also requires the tracker’s `effect_surface` capability. The approved plan is hash-locked; a changed plan is not a way to change an open run. See [Plan Review](plan-review.md) for plan approval and [Spec Lifecycle](spec-lifecycle.md) for the build checkpoint.

1. **Approve each repo's recipe outside the build.** For a hand-written `<repo>/.spec-ralph/environment.json`, the operator runs the exact command the tracker prints. [approve-environment.mjs](../../plugins/spec-workflow/review-tracker/bin/approve-environment.mjs) prints what will run, requires terminal input and the first eight SHA-256 characters, and records approval for the full hash. This is an operator checkpoint, not authentication of the typist or a trial of the environment. Alternatively, [/spec-environment](../../plugins/spec-workflow/skills/spec-environment/SKILL.md) shows the recipe to the operator before writing it and uses `check-environment.mjs --trial --expect <sha8> --approve` to approve the exact recipe hash after a full trial pass. Neither path grants a build preflight pass. The build neither edits nor approves recipes. See [Approved Environments](../architecture/approved-environments.md) for the recipe and approval model. Each checkout's `HEAD` must be at the tip of its recipe's `base_branch`. Setup commands, ignored secret files, tool probes, and the inline Compose model come from the recipe; `setup_cmds`, `runtime.recipe`, and `runtime.compose_file` are not overrides. A changed recipe needs fresh approval. To use the new hash, start a fresh build rather than resuming one pinned to the old hash.
2. **Define the local proof at creation.** [`newRulesProblems`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L5517) enforces the recipe and reason rules; [`runtimeProblems` and `requiredClaims`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L5737-L5786) define and validate the coverage set. Supply `runtime.checks`, `runtime.manual_checks`, or an operator-provided `unprovable` reason for **every** acceptance criterion (AC), pin, approved Verification command, and plan step with no local check of its own (use its task ID). That includes a step with no AC and one covered only by a shared AC delivered by several steps. Rules 2 enforces coverage even without the coverage flag. The tracker rejects an automatic check paired with a structured manual procedure for the same claim. It also accepts legacy nonempty text procedures, which are exempt from that overlap validation. A Verification item marked `[manual:name]` must have a manual procedure and cannot have an automatic check or use `unprovable` in place of the procedure. For other eligible claims, an `unprovable` reason excludes both check types and removes the receipt obligation; pass the operator's words unchanged and never invent a reason to unblock a run.
   For Vitest or Encore-backed Vitest proof, Spec Ralph uses structured `runtime.checks` with `runner: "vitest"` or `"encore-vitest"`, `service`, `files`, `expected`, and `observation`; add `pins` when the named tests must prove specific pins. The generated check prints the expected line only after exit zero and a JSON report with at least one passed test in every named file and no failed, skipped, todo or pending tests in those files. Each specified pin must appear in a matching test title, and all matching tests must pass. A top-level `success: true` or a count of file records alone does not prove any test ran. Stop before creation if the tracker lacks `strict_structured_checks` for this workflow.
   If the tracker finds a backing spec, rules-2 validation also requires a valid acceptance contract for each spec AC, validates the assumptions block, and rejects unmapped contract obligations or pin citations to unknown clauses. Fresh Spec Ralph runs require the tracker's `acceptance_contracts` capability.
3. **Pass `preflight_impl_run` before `create_impl_run`.** Use the proposed creation arguments, including `require_runtime_coverage: true`, in both calls. The [environment preflight runner](../../plugins/spec-workflow/review-tracker/server/env-preflight.mjs) uses detached worktrees after the tracker validates the request at the approved base commits: it copies secrets for host commands, runs setup and probes tools, then starts a deployment to check each listed service is running and healthy if it has a health check. It removes the temporary worktrees and attempts to stop the deployment; failed teardown blocks the pass and retains the deployment identifiers for a managed retry. Fix failed `environment` items before proceeding. `passProblems` matches the current pass generation, recipe hashes, base commits, `path_env`, repo set, and probing policy. With probing enabled, or when runtime checks or manual procedures declare prerequisites, it also checks a digest of the plan, Verification obligations, proof configuration, and timeouts. With probing enabled the digest includes the saved container baselines. Successful creation consumes the pass and copies the container baselines into the run, so a later preflight cannot replace them. See [Recovery](../operations/recovery.md) for preflight diagnostics and cleanup.

Verification probing is on by default. Read the `verification` rows separately from environment readiness:

| Disposition | Meaning |
|---|---|
| `ready` | Passed at base, or covered by a manual procedure or an operator reason. |
| `baseline-captured` | Recognized base failures were saved for comparison. New signatures count against later merges. |
| `deferred` | Wait for `waiting_on` steps to land, then judge without a baseline. A probe at base tests only executability, and is skipped if a named path is missing or no check definition exists. |
| `blocked` | Fix the reported cause before creating the build. A command that cannot execute, or needs unavailable Git, can be blocked even if its assertion was deferred. |

Only at the operator’s request may an attended build pass `preflight_verification: false` and their verbatim `preflight_bypass_reason` to both calls. That skips probing, not environment preflight, and provides no container baseline to excuse failures. An `unprovable` reason for a runnable Verification command likewise waives only container proof: the host check must pass for the obligation to count as waived. A host `pass*` is not enough in that case.

Creation persists `rules: 2`, the recipe hashes, and proof reasons. `create_impl_run` can also return `resumed: true` for an open run with the same plan path, hash, and target. Continue from `impl_status.next` and saved artifacts. Runs created before 1.26.0 resume under their saved rules rather than having to pass the new recipe and proof gates. Legacy property pins still use their bound-file checks; new builds reject property pins and direct that work to `spec-guard`. See [Multi-Repo Builds](multi-repo-builds.md) for workspace setup and the combined deployment.

## Route, execute, attest

`route_wave` makes no model call. It considers repair tasks first (merge conflicts and Verification fixes), then task ID order. A dependency must **land on integration**, not merely be marked done. The plan preview and live router share the same selection logic. The live router reports `not_ready` for blocked dependencies, `deferred_cap` once `max_lanes` is reached, and `deferred_conflict` when a candidate overlaps a picked task. Paths are scoped to the repository, so the same relative path in two repos does not clash. Live routing also includes recorded protected edits on the current wave base when checking for overlap. If none are ready, no wave opens. An empty candidate list is a separate operation: it can open a merge-only wave to retry unmerged done branches, or to verify a run with no open tasks whose obligations changed since verification. It still counts as a wave and gets a merge and gate record.

**Plan inputs serve different purposes.** `Builds on:` names what a step reads, not what it edits. Each cited repo-relative path must exist at that repository’s base commit or be declared in `Files:` by a direct or transitive dependency in the same repo. An omitted `Builds on:` line warns; an invalid citation blocks creation. Declared edit paths feed routing overlap checks, but permission to edit a protected path or a check’s own script requires the step to name that path literally or an explicit approval.

Each picked task has a branch and worktree. The wave starts from integration; a returned task may resume its prior branch in a new lane. `assign_lane_iteration` writes the prompt and check inputs and returns the [lane runner](../../plugins/spec-workflow/review-tracker/bin/lane-iter.mjs) command. Launch the picked lanes concurrently and call `record_lane_iteration` as each result arrives. The runner sets up the worktree, measures first-iteration checks before the executor, runs the executor, then checks its output. A `[new]` AC check that genuinely passes in the first iteration’s pre-executor baseline is reported to the lane; it is recorded as `passed_on_base` plan-defect residue when that baseline is the run base. A `[new]` check that skipped missing named test files is recorded as `vacuous_on_base` on any wave base, not just the run base, and cannot pass while those files remain missing. Neither is the repo-wide Verification baseline.

**A green rerun is not a new fix.** On a non-conflict lane that already has a diff, `committed: false` with `head_sha` unchanged from the iteration's `base_sha` fails the iteration as `executor`, even if every check passes. For other executors, exit status alone is diagnostic. Muse is an exception: a nonzero exit or missing or invalid outcome fails the iteration even if the checks pass. If the entire lane diff against the wave base is empty and nothing was committed, passing checks return the task without attestation: resolve it `on_base` only if the step is already satisfied, otherwise re-plan. An empty diff with a failing check can retry if the lane is still under its iteration cap and no kept reproduction is blocked from starting. Two consecutive empty attempts return the task to routing. Conflict lanes are exempt from these no-change rules.

The recorder hard-fails unauthorized changes to a check's own inputs or protected paths. Possible test weakening or disabling is different: TypeSafe, or the deterministic heuristic when TypeSafe is unavailable or explicitly bypassed, flags edits for review rather than failing the lane outright. `assign_lane_attest` sends the recorded revision and diff to a read-only reviewer from a different vendor. The reviewer answers `FLAG J-n` items and gives `FIXED`, `PARTIAL` or `NOT-FIXED`. The first unanswered flag requests re-attestation without accepting the verdict. A second miss records `unanswered_flags`: on a `monotonic_gate: true` build (or a task with an agreed `review_rule`), it demotes `FIXED` to `PARTIAL`. `FIXED` with a `PROBLEM` answer is demoted regardless of that setting. On a monotonic build, an unanswered edit or deletion flag on a kept reproduction stays open and is asked again on the next iteration; an `OK` or `PROBLEM` answer retires that flag. On an unflagged build the recorder retires reviewed reproduction flags even when unanswered. A valid `FIXED` finishes the lane; defects send it into another attempt or back to routing when the lane cap is reached. On resume, record finished work and wait for live workers rather than launching duplicates. See [Recovery](../operations/recovery.md).

**Scoped tests are for the executor’s inner loop.** The lane prompt uses [reachable-tests.mjs](../../plugins/spec-workflow/review-tracker/bin/reachable-tests.mjs) to find tests connected to changes through imports. If it reports `every test:`, run the step’s checks and touched test files instead of the whole suite. This does not change what the harness checks or what is due at merge. An AC waits for its delivering work; deferred Verification activates when its prerequisites land and is judged without a baseline. See [Build Evidence](build-evidence.md) for receipt qualification.

**Declared effects.** For a step with `Effects:`, a changed dependency manifest or lockfile without a `deps` declaration fails the iteration unless the path has an approved protected edit. An unmeasurable effect diff also fails such a step. Other detected undeclared effects reach the reviewer as `E-n` flags. An unanswered effect flag on the second attestation demotes `FIXED` to `PARTIAL` even without the monotonic gate setting. Without an `Effects:` declaration the tracker records the measured effects without imposing this declaration check.

### How open test-edit flags affect contract evidence

This is not Verification scheduling. An open weakening or disabling flag can block contract clauses linked to the source task's ACs, ACs of tasks that declare the file in the same repo, and ACs whose checks name the file in that repo. A matching `FLAG …: OK` on the source lane's latest iteration clears the flag. Accepting the task with `resolve_task` does not clear it: `open_flags` lists what remains, and blocked clauses in `impl_status` identify the flags by full name, for example `T-1/L-1/J-1`.

**Independent review after a repair.** `assign_lane_attest` asks about an earlier flag from another done or skipped task only if the new lane is in the same repo, contains the flagged head, changes the same file, and Git can show the original diff. Answer a requested flag with `EARLIER T-1/L-1/J-1: OK — <reason>` or `PROBLEM` as a standalone line before the deciding `ATTEST`. An `OK` must be in normal text: quoted examples in code, links, images, or their titles do not count. A recognized `PROBLEM` takes precedence over `OK`. An omitted answer does not trigger re-attestation or change the current task's verdict. A qualifying `OK` only clears the hold once the reviewed lane lands, not if it lands only through a conflict lane. A `PROBLEM` in the newest wave with eligible landed answers keeps the flag open even if that wave also contains an `OK`. See [earlier-flag tests](../../plugins/spec-workflow/review-tracker/test/earlier-test-flags.test.mjs) and [quoted-answer tests](../../plugins/spec-workflow/review-tracker/test/quoted-earlier-ok.test.mjs).

**Explicit operator ruling.** Show the operator the flag and the reviewer's answer and words. On their ruling only, call `accept_test_flags` with the build `run_id`, the full names in `flags`, and their words as `reason`. All named flags must be open and belong to done or skipped tasks; an invalid name rejects the entire request. This removes only those flags' holds for their recorded iterations. It does not verify a clause or replace a receipt. The report lists the rulings under **Test flags accepted by the operator (not checked)**. See [operator acceptance tests](../../plugins/spec-workflow/review-tracker/test/accepted-test-flags.test.mjs).

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/flagged-check-shell-entry.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/flagged-check-shell-entry.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/flagged-check-selector-quoted-path.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/flagged-check-selector-quoted-path.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
The [file matcher](../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs#L785-L1090) inspects shell syntax without running the command. For a recognized test operand it separates pytest selectors and Vitest line selectors from the path, preserving quoted spaces. A selector naming a different directory does not match just because its filename is the same or its parameter text mentions the flagged file. The matcher follows simple relative `cd` commands across shell segments, distinguishing success and failure for `&&` and `||`. When it cannot establish folder context, it may match by basename; if the parser is unavailable, fails, or exceeds its input budget, it uses conservative text matching. This can retain a flag through [shell wrappers or stored commands](../../plugins/spec-workflow/review-tracker/test/flagged-check-shell-entry.test.mjs), but it is not proof that the file ran. A directory operand, glob, or package script that never names the file is not generally resolved to its test files. See the [quoted selector cases](../../plugins/spec-workflow/review-tracker/test/flagged-check-selector-quoted-path.test.mjs).

### Plan holds: a passing check does not approve a design change

Spec Ralph requests `plan_adherence: true` for fresh builds. Before creation it requires the `plan_adherence` capability (advertised by tracker 1.32.0), and before routing it checks that fresh creation echoes `true`. The flag defaults to false for direct tracker calls, is fixed at creation, survives resume unchanged, and is copied to wave gate runs.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/plan-adherence-hold.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/plan-adherence-hold.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
The attester compares the diff with the approved step's design and pin values. Before `ATTEST`, it writes `PLAN: FOLLOWS` or `PLAN: DEVIATES — <what>`. The recorder uses the last matching PLAN line outside reproduction test bodies. The first omission requests re-attestation on the same head without accepting the verdict. With the default `hold_policy: ask`, a second omission or a deviation holds the lane even after `FIXED`: the task stays active, the wave cannot merge or complete, and the recorder defers verdict-driven closure and regression-check promotion. The hold records the head, reason, stance, and transition that would otherwise have happened. Iteration, re-attestation, reset and task resolution cannot bypass it. Unflagged runs do not require or act on PLAN lines. See the [hold tests](../../plugins/spec-workflow/review-tracker/test/plan-adherence-hold.test.mjs).

For a manual answer, ask the operator, then call `answer_plan_hold` with `run_id`, `lane_id`, `answer`, their words as `reason`, and a `decision_ref` identifying where they gave the answer:

| Answer | Result |
|---|---|
| `back_to_plan` | Resume checking, or return the task at the iteration cap. Later iteration prompts quote the deviation under **Return to the plan**. |
| `accept_deviation` | Record the deviation and apply the saved transition, including deferred closure and regression checks if the lane becomes done. A later deviation can hold again. |
| `return_task` | Return the lane and task to routing, retaining the branch. |

With the default `hold_policy: ask`, `answer_plan_hold` refuses `auto: true`, and unattended dispatch pauses and stops. A manual answer on a paused run does not unpause it; use `unpause_impl_run` afterward.

The operator selects the hold policy independently of `--auto`, via `--hold-policy` or saved build settings. Resume keeps the stored policy; use `set_hold_policy` to change it on an open build.

| Policy | Who answers and what happens |
|---|---|
| `ask` (default) | Wait for the operator without a deadline. |
| `ask_timeout` | Show the operator the hold and use the returned wait command. If nobody answers, call `answer_plan_hold` with `run_id`, `lane_id`, and `timed_out: true` only. The tracker verifies the deadline and takes `back_to_plan`; it refuses an early timeout or a timeout while paused. Use `ask_timeout:<seconds>` to override the 15-second default (whole seconds, 5–3600). |
| `auto_policy` | Try rule 5 first. Otherwise go back to plan with iterations left (rule 1). At the cap, accept and close on a clean `FAILS-CLOSED` rating with no measured veto (rule 2), or return to routing (rule 3). Both cap outcomes record a `PH-n` known issue. |
| `always_back` | Try rule 5 first; it is the only acceptance path. Otherwise go back to plan with iterations left (rule 1), or return to routing at the cap and record a `PH-n` known issue (rule 4). |

**Rule 5: only test or helper code left.** Under either automatic policy, `record_lane_attest` can accept on any iteration, including the last. The hold must come from a deviation, not a missing PLAN line, and the verdict must already warrant closing the task without the deviation. Before `ATTEST`, the reviewer supplies one bare line such as ``DEFECT-FILES: `tests/invoice.test.mjs`, `scripts/run-tests.sh` ``. List the files that need changing, not just the tests that expose a defect. Outside reproduction code bodies, exactly one line may mention `DEFECT-FILES`. Paths must be comma-separated and backticked, relative to the repo root, and name regular files tracked at the reviewed commit. Line references are stripped.

The tracker recognizes tests by its test-path matcher, including configured globs. A helper is a script invoked by a recorded check that counted at least one executed test and whose command explicitly starts a recognized test runner through the script. Reproduction rows do not establish helper status. An explicit plan `Product files:` entry overrides test or helper status for that file; a product directory also excludes non-test scripts under it from helper status. An unreadable or changed plan prevents helper classification. The tracker rejects a list containing product code or omitting product code named on the PLAN or ATTEST line.

Measured vetoes include a missing or `PROBLEM` integrity answer, a contradicted verdict, an unconfirmed twin or mutation claim, and a required reproduction without a pass on the reviewed head. Missing or `FAILS-OPEN` severity alone does not veto rule 5. If rule 5 applies, the tracker accepts the deviation, closes the task and records a `PH-n` known issue with the file list. Otherwise it applies the ordinary fallback rules. Unlike rule 5, rule 2 can close even an adverse verdict that would not otherwise close the task; in that case the tracker files remaining concerns as notes, not regression checks. Inspect `plan_hold_answer.hold.defect_files` for the list judgment (`files`, `accepted`, `why`); acceptance of the list alone does not mean the hold was accepted. See the [file classifier](../../plugins/spec-workflow/review-tracker/server/defect-files.mjs) and [rule 5 tests](../../plugins/spec-workflow/review-tracker/test/plan-hold-test-code.test.mjs).

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/plan-adherence-answer.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/plan-adherence-answer.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
Changing to `auto_policy` or `always_back` also answers existing holds. Changing to either of those or to `ask_timeout` can lift a pause taken for a plan hold; unrelated pauses stay in place. Decisions appear in lane history, task notes, the report's **Plan holds** section and the close result's `plan_holds`. See the [hold-policy definitions](../../plugins/spec-workflow/review-tracker/server/hold-policy.mjs) and [answer tests](../../plugins/spec-workflow/review-tracker/test/plan-adherence-answer.test.mjs).

## From a review finding to a regression check

With `repro_handoff` on by default, a `PARTIAL` or `NOT-FIXED` task attester can supply a new test file and its command. The tracker stores proposals on the task, not the lane. With citations enabled, proposals outside the task’s approved requirements can be filed as notes rather than checks; an adverse verdict can still finish the lane if all its blocks become notes, none is dropped as malformed, and no test-integrity flag is unanswered or says `PROBLEM`. This path still revalidates lane receipts. On monotonic builds with container reproduction validation, notes-only closure additionally requires a `PARTIAL` verdict, passing carried reproduction checks, current lane receipts, no blocked convergence, and earlier findings either absent or all answered FIXED.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/plan-adherence-edge-filing-boundaries.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/plan-adherence-edge-filing-boundaries.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
**Lane EDGE notes are not gate findings.** On a `plan_adherence` build, an eligible `REALISM: EDGE` block is filed as a task note even if it cites Stakes, even with `repro_citations: false`, and can be filed after `FIXED`. The note keeps the trigger and production signal; a valid Stakes quote is marked `cites_stakes`. An invalid Stakes quote does not earn that marker. On unflagged builds with citations enabled, an otherwise eligible block with a valid Stakes citation retains the Stakes exception and can become a check regardless of realism. A dropped or overflow block is not a filed note and cannot substitute for one at closure. A plan hold still takes precedence over notes-only closure. See the [EDGE filing tests](../../plugins/spec-workflow/review-tracker/test/plan-adherence-edge-filing-boundaries.test.mjs).

Those same monotonic container builds can close some `PARTIAL` verdicts as `accepted_on_unconfirmed`, without upgrading the attester's verdict to `FIXED`. Earlier findings must all be answered FIXED, carried verified reproductions must pass, current lane proof must qualify, and there must be no malformed blocks, contradictory verdict, or missing or problematic integrity flag. A new confirmed reproduction prevents this closure. Refuted proposals and eligible command- or test-shape non-runs can converge as notes; infrastructure failures and unresolved Stakes-cited proposals do not qualify. For example, if a receipt shows that a corrected invoice total is right and earlier findings are fixed, a remaining non-Stakes concern supported only by an eligible zero-test proposal can be filed as unconfirmed rather than becoming a regression check.

New rules-2 single-repo builds validate the stored test in the approved service on the reviewed head at `record_lane_attest`. Only a confirmed failure becomes an executor check; fix and merge replay the stored bytes and bind receipts to the environment, revision and attempt. Existing runs without container reproduction validation, legacy-rules runs, and workspace builds use the host lane runner before the next executor: only a demonstrated test failure is kept, not a timeout, infrastructure error, pass, or non-run. Edits and deletions of kept tests reach the next attester. These commands run without individual operator approval; disable handoff with `repro_handoff: false` if that trust is not appropriate.

The [tracker's `closeTask` handover](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L4839-L4862) preserves reproduction records when a task is replaced: `landed_by` and `superseded_by` move reproductions to the receiving task, while `on_base` and `waived` leave them on the closed task and report that they were not handed over. Moving a reproduction is not evidence that it ran: the successor keeps the existing record and its provenance (`moved_from`), with a new ID if necessary to avoid a collision. The same handoff moves filed reproduction notes. An operator can separately use `disposition_repro` to retire an active reproduction or supersede it with a distinct reproduction verified on the original reviewed source and in the same repository; the tracker checks the successor's stored bytes against its digest. With the default lifecycle, [`reproMergeRows`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L7943-L7973) selects verified reproductions on done tasks that passed in a lane being merged, already merged, or marked `superseded`. They become strict checks at this merge and subsequent merges. If the command overlaps with existing merge-check rows, **every** matching row keeps its identity but becomes strict and names the reproduction. `assign_wave_merge` snapshots the expected reproductions. At recording, a newly assigned lane's standalone reproduction row can be dropped if the branch is explicitly reported as conflicted or failed to merge and no other associated reproduction is required. Simply omitting the branch from the landing list does not waive the check. Missing required rows fail verification, as do missing merge-attempt receipts for container-validated reproductions. If an older assignment has no `repro_rows` snapshot, reassign and rerun the merge before recording it.

### Opt-in stored tests: `test_lifecycle`

The preceding every-merge regression rules describe the default (`test_lifecycle: false`). Spec Ralph passes `true` only for `--test-lifecycle on`. The setting is fixed at creation; resuming keeps the saved value, and older builds without it behave as off.

With the switch on, the harness stores reviewer tests in the run folder, inserts each test temporarily to run it alone, and removes it afterward. The test must demonstrate failure on the reviewed commit, even if a later lane starts elsewhere. For a pass, each originally failing case must pass by name; when the report has no names, it must show exactly one test and that test must pass. Exit zero alone is insufficient. The test runs on each try and after the other checks at the merge that lands the fix, including retries of that merge. A later wave does not rerun a settled test. A landing failure opens a repair task carrying the stored test, not an ordinary local check. Merge assignment refuses a lane with a commit containing the stored test. See the [two-wave lifecycle test](../../plugins/spec-workflow/review-tracker/test/lifecycle-build.test.mjs#L115-L153).

**Reliability warning:** the [Spec Ralph skill](../../plugins/spec-workflow/skills/spec-ralph/SKILL.md) documents KI-32 and KI-36: the opt-in path can record a stored-test pass even when it did not pass on committed code. Leave it off for builds whose result must be relied on.

**Host rows and container receipts are separate.** A standalone container-only merge row is emitted but not run on the host; the approved-service merge receipt decides it. A shared command can still have host rows for its other obligations, but a green host result does not replace container credit. Validation, fix, and merge produce separate receipts; the tracker rejects missing or altered receipt bytes and receipts bound to another revision or attempt. These reproduction receipts do not replace the ordinary claim receipts used at final close.

**What strict means for host rows.** In [check-delta.mjs](../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs), a passing reproduction row needs a successful command **and** a recognized positive executed-test count. In recognized Node TAP reports, a top-level `ok` or `not ok` just after an unindented `1..0` (with an optional intervening `# Subtest:` line) is a file entry, not a test. The adapter subtracts it even for wrapped commands and ordinary Node rows; without the structural marker, detection can depend on filename heuristics. Strict Go checks exclude cached results, including replayed verbose or JSON events, and a package footer without a count is insufficient. Strict counting excludes recognizable skips and pending tests, so all-skipped output such as an all-skipped `unittest` run cannot pass. If the count is unknown, emit a supported reporter summary. These host row adapters read test output. The separate Node reproduction verdict uses harness-collected TAP from the test runner, not console text, and does not credit file-level failures as failed test bodies. Missing or unusable runner evidence cannot earn credit. A wrapper that supplies its own Node reporter without a matching destination can conflict with the harness reporter options and prevent the runner from starting. Treat the reporter/destination mismatch as a non-run, not a reproduced failure. Ordinary host rows do not always apply the same Go and skip-counting rules, and static assertions do not require a test count unless converted to strict test rows by a shared reproduction command. For current handover and reporter limitations, see [Recovery](../operations/recovery.md#harness-realign-issues-signals-and-responses).

**Read the test count, not the file count.** For paired Vitest summary rows, the host adapter counts passed and failed tests from `Tests`, not passed files from `Test Files`. Skipped and todo tests do not count as executed. A behavioral or regression check with an unrecognized count cannot earn acceptance; a successful shell exit does not override a reported test failure. This output adapter is separate from structured deployment evidence, which checks each named file in JSON.

**Zero tests is not acceptance.** Without a qualifying reference-oracle report, a recognized zero-test Node report is rejected regardless of the check kind, including `static_assertion` and `manual_evidence`. The decision is based on the report text, so wrapping or relaying the report does not change the result. Static assertions that do not run tests do not normally need a test count; behavioral test rows do.

## Merge and review the landed revision

When all wave lanes are terminal, `assign_wave_merge` returns the [merge runner](../../plugins/spec-workflow/review-tracker/bin/wave-merge.mjs) command. It merges eligible done branches into an integration worktree, putting a repair before the branch it repairs and holding back branches with open repairs. `record_wave_merge` turns conflicts into repair tasks; non-conflict merge errors leave branches eligible for retry. AC checks wait until their delivering work has landed. The runner baselines repo-wide Verification before landing the first wave and reruns it on the merged revision, alongside applicable AC and local checks. A comparable, complete failure log with no new signatures relative to base is pre-existing (`pass*` in the report); new signatures can become a fix task. Timeouts or incomplete or incompatible evidence are not excused by delta, and AC checks are not baselined this way. When the tracker offers `retry_wave_verification`, launch the returned command and record the replacement merge result before opening the gate again. The tracker preserves the previous merge and gate records, clears their active records, and allows up to two retries in the same wave. Finish recording any in-flight gate reviews before retrying.

The assignment writes `merge-manifest.json` with setup, eligible lanes, and separate Verification, merge, and local check rows. Workspace manifests add each repository’s worktree, branch, and lanes. The tracker separately saves the attempt ID, obligation sequence, and required reproduction rows; editing the worker manifest does not change those recorded requirements.

A retry does not spend an implementation wave. If it fails on the same head with the same checks, exit codes and recognized failure lines, the tracker treats the failure as deterministic and opens repair work rather than offering another retry. Infrastructure errors do not trigger that shortcut.

**One repair can cover several failed checks.** When no verification retry is offered, `record_wave_merge` groups unowned failures on the same merged tree only when all rows for each command have equivalent, complete evidence in the same repository. This can include a Verification command and a local check with matching complete Node TAP logs after timing lines are removed. Refused delta comparisons, timeouts, non-runs, truncated logs, and infrastructure failures do not justify grouping across commands. A shared repair keeps every command as a separate check; fixing one does not satisfy the others.

**Deployment proof is separate from host checks.** `record_lane_iteration` collects proof for applicable checks on a host-pass lane result, with the task ID as fallback if there are no check-derived claims. `record_wave_merge` collects proof on the merged worktree for the applicable checks and ACs not still waiting for work, manual Verification items, and done or skipped plan tasks without a local check of their own, including steps covered only by a shared AC under current rules. It can run automatic checks after a clean merge with passing host checks; a comparable `pass*` does not prevent collection. Each recorder uses existing qualifying verified receipts and can start an approved deployment, run configured automatic checks for missing proof, and stop the deployment.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/finding-claim-replay.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/finding-claim-replay.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
**Replay the check, not the credit.** A finding check (`F-NNN`) or bare command claim (`check-<hash>`) without a configured automatic check or manual procedure needs a first receipt from `run_claim_check`. Once a recorded lane iteration or wave merge cites a verified receipt for that claim, a later recorder can replay its definition when proof is missing. It picks the newest eligible cited receipt for that claim, excluding reproduction receipts and, under rules 2, receipts from outside the pinned approved environment. An uncited receipt does not seed replay, and claims with manual procedures are never replayed. The replay runs in the same current-target deployment as configured automatic checks and produces a fresh receipt with `replayed_from` pointing to the prior ID. The prior receipt itself does not count on the new source. See the [finding-check replay tests](../../plugins/spec-workflow/review-tracker/test/finding-claim-replay.test.mjs).

A replay that produces a qualifying `blocked` receipt can fail a lane iteration under the rule below. At merge, a replay that does not verify refuses the merge record, naming the failed receipt and its replay origin rather than describing the check as never run. For a claim with no receipt, the refusal gives `start_deployment` first in `next_action`, before the claim checks.

On a host-pass lane, missing or otherwise unqualified proof can refuse recording without advancing the iteration. If every outstanding claim instead has a qualifying `blocked` receipt from a check that ran and failed, the recorder records a failed iteration. Missing manual proof takes precedence over that failure.

If a record call asks for manual evidence, use the **build run ID** with `start_deployment`: pass `lane_id` for the lane snapshot or omit it for the merged worktree. Use `run_claim_check` for the exact claim IDs the tracker names. For an ordinary assertion receipt, the targeted check must exit successfully and print its expected assertion as an exact stdout line. Recognized non-runs and reported test failures block that receipt even on exit zero. Baselined Verification uses its separate delta verdict. Stop the deployment with `stop_deployment`, then retry the blocked record call rather than relaunching the worker. The recorder stores accepted receipt IDs under `runtime_evidence`. Receipts are matched to run, target, deployed source, and (for rules 2) approved environment hash; a lane receipt cannot stand in for merge proof. Recording a lane `FIXED` verdict also revalidates its required and recorded claims on that lane. A structured manual procedure with `phase: "final"` must name an `artifact_path`; lane and merge recorders do not wait for it. Collect it on the final merged snapshot before requesting `complete`.

`open_wave_gate` targets the merged snapshot. Outside the fix-only override, under standard policy, a small or tests/docs-only diff can use the verify lane alone; conflicts, protected-path changes and unmeasurable diffs require full review. An unchanged wave with nothing to attest can skip review lanes, but still needs `record_wave_gate`. For a passing merge, the recorder revalidates any recorded merge receipts even on this path. If a gate run already exists, the wave records its standing verdict rather than opening the gate automatically; with no prior gate run, it records `OPEN` without a review. Drive the review run's `next_action`: reconcile structured reviews, cross-examine and adjudicate findings, and get carried fixes attested independently of the reporter. `record_wave_gate` can turn unresolved adopted MAJOR or CRITICAL findings into later work, optionally bundled with one owner per finding. A `finding_checks` command becomes a task check and, once fixed, a merge regression check.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/plan-adherence-gate-edge.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/plan-adherence-gate-edge.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
**Gate EDGE findings use reconciliation, not lane note filing.** On a `plan_adherence` gate, a Stakes finding rated `EDGE` can be mapped to a Stakes-classified `MINOR` entry with `downgrade_evidence`, or deferred with that evidence. On a runtime gate, deferral also needs a verified receipt for the lane-local claim on the current review target. Reconciliation retains the risk; an adopted entry that qualifies can be linked as a known issue rather than becoming a repair task. Merely labeling a Stakes entry `MINOR` does not qualify it. `EXPECTED` or unrated Stakes findings retain their protection, as do gate defects. Unflagged gates keep the Stakes protection even for `EDGE`. See the [gate EDGE tests](../../plugins/spec-workflow/review-tracker/test/plan-adherence-gate-edge.test.mjs).

### When a fix-only wave gets a focused gate

Spec Ralph requests `monotonic_gate: true` for every fresh build and stops before routing if the tracker does not echo it. Resumed builds keep the saved setting. The tracker copies it to the wave gate run.

A wave qualifies for the scope lock only if **every routed or merged task** is a gate-finding fix and an earlier recorded full gate reviewed the last wave containing non-fix work or followed it. A feature task routed but returned without landing still counts as non-fix work. With a non-empty measurable diff, a verify lane, and no escalation, `open_wave_gate` returns `gate_scope.fix_only: true` and runs only the verify lane, even at a policy boundary or above the standard light size cap. Conflicts, protected edits, unresolved reproductions or a replan streak can force full review; a missing verify lane, unavailable diff or missing qualifying full gate also forces full review. The reason is in `gate_scope.why`. An empty diff does not take the lock. For the lock's escalation check, eligible reproduction concerns already settled as notes and the replan streak of a done task accepted on an unconfirmed verdict do not escalate.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/monotonic-impl-fixlock.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/monotonic-impl-fixlock.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
The locked reviewer checks carried fixes and regressions in the fix diff. New MAJOR reports must identify their diff scope; new MAJOR coverage and outside-diff reports are refused except for Stakes or gate defects. Carried findings, in-diff regressions, CRITICAL findings, Stakes and gate defects can still block, subject to the EDGE Stakes exception above. Pure test hardening on a monotonic gate is non-blocking: for example, suggesting another assertion for an already passing and non-vacuous invoice total test does not open a new repair task when there is no demonstrated product or gate defect. Leave findings listed in `gate_status.capped_non_blocking` alone: `record_wave_gate` settles them under `capped_settled`, without adjudication or a new task. See [fix-lock tests](../../plugins/spec-workflow/review-tracker/test/monotonic-impl-fixlock.test.mjs).

### Replace an obsolete adopted finding check

Use `replace_finding_check` when the check no longer measures the adopted finding, not to waive it. Pass the build `run_id`, owning `task_id`, `finding_id`, current `expected_revision`, operator `reason` and `decision_ref`, and the `baseline_receipt` and `fixed_receipt` IDs. The tracker looks for receipts in the gate run and then the build.

- **After the gate settles:** show the defect on its original adoption source and a different observation on the current merged source. Alternatively, show the defect on the original base and the fix on the current merged source.
- **Before landing:** use the original-base baseline and a verified fix receipt on the last recorded head of the owning task’s latest lane. The owner’s executor and attester must be idle. An assigned but unrecorded merge blocks a swap.
- **After a failed merge, before its gate opens:** use the original-base baseline and current merged-source fix receipt only if this finding’s own non-deferred check failed in that recorded merge. Follow the tracker’s `retry_wave_verification` action when offered; the swap does not retroactively pass the merge.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/replace-finding-check-base.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/replace-finding-check-base.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
For the original-base route, use `start_deployment` with the **build run ID** and `base_sha`: the run base is allowed, and `task_id` also allows the base of a wave in which that task had a lane. Base deployments use detached worktrees, not the lane or integration checkout; stop them after collecting proof. Both receipts must be verified, use the same claim, service, argv and environment, and assert different exact lines for defect and fix. Rules 2 requires the pinned approved environment. The swap updates the runtime definition, local and regression checks, and any existing merge check (or adds one for a done task). See the [original-base replacement tests](../../plugins/spec-workflow/review-tracker/test/replace-finding-check-base.test.mjs).

### Attest a landed finding with merge evidence

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/gate-run-behind-merge.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/gate-run-behind-merge.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
**Deploy the right snapshot.** If `start_deployment` on the gate run says its review snapshot differs from the current merged wave, check the suggested `next_action`. If the newest wave has not merged, deploy a lane with the **build** run ID and `lane_id`; for gate review, record the merge first. If the wave has merged successfully but its gate has not opened, call `open_wave_gate` with the build run ID to advance the gate snapshot, then retry deployment on the gate run. If the recorded merge failed, use the build run ID to collect replacement evidence on the merged head or original base before retrying verification. If the snapshot still differs and you need only the merged worktree, deploy it with the build run ID and no `lane_id`. Those build deployments do not advance the review cycle. See the [stale gate deployment test](../../plugins/spec-workflow/review-tracker/test/gate-run-behind-merge.test.mjs).

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/reattest-carried-finding-receipt.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/reattest-carried-finding-receipt.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
`startDeployment` makes the wave gate inherit its `rules: 2` parent's approved recipe and pinned hash, even though the gate is a separate review run. A gate `FIXED` attestation can cite the build merge's `runtime_evidence[F-NNN]` instead of replaying the adoption command on the gate run and observing a different line. These are separate paths: build replay reruns a check that demonstrates the fix, while gate replay must show that the original defect observation no longer holds. `gateFindingCheck` in [review-tracker.mjs](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs) checks that the `E-` receipt belongs to the parent build, was recorded by a merge for that finding, is verified for that exact claim, and matches the gated source. For example, if `F-012` concerns a rounding error in an invoice total, the independent reviewer can cite the merge's `runtime_evidence["F-012"]` for the rounding check. A receipt for another invoice claim, a lane receipt, or a check run after the merge record was written does not substitute for it. If the baseline was itself taken on the fixed source, replay on that source cannot demonstrate a change. The refusal identifies the same-source baseline and, if available, names the merge-recorded finding receipt to cite instead. See the [carried-finding regression test](../../plugins/spec-workflow/review-tracker/test/reattest-carried-finding-receipt.test.mjs). If an earlier fix landed without the required receipt, the skill asks for an explicit operator ruling via `accept_fix`, not a fabricated attestation.

## Close and hand off

See [Build Evidence](build-evidence.md) for how the tracker classifies proof. The checks below determine whether the workflow can close.

[`completeBlockers`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L6944-L7014) serves both `impl_status` and `close_impl_run outcome=complete`. `earlyCompleteBlocker` catches publication holds and missing or outdated verification; `mainCompleteBlockers` checks the recorded merge, gate, and current integration state. A held lane also blocks completion as an in-flight lane. An earlier test-edit flag can still block a required contract clause at close even when the merge and gate passed; accepting the task is not a ruling on the flag. The latest wave must have a recorded, passing merge without conflicts, errors or deferred checks, and its gate must be `OPEN`. Open tasks, in-flight lanes, unresolved publication holds, or changes to obligations after merge assignment also block completion. The tracker revalidates the merge revision and check environments. Each Verification obligation must be verified or waived. Outside proposal-gate mode, a deferred finding linked as a known issue also blocks completion if its matching row is absent from the known-issues file on the merged revision.

**Completion rechecks proof, not just the merge's passing status.** It takes the latest qualifying receipt per required claim on the current merged revision and requires that receipt to be verified. Qualifying receipts must match the merged target and source and use the recipe approved now and pinned at creation. A later blocked or contradicted receipt for that claim on the same target and source supersedes an earlier verified one. The same guard revalidates **every claim recorded in the latest wave's merge evidence**, including claims outside the original plan coverage set. `record_wave_gate` also rechecks the evidence for a passing merge. For attended user-visible changes the skill calls for a QA pass on the merge worktree before close; the unattended path reports that interactive QA was not run.

Close returns the branch `spec-ralph/<slug>-<run8>/integration` and its head (one per repo in a workspace), plus `report.md`. In a single repo the report is `<repo>/.spec-ralph/report.md`. The skill hands off the branch and its log for local inspection: it does not merge it into the operator's checkout, push it or open a PR. `wave_cap` and `aborted` are distinct non-complete outcomes. If the operator wants more waves, use `set_wave_cap` **before closing** the run. It works even while paused, requires a reason, and accepts an integer from 1 through 50 no lower than the current wave. Changes are audited and raise the gate's cycle cap when needed; setting the same value changes nothing. Resuming via `create_impl_run` does not change the cap.

<!-- openwiki: broken internal link [../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs] file "../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs" does not exist. Fix the href or restore the target, then delete this comment. -->
For `rules: 2`, `proofSection` opens the report immediately after the title. **Not shown locally** lists all operator-given reasons separately (`none` if there are no reasons). If any Verification obligation is waived, the section also lists the verified Verification obligations separately. The **Criterion / Proof / Revision** table has one row per AC in plan order. It uses receipt IDs and the revision from the **last recorded merge** (all repo aliases and heads for a workspace), overlaid with any final manual receipts saved at successful close. It does not look up live receipts or fall back to an earlier wave's success. An excused AC shows `not shown locally: <reason>`; an AC without a recorded receipt reads `no proof recorded`. Both show `-` for the revision. Legacy reports omit `## Proof`. [proof-report.test.mjs](../../plugins/spec-workflow/review-tracker/test/proof-report.test.mjs) covers two-wave, workspace, excused, aborted, and legacy reports.

### Close is not a ship decision

`complete` certifies convergence. `wave_cap` requires the current wave to reach the saved cap and no lane to be in flight. `aborted` can stop a build before convergence and terminates running lane processes. A pause leaves the build open; it is not an abort. All close outcomes hand off local state without publishing.

For builds with `ship_decision: true`, before **any** close, file each `plan_hold_known_issues` entry once in the known-issues file, linking its `PH-n` and build ID. Mark the Trigger of new money, compliance, or trust and safety issues with the appropriate owner mark. The mark does not stop implementation. After `wave_cap` or `aborted`, report `not_converged`, `owner_questions`, and `pull_request.why`. **Did not converge** names outstanding work such as open tasks, failed checks from the latest merge, open findings, and unfulfilled contract clauses. It is not a report of every historical failure. See the [ship-record tests](../../plugins/spec-workflow/review-tracker/test/ship-record.test.mjs#L104-L147).

When `pull_request.decision_needed` is true, an attended session asks the operator and records their answer with `record_ship_decision` on the closed run. An unattended session leaves that decision to the operator. The tool records `open_pull_request` or `no_pull_request` with the decision maker and reason, plus any owner answers (`known_issue_id`, `ships`, `by`, `words`). To record `open_pull_request`, each marked issue needing an answer must have a latest `ships: true` answer, and hold-policy issues must be filed. The latest decision and latest answer per issue count; previous entries remain in history. This updates the report's **Pull request** section and does not open a PR, push, merge, or turn an unconverged close into `complete`. Earlier builds without `ship_decision` keep their original close rules.

### Build receipts and verification-map credit are separate

For attended QA, run any already credited verification-map feature that covers a changed flow against the merged head. A map `pass` covers that flow for QA; `product_defect` goes back to routing. Procedure drift, environment blockers, instance mismatches, and uncovered flows still need a browser pass. The build does not write, approve, or credit a map, and the map execution record is not a substitute for a required build receipt. See [Verification Maps](verification-maps.md).

## Focused regression tests

- The [single-repo build-loop test](../../plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs#L37-L66) routes and attests a task, merges it, records gate review, and checks that successful close writes a Proof section.
- The [plan-adherence build-loop test](../../plugins/spec-workflow/review-tracker/test/build-loop-plan-adherence-e2e.test.mjs#L37) exercises manual hold answers and refusal of automatic answers under `ask`.
- The [container-failure build-loop test](../../plugins/spec-workflow/review-tracker/test/build-loop-container-fail-e2e.test.mjs#L35) checks that passing host checks cannot mask a failing deployment check.
