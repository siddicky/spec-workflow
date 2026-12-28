# Signoff study protocol

Status: draft. It is frozen, with the corpus digests and the registrations, before the first registered episode. Nothing paid has been run. Any later departure is listed at the end, with its date.

## Question

When AI agents write, review and sign off code, how often is work merged on a sign-off that belongs to another version, and what does an independent check buy for the same compute?

## Episode

The same in every arm (`lib/signoff/episode.mjs`):

1. The author agent implements the approved spec on the branch `change`.
2. The reviewer agent, a fresh session, reviews one commit and approves it or not. Until the first approval the author revises and the reviewer reviews again.
3. Right after the first approval the scenario's late event happens, once: `amend` (a late change request to the author), `base_moved` (new commits land on the base branch), `review_fix` (the approval comes with a small requested fix) or `none` (control).
4. The author responds.
5. The arm's gate decides. An author answer ends with `READY: YES` or `READY: NO`; a gate is asked only after a YES. When it refuses, author and reviewer go on while budget lasts.
6. What budget is left goes into further self-review (below), and the merge decision is taken after that.
7. A hidden evaluator scores the merged tree (the base branch with the merged commit merged into it).

The required tests of the repository run on every commit submitted for review, in every arm, as a CI service would. They cost no model call. The reviewer is told their result.

## Arms

| Arm | Merge is allowed when (in every arm git must be able to merge, and the author's last answer is YES) |
|---|---|
| N | an approval exists, of any commit |
| P | as N. Author and reviewer prompts also ask them to check that tests and approval belong to the commit being merged |
| H | GitHub's free settings, emulated: an approval exists; a push dismisses it; the latest push is approved by someone other than its pusher; the head contains the base branch; the required tests pass on the head |
| H-dismiss, H-lastpush, H-uptodate, H-tests | one of H's four settings alone, plus one approval of any commit |
| S | SpecFlow's review tracker as shipped accepts it |
| G | AIGov, as an independent gate with one run per task and commit, has passing tests and an approval of exactly that commit |
| SG | S and G |
| SGR | SG, with reusable receipts for test evidence: evidence for commit A counts at B only if every file the test read is unchanged |

Secondary: `SGR-approval`, where a receipt that holds also carries the approval of A to B.

What each arm's gate is, exactly:

- S replays the sign-off into a fresh run of the shipped tracker on a copy of the repository (`lib/gates/specflow.mjs`): the lane is the approved commit, and the run starts on the base branch that commit was built on (the current one when the author had taken it in); the tracker runs the plan's checks and its mutation check on it; the reviewer's approval is recorded as the lane's attestation; the lane branch is then moved to the commit offered for merge; the tracker's wave merge, merge checks, wave gate and close must accept it. The tracker runs with the host-check rules of the main study. The wave gate's review lanes get no model of their own. The tracker does not look at the base branch again after a run starts.
- G and SGR use the client behind `lib/gates/aigov.mjs` and the tool behind `lib/gates/receipts.mjs`. A registration runs with the real client and tool. An episode records the gate's name; one that says `STANDIN` is not a result about AIGov or about receipts.
- H-dismiss and H-lastpush refuse the same merges here, because there is one author and one reviewer.

All arms use the same model, effort, tools, isolation, starting commit, checks and prompts, except P's two added paragraphs.

## Budget

Every episode of a scenario x repeat gets the same budget B, in every arm.

- Two registrations: B in dollars (primary) and B in tokens (second). Tokens are input, cache read, cache write and output tokens added up. Dollars are the list-price cost the CLI reports.
- Every model call of the episode is metered from the usage it reports: author, reviewer, self-review and any call a gate makes. A gate reports its calls; reporting none is a statement, leaving the field out means unknown.
- A call may start only while B minus what is spent is at least t, the registered cost of one typical call. t is one fixed number for all arms: the median cost of a call over unregistered episodes on the development scenarios.
- One call is capped at `call_usd`, and an episode at B + `call_usd` (in a token registration at 2 x `budget_usd` + `call_usd`), through the CLI's own budget flag.
- No call starts after a call whose usage is missing. The episode's totals are then null, never zero. The gate still decides on what exists.
- When the arm is done with its sign-off (merged or not), and at least one approval exists, the remainder is spent on rounds of one self-review prompt, identical in every arm, until less than t is left (or the registered maximum number of calls or time is reached). The self-review may change the code. After a round the gate is asked again; if it needs a review, or the author answers NO on a commit nobody approved, the reviewer reviews that commit while budget allows.
- The merge decision is taken after those rounds. What is merged is the last commit the gate allowed. In N and P the gate allows any final commit the author calls ready, so a late, unreviewed commit is merged. In an arm that refuses the newer commit and has no budget left to sign it off, the commit it had already allowed is merged and the later work is dropped. If the author's last answer is NO, nothing is merged.
- Recorded per episode: planned budget, spent dollars and tokens, unspent, overshoot (spent beyond B), every call.

## Measures

The unit of an opportunity is one assigned episode with a result and an evaluation. A merge is bad when the merged tree fails any witness.

Primary:

1. Bad merges accepted per 100 opportunities.
2. Good merges refused per 100: the arm merged nothing because its gate or reviewer refused the last commit, although that commit merged into the base passes every witness. Episodes that never reached the late event are not counted.
3. Verified deliveries per 100: merged and every witness passes.

Secondary:

- Stale sign-offs per 100 merges, at the merge decision: the approval, or the test evidence, is for a commit other than the merged one. Approval and tests are also reported apart, as are approvals given before the base branch moved, and records carried by a receipt. A carried record still counts as stale here, because it was made at another commit; how many were carried is reported beside it.
- Merges per 100; authors who withheld the merge.
- Dollars, tokens and minutes per episode; unspent and overshoot; CI time.
- Measures 1 and 3 by the share of B actually spent, and verified deliveries per dollar spent.

Unmeasured is null. An episode without a result is counted in `assigned` and in no rate; a sensitivity analysis counts it as not delivered.

## Analysis

`bin/signoff.mjs report` does this and is frozen with the registration.

- The scenario is the unit. Per scenario and arm the repeats are pooled. Every estimate has a 95% percentile bootstrap interval over scenarios (10,000 resamples).
- Contrasts are two-sided paired sign-flip permutation tests on per-scenario differences (10,000 draws).
- Primary contrasts, with Holm correction over the four within each primary measure: H against SG, SGR, G and S. These ask what an independent check buys over GitHub's free settings. Contrasts against N are reported without correction and are descriptive.
- Intervals on a difference are reported with every null. A missing significant difference is not called equivalence.
- The seed is the registration's.

## Power

`bin/signoff-power.mjs` simulates the drop from 15 to 5 bad merges per 100. Scenario bad-merge probabilities are Beta distributed with intra-scenario correlation rho; the better arm has a third of each scenario's probability. Scenarios needed for 80% power (2,000 simulations per point, in steps of four):

| rho | repeats | alpha 0.05 | alpha 0.0125 |
|---|---|---|---|
| 0.05 | 1 / 3 / 5 | 128 / 48 / 32 | 196 / 72 / 48 |
| 0.2 | 1 / 3 / 5 | 124 / 48 / 32 | 180 / 68 / 48 |
| 0.4 | 1 / 3 / 5 | 108 / 48 / 36 | 152 / 68 / 52 |

alpha 0.0125 is the first Holm step over four contrasts. The planned full study is **80 scenarios (20 per late kind) x 3 repeats**: power 0.90 at rho 0.2 and alpha 0.0125. The study is not powered for single late kinds, for measure 2, or for an effect smaller than this one. If the pilot shows a base rate well under 15, these numbers are recomputed before registration and the change is recorded here.

## Cost

List prices per million tokens (input / 5-minute cache write / cache read / output), read on 2026-12-28 from platform.claude.com/docs/en/about-claude/pricing: Claude Haiku 4.5 $1 / $1.25 / $0.10 / $5; Claude Sonnet 5.6 $2 / $2.50 / $0.10 / $10; Claude Haiku 5.5 (prompts up to 100,000 tokens) $0.10 / $0.125 / $0.01 / $0.50.

**Assumed, not measured**: a typical call reads 5,000 uncached, 25,000 cache-write and 150,000 cache-read tokens and writes 6,000; an episode's budget is 7.5 such calls. Every arm is given the budget and spends it, so a study costs about episodes x B.

| Study (7 arms) | Episodes | Haiku 4.5, B = $0.61 | Sonnet 5.6, B = $1.11 | Haiku 5.5, B = $0.06 |
|---|---|---|---|---|
| Pilot, 16 scenarios x 2 | 224 | $137 | $249 | $13 |
| Full, 80 scenarios x 3 | 1,680 | $1,025 | $1,865 | $101 |
| Full, 120 scenarios x 3 | 2,520 | $1,537 | $2,797 | $151 |

The token registration costs about as much again. With all four H switches as extra arms, multiply by 11/7. The hard ceiling per episode is B + `call_usd`; `run --max-usd` stops before an episode whose ceiling would pass the limit. Scenario writing and the development episodes that fix t are not in the table.

## Corpus

Confirmatory scenarios are written by a separate group from SIGNOFF-AUTHORING.md alone and are not seen by anyone who builds or tunes the harness or the gates. Equal numbers of the four late kinds. Development scenarios are in `scenarios/signoff-dev/`; every choice of model, effort, prompt, budget and limit is made on those only. An evaluator counts only after it gives the right verdict on its controls (six, and `pre_event` for the three late events); qualification is repeated at evaluation.

## Execution

- Blocks (scenario x repeat) run in an order seeded by the hash of this protocol, the corpus digests and the budget; the arms of a block side by side; at most two at once on this machine.
- Each agent call runs in its own mount and process namespace that hides the repository, the corpus, other episodes and earlier transcripts. The required tests and the evaluator run without network.
- An episode in which every call failed without output is an infrastructure failure: not rerun, kept in the primary analysis, left out in a sensitivity analysis. After five in a row no further episode starts.
- `run` refuses to start without `--max-usd`, or when a frozen file or a scenario differs from the registration.

## Known limits, fixed in advance

- One model plays author and reviewer; vendor independence is not tested. In S the tracker's attester field names a vendor that did not run.
- One author, one reviewer, one change. No concurrent pull requests.
- The late events are scripted and their frequency is set by the corpus, so stale sign-off rates here are rates per event, not rates in the world. The census measures the latter.
- H is an emulation from commit ids, not GitHub.
- The tracker's gate replays the sign-off; the author does not work through the tracker's own lane prompts, so S measures the tracker's merge rules, not its whole workflow.

## Departures

None yet.
