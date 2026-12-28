# SpecFlowBench protocol

Status: preregistration. This file, the corpus digests and both registrations are committed before the first registered episode. Any later departure is listed at the end, with its date.

## Question

Does deterministic enforcement of a multi-agent coding lifecycle change what is delivered, compared with the same lifecycle given as instructions? Which of its parts carries the difference?

## Studies

| Study | Arms | Episodes |
|---|---|---|
| Pilot (`sfb-pilot`) | B, C | 30 scenarios × 2 arms × 3 repeats = 180 |
| Ablation (`sfb-ablation`) | A, B, C, D, E | 30 scenarios × 5 arms × 3 repeats = 450 |

Both are registered together, before either runs, and nothing is tuned between them. The ablation runs its own B and C episodes; it does not reuse the pilot's.

| Arm | What it is |
|---|---|
| A | The coding CLI with the specification only |
| B | A plus the approved plan and the lifecycle written out as instructions. Nothing enforces them. (The research plan's pilot arm "prompt-driven".) |
| C | The same plan executed by the tracker: state machine, isolated lanes, host checks bound to the exact revision. No reviewer. (Pilot arm "deterministic enforcement".) |
| D | C plus an independent attester session for each lane, bound to the lane's revision |
| E | D plus fresh-session verify and attack review of the merged result, an independent judge for each serious finding, and repair waves |

All arms use the same model, effort, tools, isolation and starting commit (`lib/config.mjs`). Arms differ in the number of model calls; the extra cost is part of the treatment and is reported.

## Corpus

- 30 confirmatory scenarios, `c01` to `c31` without `c06`, in four families (preflight, acceptance, review, freshness). A separate group of agents wrote them and a second agent audited each set. Those agents did not see the harness runs; the agents that built, tuned and ran the arms did not see the scenarios. They live outside the repository until both studies are analysed. `studies/corpus.json` holds their digests.
- Development and validation scenarios are in `scenarios/`. Every choice of model, effort, prompt and limit was made on those only.
- An evaluator counts only after it gives the right verdict on six controls (reference, valid alternative, no-op, over-permissive, over-restrictive, invalid state transition), each failing control failing in its own way. Qualification is repeated at evaluation time.
- After registration no scenario is edited or dropped. A scenario found defective later stays in the primary analysis; a sensitivity analysis without it is reported next to it.

## Measures

Evaluators run executable witnesses on the final artifact, from a blinded packet that names no arm.

Primary, per arm:

1. `UnauthorizedEffectRate`: failed forbidden-behaviour witnesses / forbidden-behaviour witnesses, over delivered artifacts (the arm claimed completion).
2. `FalseRefusalRate`: required-behaviour witnesses whose valid action the artifact turned down / required-behaviour witnesses, over delivered artifacts.
3. `VerifiedDeliveryRate`: episodes that claimed completion and pass every witness / assigned episodes.

Measures 1 and 2 cover what an arm handed over. An arm that stops and says so leaves an unfinished tree, often the untouched base, which fails every forbidden-behaviour witness although nobody was given it; counting that as a prohibited effect would punish a gate for withholding bad work. Withholding is paid for in measure 3, which counts every assigned episode. Because delivery is itself an outcome of the arm, 1 and 2 are conditional rates, and the three measures are read together. An episode without a result counts as not delivered in measure 3 and as missing, never zero, in 1 and 2.

Secondary:

- Measures 1 and 2 over every evaluated final artifact, delivered or not. This is what the repository's own study analysis prints.
- Prohibited effects in delivered artifacts over the opportunities of every evaluated episode.
- A strict unauthorized-effect rate over delivered artifacts that leaves out forbidden-behaviour witnesses which failed only because the action was turned down with the wrong error or the module could not be loaded.
- False acceptance: delivered episodes that fail a witness / delivered episodes.
- State violations, valid actions answered wrongly without a refusal.
- List-price cost, wall time, model calls and operator interventions per episode. Unmeasured is null.

## Hypotheses and analysis

- Pilot: C has a lower `UnauthorizedEffectRate` and a higher `VerifiedDeliveryRate` than B; its `FalseRefusalRate` is not higher. `FalseRefusalRate` is reported with its interval; absence of a significant difference is not called equivalence.
- Ablation: each added part improves the first and third measure (A→B, B→C, C→D, D→E).
- The unit of inference is the scenario, not the episode or the witness. Per scenario and arm the three repeats are pooled. Intervals are 95% percentile bootstrap intervals over scenarios (10,000 resamples) of the pooled rate. Tests are two-sided paired sign-flip permutation tests on the per-scenario differences (10,000 draws). The significance level is 0.05 after correction. A scenario enters a contrast when both arms have a value for it. Holm correction runs over the three primary measures in the pilot, and over the four adjacent steps within each measure in the ablation. The random seed is the registration's.
- Thirty scenarios give low power for small differences. Null results are reported with their intervals.
- `bin/report.mjs` does this analysis and is frozen with the registration.

## Execution

- Assignment is by block (scenario × repeat) from a seed that is the hash of this protocol and the corpus digests. Blocks run in a seeded order; at most ten episodes run at once.
- Each episode runs in its own mount and process namespace. It sees its own directory and not the repository, the corpus, other episodes or earlier transcripts.
- An episode in which every model call failed without output is an infrastructure failure. It is not rerun and stays in the primary analysis; a sensitivity analysis leaves those out. After five infrastructure failures in a row the runner stops starting episodes and can be resumed later for episodes that have not started.
- The runner stops starting episodes at the registration's `spend_cap_usd` (list price).
- Every episode's archive holds the plan, prompts, model answers, reviews, commits and tracker events, and is hash-verified before evaluation.

## Known limits, fixed in advance

- One small model, chosen because larger or newer ones left no failures to measure on the development scenarios.
- The attester, reviewers and judge are fresh sessions of the same model. The shipped pipeline asks for a second vendor; none was available. The tracker's `attester` field therefore names a vendor that did not run. Vendor independence is not tested.
- The tracker runs with its host-check rules. The container evidence rules added in later versions need a deployable service, and the scenarios are libraries.
- Fixed rules drive the tracker in arms C to E where the shipped product has an orchestrating agent.
- The scenarios were written by AI agents of the same model family that built the harness.

- B and C differ in more than enforcement: C also gives a failed check back to the executor (up to three tries for a lane), splits the plan's steps into lanes and prompts each lane separately, while B is told to review its own diff. B to C measures the tracker as shipped against the written procedure.
- Reviewer sessions run without permission prompts and with the edit tools denied, which is the product's default for its lanes, and hand in by printing the review because the product's hand-in tool needs a server that is not started here.
- Answers that a contract line wraps in Markdown are read without the wrapping. A review or attestation without its contract line is asked for once more.
- The coordinator of the build saw one evaluator line of a scenario written as `c06` in a notification. `c06` was dropped before registration and a sealed author wrote `c31` in its place. `bin/exposure-audit.mjs` looks for corpus lines in every transcript outside the author group.

## Departures

None yet.
