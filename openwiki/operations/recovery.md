---
type: operations guide
title: Run Recovery and Operator Limits
description: Diagnose blocked reviews and builds from tracker state and worker artifacts, recover without losing evidence, and know when unattended dispatch needs an operator.
tags: [recovery, operations, tracker, unattended builds]
verified:
  - by: openwiki/0.9.0
    at: 2026-11-26T19:28:40.996Z
sources:
  - id: openwiki-source-09160a15c85836458c6d2077
    resource: repo://.claude-plugin/marketplace.json
  - id: openwiki-source-1332e69e0f042bbcb7f49fb1
    resource: repo://.claude/specs/harness-realign.known-issues.md
  - id: openwiki-source-db1a3dcf4a011d7372a37d95
    resource: repo://docs/plan-format.md
  - id: openwiki-source-0827c488c34d6fa3e79dff8d
    resource: repo://docs/reliability.md
  - id: openwiki-source-097bc59f6e3da0207b021839
    resource: repo://plugins/spec-workflow/.claude-plugin/plugin.json
  - id: openwiki-source-559d848f779d36a3516345c2
    resource: repo://plugins/spec-workflow/review-tracker/bin/approve-environment.mjs
  - id: openwiki-source-0e11e55bb7db61651accf866
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-delta.mjs
  - id: openwiki-source-9028d8f7b5a1959c522e724c
    resource: repo://plugins/spec-workflow/review-tracker/bin/decider.mjs
  - id: openwiki-source-064d3bba44cc671e44ea92f2
    resource: repo://plugins/spec-workflow/review-tracker/bin/dispatch.mjs
  - id: openwiki-source-42f793cd665ef55d39602bce
    resource: repo://plugins/spec-workflow/review-tracker/bin/lane-iter.mjs
  - id: openwiki-source-d452916963a23b948b5336b8
    resource: repo://plugins/spec-workflow/review-tracker/bin/ready-time.mjs
  - id: openwiki-source-493013bb844a0353f5b9c092
    resource: repo://plugins/spec-workflow/review-tracker/bin/wave-merge.mjs
  - id: openwiki-source-ea57da556d8819aa6b4311b6
    resource: repo://plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md
  - id: openwiki-source-e579b167d76480c324eee9e3
    resource: repo://plugins/spec-workflow/review-tracker/server/env-preflight.mjs
  - id: openwiki-source-2aa3f04b18c443c70a627a36
    resource: repo://plugins/spec-workflow/review-tracker/server/environment.mjs
  - id: openwiki-source-02f8dcdd9f8f39ae4a2ff2a8
    resource: repo://plugins/spec-workflow/review-tracker/server/gate-model.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-0386384cb3674e9177261ef6
    resource: repo://plugins/spec-workflow/review-tracker/server/orbstack.mjs
  - id: openwiki-source-939c9b54d2b6526967de4edd
    resource: repo://plugins/spec-workflow/review-tracker/server/orchestration.mjs
  - id: openwiki-source-3070bbb328cdc92cffc517bd
    resource: repo://plugins/spec-workflow/review-tracker/server/ready-time.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-7901cde0abce7b014956c7d1
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployment-gate-run.test.mjs
  - id: openwiki-source-605e254ad7fab76e8d564446
    resource: repo://plugins/spec-workflow/review-tracker/test/approved-deployments.test.mjs
  - id: openwiki-source-842d8e7fe059b7c471220a0b
    resource: repo://plugins/spec-workflow/review-tracker/test/builds-on-invalid-declaration.test.mjs
  - id: openwiki-source-867376aa25d14fa93130dea5
    resource: repo://plugins/spec-workflow/review-tracker/test/cap-rule.test.mjs
  - id: openwiki-source-9f5e78eea8f3cc60012380f9
    resource: repo://plugins/spec-workflow/review-tracker/test/dispatch.mjs
  - id: openwiki-source-e36eca066bfa699c6ef6f886
    resource: repo://plugins/spec-workflow/review-tracker/test/env-preflight-stop-retry.test.mjs
  - id: openwiki-source-1f104322a1aaf33199c6e7f7
    resource: repo://plugins/spec-workflow/review-tracker/test/environment-secret-dockerfile.test.mjs
  - id: openwiki-source-1e4dfe3a9f6e77e8bed6e91d
    resource: repo://plugins/spec-workflow/review-tracker/test/gate-finding-check-claim.test.mjs
  - id: openwiki-source-808023d59e923de956807c2c
    resource: repo://plugins/spec-workflow/review-tracker/test/guard-stage-output-pin.test.mjs
  - id: openwiki-source-8109aa153be36f59790ef623
    resource: repo://plugins/spec-workflow/review-tracker/test/no-property-pins.test.mjs
  - id: openwiki-source-2edce2a86f90b4c3213349f4
    resource: repo://plugins/spec-workflow/review-tracker/test/node-tap-failed-file-entry.test.mjs
  - id: openwiki-source-d3e64a8b338eb3c5b1dc5667
    resource: repo://plugins/spec-workflow/review-tracker/test/npm-extensionless-zero-test.test.mjs
  - id: openwiki-source-44352a9171d9299e62b51eb2
    resource: repo://plugins/spec-workflow/review-tracker/test/npm-untagged-zero-test.test.mjs
  - id: openwiki-source-bc86c7a63b5a441fea61ce62
    resource: repo://plugins/spec-workflow/review-tracker/test/orbstack.mjs
  - id: openwiki-source-a013ab626b658be44cc0c0a2
    resource: repo://plugins/spec-workflow/review-tracker/test/proof-report.test.mjs
  - id: openwiki-source-80e52fba71642617a44bcb2f
    resource: repo://plugins/spec-workflow/review-tracker/test/reliability.mjs
  - id: openwiki-source-2df56fc759ad4e01eed30c27
    resource: repo://plugins/spec-workflow/review-tracker/test/remote-ref-repeat.test.mjs
  - id: openwiki-source-886a34dc9e6c486a418ec29f
    resource: repo://plugins/spec-workflow/review-tracker/test/remote-ref-scope.test.mjs
  - id: openwiki-source-b1eecab8ba5414fcec62697f
    resource: repo://plugins/spec-workflow/review-tracker/test/repro-handover.test.mjs
  - id: openwiki-source-9930e00e890de0ae5f23e8e0
    resource: repo://plugins/spec-workflow/review-tracker/test/repro-merge-go-unknown-count.test.mjs
  - id: openwiki-source-c38288e5129ee5cd4be7a080
    resource: repo://plugins/spec-workflow/review-tracker/test/skill-text-negated-rules.test.mjs
  - id: openwiki-source-4e65d285e26199fb464ec034
    resource: repo://plugins/spec-workflow/review-tracker/test/step-clip-whole-lines.test.mjs
  - id: openwiki-source-183506df03d580fe097703fa
    resource: repo://plugins/spec-workflow/review-tracker/test/tlc-live.sh
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-26c0a8a17e67aec4c8b9a443
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
generated: { by: "openwiki/0.9.0", at: "2026-11-26T19:28:40.996Z" }
---

Start with the run ID and the tracker that owns it. **A worker finishing is not the same as the tracker recording its result.** Conversely, an open run is not evidence that a worker is still alive. Read both before relaunching anything; use the tracker tools to change state, not edits to `tracker.json` or its indexes.

## Find the authoritative next step

| Run | Read | What to do with it |
| --- | --- | --- |
| Plan review or linked build-gate review | `status {run_id}`, `next_action {run_id}`, and `gate_status` | `status` shows the cycle, lanes, pending work and findings. `next_action` separates calls ready now from workers to wait for and their record calls. Follow it again after every record. A returned structured review can still hold the gate until `reconcile_review` settles its findings or corrects its receipt. |
| Implementation build | `impl_status {run_id}` | Read `status`/`outcome`, `pause`, `unattended`, tasks and dependencies, lane status, current wave, integration heads and `gate_run_id`. `next` is the human-readable recovery sequence; `next_actions` parses callable hints into `{tool, args, mechanical, why}`. A bare wait has no structured action. `mechanical: false` means judgment or model work is needed, not necessarily a human. |

For a build gate, use the **gate run ID** with `next_action` and the **build run ID** with `open_wave_gate`/`record_wave_gate`. If an earlier attempt left a gate cycle partly done, pick up the existing cycle rather than creating another review. See [Plan Review](../workflows/plan-review.md), [Build Waves](../workflows/build-waves.md), and [Tracker Runtime](../architecture/tracker-runtime.md).

Use `list_runs` to check the ID and `server_version`. The current skills require tracker **1.26.0** (plugin **0.22.0**); if an installed plugin was updated but the active session reports an older or absent version, start a fresh session before creating a run. New builds use rules 2 and approved-environment proof; existing builds resume under their saved rules. In a [workspace](../workflows/multi-repo-builds.md), `.spec-ralph/state.json` locates runs and shows repo claims, but the run's own `tracker.json` wins if the two disagree.

**Check worker evidence in the paths returned by the tracker.** A lane with saved `status: running` may report `starting` (up to two minutes before a process record appears), `running`, `finished_unrecorded`, or `interrupted`. Check `procs`, the assigned attempt's `lane.pid` and executor process record, `result.json`, `executor.out`, and setup/check logs. Wait while the worker is live. Record a usable result with `record_lane_iteration`; a stale or malformed result or one reporting a runner-level error is not a completed iteration. For an attester, inspect `lanes[].attest.output_file` for its `ATTEST` verdict (and flag answers); for a merge, inspect `waves[].merge_assigned` for `merge.pid`, `result.json` and `wave-merge.err`. An assigned merge with a runner error is reassigned after fixing the cause, not recorded as failed verification. Attempt IDs, result hashes and timeout reasons preserve which result was used; a missing or mismatched previous recorded result stops the next assignment rather than silently dropping context.

For a timeline rather than live liveness, run the read-only `node plugins/spec-workflow/review-tracker/bin/ready-time.mjs <tracker.json | run-dir> [--json] [--now <iso>]`. It separates worker time from ready time waiting on orchestration, a decision, or a pause; the gap from output completion to recording can be ready time. It reads explicit intervals, derives them from legacy events, or combines both. A lane waiting while a sibling works is not added to wall-clock idle time. If a successful tool response says capture is degraded, use `retry_experiment_capture`, even after close; do not replay the committed mutation. See [Experiment Capture](experiment-capture.md).

## Choose the smallest recovery

- **Resume the same review** with `--resume <run_id>` and its saved roster; continue the current cycle. **Restart a review** only after authorized `close_run`, then use `create_run carry_from=<closed run_id>`. This starts a new cycle sequence with the old ledger's IDs, dispositions, attestations and notes. Open carried findings still hold the gate but don't count as new discoveries. This isn't an implementation restart, and variant-scoped campaign runs cannot carry a ledger.
- **Resume the same build** from `impl_status`, or let `create_impl_run` find the open run for the same plan, target and plan hash. A changed plan hash needs a deliberate close and fresh build, not a carry-forward tool. Resume doesn't replace the gate roster or saved executor timeout; use `assign_lane_iteration.executor_timeout_sec` with `executor_timeout_reason` for an audited, single-attempt override. A recipe changed and approved with a new hash also requires a new rules-2 build; restore the original approved recipe to continue against its pinned environment.
- **Pause to stop new assignments**, not to kill workers. `pause_impl_run {run_id, reason}` blocks routing, lane/attest/merge assignment, verification retry and opening the build gate. Recording, `reset_lane`, task resolution and close remain available. The linked review's own `assign_task` is not covered by the implementation pause. Fix the cause, then use `unpause_impl_run` and re-read status.
- **Reset a lane** when its worker is interrupted or must be stopped. `reset_lane` signals the recorded runner and executor groups after start-time checks, then escalates; reassignment reuses the worktree and iteration number. A finished usable result must normally be recorded instead. If a configured TypeSafe/Jev pass is what refused the record, retry it or, only on the operator's decision to skip, record with `jev: false` and `jev_skip_reason`; the deterministic heuristic still feeds flags to the attester. Resetting between iterations (`checking`) or while `attesting` returns the task to routing, keeps its branch, and stops accepting the old attestation. It does not imply that an attester process was killed.
- **Replan repeated findings**, not every red check. `replan_after` defaults to two recorded PARTIAL/NOT-FIXED attestations since the task's last FIXED, including across lanes (`0` disables the signal). Read `impl_status.replan`, the earlier attestations and the reviewed diff. Describe the common behavioral rule in the next assignment's `operator_note`, including where else to audit it; this waives no checks. For a returned task, route it first. A replan-marked assignment or routing candidate requires judgment.
- **Retry verification, not implementation**, when `next` calls for `retry_wave_verification`. It preserves the previous assignment, merge and gate evidence and returns a command to rerun required checks on the current integration revision without allocating another implementation wave. There are two retries per wave; finish recording in-flight gate work first. A changed revision or environment can make earlier receipts stale. After exhaustion, follow the reported repair or abort path. Checks handed over by `resolve_task`, including `on_base` checks, still need merged verification; a merge-only wave can do that when no task remains to route.

## Remote holds and cleanup

The tracker observes every ref at fetch URLs and distinct push URLs; it does not fetch to make the attribution. In 1.26.0, a diff unrelated to the run is recorded as `external_movement`, reported, and does **not** hold the wave. A run-namespace match, an old or new run commit, or a new commit already in this clone and outside the run base can produce `possible_publication`. That last rule can catch a previously fetched commit or a local side branch. An unreadable remote (`verification_unavailable`) or an uncertain change without a per-ref diff still holds. Neither the pre-push safeguards nor remote observations prove that a full-shell worker never published.

Inspect `remote_incidents`, the before/after evidence in `remote-refs/<sha256>.txt`, and the actual repo/ref. An operator resolves an incident with `resolve_remote_hold {run_id, incident_id, resolution, evidence}`: use `external_movement` for supported attribution, `verification_restored` for a readable remote consistent with the pre-outage evidence, or `acknowledged_publication` to retain publication risk explicitly. Then continue the same run. Only older builds that were **closed solely for remote-ref movement** use `resume_remote_held_run {run_id, evidence}`; it preserves closure history and refuses a conflicting open build or an independently closed linked gate.

**Keep cleanup bounded to this run.** `close_impl_run` writes the report, attempts linked-gate closure, closes run-owned Rex tabs and cleans up tracked runtime deployments; check `runtime_cleanup` for failures and use `stop_deployment` on the reported run/deployment. `aborted` stops the recorded live lane groups, not arbitrary shell processes. Close does not publish or dispose of the integration branch or build worktrees. A new build can refuse on earlier same-plan worktrees and report their paths and dirty state. Inspect those exact paths, preserve needed work and evidence, and leave removal to the operator. Do not prune unrelated worktrees or delete tracker artifacts to clear a refusal. For a dead review index entry whose tracker is genuinely missing (`ENOENT`), `close_run` has a special index-only cleanup; it is not a way to reconstruct state. Preflight removes its own temporary worktrees and stops its temporary deployment. If that stop fails, keep the reported run/deployment IDs and retry `stop_deployment`; don't tear down an entire Compose host.

## Unattended dispatch: who takes the decision?

`node plugins/spec-workflow/review-tracker/bin/dispatch.mjs --run <run_id>` is an MCP stdio client, not a second tracker or a model. It uses `--state-dir`, then `REVIEW_TRACKER_STATE_DIR`, then the launcher default (`${XDG_STATE_HOME:-~/.local/state}/review-tracker`). Authorization is saved on the run (`create_impl_run` with `unattended: true`, or `set_unattended`); the CLI command itself gives no authorization. The dispatcher rechecks open/unpaused/authorized state on each round. It takes an exclusive `dispatch.lock` in `output_dir`, replaces a stale local holder, and refuses a live holder or a lock from another host. The lock coordinates dispatchers, not every possible operator session. Start only on the operator's Go. While dispatch is driving, inspect status or pause it rather than competing for mutations. Keep the host awake for unattended work (on macOS, the skill suggests `caffeinate -i`).

```mermaid
flowchart TD
    Read["Read impl_status"] --> Allowed{"Open, authorized and unpaused?"}
    Allowed -->|No| Stop["Stop and report why"]
    Allowed -->|Yes| Human{"Remote hold or non-complete close?"}
    Human -->|Yes| Stop
    Human -->|No| Judge{"Decision pending?"}
    Judge -->|No| Ready{"Mechanical action ready?"}
    Ready -->|Yes| Act["Call tracker and launch assigned worker"]
    Act -->|State advanced| Read
    Act -->|Refusal or unchanged actions| Stop
    Ready -->|No| Worker{"Worker live or starting?"}
    Worker -->|Yes| Read
    Worker -->|No| Enabled{"Decider enabled and within cap?"}
    Judge -->|Yes| Enabled
    Enabled -->|No| Stop
    Enabled -->|Yes| Session["Run one headless decision session"]
    Session --> Same{"Same decision left twice?"}
    Same -->|Yes| Pause["Pause run and exit with code 2"]
    Same -->|No| Read
```
*Dispatcher decision flow: tracker state controls each round; the dispatcher takes routine actions, the decider handles eligible judgment, and operator-only stops stay outside both.*

The mechanical calls are `route_wave` with explicit candidates and the assign/record pairs for lane iterations, attestations and wave merges. Assignments return commands; the dispatcher launches detached workers, waits on their process/output evidence, and records against the same assignment. Restarting dispatch can pick up an assignment that a previous dispatcher or interactive session already launched. `--dry-run` previews without writes, `--once` takes a bounded mechanical tick without a decider, and `--no-decider` hands decisions back to a session. `--max-actions` bounds mechanical calls, not how long an already detached worker can run.

By default a decision starts a **paid** `claude -p` session in the repo or workspace. It loads this checkout's plugin and uses the same state directory. It can drive a gate (including foreground gate reviewers, reconciliation and recording), replan, recover a vanished worker or transient merge, make a routing proposal, or close as `complete`. The dispatcher makes no tracker calls while the session runs; after it exits, it can launch newly assigned build workers the session left unstarted, provided dispatch is still authorized and unpaused. A remote hold, a non-`complete` close, an existing pause, revoked authorization, or the session cap stops dispatch rather than going to the decider. The skill also tells the decider to pause instead of waiving checks, forcing a held gate or changing caps. Those instructions and CLI denials are guardrails, **not a shell sandbox**.

Inspect `dispatch-stop.json`, `dispatch.log`, and `decider-<n>.prompt.md` / `decider-<n>.log` beside the run output. Exit `3` means unauthorized; `2` indicates error or no progress; `0` can mean a normal stop with work still pending. Two consecutive sessions leaving the same decision pending cause `pause_impl_run` and exit `2`; partial gate work, failure or timeout can count as no progress. Diagnose the log, continue manually or unpause and restart. The default cap is 30 sessions per run (numbered logs carry the count across restarts), with 3600 seconds per session and an optional per-session `--decider-budget-usd` for the default command. There is no whole-run spending cap; gate reviewers cost separately. `--decider` or `SPEC_RALPH_DECIDER` can replace the command. A timeout or dispatcher stop signals the decider process group, not the detached build workers.

The [tracker's release notes on limits](../../plugins/spec-workflow/review-tracker/KNOWN-ISSUES.md) document unverified live headless CLI and multi-repo behavior. The [dispatch fixtures](../../plugins/spec-workflow/review-tracker/test/dispatch.mjs) use fake deciders and workers for full closure, takeover, revocation and no-progress stops, not paid sessions. The [reliability fixtures](../../plugins/spec-workflow/review-tracker/test/reliability.mjs) cover interrupted attempts, same-revision retries, legacy remote aborts and outages. Watch initial live runs; unattended completion skips browser QA and must say so. Try the user-visible flows before merging. Attester-written reproduction commands run without separate approval in a lane worktree; for a new run, disable handoff with `repro_handoff: false` if that trust is unacceptable. The same tracker issue file documents Rex-specific limits: for example, closing a live lane pane early kills the lane, and Grok/Muse live lanes without a Stop-hook answer may wait for exit or timeout.

## Harness realign issues: signals and responses

The [harness issue ledger](../../.claude/specs/harness-realign.known-issues.md) is historical as well as operational. The responses below use existing workflows; the ledger's “Fix if it happens” column is often a proposed code change, not a recovery command.

| ID | Signal and supported response |
| --- | --- |
| KI-1 | An unrelated ref containing the run namespace as a substring can raise `possible_publication`. Inspect the ref and both commits; resolve as `external_movement` only with evidence. |
| KI-2, KI-46 | A lane-pass reproduction can fail merge verification if no adapter reads the runner's test count. A non-verbose `go test` package footer is not a count for a strict row. Use supported, actual test-count output such as `go test -v` or `go test -json`; don't re-tag a test as static. |
| KI-4 | The diff-scope cap exception combines global `cycle >= 2` with the variant-aware cap counter. At a variant boundary, compare both counters and inspect `gate_status`; do not force a held gate to compensate. |
| KI-5 | The lane runner excludes declared secret paths from **its own** staging even if a lane un-ignores them. This does not make arbitrary executor commits safe. If a declared secret path appears in the integration diff, stop before publication, investigate and rotate exposed values as appropriate. |
| KI-6 | Setup/tool output can contain a secret value a command printed; excluding secret files from snapshots does not scrub logs. Avoid printing values and restrict access to affected artifacts. |
| KI-8 | Publishing, deleting, then recreating a run ref at the same commit can reuse a previously resolved snapshot-pair incident. An empty `remote_holds` list is not proof the ref wasn't recreated. Check actual remote history before proceeding. The repeat-ref test covers a different case: an earlier external change can become a hold once its commit is local. |
| KI-10 | At an OPEN cap-exception gate, the `next_action` close reason can omit `not_blind_reviewed` findings. Read `gate_status` and explicitly name them in the approval record; `gate_at_close` preserves the list. |
| KI-11 | A relative Dockerfile under an **absolute** local build context can escape the declared-secret reference check during approval. Inspect the resolved Dockerfile path before approving; use a repo-relative context and keep the Dockerfile separate from secret files. The relative-context regression does not cover the absolute case. |
| KI-12 | `approve-environment` can report success even for a tracked recipe: an exclude rule does not untrack it. Check `git ls-files` and `git check-ignore`; have the operator remove it from the index while retaining the local file, verify it is ignored, and preflight again. |
| KI-15, KI-19 | `guard-record` uses the last exact-slug match in the provided tracker file. It can judge the wrong build or say “has no build” on a non-normalized slug or a later tracker. Use the archived tracker of the intended complete build and its saved slug; confirm the matching spec and issue first. |
| KI-16, KI-17 | Guard recording is not a general Markdown-table or TLA parser. It rewrites the last pipe-delimited cell and can misread escaped pipes there; a blank/unindented continuation can truncate the printed invariant. Check the selected row, recorded status and full `Rules.tla` before relying on the guard summary. |
| KI-21 | Workspace preflight sets up each repo as its temporary worktree is made; early setup/tool commands can fail reading a later repo through `$SPEC_RALPH_WS` even though the merge works. Make preflight setup self-contained and keep the cross-repo check at merge; rerun preflight. |
| KI-22 | Overlapping preflights can leave an older pass written after a newer refusal. Serialize preflights for intersecting repos and require a fresh pass before creation. |
| KI-32 | Exact `Builds on:` matching can refuse a directory only implied by a dependency's `Files:`, a `path:line` citation or bold `nothing (new)`. Cite the actual backticked file or use plain `nothing (new)`; preview and get the corrected plan approved. |
| KI-35, KI-37 | Malformed `Files:` text can still influence stored routing or tamper declarations despite a warning. A long single step line can be dropped by whole-line clipping, leaving little prose in a prompt. Use valid repo-relative paths, wrap long prose, and preview before approving. |
| KI-38 | A comment immediately after `)` can trigger the `tlc-check.sh` refusal despite being a comment. Put it on its own line or remove it; move real property checks to `spec-guard`. |
| **KI-42** | Host checks pass in `result.json` but fail in the approved environment (the recorded example was Node 26 on host vs Node 22). `record_lane_iteration` refuses without verified receipts, yet `reset_lane` refuses the finished iteration. With dispatch stopped, **relaunch the same assigned iteration and call `reset_lane` while it is in flight**, then reassign through the tracker and fix the environment-sensitive check. Don't fabricate a receipt or change the approved recipe just to get a pass. |
| KI-47 | The plan-format proof example can differ from the generated `## Proof` section. Read the actual report's revision, receipt and “Not shown locally” entries; don't infer failure from the layout. |
| KI-49 | Handover moves reproductions to a replacement task but can keep duplicate files; handing one to a task already done does not guarantee it ran. Check the Reproductions section and make sure the intended regression is a verified merge check before relying on it. |
| KI-52 | Manifest/marketplace text still advertises property pins; the live OrbStack case label for another claim does not isolate that refusal. Use current rules-2 workflow docs and the focused claim-mismatch test, not those labels. |
| **KI-53** | Two distinct false greens remain possible: a Node test explicitly tagged `static_assertion` can be credited even with executed count zero, and an extensionless reproduction can be credited if its file-only output is a bare relative entry such as `ok 1 - unit` with no preceding `1..0`. Use a behavioral/regression tag for tests, conventional test-file extensions, and confirm a real test body ran. Current tests **do** reject untagged npm-wrapped file-only Node TAP with the structural marker, the absolute-path extensionless TAP shape, and ordinary zero-test merge reproductions the parser recognizes. Those are not the two KI-53 shapes. |
| KI-54 | A genuine top-level Node TAP test titled like an absolute path (e.g. `/api/users`) can be treated as a file entry and wrongly refused. Rename the test title so it isn't a bare path. |

**Historical entries now covered or narrowed.** KI-3's substring refusal is replaced by a checker-name boundary match (KI-38 remains). KI-13 canonicalizes secret paths; KI-18 requires `base_branch`; KI-23 places secrets again after each lane worktree preparation. For KI-14, build approval/preflight and the approval CLI now share the approval-directory resolver even on direct launch; the direct server's default **run index** directory still differs from the launcher, so explicitly align `REVIEW_TRACKER_STATE_DIR` when switching entrypoints. KI-50's untagged npm wrapper is inferred from recognized Node report output and the tested file-only TAP shape is refused. The ledger marks KI-29 (workspace gate environment hash), KI-30 (missing-proof report), KI-31 (invalid `Files:` warning rather than refusal), KI-40 (legacy resume test), KI-41 (test paths) and KI-51 (all rows sharing a reproduction command become strict) fixed. The old tracker reliability notes about *no* reproduction handover or *no* merge executed-count check are superseded; KI-2, KI-49 and KI-53 describe narrower limits.

**Validation notes, not run blockers.** KI-7 is missing live checker evidence; run `zsh plugins/spec-workflow/review-tracker/test/tlc-live.sh` with Java and the checker jar for that attestation. KI-9, KI-20, KI-24–KI-28, KI-33–KI-34, KI-36, KI-39 and KI-43–KI-45 describe test coverage, fixture fidelity or timing, not failures an operator must clear to resume a build. In particular there is now a focused cap-rule suite and a skill-text negation regression; neither means all generated cap paths or all rule permutations are covered. KI-48 concerns test invocation from the tracker subdirectory; run the mutation tests from repository root. Don't use a green suite as a substitute for the live evidence of the run you're recovering.
