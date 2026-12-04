# S04 Research and experimental evaluation infrastructure
> Status: APPROVED by user on 2026-11-30

## Goal

Generalize the existing experiment tooling (`review-tracker/bin/study.mjs` and `review-tracker/server/experiment.mjs`) from a fixed two-arm `standard`/`reduced` pilot to randomized, matched, multi-arm studies with a frozen roster, sanitized candidates, blinded evaluator packets bound to the delivered artifact, intention-to-treat analysis with explicit unknowns, measurement records (confirmed defects, false positives, latency, usage, intervention time), a recorded basis (observed vs judgment) and decision provenance. Everything extends the current study record (`study.json`) and the per-episode experiment archive (`experiments/<study_id>/<episode_id>/`); no new research state store. Historical two-arm studies and standalone episodes stay readable. The program's three pilots must be expressible as studies; running them is out of scope.

Source of the contract: program brief S04 (`04-master-orchestrator-brief.md:311-332`), session brief `wave-1/s04/SESSION-BRIEF.md`.

## Project state

- Work: existing. A change to the experiment capture and study helper that ship today (plugin 0.25.0, tracker 1.28.0, pinned revision `510b1c9d`).
- What exists that the change must fit:
  - `bin/study.mjs` (125 lines): `assignStudy` requires `study_id, hypothesis, primary_metric, evaluation_protocol, evaluation_window_days, missing_measurement_policy, harness_version, workflow`, groups tasks by `pair_id`, refuses any pair that is not exactly two, assigns `["standard","reduced"]` in a random order with `crypto.randomInt(2)`, writes `study.json` `{schema_version: 1, assigned_at, protocol, episodes}` with `flag: "wx"`, then writes and enrolls one manifest per episode with `workflow.review_policy = arm` (verified: review-tracker/bin/study.mjs:14-37).
  - `blindEpisode` returns `{schema_version 1, evaluator_id, task_id, base_sha, evaluation_protocol, delivered, final_revisions, patches, missing}` from the last closed implement snapshot (verified: bin/study.mjs:39-48). No packet hash, no arm-leak scan.
  - `validateEvaluation` requires matching `evaluator_id` and `protocol`, `important_defects` (nonnegative integer), `verified_delivery` (boolean), `final_revisions` deep-equal to the packet, non-empty `evidence` (verified: bin/study.mjs:50-57). No per-finding records, no false positives, no basis.
  - `analyzeStudy` keeps every roster episode, sets missing measurements to null, reports departures (review policy, harness version, workflow keys present in the build's settings, optional source hashes), usage gaps, `elapsed_sec`, `measured_human_sec` from intervention `data.duration_sec`, recovery attempts and capture failures; arm summaries are hard-coded to `["standard","reduced"]` (verified: bin/study.mjs:59-116).
  - `server/experiment.mjs`: `enrollExperiment` refuses manifest `schema_version !== 1`, requires safe ids for `study_id, episode_id, task_id, arm`, text for `hypothesis, primary_metric, evaluation_protocol, assignment_method`, an object `workflow`, and freezes `manifest.json` exclusively (verified: server/experiment.mjs:54-72). Observation kinds are fixed to `checkpoint, intervention, deviation, evaluation, delivery, escaped_defect`; sources to `operator, external, harness` (verified: server/experiment.mjs:15, 183-193). `exportExperiment` is schema 2 and already normalizes calls with `attempt_id`, model, effort, provider usage (null when absent) and elapsed time (verified: server/experiment.mjs:195-292).
  - MCP `record_experiment_observation` re-declares the kind and source enums in `server/review-tracker.mjs:5233-5245` (a shared file).
  - Lane prompts carry no experiment fields (verified: no `experiment` reference in `server/prompts.mjs` lane text, `bin/lane-iter.mjs`, `bin/dispatch.mjs`); the gate run inherits the archived manifest path only (verified: server/impl.mjs:5796).
  - Tests: study behaviour is covered by one case in `test/reliability.mjs:151-159`; capture by `test/experiment.mjs`, run through `test/test-experiment.sh` (registered in `test/run-all.sh:53`).
  - Real historical data: one study `su-pr-review-fixes` in the default state dir (five standalone episodes created with `experiment.mjs init`, no `study.json`, free-form `workflow` with per-lane models, non-randomized). The only `study.mjs` two-arm study record is the test fixture above.
  - Docs: `docs/experiments.md` (151 lines) documents capture, the policy pilot and the finding-to-test handoff comparison design.
- Limits:
  - No parallel research state store (program brief 192, 313; pstack 596-604): new records live in `study.json` and the existing episode archive.
  - Archives are immutable (`exclusive()` hard-link publish, never overwrite): new data is appended, never rewritten.
  - Manifest `schema_version` stays 1 (additive fields only), so tracker 1.28.0 servers in flight still enroll new manifests and historical manifests stay valid.
  - `study.json` v1 files, v1 blinded packets, v1 evaluations and standalone episodes stay readable with unchanged v1 result fields.
  - Capture never changes review policy, gates, routing, approvals or paid-call limits (server/experiment.mjs:1; docs/experiments.md:3).
  - Shared files (`server/impl.mjs`, `server/review-tracker.mjs`, `test/run-all.sh`, `test/node-tests.sh`, `test/skill-text.test.mjs`, `docs/development.md`, `docs/how-it-works.md`, version and release pins) are serialized by the orchestrator: this spec stays off them (see Open items).
  - Local only: no push, PR or publication. No model calls in the helper or its tests.

## Fact base

- Codebase: `plugins/spec-workflow/review-tracker` (single repo).
- Research (verified):
  - Program brief S04 acceptance list (verified: 04-master-orchestrator-brief.md:321-332).
  - Consumers: S07 "Decisions integrate with the existing tracker and experiment records" (verified: 04-master-orchestrator-brief.md:413); S08 "Tuning and held-out mutants remain separate", "Saved counterexamples are excluded from fresh defect-discovery measurements", "All infrastructure failures and incomplete runs are accounted for" (verified: 438-440); S11 "Actual model and effort are recorded for each attempt" (verified: 513); S13 "Hillclimb campaigns freeze the evaluator and baseline", "Rejected hypotheses and unsuccessful changes remain in the research record" (verified: 565-567).
  - Pilots and what to record: three two-condition pilots; "Record workload, seeds, model configurations, revisions, budgets, detection rates, escaped defects, false positives, runtime and human intervention"; "Do not claim comparative effectiveness from contract-test success" (verified: 04-master-orchestrator-brief.md:644-652).
  - The property-testing evaluation is a three-condition design (Baseline A seeded sequences, Baseline B property-based, Intervention C agent-optimized generators), held-out mutants, clean control, equal budget, multiple seeds, frozen oracles; aborted runs and infrastructure errors must be accounted for explicitly (verified: 01-ephyra-evaluation.md:273, 279-288).
  - Observed vs judgment: "Runner observes concrete behavior" vs "Reviewer may speculate"; "Counterexample can be replayed" vs "Finding requires corroboration" (verified: 01-ephyra-evaluation.md:321-322).
  - Evaluation integrity elements (organic prompts, sanitized candidate environments, hidden rubric, blind model identities, trace inspection) and "Extend [study.mjs] instead of creating an entirely new evaluation framework" (verified: 03-pstack-skills-adoption.md:580-592).
  - Decision provenance: no parallel ledger; enrich the existing observation schema with a decision event (`id, runId, taskId?, attemptId?, type, rationale, evidenceIds, alternativesRejected?, recordedAt`) (verified: 03-pstack-skills-adoption.md:596-628).
  - Program constraints: never fabricate `APPROVED by user` / `user_decision`; compatibility with historical and in-flight runs; executors never weaken a held-out oracle; no redundant stores (verified: 04-master-orchestrator-brief.md:186-192).
  - Docs say intervention data is "measured active minutes (null if unknown)" (docs/experiments.md:95) while `analyzeStudy` reads `data.duration_sec` (bin/study.mjs:87): a unit mismatch today.
- Research (unverified): None.
- User: the operator's dispatch (session brief, 2026-11-30) states the scope and asks to extend current study records and keep historical two-arm studies readable.

## Locked decisions

| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Extend `study.json` to `schema_version: 2` and keep every new record in the study directory or the existing episode archive; no new store, index or database. | 0 (brief) | Program brief 192, 313; pstack 588-604. |
| D2 | A study declares 2..N arms. Each arm has a safe `arm_id`, a description and its frozen `workflow` (models, efforts, budgets, policy settings). The legacy `standard`/`reduced` pair is just a two-arm study. | 0 (brief) | "Configurable experimental arms" and "randomized matched multi-arm" (brief 320, 324). |
| D3 | Matching is by blocks: every block holds exactly one episode per arm; arm order inside a block is a uniformly random permutation. The seed is generated with `crypto` (or supplied by the operator), recorded in `study.json`, and the permutation is derived from it deterministically, so anyone can re-derive the roster from the record. | 0 (design) | Randomized and matched (brief 324); a recorded seed makes the assignment auditable ("seeds" in brief 652). |
| D4 | Frozen at assignment, in `study.json` (written exclusively) and in each episode manifest: the roster (block, task, arm, episode and evaluator ids), each task's revision (`base_sha` plus a sha256 of the task/spec text), each arm's models, efforts and budgets, the evaluation protocol id and the sha256 of its protocol document, the harness version, and a `roster_sha256` over the canonical roster. | 0 (brief) | Brief 325. |
| D5 | Held-out material appears in the study only as `{id, role: "tuning"|"held_out", sha256, path?}` references; its content stays with the evaluator. Assignment refuses an entry that carries content, and refuses a sha256 shared between a tuning and a held-out entry. | 0 (brief) | Brief 326, 438; docs/experiments.md:42. |
| D6 | Candidate sanitization is a check, not a builder: `study.mjs check-candidate` inspects the candidate repo at the episode's `base_sha` (and the episode manifest) and fails when a declared held-out path or blob hash is present, or when study metadata (study id, arm ids, arm descriptions, evaluator ids) appears in tracked files. | 0 (default; see Unconfirmed assumptions A1) | Smallest mechanism that makes leakage observable without touching the build harness. |
| D7 | The v2 blinded packet holds a per-episode opaque `evaluator_id`, task id, task revision, protocol id and hash, delivery status, final revisions, patches with their sha256, and `leak_flags` (file and line where a study metadata string appears in a patch, with a neutral reason, never the string). It holds no arm id, arm description, workflow, model ids, roster, findings, prompts or history. It carries `packet_sha256` over its canonical content. Patches are never altered (redaction would break the binding). | 0 (brief) | Brief 319, 326-327; pstack 584. |
| D8 | A v2 evaluation names `packet_sha256` and each patch sha256; analysis accepts it only when those equal the packet rebuilt from the archive. Otherwise the evaluation is ignored, the measurement stays unknown, and a diagnostic says it was bound to a different artifact. | 0 (brief) | Brief 327. |
| D9 | Every roster episode stays in its arm's denominator with an outcome from: `complete`, `wave_cap`, `aborted`, `blocked` (a recorded observation with `data.episode_status: "blocked"` and a reason), `not_started` (no run and no such observation), `archive_missing`. | 0 (brief) | Brief 328, 440; ephyra 288. |
| D10 | A measurement that was not taken is `null`, never 0. Arm summaries report `{sum, n_measured, n_missing}` (or a list of observed values) instead of a bare total. | 0 (brief) | Brief 329; current behaviour for defects (bin/study.mjs:102). |
| D11 | A v2 evaluation lists findings, each `{id, disposition: "confirmed"|"false_positive"|"unconfirmed", severity, basis, evidence}`. Confirmed defects and false positives are counted from these dispositions; v1 `important_defects` stays readable. | 0 (brief) | Brief 330, 652; ephyra 286. |
| D12 | Latency is reported from what exists: wall time from the first run's creation to the last build's close (current `elapsed_sec`, censored when not closed) and per-call elapsed time from the export. Usage is summed per provider counter with the number of calls whose usage is missing. Intervention time is the sum of `data.duration_sec` on intervention observations; `data.active_minutes` is accepted and converted; the total is null if any intervention lacks both. | 0 (brief) | Brief 330; fixes the docs/code unit mismatch. |
| D13 | Every v2 evaluation finding and every decision record carries `basis: "observed"` (requires an evidence reference: a command with its exit status, or an archived artifact sha256) or `basis: "judgment"` (requires `judge: {kind: "model"|"human", id, model?}`). Records without a basis, including all v1 records, read as `basis: "unknown"`. Analysis reports counts split by basis. | 0 (brief) | Brief 331; ephyra 321-322. |
| D14 | Decision provenance is a new observation kind `decision` in the existing archive: `{type, rationale, evidence_ids, alternatives_rejected?, decided_by: {kind: "operator"|"model"|"harness", id}, basis, task_id?, attempt_id?}`. A record whose `decided_by.kind` is `operator` must have `source: "operator"`; the harness cannot write an operator decision. | 0 (brief) | Brief 186, 320, 413; pstack 602-628. |
| D15 | Analysis stays descriptive: no effect sizes, significance tests or default-policy recommendations. | 0 (docs) | docs/experiments.md:146; brief 644. |
| D16 | `study.mjs` keeps its commands (`assign`, `blind`, `evaluate`, `analyze`) and dispatches on the study's `schema_version`; a v1 protocol (no `arms`) still produces a v1 two-arm study. `check-candidate` is the one new command. | 0 (design) | Brief 332; keeps existing scripts and docs valid. |
| D17 | New tests go in `test/experiment.mjs` or a new file run from `test/test-experiment.sh`, not a new `run-all.sh` entry. | 0 (brief) | Keeps off the shared runner files. |

## Alternatives considered

| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| A. Extend `study.json` (v2) and the episode archive (D1). | Reuses immutable capture, export and enrollment; needs a version dispatch in `study.mjs`. | Chosen | 0 |
| B. A new research store (decision ledger file, study database or index). | Duplicate authoritative state the program forbids; second place to keep consistent. | Rejected | 0 |
| C. Smallest version: leave `study.mjs` as is and document conventions for free-form `workflow`/`data` fields (Simplifier). | No code; but fails "randomized matched multi-arm" (pairs are hard-coded to two), cannot refuse a stale or rebound evaluation, and leaves basis and decisions unvalidated. | Rejected | 0 |
| D. Harness-built sanitized workspaces (spec-ralph clones the candidate without held-out files). | Stronger guarantee; touches `server/impl.mjs` and the environment recipe flow (shared and paid-stage boundaries). | Rejected for S04; check-only (D6) | 0 |
| E. Redact arm hints from patches in the packet. | Breaks the patch hash binding (D8) and can hide real changes from the evaluator. | Rejected; flag only (D7) | 0 |
| F. Bump manifest `schema_version` to 2. | Cleaner versioning; tracker 1.28.0 servers refuse it, breaking in-flight enrollment. | Rejected; additive fields under v1 | 0 |

## Unconfirmed assumptions

- A1. Candidate sanitization is a check over the candidate base and the manifest (D6), and preparing a clean candidate stays the operator's job. Rejected alternative: harness-built sanitized workspaces (Option D), which would touch `server/impl.mjs` and the environment recipe flow.
- A2. The MCP tool `record_experiment_observation` keeps its six-kind enum in `server/review-tracker.mjs`; the new `decision` kind is accepted by `recordObservation` and the `experiment.mjs observe` CLI only, and the enum change is left to S07 (which owns decision records through the tracker) under the orchestrator's serialization. Rejected alternative: widen the enum in this build, which touches a shared file.
- A3. Study scale is small: a few studies, tens of episodes, local state directory. Nothing in the program docs asks for more.
- A4. `task_revision` is a sha256 of the task or spec text the operator supplies per task; a task with no text gets `base_sha` only and analysis lists it under missing.

## Acceptance criteria

AC-1. Multi-arm randomized matched assignment. `study.mjs assign` with a v2 protocol of three arms and blocks of three tasks writes `study.json` with `schema_version: 2`, the arm list, the seed, and blocks that each contain every arm exactly once; re-deriving the permutation from the recorded seed reproduces the roster; a block whose size differs from the arm count, a duplicate arm id, or fewer than two arms is refused. (Fails today: `assignStudy` refuses any group that is not exactly two and hard-codes two arm names.)

AC-2. Frozen roster and configuration. `study.json` v2 and each generated manifest carry, per episode, the task revision (`base_sha` and task text sha256), the arm's models, efforts and budgets, the evaluation protocol id and protocol document sha256, the harness version and `roster_sha256`. `assign` refuses an arm without models or budgets and refuses an existing study directory. `analyze` lists a departure when the archived manifest differs from its roster entry, or when a build's recorded model, effort or budget differs from its arm's frozen values. (Fails today: no task text hash, protocol hash, roster hash, or per-arm model and budget check.)

AC-3. Held-out concealment and candidate sanitization. `assign` refuses a held-out entry that carries content and refuses a sha256 listed as both tuning and held-out. `study.mjs check-candidate` exits non-zero and names the item when the candidate repo at the episode's `base_sha` contains a declared held-out path or blob hash, or when a study id, arm id, arm description or evaluator id appears in its tracked files or in a lane-visible manifest field; it exits zero on a clean fixture. (Fails today: no such command or validation.)

AC-4. Blinded packet. For an episode of a three-arm study, the v2 packet's serialized JSON contains none of the roster's arm ids, arm descriptions, study id, model ids or workflow keys; a patch that contains an arm id produces a `leak_flags` entry with file and line and an unchanged patch; the packet carries `packet_sha256`, and rebuilding the packet from the same archive yields the same hash. (Fails today: no `packet_sha256` or leak scan.)

AC-5. Evaluation bound to the delivered artifact. `evaluate` and `analyze` refuse a v2 evaluation whose `packet_sha256` or any patch sha256 differs from the packet rebuilt from the archive; in `analyze` that episode's measurements stay null with the diagnostic "evaluation bound to a different artifact", and the correctly bound evaluation of another episode is counted. (Fails today: no packet or patch hash in the evaluation.)

AC-6. All assigned episodes kept. With a three-arm roster where one episode completes, one is aborted, one is recorded as blocked (observation with `data.episode_status: "blocked"`), one never starts and one archive is missing, `analyze` returns one row per roster episode with outcomes `complete`, `aborted`, `blocked`, `not_started`, `archive_missing`, and each arm's `assigned` equals its roster count. (Fails today: arm summaries cover only `standard` and `reduced`, and there is no `blocked` or `not_started` outcome.)

AC-7. Missing measurements stay unknown. An episode with no evaluation, no provider usage and an intervention without a duration reports `confirmed_defects`, `false_positives`, usage and `measured_human_sec` as null, and its arm summary counts it in `n_missing` for each, never as 0. (Fails today for false positives, per-counter usage and the arm `{sum, n_measured, n_missing}` shape.)

AC-8. Measurement records. From a v2 evaluation with findings dispositioned `confirmed`, `false_positive` and `unconfirmed`, `analyze` reports per episode the confirmed important defects, false positives and unconfirmed count; wall elapsed and per-call elapsed time; usage summed per provider counter with the count of calls missing usage; intervention time from `duration_sec` and from `active_minutes` (converted to seconds). (Fails today: no false positives, no per-finding dispositions, `active_minutes` ignored.)

AC-9. Observed vs judgment. Validation refuses a v2 evaluation finding or decision with `basis: "observed"` and no evidence reference, and one with `basis: "judgment"` and no `judge`; `analyze` reports confirmed defects and false positives split by `observed`, `judgment` and `unknown`; v1 records read as `unknown`. (Fails today: no basis field.)

AC-10. Decision provenance. `experiment.mjs observe` accepts kind `decision` with type, rationale, evidence ids, alternatives rejected, `decided_by` and basis, and refuses one without rationale or `decided_by`, and one with `decided_by.kind: "operator"` and a source other than `operator`; `exportExperiment` returns it among observations, and `analyze` lists each episode's decisions. (Fails today: kind `decision` is refused.)

AC-11. Historical studies stay readable. A committed v1 fixture (a `study.json` v1 two-arm study with its archives and a v1 evaluation, produced by the code at revision `510b1c9d`) gives the same values for every v1 field from `analyze`, `blind` and `evaluate` as that revision did (new fields are additive); a standalone episode with no `study.json` (shaped like `su-pr-review-fixes`: free-form `workflow`, non-randomized) exports unchanged; an existing schema-1 manifest still enrolls. (Fails today only as an absence check: the fixture and its comparison do not exist; it guards the change rather than adding behaviour.)

AC-12. The three pilots are expressible. Protocol and task fixtures for (1) seeded sequences vs adaptive property-based testing, (2) existing recovery prompts vs premise-driven recovery, and (3) Claude + GPT alone vs Claude + GPT with empirical verification and optional extra reviewers, plus a three-arm variant of pilot 1 (Baselines A, B and Intervention C), each assign successfully with their arms, budgets, seeds and held-out references frozen. No pilot is run. (Fails today: the three-arm variant is refused, and arm workflows other than review policy are not frozen per arm.)

AC-13. No parallel store. After a full fixture lifecycle (assign, check-candidate, run capture, observe, blind, evaluate, analyze) the only files written are the study directory and `experiments/<study_id>/<episode_id>/` archives under the state dir, and no file under `server/review-tracker.mjs`, `server/impl.mjs` or lane prompt code changes. (Absence check.)

## Stakes

- Never acceptable:
  - Held-out evaluation content, arm labels or evaluation results reaching a candidate prompt, a candidate workspace the check passed, or a blinded packet.
  - An assigned episode silently dropped from an arm's denominator, or an unknown measurement reported as 0.
  - An evaluation accepted against a different artifact than the one delivered.
  - Rewriting or deleting historical archive records, or making v1 studies or standalone episodes unreadable.
  - A record claiming an operator decision that the operator did not make (brief 186).
  - Any change to gates, routing, approvals or paid-call limits from study or capture code.
- Routine scale and workflow: a handful of studies with tens of episodes, run locally by one operator; the operator assigns a study, runs each episode through spec-flow with its manifest, hands packets to an independent evaluator, records evaluations and analyzes. Most episodes complete; some abort, stall at the wave cap or never start.
- Acceptable to ship and fix later: the leak scan missing a paraphrased or encoded arm hint (string match only); sanitization limited to declared held-out paths and hashes; descriptive analysis with no statistics; awkward error messages; slow analysis on large archives.

## Non-goals

- Running any pilot or study, or claiming comparative effectiveness.
- Statistical inference, power analysis or default-policy recommendations.
- Harness-built sanitized workspaces, network or credential isolation of candidates.
- Recording effective model and effort per attempt in the build (S11 owns it; S04 only reads what the export already normalizes).
- Widening the MCP `record_experiment_observation` enum (A2; S07 under orchestrator serialization).
- Changes to spec-flow, spec-ralph or spec-ralplan skill text, `server/impl.mjs`, `server/review-tracker.mjs`, test runner registration, version or release pins.
- The campaign `register_variant` / `ship_variant` tools (payload-variant review campaigns, unrelated to studies: server/review-tracker.mjs:43-68).

## Open items

- Operator decision: candidate sanitization as a check only (recommended, A1) or harness-built sanitized workspaces (touches `server/impl.mjs` and the environment recipe flow).
- Operator decision: leave the MCP `record_experiment_observation` enum to S07 (recommended, A2) or widen it in this build (touches shared `server/review-tracker.mjs`).
- Shared-file overlap: changing `bin/study.mjs` and `server/experiment.mjs` changes the capture `source_hashes` (server/experiment.mjs:17-19) that a frozen `harness_source_hashes` compares against; studies frozen before this change will report a harness source departure, which is correct behaviour but worth stating in the docs. No shared file is edited.
- Version pins: the build does not bump the plugin or tracker version; the orchestrator owns release pins.
- `docs/experiments.md` is rewritten for v2 sections; `docs/reliability.md:96` mentions `study.mjs` and may need a one-line update (not on the shared list).

## Ambiguity

Score 4.9%, threshold 10% (source: default). Weight changes: none. Rounds: round 0 only (session brief, program docs and code reads); no question rounds were needed because the session brief directs that decisions stated nowhere take a recommended default under Unconfirmed assumptions.

| # | Entity | W | State | Basis |
|---|---|---|---|---|
| 1 | Scope and first slice | 3 | Locked | brief 311-332; session brief |
| 2 | Project state | 3 | Locked | verified: bin/study.mjs:14-116, server/experiment.mjs:15-292 |
| 3 | Approach | 3 | Locked | Alternatives A-F; pstack 588-604 |
| 4 | Study record shape (v2) | 3 | Locked | D1-D4, D16 |
| 5 | Compatibility (v1 studies, standalone episodes, manifests) | 3 | Locked | brief 188, 332; server/experiment.mjs:58 |
| 6 | Randomization and matching | 2 | Locked | D3 |
| 7 | Frozen contents | 2 | Locked | brief 325; D4 |
| 8 | Sanitization depth | 2 | Assumed | A1 (operator decision) |
| 9 | Held-out concealment | 2 | Locked | brief 326, 438; D5 |
| 10 | Evaluation binding | 2 | Locked | D8 |
| 11 | Assigned population | 2 | Locked | brief 328; D9 |
| 12 | Measurement definitions | 2 | Locked | brief 330, 652; D11-D12 |
| 13 | Observed vs judgment | 2 | Locked | brief 331; ephyra 321-322; D13 |
| 14 | Decision provenance | 2 | Locked | pstack 596-628; D14 |
| 15 | MCP schema and shared files | 2 | Assumed | A2 (operator decision) |
| 16 | Stakes | 2 | Locked | brief 186-192, 326-332 |
| 17 | Acceptance | 2 | Locked | AC-1..AC-13 |
| 18 | Pilot expressibility | 2 | Locked | brief 646-652; ephyra 279-288 |

## Challenge mode

Simplifier ran in round 0: the smallest version (Option C, conventions only) fails the multi-arm, binding, basis and decision criteria, so the change stays a schema-v2 extension of the existing helper and archive with one new command and one new observation kind.
