# Experiment capture

`--experiment <manifest.json>` opts a flow into persistent measurement. It does not change reviewers, gates, light mode, approvals or budgets. An arm names the workflow assigned to a task; configure that workflow through the existing options. The opt-in reduced-review policy is described below.

## Start an episode

Write a protocol JSON outside the task's tracked source, for example `~/experiments/review-v1/task-01-standard.json`:

```json
{
  "study_id": "review-v1",
  "task_id": "task-01",
  "arm": "standard",
  "hypothesis": "The additional review passes reduce important defects at an acceptable cost",
  "primary_metric": "Verified delivery rate and independently measured important defects across all assigned episodes",
  "evaluation_protocol": "held-out-v1; evaluator does not see arm or review findings",
  "assignment_method": "Randomized within matched task pairs before starting work",
  "workflow": {
    "review_mode": "combo",
    "light": false,
    "cycles": 3,
    "max_lanes": 3,
    "wave_cap": 8
  }
}
```

Run the helper from the source checkout (or substitute the installed plugin's review-tracker directory):

```sh
node plugins/spec-workflow/review-tracker/bin/experiment.mjs init ~/experiments/review-v1/task-01-standard.json
```

It prints the absolute path of a generated `<episode UUID>.experiment.json`. Use it in Claude Code:

```text
/spec-flow <target> --experiment /absolute/path/<episode UUID>.experiment.json
```

The flag also works directly on `/spec-ralplan` and `/spec-ralph`. Requires plugin 0.9.0 / tracker 1.13.0; start a new Claude Code session after updating the plugin. The orchestrator passes `experiment_manifest` to the tracker and retains the manifest across both paid stages, gate reviews and restarts. Use the same episode for recovery attempts at the same assigned task/arm. Use a new episode for another arm or an independent repeat, keeping `task_id` the same for matched comparisons. Enrollment is prospective: an open run cannot acquire or switch experiments on resume. An enrolled build retains enrollment when resumed without the flag.

The manifest freezes on initialization/enrollment. Editing an arm, task, protocol or workflow under the same study/episode is refused. This prevents silent relabeling; it does not verify randomization, enforce arbitrary workflow settings, or prove an evaluator was blind. Record departures as deviations. Do not place secret held-out cases in the manifest or any lane prompt. Keep their definition with an external evaluator and refer to a protocol ID/hash.

## What is saved

The launcher and helper use `${REVIEW_TRACKER_STATE_DIR:-${XDG_STATE_HOME:-~/.local/state}/review-tracker}`. Set the same override for both when using a custom state directory. Each episode is independent of the live run index:

```text
experiments/<study_id>/<episode_id>/
  manifest.json
  runs/<run_id>/<revision>-<content hash>.json
  blobs/<sha256>
  observations/<UUID>.json
```

Each successful tracker save captures the full state: configuration, base revisions, task dependencies, iterations, checks, failures, findings, adjudications, resolutions, gate evaluations, overrides and completion/stop reasons when present. Snapshots record Node/platform/architecture and source hashes of the tracker/runners. Referenced prompts, plan revisions, result JSON, check logs and companion output/error files are copied by content hash. Runner result files bring their referenced logs and executor output with them. Review assignment timestamps survive into results; runners record start/end and executor process timing, including infrastructure-error results.

Closed builds also archive a binary-capable diff from the original base to each integration head, with both commit IDs. This copies referenced files and final diffs, not entire repositories or all QA directories. Preserve base commits for later reconstruction/scoring. Checkpoints can attach the initial spec, task description, approved plan, known issues, final report, QA receipts and evaluator results. Evidence files above 25 MiB, directories and unavailable paths are explicitly reported rather than silently counted as captured. Raw evidence remains local and may contain private code or CLI output; inspect it before sharing. Capture uses extra disk and I/O; snapshots report evidence-capture milliseconds (excluding the final snapshot write). Archive write failures return degraded capture status; repair with retry_experiment_capture rather than repeating a successful mutation.

## Record intervention and evaluation

The MCP tool `record_experiment_observation` accepts:

```json
{
  "run_id": "i-<run UUID>",
  "kind": "evaluation",
  "source": "external",
  "data": {
    "protocol": "held-out-v1",
    "evaluator": "independent scorer",
    "revision": "<evaluated commit>",
    "passed": 18,
    "total": 20,
    "important_defects": 1
  },
  "evidence_files": ["/absolute/path/scorer-results.json"]
}
```

It works after a run closes. Kinds are `checkpoint`, `intervention`, `deviation`, `evaluation`, `delivery`, `escaped_defect`; sources are `operator`, `external`, `harness`. These are labeled observations, never automatic quality grades or gate overrides. Every observation gets a UUID and recording timestamp; include event occurrence times in `data` when different. Follow-up evaluations append new records rather than replacing earlier ones.

Before a tracker run exists, or from an external evaluator, put the observation (without `run_id`) in a JSON file and use:

```sh
node plugins/spec-workflow/review-tracker/bin/experiment.mjs observe /absolute/path/episode.experiment.json /absolute/path/observation.json
```

Spec-flow records stage checkpoints through this route, including interview stages. Direct stage invocations capture tracker stages automatically; their pre-tracker interview/checkpoint history must be attached separately. Suggested fields:

| Kind | Useful data |
|---|---|
| checkpoint | stage, start/end, decision, approved arguments, artifact paths |
| intervention | reason, action, measured active minutes (null if unknown) |
| deviation | planned setting, actual setting, reason, affected revision/call |
| evaluation | protocol, evaluator, evaluated revision, cases/results, severity and evidence |
| delivery | delivered revision(s), timestamp, artifact/PR reference, accepted scope |
| escaped_defect | delivery reference, observed time, severity, reproduction, attribution |

## Export and compare

```sh
node plugins/spec-workflow/review-tracker/bin/experiment.mjs export /absolute/path/episode.experiment.json > /absolute/path/episode.dataset.json
```

Export reads the frozen archive, not `runs-index.json` or working-tree logs. It includes a schema version, manifest, latest runs, revision histories with evidence references, normalized dispatched calls and observations. Review/attester elapsed time includes the delay until results are recorded; executor elapsed time uses measured child-process timestamps. Do not sum nested build and gate durations as total elapsed time. Abandoned lanes that were never dispatched are not calls.

Resolved models come from companion headers. Claude and Codex companions preserve provider-reported usage in a `SPEC_FLOW_TELEMETRY` line before extracting their final answer; export retains those provider-specific counters and any reported cost. Codex usage is a list of completed-turn usage records, not cumulative totals. Usage/cost absent from a CLI stays null, including subscription billing and unsupported providers. Do not count missing usage as zero or sum Claude's aggregate and per-model counters together. Orchestrator tokens and human labor are not automatically measured; attach those observations separately. Hard kills before a provider returns can leave usage unknown.

For a useful comparison, preassign arms, retain aborted/restarted episodes, compare the same initial task/base and budget, and evaluate all arms with the same independent protocol. Separate important defects from extra requested scope. Use verified delivery, external defect counts, elapsed time, measured human intervention and usage as outcomes. Findings adopted, checks passing and `complete` alone do not measure defect prevention. Absence of an escaped-defect observation does not mean zero escaped defects. The study helper randomizes matched assignments and prepares blinded packets; independent evaluation remains a separate activity.

## Recovery and version 2 export

Tracker 1.13 / plugin 0.9 persists capture-pending work in the same tracker write as each mutation. A successful tool response may carry `capture.status: degraded`: run `retry_experiment_capture {run_id}` instead of replaying that mutation. Pending snapshots survive restart, and repaired capture preserves the recorded capture failures. Archive files are flushed and atomically published without replacement. Each review, executor, attester and auxiliary dispatch has an attempt ID; interrupted executors remain in exports without a result.

Evidence uses explicit tracker/runner fields, artifact-relative references, at most 512 referenced files, 25 MiB per file and 100 MiB total per snapshot, with bounded graph traversal. Missing/corrupt/limited evidence produces diagnostics. Export schema 2 retains version 1 histories; skill, companion, protocol, runtime and source identities accompany actual state settings and the intended manifest workflow. Completed call metadata survives later source deletion. Gates use the archived manifest. Export directly from the archive after the source manifest or live index is gone:

```sh
node plugins/spec-workflow/review-tracker/bin/experiment.mjs export /absolute/archive/experiments/study/episode
```

## Preregistered policy pilot

`create_impl_run` accepts `review_policy: "standard"` (default) or opt-in `"reduced"`, with `review_boundary_interval` fixed at creation (default 2). Reduced policy keeps deterministic checks and cross-vendor task attestation, uses focused verify reviews between boundaries, and broad review at each predefined interval and final completion. A policy cannot change during resume. This is experimental; no measured efficacy result supports changing the default.

Prepare a protocol with `study_id`, `hypothesis`, `primary_metric`, `evaluation_protocol`, `evaluation_window_days`, `missing_measurement_policy`, `harness_version`, and `workflow` (including fixed models, efforts and budgets). Optionally freeze `harness_source_hashes` from capture runtime metadata. Use **verified delivery rate together with independently measured important defects** as primary outcomes, retaining missing measurements explicitly. Do not use interview ambiguity scores, ledger counts or absence of defect reports as quality outcomes.

A matched-tasks JSON array has two episodes per `pair_id`, each with `task_id` and `base_sha`. These can be matched tasks or independent repeats of the same task/base. The assignment roster is frozen before enrollment, including episodes that subsequently fail to start:

```sh
node plugins/spec-workflow/review-tracker/bin/study.mjs assign protocol.json matched-tasks.json ./pilot
node plugins/spec-workflow/review-tracker/bin/study.mjs blind /absolute/episode/archive > evaluator-packet.json
```

Pass each generated manifest to the normal workflow with `--review-policy standard|reduced` and, if preregistered, `--review-boundary-interval N`; the manifest does not silently select the arm. Share only the blinded packet with the independent evaluator, who receives final patches/revisions and the evaluation protocol without arm labels, prompts, reviews or workflow history. Keep the assignment roster private from that evaluator. Blinding is an operating procedure, not a guarantee provided by a filename.

The independent evaluator writes JSON with `schema_version: 1`, matching `evaluator_id` and `protocol`, exact `final_revisions` copied from the blinded packet, `verified_delivery` (boolean), `important_defects` (nonnegative integer), and concrete `evidence`. Record it and analyze every assigned episode:

```sh
node plugins/spec-workflow/review-tracker/bin/study.mjs evaluate evaluator-packet.json evaluation.json /absolute/episode/archive
node plugins/spec-workflow/review-tracker/bin/study.mjs analyze ./pilot/study.json > analysis.json
```

Evaluation identity, revision and protocol must match. Analysis applies the predefined evaluation window; stale/malformed/missing measurements remain unknown. Both arms retain every assignment, including aborts, nondelivery and archive failures. Results include policy/settings departures, provider usage gaps, measured elapsed/human time, recovery attempts and capture failures. A missing evaluation contributes no confirmed delivery to the assigned-episode delivery rate, and its missing verification is also reported. Observed defect totals never imply zero defects in unevaluated episodes.

Run a small feasibility pilot to check capture and scoring before choosing a comparison sample size from its variability. The tooling produces descriptive results, not an efficacy claim, a power estimate, or an automated default-policy change.

## Finding-to-test handoff: not yet measured

The reproduction handoff (`repro_handoff`, on by default) and the replan signal (`replan_after`) have been exercised only by contract tests with fake executors and hand-written attester output. Neither has been measured in a controlled replay, so no result supports keeping or changing either default. One way to compare: replay a task from the commit at which a reviewer first returned PARTIAL, give both arms only what was known at that point, and use the same models, budget and starting revision. The control arm runs with `repro_handoff: false` (`--repro-handoff off` through the skills); the other arm runs the default. Record the setting in the protocol's `workflow` object, since that object is free-form, and keep later event-order cases with the blinded evaluator. Measure time to a patch that passes held-out behaviors, unresolved defects at the budget cap and model cost, then repeat on unrelated tasks before changing a default. `ready_time` in `impl_status` and the report measures scheduling delay separately, so faster dispatch and better repairs each get credit for the outcome they improve. The same design works for the replan signal with `--replan-after 0` as the control.

