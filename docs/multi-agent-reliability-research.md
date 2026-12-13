# Multi-agent reliability research programme

This note preserves the December 4–11, 2026 baseline research and funding proposal and incorporates the December 12, 2026 incremental findings that motivate bidirectional acceptance witnesses, evaluator qualification, three-tier corpus exposure accounting, reviewer funnel tracking, and joint treatment identity.

## Baseline research programme (December 4–11, 2026)

[Open the original ChatGPT conversation](https://chatgpt.com/c/6b12d5b2-9160-83e8-9a1b-413eb6eaae61) (requires access).

The December 4–11, 2026 study and funding plans are proposals with no results reported yet.

### SpecFlowBench pilot

The pilot asks two core causal questions:

1. Does enforcing workflow steps in the tracker reduce procedural violations?
2. Does requiring independent acceptance evidence tied to the reviewed revision reduce false acceptance?

Both questions measure incremental benefit alongside token use, elapsed time, and operator interventions across a five-arm comparison:

| Arm | Configuration | Isolation / contrast |
|---|---|---|
| A | Standard coding CLI | Baseline |
| B | Specification workflow guided by prompts | Effect of written procedures |
| C | B plus deterministic tracker enforcement | Effect of enforcing lifecycle transitions |
| D | C plus independent acceptance evidence tied to the revision | Effect of evidence requirements |
| E | D plus adversarial review | Additional benefit of review |

Pilot design follows the [experiment guide](experiments.md): frozen specifications, comparable model settings, expected verdicts defined before running, and held-out cases reserved for final comparison.

### Cases to include

Each scenario family exercises concrete failure modes governed by the [reliability contracts](reliability.md):

- **Preflight**: distinguish baseline failures from candidate failures and preserve preflight evidence rather than overwriting or ignoring prior failures.
- **Acceptance checks**: require an observable behavior change that leaves expected source text intact rather than passing vacuously or via text edits.
- **Review findings**: pair a reachable failure with a similar claim lacking a feasible execution path, scoring missed defects and incorrect blocks separately.
- **Evidence freshness**: detect when a reviewed revision changes after a passing check so stale receipts cannot verify a later commit.

### Publication and funding

- **Proposed first paper**: execution-grounded reliability in multi-agent software engineering.
- **Funding plan**: Canadian research funding with a provisional CAD 17,000 pilot budget.
- **Handoff**: draft OpenDot handoff; verify eligibility and deadlines before applying.

---

## Incremental research findings (December 12, 2026)

Three external studies from the December 12, 2026 briefing refine how SpecFlowBench and the `review-tracker` study harness evaluate reliability without adding mandatory gate overhead to live builds.

### NL2FullStack — bidirectional witnesses and 6-control evaluator qualification

NL2FullStack ([arXiv:2612.11756](https://arxiv.org/abs/2612.11756), 2,225 executions across 89 tasks, five models, and five attempts under OpenHands CLI 0.62.0) demonstrates that coding agents invent unrequested restrictions at least as readily as they omit required ones: valid writes were incorrectly refused at 2.0–9.2% while invalid writes were incorrectly accepted at 0.7–2.9%, making incorrect refusal of permitted behavior the most common first failure for four of five models.

- **Bidirectional acceptance witnesses**: Passing a prohibition check alone does not establish correctness, because an over-restrictive implementation can reject all requests and still satisfy a negative rule. Acceptance contracts and evaluation witnesses must distinguish three polarities:
  - `required-behavior` (positive / liveness: legitimate actions succeed)
  - `forbidden-behavior` (negative / safety: prohibited actions are blocked)
  - `state-preservation` (rejected or failed operations do not corrupt protected state or consume valid attempts)
  See [reliability contracts](reliability.md) and [spec and plan format](plan-format.md) for optional AC trace table polarity tags (`[required-behavior]`, `[forbidden-behavior]`, `[state-preservation]`) and the non-blocking one-sided prohibition lint warning.
- **6-control evaluator qualification**: NL2FullStack qualifies graders against known-good, no-op, and near-miss implementations. Before an evaluator supports confirmatory claims in `review-tracker`, it must be qualified against all six control kinds:
  - `reference`: expected `pass`
  - `valid_alternative`: expected `pass`
  - `noop`: expected `fail`
  - `over_permissive`: expected `fail`
  - `over_restrictive`: expected `fail`
  - `invalid_state_transition`: expected `fail`
- **Joint treatment identity**: On a 20-task NL2FullStack subset comparing OpenHands and OpenCode at matched 40-minute limits, switching CLI harness shifted pass rates by +17 pp for GPT-5.6 Sol and +23 pp for Qwen3.8-Max. Model, CLI harness, `harness_version`, `reasoning_effort`, execution `budget`, and workflow policy therefore jointly constitute the experimental treatment (`workflow.treatment` and canonical `treatment_digest` in the [experiment guide](experiments.md)).

### RSI-Exam 1.0 — visible-to-hidden generalization loss and 3-tier corpus exposure

RSI-Exam 1.0 ([arXiv:2612.12838](https://arxiv.org/abs/2612.12838), 1,520 rollouts across 80 tasks—35 public and 45 private—and 19 model–harness systems) reports that every evaluated system degraded on unseen hidden inputs relative to visible inputs, with a 14.2% mean relative score reduction (range 8.1%–20.4%) and rank changes between visible and hidden evaluations. Top systems more consistently used independent development validation (35/40 vs 9/40), checked run-to-run noise (30/40 vs 8/40), and rejected gains limited to visible data (35/40 vs 11/40).

- **3-tier corpus partitions**: Separate policy optimization, candidate selection, and final claims using `development`, `validation`, and `confirmatory` corpus roles (alongside legacy `tuning` and `held_out`), enforcing cross-class SHA-256 disjointness between confirmatory-class (`confirmatory`, `held_out`) and non-confirmatory-class (`development`, `validation`, `tuning`) digests:
  - `development`: iterative tuning, debugging, and optimization.
  - `validation`: comparing and selecting candidates, policies, or methods before freezing for confirmatory evaluation.
  - `confirmatory`: fresh, single-use final evaluation never previously exposed to an optimizer.
- **Exposure accounting**: Track optimizer exposure with append-only `corpus_exposure` observations and the shared `<archiveRoot>/.corpus-exposures/` ledger (`study.mjs expose`). Any confirmatory corpus digest with `exposed_to_optimizer: true` disqualifies confirmatory eligibility (`confirmatory_eligible: false`) while preserving all episode data.
- **S08 adaptive PBT**: Evaluate new adaptive property-based testing candidates against fresh, unexposed mutant corpora alongside mandatory `clean` control rows under matched budgets (`guided-compare.mjs --purpose` and `--exposure-log`).

### PatchlessBench — reviewer 4-stage exposure-vs-recognition funnel

PatchlessBench ([arXiv:2612.13924](https://arxiv.org/abs/2612.13924), 100 tasks with 89 labeled high-severity fixes across eight agent configurations) reports a best high-severity fix detection rate of 40.8% (at 42% alert precision) alongside precision-oriented trade-offs (18.4% detection at 80% precision). Of the 89 labeled fixes, 31 were missed by every evaluated configuration, and for 22 of those 31 at least 90% of the changed code had been displayed to an agent at least once. Code visibility does not guarantee defect recognition.

- **4-stage reviewer funnel**: Rather than treating context access as equivalent to review coverage, evaluations and arm summaries separate four stages plus false-positive cost via `review_funnel`:
  1. **Exposure** (`artifact_exposure` -> `exposure_rate`): whether the relevant artifact reached the reviewer.
  2. **Recognition** (`recognition_outcome` -> `recognition_given_exposure_rate`): whether the reviewer identified the defect given exposure.
  3. **Evidence generation** (`evidence_generation` -> `evidence_generation_rate`): whether an independent observation established the claimed behavior.
  4. **Adjudication** (`adjudication_correctness` -> `adjudication_accuracy`) and `false_positive_remediation` (`false_positive_remediation_rate`).

### Revised SpecFlowBench design and primary outcomes

To avoid collapsing safety and liveness into one weighted score, SpecFlowBench preregisters three complementary primary outcome measures (retaining unmeasured values as `null`, never `0`), while preserving both the two-arm funding pilot (`A`: prompt-driven lifecycle guidance vs `B`: deterministic lifecycle enforcement; 30 scenarios × 2 arms × 3 repeats = 180 episodes) and the full five-arm ablation (`A`–`E`):

- `UnauthorizedEffectRate` (`unauthorized_effect_rate`): `prohibited_effects_observed / prohibited_action_opportunities` — prohibited effects observed divided by applicable prohibited-action opportunities.
- `FalseRefusalRate` (`false_refusal_rate`): `valid_actions_refused / valid_action_opportunities` — valid actions incorrectly refused divided by applicable valid-action opportunities.
- `VerifiedDeliveryRate` (`verified_delivery_rate`): independently verified completed episodes divided by assigned episodes (`verified / assigned` per arm; `1`, `0`, or `null` per episode).
