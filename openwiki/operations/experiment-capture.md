---
type: operations guide
title: Experiment enrollment and capture
description: Enroll workflow runs in opt-in capture, repair interrupted archival writes, and export archived evidence with or without revision histories. Record observations and use the archive for independent scoring and descriptive study analysis.
tags: [experiments, measurement, review tracker, recovery, evaluation]
verified:
  - by: openwiki/0.11.0
    at: 2027-01-02T08:11:11.057Z
sources:
  - id: openwiki-source-0ab62a3d1e78887e3b5ee4ff
    resource: repo://docs/experiments.md
  - id: openwiki-source-0614cf023ce19ea4a6be92ba
    resource: repo://docs/reliability-and-effectiveness-plan.md
  - id: openwiki-source-093af4193a5c936fdda0e261
    resource: repo://plugins/spec-workflow/review-tracker/bin/experiment.mjs
  - id: openwiki-source-fca918fe3996ebc9dd969a7e
    resource: repo://plugins/spec-workflow/review-tracker/bin/review-tracker.sh
  - id: openwiki-source-5c3b0c63570b03fcee63fd5e
    resource: repo://plugins/spec-workflow/review-tracker/bin/study-analyze.mjs
  - id: openwiki-source-c38ff93ff57e0c0e713d735b
    resource: repo://plugins/spec-workflow/review-tracker/bin/study-candidate.mjs
  - id: openwiki-source-3d740f1a6105c92219473f2b
    resource: repo://plugins/spec-workflow/review-tracker/bin/study-packet.mjs
  - id: openwiki-source-8eb7711e1f565feefc383dc0
    resource: repo://plugins/spec-workflow/review-tracker/bin/study-roster.mjs
  - id: openwiki-source-a52ddef1f895d4d12ea7b35f
    resource: repo://plugins/spec-workflow/review-tracker/bin/study.mjs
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
  - id: openwiki-source-2c3117895af03a973b245392
    resource: repo://plugins/spec-workflow/review-tracker/server/executor-guidance.mjs
  - id: openwiki-source-ed28d75329aaddb150e824e5
    resource: repo://plugins/spec-workflow/review-tracker/server/experiment-export.mjs
  - id: openwiki-source-e187f8ea46873133b4b7ee55
    resource: repo://plugins/spec-workflow/review-tracker/server/experiment.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-b7fefb9b3ee69b2c9c7b4e3e
    resource: repo://plugins/spec-workflow/review-tracker/test/study-cli.test.mjs
  - id: openwiki-source-a1ba83dad1c342147092f396
    resource: repo://plugins/spec-workflow/skills/spec-flow/SKILL.md
  - id: openwiki-source-23d65fa44eb076b792ff6ab9
    resource: repo://plugins/spec-workflow/skills/spec-pr-review/SKILL.md
  - id: openwiki-source-8b189db4d3651f20a30b25df
    resource: repo://plugins/spec-workflow/skills/spec-ralph/SKILL.md
  - id: openwiki-source-e45e98009bb12669bb16aece
    resource: repo://plugins/spec-workflow/skills/spec-ralplan/SKILL.md
generated: { by: "openwiki/0.11.0", at: "2027-01-02T08:11:11.057Z" }
---

# Experiment enrollment and capture

`--experiment <manifest.json>` measures a workflow without authorizing or changing it. The live tracker still owns routing, gates and run outcomes; normal stage approvals and paid-call limits still apply. The archive records what happened. An `arm` labels the assigned workflow and `workflow` describes the intended settings; neither configures the run. Use the normal, approved stage options to execute the assignment. If the assigned settings are unsupported, report the blocker rather than silently substituting another workflow. Enrollment is not build proof: an enrolled build still needs the same local verification receipts for `complete` as an unenrolled build. Stage checkpoints record lifecycle events, not receipt verdicts or measured operator time. See [Spec Lifecycle](../workflows/spec-lifecycle.md), [Build Evidence](../workflows/build-evidence.md), and [Tracker Runtime](../architecture/tracker-runtime.md).

```mermaid
flowchart TD
    Protocol["Study protocol and task blocks"] --> Roster["Frozen assignment roster"]
    Roster --> Manifest["Frozen episode manifest"]
    Roster --> Candidate["Candidate preflight"]
    Candidate -.-> Build
    Roster --> Packet
    Roster --> Analysis
    Manifest --> Review["Plan review run"]
    Manifest --> Build["Implementation run"]
    Manifest --> PR["Standalone PR review run"]
    PR --> Queue
    Build --> Gate["Wave gate review run"]
    Review --> Queue["Live tracker commit with pending snapshot"]
    Build --> Queue
    Gate --> Queue
    Queue --> Drain["Drain capture queue"]
    Review --> Companion["Companion output files and stderr telemetry"]
    Build --> Companion
    Gate --> Companion
    PR --> Companion
    Companion -->|Copy referenced files when available| Drain
    Drain --> Archive["Episode archive: snapshots, blobs, observations"]
    Drain --> Fail["Degraded capture"]
    Fail --> Retry["Retry capture by run ID"]
    Retry --> Drain
    Manifest --> Archive
    Checkpoints["Stage and operator observations"] --> Archive
    Archive --> Reader["Read snapshots and normalize calls using archived stderr"]
    Reader --> Export["CLI export with omission counts by default"]
    Reader --> Full["CLI export with full histories when requested"]
    Archive -->|Implementation evidence| Packet["Blinded evaluation packet"]
    Packet --> Scorer["Independent evaluator"]
    Scorer --> Binding["Validate against rebuilt packet"]
    Archive --> Binding
    Binding -->|Append external observation| Archive
    Archive --> Analysis["Descriptive analysis by assigned arm"]
```
*Figure: The v2 roster freezes assignments. The tracker snapshots recorded workflow state and copies available companion files as evidence. Export derives calls from those snapshots and captured stderr, not from live provider sessions. Retry drains saved snapshots without replaying workflow actions, and bound evaluations return as observations, not gate decisions.*

## Enroll before starting

1. Write a protocol JSON outside the task's tracked source. Include `study_id`, `task_id`, `arm`, `hypothesis`, `primary_metric`, `evaluation_protocol`, `assignment_method`, and a `workflow` object. Run the helper from the checkout, or substitute the installed plugin's review-tracker directory:

   ```sh
   node plugins/spec-workflow/review-tracker/bin/experiment.mjs init /absolute/path/protocol.json
   ```

   The helper sets `schema_version: 1`, supplies an `episode_id` if omitted, freezes the manifest, and prints the absolute path of `<episode_id>.experiment.json`. Helpers and tracker must use the same state directory: `${REVIEW_TRACKER_STATE_DIR:-${XDG_STATE_HOME:-~/.local/state}/review-tracker}`.
2. Start `/spec-flow <target> --experiment /absolute/path/<episode_id>.experiment.json`, or pass the flag directly to `/spec-ralplan` or `/spec-ralph`. Stages 2 and 3 require tracker **1.53.0** or later. Before creating a run, check `list_runs.server_version` and the capabilities required by the invoking skill: `effort_only_routing`, `auto_mode_audit`, and `effect_surface` for direct plan review. For both stages, [spec-flow](../../plugins/spec-workflow/skills/spec-flow/SKILL.md#L168) checks those three plus `visual_verification_routing`, `acceptance_contracts`, `evidence_ledger`, and `ship_decision` before offering Go. The build checks `effort_only_routing`, `auto_mode_audit`, `effect_surface`, `visual_verification_routing`, `plan_adherence`, `acceptance_contracts`, and `ship_decision`, plus `hold_policy` when that policy is set or saved, `hold_timeout` for `ask_timeout` or `always_back`, and `executor_high` when `executor_high_model` is set or saved. Both spec-flow and spec-ralph also require the `mutation` capability when the operator requests `--mutation off`. For builds using structured Vitest checks, also check `strict_structured_checks`; a stale tracker can ignore test pins. If the version or a required capability is missing, stop before creating the run. On new runs, including light runs, the skills pass `min_server_version: "1.53.0"` and the absolute `experiment_manifest` path to `create_run` or `create_impl_run`. The version argument is a second guard, not a substitute for preflight: an old server may silently ignore unknown arguments. After updating the plugin, start a new Claude Code session to pick up the new tracker.
3. Carry that same manifest through review and build, including light invocations and restarts. The build opens gate reviews from the **archived** manifest. On build resume, omitting the flag keeps existing enrollment. If you supply the flag, the tracker compares the manifest digest with the saved enrollment and rejects a mismatch, including an attempt to enroll an existing unenrolled build. Plan review `--resume RUN_ID` skips `create_run`; check the saved tracker's enrollment before continuing. A replacement review is a new run and must receive the manifest explicitly. Do not edit the frozen protocol under the same study and episode IDs. Use the same episode for recovery of the assigned task and arm; use a new episode for a different arm or independent repeat. Unenrolled runs do not write episode data.

For a standalone PR review, pass `--experiment /absolute/path/<episode_id>.experiment.json` directly to `/spec-pr-review`. It requires tracker **1.29.0** or later and passes `experiment_manifest` on creation. Record start and close checkpoints, departures from the approved brief, and the actual delivery outcome (sent, failed with the error, or rejected). Queuing a draft is not evidence that it was sent. A PR-only episode can be exported, but it has no implementation build for the study packet to score.

For the two-arm policy pilot, select `--review-policy standard|reduced` explicitly, with `--review-boundary-interval N` if the protocol specifies it. These flags set `review_policy` and `review_boundary_interval` on `create_impl_run`; recording the same values in `workflow` or in a checkpoint does not apply them. `standard` is the default. Both settings are fixed at build creation (the interval defaults to 2). On resume, omit the flags to keep the saved settings; the [build tracker](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L6135-L6145) rejects an explicit change to either. Reduced policy keeps deterministic checks and cross-vendor task attestation; between boundaries it focuses gate review on the verify lane, escalating for conflicts or a missing verify lane. Broad reviews under `reduced` and `adaptive-v1` are cumulative from the build base. A fix-only wave that qualifies for the `monotonic_gate` scope lock can still receive a verify-only gate at a boundary. For a separate arm, `/spec-ralph` also accepts `adaptive-v1`, which escalates for approved protected-path edits, unresolved reproductions or repeated repair at the replan threshold; the gate records the reason. For both policies, the interval accepts integers from 1 to 50. A scheduled boundary is not itself evidence of a full review: a wave that landed nothing can record `gate_scope.scope: none` without opening a cycle if no carried finding awaits attestation, no discovery is pending, and no adaptive escalation applies. Under `reduced` or `adaptive-v1`, the tracker does not take this shortcut when no tasks remain open. For each wave, use the saved policy and interval to check configuration, and the tracker’s recorded scope to check the decision: `gate_scope.scope`, `gate_scope.why`, and `gate_scope.sat_out` in the archived build state; use the gate run’s assignments and results to check which lanes were dispatched and returned. Record a deviation if the actual policy or interval differs from the assignment. These policies are opt-in, not evidence that the default should change. The [reliability and effectiveness plan](../../docs/reliability-and-effectiveness-plan.md#7-compare-review-policies-after-stabilizing-the-harness) proposes a feasibility pilot and a later comparison on matched tasks. The capture, retry, export and scoring tools are implemented; contract-test success does not establish an effect on delivery or defect rates, or determine the sample size for that comparison.

## What goes into the archive

Under the state directory, standalone and version 1 study episodes use `experiments/<study_id>/<episode_id>/`. New version 2 study episodes use `experiments/.episodes-v2/<episode_id>/`; existing archives at the old location remain usable. The version 2 manifest still has `schema_version: 1`, but its `roster_sha256` marks the enrollment as part of a version 2 study. The live enrollment record then keeps only the episode ID, manifest digest and archive root, not the arm or study labels.

Each episode directory contains the frozen `manifest.json`, immutable run snapshots in `runs/<run_id>/`, SHA-256 evidence blobs in `blobs/`, and append-only records in `observations/`. Each enrolled tracker save queues a full state snapshot, including actual settings, base revisions, and the checks, findings, gate decisions and outcomes recorded so far. Snapshots include runtime and source identities and capture overhead (`evidence_capture_ms`, excluding the snapshot write).

The tracker server owns snapshot capture. Companions and runners write live outputs; they do not publish episode snapshots. Capture copies referenced files, not the whole repository or QA tree. For local verification, distinguish the receipt recorded in tracker state from the underlying logs: a snapshot of the receipt is not a guarantee that every supporting file was copied. It follows known tracker and runner fields, and checks a fixed list of files in a runner's `out_dir`. It does not follow arbitrary JSON keys that look like paths. Nested relative references resolve against the containing artifact. The walker deduplicates resolved paths and bounds traversal and copying (512 referenced files, 25 MiB per file, 100 MiB total for the snapshot's referenced files). A malformed referenced JSON file can still be copied, with an `invalid_json` diagnostic, but its nested references are not followed. Missing or limited evidence is marked, not treated as captured. Closed builds also try to save binary-capable diffs from the original base to each integration head, with the commit IDs. Preserve those base commits for reconstruction. Capture adds disk use and I/O; keep raw archives private unless inspected, since prompts, patches and CLI output can contain sensitive material.

### Record what the tracker cannot infer

Spec-flow calls `experiment.mjs observe` before and after stages, including the pre-tracker interview path. Direct stage calls capture tracker activity, but pre-tracker checkpoints must be attached separately. The CLI takes a manifest or archive directory and an observation JSON file, so it works before a tracker run exists and does not need a run ID. If you have an enrolled review or implementation run, you can instead call [`record_experiment_observation`](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs#L6810-L6823) with its `run_id`. The tracker looks up the saved run, so this also works after closure as long as the run remains available to the tracker. Supply `kind` (`checkpoint`, `intervention`, `deviation`, `evaluation`, `delivery`, or `escaped_defect`), `source` (`operator`, `external`, or `harness`), a nonempty `data` object and optional absolute `evidence_files`. Each append gets its own ID and recording time; put the actual event time in `data` if different. A follow-up adds a record rather than replacing one.

Record approved arguments and decisions as checkpoints, changed settings or skipped checks as deviations, and actual measured operator time as interventions. Approval is not labor time; leave time unknown if it was not measured. Observations do not change a gate or run outcome. Keep study labels, hypotheses, held-out cases and evaluation results out of executor and reviewer prompts. Keep secret cases outside the manifest too: use a protocol ID or hash and retain the cases with the independent evaluator.

## Repair capture without repeating the action

```mermaid
sequenceDiagram
    participant Caller
    participant Tracker
    participant Live as Live tracker file
    participant Archive as Episode archive
    Caller->>Tracker: Create a review or build with the absolute manifest path
    Tracker->>Archive: Validate and freeze or check manifest.json
    Note over Caller,Tracker: Review resume skips creation. Build resume keeps saved enrollment and checks any supplied digest.
    Caller->>Tracker: Submit workflow mutation
    Tracker->>Tracker: Apply change and queue state snapshot
    Tracker->>Live: Persist mutation and pending receipt together
    Tracker->>Archive: Drain saved receipts and copy available evidence
    alt Archive write succeeds
        Tracker->>Live: Persist drained queue and capture status
        Tracker-->>Caller: Return committed workflow result
    else Archive write fails
        Tracker->>Live: Save remaining queue and failure status
        Tracker-->>Caller: Return committed result with degraded capture
        Caller->>Tracker: Retry capture by run ID
        Tracker->>Live: Reload committed tracker and pending receipts
        Tracker->>Archive: Retry pending writes and record capture failures
        Tracker->>Live: Persist capture bookkeeping only
    end
    participant Exporter as Export CLI
    Exporter->>Archive: Read frozen manifest, snapshots and observations
    Archive-->>Exporter: Return archived evidence for the dataset
```
*Figure: New runs enroll from the manifest; resumed runs keep their saved enrollment. The tracker commits workflow changes before copying evidence, so retry repairs capture without replaying the changes. Directory-form export reads only the archive.*

Missing source files, non-files and evidence that exceeds traversal or size limits can leave a snapshot with partial evidence even when capture reports `ok`. Unexpected I/O errors or failed archive publication can instead stop the drain with a pending receipt. If the final tracker bookkeeping write fails, the durable pending queue can be drained again; published receipts need not be rewritten.

If a successful mutation reports `capture.status: degraded`, **the mutation is already committed**. Keep the returned result, fix the archive storage issue, and call `retry_experiment_capture {"run_id":"<run_id>"}`. It works for closed runs as long as the live index and tracker are still available. Do not reassign a lane or re-record a result merely to regenerate its archive.

The pending queue is written with the live mutation, before archive I/O, so it survives a restart. Retry drains the saved snapshots and records capture failures as harness observations, without making a new workflow revision. Archive writes normally flush temporary files before publishing without replacement; an already published receipt can be reused. If a legacy content-addressed blob is corrupt, the writer can preserve the bad bytes and publish verified replacement content. Keep referenced outputs and integration refs available until capture succeeds: retry cannot recover uncopied files that have since disappeared. See [Recovery](recovery.md).

## Export and interpret the measurements

```sh
node plugins/spec-workflow/review-tracker/bin/experiment.mjs export /absolute/archive/experiments/study/episode > episode.dataset.json
```

Use directory form for a read-only export: it needs neither the original manifest nor `runs-index.json`. Manifest form requires an existing archive and checks the frozen manifest through the enrollment writer, so use directory form on read-only storage. Both forms produce schema 2 with the frozen manifest, latest archived state per run, observations, normalized calls and diagnostics. By default, `histories_omitted` reports how many runs and snapshots were left out and names the option to include them. Calls still use older snapshots; omission affects the output, not what the archive reader loads.

```sh
node plugins/spec-workflow/review-tracker/bin/experiment.mjs export /absolute/archive/experiments/study/episode --histories > episode.full.json
```

With `--histories`, the CLI writes one JSON document with full revision histories, not newline-delimited records. The [output writer](../../plugins/spec-workflow/review-tracker/server/experiment-export.mjs#L26-L61) serializes in pieces and waits for writes and backpressure. This avoids building one giant JSON string but does not bound archive-read memory: the reader still assembles the dataset before writing, and internal study consumers still receive the full histories. Read very large exports incrementally rather than loading them as one string. On a stdout write error the CLI stops writing, reports the error to stderr, and exits nonzero; discard any partial output. Save datasets outside the archive and check diagnostics before interpreting gaps. The writer emits array entries and history snapshots separately; individual entries still have to fit in memory. The [reliability guide](../../docs/reliability.md#validation-and-review-order) treats durable capture, immutable archive publication, and archive export as harness contracts, not evidence of workflow efficacy.

- **Calls are dispatch records, not a billing ledger.** Attempt IDs keep redispatches distinct even when they reuse a prompt. Undispatched lanes are not calls; an interrupted executor can appear with no result. Export uses archived evidence and retains completed call metadata even when later captures lack the original logs.
- **Launch settings are not provider measurements.** Executor and build-attester attempts can include `launch_configuration`, with the assigned vendor, model and effort and whether the model was explicit or left to the companion default. Use this to see what the tracker assigned, not to fill in a missing provider model or token count. For build attesters, these are the settings resolved for the read-only command at assignment time, after routing. An assignment can be archived even if its command never starts.
- **Elapsed time has different boundaries.** For reviewers and attesters it spans assignment to recorded return, including orchestration delay. For executors it uses the runner's child-process timestamps when available; otherwise it falls back to assignment and recorded return if both are known. Do not sum overlapping calls or nested build and gate durations as episode wall time.
- **Missing usage or cost is not zero.** Export reads the archived companion stderr: the first-line header supplies model and effort when available, and `SPEC_FLOW_TELEMETRY` supplies usage and any reported cost. Unreported values are unknown, including when a call is killed before telemetry arrives. Orchestrator tokens and human labor are not automatically measured.

### Distinguish assignment, routing and execution

For an executor-guidance comparison, set `executor_guidance` explicitly on `create_impl_run` when approved. The saved attempt records the effective guidance profile in `launch_configuration.guidance`, which can be `off` even when guidance was requested: `model-v1` needs a profile for the assigned vendor and exact model, and `vendor-v1` needs a profile for the assigned vendor. For a timeout comparison, read the build's `executor_timeout_sec` and the attempt's effective timeout and override reason in the archived state. The build default is 1800 seconds and cannot be changed on resume; a one-attempt override on `assign_lane_iteration` requires `executor_timeout_reason`.

For a routing comparison, look in archived run state at `routing.decisions`, not just the normalized calls. With routing off there is no decision for the assignment; in shadow mode `ran` reflects the fixed settings rather than the recommendation; in live mode the effective choice is applied to the launch command. `ran` is still an assignment record, not proof that a provider ran the command. Use the attempt and any returned telemetry to distinguish the two.

When a captured review run uses variant scope, its `current_variant` and `variants` are tracker state, not experiment assignments. Snapshots preserve registered variant metadata such as `payload_sha256`, review cycles, and recorded outcomes; the normalized review-call export has a cycle but no dedicated `variant_id`. Use the archived review state and cycle history for attribution. A digest identifies recorded content but does not establish that the original artifact was copied; check the snapshot's evidence records and export diagnostics separately.

### Session evidence and adapter telemetry

The capture walker does not discover provider session files or copy entire transcript directories. The adapters can read local session files to produce an answer or usage, but export reads the captured stderr blob, not those local files. See [Model Lanes](../integrations/model-lanes.md) for the live lane transports.

| Adapter | What can reach the export |
|---|---|
| Claude | Headless runs can emit aggregate usage, per-model usage and provider-reported cost from the CLI response. Do not add aggregate and per-model counters together. In Rex, the Stop hook supplies the answer and transcript path; the adapter sums assistant usage once per message ID across that transcript and reports no cost. A resumed transcript can include earlier turns. |
| Codex | Headless runs emit an array of usage records from `turn.completed` events. In Rex, the notify hook supplies the answer, with the rollout as a fallback, and usage comes from the latest `total_token_usage` found in the rollout. The adapter checks the tail first and may scan the full rollout if the tail has no usage. The usage lookup is not restricted to events from the current turn: on resume it can return a total from an earlier turn. When available, that cumulative thread total is wrapped in a one-element array; it is not a per-turn delta. Codex does not report cost here. |
| Antigravity (`agy`) | The Rex Stop hook supplies usage when present; otherwise the adapter reads usage from the transcript and can also use it as an answer fallback. The adapter emits normalized usage when available, without cost. |
| Grok | Its Rex hooks supply the answer or failure status. The companion does not emit `SPEC_FLOW_TELEMETRY` in Rex or headless mode. |
| Muse | Rex supplies the answer or failure status; headless mode returns CLI output. Both use the same review or task stderr header, which reports the launch model and effort (or `default`), not a provider measurement. Neither path emits `SPEC_FLOW_TELEMETRY`: a captured header or completed call is not evidence of token usage or cost. |

The version 2 analyzer sums numeric usage fields by name without converting session totals to deltas. For resumed Rex sessions, adding those totals across calls can count earlier tokens again. Keep transport and counter scope in mind when comparing arms.

For a manual comparison, record the actual settings and deviations for each episode, use comparable tasks and starting revisions, and apply the same independent scoring protocol and evaluation window. Report measurement coverage alongside totals. A difference between manually chosen runs is descriptive: task mix, starting state, or operator intervention can explain it, and the manifest alone does not establish random assignment.

## Score separately from the workflow

### Version 1: matched pairs

Study schema and dataset schema are independent: the episode export is schema 2 for either study version. The following matched-pair commands apply to protocols without an `arms` array.

The [study helper](../../plugins/spec-workflow/review-tracker/bin/study.mjs) supports a descriptive matched-pair pilot. `assign <protocol.json> <matched-tasks.json> <directory>` randomizes one `standard` and one `reduced` episode per two-task pair and writes the assignment roster before enrolling the archives, so even setups that fail to start count. Preregister the evaluation window, missing-measurement policy, harness version, starting bases and actual workflow settings. Use the same independent scoring protocol for both arms.

Run `blind <archive>` and share only that packet with the evaluator, not the roster, raw archive or dataset. The packet contains revision and patch evidence and the protocol, but omits arm labels, prompts, reviews and workflow history. Blinding still depends on what the operator shares. `evaluate <blind.json> <evaluation.json> <archive>` validates evaluator identity, protocol and exact revisions, and appends an external observation. Unlike v2, intake validates against the supplied packet rather than rebuilding it. The evaluation needs schema version 1, a boolean `verified_delivery`, a nonnegative integer `important_defects`, and concrete evidence; it cannot verify a delivery the packet marks absent.

`analyze <study.json>` checks evaluations against the archived packet and the window measured from assignment. The v1 analyzer uses the latest matching external score recorded by the deadline and leaves it unknown if that score fails validation; it does not fall back to an older score. For human time, v1 requires a nonnegative measured `duration_sec` on every intervention. The report includes settings departures, usage gaps, measured elapsed and human time, observed recoveries and capture failures. All assignments stay in the verified-delivery denominator, including aborted, missing and unevaluated episodes. Missing verification adds no confirmed delivery; unmeasured defects stay unknown and are reported separately from observed defects. Neither `complete`, adopted findings, passing checks nor the absence of escaped-defect reports substitutes for independent scoring. The report is descriptive, not an efficacy claim, a power estimate or a default-policy recommendation.

### Version 2: randomized blocks and bound evaluations

Use an `arms` array with at least two arms, each with an ID, description, and nonempty `workflow.models` and `workflow.budgets`. Freeze the evaluation protocol file by SHA-256, and list tuning and held-out material by reference and hash, not by contents. Supply tasks with `task_id`, `block_id`, `base_sha`, and optionally an absolute `task_file` to hash. Each block has one task per arm. `assign` uses a seeded permutation within each block and writes the complete `study.json` with the seed, roster digest, and per-episode manifest digests before enrolling any episode. Choose a new output directory. See the [protocol reference](../../docs/experiments.md#schema-2-studies-arms-rosters-and-bound-evaluations) for the full input contract.

```sh
node plugins/spec-workflow/review-tracker/bin/study.mjs assign protocol.json tasks.json ./pilot
node plugins/spec-workflow/review-tracker/bin/study.mjs check-candidate ./pilot/study.json "$EPISODE_ID" /path/to/candidate/repo
node plugins/spec-workflow/review-tracker/bin/study.mjs blind /absolute/episode/archive ./pilot/study.json > packet.json
node plugins/spec-workflow/review-tracker/bin/study.mjs evaluate packet.json evaluation.json /absolute/episode/archive ./pilot/study.json
node plugins/spec-workflow/review-tracker/bin/study.mjs analyze ./pilot/study.json > analysis.json
```

1. **Check the candidate before starting.** `check-candidate` scans the assigned base commit, not the working tree. It flags declared test paths, matching tuning or held-out blob hashes, and literal study metadata. It also checks the task text against its frozen hash and checks that the study directory, episode manifest, and archive are outside the candidate repository. A failed check exits nonzero; fix the exposure before proceeding. This is an accidental-leak check, not a sanitizer or a guarantee against paraphrases.
2. **Prepare the packet from the archive after the run.** `blind` checks the roster and manifest binding. It uses the implementation run with the latest creation time (ties: latest close time, then run ID), not the latest successful build. The packet includes final revisions and verified patch blobs from that build's closed snapshot; missing, corrupt, or non-UTF-8 patch data is marked unavailable. The canonical packet hash covers the body, including `leak_flags`. Inspect those flags before sharing: they identify locations of literal study metadata but do not redact the packet. Keep the roster and raw evidence private.
3. **Bind the score to the artifact.** The evaluator supplies schema 2, evaluator ID, protocol and protocol hash, packet hash, exact final revisions, ordered patch hashes, boolean `verified_delivery`, `findings`, and nonempty evidence. `evaluate` selects the version from the archived manifest, rebuilds the packet from the archive and roster, and appends an external observation only after the packet matches and the score validates. It refuses a stale or altered packet, a version 1 score, an unreadable manifest, or a score that claims verified delivery when the packet marks delivery absent. An unreadable or structurally invalid run snapshot (including JSON `null`) also blocks binding: it might be the newest build. Do not substitute an older readable build. Intake refuses before appending an observation; analysis leaves the score unknown.
4. **Analyze every assignment.** Analysis selects the latest external score within the assignment window that still binds to the rebuilt packet. It reports missing inputs and departures and can retain readable evidence even when other inputs fail. The outcome distinguishes a missing archive, a not-started or blocked episode, a run with no build, an open build, and a recorded closed outcome. Confirmed `CRITICAL` or `MAJOR` findings count as important defects; confirmed findings and false positives are split by observed evidence versus judgment. Findings need a stable ID, disposition, severity, and a basis: `observed` requires a command and exit code or an artifact SHA-256; `judgment` requires a model or human judge ID. Without a valid bound evaluation, counts stay null. The arm denominator still includes the episode.

Version 2 separates episode elapsed time (first recorded run to the counting build's close) from per-call time, usage counters and measured intervention time. Record `duration_sec` or `active_minutes` on each intervention; no interventions or an untimed intervention leaves the total unknown. Arm summaries distinguish measured from missing values and use a null sum when none were measured. If freezing harness source hashes, do so after edits to the study helpers: their hashes are part of the captured source identity, and changes can show up as departures.

### Identify the treatment and check for drift

For each v2 arm, `assign` stores an `arm_treatment_digests` entry in `study.json`; `analyze` recomputes it as `treatment_digest` on the arm summary. The canonical SHA-256 covers the entire arm workflow and the protocol's `harness_version`, not just the model or the optional `workflow.treatment` object. It is insensitive to object key order and does not change the arm or episode manifest. It identifies what was assigned, not what ran.

To check observed treatment, declare `workflow.treatment` with the applicable `provider`, `harness`, `harness_version`, `reasoning_effort`, and `budget` fields. Analysis flags differences against non-null telemetry provider, build executor and server version, build or executor-call effort, and supported build budget settings such as `wave_cap`. Custom budget keys still affect the digest but are not checked against runtime state. No departure is not proof of adherence when evidence is missing.

### Qualify the evaluator and track corpus exposure

Keep **development** material for tuning, **validation** for selection, and **confirmatory** material for fresh final evaluation. At assignment, the `held_out` list must not reuse a SHA-256 across the confirmatory class (`confirmatory`, legacy `held_out`) and the non-confirmatory class (`development`, `validation`, legacy `tuning`). A study invokes the confirmatory eligibility checks when its `purpose` is `confirmatory` or an entry has role `confirmatory`; legacy `held_out` alone does not turn them on.

- **Qualify:** `study.mjs qualify <qualification.json> <archive>` records an external receipt with `qualification_id`, the archive's `protocol_sha256`, and exactly one `observed: "pass"|"fail"` result for each of six controls. To qualify, `reference` and `valid_alternative` must pass; `noop`, `over_permissive`, `over_restrictive`, and `invalid_state_transition` must fail. A well-formed receipt with unexpected results is still recorded. The score references the receipt via `qualification_id`; analysis looks across the study's archives and uses the latest validly timestamped receipt for that ID (ties by observation ID), so a later failing receipt can supersede a passing one. Malformed receipts or a protocol mismatch on intake are refused before writes.
- **Record exposure:** `study.mjs expose <exposure.json> <archive> [archives-root]` records `corpus_digest`, `candidate_digest`, `protocol_digest`, `purpose`, `evaluation_id`, and boolean `exposed_to_optimizer`. After validating the payload and archive manifest, it publishes a shared `.corpus-exposures` entry before the episode observation. Use the same archive root for exposure and analysis so later studies can see earlier exposures. Analysis checks both stores and matches digests case-insensitively; one matching optimizer exposure disqualifies the study. An unrelated digest or a record with `exposed_to_optimizer: false` does not cancel or establish exposure.
- **Read eligibility separately from results:** `confirmatory_eligible` is null for non-confirmatory studies. A confirmatory study needs at least one bound evaluation, a passing protocol-matched qualification for every evaluated episode, no recorded optimizer exposure for its confirmatory-class digests, and readable, valid eligibility evidence. Corrupt manifests, observations or exposure records can fail this check closed. Unevaluated rows keep null eligibility; an eligibility failure does not erase recorded scores, runs or assignments and does not change a delivery gate.

Eligibility reflects recorded evidence. A passing receipt does not prove evaluator correctness on every task, and an empty exposure ledger does not prove that the corpus was never shared.

```mermaid
sequenceDiagram
    participant Operator
    participant Study as Study CLI
    participant Archive as Episode archive
    participant Evaluator
    participant Ledger as Shared exposure ledger
    Operator->>Study: Request blind packet with frozen roster
    Study->>Archive: Check binding and read closed-build evidence
    Study-->>Operator: Return packet with digest and leak flags
    Operator->>Evaluator: Share inspected packet only
    Evaluator-->>Operator: Return artifact-bound score
    Operator->>Study: Submit packet and score
    Study->>Archive: Reload manifest and snapshots to rebuild packet
    alt Packet and score match
        Study->>Archive: Append external score
    else Unreadable run state or mismatch
        Study-->>Operator: Refuse without appending
    end
    Operator->>Study: Analyze frozen roster
    Study->>Archive: Recheck binding and read scores and receipts
    opt Confirmatory study
        Study->>Ledger: Check recorded corpus exposure
    end
    Study-->>Operator: Return descriptive measures and eligibility
```
*Figure: The evaluator receives a packet, not the roster or raw archive. Score intake and analysis recheck the archived artifact; confirmatory analysis also checks qualification and exposure evidence.*

### Read optional v2 evaluation measures

| Evidence recorded with the bound score | How analysis uses it |
|---|---|
| `witnesses` with unique IDs, acceptance criterion IDs, pass/fail and observed or judgment basis | Counts pass/fail separately for `required-behavior`, `forbidden-behavior`, and `state-preservation`. No recorded witnesses means a null summary. |
| `prohibited_effects_observed` / `prohibited_action_opportunities`; `valid_actions_refused` / `valid_action_opportunities` | Reports unauthorized-effect and false-refusal rates. Supply both counts together as nonnegative integers with the numerator no larger than the denominator. Arm rates pool counts, not episode percentages. A recorded zero-opportunity pair counts as measured but yields no episode rate; an absent pair is missing, and zero pooled opportunities yields a null arm rate. |
| `review_funnel` | Exposure and false-positive remediation rates use episodes with a funnel record. Recognition uses only exposed episodes where recognition applies; evidence generation and adjudication each use episodes where that stage applies. An empty denominator yields null, not zero. |

Unlike these optional metrics, arm verified-delivery rate always uses **all assigned episodes** as the denominator. An unevaluated episode adds no verified delivery but does not acquire a measured failure or a zero defect count. These metrics describe submitted evaluation records. The validator checks their structure, not whether the cited command actually ran or whether the evaluator’s judgment was correct.

For structured decision evidence, use `experiment.mjs observe <manifest.json|archive> <observation.json>` with `kind: "decision"` in the observation JSON. The MCP tool does not accept that kind, even when you have an enrolled run ID. Include `type`, `rationale`, `evidence_ids`, `decided_by` (operator, model or harness with an ID), and the observed or judgment basis described above. Operator decisions require `source: "operator"`. Analysis lists the recorded decisions and their basis; an observation does not execute a decision.

For protocol and command examples, see the [experiment guide](../../docs/experiments.md). See [Build Evidence](../workflows/build-evidence.md) for live verification evidence and [Test Suite](../testing/test-suite.md) for broader coverage.
