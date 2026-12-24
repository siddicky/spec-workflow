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
node plugins/spec-workflow/review-tracker/bin/experiment.mjs export /absolute/path/episode.experiment.json --histories > /absolute/path/episode.full.json
```

A plain export leaves the revision histories out and says so in `histories_omitted`; `--histories` writes everything. A full export can be larger than the longest string Node can hold, so read such a file in pieces.

Export reads the frozen archive, not `runs-index.json` or working-tree logs. It includes a schema version, manifest, latest runs, normalized dispatched calls and observations. Review/attester elapsed time includes the delay until results are recorded; executor elapsed time uses measured child-process timestamps. Do not sum nested build and gate durations as total elapsed time. Abandoned lanes that were never dispatched are not calls.

Resolved models come from companion headers. Claude and Codex companions preserve provider-reported usage in a `SPEC_FLOW_TELEMETRY` line before extracting their final answer; export retains those provider-specific counters and any reported cost. Codex usage is a list of completed-turn usage records, not cumulative totals. Usage/cost absent from a CLI stays null, including subscription billing and unsupported providers. Do not count missing usage as zero or sum Claude's aggregate and per-model counters together. Orchestrator tokens and human labor are not automatically measured; attach those observations separately. Hard kills before a provider returns can leave usage unknown.

For a useful comparison, preassign arms, retain aborted/restarted episodes, compare the same initial task/base and budget, and evaluate all arms with the same independent protocol. Separate important defects from extra requested scope. Use verified delivery, external defect counts, elapsed time, measured human intervention and usage as outcomes. Findings adopted, checks passing and `complete` alone do not measure defect prevention. Absence of an escaped-defect observation does not mean zero escaped defects. The study helper randomizes matched assignments and prepares blinded packets; independent evaluation remains a separate activity.

## Recovery and version 2 export

Tracker 1.13 / plugin 0.9 persists capture-pending work in the same tracker write as each mutation. A successful tool response may carry `capture.status: degraded`: run `retry_experiment_capture {run_id}` instead of replaying that mutation. Pending snapshots survive restart, and repaired capture preserves the recorded capture failures. Archive files are flushed and atomically published without replacement. Each review, executor, attester and auxiliary dispatch has an attempt ID; interrupted executors remain in exports without a result.

Evidence uses explicit tracker/runner fields, artifact-relative references, at most 512 referenced files, 25 MiB per file and 100 MiB total per snapshot, with bounded graph traversal. Missing/corrupt/limited evidence produces diagnostics. Export schema 2 keeps version 1 histories, which only an export with `--histories` writes; skill, companion, protocol, runtime and source identities accompany actual state settings and the intended manifest workflow. Completed call metadata survives later source deletion. Gates use the archived manifest. Export directly from the archive after the source manifest or live index is gone:

```sh
node plugins/spec-workflow/review-tracker/bin/experiment.mjs export /absolute/archive/experiments/study/episode
```

## Preregistered policy pilot

`create_impl_run` accepts `review_policy: "standard"` (default) or opt-in `"reduced"`, with `review_boundary_interval` fixed at creation (default 2). Reduced policy keeps deterministic checks and cross-vendor task attestation, uses focused verify reviews between boundaries, and broad review at each predefined interval and final completion. A policy cannot change during resume. This is experimental; no measured efficacy result supports changing the default.

`review_policy: "adaptive-v1"` keeps focused review between boundaries and requires a broad gate at completion, on the configured boundary, or after a conflict, an approved protected-path edit, unresolved reproduction evidence, or a review streak at the replan threshold. Gate state records the reason. Study this policy as its own arm.

Each lane assignment records its deterministic verification tier (`verification-v1`) and the host checks, runtime claims, and reproductions that drove it. An attempt also records its launch configuration. `executor_guidance: "vendor-v1"` opts into vendor-specific hand-in guidance. `model-v1` applies only to the exact model IDs in the synthetic calibration pilot. Both paired pilot scores tied the corresponding baseline. See [the pilot report](../plugins/spec-workflow/review-tracker/server/calibration/report-2026-12-08-executor-guidance.md). A companion default remains unknown until the companion reports an effective model.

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

## Schema 2 studies: arms, rosters and bound evaluations

A protocol that has `arms` is a schema 2 study; one without it runs through the version 1 code above, unchanged. Schema 2 takes any number of arms (at least two) and assigns them by randomized complete blocks.

**Protocol.** `study_id`, `hypothesis`, `primary_metric`, `evaluation_protocol`, `evaluation_protocol_file` (absolute path of the evaluation protocol document; its sha256 is frozen as `protocol_sha256`), `evaluation_window_days`, `missing_measurement_policy`, `harness_version`, and `arms: [{arm_id, description, workflow: {models: {...}, budgets: {...}, treatment?: {...}, ...other settings}}]`. Every arm needs non-empty `workflow.models` and `workflow.budgets`. Optional: `purpose` (`"development" | "validation" | "confirmatory"`), `held_out: [{id, role: "development"|"validation"|"confirmatory"|"tuning"|"held_out", sha256, path?}]` (references only; an entry with `content` is refused, and confirmatory-class roles `"confirmatory"` / `"held_out"` must be SHA-256 disjoint from non-confirmatory-class roles `"development"` / `"validation"` / `"tuning"`), `seed` (64 hex characters; random when absent) and `harness_source_hashes`. Study ids, arm ids and arm descriptions must be at least 6 characters.

**Joint treatment identity (`workflow.treatment` and `treatment_digest`).** Each arm may declare an optional additive `arm.workflow.treatment` object with `{provider?, harness?, harness_version?, reasoning_effort?, budget?}` (`provider`, `harness`, `harness_version`, and `reasoning_effort` are non-empty strings; `budget` is an object). Both `assignStudyV2` and `analyzeStudyV2` compute a deterministic canonical SHA-256 `treatment_digest = sha256(canonicalJson({workflow: arm.workflow, harness_version: protocol.harness_version}))` for every arm, covering both `workflow.treatment` and all other `arm.workflow` keys such as `test_generation`. `assignStudyV2` stores these canonically at top-level `study.json` `arm_treatment_digests: { [arm_id]: digest }` without mutating `study.arms` or episode manifests, and `analyzeStudyV2` emits `treatment_digest` on each `arms[arm_id]` summary. When `arm.workflow.treatment` is declared, `departuresOf` checks observed archive evidence and flags: `treatment.provider differs from arm` (against non-null `call.provider_telemetry?.provider`), `treatment.harness differs from arm` (against non-null `build.executor`), `treatment.harness_version differs from arm` (against non-null `build.server_version`), `treatment.reasoning_effort differs from arm` (against non-null `build.executor_effort` and non-null executor `call.effort`), and `treatment.budget.<key> differs from arm` (against non-null `build[key]` for `BUILD_SETTINGS` keys such as `wave_cap`, `lane_iter_cap`, `max_lanes`, and `executor_timeout_sec`; custom non-`BUILD_SETTINGS` budget keys stay hashed in `treatment_digest`).

**Tasks.** `[{task_id, block_id, base_sha, task_file?}]`. Each block holds exactly as many tasks as the study has arms. `task_file` is an absolute path; the sha256 of its bytes is frozen as `task_revision.task_sha256` (null without a file, which the analysis lists as missing "task text"). The path is kept only in `study.json`, never in a manifest or a packet.

**Roster and seed.** `assign` derives each block's arm order from the seed (a seeded Fisher-Yates permutation per block, in the code of `bin/study-roster.mjs`), writes the complete roster to `study.json` (with the seed, so the roster can be re-derived and checked), and only then writes and enrolls each manifest. A study directory that already exists is refused; nothing is rewritten afterwards.

```sh
node plugins/spec-workflow/review-tracker/bin/study.mjs assign protocol.json tasks.json ./pilot
node plugins/spec-workflow/review-tracker/bin/study.mjs check-candidate ./pilot/study.json EPISODE_ID /path/to/candidate/repo
node plugins/spec-workflow/review-tracker/bin/study.mjs blind /absolute/episode/archive ./pilot/study.json > packet.json
node plugins/spec-workflow/review-tracker/bin/study.mjs evaluate packet.json evaluation.json /absolute/episode/archive ./pilot/study.json
node plugins/spec-workflow/review-tracker/bin/study.mjs qualify qualification.json /absolute/episode/archive
node plugins/spec-workflow/review-tracker/bin/study.mjs expose exposure.json /absolute/episode/archive
node plugins/spec-workflow/review-tracker/bin/study.mjs analyze ./pilot/study.json > analysis.json
```

**Candidate check.** `check-candidate` reads the candidate repo's tree at the episode's `base_sha` (never the working tree), the episode's task file, and where the study's files live. It prints `{ok, problems}` and exits 1 when `ok` is false. Problem kinds: `held_out_path`, `held_out_content` (a blob whose sha256 matches a held-out or tuning entry, at any path), `study_metadata` (the study id, an arm id, an arm description or an evaluator id appears in a file or the task text), `task_text_changed` (the task file no longer hashes to its frozen sha256) and `study_files_in_candidate` (the study directory, a manifest or an archive lies inside the candidate repo). A problem names the kind, path and line, never the matched string. It is a check, not a sanitizer, and guards against accidental exposure rather than a hostile executor. The scans match strings, so give study ids and arm ids distinctive tokens that do not occur in ordinary code or documents, and treat a paraphrased hint as unchecked.

**Packet and evaluation binding.** `blind <archive> <study.json>` builds a schema 2 packet from the archive: the final revisions and the archived patch bytes of the counting build, a `packet_sha256` over the canonical JSON of the packet, and `leak_flags` for any study metadata string found in a patch line or copied field (a flag carries no matched string). A v2 archive (its manifest has `roster_sha256`) needs its `study.json`. The evaluator writes `schema_version: 2` with `evaluator_id`, `protocol`, `protocol_sha256`, `packet_sha256`, `final_revisions`, `patch_sha256` (one hash per patch, in order), `verified_delivery`, `findings` and `evidence`, plus optional additive `qualification_id`, `witnesses`, opportunity/outcome count pairs (`prohibited_effects_observed` / `prohibited_action_opportunities`, `valid_actions_refused` / `valid_action_opportunities`), and `review_funnel`. `evaluate` never trusts the supplied packet: it reads the archive manifest first (`archive manifest unreadable` writes nothing), chooses the version from that manifest, rebuilds the packet from the archive and refuses unless the supplied packet is identical to the rebuilt one (a stale packet, another episode's packet and a body changed under its old hash all fail) and the evaluation is bound to it (`evaluation bound to a different artifact`). A schema 1 packet or evaluation against a v2 archive is refused. The observation is recorded only after both checks pass.

**Evaluator qualification (`study.mjs qualify` and `evaluator_qualification`).** `study.mjs qualify <qualification.json> <archive>` (and `bin/experiment.mjs observe <manifest.json|archive> <observation.json>` through the shared `recordObservation` path) records an `evaluator_qualification` observation with `source: "external"` and `data`:

- `qualification_id`: non-empty string identifying the qualification receipt.
- `protocol_sha256`: 64-hex string that must match the archive's `manifest.protocol_sha256` (case-insensitive).
- `controls`: array of `{kind, observed: "pass"|"fail"}` covering all 6 required control kinds with no duplicates or unknown kinds:
  - `reference`: expected `pass`
  - `valid_alternative`: expected `pass`
  - `noop`: expected `fail`
  - `over_permissive`: expected `fail`
  - `over_restrictive`: expected `fail`
  - `invalid_state_transition`: expected `fail`

Malformed payloads, non-archive paths, missing manifests, or mismatched `protocol_sha256` values are hard-refused before writing any file or creating any directory (`experiment.mjs observe` uses `{existingOnly: true, dryRun: true}` on `enrollExperiment` so refused calls never enroll or write). In `analyzeStudyV2`, qualification receipts are indexed across the study's episode archives by `qualification_id`, selecting the latest receipt by `recorded_at` (tie-breaking by observation `id`), so a later passing receipt supersedes an earlier failing one and a later failing receipt supersedes an earlier passing one.

**Three-tier partitions and exposure accounting (`study.mjs expose` and `corpus_exposure`).** `held_out` entries support three-tier partition roles `"development"`, `"validation"`, and `"confirmatory"` alongside legacy `"tuning"` and `"held_out"`. `assignStudyV2` classifies `"confirmatory"` and `"held_out"` as confirmatory-class and `"development"`, `"validation"`, and `"tuning"` as non-confirmatory-class, and hard-refuses any `sha256` shared across classes. Operationally, `"development"` is for iterative tuning, debugging, and optimization; `"validation"` is for comparing and selecting candidates, policies, or methods before freezing for confirmatory evaluation; and `"confirmatory"` is for fresh, single-use final evaluation never previously exposed to an optimizer. `study.mjs expose <exposure.json> <archive> [archives-root]` records an append-only `corpus_exposure` observation (`source: "harness"`) with `corpus_digest` (64-hex), `candidate_digest` (64-hex), `purpose` (`"development" | "validation" | "confirmatory"`), `protocol_digest` (64-hex), `evaluation_id` (non-empty string), and `exposed_to_optimizer` (boolean). After verifying the target archive's manifest, `recordObservation` publishes an immutable copy to the shared `<archiveRoot>/.corpus-exposures/<event.id>.json` ledger (where `archiveRoot` defaults to `path.dirname(path.dirname(path.resolve(archive)))` when `[archives-root]` is omitted) before writing `<archive>/observations/<event.id>.json`, so a shared-ledger write failure never strands an episode-only exposure. Refused calls write zero files. During `analyzeStudyV2`, exposure records are read from both every episode archive in the study and `<archiveRoot>/.corpus-exposures/*.json` and matched case-insensitively (`digest.toLowerCase()`) against confirmatory/held-out digests. Any matching record with `exposed_to_optimizer === true` marks the study ineligible for confirmatory claims with diagnostic `"confirmatory corpus previously exposed to optimizer"`, whereas `exposed_to_optimizer === false` or unrelated digests do not disqualify.

**Confirmatory eligibility (`confirmatory_eligible`).** A Schema 2 study is confirmatory when any `held_out` entry has `role: "confirmatory"` or `protocol.purpose === "confirmatory"`. Non-confirmatory studies emit `confirmatory_eligible: null` at both study and episode levels. On a confirmatory study, `analyzeStudyV2` preserves all episode data non-destructively and sets study-level `confirmatory_eligible: true` if and only if at least one bound evaluated episode exists (otherwise `confirmatory_eligible: false` with diagnostic `"no bound evaluations recorded"`), every evaluated episode's `qualification_id` binds to a latest passing 6-control receipt matching `study.protocol_sha256` (unqualified episodes get `episode.confirmatory_eligible: false` and a named departure/diagnostic while unevaluated episodes keep `confirmatory_eligible: null`), no confirmatory digest has `exposed_to_optimizer: true`, and no archive manifest, observation, or shared exposure ledger read failed (`"corpus exposure ledger unreadable"`, `"episode observations unreadable"`).

**Build selection and outcomes.** The build that counts is the implement run with the latest `created_at` (ties: latest `closed_at`, then run id), not the last by run id. Outcome per episode: the build's recorded outcome (`complete`, `wave_cap`, `aborted`, ...), `in_progress` (build still open), `no_build` (runs but no implement run), `blocked` (an observation with `data.episode_status: "blocked"` and a non-empty `data.reason`, no implement run), `not_started` (manifest only) and `archive_missing`. Every roster episode stays in its arm's `assigned` count.

**Findings, bidirectional witnesses, and basis.** An evaluation finding is `{id, disposition: "confirmed"|"false_positive"|"unconfirmed", severity: "CRITICAL"|"MAJOR"|"MINOR"|"NOTE", basis, evidence?, judge?}`. An important defect is a confirmed CRITICAL or MAJOR finding. `basis: "observed"` needs `evidence` of `{command, exit_code}` or `{artifact_sha256}`; `basis: "judgment"` needs `judge: {kind: "model"|"human", id}` (`judge.model` is optional). The analysis splits confirmed findings and false positives by basis (`observed`, `judgment`, `unknown`). Version 1 evaluations count only important defects, so a v1 row reports them as basis `unknown` in `confirmed_by_basis`. Schema 2 evaluations may also attach optional additive:

- `witnesses`: array of `{id, ac_id, polarity, passed, basis, evidence?, judge?}` where `id` (unique across witnesses) and `ac_id` are non-empty strings, `polarity` is `"required-behavior" | "forbidden-behavior" | "state-preservation"`, `passed` is boolean, and `validateBasis` checks `evidence` (`basis: "observed"`) or `judge` (`basis: "judgment"`).
- Opportunity/outcome count pairs (non-negative integers; numerator `<=` denominator; both halves required together): `prohibited_effects_observed` with `prohibited_action_opportunities`, and `valid_actions_refused` with `valid_action_opportunities`.
- `review_funnel`: `{artifact_exposure: boolean, recognition_outcome: "recognized"|"missed"|"not_applicable", evidence_generation: "succeeded"|"failed"|"not_applicable", adjudication_correctness: "correct"|"incorrect"|"not_applicable", false_positive_remediation: boolean}` (malformed enums or non-booleans are hard-refused).

**Decisions.** `bin/experiment.mjs observe` accepts an observation of kind `decision`: `type`, `rationale`, `evidence_ids`, optional `alternatives_rejected`, `decided_by: {kind: "operator"|"model"|"harness", id}`, a basis as above, and optional `task_id` and `attempt_id`. A decision with `decided_by.kind: "operator"` is refused unless the observation's `source` is `operator`. The MCP `record_experiment_observation` tool does not accept `decision` yet; use the CLI. The analysis lists each episode's decisions with their basis (`unknown` when absent).

**Measures.** Per episode: confirmed important defects, confirmed defects, false positives, unconfirmed findings (null without a valid bound evaluation), `verified_delivery` and `verified_delivery_rate` (`1` when `true`, `0` when `false`, `null` when `null`), `unauthorized_effect_rate` (`prohibited_effects_observed / prohibited_action_opportunities`, or `null` when absent or `prohibited_action_opportunities === 0`), `false_refusal_rate` (`valid_actions_refused / valid_action_opportunities`, or `null` when absent or `valid_action_opportunities === 0`), `witness_summary` (`{"required-behavior": {passed, failed}, "forbidden-behavior": {passed, failed}, "state-preservation": {passed, failed}}`, or `null` when no witnesses recorded), `review_funnel` (`evaluation.data.review_funnel ?? null`), `elapsed_sec` (first run of any kind to the counting build's close), per-call elapsed time and its rollup, usage counters summed per name, and `measured_human_sec`. An intervention observation records `duration_sec` in seconds or `active_minutes` in minutes (times 60); the total is null when any intervention has neither and when the episode has no intervention observation. Per arm: `verified_delivery_rate` retains the assigned-episode denominator (`verified / assigned`); `unauthorized_effect_rate` is `{rate, observed, opportunities, n_measured, n_missing}` (`rate: null` when `n_measured === 0` or `opportunities === 0`); `false_refusal_rate` is `{rate, refused, opportunities, n_measured, n_missing}` (`rate: null` when `n_measured === 0` or `opportunities === 0`); `witness_summary` aggregates `{passed, failed}` by polarity (`null` when zero episodes recorded witnesses); `review_funnel` computes five stage-specific rates (`null` whenever the denominator is `0` — never coerced to `0`):

- `exposure_rate`: `count(artifact_exposure === true) / count(episodes with review_funnel)`
- `recognition_given_exposure_rate`: `count(artifact_exposure === true && recognition_outcome === "recognized") / count(artifact_exposure === true && recognition_outcome !== "not_applicable")`
- `evidence_generation_rate`: `count(evidence_generation === "succeeded") / count(evidence_generation === "succeeded" || evidence_generation === "failed")`
- `adjudication_accuracy`: `count(adjudication_correctness === "correct") / count(adjudication_correctness === "correct" || adjudication_correctness === "incorrect")`
- `false_positive_remediation_rate`: `count(false_positive_remediation === true) / count(episodes with review_funnel)`

Other per-arm measures remain `{sum, n_measured, n_missing}` with `sum` null when nothing was measured. An unknown measurement is never reported as 0.

**Operating notes.**

- Editing `bin/study-canonical.mjs`, `study-roster.mjs`, `study-candidate.mjs`, `study-packet.mjs` or `study-analyze.mjs`, like editing `bin/study.mjs`, changes the capture source hashes, so freeze `harness_source_hashes` only after the last edit; a later change shows up in the analysis as a departure.
- Run schema 2 episodes on a tracker that includes the decision and enrollment changes of this feature. An older tracker writes the arm into the run state inside the candidate repo; `analyze` then reports "enrollment record exposes arm" as a departure.
- New schema 2 archives live at `experiments/.episodes-v2/<episode_id>`. Existing archives stay at their original paths. Analysis flags captured enrollment records whose archive path exposed the study id.

## Finding-to-test handoff: not yet measured

The reproduction handoff (`repro_handoff`, on by default) has been exercised through a real Docker build using fixture executors and hand-written attester output. The replan signal (`replan_after`) has contract-test coverage. Neither has been measured in a controlled replay, so no result supports keeping or changing either default. One way to compare: replay a task from the commit at which a reviewer first returned PARTIAL, give both arms only what was known at that point, and use the same models, budget and starting revision. The control arm runs with `repro_handoff: false` (`--repro-handoff off` through the skills); the other arm runs the default. Record the setting in the protocol's `workflow` object, since that object is free-form, and keep later event-order cases with the blinded evaluator. Measure time to a patch that passes held-out behaviors, unresolved defects at the budget cap and model cost, then repeat on unrelated tasks before changing a default. `ready_time` in `impl_status` and the report measures scheduling delay separately, so faster dispatch and better repairs each get credit for the outcome they improve. The same design works for the replan signal with `--replan-after 0` as the control.

## S08 held-out mutation comparison

The December 8, 2026 comparison ran from the frozen checkout `05783e2547fdea30700e31e7b57af742ea31c742`. Each arm ran six held-out mutants and one clean control across seeds 1, 2 and 3. Each row had a 2,000 search-call budget and a 60-second sequence timeout. The comparison ran against separate tracker copies outside the workflow under test. The guided generator started each row with an empty pool.

| Arm | Mutant rows detected | Distinct mutants detected | Clean false positives | Search calls | Shrink calls | Sum of row wall times |
|---|---:|---:|---:|---:|---:|---:|
| Seeded | 3 / 18 | 1 / 6 | 0 / 3 | 37,200 | 8,242 | 436.93 s |
| Guided | 3 / 18 | 1 / 6 | 0 / 3 | 37,045 | 8,242 | 1,000.68 s |

Both arms detected `h03.json` at every seed. All 42 rows completed and all six episode exports were generated. Seeded observed 83 transitions and guided observed 75, five of which appeared only in guided. The equal detection and longer guided runtime provide no evidence to switch the default. This comparison measures detection on the frozen synthetic defects.

The held-out set digest was `197a22a1a06487c7230cb900fd0d5943a9afb8db24a13a1ae60eac8de28a18d1`. The tuning set digest was `92386cc380d0fd885e2c90ac3b7162fc9699b177572e17cdcbfeda55b29801b2`. Reproduce the comparison from the frozen checkout `05783e2547fdea30700e31e7b57af742ea31c742` with the commands below, from the review-tracker directory (without `--purpose` or `--exposure-log`, which do not exist on `05783e25`):

```sh
node test/guided-compare.mjs run --out /path/to/new-evidence --seeds 1,2,3 --budget-calls 2000
node test/guided-compare.mjs export --out /path/to/new-evidence
```

On the current HEAD checkout, pass `--purpose` and `--exposure-log` to record a confirmatory comparison with explicit exposure accounting:

```sh
node test/guided-compare.mjs run --out /path/to/new-evidence --seeds 1,2,3 --budget-calls 2000 --purpose confirmatory --exposure-log /path/to/exposures.json
node test/guided-compare.mjs export --out /path/to/new-evidence
```

`guided-compare.mjs` (`assign` and `run`) supports two exposure-accounting options:

- `--purpose <development|validation|confirmatory>` (default `"validation"`): use `"development"` for iterative tuning and optimization, `"validation"` for comparing and selecting candidates before confirmatory evaluation, and `"confirmatory"` for fresh, unexposed final evaluation; unknown values are refused. When `--purpose confirmatory` is passed, `protocol.held_out` records the held-out mutants with `role: "confirmatory"` (instead of `"held_out"`) so `study.mjs analyze` recognizes the study as confirmatory.
- `--exposure-log <path>` (optional): accepts a JSON object, JSON array, JSONL file, or directory of `study.mjs expose` JSON observation files (supporting both flat `{corpus_digest, exposed_to_optimizer}` records and `corpus_exposure` observation envelopes `{kind: "corpus_exposure", data: {corpus_digest, exposed_to_optimizer}}`; malformed files are refused). Even when `--exposure-log` is omitted, `assign` and `report` automatically scan `<stateDir>/experiments/.corpus-exposures/*.json` (and the default tracker state directory's `.corpus-exposures` ledger) so prior exposures are not missed.

`assign` persists `purpose`, `corpus_fresh`, `confirmatory_eligible`, and `confirmatory_reasons` in `roster.json` before invoking `assignStudyV2`. If `heldout.digest === tuning`, `assignStudyV2`'s cross-role disjointness check refuses the assignment, writing `roster.json` (with `confirmatory_eligible: false`) and `assignment-error.json` and exiting non-zero. For valid comparisons, `report` propagates `purpose`, `corpus_fresh`, `confirmatory_eligible`, `confirmatory_reasons`, matched per-arm budgets (`matched_budgets`), and mandatory `clean` control rows (`clean_controls`: `total`, `false_positives`, `rows`) into `result.json` (noting in `confirmatory_scope` that S08 harness eligibility is scoped to corpus freshness and clean controls, while study-level `study.mjs analyze` still requires bound qualified evaluations for `confirmatory_eligible: true`).
