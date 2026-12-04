# S08: Adaptive property-based testing (transition-guided search on impl-seq)
> Status: APPROVED by user on 2026-12-03

## Goal

Extend S01's seeded sequence testing of the review-tracker (`test/impl-seq.mjs`) with one adaptive generator, in the spirit of Ephyra's generator optimization. A transition-guided search at the tape level keeps the tapes whose sequences reach new or rare phase transitions and mutates them, so later sequences explore what fixed seeds rarely reach. It is shipped with:
- a saved corpus of the tapes it finds;
- validation of its mutator and of the shrinking of its counterexamples;
- a set of held-out mutants it is never tuned against;
- subprocess-level companion protocol tests;
- a comparison against the fixed seeded-sequence baseline at equal budgets, with the arms, seeds, budgets and held-out set frozen by S04's study tooling.

The protected correctness oracles stay unchanged throughout. The comparison has to run and report honestly; the adaptive arm does not have to win (Stakes).

Program contract: `04-master-orchestrator-brief.md` section S08, as quoted in /Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s08/SESSION-BRIEF.md.

## Project state

- Work: existing. This adds to the review-tracker's test tree. Server and bin behaviour does not change.
- What exists that the change must fit:
  - `test/impl-seq.mjs` (1419 lines) is the stateful target and the generator.
    - It records every draw of its random stream on a tape, stored inverted so that 0 is the calm draw (verified: test/impl-seq.mjs:20-26). It replays one tape with `--tape <file>` and every corpus entry with `--corpus <dir>` (verified: :1258-1266). `--gen 1|2` selects the generator version and `--record-tapes` saves the tapes of passing sequences (verified: :29-37).
    - It computes a transition key `phaseOf(before) | tool accepted/refused | phaseOf(after)` per non-probe call (verified: :608-617, :762-766). It prints the totals per process as `TRANS` lines with `--trans` and as `SUMMARY.transitions` (verified: :1413-1418). There is no per-sequence transition output.
    - After every call it checks the invariants, that a refused call changed nothing (`B.raw() !== before`) and that `next[0]` is a known form (verified: :1-15, :770-771).
    - The shrinker's predicate is `shrinkAccepts`: the same failure class, a non-empty tape, and no more calls than the original (verified: :1178-1180). `--self-test` checks the shrinker against a stub (verified: :38-41, :1239-1248).
  - Protected oracles from S01, which no S08 executor may edit:
    - `test/impl-invariants.mjs` and `test/diagnostic-fields.mjs`;
    - the call-check block of `impl-seq.mjs`;
    - the `expect`, `set` and `corpus` fields of the existing `test/mutants/*.json`;
    - the receipt run model in `zero-test-property.test.mjs`;
    - the preflight model in `preflight-generation-model.test.mjs`.

    (S01 spec, Project state.)
  - `test/mutants-run.mjs` already accepts `set: "heldout"` and `--set heldout|all` (verified: test/mutants-run.mjs:4-8, :33, :54-65). `test-mutants.sh` runs only tuning and history and states that the held-out set is for measuring, not tuning (verified: test/test-mutants.sh:1-12). Today there are 16 tuning mutants, 5 history mutants and no held-out ones (verified: `grep '"set"' test/mutants/*.json`).
  - Corpus: `test/corpus/impl-seq/seed-{1199,12684}.json`, which the impl-seq shard replays (verified: ls; test-impl-seq.sh).
  - The ordinary node shard runs `test/*.test.mjs` by glob (verified: test/node-tests.sh:1-8), so a new `*.test.mjs` needs no edit to `run-all.sh` or `node-tests.sh`.
  - `test/no-rust-dependency.test.mjs` keeps a frozen list of child-process sites whose command is not a string literal (verified: :236-260). A new such site in S08 code has to be registered there.
  - S04 study tooling:
    - `bin/study.mjs` has `assign`, `blind`, `evaluate`, `analyze` and `check-candidate` (verified: bin/study.mjs:169-175), and `bin/experiment.mjs` has `init`, `observe` and `export` (verified: bin/experiment.mjs:14-29).
    - Observations are of kind `checkpoint|intervention|deviation|evaluation|delivery|escaped_defect|decision` with source `operator|external|harness` (verified: server/experiment.mjs:15, :218-226).
    - `analyze` takes defect counts only from an external evaluation bound to a build packet. An episode with no build comes out `not_started` with null measures (verified: bin/study-analyze.mjs:111-116, :177-202). It is not used for the S08 metric (D3).
    - The pilot fixture `test/corpus/study-pilots/pilots.json` `pilot1` (seeded vs PBT, held-out and tuning mutant references by sha256) is the protocol shape S04 already accepts.
  - Fake companion CLIs live in `test/fixtures/rex/{claude,codex,grok,muse}` and `fake-cli.mjs` (headless JSON or JSONL answers, `FAKE_MODE` answer|exit|hang). The offline companion tests are `test/companion-core.test.mjs` and `test/companions.sh` (verified: fixtures/rex/fake-cli.mjs:1-30; companion-core.test.mjs:1-20).
- Limits:
  - Base `4d0aed1`. Work only in the S08 checkout. No push to GitHub, no PR, no merge.
  - No Rust dependency and no paid model call in the ordinary suite.
  - No existing check is weakened or removed, and the protected oracles above are unchanged.
  - No edit to the files the orchestrator serializes (`server/impl.mjs`, `server/review-tracker.mjs`, `test/run-all.sh`, `test/node-tests.sh`, `test/skill-text.test.mjs`, `docs/development.md`, `docs/how-it-works.md`, the spec-ralph skill, version and release pins) unless the plan names it and the orchestrator gives its go.
  - No edit to the companion scripts (D5).
  - Test fixtures that create git repos go under `os.tmpdir()`.

## Fact base

- Codebase: single repo, `/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s08/spec-workflow`, branch `program/s08-adaptive-pbt` at 4d0aed1. Review-tracker server_version 1.28.0 (`list_runs`, 2026-12-03).
- Research (verified):
  - The facts under Project state, each with its `verified:` lines.
  - The only thing prior art `e2471d6` (`test/property-phase-b`, in ~/Projects/spec-workflow) adds over `a5adfa5` (already taken in by S01) is "Companion protocol property tests". It edits the claude, codex and muse companion scripts to export parsers, edits `fake-cli.mjs`, `mutants-run.mjs` and `docs/development.md`, and adds `companion-protocol.test.mjs` and three companion mutants (verified: `git show --stat e2471d6`). It is input only; it is not merged.
  - Ephyra evaluation: separate tuning from held-out mutants; turn saved regression replay off during fresh detection measurement; run several seeds and a clean control; protect the oracle (generators, distributions, seeds and budgets may change; properties, reference models, held-out mutants and the evidence recorder may not); account for infrastructure errors and aborted runs explicitly (verified: 01-ephyra-evaluation.md:269-311).
- Research (unverified): none.
- User: the session brief (contract verbatim, carried items, fixed constraints, the scope guidance "one adaptive generator on one existing stateful target ... beats every scope bullet at once") and the interview rounds R1-R3 below.

## Locked decisions

| # | Decision | Round | Why |
|---|---|---|---|
| D1 | The adaptive generator is a transition-guided search at the tape level over impl-seq. A new driver runs tapes through impl-seq, keeps the ones whose sequences reach a transition that is new or rare in its own run so far, and mutates them (a mutator over draws). impl-seq stays the generator and the oracle. Any edit to `impl-seq.mjs` is limited to output plumbing (for example per-sequence transition output), never its call checks, invariants or shrinker predicate. The plan prefers no edit: one `--tape` process per sequence with `--trans` already gives per-sequence transitions | R1 | Smallest change, and it keeps the oracle code untouched |
| D2 | The stateful target is the in-process impl-seq backend, gen 2 | R1 (brief: "one existing stateful target") | It is the existing bulk target, and gen 2 adds pause, unpause, set_unattended and retry_wave_verification |
| D3 | S04 reuse: `study.mjs assign` (v2 protocol) freezes the arms (seeded baseline, guided), seeds, budgets and the sha256 of the held-out set. A thin runner in the test tree runs both arms and records one result per (arm, seed, mutant) as harness observations through `experiment.mjs observe`. `study-analyze.mjs` is not used for the S08 metric and is not changed | R1 | `analyze` needs build episodes; extending it changes S04's code for a non-build episode kind |
| D4 | Budgets are matched in tracker tool calls per (arm, seed, mutant). Search overhead (replays during mutation, retention runs) counts against the guided arm. Shrinking after a detection is reported separately and does not count toward detection. Wall time is reported, not matched | R2 | Deterministic and machine-independent |
| D5 | Companion tests: subprocess-level protocol tests over fake CLI processes (generated or chunked responses, exit codes, malformed output), with no edit to the companion scripts. `e2471d6`'s companion script refactors are not taken in | R1 | Covers the acceptance line without touching production companion code |
| D6 | Held-out mutants: a dedicated plan step writes them (`set: "heldout"`, mutants of tracker source), with their files protected from every other step. The generator step and the guided driver never read or run them. Only the comparison runner does. Their content sha256 is frozen with `study.mjs assign` | R2 | Tuning and held-out stay separate (Ephyra, the contract) |
| D7 | Stakes: integrity only. A win for the adaptive arm is not required | R2 | Headroom is unproven: the baseline already kills the tuning set |
| D8 | The full comparison is an opt-in runner whose results and archive go to `wave-1/s08/evidence`. The ordinary `node --test` suite carries the unit properties and a small fixed-budget smoke of the runner (one seed, tiny budget, one held-out mutant or a fixture mutant). `run-all.sh` is untouched | R3 | Keeps wave merges fast and avoids serialized files |
| D9 | Corpus: coverage-finding tapes go to `test/corpus/impl-seq-guided/`. Confirmed counterexamples go to `test/corpus/impl-seq/` in the existing format. The comparison runner seeds neither arm from any corpus | R3 | The existing shard replays `test/corpus/impl-seq/`; fresh-discovery measurement has to exclude saved counterexamples |

## Alternatives considered

| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Tape-level guided search outside impl-seq | Smallest; steering is indirect (draws, not operation weights) | Chosen | R1 |
| Generator 3 inside impl-seq with adaptive operation weights | More direct steering; edits draw logic in the file that holds the call checks | Rejected | R1 |
| fast-check model-based (`fc.commands`) target | Rebuilds the impl-seq driver; largest | Rejected | R1 |
| Extend `study-analyze.mjs` for non-build episodes | Full S04 reuse; changes S04's analysis code and its tests for one study | Rejected | R1 |
| Standalone bench script with its own JSON | Simplest; departs from the brief's "use S04, no new harness" | Rejected | R1 |
| Defer the companion acceptance line | Smallest scope; leaves a contract acceptance line uncovered | Rejected | R1 |
| Port `e2471d6` companion tests | Covers parsers in-process; edits production companion scripts and serialized `docs/development.md` | Rejected | R1 |
| Require adaptive to beat (or tie) the baseline | A stronger claim; invites tuning toward the held-out set and fails on unproven headroom | Rejected | R2 |
| Reclassify tuning mutants as held-out | Cheap; the generator was already tuned against them | Rejected | R2 |
| Operator-written held-out mutants | Cleanest separation; needs manual work outside the build | Rejected | R2 |
| Budget in sequences or wall seconds | Sequences differ in length; wall time does not reproduce | Rejected | R2 |
| Full comparison in the ordinary suite | Detection re-proven per merge; minutes per merge and serialized-file edits | Rejected | R3 |
| Reuse `test/corpus/impl-seq/` for coverage tapes | One corpus; changes the existing shard's replay counts | Rejected | R3 |

## Unconfirmed assumptions

- One `impl-seq.mjs --tape` process per sequence is fast enough for the opt-in comparison (node start plus importing the server copies, per sequence). If not, the plan may add per-sequence transition output to impl-seq as output plumbing only (D1).
- `study.mjs assign` with a v2 protocol accepts a two-arm study whose arm workflows carry a test-generation setting and no model use (pilot1's shape suggests it does). The plan confirms this from `study-roster.mjs`.
- Mutations of a tape (draw changes, splices, truncation) give sequences that impl-seq accepts as valid inputs: every tape whose draws are integers in 0..0xffffffff replays. This is the support predicate AC-4 checks; see S01 KI-9, where a bad draw is coerced.
- Held-out mutants of tracker source can be written so that the S01 tuning and history sets do not already make them trivial. If the clean-up shows a held-out mutant is equivalent (never killable), it is recorded as such, never dropped silently.

## Acceptance criteria

Contract trace (the brief's acceptance lines, verbatim):

| Contract acceptance line | ACs |
|---|---|
| Generators can evolve without modifying protected correctness oracles. | AC-1 |
| Coverage identifies unexplored transitions and meaningful input classes. | AC-2, AC-3 |
| Generated counterexamples are minimized and reproducible. | AC-5 |
| Companion tests use mocked subprocesses or protocol responses where suitable. | AC-9 |
| Tuning and held-out mutants remain separate. | AC-6 |
| Saved counterexamples are excluded from fresh defect-discovery measurements. | AC-7 |
| All infrastructure failures and incomplete runs are accounted for. | AC-8 |
| Compare against the fixed seeded-sequence baseline under comparable budgets. | AC-10 |

Scope bullets: AC-4 covers "generator support predicates" and "shrinker and mutator validation" for the guided mutator and its counterexamples. Generator support predicates for other generators are deferred (see Non-goals).

AC-1 to AC-10 fail on 4d0aed1 because their mechanisms do not exist there. AC-1's protection check, AC-11 and AC-12 are absence checks that hold at base and must keep holding.

- AC-1 Oracles unchanged: the build's diff against 4d0aed1 changes none of the protected oracles listed under Project state, byte for byte. That covers the call-check block of `impl-seq.mjs` (no change to the lines from `call` through the refused-call and next[0] checks) and the `expect`, `set` and `corpus` fields of every existing mutant. A test or plan check compares them with the base, and a fixture that edits one makes it fail.
- AC-2 Transition coverage reported: the guided driver reports, per round and at the end, every transition key it saw with hit counts. It names the ones new in that round and the rare ones (hit count at or below a stated threshold), and reports the input classes reached: operator-call kinds (`stats.kinds`) and COVER keys. The same keys and classes are reported for the baseline arm in the comparison, along with the transitions reached by one arm only.
- AC-3 Guidance works: in a deterministic test with a stub runner, a tape whose run reaches a new transition is kept in the pool and gets mutated, and one that reaches nothing new is not kept. Against impl-seq in process, the guided driver at a fixed seed and budget reaches at least one transition key that the baseline's seeds 1..N at the same tool-call budget do not reach, or the test reports that it reached none (a recorded result, not a failure, under D7). Which of the two happened is printed.
- AC-4 Mutator and shrinker validation: every tape the mutator emits satisfies the support predicate (non-empty, integer draws in 0..0xffffffff) and replays through `impl-seq.mjs --tape` without a driver error. A property test over generated tapes asserts both, and a fixture mutator that emits an out-of-range draw is rejected. A counterexample found by the guided arm (on a tuning mutant) is shrunk by the guided driver's shrinker, which replays candidates with `impl-seq.mjs --tape` and accepts one only under impl-seq's own rule (`shrinkAccepts`: the same failure class, a non-empty tape, no more calls than the original); the shrunk tape fails with the same failure class and is no longer than the original, and the driver's failure-class function gives the same class as impl-seq's for the messages tested (through `impl-seq.mjs --self-test`). (Amended A1.)
- AC-5 Minimized and reproducible: for a tuning mutant the guided arm detects, the saved counterexample (in the existing `{gen, seed, tape, trace, note, class, original, shrunk}` format) replays to the same failure class with `impl-seq.mjs --tape`. A second run of the guided driver with the same seed and budget produces the same pool, the same detection and the same counterexample.
- AC-6 Separation: held-out mutants (`set: "heldout"`, at least 6, each with a note naming the defect it plants) are written by their own plan step. The guided driver, its tests and the generator step's checks never read or run a held-out mutant file: a test fails if the guided driver's code paths open `test/mutants/` files with `set: "heldout"` or pass `--set heldout|all`. `test-mutants.sh` still runs tuning and history only. The held-out set's sha256, recorded with `study.mjs assign`, matches the files the comparison ran.
- AC-7 Fresh discovery excludes saved counterexamples: in the comparison, neither arm reads `test/corpus/impl-seq/`, `test/corpus/impl-seq-guided/` or any other corpus, and the guided pool starts empty. A test asserts that the runner's arm commands carry no `--corpus` or `--tape` pointing at a saved corpus, and that a planted corpus entry which would kill a mutant does not change that mutant's result.
- AC-8 Accounting: before it runs anything, the comparison runner writes the planned roster: one row per (arm, seed, held-out mutant), plus a clean control per (arm, seed). Every planned row ends with exactly one outcome from `killed`, `survived`, `infra_error`, `incomplete`, `not_run` (with a reason for the last three), and the result file carries the counts per outcome. Fixtures in which a child crashes, times out, prints no SUMMARY or the runner is interrupted show the affected rows as `infra_error`, `incomplete` or `not_run`, never missing and never `survived`. Each row is also recorded as a harness observation in the episode's S04 archive.
- AC-9 Companion protocol tests: offline tests run at least the codex and claude companions against fake CLI subprocesses whose responses are generated: the codex JSONL split into arbitrary chunks, claude JSON with and without `session_id`, a non-zero exit, a truncated or malformed response. They assert the companion's parsed result, exit status and telemetry line. No companion script is edited, and no real CLI or network is used.
- AC-10 Budget-matched comparison: the opt-in runner, with a protocol frozen by `study.mjs assign` (arms `seeded` and `guided`, the seeds, the tool-call budget, the held-out sha256), runs both arms on the in-process gen-2 target. Each arm gets the same tool-call budget per (seed, mutant), using the same stopping rule (stop launching sequences once the budget is reached; a sequence that runs over is counted and reported). It writes a result with, per arm: held-out mutants killed, clean-control false positives, transitions reached, tool calls spent, wall seconds, and the counts per AC-8 outcome. The full run's result and archive export go to `/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s08/evidence` (a manual receipt, as S01's AC-10). A smoke of the runner (one seed, tiny budget, one mutant) runs in the ordinary node suite.
- AC-11 No paid calls, no Rust (absence check): the ordinary suite, including the new tests, passes with no companion or model CLI on PATH and no API key, and adds no cargo, rustc or ephyra invocation. Any new child-process site whose command is not a string literal is registered in `test/no-rust-dependency.test.mjs`'s frozen list, and that test passes.
- AC-12 No regression (absence check): `run-all.sh`'s existing shards (impl-seq, mutants, node-tests and the rest) give the same results as at 4d0aed1. The existing corpus replay and the tuning and history mutant sets are unchanged in count and outcome.

## Amendments

- A1 (2026-12-03, operator via the program orchestrator, during plan drafting): impl-seq never shrinks a `--tape` replay and saves no counterexample file for one (verified: test/impl-seq.mjs:1337, :1350-1356), and every guided tape runs through `--tape`. AC-4's shrinking is therefore done by the guided driver with impl-seq's acceptance rule and an equivalence check of the failure class through `--self-test`; `impl-seq.mjs` stays byte-identical.

## Stakes

- Never acceptable:
  - a protected oracle or an existing mutant expectation edited, by anyone, to make a task pass;
  - held-out mutants read or run by the generator, its tuning or its tests;
  - a saved counterexample or corpus entry feeding a fresh-discovery measurement;
  - a planned run, infrastructure error or incomplete run missing from the comparison result, or counted as `survived`;
  - an existing check weakened or removed;
  - a paid model call or Rust toolchain needed by the ordinary suite;
  - a counterexample reported as reproducible that does not replay from its saved tape.
- Routine scale and workflow: developers and spec-ralph wave merges run the ordinary node suite locally (a few seconds added for the unit properties and the smoke). The full comparison runs by hand, once or a few times, at minutes to tens of minutes, and its evidence is copied into `wave-1/s08/evidence`. One operator.
- Acceptable to ship and fix later:
  - the adaptive arm not beating the baseline (D7);
  - a slow opt-in runner;
  - a held-out mutant that turns out to be equivalent and is recorded as such;
  - coverage gaps;
  - timing flakiness in the opt-in runner, as long as it is recorded as `infra_error`;
  - companion parser paths not reached by the subprocess tests.

## Non-goals

- Deferred scope bullets:
  - Coverage-guided generation at the code level (V8 or c8 line or branch coverage): transition guidance covers the "coverage-guided or transition-guided" bullet, and code coverage would add an instrumentation dependency.
  - Stateful operation sequences beyond impl-seq's existing gen 2: the target already generates stateful sequences, and a new sequence model would repeat S01.
  - Generator support predicates for the receipt (`zero-test-property`) and preflight generators: S08 validates the guided mutator only, the one new generator. The others are S01's and unchanged.
  - A persistent regression corpus for targets other than impl-seq.
  - In-process companion parser tests (`e2471d6`'s refactor): they need edits to production companion scripts (D5).
- Agent-driven (model-written) generator rewriting. Optimization here is mechanical and needs no paid call.
- Claiming comparative effectiveness: S08 reports one comparison. It does not establish that adaptive search is better (S04 non-goal; D7).
- Changes to `study-analyze.mjs`, `server/`, `bin/` behaviour or any serialized file without the orchestrator's go.
- Merging `test/property-phase-b` or `e2471d6` as is.
- Fixing S01's open known issues, unless an S08 change touches the same lines.

## Open items

- Files: the plan names every file a step touches. Likely touched: new `test/guided-seq*.mjs` and `*.test.mjs` files, `test/corpus/impl-seq-guided/`, new `test/mutants/heldout-*.json`, a new companion protocol test file and its fixtures, and `test/no-rust-dependency.test.mjs` (frozen sites; S03 also edited it). Any serialized file a step would need waits for the orchestrator's go.
- The rarity threshold, the mutation operators, the pool size and the default budget per (seed, mutant) are left to the plan, within D1 and D4.
- The number of seeds in the full comparison (at least 3, and the clean control per arm and seed) is left to the plan.
- Whether `fake-cli.mjs` gains a scripted-response mode, or the companion tests use their own fake binaries under `os.tmpdir()`. The plan decides; editing `fake-cli.mjs` must leave `test-rex.sh` passing.

## Ambiguity

Score 7%, threshold 10% (source: default). Weight changes: none.

| # | Entity | W | State | Basis |
|---|---|---|---|---|
| 1 | Scope | 3 | Locked | brief + R1-R3, Non-goals |
| 2 | Project state | 3 | Locked | verified lines above |
| 3 | Approach | 3 | Locked | R1 (three options weighed) |
| 4 | S04 reuse / comparison harness | 3 | Locked | R1 + verified study-analyze.mjs:111-202 |
| 5 | Held-out mutants | 2 | Locked | R2 |
| 6 | Budget unit | 2 | Locked | R2 |
| 7 | Corpus | 2 | Locked | R3 |
| 8 | Mutator and shrinker validation | 2 | Assumed | AC-4; tape support predicate is an assumption (S01 KI-9) |
| 9 | Companion tests | 2 | Locked | R1 |
| 10 | Oracle protection | 2 | Locked | S01 spec + brief |
| 11 | Stakes | 2 | Locked | R2 |
| 12 | Suite integration | 2 | Locked | R3 + verified node-tests.sh glob |
| 13 | Files and serialized-file overlap | 2 | Assumed | plan names them |

## Challenge mode

Simplifier, applied in R1 through the brief's scope guidance: the smallest version is one guided driver over the existing impl-seq tapes, not a new generator or a new sequence model. A new generator version and a fast-check model were weighed and rejected on size.
