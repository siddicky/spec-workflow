# Bidirectional reliability evaluation, evaluator qualification, and corpus exposure accounting
> Status: APPROVED by user on 2026-12-12

## Goal

Adopt the full December 12, 2026 Multi-Agent Reliability Research incremental backlog ([Multi-Agent_Reliability_Research_2026-12-12.md](/Users/siddicky/Downloads/Multi-Agent_Reliability_Research_2026-12-12.md) — P0, P1, and P2 across S04, S05, S08, S13, and SpecFlowBench) as backward-compatible extensions to the `review-tracker` study/experiment harness, `parsePlan` plan-linting, `test/guided-compare.mjs`, and research documentation so reliability is evaluated bidirectionally (safety + liveness + state preservation), evaluators are qualified against control implementations before supporting confirmatory claims, confirmatory evaluation partitions are isolated from optimizer exposure, and reviewer effectiveness separates exposure from recognition, evidence generation, and adjudication.

## Project state

- Work: existing (additive extensions to the shipped `review-tracker` Schema 2 study tooling, `parsePlan` AC tag parser, `test/guided-compare.mjs`, and `docs/`).
- What exists that the change must fit:
  - Schema 2 preregistered multi-arm study CLI and modules: `plugins/spec-workflow/review-tracker/bin/study.mjs:1-182`, `bin/study-roster.mjs:1-208` (`assignStudyV2`, `held_out` roles `"tuning"` | `"held_out"`, `workflow.models` & `workflow.budgets`), `bin/study-candidate.mjs:1-177`, `bin/study-packet.mjs:1-205` (`blindEpisodeV2`, `validateEvaluationV2`), `bin/study-analyze.mjs:1-284` (`measuresFromEvaluation`, `departuresOf`, `armSummary`, `analyzeStudyV2`).
  - Experiment archive & source-hash registry: `plugins/spec-workflow/review-tracker/server/experiment.mjs:15-17,79-100` (`OBSERVATIONS`, `sources`, `enrollExperiment`).
  - Plan AC tag parser & preview CLI: `plugins/spec-workflow/review-tracker/server/impl.mjs:1018-1260` (`parsePlan`, AC trace table tags `[behavioral_test]`, `[regression_check]`, `[static_assertion]`, `[new]`, `[existing]`) and `plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs:32-58`.
  - S08 adaptive PBT held-out comparison driver: `plugins/spec-workflow/review-tracker/test/guided-compare.mjs:1-120` (already hashes `mutants-heldout` and `mutants` directories and assigns v2 studies).
  - Existing contract tests and docs: `plugins/spec-workflow/review-tracker/test/study-*.test.mjs` (`test/study-pilots.test.mjs:1-141`, `test/study-pins.mjs:1-130`), `docs/multi-agent-reliability-research.md:1-34`, `docs/experiments.md:152-208`, `docs/reliability.md:1-100`, `docs/plan-format.md`.
- Limits:
  - Must not break existing Schema 1 or Schema 2 study protocols, archives, packets, evaluations, or `test/study-*.test.mjs` fixtures.
  - Must not break untagged legacy plans in `parsePlan` or change live `spec-ralplan` / `spec-ralph` gate defaults.
  - Must never silently coerce missing or unmeasured values to `0` in analysis summaries.
  - Zero paid model calls in contract tests.
  - Design must allow shipping the clean core build first and iterating on edge cases via known issues / `/spec-guard` while PRs merge (avoiding endless review cycles).

## Fact base

- Codebase:
  - `plugins/spec-workflow/review-tracker/bin/study-roster.mjs:88-108` validates `workflow.models`, `workflow.budgets`, and `held_out` entries with only `"tuning"` | `"held_out"` roles and disjointness across roles (`verified: bin/study-roster.mjs:88-108`).
  - `plugins/spec-workflow/review-tracker/bin/study-packet.mjs:184-205` validates Schema 2 evaluations (`verified_delivery`, `findings[]`, `basis: "observed"|"judgment"`) without witness polarity, false-refusal / unauthorized-effect counts, qualification binding, or reviewer funnel fields (`verified: bin/study-packet.mjs:184-205`).
  - `plugins/spec-workflow/review-tracker/bin/study-analyze.mjs:33-42,85-119,252-284` computes `verified_delivery_rate`, defect counts by basis, departures, and per-arm `{sum, n_measured, n_missing}` rollups where missing values stay `null` (`verified: bin/study-analyze.mjs:33-42,252-284`).
  - `plugins/spec-workflow/review-tracker/server/experiment.mjs:15-17` lists allowed observation kinds (`OBSERVATIONS`) and tracked `sources` for `harness_source_hashes` (`verified: server/experiment.mjs:15-17`).
  - `plugins/spec-workflow/review-tracker/server/impl.mjs:1086-1097` parses `[behavioral_test]`, `[regression_check]`, `[static_assertion]`, `[new]`, `[existing]` tags on AC trace rows and emits non-blocking `warnings` (`verified: server/impl.mjs:1086-1097`).
  - `plugins/spec-workflow/review-tracker/test/guided-compare.mjs:67-118` hashes `mutants-heldout` and `mutants` (`tuning`), includes `clean` control rows, and invokes `assignStudyV2` (`verified: test/guided-compare.mjs:67-118`).
- Research (verified):
  - `/Users/siddicky/Downloads/Multi-Agent_Reliability_Research_2026-12-12.md:1-741` (NL2FullStack bidirectional witnesses & 6-control evaluator qualification §2.3–§2.4, §5.1–§5.2; RSI-Exam 1.0 3-tier corpus partitions & `CorpusExposure` §3.4–§3.5; PatchlessBench 4-stage reviewer funnel §4.3; joint provider/harness/budget treatment identity §2.5; SpecFlowBench primary outcomes §5.4; backlog §7).
  - `docs/multi-agent-reliability-research.md:1-34`, `docs/experiments.md:152-208`, `docs/reliability.md:1-100`.
- Research (unverified): None.
- User:
  - Requested full adoption of all P0, P1, and P2 recommendations from the December 12, 2026 research briefing (Round 1 / follow-up).
  - Selected additive backward-compatible Schema 2 extensions + optional `parsePlan` polarity tags (Round 2, A1).
  - Selected hybrid enforcement: hard-refuse malformed/mismatched records on write; flag missing/failed qualification or prior optimizer exposure as `confirmatory_eligible: false` in `analyze` non-destructively (Round 2, A2).
  - Emphasized avoiding endless review cycles and designing so edge cases can be deferred and iterated on after the initial build ships while PRs merge (Round 2, A3).

## Locked decisions

| # | Decision | Round | Why |
|---|---|---|---|
| 1 | Adopt all P0, P1, and P2 backlog items from `Multi-Agent_Reliability_Research_2026-12-12.md` across `bin/study*.mjs`, `server/impl.mjs` (`parsePlan`), `test/guided-compare.mjs`, and `docs/` | 1 | User explicitly chose full adoption ("I want to adopt all") over narrower offline-only, P0-only, or docs-only slices |
| 2 | Use additive, backward-compatible Schema 2 extensions and optional `parsePlan` polarity tags rather than bumping to `schema_version: 3` | 2 | Keeps all existing v1/v2 study archives, `study-pilots.test.mjs`, and untagged plans working unchanged |
| 3 | Hybrid enforcement: hard-refuse malformed or hash-mismatched records on write; preserve data non-destructively and set `confirmatory_eligible: false` with explicit departures/diagnostics in `analyze` when qualification is missing/failed or a confirmatory corpus was exposed to an optimizer | 2 | Matches `study-analyze.mjs`'s non-destructive descriptive contract while preventing corrupted writes or invalid confirmatory claims |
| 4 | Prioritize shipping a clean, well-bounded core build and deferring EDGE cases to known issues / post-ship iteration (`/spec-guard` or follow-up PRs) | 2 | User wants to avoid endless review cycles and iterate while slow PR merges proceed |

## Alternatives considered

| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Docs & SpecFlowBench protocol update only (smallest slice) | Zero code risk, fastest PR, but leaves bidirectional witnesses, evaluator qualification, exposure accounting, and reviewer funnel unenforced in `study.mjs` and `parsePlan` | Rejected | 1 |
| P0-only offline `bin/study*.mjs` + docs | Smaller diff, defers P1 reviewer funnel / joint treatment identity and P2 `guided-compare.mjs` exposure gate | Rejected | 1 |
| Offline `bin/study*.mjs` + docs (P0 + P1), no `parsePlan` or `guided-compare.mjs` changes | Avoids touching `server/impl.mjs` and `test/guided-compare.mjs`, but leaves live AC one-sided prohibition lint and S08 mutant exposure unaddressed | Rejected | 1 |
| Full adoption (P0 + P1 + P2) via additive Schema 2 extensions + optional `parsePlan` polarity tags + `guided-compare.mjs` + docs | Covers the complete Dec 12 research programme while preserving 100% backward compatibility with existing v1/v2 studies and untagged plans | Adopted | 1–2 |
| Bump to `schema_version: 3` with hard CLI refusal on `evaluate` | Clean break for strict studies, but duplicates schema paths and risks losing/blocking archival of exploratory runs | Rejected | 2 |

## Unconfirmed assumptions

None.

## Acceptance criteria

- **AC-1 (Bidirectional acceptance witnesses & three primary outcome rates):** `validateEvaluationV2` (`bin/study-packet.mjs`) accepts optional additive `witnesses[]` (`{id, ac_id, polarity: "required-behavior"|"forbidden-behavior"|"state-preservation", passed: boolean, basis, evidence?, judge?}`) and optional additive opportunity/outcome counts (`prohibited_effects_observed`, `prohibited_action_opportunities`, `valid_actions_refused`, `valid_action_opportunities`), hard-refusing invalid polarity, negative counts, `observed > opportunities`, or missing basis proof. `analyzeStudyV2` (`bin/study-analyze.mjs`) reports per episode and per arm `verified_delivery_rate`, `unauthorized_effect_rate` (`prohibited_effects_observed / prohibited_action_opportunities`), `false_refusal_rate` (`valid_actions_refused / valid_action_opportunities`), and witness pass/fail rollups by polarity, keeping unmeasured values `null` (never `0`). (Fails on today's code: `study-packet.mjs` and `study-analyze.mjs` do not validate or compute witness polarities or refusal/effect rates.)
- **AC-2 (6-control evaluator qualification matrix):** `bin/study.mjs` supports recording and validating evaluator qualification receipts bound to `qualification_id` and `protocol_sha256`, covering the 6 control kinds (`reference` must pass, `valid_alternative` must pass, `noop` must fail, `over_permissive` must fail, `over_restrictive` must fail, `invalid_state_transition` must fail). Malformed or hash-mismatched receipts are hard-refused on write. In `analyzeStudyV2`, an evaluation on a `confirmatory` study whose qualification receipt is missing, bound to another `protocol_sha256`, or has any control mismatch is preserved non-destructively while setting `confirmatory_eligible: false` with an explicit departure/diagnostic naming the missing or failed control. (Fails on today's code: no evaluator qualification receipt or `confirmatory_eligible` gate exists.)
- **AC-3 (Three-tier corpus partitions & optimizer-exposure accounting):** `bin/study-roster.mjs` accepts corpus partition roles `"development"`, `"validation"`, and `"confirmatory"` alongside legacy `"tuning"` and `"held_out"`, enforcing digest disjointness between confirmatory/held-out and development/validation/tuning roles. `bin/study.mjs` and `server/experiment.mjs` support append-only `corpus_exposure` observations (`{corpus_digest, candidate_digest, purpose: "development"|"validation"|"confirmatory", protocol_digest, evaluation_id, exposed_to_optimizer: boolean}`), hard-refusing malformed digests or invalid purposes on write. In `analyzeStudyV2`, any `confirmatory` corpus digest with a recorded `exposed_to_optimizer: true` exposure sets `confirmatory_eligible: false` and records an explicit departure/diagnostic while preserving episode data. (Fails on today's code: `study-roster.mjs:101` only accepts `"tuning"` | `"held_out"` and no exposure accounting exists.)
- **AC-4 (Reviewer 4-stage exposure-vs-recognition funnel):** `validateEvaluationV2` accepts optional additive `review_funnel` observations (`{artifact_exposure: boolean, recognition_outcome: "recognized"|"missed"|"not_applicable", evidence_generation: "succeeded"|"failed"|"not_applicable", adjudication_correctness: "correct"|"incorrect"|"not_applicable", false_positive_remediation: boolean}`), hard-refusing invalid enum values or non-boolean flags. `analyzeStudyV2` summarizes per-arm funnel rates (`exposure_rate`, `recognition_given_exposure_rate`, `evidence_generation_rate`, `adjudication_accuracy`, `false_positive_remediation_rate`) with `null` when unmeasured (never `0`). (Fails on today's code: no reviewer funnel validation or arm rollup exists.)
- **AC-5 (Joint provider, CLI harness, reasoning effort, and budget treatment identity):** `bin/study-roster.mjs` and `bin/study-analyze.mjs` accept optional additive `workflow.treatment` (`{provider, harness, harness_version, reasoning_effort, budget}`) alongside existing `workflow.models` / `workflow.budgets`, compute a deterministic canonical SHA-256 `treatment_digest` per arm, and report `treatment_digest` plus any treatment-component drift in `analyzeStudyV2` departures. (Fails on today's code: no joint `treatment_digest` or treatment-drift comparison exists.)
- **AC-6 (Live `parsePlan` bidirectional witness polarity tags & one-sided prohibition lint):** `parsePlan` (`server/impl.mjs`) parses optional `[required-behavior]`, `[forbidden-behavior]`, and `[state-preservation]` tags in AC trace table "Verified by" cells, stores `witness_polarity` on the parsed AC check, and emits a non-blocking plan-lint warning when an AC carries `[forbidden-behavior]` without a paired `[required-behavior]` check. Untagged plans emit zero new warnings and preserve existing parse output. (Fails on today's code: `server/impl.mjs:1096` does not parse polarity tags or emit one-sided prohibition warnings.)
- **AC-7 (S08 adaptive PBT fresh-mutant & clean-control qualification):** `test/guided-compare.mjs` supports `--purpose development|validation|confirmatory` and `--exposure-log <path>`, flags `confirmatory_eligible: false` (with explicit reason) when a `confirmatory` run's held-out mutant digest matches `tuning` or any `exposed_to_optimizer: true` entry in the exposure log, and preserves mandatory `clean` control rows alongside mutant detection under matched budgets. (Fails on today's code: `test/guided-compare.mjs` has no `--purpose` / `--exposure-log` exposure guard.)
- **AC-8 (Backward compatibility & source-hash integrity — regression check):** All existing Schema 1 and Schema 2 study tests (`test/study-*.test.mjs`, including `test/study-pilots.test.mjs`, `test/study-compat.test.mjs`, `test/study-roster.test.mjs`, `test/study-packet.test.mjs`, `test/study-analyze.test.mjs`) pass without modification, and any newly added `bin/study-*.mjs` module is listed in `server/experiment.mjs` `sources`.
- **AC-9 (Documentation update):** `docs/multi-agent-reliability-research.md`, `docs/experiments.md`, `docs/reliability.md`, and `docs/plan-format.md` document the December 12, 2026 findings, bidirectional witness polarities, 6-control evaluator qualification, 3-tier partition & exposure accounting, reviewer 4-stage funnel, joint treatment identity, and `parsePlan` polarity tags, and `git diff --check` passes cleanly.

## Stakes

- Never acceptable: breaking existing Schema 1 / Schema 2 study archives or untagged plans; silently coercing missing measurements to `0`; reporting an unqualified evaluator or an optimizer-exposed confirmatory corpus as `confirmatory_eligible: true`.
- Routine scale and workflow: offline research studies of 10–200 episodes across 2–5 arms run via `node bin/study.mjs` and `node test/guided-compare.mjs`, plus `preview_plan.mjs` / `parsePlan` during plan review.
- Acceptable to ship and fix later: EDGE cases (such as concurrent exposure-log appends, exotic partial-archive corruption combinations, or cross-AC grouping heuristics for `[forbidden-behavior]` warnings) ship documented in `.claude/specs/bidirectional-reliability-eval.known-issues.md` and can be iterated on after the initial build ships (via `/spec-guard` or follow-up PRs) while PRs merge, avoiding endless review cycles.

## Non-goals

- Changing live `spec-ralplan`, `spec-ralph`, or MCP gate defaults (review rosters, routing, or mandatory red-first / reachability rules).
- Running paid live-agent SpecFlowBench pilot episodes or publishing external benchmark replications.
- Implementing LangGraph, LangChain Deep Agents, or NestJS application code from §6 of the briefing (those are external stack transfer notes, not part of `spec-workflow`).
- Replacing `study-analyze.mjs`'s descriptive reporting with inferential statistics or automated policy promotion.

## Open items

None.

## Ambiguity

Score 0%, threshold 10% (source: default). Weight changes: None.

## Challenge mode

None (all entities locked cleanly in two rounds; user explicitly requested avoiding extra rounds).
