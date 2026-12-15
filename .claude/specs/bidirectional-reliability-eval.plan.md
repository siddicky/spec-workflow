# Implementation Plan: Bidirectional reliability evaluation, evaluator qualification, and corpus exposure accounting
> Status: APPROVED by user on 2026-12-12 (override: gate HELD at cycle cap 3/3; residue F-029 unfixed, F-030..F-037 fixed in cycle 3 without attestation/blind review)

## Context

This plan implements the approved specification `.claude/specs/bidirectional-reliability-eval.md` (derived from the December 12, 2026 Multi-Agent Reliability Research briefing). It extends the offline `review-tracker` Schema 2 study harness (`bin/study*.mjs`, `server/experiment.mjs`), `parsePlan` AC tag linting (`server/impl.mjs`), the S08 adaptive PBT comparison driver (`test/guided-compare.mjs`), and research documentation (`docs/`).

All additions are strictly backward-compatible with Schema 1 and Schema 2 study archives, all 31 base `test/study-*.test.mjs` suites, and untagged plans. Validation follows the hybrid enforcement rule: malformed or hash-mismatched records are hard-refused on write (writing zero files), while missing/failed evaluator qualification or prior optimizer exposure of a confirmatory corpus is recorded non-destructively and sets `confirmatory_eligible: false` with explicit departures/diagnostics in `analyzeStudyV2` and `test/guided-compare.mjs`.

**Build precondition (environment recipe alignment — satisfied):** `.spec-ralph/environment.json` has been revised and approved with `"base_branch": "main"` (tip `85f550971885f3ee134762f00679f85021db216e`), and `preview_plan.mjs` confirms zero `Builds on:` problems.

## Research bases

| Repo | Ref | Commit |
|---|---|---|
| repo | origin/main | 85f550971885f3ee134762f00679f85021db216e |

## Service status

None: no step depends on an external service. (Stage 3 local container proof uses the repo's approved `.spec-ralph/environment.json` `tracker` container on `main`.)

## Stakes

- Never acceptable: breaking existing Schema 1 / Schema 2 study archives or untagged plans; silently coercing missing measurements to `0`; reporting an unqualified evaluator or an optimizer-exposed confirmatory corpus as `confirmatory_eligible: true`.
- Routine scale and workflow: offline research studies of 10–200 episodes across 2–5 arms run via `node bin/study.mjs` and `node test/guided-compare.mjs`, plus `preview_plan.mjs` / `parsePlan` during plan review.
- Acceptable to ship and fix later: EDGE cases (such as concurrent exposure-log appends, exotic partial-archive corruption combinations, or cross-AC grouping heuristics for `[forbidden-behavior]` warnings) ship documented in `.claude/specs/bidirectional-reliability-eval.known-issues.md` and can be iterated on after the initial build ships (via `/spec-guard` or follow-up PRs) while PRs merge, avoiding endless review cycles.

## Steps

### Step 1: Evaluator qualification, three-tier corpus partitions, cross-study exposure ledger, and joint treatment identity

Depends on: none
Builds on: `plugins/spec-workflow/review-tracker/server/experiment.mjs` (OBSERVATIONS, sources, validateObservation, recordObservation), `plugins/spec-workflow/review-tracker/bin/experiment.mjs` (observe CLI), `plugins/spec-workflow/review-tracker/bin/study.mjs` (USAGE, archiveManifest, CLI dispatch), `plugins/spec-workflow/review-tracker/bin/study-roster.mjs` (validate, assignStudyV2), `plugins/spec-workflow/review-tracker/bin/study-analyze.mjs` (departuresOf, episodeRow, armSummary, analyzeStudyV2), `plugins/spec-workflow/review-tracker/bin/study-canonical.mjs` (canonicalJson, sha256), `plugins/spec-workflow/review-tracker/test/study-pins.mjs` (TAP pin-runner pattern; do not modify)
Files:
- `plugins/spec-workflow/review-tracker/server/experiment.mjs`
- `plugins/spec-workflow/review-tracker/bin/experiment.mjs`
- `plugins/spec-workflow/review-tracker/bin/study.mjs`
- `plugins/spec-workflow/review-tracker/bin/study-roster.mjs`
- `plugins/spec-workflow/review-tracker/bin/study-analyze.mjs`
- `plugins/spec-workflow/review-tracker/test/bidirectional-pins.mjs`
- `plugins/spec-workflow/review-tracker/test/study-qualification.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-exposure.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-treatment-identity.test.mjs`

Changes:
1. **`server/experiment.mjs`**:
   - Add `"evaluator_qualification"` and `"corpus_exposure"` to `OBSERVATIONS`.
   - Add `validateEvaluatorQualification(data)`: requires non-empty `qualification_id`, 64-hex `protocol_sha256`, and `controls` array covering all 6 required control kinds (`reference`, `valid_alternative`, `noop`, `over_permissive`, `over_restrictive`, `invalid_state_transition`) with `{kind, observed: "pass"|"fail"}` (no duplicate or unknown kinds; throws on malformed input).
   - Add `validateCorpusExposure(data)`: requires 64-hex `corpus_digest`, 64-hex `candidate_digest`, `purpose` in `["development", "validation", "confirmatory"]`, 64-hex `protocol_digest`, non-empty `evaluation_id`, and boolean `exposed_to_optimizer` (throws on malformed input).
   - Call both validators from `validateObservation(observation)`.
   - Enforce archive integrity inside the shared `recordObservation(experiment, observation, options)` write path (so both `bin/study.mjs` and `bin/experiment.mjs observe` share one enforcement point and write zero files on refusal; `bin/experiment.mjs observe` passes `{existingOnly: true, dryRun: true}` to `enrollExperiment` for `"evaluator_qualification"` and `"corpus_exposure"` so a refused call never enrolls a new manifest, writes a temp file, or creates directories):
     - For both `"evaluator_qualification"` and `"corpus_exposure"`, require `<experiment.root>/manifest.json` to exist and parse as a valid Schema 1 manifest before writing anything (refusing typos or non-archive paths without creating directories).
     - For `"evaluator_qualification"`, require `manifest.protocol_sha256` to exist and match `data.protocol_sha256.toLowerCase()` before writing anything.
     - For `"corpus_exposure"`, after writing the episode observation, also publish an immutable copy to `<archiveRoot>/.corpus-exposures/<event.id>.json` (where `archiveRoot` defaults to `options?.archiveRoot ?? path.dirname(path.dirname(experiment.root))`) so cross-study `analyze` calls discover prior exposures without rewriting earlier `study.json` files.
2. **`bin/study.mjs`**:
   - Add `qualify <qualification.json> <archive>`: delegates to `recordObservation({root: archive}, {kind: "evaluator_qualification", source: "external", data: read(qualificationFile), evidence_files: [path.resolve(qualificationFile)]})`.
   - Add `expose <exposure.json> <archive> [archives-root]`: delegates to `recordObservation({root: archive}, {kind: "corpus_exposure", source: "harness", data: read(exposureFile), evidence_files: [path.resolve(exposureFile)]}, archivesRoot ? {archiveRoot: path.resolve(archivesRoot)} : undefined)`.
   - Update `USAGE`.
3. **`bin/study-roster.mjs`**:
   - Extend `held_out` entry `role` validation to accept `"development"`, `"validation"`, `"confirmatory"` alongside legacy `"tuning"` and `"held_out"`.
   - Enforce disjointness between confirmatory-class roles (`"confirmatory"`, `"held_out"`) and non-confirmatory-class roles (`"development"`, `"validation"`, `"tuning"`): any `sha256` listed in both classes is refused.
   - Accept optional additive `arm.workflow.treatment` (`{provider?, harness?, harness_version?, reasoning_effort?, budget?}` — refusing non-object `treatment`, non-string `provider`/`harness`/`harness_version`/`reasoning_effort`, or non-object `budget`).
   - Compute deterministic `treatment_digest = sha256(canonicalJson({workflow: arm.workflow, harness_version: protocol.harness_version}))` unconditionally for every arm (so both `workflow.treatment` and non-treatment keys like `test_generation` or `recovery_prompt` always distinguish arms).
   - Store canonically in ONE place on `study.json`: top-level `arm_treatment_digests: { [arm_id]: digest }`, leaving `study.arms` byte-identical to `protocol.arms` and episode manifests unchanged (preserving `manifest_sha256` and all existing `study-pilots.test.mjs` assertions).
4. **`bin/study-analyze.mjs`**:
   - **Per-evaluation qualification binding (AC-2):** Index all `evaluator_qualification` observations across the study's episode archives by `qualification_id`, selecting the latest receipt per `qualification_id` by `recorded_at` (tie-break by observation `id`) so a later passing receipt supersedes an earlier failing receipt AND a later failing receipt supersedes an earlier passing receipt. Expected 6-control outcomes: `reference: "pass"`, `valid_alternative: "pass"`, `noop: "fail"`, `over_permissive: "fail"`, `over_restrictive: "fail"`, `invalid_state_transition: "fail"`.
   - Determine confirmatory status: `isConfirmatory = (study.held_out ?? study.protocol?.held_out ?? []).some((e) => e?.role === "confirmatory") || study.protocol?.purpose === "confirmatory"`.
   - For confirmatory studies:
     - For each evaluated episode, resolve `evaluation.data.qualification_id` to its latest receipt. If `qualification_id` is absent, no matching receipt exists, `receipt.protocol_sha256.toLowerCase() !== study.protocol_sha256?.toLowerCase()`, or any control in that latest receipt mismatches its expected pass/fail outcome, preserve all episode data, set `episode.confirmatory_eligible = false`, and record an explicit departure/diagnostic naming the episode, `qualification_id`, and missing or mismatched control(s).
     - Read `corpus_exposure` records from BOTH all episode archives in the study AND `<archiveRoot>/.corpus-exposures/*.json`, comparing digests case-insensitively (`digest.toLowerCase()`). If any confirmatory `held_out` digest has any record with `exposed_to_optimizer === true`, preserve all episode data, set study-level `confirmatory_eligible = false`, and add `"confirmatory corpus previously exposed to optimizer"` to study diagnostics and affected episode departures. Records with `exposed_to_optimizer === false` or unrelated digests do not disqualify the study.
     - If a confirmatory study has zero bound evaluations, set `confirmatory_eligible = false` and add `"no bound evaluations recorded"` to study diagnostics.
     - Set study-level `confirmatory_eligible = true` iff confirmatory, at least one evaluated episode exists, every evaluated episode has `episode.confirmatory_eligible === true`, and no confirmatory digest was optimizer-exposed; otherwise `false`. For non-confirmatory studies, set `confirmatory_eligible: null`.
   - **Joint treatment identity & observed drift (AC-5):** Emit `treatment_digest` on each `arms[arm_id]` summary (computed identically to `study-roster.mjs`). In `departuresOf`, when `arm.workflow.treatment` is declared, compare each declared component against normal archived evidence:
     - `provider` vs non-null `call.provider_telemetry?.provider` on `data.calls` (`"treatment.provider differs from arm"`);
     - `harness` vs non-null `build.executor` (`"treatment.harness differs from arm"`);
     - `harness_version` vs non-null `build.server_version` (`"treatment.harness_version differs from arm"`);
     - `reasoning_effort` vs non-null `build.executor_effort` and non-null executor `call.effort` (`"treatment.reasoning_effort differs from arm"`);
     - `budget` object keys matching `BUILD_SETTINGS` (e.g. `wave_cap`, `lane_iter_cap`, `max_lanes`, `executor_timeout_sec`) vs non-null `build[key]` (`"treatment.budget.<key> differs from arm"`); non-`BUILD_SETTINGS` custom runner budget keys remain hashed in `treatment_digest` and are unobservable in `departuresOf`.
5. **`test/bidirectional-pins.mjs` & pin-named leaf tests (F-029)**:
   - Create `plugins/spec-workflow/review-tracker/test/bidirectional-pins.mjs` adapted from `test/study-pins.mjs` (leaving protected `test/study-pins.mjs` untouched) with exact pin groups `P-1: ["P-1.1", "P-1.2", "P-1.3"]`, `P-2: ["P-2.1", "P-2.2", "P-2.3"]`, `P-3: ["P-3.1", "P-3.2", "P-3.3"]`, `P-4: ["P-4.1", "P-4.2"]`, `P-5: ["P-5.1", "P-5.2"]`, `P-6: ["P-6.1", "P-6.2"]`, `P-7: ["P-7.1", "P-7.2"]`, `P-9: ["P-9.1"]`. It runs `node --test --test-reporter=tap --test-name-pattern=^<group>\. <files...>`, prints TAP unchanged to stdout, and exits `1` (naming missing/failing IDs on stderr) if zero tests execute, any test is `not ok`, or any required pin ID lacks a passing leaf `ok` test (`type: 'test'`, no `SKIP`/`TODO`/`EXPECTED FAILURE` directive) whose name starts with `<pin-id> `.
   - In `study-qualification.test.mjs`, `study-exposure.test.mjs`, and `study-treatment-identity.test.mjs`, title leaf `test(...)` cases with `P-2.1 `..`P-2.3 `, `P-3.1 `..`P-3.3 `, and `P-5.1 `..`P-5.2 ` respectively.

Acceptance condition: `study.mjs qualify` refuses malformed or archive-mismatched `protocol_sha256` with zero files written; `study.mjs expose` writes both the episode observation and shared `<archiveRoot>/.corpus-exposures/` ledger; `assignStudyV2` supports `development`/`validation`/`confirmatory` disjoint roles and canonical `arm_treatment_digests`; `analyzeStudyV2` binds qualification per evaluation `qualification_id` (latest receipt wins), detects cross-study optimizer exposure, sets `confirmatory_eligible` accurately while preserving episode data, and flags `workflow.treatment` drift from normal archived snapshots/calls.
Falsifying example: A confirmatory study with two evaluations (only one qualified) or with an exposure recorded in an earlier development study returns `confirmatory_eligible: true`, or two arms differing only in `test_generation` receive identical `treatment_digest` values.

### Step 2: Bidirectional acceptance witnesses, three primary outcome rates, reviewer 4-stage funnel, and backward-compatibility regression

Depends on: step 1
Builds on: `plugins/spec-workflow/review-tracker/bin/study-packet.mjs` (validateEvaluationV2), `plugins/spec-workflow/review-tracker/bin/study-analyze.mjs` (measuresFromEvaluation, episodeRow, armSummary, analyzeStudyV2), `plugins/spec-workflow/review-tracker/server/experiment.mjs` (validateBasis, sources)
Files:
- `plugins/spec-workflow/review-tracker/bin/study-packet.mjs`
- `plugins/spec-workflow/review-tracker/bin/study-analyze.mjs`
- `plugins/spec-workflow/review-tracker/test/study-bidirectional-witnesses.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-reviewer-funnel.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-sources-registry.test.mjs`

Changes:
1. **`bin/study-packet.mjs` (`validateEvaluationV2`)**:
   - Accept optional additive `witnesses` array: each entry `{id, ac_id, polarity, passed, basis, evidence?, judge?}` where `id` and `ac_id` are non-empty strings (unique `id`), `polarity` is one of `"required-behavior" | "forbidden-behavior" | "state-preservation"`, `passed` is boolean, and `validateBasis(w)` succeeds (refusing missing observed `evidence` or missing `judge` for `basis: "judgment"`).
   - Accept optional additive non-negative integer counts `prohibited_effects_observed`, `prohibited_action_opportunities`, `valid_actions_refused`, `valid_action_opportunities`; hard-refuse negative/non-integer values, `prohibited_effects_observed > prohibited_action_opportunities`, `valid_actions_refused > valid_action_opportunities`, or one half of a numerator/denominator pair provided without the other.
   - Accept optional additive `qualification_id` (non-empty string when present; refuse empty/non-string).
   - Accept optional additive `review_funnel` object: `{artifact_exposure: boolean, recognition_outcome: "recognized"|"missed"|"not_applicable", evidence_generation: "succeeded"|"failed"|"not_applicable", adjudication_correctness: "correct"|"incorrect"|"not_applicable", false_positive_remediation: boolean}`; hard-refuse invalid enum values or non-boolean flags.
2. **`bin/study-analyze.mjs`**:
   - Per episode:
     - Keep nullable boolean `verified_delivery` and add numeric `verified_delivery_rate` (`1` when `verified_delivery === true`, `0` when `verified_delivery === false`, `null` when `verified_delivery === null`).
     - Compute `unauthorized_effect_rate` (`prohibited_effects_observed / prohibited_action_opportunities`, or `null` when absent or opportunities is `0`) and `false_refusal_rate` (`valid_actions_refused / valid_action_opportunities`, or `null` when absent or opportunities is `0`).
     - Compute `witness_summary` (`{"required-behavior": {passed, failed}, "forbidden-behavior": {passed, failed}, "state-preservation": {passed, failed}}`, or `null` when no witnesses recorded) and `review_funnel` (`evaluation.data.review_funnel ?? null`).
   - Per arm:
     - Retain `verified_delivery_rate` (`verified / assigned`).
     - Compute pooled `unauthorized_effect_rate` (`{rate, observed, opportunities, n_measured, n_missing}`, `rate: null` when `opportunities === 0` or `n_measured === 0`) and `false_refusal_rate` (`{rate, refused, opportunities, n_measured, n_missing}`, `rate: null` when `opportunities === 0` or `n_measured === 0`).
     - Compute `witness_summary` aggregated by polarity (`null` when zero episodes recorded witnesses).
     - Compute `review_funnel` rollups with explicit stage denominators (`null` whenever denominator is `0` — never `0`):
       - `exposure_rate`: `count(artifact_exposure === true) / count(episodes with review_funnel)`;
       - `recognition_given_exposure_rate`: `count(artifact_exposure === true && recognition_outcome === "recognized") / count(artifact_exposure === true && recognition_outcome !== "not_applicable")`;
       - `evidence_generation_rate`: `count(evidence_generation === "succeeded") / count(evidence_generation === "succeeded" || evidence_generation === "failed")`;
       - `adjudication_accuracy`: `count(adjudication_correctness === "correct") / count(adjudication_correctness === "correct" || adjudication_correctness === "incorrect")`;
       - `false_positive_remediation_rate`: `count(false_positive_remediation === true) / count(episodes with review_funnel)`.
3. **`test/study-sources-registry.test.mjs` & pin-named leaf tests**:
   - Verify every `plugins/spec-workflow/review-tracker/bin/study*.mjs` file on disk is registered in `server/experiment.mjs` `sources`.
   - Title leaf `test(...)` cases in `study-bidirectional-witnesses.test.mjs` with `P-1.1 `..`P-1.3 ` and in `study-reviewer-funnel.test.mjs` with `P-4.1 `..`P-4.2 ` so `test/bidirectional-pins.mjs` credits every AC-1 and AC-4 pin.

Acceptance condition: `validateEvaluationV2` accepts valid additive `witnesses`, opportunity/refusal counts, `qualification_id`, and `review_funnel` while hard-refusing malformed values (including witnesses missing observed `evidence` or `judge`); `analyzeStudyV2` computes exact per-episode and per-arm rates (`verified_delivery_rate`, `unauthorized_effect_rate`, `false_refusal_rate`, witness polarities, and all 5 stage-specific `review_funnel` rates with `null` on empty denominators); all 31 base `test/study-*.test.mjs` suites pass unchanged and `study-sources-registry.test.mjs` passes.
Falsifying example: A valid-polarity witness with `basis: "observed"` and no `evidence` is accepted, or an arm with 1 exposed/recognized episode, 1 unexposed/`not_applicable` episode, and 1 exposed/missed episode computes `recognition_given_exposure_rate` as `1/3` instead of `1/2`.

### Step 3: Live `parsePlan` bidirectional witness polarity tags and one-sided prohibition lint

Depends on: step 1
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (parsePlan lines 1078–1097)
Files:
- `plugins/spec-workflow/review-tracker/server/impl.mjs`
- `plugins/spec-workflow/review-tracker/test/plan-witness-polarity.test.mjs`

Changes:
1. In `parsePlan` (`server/impl.mjs`), parse optional polarity tags `[required-behavior]`, `[forbidden-behavior]`, and `[state-preservation]` in AC trace table "Verified by" cells alongside `[behavioral_test]` / `[regression_check]` / `[static_assertion]` and `[new]` / `[existing]`.
2. When at least one polarity tag is present on a cell, attach `witness_polarity` (single string when one tag, array of unique tags in declaration order when multiple) to `acs[].check`; when untagged, omit the `witness_polarity` property completely so untagged `parsePlan` output is deep-equal to the base result.
3. When an AC carries `[forbidden-behavior]` without a paired `[required-behavior]` tag on the same AC (or another AC row with the same AC id), emit a non-blocking plan-lint warning naming the AC and the over-restrictive implementation risk (leaving `problems` unchanged).
4. Title leaf `test(...)` cases in `plan-witness-polarity.test.mjs` with `P-6.1 ` and `P-6.2 ` so `test/bidirectional-pins.mjs P-6` credits both AC-6 pins.

Acceptance condition: `parsePlan` extracts `witness_polarity` for tagged ACs, emits a non-blocking warning (with `problems` empty) on one-sided `[forbidden-behavior]` ACs, emits no warning when `[required-behavior]` is paired, and produces deep-equal output (with no `witness_polarity` key and zero new warnings) on untagged legacy plans.
Falsifying example: Parsing an untagged plan adds `witness_polarity: []` to `acs[0].check`, or a one-sided `[forbidden-behavior]` AC emits no warning or adds a blocking entry to `problems`.

### Step 4: S08 adaptive PBT fresh-mutant and clean-control exposure guard in `test/guided-compare.mjs`

Depends on: step 1
Builds on: `plugins/spec-workflow/review-tracker/test/guided-compare.mjs` (assign, report, main)
Files:
- `plugins/spec-workflow/review-tracker/test/guided-compare.mjs`
- `plugins/spec-workflow/review-tracker/test/guided-compare-exposure.test.mjs`

Changes:
1. Add `--purpose <development|validation|confirmatory>` (default `"validation"`) and `--exposure-log <path>` (optional JSON array, JSONL file, or directory of `study.mjs expose` JSON observation files) to `guided-compare.mjs` `main()` CLI options and `assign()`.
2. Validate `--purpose` against `["development", "validation", "confirmatory"]` (refuse unknown values) and validate `--exposure-log` JSON (refuse malformed entries). Support both flat `{corpus_digest, exposed_to_optimizer}` records and `corpus_exposure` observation envelopes `{kind: "corpus_exposure", data: {corpus_digest, exposed_to_optimizer}}`.
3. In `assign()`:
   - When `purpose === "confirmatory"`, emit `role: "confirmatory"` (instead of `"held_out"`) for the held-out mutants entry in `protocol.held_out` so `study.mjs analyze` recognizes the same study as confirmatory.
   - Compute `corpus_fresh` and `confirmatory_eligible` + `confirmatory_reasons` (automatically scanning `<stateDir>/experiments/.corpus-exposures/*.json` in addition to any explicit `--exposure-log` path so prior exposures are never missed when `--exposure-log` is omitted):
     - `corpus_fresh = (heldout.digest !== tuning) && !exposedInLedgerOrLog`;
     - If `purpose !== "confirmatory"`: `confirmatory_eligible = false`, `confirmatory_reasons = ["purpose is <purpose>, not confirmatory"]`.
     - If `purpose === "confirmatory"`: check `heldout.digest === tuning` (`"held-out mutant digest matches tuning digest"`), any exposure record matching `corpus_digest.toLowerCase() === heldout.digest.toLowerCase() && exposed_to_optimizer === true` (`"held-out mutant corpus previously exposed to optimizer"`), and presence of `clean` rows in `frozen.rows` (`"clean control rows missing"`). `confirmatory_eligible = confirmatory_reasons.length === 0` (explicitly scoped to S08 harness freshness/controls; `result.json` also records `corpus_fresh` and notes that study-level `study.mjs analyze` still requires bound qualified evaluations for `confirmatory_eligible: true`).
   - Persist `purpose`, `confirmatory_eligible`, and `confirmatory_reasons` in `roster.json` before `assignStudyV2`. When `heldout.digest === tuning`, preserve `assignStudyV2`'s cross-role disjointness refusal (do NOT weaken `study-roster.mjs`): `assign` writes `roster.json` (with `confirmatory_eligible: false` and reason), writes `assignment-error.json`, and exits non-zero.
4. In `report()`:
   - Propagate `purpose`, `confirmatory_eligible`, `confirmatory_reasons`, per-arm matched budgets, and `clean` control rows/false-positive counts into `result.json`.
5. Title leaf `test(...)` cases in `guided-compare-exposure.test.mjs` with `P-7.1 ` and `P-7.2 ` so `test/bidirectional-pins.mjs P-7` credits both AC-7 pins.

Acceptance condition: `guided-compare.mjs` refuses invalid `--purpose`/malformed `--exposure-log`; preserves `assignStudyV2`'s nonzero exit + `assignment-error.json` + ineligible `roster.json` on `heldout == tuning` collision; propagates `confirmatory_eligible: false` through `assign` → `report` when the digest is flagged in `--exposure-log` (both flat and `study.mjs expose` envelope formats); and propagates `confirmatory_eligible: true`, `clean` control rows, and matched budgets through `assign` → `report` for fresh unexposed confirmatory runs.
Falsifying example: A confirmatory `guided-compare.mjs` run with an exposed digest in `--exposure-log` reports `confirmatory_eligible: true` in `result.json`, or a `heldout == tuning` collision silently bypasses `assignStudyV2` disjointness refusal.

### Step 5: Research programme, experiment guide, reliability, and plan-format documentation

Depends on: step 2, step 3, step 4
Builds on: `docs/experiments.md`, `docs/reliability.md`, `docs/plan-format.md`
Files:
- `docs/multi-agent-reliability-research.md`
- `docs/experiments.md`
- `docs/reliability.md`
- `docs/plan-format.md`
- `plugins/spec-workflow/review-tracker/test/docs-research-contract.test.mjs`

Changes:
1. Create `docs/multi-agent-reliability-research.md` (absent at base `85f55097`) preserving the complete December 4–11, 2026 baseline note AND adding the December 12, 2026 incremental findings:
   - **December 4–11, 2026 baseline content to include verbatim/accurately:**
     - Link `[Open the original ChatGPT conversation](https://chatgpt.com/c/6b12d5b2-9160-83e8-9a1b-413eb6eaae61) (requires access)` and note that the December 4–11 study and funding plans are proposals with no results reported yet;
     - **SpecFlowBench pilot:** questions on whether enforcing workflow steps in the tracker reduces procedural violations and whether independent evidence tied to the reviewed revision reduces false acceptance (measuring incremental benefit alongside token use, elapsed time, and operator interventions), with the 5-arm comparison table (`A`: Standard coding CLI / Baseline; `B`: Specification workflow guided by prompts / Effect of written procedures; `C`: B plus deterministic tracker enforcement / Effect of enforcing lifecycle transitions; `D`: C plus independent acceptance evidence tied to the revision / Effect of evidence requirements; `E`: D plus adversarial review / Additional benefit of review) and cross-reference to `[experiment guide](experiments.md)` (frozen specifications, comparable model settings, expected verdicts defined before running, held-out cases reserved for final comparison);
     - **Cases to include:** **Preflight** (baseline vs candidate failure distinction and evidence preservation), **Acceptance checks** (behavior change leaving expected source text intact), **Review findings** (reachable failure paired with similar claim lacking feasible execution path; scoring missed defects and incorrect blocks separately), **Evidence freshness** (changing reviewed revision after a passing check), plus cross-reference to `[reliability contracts](reliability.md)`;
     - **Publication and funding:** proposed first paper on execution-grounded reliability in multi-agent software engineering, Canadian research funding, provisional CAD 17,000 pilot budget, and draft OpenDot handoff (verifying eligibility and deadlines before applying).
   - **December 12, 2026 incremental findings:** NL2FullStack bidirectional witnesses & 6-control evaluator qualification, RSI-Exam 1.0 visible-to-hidden generalization loss & 3-tier corpus exposure, PatchlessBench reviewer 4-stage funnel, and the revised SpecFlowBench primary outcomes (`UnauthorizedEffectRate`, `FalseRefusalRate`, and `VerifiedDeliveryRate`).
2. Update `docs/experiments.md` to document `study.mjs qualify`, `study.mjs expose`, the shared `<archiveRoot>/.corpus-exposures/` ledger, 3-tier partition roles (`development`/`validation`/`confirmatory`), `evaluator_qualification` (all 6 control kinds and expected pass/fail outcomes) and `corpus_exposure` observations, additive `witnesses` / opportunity counts / `review_funnel` (all 5 rates and denominators) / `workflow.treatment` & `treatment_digest` fields, `confirmatory_eligible`, and `guided-compare.mjs --purpose` / `--exposure-log`.
3. Update `docs/reliability.md` and `docs/plan-format.md` to document optional `[required-behavior]`, `[forbidden-behavior]`, and `[state-preservation]` AC polarity tags and the non-blocking one-sided prohibition lint warning.
4. Add `plugins/spec-workflow/review-tracker/test/docs-research-contract.test.mjs` (100% container/snapshot-safe with no `.git` dependency; leaf `test(...)` case titled with `P-9.1 ` so `test/bidirectional-pins.mjs P-9` credits it): strips HTML comments from all four docs, verifies exact operational and section-scoped claims (December 12 findings for NL2FullStack, RSI-Exam, and PatchlessBench; CLI usage forms for `qualify`/`expose`/`guided-compare`; all 6 control pass/fail expectations; all 3 partition roles + cross-class collision refusal + shared-ledger discovery; all 5 `review_funnel` denominator definitions; `treatment_digest`; and the 3 `parsePlan` polarity tags + one-sided warning rule), and verifies directly in Node that none of the four doc files contain trailing whitespace, CRLF line endings, trailing blank lines at EOF, space-before-tab, or merge conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`).

Acceptance condition: All four docs accurately document the shipped CLI subcommands, schemas, `parsePlan` tags, and December 12, 2026 research findings outside HTML comments with zero trailing whitespace or CRLF, and `docs-research-contract.test.mjs` passes in both host and Git-free container environments.
Falsifying example: Placing required terms inside `<!-- ... -->` comments, swapping an expected control pass/fail outcome, or leaving trailing whitespace in any of the four docs passes `docs-research-contract.test.mjs`.

## Critical files

- `plugins/spec-workflow/review-tracker/server/experiment.mjs`
- `plugins/spec-workflow/review-tracker/bin/study.mjs`
- `plugins/spec-workflow/review-tracker/bin/study-roster.mjs`
- `plugins/spec-workflow/review-tracker/bin/study-packet.mjs`
- `plugins/spec-workflow/review-tracker/bin/study-analyze.mjs`
- `plugins/spec-workflow/review-tracker/server/impl.mjs`
- `plugins/spec-workflow/review-tracker/test/guided-compare.mjs`
- `docs/multi-agent-reliability-research.md`
- `docs/experiments.md`
- `docs/reliability.md`
- `docs/plan-format.md`

## Reused utilities

- `canonicalJson`, `sha256` from `plugins/spec-workflow/review-tracker/bin/study-canonical.mjs`
- `validateBasis`, `validateObservation`, `recordObservation`, `exportExperiment` from `plugins/spec-workflow/review-tracker/server/experiment.mjs`
- `parsePlan` AC table parsing and `warnings` collector in `plugins/spec-workflow/review-tracker/server/impl.mjs`

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 2 | [behavioral_test] [new] `node plugins/spec-workflow/review-tracker/test/bidirectional-pins.mjs P-1 plugins/spec-workflow/review-tracker/test/study-bidirectional-witnesses.test.mjs` |
| AC-2 | 1 | [behavioral_test] [new] `node plugins/spec-workflow/review-tracker/test/bidirectional-pins.mjs P-2 plugins/spec-workflow/review-tracker/test/study-qualification.test.mjs` |
| AC-3 | 1 | [behavioral_test] [new] `node plugins/spec-workflow/review-tracker/test/bidirectional-pins.mjs P-3 plugins/spec-workflow/review-tracker/test/study-exposure.test.mjs` |
| AC-4 | 2 | [behavioral_test] [new] `node plugins/spec-workflow/review-tracker/test/bidirectional-pins.mjs P-4 plugins/spec-workflow/review-tracker/test/study-reviewer-funnel.test.mjs` |
| AC-5 | 1 | [behavioral_test] [new] `node plugins/spec-workflow/review-tracker/test/bidirectional-pins.mjs P-5 plugins/spec-workflow/review-tracker/test/study-treatment-identity.test.mjs` |
| AC-6 | 3 | [behavioral_test] [new] `node plugins/spec-workflow/review-tracker/test/bidirectional-pins.mjs P-6 plugins/spec-workflow/review-tracker/test/plan-witness-polarity.test.mjs` |
| AC-7 | 4 | [behavioral_test] [new] `node plugins/spec-workflow/review-tracker/test/bidirectional-pins.mjs P-7 plugins/spec-workflow/review-tracker/test/guided-compare-exposure.test.mjs` |
| AC-8 | 2 | [regression_check] [existing] `node --test plugins/spec-workflow/review-tracker/test/study-analyze-evaluation-selection.test.mjs plugins/spec-workflow/review-tracker/test/study-analyze-manifest-departure.test.mjs plugins/spec-workflow/review-tracker/test/study-analyze-patch-missing.test.mjs plugins/spec-workflow/review-tracker/test/study-analyze-stale-build.test.mjs plugins/spec-workflow/review-tracker/test/study-analyze-unreadable-observations.test.mjs plugins/spec-workflow/review-tracker/test/study-analyze-unreadable-run.test.mjs plugins/spec-workflow/review-tracker/test/study-analyze-window.test.mjs plugins/spec-workflow/review-tracker/test/study-analyze.test.mjs plugins/spec-workflow/review-tracker/test/study-binding-guard.test.mjs plugins/spec-workflow/review-tracker/test/study-candidate-declared-path.test.mjs plugins/spec-workflow/review-tracker/test/study-candidate.test.mjs plugins/spec-workflow/review-tracker/test/study-canonical-sparse.test.mjs plugins/spec-workflow/review-tracker/test/study-cli.test.mjs plugins/spec-workflow/review-tracker/test/study-compat.test.mjs plugins/spec-workflow/review-tracker/test/study-decision-hex.test.mjs plugins/spec-workflow/review-tracker/test/study-decision.test.mjs plugins/spec-workflow/review-tracker/test/study-packet-archived-bytes.test.mjs plugins/spec-workflow/review-tracker/test/study-packet.test.mjs plugins/spec-workflow/review-tracker/test/study-pilots.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-empty-suite.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-expected-failure.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-name.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-parent.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-parts.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-rule.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-runner.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-unicode-name.test.mjs plugins/spec-workflow/review-tracker/test/study-roster-existing-path.test.mjs plugins/spec-workflow/review-tracker/test/study-roster-held-out-case.test.mjs plugins/spec-workflow/review-tracker/test/study-roster-serialization.test.mjs plugins/spec-workflow/review-tracker/test/study-roster.test.mjs` |
| AC-9 | 5 | [behavioral_test] [new] `node plugins/spec-workflow/review-tracker/test/bidirectional-pins.mjs P-9 plugins/spec-workflow/review-tracker/test/docs-research-contract.test.mjs` |

## Protected paths

- `plugins/spec-workflow/review-tracker/test/study-analyze-evaluation-selection.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-analyze-manifest-departure.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-analyze-patch-missing.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-analyze-stale-build.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-analyze-unreadable-observations.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-analyze-unreadable-run.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-analyze-window.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-analyze.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-binding-guard.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-candidate-declared-path.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-candidate.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-canonical-sparse.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-cli.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-compat.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-decision-hex.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-decision.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-packet-archived-bytes.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-packet.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-pilots.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-pin-empty-suite.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-pin-expected-failure.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-pin-name.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-pin-parent.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-pin-parts.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-pin-rule.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-pin-runner.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-pin-unicode-name.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-roster-existing-path.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-roster-held-out-case.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-roster-serialization.test.mjs`
- `plugins/spec-workflow/review-tracker/test/study-roster.test.mjs`

## Pins

- P-1.1 `validateEvaluationV2` accepts valid `witnesses` (`required-behavior`, `forbidden-behavior`, `state-preservation`) and opportunity/refusal counts, and hard-refuses invalid polarity, negative counts, `observed > opportunities`, missing half of a count pair, valid-polarity witnesses lacking observed `evidence`, and valid-polarity witnesses lacking `judge` for `basis: "judgment"`.
- P-1.2 `analyzeStudyV2` computes exact per-episode (`1`, `0`, `null`) and preserves existing per-arm (`verified / assigned`) `verified_delivery_rate`, plus hand-computed per-episode (asymmetric measured counts, measured `0`, and `0` opportunities → `null`) AND pooled per-arm `unauthorized_effect_rate` (`prohibited_effects_observed / prohibited_action_opportunities`), `false_refusal_rate` (`valid_actions_refused / valid_action_opportunities`), and witness polarity pass/fail counts.
- P-1.3 Unmeasured per-episode `verified_delivery_rate`, `witness_summary`, `unauthorized_effect_rate`, `false_refusal_rate`, and `review_funnel` fields stay `null` (never coerced to `0`), while existing `arm.verified_delivery_rate` retains its backward-compatible assigned-episode denominator (`verified / assigned`).
- P-2.1 `study.mjs qualify` and `bin/experiment.mjs observe` (shared `recordObservation` path) record a valid 6-control `evaluator_qualification` observation when `protocol_sha256` matches the archive's frozen manifest, and hard-refuse (writing zero files) non-archive paths, malformed receipts, or a well-formed `protocol_sha256` from another protocol.
- P-2.2 `analyzeStudyV2` sets `confirmatory_eligible: true` for a confirmatory study where every evaluated episode's `qualification_id` resolves to a latest passing 6-control receipt bound to `study.protocol_sha256` (including after a later passing receipt supersedes an earlier failing receipt) and no confirmatory digest was optimizer-exposed.
- P-2.3 `analyzeStudyV2` preserves episode data and sets `confirmatory_eligible: false` with a named diagnostic/departure when a confirmatory study has zero bound evaluations (`"no bound evaluations recorded"`), an evaluated episode omits `qualification_id`, references a missing/wrong-protocol/failing receipt (including when another evaluation in the same study IS qualified), fails any of the 6 controls flipped independently one at a time from a passing matrix (naming the flipped control), or fails a later re-qualification after an earlier pass under the same `qualification_id` (pass-then-fail naming the latest failed control).
- P-3.1 `assignStudyV2` accepts `development`, `validation`, and `confirmatory` roles alongside legacy `tuning` and `held_out`, and refuses a digest shared between confirmatory/held-out and development/validation/tuning.
- P-3.2 `study.mjs expose` and `bin/experiment.mjs observe` (shared `recordObservation` path) verify the target archive manifest before writing, record a valid `corpus_exposure` observation in both the episode archive and `<archiveRoot>/.corpus-exposures/`, and hard-refuse (writing zero files) non-archive paths, malformed digests, invalid purposes, or non-boolean `exposed_to_optimizer`.
- P-3.3 Across two separate studies (Study A `development` records exposure via `study.mjs expose`; Study B `confirmatory` evaluates via normal CLI `study.mjs analyze`), `analyzeStudyV2` normalizes digests case-insensitively: mixed-case `exposed_to_optimizer: true` sets `confirmatory_eligible: false` with `"confirmatory corpus previously exposed to optimizer"` (preserving episodes), while matching `exposed_to_optimizer: false` and unrelated `exposed_to_optimizer: true` records do not disqualify an otherwise qualified confirmatory study.
- P-4.1 `validateEvaluationV2` accepts valid `review_funnel` objects and hard-refuses invalid enum values or non-boolean flags.
- P-4.2 `analyzeStudyV2` computes hand-verified `exposure_rate`, `recognition_given_exposure_rate`, `evidence_generation_rate`, `adjudication_accuracy`, and `false_positive_remediation_rate` on arms mixing exposed/unexposed and `not_applicable` stages, asserting numeric `0` when a stage has eligible observations with zero successes and `null` (never `0`) whenever a stage denominator is `0`.
- P-5.1 `assignStudyV2` and `analyzeStudyV2` compute a deterministic canonical SHA-256 `treatment_digest` over full `{workflow: arm.workflow, harness_version: protocol.harness_version}` (verified against an independent expected digest, invariant to key order, distinct for arms differing only in `test_generation` even when `workflow.treatment` is declared), stored canonically in `study.arm_treatment_digests` and `arms[arm_id].treatment_digest` without mutating `study.arms` or episode manifests.
- P-5.2 `analyzeStudyV2` reports zero treatment departures on a fully matching normal archive and table-drives isolated single-component mismatches (`provider`, `harness`, `harness_version`, `reasoning_effort`, and `BUILD_SETTINGS` `budget` keys) asserting the exact departure set for each.
- P-6.1 `parsePlan` extracts `witness_polarity` for `[required-behavior]`, `[forbidden-behavior]`, and `[state-preservation]` in AC trace rows.
- P-6.2 `parsePlan` emits a non-blocking warning (leaving `problems` empty) for an AC tagged `[forbidden-behavior]` without a paired `[required-behavior]` (including in a multi-AC plan where a different AC carries `[required-behavior]`), emits no warning when paired on the same AC, and produces deep-equal output (with no `witness_polarity` property and zero new warnings) on untagged legacy plans.
- P-7.1 `guided-compare.mjs assign` accepts `--purpose development|validation|confirmatory` and `--exposure-log` (supporting both flat records and `study.mjs expose` envelopes, and automatically scanning `<stateDir>/experiments/.corpus-exposures/` when `--exposure-log` is omitted), refusing invalid purpose or malformed log JSON; when `heldout.digest === tuning`, it preserves `assignStudyV2`'s cross-role disjointness refusal (exiting non-zero, writing `assignment-error.json` and `roster.json` with `confirmatory_eligible: false`).
- P-7.2 For valid non-colliding comparisons, running `guided-compare.mjs run` with a deterministic offline `--driver` fixture sets `role: "confirmatory"` when `--purpose confirmatory`, propagates `corpus_fresh` and `confirmatory_eligible: false` with explicit reason when flagged in `--exposure-log` or the default shared ledger, and propagates `corpus_fresh: true` / `confirmatory_eligible: true` with completed `clean` and mutant row outcomes, verified `--budget-calls` arguments, and `clean` false-positive counts in `result.json` for fresh unexposed confirmatory runs.
- P-8.1 All 31 protected base Schema 1 and Schema 2 `test/study-*.test.mjs` contract suites pass unchanged, and `study-sources-registry.test.mjs` verifies every `bin/study*.mjs` file is registered in `server/experiment.mjs` `sources`.
- P-9.1 `docs-research-contract.test.mjs` strips HTML comments, verifies exact operational and section-scoped claims across all four documentation files (December 12 findings for NL2FullStack/RSI-Exam/PatchlessBench, CLI subcommand usage, all 6 control pass/fail expectations, all 3 partition roles + cross-class collision + shared-ledger discovery, all 5 `review_funnel` denominators, `treatment_digest`, and `parsePlan` polarity tag rules), and verifies zero trailing whitespace, CRLF, trailing EOF blank lines, space-before-tab, or merge conflict markers directly in Node (snapshot/container-safe without `.git`).

## Verification

- [regression_check] `node --test plugins/spec-workflow/review-tracker/test/study-analyze-evaluation-selection.test.mjs plugins/spec-workflow/review-tracker/test/study-analyze-manifest-departure.test.mjs plugins/spec-workflow/review-tracker/test/study-analyze-patch-missing.test.mjs plugins/spec-workflow/review-tracker/test/study-analyze-stale-build.test.mjs plugins/spec-workflow/review-tracker/test/study-analyze-unreadable-observations.test.mjs plugins/spec-workflow/review-tracker/test/study-analyze-unreadable-run.test.mjs plugins/spec-workflow/review-tracker/test/study-analyze-window.test.mjs plugins/spec-workflow/review-tracker/test/study-analyze.test.mjs plugins/spec-workflow/review-tracker/test/study-binding-guard.test.mjs plugins/spec-workflow/review-tracker/test/study-candidate-declared-path.test.mjs plugins/spec-workflow/review-tracker/test/study-candidate.test.mjs plugins/spec-workflow/review-tracker/test/study-canonical-sparse.test.mjs plugins/spec-workflow/review-tracker/test/study-cli.test.mjs plugins/spec-workflow/review-tracker/test/study-compat.test.mjs plugins/spec-workflow/review-tracker/test/study-decision-hex.test.mjs plugins/spec-workflow/review-tracker/test/study-decision.test.mjs plugins/spec-workflow/review-tracker/test/study-packet-archived-bytes.test.mjs plugins/spec-workflow/review-tracker/test/study-packet.test.mjs plugins/spec-workflow/review-tracker/test/study-pilots.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-empty-suite.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-expected-failure.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-name.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-parent.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-parts.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-rule.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-runner.test.mjs plugins/spec-workflow/review-tracker/test/study-pin-unicode-name.test.mjs plugins/spec-workflow/review-tracker/test/study-roster-existing-path.test.mjs plugins/spec-workflow/review-tracker/test/study-roster-held-out-case.test.mjs plugins/spec-workflow/review-tracker/test/study-roster-serialization.test.mjs plugins/spec-workflow/review-tracker/test/study-roster.test.mjs`
- [behavioral_test] `node --test plugins/spec-workflow/review-tracker/test/study-sources-registry.test.mjs` after step 2
- [behavioral_test] `node --test plugins/spec-workflow/review-tracker/test/study-qualification.test.mjs plugins/spec-workflow/review-tracker/test/study-exposure.test.mjs plugins/spec-workflow/review-tracker/test/study-treatment-identity.test.mjs plugins/spec-workflow/review-tracker/test/study-bidirectional-witnesses.test.mjs plugins/spec-workflow/review-tracker/test/study-reviewer-funnel.test.mjs plugins/spec-workflow/review-tracker/test/plan-witness-polarity.test.mjs plugins/spec-workflow/review-tracker/test/guided-compare-exposure.test.mjs plugins/spec-workflow/review-tracker/test/docs-research-contract.test.mjs` after step 2, step 3, step 4, step 5

## Receipts (run once, by hand)

- R-1 (host-only Git whitespace check on the four docs from approved base through delivered head): `git diff --check 85f550971885f3ee134762f00679f85021db216e...HEAD -- docs/multi-agent-reliability-research.md docs/experiments.md docs/reliability.md docs/plan-format.md`

## Review record

- **Run ID:** `r-825d2052-067d-42dc-91f1-78ffdf9d5f04`
- **Mode:** `adversary` (consensus gate, confirmation scope `diff`, cycle cap 3)
- **Lanes (2 — flagged under 3):**
  - `codex` (`verify`, lens `AC trace + check strength`, `gpt-6.2-sol`, effort `high`, backup `claude-backup`)
  - `claude-blind` (`discover`, blind, `claude-opus-5-5`, effort `high`, backup `codex-backup`; launched via `clauth start iwc`)
  - Failovers: none. `coverage_not_independent`: none.
- **Cycles used:** 3 / 3 (all strategy `review`):
  - Cycle 1 (`review-synthesis-c1.md`): 13 MAJOR (`F-001`–`F-013`), all fixed and attested `FIXED` by `codex` (`A-001`).
  - Cycle 2 (`review-synthesis-c2.md`): 10 MAJOR (`F-014`–`F-023`, converged down from 13), 3 `[EDGE]` MINOR (`F-024`–`F-026` → `KI-1`–`KI-3`), 2 MINOR (`F-027`–`F-028`); all 10 MAJOR fixed and attested `FIXED` by `codex` (`A-002`, `A-003`, `A-004`).
  - Cycle 3 (`review-synthesis-c3.md`): `claude-blind` dropped to 1 MAJOR (`F-036`, corroborated with `codex` V10); `codex` raised 9 MAJOR (`F-029`–`F-037`) and 1 `[EDGE]` MINOR (`F-038` → `KI-4`), plus `claude-blind` 1 `[EDGE]` MINOR (`F-039` → `KI-5`) and 1 NOTE (`F-040`).
- **Gate result:** `HELD` at cycle cap 3/3 (approval is an override).
- **Unreviewed / unattested residue at cycle cap:**
  - `F-030`–`F-037`: fixes written into snapshot `8bff43a34b7e239607058764abef99d86ff2f85b715262686dae85fecbf295bb` in Cycle 3 without further attestation or blind review.
  - `F-029`: carried unfixed (standalone `node --test` commands vs custom per-pin TAP runner; covered at build time by `bin/check-delta.mjs` rejecting 0-executed runs and the wave-gate verify lane checking every `## Pins` item; tracked alongside `KI-1`).
- **Late findings:** none.
- **Escalated rejections:** none.
- **Known issues:** `.claude/specs/bidirectional-reliability-eval.known-issues.md` (3 open: `KI-2`, `KI-4`, `KI-5`; `KI-1` and `KI-3` dropped 2026-12-12: fixed before ship).
- **Build precondition:** Satisfied — `.spec-ralph/environment.json` revised and approved on `main` (`85f550971885f3ee134762f00679f85021db216e`).
- **Unreviewed post-approval edits (operator-approved 2026-12-12 at Stage 3 pre-build patch):**
  1. Folded `F-029` / dropped `KI-1`: added `plugins/spec-workflow/review-tracker/test/bidirectional-pins.mjs` (adapted from `test/study-pins.mjs`) in Step 1, required `P-<ac>.<n> ` leaf test names across Steps 1–5, changed Step 3 `Depends on:` to `step 1`, and wrapped `AC-1`–`AC-7` and `AC-9` in `## AC trace table` with `node plugins/spec-workflow/review-tracker/test/bidirectional-pins.mjs P-<n> <file>`.
  2. Folded `KI-5` Dec 4–11 baseline details into Step 5 item 1 (ChatGPT link, 5-arm pilot table, 4 pilot cases, Publication & funding section) so clean Stage 3 worktrees preserve the existing note (`KI-5` remains open for the untracked local file merge collision reminder).
  3. Updated Build precondition / Service status notes to reflect the approved `.spec-ralph/environment.json` on `main` and dropped `KI-3`.
