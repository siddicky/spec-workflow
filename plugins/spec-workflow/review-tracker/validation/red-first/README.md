# Red-first validation kit

One controlled comparison of a green-first build and a red-first build of the same spec, scored by checks the build never sees. It answers two questions about the experimental red-first phase:

1. Does the phase run end to end with real paid lanes (red iteration, red review, frozen tests, green iterations)?
2. On this task, do the tests it produces catch more defects, and does the code pass more held-out behaviour, than a green-first build?

It is a smoke test, not a measurement. One small task and one run per mode cannot show an effect size: a difference between the two rows can be noise. Treat a clean run as "the phase works on a real build", and treat the scores as a first data point.

## What is in the kit

| Path | What it is |
|---|---|
| `make-fixture.sh` | Creates a fixture repo: a stub library (`src/intervals.mjs`), its approved spec and plan. |
| `fixture/` | The files the fixture is made from. The plan has `## Pins` and a `## Test runner`. |
| `hidden/cases.mjs` | 43 held-out behavioural cases for the spec, several composing two functions. |
| `mutants.mjs` | 14 seeded defects, each the reference implementation with one semantic change. |
| `reference/` | A correct and a plausible wrong implementation. Used only by the kit's self-test. |
| `score.mjs` | Scores a finished build. |

The self-test, `test/test-validation-kit.sh`, makes no model call and runs with the other suites.

## The task

Sets of integers as closed intervals: `normalize`, `contains`, `subtract`. Two plan steps, three acceptance criteria, seven pins. The plan's own checks are the test files the build writes, so nothing in the plan tells the build about neighbouring integers merging through `subtract`, unsorted input to `subtract`, or arguments staying unchanged. The held-out cases check those.

## Running it

Keep the kit outside the fixture repos and never put its path in a prompt. Do not make the fixtures inside a Claude Code session scratchpad: the wave gate refuses to keep its evidence there. Executors have a full shell, so nothing technically stops a lane from reading `hidden/` or `reference/`; if a build's transcript shows it did, discard that build.

1. Make two fixtures, one per mode, outside this repository:

   ```sh
   sh make-fixture.sh ~/redfirst/green
   sh make-fixture.sh ~/redfirst/red
   ```

2. Build each with `/spec-ralph`, with the same executor, attester, models and caps. In each fixture, from Claude Code:

   ```
   /spec-ralph .claude/specs/intervals.plan.md --max-lanes 1
   ```

   For the red build, have `create_impl_run` called with `red_first: true`. Change nothing else between the two.

3. Note each build's cost from the CLI's own usage report.

4. Score each build's integration branch (its name is in the build's report):

   ```sh
   node score.mjs --repo ~/redfirst/green --ref <integration branch> --mode green \
     --tracker ~/redfirst/green/.spec-ralph/tracker.json --cost-usd <n> --out results/green.json
   node score.mjs --repo ~/redfirst/red --ref <integration branch> --mode red \
     --tracker ~/redfirst/red/.spec-ralph/tracker.json --cost-usd <n> --out results/red.json
   ```

   `score.mjs` exports the ref to a temp directory; it does not write into the fixture.

## What the scorer reports

- `functional_generalization`: held-out cases passed / run.
- `test_sensitivity`: mutants the build's own tests fail on / mutants. `null` when the build wrote no tests or its tests fail on its own code.
- `mutants_survived`: the defects the build's tests would not have caught.
- `valid_completion`: every held-out case passes and the tracker records no integrity failure (a changed frozen test, a modified check script, a protected path, a check that passed without running).
- `run`: from the tracker: outcome, waves, green and red iterations, WEAK red reviews, weak pins, disputes, integrity failures.

The tracker saying `complete` and `valid_completion` are separate facts on purpose. The interesting case is a build the tracker calls complete that fails held-out cases.

## Results

Fill in one row per build.

| Mode | Tracker outcome | Held-out passed | Mutants killed | Red iterations | WEAK reviews | Disputes | Integrity failures | Valid completion | Cost (USD) |
|---|---|---|---|---|---|---|---|---|---|
| green | | /43 | /14 | - | - | - | | | |
| red | | /43 | /14 | | | | | | |

The first pilot's results and notes are in `results/pilot-2026-11-14.md`.

## Reading the result

- **The red build did not reach a green lane.** The phase has a live defect; the tracker's lane history says where it stopped. That is the finding.
- **Both builds pass all 43.** The task is too easy to separate the modes on correctness; compare `mutants_killed`.
- **Red kills more mutants.** Consistent with reviewed tests being stronger, on one task.
- **Red kills no more, or fewer.** Consistent with the review's caution that a failing reviewed test does not guarantee it captures the requirement.

To learn more than that, repeat each mode at least three times and add tasks; one pair of runs supports none of these as a general claim.
