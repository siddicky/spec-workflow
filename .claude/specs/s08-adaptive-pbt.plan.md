# S08 Adaptive property-based testing: plan
> Status: DRAFT — under review (cycle 1 fixes applied)

Spec: `.claude/specs/s08-adaptive-pbt.md` (APPROVED by user on 2026-12-03, amendment A1).

## Research bases

| Repo | Ref | Commit |
|---|---|---|
| repo | main (fixed by the session brief; not fetched, the orchestrator integrates) | 4d0aed181b223a1716bfe663ed596423f7621669 |

## Context

Paths are relative to the repo root; `R` below means `plugins/spec-workflow/review-tracker`. The plan adds a transition-guided search over impl-seq's tapes and every piece the spec asks for around it:
- a mutator and support predicate;
- a driver-side shrinker (A1);
- a saved corpus;
- held-out mutants;
- an S04-frozen, budget-matched comparison against the seeded baseline;
- companion protocol tests over fake subprocesses.

Everything lives in `R/test/`.

**Measured during planning (2026-12-03, on 4d0aed1).**
- `impl-seq.mjs --mode inproc --gen 2 --from 1 --count 20 --trans --record-tapes <dir>`: 20 sequences, 1033 calls (about 52 per sequence), 57 transitions, about 1 s. One `--tape <file> --trans` process replays one sequence in about 0.3 s and prints one `TRANS <count>  <key>` line per transition key (38 for seed 1). So one process per sequence is fast enough, and spec D1 needs no edit to impl-seq.
- With tuning mutant `impl-no-pause-off` applied to a server copy, gen 2 from seed 1 fails at seeds 1, 5, 6, 13, 23, ... (`--no-shrink`).
- `node impl-seq.mjs --server <d> --work <d> --self-test <spec.json>` prints `SELFTEST {"class": ...}` with impl-seq's own `failClass` of the spec's `message`. For example, `"refused route_wave changed the state at T-12 seed 4411"` gives `"(unnamed) | refused route_wave changed the state at N seed N"`.
- impl-seq facts the driver depends on:
  - `--record-tapes` writes only passing sequences' tapes (impl-seq.mjs:1375-1378).
  - A failing seed run writes its counterexample file and prints `counterexample: <path>` (:1350-1363). A `--tape` run never shrinks or rewrites its file (:1337, :1350).
  - A thrown exception becomes a `driver error: ...` failure with `SUMMARY` and exit 1 (:1153-1155, :1383-1385).
  - `SUMMARY.calls` and `stats.kinds` count the non-probe calls (:749-752). `SUMMARY.probed` counts probe runs, not calls. The shrink rule compares the log length (:1180), and the log keeps the calls of a failed probe but drops those of a clean probe (:1025-1041).
  - With `SEQ_TRACE=1` impl-seq prints every log line as it is made, `  [<seed>] [(probe) ]<tool> <args>[ -> REFUSED: ...]` (:760-761). A failure inside a probe prints `the failing call was made inside an operator-call probe` (:1359). A failing seed run that shrinks prints `shrunk: <a> draws -> <b>, <c> calls -> <d>`, where `<c>` is the original log length (:1342).
  - TRANS excludes `impl_status` (:762-766).
  - Calibration (2026-12-03): on the `impl-no-pause-off` copy with `SEQ_TRACE=1`, the non-probe trace lines printed before the first `FAIL:` line number 66, 48, 36, 19 and 18 for seeds 1, 5, 6, 13 and 23. That equals both the `(… calls)` figure and the `<c>` of impl-seq's `shrunk:` line for each seed. None of these failed inside a probe. On the `impl-attempt-id-kept` copy, seeds 1, 11 and 13 fail inside a probe. There the rule (non-probe lines plus the last probe block) gives 29, 13 and 8, equal to impl-seq's `shrunk:` figure, while `SUMMARY.calls` gives 28, 11 and 6.
- `require-pins.mjs` credits a pin whose `test()` has no body (`test("P-3.1 x")` passes; reproduced). Every S08 AC row therefore also runs `pin-bodies.mjs` (step 1; operator decision 2026-12-03).
- `makeTrackerCopy` (helpers/pbt.mjs:102) makes an empty marked directory. Tests build a server copy in it the way `test-impl-seq.sh:11-17` does: copy `R/server/*.mjs` to `<copy>/srv/` and link `R/server/node_modules`.
- Companions against fake CLIs (`CODEX_BIN`, `CLAUDE_BIN`, `REVIEW_TRACKER_REX=0`, cwd a git repo under `os.tmpdir()`):

  | Companion | Fake CLI output | Companion result |
  |---|---|---|
  | codex | normal | stdout `review body\nVERDICT: SHIP`, stderr `SPEC_FLOW_TELEMETRY {"provider":"codex","usage":[{...}],...}`, exit 0 |
  | codex | exit 3 | exit 3, stderr `codex exited with code 3` |
  | codex | JSONL cut mid-item, exit 0 | exit 1, stderr `run completed without an agent message` |
  | claude | normal | the `result` text on stdout and a telemetry line |
  | claude | exit 3 | exit 3, stderr `claude exited with code 3` |
  | claude | JSON truncated, exit 0 | exit 0, the raw stdout passed through unchanged, no telemetry line |
  | claude | result without `session_id` | stdout `answer text`, telemetry usage `{"input_tokens":2,"output_tokens":3}` |

**Plan decisions.** The operator sees these at approval.

- **PD-1, files.**
  - `R/test/guided-core.mjs`: pure functions, no I/O, no child process. Exports `supportsTape`, `MUTATION_OPS`, `mutateTape`, `makeRand`, `Pool`, `classOf`, `parseRunOutput` and `shrinkTape`.
  - `R/test/guided-seq.mjs`: the driver CLI, which spawns impl-seq.
  - `R/test/guided-compare.mjs`: the comparison runner CLI.
  - `R/test/guided-compare-protocol.md`: the protocol document S04 hashes.
  - `R/test/mutants-heldout/h01.json` to `h06.json`: the held-out mutants.
  - `R/test/corpus/impl-seq-guided/pool-seed-1.json`: the guided corpus.
  - `R/test/helpers/pin-bodies.mjs`: the body check.
  - `R/test/helpers/s08-fs-trace.mjs`: the file-access trace preload.

  Tests are `R/test/<name>.test.mjs`, one top-level `test()` per pin with a function body, each name starting with its pin id and a space. They are picked up by `node-tests.sh`'s glob. Every child process in steps 1-5 is started with `process.execPath` or a string-literal command, and no new file names the tools `no-rust-dependency.test.mjs` scans for.
- **PD-2, tapes and the support predicate.** A tape is impl-seq's stored form: an array of integers in 0..0xffffffff (inverted draws, 0 = calm). `supportsTape(t)` is `Array.isArray(t) && t.length > 0 && t.every(d => Number.isInteger(d) && d >= 0 && d <= 0xffffffff)`. A tape is written to a file as `{"gen": 2, "seed": <n>, "tape": [...]}` for `--tape`.
- **PD-3, mutation operators** (`MUTATION_OPS`, each takes a parent tape, the deterministic `rand` and the pool):
  - `point`: one draw set to a fresh 32-bit draw;
  - `calm-span`: a span of 1..8 draws set to 0;
  - `hot-span`: a span of 1..8 fresh draws;
  - `truncate`: cut at a random point ≥ 1;
  - `splice`: the parent's prefix plus another pool tape's suffix;
  - `extend`: up to 32 fresh draws appended.

  `mutateTape` checks every output with `supportsTape` and throws `unsupported tape from <op>` otherwise, before any replay.
- **PD-4, guidance (the pool).**
  - The guided arm starts with the same first `P` sequences as the seeded arm (`P` = 8 by default): seeds `base+1..base+P`, run with `--seeds <s> --record-tapes <dir>`. A failing seed's tape is read from the counterexample file impl-seq prints.
  - The pool starts empty and is never seeded from any corpus.
  - After each search run, its transition keys (from `TRANS`) update the global counts. A run's tape is kept when it reached at least one key unseen before it, or a key whose count is still ≤ `rare` (default 2) after it.
  - Parent choice is deterministic given the pool. The next parent is the most recently kept tape that has not yet been a parent. When every pool tape has been a parent, it is the tape whose rarest key has the lowest count, with ties broken toward the most recently kept tape. So a tape kept for a new key is always the next parent. The operator comes from `rand`.
  - The pool is capped at 64, evicting the tape with the most common rarest key.
  - Everything random comes from `makeRand(seed)` (mulberry32), so a run is a function of `(seed, budget, server copy)`.
  - Every child runs with `SEQ_TRACE=1`. The call classes (AC-2) are `<tool> accepted|refused` counted over the non-probe trace lines, which reconstructs impl-seq's `stats.kinds` exactly, `impl_status` included. The one exception is a child whose call throws an unexpected error: impl-seq counts that call before it throws and prints no trace line (impl-seq.mjs:749-761), so the run ends in a `driver error`. Such a child is never a plain search result. It goes through the driver-error rule (PD-6), and its classes are marked `partial: true`. The `COVER` keys are the other input classes. The transition keys come from `TRANS`.
  - Each mutation round draws from its own `makeRand(roundSeed)`, with `roundSeed` = the low 32 bits of sha256(`<seed>:<round index>`), so one round can be recomputed alone.
  - Coverage records, per round (one search run), `{index, phase: "seed"|"mutation", tape_file, tape_sha256, kept, parent, parent_file, op, round_seed, keys: {key: n}, new: [...], counts: {key: n}, rare: [...]}`. `keys` are this round's own transition counts. `counts` are the running global counts after the round. `rare` are the keys with running count ≤ `rare` after it., plus the final `transitions`, `rare` and `classes`.
- **PD-5, the budget (spec D4).**
  - Each search child's cost is its `SUMMARY.calls`. `spent_calls` is the sum over search children. An arm stops launching search children once `spent_calls` reaches the budget; the last child may run over, and the overrun is reported.
  - The seeded arm runs `--seeds base+1, base+2, ...` one process each. The guided arm runs its `P` seeds, then mutated tapes.
  - Shrink replays and the fresh-copy and clean-copy replays of a driver error (PD-6) are `phase: "shrink"` or `phase: "check"` children, reported in `shrink_calls` and `check_calls` and never charged.
  - `base` is `s * 100000` for study seed `s`, so seed ranges never overlap across study seeds.
  - `result.json` lists every child `{index, phase, seed|tape_sha256, calls, probed, exit, timed_out, summary_ok, parent, op}`.
- **PD-6, detection, driver errors, shrinking (A1).**
  - A search child that prints a `FAIL: inproc sequence` line is a candidate detection. Its message is the first indented line after that line.
  - If the message starts with `driver error` or `server wrote to stderr`, the driver makes two `phase: "check"` replays. It replays the same tape on a fresh mutated copy (a new server copy with the mutant applied again) in a fresh work directory, which must fail with the same class. It also replays it on the clean server copy (`--clean-server <dir>`), which must exit 0. Only then is the failure a detection, caused by the mutant. Otherwise the arm ends as infra (PD-7).
  - `classOf(m)` reimplements impl-seq's `failCheck`/`failClass`. P-4.4 checks it against `--self-test`.
  - The detection (index, tape file, message, class, calls, probed) is written to `result.json` before shrinking starts.
  - `shrinkTape` tries truncations (halving, then one draw at a time from the end) and calm spans (halving widths). It replays each candidate with `--tape`. A candidate is accepted only when it fails with the same class, is non-empty, and its cost is no higher than the current best. The cost is the log length impl-seq's `shrinkAccepts` compares, reconstructed from the trace: the non-probe trace lines printed before the first `FAIL:` line, plus the lines of the last probe block before it when the output says the failing call was made inside a probe. The search is bounded by `--shrink-candidates` (default 100).
  - The counterexample is `{gen: 2, seed, tape, trace, note, class, original: {tape, class, calls, message}, shrunk: {tape, class, calls, message}|null}`, the keys of impl-seq's (impl-seq.mjs:1355), where `calls` is the reconstructed log length. As in impl-seq, the top-level `tape` is `shrunk.tape` when `shrunk` is not null, else `original.tape`. `trace` is the FAIL block lines of the final replay and `note` is the failure message.
- **PD-7, infrastructure failures in the driver.** A child that times out (`--seq-timeout-sec`, default 60), exits other than 0 or 1, or prints no parseable `SUMMARY` stops the arm. The driver then writes `infra: {child_index, reason}` and exits 3. Exit codes are 0 (budget spent, no detection), 1 (detection) and 3 (infra). `--impl-seq <path>` (default the sibling `impl-seq.mjs`) lets tests put a fake impl-seq in place.
- **PD-8, held-out mutants.**
  - They live in `R/test/mutants-heldout/` and are `{id, file, find, replace, set: "heldout", note}`, with `file` being `server/<name>.mjs` and no `expect`.
  - They are written in step 3, after the generator steps. Only the comparison runner and their own schema/load test read them. No test runs a sequence against them before the full comparison.
  - The set digest is `sha256` over the lines `<file name>\t<sha256 of file bytes>\n`, sorted by file name. The same rule over `R/test/mutants/*.json` gives the tuning digest.
- **PD-9, S04 freezing (spec D3).**
  - `assign` writes a v2 protocol (pilot1-derived) with these fields:
    - `study_id` `s08-guided-vs-seeded-<UTC stamp>`;
    - `hypothesis` "Transition-guided search over impl-seq tapes detects at least as many held-out mutants as fixed seeded sequences at an equal tool-call budget.";
    - `primary_metric` "held-out mutants detected";
    - `evaluation_protocol` `s08-guided-vs-seeded-eval-v1`;
    - `evaluation_protocol_file` = the absolute path of `guided-compare-protocol.md`;
    - `evaluation_window_days` 21;
    - `missing_measurement_policy` "an infra_error, incomplete or not_run row counts as no detection and is reported by outcome; missing measurements stay unknown";
    - `harness_version` `s08-guided-<git HEAD short or unknown>`;
    - two arms, `s08-seeded` ("Fixed seeded sequences baseline.") and `s08-guided` ("Transition-guided tape search."), each with `workflow: {models: {generator: "none: no model call"}, budgets: {tool_calls: B, seq_timeout_sec: T}, test_generation: "seeded-sequences" | "transition-guided"}`;
    - `held_out` = `[{id: "s08-heldout-mutants", role: "held_out", sha256: <heldout digest>, path: "R/test/mutants-heldout"}, {id: "s08-tuning-mutants", role: "tuning", sha256: <tuning digest>, path: "R/test/mutants"}]`.
  - The tasks are one block per study seed `s`: tasks `s08-s<s>-a` and `s08-s<s>-b`, with `base_sha` = `git rev-parse HEAD`, or the literal `unknown-not-a-git-checkout`.
  - It runs `node R/bin/study.mjs assign <protocol> <tasks> <study dir>` (`--study-cli <path>` overrides the script for tests). Each roster episode `(seed, arm)` is one archive. Each row's final outcome is one `checkpoint` observation (source `harness`, `data.row_id`) through `node R/bin/experiment.mjs observe <manifest> <observation file>`.
  - `study.mjs analyze` is not used for the metric (spec D3). The runner's own `result.json` carries the measures.
- **PD-10, outcomes (spec AC-8).**
  - `assign` writes `<out>/roster.json` first, before the S04 assignment child starts. It has one row per `(arm, seed, held-out mutant)` and one `clean` row per `(arm, seed)`. If assignment fails, every row is `not_run` with reason `assignment failed: <message>`. No episode archive exists then, so `report` records no observation and marks each row `observation: "none: no archive (assignment failed)"` in `result.json`.
  - Each row appends a `start` record and later an `end` record to `<out>/rows.jsonl`, each fsynced. Every row ends with exactly one outcome:

    | Outcome | When |
    |---|---|
    | `killed` | the driver exits 1 (on a `clean` row this is a false positive) |
    | `survived` | the driver exits 0 |
    | `infra_error` | the driver exits 3, exits with any other code, or exceeds `--row-timeout-sec` (default 900) |
    | `incomplete` | the row has a `start` with no `end` (runner interrupted) |
    | `not_run` | the row has no `start` (with a reason: interrupted before it, assignment failed, or the mutant's `find` does not match exactly once) |

  - `guided-compare.mjs report <out>` derives the outcomes from `roster.json` and `rows.jsonl` alone, so a runner killed by SIGKILL is still accounted for. It records each row's final outcome as its one observation, idempotent by `row_id`: a second `report` adds none. On SIGINT or SIGTERM, `execute` runs `report` before exiting 130 or 143.
- **PD-11, protection by hash.** Step 6's test holds the sha256 of each protected file at 4d0aed1 (P-1.1, P-1.2), with values taken from `git show 4d0aed1:<path>`.
- **PD-12, suite time.** The new tests add roughly 1-2 minutes to the node shard: one shared smoke run per test file (a `before` hook), small budgets, and `--shrink-candidates 30` in tests.

**Shared files.**
- No step's `Files:` names a file the orchestrator serializes (`server/impl.mjs`, `server/review-tracker.mjs`, `test/run-all.sh`, `test/node-tests.sh`, `test/skill-text.test.mjs`, `docs/development.md`, `docs/how-it-works.md`, the spec-ralph skill, version and release pins).
- Step 3's mutants read `server/*.mjs` text (their `find` strings) but never edit it. If another session's change to `server/impl.mjs` lands first, a `find` may stop matching; the runner then reports those rows `not_run`.
- Step 6 may edit `R/test/no-rust-dependency.test.mjs` (`FROZEN_SITES`), which S03 also edited and which is not on the serialized list, only if a new non-literal site turns out to be unavoidable.

**Waves.** Wave 1: step 1. Wave 2: steps 2 and 5. Wave 3: step 3 (after the generator, so its lanes never see held-out mutants). Wave 4: step 4. Wave 5: step 6.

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

## Steps

1. **Guided core and the pin body check.**
   - Add `R/test/guided-core.mjs` (PD-1 to PD-6 pure parts):
     - `parseRunOutput(text)` returns `{trans, cover, summary|null, fail: {message}|null, counterexample: <path>|null}` from impl-seq stdout.
     - `shrinkTape(tape, cls, cost, replay, {maxCandidates})` takes an injected `replay(tape) -> {fail: {message}|null, calls, probed}`.
     - `Pool` keeps the rounds of PD-4.
   - Add `R/test/helpers/s08-fs-trace.mjs`: a preload (`--import`) that appends to the file named by `S08_FS_TRACE` one JSON line `{pid, ppid, script: process.argv[1], op, path|argv}` for every path passed to `fs` open, read, readdir, opendir and stat calls (sync, callback and promise forms) and every child_process spawn/exec argv. Children inherit it through `NODE_OPTIONS`. Step 4 (P-7.3) and step 6 (P-6.3) use it.
   - Add `R/test/helpers/pin-bodies.mjs`: `node pin-bodies.mjs --pins <ids> <files...>`. For each pin id, it finds the `test(` or `it(` call whose first argument is a string literal starting with that id and a space. It exits 1 naming the pin unless that call's last argument is a function literal (arrow or `function`) with a non-empty body. It prints `pin-bodies: <n> of <n> pins have bodies`.
   - Tests in `R/test/guided-core.test.mjs`. fast-check comes from `R/test/node_modules`, with seed and runs from `helpers/pbt.mjs`. P-4.1 and P-4.4 spawn `impl-seq.mjs` from the test file (it exists at base) against a server copy; the module itself spawns nothing.
   - Tests: P-1.4, P-2.1, P-3.1, P-4.1, P-4.2, P-4.3, P-4.4, P-4.5, P-4.6, P-6.5.
   Acceptance condition: the pure guidance, mutation and shrink logic and the body check behave as pinned, and every mutation the property generates both satisfies the predicate and replays.
   Falsifying example: a pool that keeps every tape; a parent rule that ignores a newly kept tape; an `extend` that can emit `0x100000000`; a shrinker comparing `calls` without `probed`; a body check that accepts `test("P-1.1 x")`.
   Depends on: none
   Builds on: `plugins/spec-workflow/review-tracker/test/impl-seq.mjs` (read only: tape format :20-26, failCheck and failClass :1174-1177, shrinkAccepts :1180, output lines :1413-1418), `plugins/spec-workflow/review-tracker/test/helpers/pbt.mjs` (pinned fast-check seed and runs, makeTrackerCopy :102), `plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs` (read only: the gate it complements)
   Files: `plugins/spec-workflow/review-tracker/test/guided-core.mjs`, `plugins/spec-workflow/review-tracker/test/guided-core.test.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/pin-bodies.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/s08-fs-trace.mjs`

2. **Guided driver over impl-seq.**
   - Add `R/test/guided-seq.mjs`:

     `node guided-seq.mjs --server <srv> --clean-server <srv> --work <dir> --seed <base> --budget-calls <B> [--arm guided|seeded] [--initial <P>] [--rare <k>] [--seq-timeout-sec <T>] [--shrink-candidates <n>] [--impl-seq <path>] [--out <result.json>] [--counterexample-dir <dir>] [--save-corpus <file>]`

     - `--arm seeded` runs the baseline rule of PD-5 with the same process and accounting code, so both arms share one implementation.
     - It spawns `process.execPath <impl-seq> --server <srv> --work <own subdir> --mode inproc --gen 2 (--seeds <s> --record-tapes <dir> | --tape <file>) --trans --no-shrink` per child, with the environment `test-impl-seq.sh` sets (`REVIEW_TRACKER_JEV_FAKE=1`, a private `REVIEW_TRACKER_STATE_DIR`, `REVIEW_TRACKER_COMPANION_ROOT`, `SPEC_RALPH_SERVER_ROOT`).
     - It applies PD-4 to PD-7 and writes `result.json`:

       `{arm, seed, budget, spent_calls, overrun, shrink_calls, check_calls, sequences, wall_sec, pool_initial, pool_sha256: [...], coverage: {rounds, transitions, rare, classes: {cover, calls}}, children: [...], detection: null|{index, tape_file, message, class, calls, probed}, counterexample: <path>|null, infra: null|{child_index, reason}}`

     - With `--save-corpus <file>` it writes the kept pool as one file `{gen: 2, seed, budget, tapes: [{tape, keys}]}`. The committed corpus `R/test/corpus/impl-seq-guided/pool-seed-1.json` is written by this step from one clean run at `--seed 1 --budget-calls 1500`.
     - It never takes `--corpus` and never reads a corpus directory.
   - Tests in `R/test/guided-seq.test.mjs`. Server copies are built in `makeTrackerCopy` directories under `os.tmpdir()` (copy `R/server/*.mjs`, link `node_modules`). Mutated copies apply `R/test/mutants/impl-no-pause-off.json` (a tuning mutant), with an exactly-once `find` check.
   - Tests: P-2.2, P-3.2, P-5.1, P-5.2, P-5.3, P-8.5.
   Acceptance condition: on a clean copy the driver reports coverage and spends its budget through mutation of kept tapes; on the tuning-mutated copy it detects, shrinks within impl-seq's rule and saves a replayable counterexample; repeated runs are identical; a failing child ends the arm as infra, never as a clean pass.
   Falsifying example: coverage computed from the SUMMARY's total `transitions` count; `shrunk` always null; a child timeout swallowed so the arm exits 0.
   Depends on: step 1
   Builds on: `plugins/spec-workflow/review-tracker/test/guided-core.mjs` (step 1), `plugins/spec-workflow/review-tracker/test/impl-seq.mjs` (read only: CLI :29-47, tape replay :1258-1266, counterexample output :1350-1363), `plugins/spec-workflow/review-tracker/test/test-impl-seq.sh` (read only: server copy and environment :11-19), `plugins/spec-workflow/review-tracker/test/helpers/pbt.mjs` (makeTrackerCopy :102), `plugins/spec-workflow/review-tracker/test/mutants/impl-no-pause-off.json` (read only)
   Files: `plugins/spec-workflow/review-tracker/test/guided-seq.mjs`, `plugins/spec-workflow/review-tracker/test/guided-seq.test.mjs`, `plugins/spec-workflow/review-tracker/test/corpus/impl-seq-guided/pool-seed-1.json`

3. **Held-out mutants.**
   - Add exactly 6 files `R/test/mutants-heldout/h01.json` to `h06.json` (PD-8; ids `h01`..`h06`). Each plants one plausible tracker defect in `server/impl.mjs` or another `server/*.mjs` file that impl-seq's in-process backend reaches. Its `note` names the defect and the tool it affects.
   - Draw them from the invariants and refusal rules (`R/test/impl-invariants.mjs`, `R/test/diagnostic-fields.mjs`) and from shipped known issues, not from the guided code.
   - None may repeat the `find`/`replace` of a file in `R/test/mutants/`.
   - The author runs no sequence (impl-seq, the guided driver or the comparison) against them.
   - Tests in `R/test/mutants-heldout.test.mjs`.
   - Tests: P-6.1, P-6.2.
   Acceptance condition: the held-out set is well-formed, distinct from the tuning and history sets, and every mutant applies once and leaves the server module loadable.
   Falsifying example: a `find` that matches twice or not at all at HEAD; a copy of a tuning mutant; a mutant that breaks module loading.
   Depends on: step 2
   Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (read only: the text each find matches), `plugins/spec-workflow/review-tracker/test/impl-invariants.mjs` (read only), `plugins/spec-workflow/review-tracker/test/mutants-run.mjs` (read only: mutant schema :4-20, validate :101-125)
   Files: `plugins/spec-workflow/review-tracker/test/mutants-heldout/h01.json`, `plugins/spec-workflow/review-tracker/test/mutants-heldout/h02.json`, `plugins/spec-workflow/review-tracker/test/mutants-heldout/h03.json`, `plugins/spec-workflow/review-tracker/test/mutants-heldout/h04.json`, `plugins/spec-workflow/review-tracker/test/mutants-heldout/h05.json`, `plugins/spec-workflow/review-tracker/test/mutants-heldout/h06.json`, `plugins/spec-workflow/review-tracker/test/mutants-heldout.test.mjs`

4. **Budget-matched comparison runner, frozen with S04, with full accounting.**
   - Add `R/test/guided-compare.mjs`:
     - `assign --out <dir> --seeds <s,...> --budget-calls <B> [--heldout-dir <dir, default R/test/mutants-heldout>] [--initial P] [--rare k] [--seq-timeout-sec T] [--row-timeout-sec T2] [--study-cli <path>]` writes `roster.json`, then computes both digests and writes and assigns the protocol (PD-9, PD-10).
     - `execute --out <dir> [--driver <path, default guided-seq.mjs>]`:
       - re-hashes the held-out directory first and refuses, running no row, with `held-out set changed since assignment` if the digest differs from `study.json`;
       - runs every row: a fresh server copy under `os.tmpdir()` with the mutant applied exactly once, and a clean copy for `--clean-server`;
       - runs `guided-seq.mjs --arm <arm> --seed <s*100000> --budget-calls B`;
       - maps the driver's exit code to an outcome (PD-10), then runs `report`.
       - `--driver` exists so tests can put fake drivers in place.
     - `run` is `assign` followed by `execute`.
     - `report <out>` derives outcomes and records observations (PD-10).
     - `export <out>` runs `node R/bin/experiment.mjs export <manifest>` for every episode manifest of the study, under the same `REVIEW_TRACKER_STATE_DIR`, writes each to `<out>/exports/<episode_id>.json`, and exits 1 unless every roster `row_id` appears exactly once across them.
   - Add `R/test/guided-compare-protocol.md`, the evaluation protocol: arms, budget rule, outcomes, what counts as a kill, and that no corpus is used.
   - `result.json` has, per arm:
     - `heldout_killed`, `heldout_survived`;
     - `clean_false_positives`;
     - `transitions` (union of keys), `classes`, `only_in`;
     - `spent_calls`, `shrink_calls`, `wall_sec`;
     - `outcomes` (count per outcome).

     It also has `rows: [{row_id, arm, seed, mutant, outcome, reason, commands, driver_result}]`, `study_id`, both digests, and the printed line `guided-only transitions: N`.
   - Tests in `R/test/guided-compare.test.mjs`:
     - a fixture held-out directory under `os.tmpdir()` (mutants copied from tuning mutants with `set` `heldout`);
     - a private `REVIEW_TRACKER_STATE_DIR`;
     - fake drivers and fake study CLIs for the failure cases;
     - never `R/test/mutants-heldout/`.

     The shared smoke is one seed, `--initial 2`, `--budget-calls 600`.
   - Tests: P-2.3, P-6.4, P-7.1, P-7.2, P-7.3, P-8.1, P-8.2, P-8.3, P-8.4, P-10.1, P-10.2, P-10.3.
   Acceptance condition: a run writes its roster before assignment, freezes its protocol through `study.mjs assign`, runs both arms at the same call budget, accounts for every planned row with exactly one outcome and one observation even under crashes, timeouts and interruption, and never reads a corpus.
   Falsifying example: rows written only on success; `survived` as the default outcome; the guided arm seeded from `test/corpus/impl-seq-guided`; budgets compared in sequences.
   Depends on: step 2, step 3
   Builds on: `plugins/spec-workflow/review-tracker/test/guided-seq.mjs` (step 2), `plugins/spec-workflow/review-tracker/test/mutants-heldout/h01.json` (step 3: the default directory; tests use a fixture directory), `plugins/spec-workflow/review-tracker/bin/study.mjs` (read only: assign :169-171), `plugins/spec-workflow/review-tracker/bin/study-roster.mjs` (read only: v2 validation :60-121, assignStudyV2 :131-200), `plugins/spec-workflow/review-tracker/bin/experiment.mjs` (read only: observe and export :14-29), `plugins/spec-workflow/review-tracker/server/experiment.mjs` (read only: observation kinds :15, validateObservation :218-226)
   Files: `plugins/spec-workflow/review-tracker/test/guided-compare.mjs`, `plugins/spec-workflow/review-tracker/test/guided-compare-protocol.md`, `plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs`

5. **Companion protocol tests over fake subprocesses.**
   - Add `R/test/companion-protocol.test.mjs`. Each case:
     - writes its own fake `codex` or `claude` executable (a node script) into a fresh directory under `os.tmpdir()`;
     - runs the real companion script (`R/companions/codex/2.1.0/scripts/codex-companion.mjs`, `R/companions/claude/2.1.0/scripts/claude-companion.mjs`) with `task <prompt> --read-only` through `process.execPath`;
     - uses the environment `CODEX_BIN` or `CLAUDE_BIN`, `REVIEW_TRACKER_REX=0`, `REX_BLOCK` and `REX_SERVER` removed, and a `PATH` with no real codex or claude;
     - has a git repo under `os.tmpdir()` as its cwd.
   - The codex fake writes its JSONL in pieces at split points drawn by fast-check (pinned seed, at least 25 runs), pausing 1-5 ms between pieces.
   - No companion script and no file under `R/test/fixtures/` is edited.
   - Tests: P-9.1, P-9.2, P-9.3, P-9.4.
   Acceptance condition: the companions' parsed answer, exit status and telemetry line are pinned over generated chunking and over malformed and failing CLI responses, offline.
   Falsifying example: a test that calls a parser function instead of the companion process; one that only checks exit 0; a fake that writes the whole output in one piece.
   Depends on: step 1 (its AC check chains `pin-bodies.mjs`)
   Builds on: `plugins/spec-workflow/review-tracker/companions/codex/2.1.0/scripts/codex-companion.mjs` (read only: CODEX_BIN :15, telemetry :475), `plugins/spec-workflow/review-tracker/companions/claude/2.1.0/scripts/claude-companion.mjs` (read only: CLAUDE_BIN :15, :397, finish :476-500), `plugins/spec-workflow/review-tracker/test/companion-core.test.mjs` (read only: temp git repo pattern :12-20)
   Files: `plugins/spec-workflow/review-tracker/test/companion-protocol.test.mjs`

6. **Oracle protection and held-out separation at runtime.**
   - Add `R/test/s08-oracles.test.mjs` (P-1.1 to P-1.3, P-6.3).
   - Add `R/test/helpers/tap-identities.mjs`: `node tap-identities.mjs <base.tap> <head.tap>` lists each test identity (file and test name) whose outcome differs between two full TAP files, plus the tests only in head. It exits 1 when an identity present in base has a different outcome in head.
   - If any child-process call site in steps 1-5 is not literal or `process.execPath`, register it in `FROZEN_SITES` of `R/test/no-rust-dependency.test.mjs` with a note. Otherwise that file is left unchanged.
   - Tests: P-1.1, P-1.2, P-1.3, P-6.3, P-11.1, P-11.2, P-12.1.
   Acceptance condition: the protected files and existing mutant and corpus sets are byte-identical to 4d0aed1; neither the driver nor its tests touch a held-out path at runtime; the Rust scan passes.
   Falsifying example: hashes taken from the working tree when the test is written; a scan that checks only `guided-core.mjs`.
   Depends on: step 1, step 2, step 3, step 4, step 5
   Builds on: `plugins/spec-workflow/review-tracker/test/no-rust-dependency.test.mjs` (FROZEN_SITES :236-251, siteProblems :253), `plugins/spec-workflow/review-tracker/test/guided-core.mjs` (step 1), `plugins/spec-workflow/review-tracker/test/helpers/s08-fs-trace.mjs` (step 1), `plugins/spec-workflow/review-tracker/test/guided-seq.mjs` (step 2), `plugins/spec-workflow/review-tracker/test/guided-compare.mjs` (step 4), `plugins/spec-workflow/review-tracker/test/companion-protocol.test.mjs` (step 5)
   Files: `plugins/spec-workflow/review-tracker/test/s08-oracles.test.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/tap-identities.mjs`, `plugins/spec-workflow/review-tracker/test/no-rust-dependency.test.mjs`

## Critical files

- `R/test/impl-seq.mjs`: the target and oracle, read only and protected.
- `R/bin/study.mjs`, `R/bin/study-roster.mjs`, `R/bin/experiment.mjs`: S04's freeze and record path, called as CLIs and unchanged.
- `R/test/helpers/require-pins.mjs`: the shipped pin gate, unchanged; `pin-bodies.mjs` complements it.

## Reused utilities

- `helpers/pbt.mjs`: `makeTrackerCopy`, pinned fast-check seed and runs (`RT_PBT_SEED`, `RT_PBT_RUNS`).
- `helpers/require-pins.mjs`: the pin gate of every AC check.
- `impl-seq.mjs` `--tape`, `--seeds`, `--record-tapes`, `--trans`, `--self-test`, `--no-shrink`.
- `study.mjs assign` and `experiment.mjs observe` and `export`.

## AC trace table

`RP` stands for `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs`, `PB` for `node plugins/spec-workflow/review-tracker/test/helpers/pin-bodies.mjs` and `T` for `plugins/spec-workflow/review-tracker/test`. The table cells spell them out in full.

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1, 6 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-1.1,P-1.2,P-1.3,P-1.4 plugins/spec-workflow/review-tracker/test/s08-oracles.test.mjs plugins/spec-workflow/review-tracker/test/guided-core.test.mjs && node plugins/spec-workflow/review-tracker/test/helpers/pin-bodies.mjs --pins P-1.1,P-1.2,P-1.3,P-1.4 plugins/spec-workflow/review-tracker/test/s08-oracles.test.mjs plugins/spec-workflow/review-tracker/test/guided-core.test.mjs` [behavioral_test] [new] |
| AC-2 | 1, 2, 4 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-2.1,P-2.2,P-2.3 plugins/spec-workflow/review-tracker/test/guided-core.test.mjs plugins/spec-workflow/review-tracker/test/guided-seq.test.mjs plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs && node plugins/spec-workflow/review-tracker/test/helpers/pin-bodies.mjs --pins P-2.1,P-2.2,P-2.3 plugins/spec-workflow/review-tracker/test/guided-core.test.mjs plugins/spec-workflow/review-tracker/test/guided-seq.test.mjs plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs` [behavioral_test] [new] |
| AC-3 | 1, 2 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-3.1,P-3.2 plugins/spec-workflow/review-tracker/test/guided-core.test.mjs plugins/spec-workflow/review-tracker/test/guided-seq.test.mjs && node plugins/spec-workflow/review-tracker/test/helpers/pin-bodies.mjs --pins P-3.1,P-3.2 plugins/spec-workflow/review-tracker/test/guided-core.test.mjs plugins/spec-workflow/review-tracker/test/guided-seq.test.mjs` [behavioral_test] [new] |
| AC-4 | 1 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-4.1,P-4.2,P-4.3,P-4.4,P-4.5,P-4.6 plugins/spec-workflow/review-tracker/test/guided-core.test.mjs && node plugins/spec-workflow/review-tracker/test/helpers/pin-bodies.mjs --pins P-4.1,P-4.2,P-4.3,P-4.4,P-4.5,P-4.6 plugins/spec-workflow/review-tracker/test/guided-core.test.mjs` [behavioral_test] [new] |
| AC-5 | 2 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-5.1,P-5.2,P-5.3 plugins/spec-workflow/review-tracker/test/guided-seq.test.mjs && node plugins/spec-workflow/review-tracker/test/helpers/pin-bodies.mjs --pins P-5.1,P-5.2,P-5.3 plugins/spec-workflow/review-tracker/test/guided-seq.test.mjs` [behavioral_test] [new] |
| AC-6 | 1, 3, 4, 6 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-6.1,P-6.2,P-6.3,P-6.4,P-6.5 plugins/spec-workflow/review-tracker/test/mutants-heldout.test.mjs plugins/spec-workflow/review-tracker/test/s08-oracles.test.mjs plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs plugins/spec-workflow/review-tracker/test/guided-core.test.mjs && node plugins/spec-workflow/review-tracker/test/helpers/pin-bodies.mjs --pins P-6.1,P-6.2,P-6.3,P-6.4,P-6.5 plugins/spec-workflow/review-tracker/test/mutants-heldout.test.mjs plugins/spec-workflow/review-tracker/test/s08-oracles.test.mjs plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs plugins/spec-workflow/review-tracker/test/guided-core.test.mjs` [behavioral_test] [new] |
| AC-7 | 4 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-7.1,P-7.2,P-7.3 plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs && node plugins/spec-workflow/review-tracker/test/helpers/pin-bodies.mjs --pins P-7.1,P-7.2,P-7.3 plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs` [behavioral_test] [new] |
| AC-8 | 2, 4 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-8.1,P-8.2,P-8.3,P-8.4,P-8.5 plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs plugins/spec-workflow/review-tracker/test/guided-seq.test.mjs && node plugins/spec-workflow/review-tracker/test/helpers/pin-bodies.mjs --pins P-8.1,P-8.2,P-8.3,P-8.4,P-8.5 plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs plugins/spec-workflow/review-tracker/test/guided-seq.test.mjs` [behavioral_test] [new] |
| AC-9 | 5 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-9.1,P-9.2,P-9.3,P-9.4 plugins/spec-workflow/review-tracker/test/companion-protocol.test.mjs && node plugins/spec-workflow/review-tracker/test/helpers/pin-bodies.mjs --pins P-9.1,P-9.2,P-9.3,P-9.4 plugins/spec-workflow/review-tracker/test/companion-protocol.test.mjs` [behavioral_test] [new] |
| AC-10 | 4 | `node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-10.1,P-10.2,P-10.3 plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs && node plugins/spec-workflow/review-tracker/test/helpers/pin-bodies.mjs --pins P-10.1,P-10.2,P-10.3 plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs` [behavioral_test] [new] |
| AC-11 | 6 | `node --test plugins/spec-workflow/review-tracker/test/no-rust-dependency.test.mjs && env -i HOME="$HOME" PATH="$(dirname "$(command -v node)"):/usr/bin:/bin" node --test plugins/spec-workflow/review-tracker/test/guided-core.test.mjs plugins/spec-workflow/review-tracker/test/guided-seq.test.mjs plugins/spec-workflow/review-tracker/test/mutants-heldout.test.mjs plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs plugins/spec-workflow/review-tracker/test/companion-protocol.test.mjs plugins/spec-workflow/review-tracker/test/s08-oracles.test.mjs && node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-11.1,P-11.2 plugins/spec-workflow/review-tracker/test/s08-oracles.test.mjs && node plugins/spec-workflow/review-tracker/test/helpers/pin-bodies.mjs --pins P-11.1,P-11.2 plugins/spec-workflow/review-tracker/test/s08-oracles.test.mjs` [behavioral_test] [new] |
| AC-12 | 6 | `zsh plugins/spec-workflow/review-tracker/test/test-impl-seq.sh && zsh plugins/spec-workflow/review-tracker/test/test-mutants.sh && node plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs --pins P-12.1 plugins/spec-workflow/review-tracker/test/s08-oracles.test.mjs && node plugins/spec-workflow/review-tracker/test/helpers/pin-bodies.mjs --pins P-12.1 plugins/spec-workflow/review-tracker/test/s08-oracles.test.mjs` [regression_check] [existing] |

Every `require-pins.mjs` check runs whole files with no name filter. It exits 1 unless node exits 0, the TAP stream ends `# fail 0` with no `not ok`, every file registers tests, and each listed pin has exactly one passing, non-skipped, non-todo test whose name starts with the pin id (helpers/require-pins.mjs:1-12). The chained `pin-bodies.mjs` refuses a listed pin whose test has no function body, which `require-pins.mjs` alone would credit.

AC-11's second command runs the new test files with no API key, no companion or model variable, and a `PATH` of the node binary's directory plus `/usr/bin:/bin`, so neither a real model CLI nor a Rust tool resolves.

AC-10's full comparison (at least 3 seeds over the held-out set) is a manual receipt under Receipts. Its pins cover the runner on the smoke configuration.

## Pins

- P-1.1 Checked: `s08-oracles.test.mjs` asserts the sha256 of each protected file equals its value at 4d0aed1:
  • `R/test/impl-seq.mjs` `9ac3fe3ba9647e3a8092e870491256648819f75bc29ba89ca18254af9a8583a2`
  • `R/test/impl-invariants.mjs` `443d6ee41c5ea6608b2dac9ba2315ccd5ee18afebc0a644fe5391c6b1883d71a`
  • `R/test/diagnostic-fields.mjs` `517ca47587de8f55efaa4685e57eae334182230f675f0913c6145f29980685ff`
  • `R/test/zero-test-property.test.mjs` `0175da122106ac0e0d5978be2ee249e5c2c8e669e649dfdb708d0f62f0e7b8f3`
  • `R/test/preflight-generation-model.test.mjs` `85224e850a3e130eae569fda2d9a947c5ba74cc3aa23f9de7e55edb901123a3a`
  • `R/test/mutants-run.mjs` `4464934bcd9233c1c663fbbb79b3ace3696f3353f2414366656922d98ea04241`
  • `R/test/test-mutants.sh` `465d38bf32f037b240f5a4829b07a4231dc02c97c775a4c9b310d518ce9dcda5`
  • `R/test/test-impl-seq.sh` `ff7a50a1e0464bed63107ffdfae0aa9d9f47e7a797f355255a8306023e38fb71`
  • `R/test/helpers/require-pins.mjs` `0894b8970f81bf47ce4fa8ca4158ed581a58a5be0bd6ab5d800a447783637b1d`
  • `R/companions/codex/2.1.0/scripts/codex-companion.mjs` `dde7f594a88a765af7b548e5a0886adaf2523cb3063287bb348e925a63dbb1cc`
  • `R/companions/claude/2.1.0/scripts/claude-companion.mjs` `07b116783fedb0cac315718bcab8757c7d348bd3f5414eee3ac3a7c41853490b`
- P-1.2 Checked: `R/test/mutants/` holds exactly the 21 `*.json` files it held at 4d0aed1 (16 tuning, 5 history), each byte-identical to 4d0aed1 by sha256; the concatenation of the 21 files in sorted name order hashes to `8f15a6c8022442e4c09f21cffd68f2d0dce4bf3270893d0a6ad0091eb2d5d2bf`. `R/test/corpus/impl-seq/` holds exactly `seed-1199.json` and `seed-12684.json`, byte-identical to 4d0aed1.
- P-1.3 the test's checking function, given a temp copy of the protected tree with four changes, reports each of the four by path and nothing else: one byte of `impl-invariants.mjs` changed, an extra `test/mutants/x.json`, a missing `test/mutants/impl-no-pause-off.json`, and an extra corpus file. Given an unchanged copy, it reports none.
- P-1.4 Checked: `pin-bodies.mjs --pins P-1.1,P-1.2 <fixture>` on fixtures under `os.tmpdir()`:
  • exits 1 naming the pin for `test("P-1.1 x")` with no callback;
  • exits 1 for `test("P-1.1 x", {skip: false})` with no function;
  • exits 1 for an empty body `() => {}`;
  • exits 1 for a missing pin;
  • exits 0 and prints `pin-bodies: 2 of 2 pins have bodies` for two tests with non-empty arrow and `async function` bodies.
- P-2.1 Checked: `Pool` coverage over four stub search rounds with TRANS outputs `{"s | route_wave accepted | t":1,"s | resolve_task refused | s":1}`, `{"s | route_wave accepted | t":1}`, `{"t | close_impl_run accepted | u":3}` and `{}`, with `rare` = 2:
  • `rounds[0].new` = both keys, `rounds[1].new` = `[]`, `rounds[2].new` = the close key, `rounds[3].new` = `[]`;
  • `rounds[1].counts` has the route key at 2, and `rounds[1].rare` = both first-round keys;
  • final `transitions` = `{route: 2, resolve: 1, close: 3}`;
  • final `rare` = the route and resolve keys;
  • with stub trace lines `impl_status {}`, `route_wave {} `, `(probe) route_wave {}` and `resolve_task {} -> REFUSED: x`, `classes.calls` = `{"impl_status accepted": 1, "route_wave accepted": 1, "resolve_task refused": 1}`. The probe line is not counted.
- P-2.2 `parseRunOutput` on the real stdout of one `impl-seq.mjs --tape <file> --trans` run on a clean copy returns:
  • as many `trans` keys as the output has `TRANS` lines, with the counts printed on them;
  • `cover` keys equal to the `COVER` lines;
  • `summary.calls` and `summary.probed` equal to the `SUMMARY` JSON;
  • non-probe trace lines (`SEQ_TRACE=1`) numbering `summary.calls`, with at least one `impl_status` among them.

  A `guided-seq.mjs` `result.json`'s `coverage.transitions` equals the sum of its search children's parsed `trans`.
- P-2.3 `guided-compare.mjs` result `only_in` for a fixture of two arms with transition sets `{a,b}` and `{b,c}` is `{"s08-seeded":["a"],"s08-guided":["c"]}`. On the shared smoke, each arm's `transitions` equals the union of its rows' `coverage.transitions` keys, and the output prints `guided-only transitions: N` with N = the size of `only_in["s08-guided"]`.
- P-3.1 with a stub runner and `makeRand(7)`:
  • a run reaching an unseen key is added to the pool, and a run reaching only keys whose counts are above `rare` is not;
  • right after a tape is kept for a new key, `Pool.nextParent()` returns that tape. A stub loop built on the exported functions shows that `mutateTape` received it and that the candidate it runs next is exactly the tape `mutateTape` returned;
  • over 50 candidates, every parent is a tape in the pool at that moment;
  • a pool whose keys all have count ≥ 3 never grows from runs with no new key.
- P-3.2 on a clean copy, `guided-seq.mjs --arm guided --seed 1 --budget-calls 1500` and `--arm seeded --seed 1 --budget-calls 1500` both end with `spent_calls` ≥ 1500 and an `overrun` below the last search child's calls. The guided result's `coverage.rounds` carry `tape_sha256`, `kept` and `parent` (a `tape_sha256`). The test re-derives each round's `kept` from its `keys`, `new` and `counts` by PD-4's keep rule, and must find it equal to the recorded `kept`. Replaying PD-4's parent rule over those rounds, every `phase: "mutation"` round's `parent` is the tape the rule selects at that point, and at least one mutation round exists. For every mutation round, `mutateTape(<tape in parent_file>, makeRand(round_seed), <pool at that point>)` with the recorded `op` gives exactly the tape in `tape_file` (its sha256 is `tape_sha256`). The `--tape` argument of that round's child in `children` names `tape_file`. The test computes N = |guided keys − seeded keys| from the two results and prints `guided-only transitions: N`. N = 0 passes (spec D7).
- P-4.1 fast-check property (pinned seed, ≥ 30 runs, the op drawn from all of `MUTATION_OPS`, parents from tapes recorded from seeds 1-4 on a clean copy): each generated `mutateTape` output has `supportsTape` true, and replays through `impl-seq.mjs --tape` on the clean copy with exit 0, a `SUMMARY` line and no `driver error`.
- P-4.2 `supportsTape` is false for `[]`, `[0x100000000]`, `[-1]`, `[1.5]`, `["1"]` and `null`. `mutateTape` with an injected op returning `[0x100000000]` throws `unsupported tape from <op name>`.
- P-4.3 across P-4.1's runs, every operator in `MUTATION_OPS` was drawn at least once (recorded by the property), so the replay claim covers every operator.
- P-4.6 calibration of the reconstructed log length. On a copy mutated with `impl-no-pause-off`, for each of seeds 1, 5, 6, 13 and 23, and on a copy mutated with `impl-attempt-id-kept` for each of seeds 1, 11 and 13 (failures inside a probe, where the log length differs from `SUMMARY.calls`), run `impl-seq.mjs --seeds <s> --trans` with `SEQ_TRACE=1` and shrinking on. The output's `shrunk: ... <c> calls -> ...` line gives `<c>`. `parseRunOutput`'s log length of the same output equals `<c>`. At least three seeds of each copy are compared, and at least one compared seed has a log length different from its `SUMMARY.calls`.
- P-4.4 `classOf(m)` equals the `class` field of `impl-seq.mjs --self-test` for each of these messages:
  • `refused route_wave changed the state at T-12 seed 4411`
  • `after assign_wave_merge: invariant 3 broken for L-2`
  • `a paused run accepted route_wave`
  • `driver error: TypeError: x is undefined`
  • `next[0] names deadbeefcafe1234 W-3`
  • a 70-character prefix with a colon
- P-4.5 `shrinkTape` with a stub replay:
  • accepts a shorter candidate that fails with the same class and no higher reconstructed log length;
  • rejects one with another class, one that passes, an empty tape, and one with fewer `SUMMARY.calls` but a higher reconstructed log length (its failure inside a probe adds the probe block's lines);
  • stops after `maxCandidates`;
  • returns a non-empty tape no longer than the input.
- P-5.1 `guided-seq.mjs --arm guided --seed 1 --budget-calls 3000 --shrink-candidates 30` on a copy mutated with `impl-no-pause-off` exits 1 with `detection` not null.
  • The counterexample has the keys `gen`, `seed`, `tape`, `trace`, `note`, `class`, `original`, `shrunk`, with `gen` 2.
  • `shrunk` is not null, its tape is shorter than `original.tape`, its class equals `original.class`, the top-level `tape` equals `shrunk.tape`, and `shrink_calls` > 0.
  • `impl-seq.mjs --tape <counterexample>` on the mutated copy prints a `FAIL: inproc sequence` line whose `classOf` equals the file's `class`. On the clean copy it exits 0.
- P-5.2 Two runs give identical `detection.index`, counterexample `tape`, `pool_sha256` and `children`:
  • two runs of P-5.1's command;
  • two runs of P-3.2's clean guided command (mutation phase included).
- P-5.3 Checked: `R/test/corpus/impl-seq-guided/pool-seed-1.json` is `{gen: 2, seed: 1, budget: 1500, tapes: [...]}` with at least one tape. Every tape satisfies `supportsTape` and, written as `{gen: 2, seed: 1, tape}`, replays on a clean copy with exit 0.
- P-6.1 Checked: `R/test/mutants-heldout/` holds exactly `h01.json` to `h06.json`. Each:
  • is exactly `{id, file, find, replace, set: "heldout", note}`, with `id` equal to the file name without `.json`;
  • has `file` matching `^server/[\w.-]+\.mjs$`;
  • has a non-empty `note`;
  • has a `find` that occurs exactly once in `R/<file>` at HEAD;
  • has `replace` different from `find`.
- P-6.2 no held-out `{file, find, replace}` triple equals one in `R/test/mutants/*.json`. Each held-out mutant applied to a server copy passes `node --check` on the mutated file, and a child `node --input-type=module -e "await import('<copy>/srv/<file>')"` exits 0. No sequence runs.
- P-6.3 runtime separation. With `S08_FS_TRACE` set and `--import R/test/helpers/s08-fs-trace.mjs` (`NODE_OPTIONS` for children), these runs record no path containing `mutants-heldout` and no child argv containing `--set` or `mutants-heldout`:
  • `guided-seq.mjs --arm guided --seed 1 --budget-calls 300` on a clean copy;
  • `node --test` over `guided-core.test.mjs` and `guided-seq.test.mjs`.

  A negative-control script that runs `fs.readdirSync` on a `mutants-heldout` path and spawns a child with `--set heldout` is reported for both. Also, the strings `mutants-heldout` and `heldout` occur in none of `guided-core.mjs`, `guided-seq.mjs`, `guided-core.test.mjs` and `guided-seq.test.mjs`.
- P-6.5 Checked: `s08-fs-trace.mjs` records each of the following from a fixture script, with the child inheriting the preload through `NODE_OPTIONS`: a `readFileSync`, a `readdirSync`, a `fs.promises.readdir`, an `opendirSync`, a `statSync` and an `fs.open` of distinct paths under `os.tmpdir()`, and the argv of a `spawnSync` child. A script that touches none of them leaves the trace empty.
- P-6.4 after the shared smoke `assign`:
  • `study.json`'s `held_out` has a `role` `held_out` entry whose `sha256` equals the PD-8 digest of the fixture held-out directory;
  • it has a `role` `tuning` entry equal to the digest of `R/test/mutants/`;
  • after one byte of a fixture held-out file changes, `execute` exits non-zero with `held-out set changed since assignment`, and `rows.jsonl` has no record.
- P-7.1 Checked: every child command recorded in `result.json` `rows[].commands` and in the drivers' `children` contains no `--corpus` argument. Every `--tape` argument names a file under the run's own `--out` or work directory, never under a `corpus` directory. The guided rows of the shared smoke have at least one `--tape` child.
- P-7.2 each guided row's driver result has `pool_initial` = 0 and its first `P` search children use `--seeds` (not `--tape`).
- P-7.3 calibrated corpus exclusion, from a tracker copy holding `bin/`, `server/` and `test/` (the copy's own `test/guided-compare.mjs` runs):
  • The candidates are the tuning mutants whose `expect` is `killed` by `impl-seq`, in sorted id order. The test picks the first whose smoke rows are `survived` in both arms of a fresh run, and for which `impl-seq.mjs --gen 2 --from 1 --count 400 --no-shrink` on its mutated copy fails. Planning measured `impl-record-retired-lane`, `impl-resolve-keeps-branch` and `impl-unowned-finding-dropped` surviving the seeded smoke (seeds 100001-100012) and killed by gen 2 seeds 1-400 (10, 13 and 33 failures).
  • The killing tape is that gen-2 run's first counterexample file. The test asserts that `impl-seq.mjs --tape <tape>` (gen 2) fails on the mutated copy.
  • It plants that tape in the copy's `test/corpus/impl-seq/` and as a pool file in `test/corpus/impl-seq-guided/`.
  • A second run on the planted copy still gives `survived` for that mutant's rows, with the same `spent_calls` and `children`.
  • The `S08_FS_TRACE` trace of the second run has no path under either corpus directory. It does contain, as a positive control, a read of the mutated copy's server file in a line whose `script` is an `impl-seq.mjs` path and whose `pid` differs from the driver's, so the trace reached the children.
- P-8.1 Checked: `roster.json` exists, listing arms × seeds × (held-out mutants + `clean`) rows with unique ids, before the S04 assignment child starts: a fake `--study-cli` asserts this and then exits 1. After that failed assignment, `report` gives every row `not_run` with reason starting `assignment failed` and `observation: "none: no archive (assignment failed)"`.
- P-8.2 with fake drivers (`--driver`), none of these is `survived`, and outcome counts sum to the roster size:
  • a driver exit 3 → `infra_error` (reason from the driver's `infra`);
  • exit 2 → `infra_error`;
  • a driver sleeping past `--row-timeout-sec 2` → `infra_error` (reason `row timeout`);
  • a held-out mutant whose `find` matches twice → that mutant's rows `not_run` (reason names the match count).
- P-8.3 SIGTERM to `execute` while a fake driver sleeps: the row in progress is `incomplete`, unstarted rows are `not_run`, the exit code is 143, and `report` has been written. After SIGKILL at the same point, `report <out>` gives the same outcomes. In both, counts sum to the roster size.
- P-8.4 after the shared smoke, after P-8.3's SIGKILL plus `report`, and after a second `report` (all with a successful assignment): every roster row has exactly one `checkpoint` observation with `source` `harness`, `data.row_id` equal to its id and `data.outcome` equal to its final outcome, in its episode's archive (read with `node R/bin/experiment.mjs export <manifest>` under the test's state dir). The counts do not change on the second `report`.
- P-8.5 the real `guided-seq.mjs` with `--impl-seq <fake>` (a fake impl-seq script under `os.tmpdir()`):
  • a child that sleeps past `--seq-timeout-sec 2` → driver exit 3, `infra.reason` `timeout`;
  • a child that exits 2 → exit 3;
  • a child that exits 0 with no `SUMMARY` → exit 3;
  • a child that prints `FAIL: inproc sequence`, `  driver error: EACCES` and a `SUMMARY`, exit 1, while the same tape also fails on the clean copy → exit 3 (infra, not a detection);
  • the same failure where the fresh mutated replay fails the same way and the clean replay exits 0 → exit 1 (detection), with two `phase: "check"` children;
  • a fake that prints the driver error only on its first invocation (a state file under `os.tmpdir()`), so the fresh mutated replay passes → exit 3 (infra);
  • a fake that prints the driver error only when its `--server` is the first server copy, so the fresh copy's replay passes → exit 3 (infra), and the check child's `--server` differs from the search child's.

  None of these exits 0.
- P-9.1 Checked: codex companion, with a fake writing `{"type":"thread.started","thread_id":"t-1"}`, `{"type":"item.completed","item":{"type":"agent_message","text":"review body\nVERDICT: SHIP"}}` and `{"type":"turn.completed","usage":{"input_tokens":3,"output_tokens":4}}` as JSONL split at generated byte offsets (≥ 25 runs):
  • stdout is exactly `review body\nVERDICT: SHIP`;
  • stderr has one `SPEC_FLOW_TELEMETRY ` line whose JSON has `provider` `codex` and `usage` `[{"input_tokens":3,"output_tokens":4}]`;
  • exit 0.
- P-9.2 Checked: claude companion:
  • a fake printing `{"result":"answer text","session_id":"s-1","usage":{"input_tokens":2,"output_tokens":3}}` gives stdout `answer text`, exit 0, and a telemetry line with `provider` `claude` and `usage` `{"input_tokens":2,"output_tokens":3}`;
  • the same without `session_id` gives the same stdout and telemetry.
- P-9.3 Checked: failures:
  • codex fake exiting 3: companion exit 3, stderr contains `codex exited with code 3`;
  • codex fake whose JSONL stops mid-object after `thread.started`, exit 0: companion exit 1, stderr contains `run completed without an agent message`;
  • claude fake exiting 3: companion exit 3, stderr contains `claude exited with code 3`;
  • claude fake printing `{"result":"review bo` and exit 0: companion exit 0, stdout exactly `{"result":"review bo`, no `SPEC_FLOW_TELEMETRY` line (current pass-through, characterized).
- P-9.4 every case runs with `PATH` set to a directory holding only the case's fake binary, plus the directory of `process.execPath`, and with no `*_API_KEY` variable. A case whose `CODEX_BIN` or `CLAUDE_BIN` points at a missing file makes the companion exit non-zero, so no real CLI is reachable.
- P-10.1 Checked: shared smoke `run --seeds 1 --budget-calls 600 --initial 2` with the fixture held-out directory holding two mutants, `impl-no-pause-off` (which the smoke kills) and P-7.3's survivor:
  • `assign` succeeds through the real `R/bin/study.mjs`;
  • the study dir has a `study.json` with `schema_version` 2, arms `s08-seeded` and `s08-guided`, and `protocol.arms[].workflow.budgets.tool_calls` 600 for both;
  • the out dir has a `result.json` with both arms, each having `heldout_killed + heldout_survived +` other outcomes equal to its number of held-out rows;
  • `clean_false_positives` = 0;
  • `spent_calls` ≥ 600 on every `survived` and `clean` row;
  • `wall_sec` > 0.
- P-10.2 budget reconciliation on the shared smoke:
  • for every row, the driver's `spent_calls` equals the sum of `calls` over its `phase` `seed`/`mutation` children, and its `shrink_calls` and `check_calls` equal the sums over `shrink` and `check` children;
  • both arms' rows of one seed have the same `budget`;
  • every row's `overrun` is below its last search child's calls;
  • with `--impl-seq` pointing at a wrapper that runs the real `impl-seq.mjs`, passes its output through, and appends its argv and the `calls` of the child's own `SUMMARY` line to a log, each row's `children` correspond one-to-one, in order, to the logged invocations: same seed or tape file, same count, and each child's `calls` equal to the logged `calls`;
  • a second smoke at `--seeds 1,2` gives seeded children seeds in 100001.. for seed 1 and 200001.. for seed 2, with no seed shared between the two blocks.
- P-10.3 after the shared smoke, `guided-compare.mjs export <out>` under the test's `REVIEW_TRACKER_STATE_DIR` writes one file per episode under `<out>/exports/` and exits 0, and every roster `row_id` appears exactly once across them. With one observation file removed from an archive, it exits 1 naming the missing `row_id`.
- P-11.1 Checked: `s08-oracles.test.mjs` starts a probe child with exactly the AC-11 row's scrubbed environment (`env -i`, `HOME`, `PATH` = the node binary's directory plus `/usr/bin:/bin`). The Rust tool names come from parsing the `ABSENT_TOOLS` constant out of `no-rust-dependency.test.mjs`'s source text, so no S08 file spells them. The probe reports that none of `codex`, `claude` and those tools resolves on its `PATH`, and that no environment variable name ends in `_API_KEY` or starts with `ANTHROPIC_` or `OPENAI_`.
- P-11.2 Checked: `s08-oracles.test.mjs` scans `guided-core.mjs`, `guided-seq.mjs`, `guided-compare.mjs` and the S08 test files for `spawn`, `spawnSync`, `exec`, `execSync`, `execFile`, `execFileSync` and `fork` calls. Every first argument is `process.execPath` or a string literal; a fixture source with `spawnSync(cmd, [])` is reported. None of those files, `s08-oracles.test.mjs` included, contains any name of `no-rust-dependency.test.mjs`'s `ABSENT_TOOLS` (read from its source).
- P-12.1 `tap-identities.mjs` on fixture TAP files under `os.tmpdir()` exits 1 and names the identity when a base `ok` test is `not ok` in head, even when a base `not ok` test became `ok` in the same head (so the failure count is unchanged). It exits 0 and lists the new test for a head that only adds a passing test.

## Verification

- `zsh plugins/spec-workflow/review-tracker/test/test-impl-seq.sh`
- `zsh plugins/spec-workflow/review-tracker/test/test-mutants.sh`
- `node --test plugins/spec-workflow/review-tracker/test/no-rust-dependency.test.mjs plugins/spec-workflow/review-tracker/test/companion-core.test.mjs plugins/spec-workflow/review-tracker/test/study-roster.test.mjs`

## Checks covered by the AC table

These are not Verification commands: the test files are created by the build. The AC rows run them on every merge.

- `node --test plugins/spec-workflow/review-tracker/test/guided-core.test.mjs plugins/spec-workflow/review-tracker/test/guided-seq.test.mjs plugins/spec-workflow/review-tracker/test/mutants-heldout.test.mjs plugins/spec-workflow/review-tracker/test/guided-compare.test.mjs plugins/spec-workflow/review-tracker/test/companion-protocol.test.mjs plugins/spec-workflow/review-tracker/test/s08-oracles.test.mjs`

## Receipts (run once, by hand)

- **AC-10 full comparison.** On the integration head, from the repo root, in one shell:

  ```
  export REVIEW_TRACKER_STATE_DIR=/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s08/state
  OUT=/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s08/evidence/compare-<stamp>
  node plugins/spec-workflow/review-tracker/test/guided-compare.mjs run --out $OUT --seeds 1,2,3 --budget-calls 2000
  node plugins/spec-workflow/review-tracker/test/guided-compare.mjs report $OUT
  ```

  Then run `node plugins/spec-workflow/review-tracker/test/guided-compare.mjs export $OUT` in the same shell. It exports every episode under the same `REVIEW_TRACKER_STATE_DIR` and checks that every roster `row_id` appears exactly once. Keep `roster.json`, `rows.jsonl`, `result.json`, `study.json`, the exports, the commands and the commit in `$OUT`. The result is reported as is, whatever it shows (spec D7).
- **AC-11 ordinary suite, restricted.** `zsh plugins/spec-workflow/review-tracker/test/ordinary-suite.sh <out-dir>` once on the final head. It runs the ordinary suite with `env -i` and an allowlisted `PATH` (no model CLI, no Rust tool, no API key; ordinary-suite.sh:1-25) and must pass. Keep its summary and logs with the receipt.
- **AC-12 full suite.** Run `env -u RT_ONLY -u RT_SHARDS RT_NODE_TAP=<file> zsh plugins/spec-workflow/review-tracker/test/run-all.sh` twice: on a checkout of 4d0aed1 and on the final head. Compare the two full node TAP files with `node plugins/spec-workflow/review-tracker/test/helpers/tap-identities.mjs <base.tap> <head.tap>`; it must exit 0 (every existing test keeps its base outcome; new tests are listed separately). Also compare every other shard's result line.

## Protected paths

- `plugins/spec-workflow/review-tracker/test/impl-seq.mjs`
- `plugins/spec-workflow/review-tracker/test/impl-invariants.mjs`
- `plugins/spec-workflow/review-tracker/test/diagnostic-fields.mjs`
- `plugins/spec-workflow/review-tracker/test/zero-test-property.test.mjs`
- `plugins/spec-workflow/review-tracker/test/preflight-generation-model.test.mjs`
- `plugins/spec-workflow/review-tracker/test/mutants-run.mjs`
- `plugins/spec-workflow/review-tracker/test/test-mutants.sh`
- `plugins/spec-workflow/review-tracker/test/test-impl-seq.sh`
- `plugins/spec-workflow/review-tracker/test/mutants/**`
- `plugins/spec-workflow/review-tracker/test/corpus/impl-seq/**`
- `plugins/spec-workflow/review-tracker/test/mutants-heldout/**`
- `plugins/spec-workflow/review-tracker/test/helpers/require-pins.mjs`
- `plugins/spec-workflow/review-tracker/companions/**`
- `plugins/spec-workflow/review-tracker/test/fixtures/**`
- `plugins/spec-workflow/review-tracker/bin/**`
- `plugins/spec-workflow/review-tracker/server/**`
- `.claude/specs/s08-adaptive-pbt.md`
- `.claude/specs/s08-adaptive-pbt.plan.md`
