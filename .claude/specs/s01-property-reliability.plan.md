# S01: Property-based reliability test infrastructure for the review-tracker — plan
> Status: APPROVED by user on 2026-11-29 (revision R2 approved by the operator, relayed by the program orchestrator, at 477945b; R1 was approved on 2026-11-28 at 9157af4; codex's R2 fixes were not re-checked)

## Revision R2 (2026-11-29, for the follow-up build)

Chosen by the program orchestrator under the operator's delegation (not an operator statement). Build i-69c54f11 closed at its wave cap (8) with steps 1 to 5 delivered and merged locally into program/s01-property-reliability at 1f5788f; its final gate left findings F-018 to F-022 open. This revision changes no step, AC, pin or check command. Changes:
- The Research bases row now names 1f5788f, the merged result of build i-69c54f11. Every "at base" and "4c6a4fb" reference below still means 4c6a4fb.
- Follow-up build scope: steps 1 to 5 are already on the base and are resolved on_base, so their acceptance checks run at every merge. Steps 6, 7 and 8 are built. Three gate findings of build i-69c54f11 are carried as tasks proposed at route time on existing steps, each with the spec's ACs it protects: F-018 (step 2, AC-1: a seeded receipt must prove its exact completed sequence list), F-019 (step 4, AC-3: a declared mutant-side corpus replay is credited only when that same replay names the expected seed and its SUMMARY shows exactly one completed sequence and one failure, with wrong-seed and early-exit negative controls) and F-020 (step 2, AC-1/AC-10: the AC-1 bundle keeps the saved tapes of the null and undefined throw cases).
- Proof setup (F-022): the per-pin container check of R1 ("exit 0, at least one pass and no failure") credited Node's synthetic file entry when the filter matched no test. Every container check now first scrubs the trace table's variables (`env -u RT_TRACKER_ROOT -u RT_ALLOW_TRACKER_ROOT -u RT_TD -u RT_PBT_SEED -u RT_PBT_RUNS -u RT_PBT_PATH -u RT_PBT_PROPERTY -u RT_PBT_NO_SHRINK -u NODE_TEST_CONTEXT`), each pin check runs its AC's trace-table file (P-10.6 to P-10.9: `plugins/spec-workflow/review-tracker/test/s01-out.test.mjs`), and it passes only on exit 0, `# pass` at least 1, `# fail 0`, no failing todo other than the approved KI-2 and KI-5 todos, and at least one TAP `ok` line whose test name matches the filter and is not a `# SKIP`, a `# TODO` or a file entry; otherwise it prints why and exits 1. A filter that matches no test, a test file with no tests, and a matching suite whose children are all skipped or todo all fail.
- Manual claims (F-021): AC-10 and P-10.3 stay `runtime.manual_checks`. A receipt at an interim merge states that the copy is pending and never claims it. The tracker credits a manual claim's latest verified receipt whatever it says (known issue KI-23, a `server/` change outside S01), so the orchestrator never treats an interim receipt as proof: AC-10 and P-10.3 count as met only when the post-acceptance receipt, which reads receipt.md and prints its sha256, is the latest receipt for both on the accepted final head, and the build is closed `complete` only after that.
- The build runs with repro_handoff off: under the operator's standing rule, a must-fix gets one fix and one re-review, and what remains goes to the known-issues file unless it is in the spec's Stakes.

## Revision R1 (2026-11-28, after approval, before any build)

Chosen by the program orchestrator under the operator's delegation (not an operator statement), after the build preflight showed that deployment snapshots carry no `.git`. The operator gave no reason to mark any claim unprovable, so none is recorded. Changes:
- The Research bases row now names the build HEAD 8de97be (4c6a4fb plus the commit that added the spec, plan and known-issues files).
- R-golden: P-1.6, P-4.5 and P-9.2 read committed golden fixtures instead of git history, so they prove in the container. Step 1 generates the fixtures from git history before any implementation step. `golden-fixtures.test.mjs` pins their digests in its own source (proven in the container) and regenerates them from git wherever `.git` exists (new pin P-9.4). Codex attestation of R1 (review-run/r1-attest/codex.md) found two gaps: P-9.4 could only skip in the container, and fixtures and their provenance could be changed together. Its re-attestation (codex2.md) found four more: P-10.7's dirty case needed a git HEAD, step 1's constants were trusted unchecked and steps 2, 7 and 8 named fixture paths, the Research note misstated the commit distance, and R-exec's guard conflicted with the allowed skip. All are fixed: a scratch repository for P-10.7, a provenance test tied to this plan with the plan and the golden test protected, no fixture paths in later steps, a corrected note and one narrow R-exec exception.
- R-out prints `no-git` outside a checkout (new pin P-10.9).
- Proof setup for the build: one container check per pin, which runs its AC's test file with `--test-name-pattern '^P-x.y'` and passes only on exit 0, at least one pass and no failure; executors name every test after its pin. AC-10 and P-10.3 are `runtime.manual_checks`. In a container P-9.4 proves the digest test; its regeneration test is proven by the host lane and merge checks.

## Approval record

Approved by the operator (relayed by the program orchestrator) on 2026-11-28, over a HELD gate: plan review run r-0c9f5d40-6b3d-4801-880b-dd864be22137 reached its 3-cycle cap. The plan was amended under spec amendment A1. Must-fix findings by cycle: 21, then 13, then 10 (cycle 3 also had 7 minor findings and 2 notes).

- Attested FIXED by codex: every cycle 1 and 2 must-fix finding, and 12 of the 13 cycle-3 must-fix findings.
- Fixed and attested, but not blind-reviewed (no cycle left): F-043, F-045, F-047, F-048, F-049, F-050, F-051.
- Late findings, outside a confirmation diff, fixed and attested: F-042, F-044.
- Re-pinned after A1 removed the evidence collector, with no review of the re-pinning: F-002 (P-6.8), F-004 (P-6.7), F-035 (P-5.7).
- Not attested: F-052 to F-058 (minor, adopted and fixed in the plan).
- Open at approval, shipped as known issues: F-046, codex PARTIAL, KI-3; codex's AC-9 helper-variable note, KI-4. KI-1 and KI-2 carry over from cycle 1.
- The four refused attestations (F-004, F-042, F-046, F-048) were refused because amendment A1 changed the spec in the review baseline. F-004, F-042 and F-048 were later attested FIXED on later revisions.

Spec: `.claude/specs/s01-property-reliability.md` (APPROVED by user on 2026-11-28).

## Research bases

| Repo | Ref | Commit |
|---|---|---|
| repo | program/s01-property-reliability | 477945bff34c857f004581d249795077145ab1a1 |

477945b is 1f5788f plus the R2 fixes and KI-23 (docs only). 1f5788f is 4c6a4fb plus the spec documents and the merged result of build i-69c54f11 (steps 1 to 5, test files only; see Revision R2). Earlier: 8de97be was 4c6a4fb (origin/main) plus one commit that adds three spec documents (the spec, this plan and the known-issues file); the build HEAD is 8de97be plus plan-only revision and approval commits, so the research done at 4c6a4fb holds unchanged; every "at base" and "4c6a4fb" reference below still means 4c6a4fb. Not fetched: origin is the operator's live checkout, which the session brief says not to touch. At research time the checkout was 0 ahead and 0 behind origin/main at 4c6a4fb; the build HEAD is one plan-only commit ahead. The prior art comes from commit a5adfa5075d37644eee1b7803a50f36354457d57 (`origin/test/property-phase-a`), which is reachable in this clone.

## Context

The tracker already runs seeded operation sequences (`test/impl-seq.mjs`) against the build-run state machine and checks independent invariants (`test/impl-invariants.mjs`) after every call. What it lacks is shrinking, saved counterexamples, seeded-fault (mutant) detection, receipt-parser properties and a defined notion of a refused call's diagnostic effects. The unreviewed prior art a5adfa5 covers most of that, and per the spec (D1) it is imported file by file as starting material. Each step that imports a file owns reviewing it against the spec's ACs and filling the gaps the plan names. A file is never trusted because it was imported.

Every path below is relative to the repository root. `R` stands for `plugins/spec-workflow/review-tracker` in the prose only; every backticked path is written out in full. Checks run from the repository root.

Import rule (every step that imports): `git checkout a5adfa5075d37644eee1b7803a50f36354457d57 -- <path>` for exactly the paths in the step's `Files:` line that exist in a5adfa5. No merge, no cherry-pick, and nothing from `origin/test/property-phase-b` or `origin/feat/spec-explore`. The step's commit message names the imported paths and says they are imported prior art under review.

Rules every new test file in this plan follows (they apply to every step):
- **R-exec (executed-test rule).** Each AC test file ends with a guard test, `guard: executed-count`. It asserts that every named test the file declares ran its body: each test increments a per-file counter, and the guard compares that against the declared list. A file that registers fewer tests, or a body that returns before its assertions, fails the guard. A file that registers no test at all has no guard either. Its AC check is still refused, because every lane and merge receipt goes through check-delta's zero-test rule: zero executed tests in a Node report is refused whatever the tag (bin/check-delta.mjs:524-529). A declared `todo` counts as declared (and the one R-golden skip, below, is accounted for), and the executed count is `pass + fail + todo` (Node TAP prints a todo under `# todo`). A fixture with one todo pins this.
- **R-child (nested runs).** Every child run a test starts (`node --test`, `impl-seq.mjs`, `mutants-run.mjs`, `test-impl-seq.sh`) gets an environment with `NODE_TEST_CONTEXT` removed, since a child that inherits it prints no TAP and exits 0. `RT_TD`, `RT_TRACKER_ROOT`, `RT_ALLOW_TRACKER_ROOT` and `RT_IMPL_SEQ_DIR` are removed too, unless the test sets them itself to a copy or scratch dir it made, so an inherited override can never point a child at another checkout. Its result counts only when each expected test name (node) is a completed TAP result that ran a body: an `ok` or `not ok` line without a `# SKIP`, `# TODO` or cancelled directive, and not the synthetic file entry. For impl-seq it is a positive count of the expected sequence ids in that child's own output. Each harness that reads child results has three negative controls, each of which must be refused: an empty selection (a name pattern matching nothing, or zero sequences), the expected name registered with `test.skip`, and the expected name registered as a bodyless `test.todo`. Each fast-check property counts the cases its predicate evaluated, with one rule per run mode, applied by `pbt.mjs`: a passing full run evaluates exactly its run count; a failing run evaluates at least one case and reports a counterexample (fast-check stops early and shrinks, so the run count does not apply); a saved-path replay with shrinking off (`RT_PBT_PATH` with `RT_PBT_NO_SHRINK=1`) evaluates exactly one case. In a replay process only the property named by `RT_PBT_PROPERTY` runs; the others are not registered, so they never meet a count rule.
- **R-env (pinned environment).** `test/helpers/pbt.mjs` refuses `RT_PBT_RUNS` that is not a positive integer, and `RT_PBT_SEED` that is not an integer: it throws, naming the variable. `RT_PBT_PATH` (fast-check replay path) is accepted only together with `RT_PBT_SEED`. `RT_PBT_NO_SHRINK=1` turns shrinking off (`endOnFailure: true`) and `RT_PBT_PROPERTY=<name>` registers only that property; both are accepted only with `RT_PBT_SEED`. `RT_TRACKER_ROOT` is honoured only when `RT_ALLOW_TRACKER_ROOT=1` is also set and the root is a private tracker copy: a directory under `os.tmpdir()` holding the marker file `.rt-tracker-copy`, which the mutant runner and the replay tests write when they make a copy. Any other value, such as another git checkout inherited from a developer shell by a lane or merge check, throws, naming the variable. Every AC check command in the trace table also starts with `env -u` for `RT_TRACKER_ROOT`, `RT_ALLOW_TRACKER_ROOT`, `RT_TD`, every `RT_PBT_*` variable and `NODE_TEST_CONTEXT`, so a lane or merge check that inherits any of them from a developer shell still runs the default seeds against the checkout it is in. Only a harness inside a test sets them, for a child it starts on a copy it made. So an AC check always loads the checkout it runs in. Every property failure prints one line, `PBT-REPLAY {"property":…,"seed":…,"path":…,"counterexample":…}`.
- **R-golden (git history as committed fixtures).** No AC test reads git history at run time. What a test compares against an old commit comes from a committed golden fixture under `test/fixtures/`. Step 1, which runs before every other step, generates all three straight from git history, which no implementation can influence: `base-test-impl-seq.sh.txt` (`git show 4c6a4fb:plugins/spec-workflow/review-tracker/test/test-impl-seq.sh`), `history-fix-hunks.json` (for each history mutant of step 7, its cited fix commit and file as named there: 3a668af `server/impl.mjs`, 41257a8, and 617f005 `server/environment.mjs`, `server/impl.mjs` and `bin/check-delta.mjs`, with the added and removed lines of the cited hunk from `git show <commit> -- <file>`) and `rust-mentions-base.txt` (the whole-word `cargo`/`rustc`/`ephyra` listing of step 8's scanned paths in the 4c6a4fb tree). Step 1 also adds `test/golden-fixtures.test.mjs`, whose own source (not the fixtures) holds each fixture's generating command, commit and sha256. A third test, `P-9.4 provenance`, parses this plan's R-golden paragraph and requires the source's commands, commits and file list to equal the ones named here (3a668af, 41257a8, 617f005, 4c6a4fb and their files), so step 1 cannot point the regeneration at another commit without contradicting the approved plan, which is itself a protected path. It has three tests in all. `P-9.4 fixture digests` and `P-9.4 provenance` run everywhere, container included: each fixture's sha256 must equal the constant in the test's source. `P-9.4 regeneration` regenerates each fixture from git and requires byte equality, and fails on a missing commit object; it is skipped only when the working directory is not inside a git checkout (a linked worktree counts as a checkout). The fixtures, the golden test and this plan are protected paths that no later step names by path, so steps 2, 7 and 8 read the fixtures and cannot change them. R-exec's guard counts `P-9.4 regeneration` as accounted for when, and only when, it is skipped outside a git checkout in `golden-fixtures.test.mjs`; every other declared test must run its body. (Revision R1.)
- **R-tmp (private scratch).** No new test writes to a fixed `/tmp` path. `test/test-impl-seq.sh` takes `RT_IMPL_SEQ_DIR` (default unchanged: `/tmp/rt-impl-seq`) and resolves it to its real path (`${RT_IMPL_SEQ_DIR:A}`; the tracker records realpaths, test-impl-seq.sh:11). Every node test that runs it passes a private `mktemp -d` directory.
- **R-out (artifact directories).** `test/helpers/s01-out.mjs` (step 1) gives each artifact-producing AC test a fresh directory, `mkdtemp(<RT_S01_OUT or os.tmpdir()>/s01-<ac>-)`, never reused, and prints one TAP diagnostic line `S01-OUT <ac> <absolute dir> <git rev-parse HEAD> <clean|dirty>`, the last field from `git status --porcelain --untracked-files=no` at the time of the run. Outside a git checkout (a deployment snapshot has no `.git`) both fields are `no-git`; the AC-10 receipt never accepts a `no-git` line. Every AC test in steps 2 and 4-8 that writes logs, seeds, counterexamples, tapes or mutant results writes them there. The AC-10 manual receipt copies these directories (Receipts).

## Stakes

- Never acceptable: an existing check weakened or removed; a property that passes on a mutated tracker it claims to detect (a false kill or a vacuous property); a paid model call needed by the ordinary suite; a reported failure that doesn't reproduce from its saved seed and input; an executor editing the oracles (invariants, the receipt run model, the mutant expectations) to make its own task pass.
- Routine scale and workflow: run locally by developers and by spec-ralph wave merges through `run-all.sh`, on the order of 50 shards at once. The ordinary suite adds about a minute (mutants) plus seconds (properties, corpus).
- Acceptable to ship and fix later: slow shards, timing flakiness in the real-server backend, a mutant killed by a weaker suite than intended, gaps in generator coverage (S08).

## Steps

1. **fast-check, the pbt helper and the receipt properties.** Import fast-check 4.11.0 (vendored, test-only), `test/helpers/pbt.mjs` and the zero-test receipt property suite, then change pbt.mjs to follow R-env and R-child's count rules. Generate the three golden fixtures and add `test/golden-fixtures.test.mjs` (R-golden). Add `test/helpers/s01-out.mjs` (R-out) and `test/s01-out.test.mjs`, which asserts that two consecutive calls create different, empty directories, that each prints an `S01-OUT` line with the directory and the checkout's HEAD (`git rev-parse HEAD` when run inside a checkout, `no-git` otherwise), and that a directory is never reused. For the HEAD and `dirty` cases it builds a scratch git repository in a private temp dir (`git init`, one commit, then a tracked file changed) and runs the helper there, so the test proves both cases in a deployment snapshot too.

   Review P1-P4 against AC-6. The generator's run model produces an independent qualifying count: test bodies that actually executed on this invocation, excluding skipped, pending, todo and cached results. It covers:
   - commands: direct, `npm test`/`npx` wrappers, `sh -c`/`zsh -c` relays;
   - reporters: Node spec and TAP, plus pytest, jest/vitest, go, cargo, unittest, rspec;
   - logs: zero executed, filtered-to-nothing files, missing summary, all-skipped unittest (`OK (skipped=N)`), all-pending rspec, cached go (`(cached)`).

   The qualifying count and the case's eligibility for each property come from a pure model function of the generated run only, `modelOf(run)`. Nothing from checkResult's result (`executed_count` or any other field) feeds the count or case selection; checkResult's verdict is the only thing asserted. A control swaps in a parser stub that reports a positive count and accepts every row: P1 must fail on it. The model must not call anything from `bin/check-delta.mjs` except `checkResult`, the code under test. P1 also holds for every kind (`static_assertion`, `manual_evidence`, untagged) when the log is Node's own report. That clause is the one the `nodeZero`-off mutants and KI-53 depend on. P1 is asserted in `require_ran: true` mode over all of those cases. In the ordinary mode (no `require_ran`), P1 is asserted for every case except all-skipped, all-pending and cached. Those three, which the tracker accepts at 4c6a4fb (operator decision, plan review cycle 1: ship as a known issue), are a `test.todo` property, `P1-ordinary-skipped (known issue)`. It prints its counterexample and is listed in `.claude/specs/s01-property-reliability.known-issues.md`, which the plan review writes at approval (KI-1, KI-2); lanes only reference it. `server/` and `bin/` stay unchanged.

   Every property in the file runs through one shared runner in `pbt.mjs`, `runProperty(name, arb, predicate, {classOf})`, which applies R-env, the count rules of R-child and the class-preserving shrink of step 5 (`classPreserving`, delivered here in its first form and tested in step 5). The file calls `fc.assert` nowhere.

   A test checks P1's independence. It parses the test file's source and rejects any use of check-delta other than `checkResult`, through static imports and through the names destructured from `importRT("bin/check-delta.mjs")`. It also rejects any `fc.assert` or `fc.check` call outside `pbt.mjs`.
   Depends on: none
   Builds on: `plugins/spec-workflow/review-tracker/bin/check-delta.mjs` (checkResult :461, require_ran :466-469, nonRunReason :165, passedWithoutRunning :178, nodeFileEntries :440), `plugins/spec-workflow/review-tracker/test/helpers/node-report.mjs`, `plugins/spec-workflow/review-tracker/server/package.json` (the committed node_modules convention)
   Files: `plugins/spec-workflow/review-tracker/test/package.json`, `plugins/spec-workflow/review-tracker/test/package-lock.json`, `plugins/spec-workflow/review-tracker/test/node_modules/.package-lock.json`, `plugins/spec-workflow/review-tracker/test/node_modules/fast-check`, `plugins/spec-workflow/review-tracker/test/node_modules/pure-rand`, `plugins/spec-workflow/review-tracker/test/helpers/pbt.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/node-report.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/s01-out.mjs`, `plugins/spec-workflow/review-tracker/test/s01-out.test.mjs`, `plugins/spec-workflow/review-tracker/test/zero-test-property.test.mjs`, `plugins/spec-workflow/review-tracker/test/fixtures/base-test-impl-seq.sh.txt`, `plugins/spec-workflow/review-tracker/test/fixtures/history-fix-hunks.json`, `plugins/spec-workflow/review-tracker/test/fixtures/rust-mentions-base.txt`, `plugins/spec-workflow/review-tracker/test/golden-fixtures.test.mjs`

2. **impl-seq tapes, replay and corpus.** Import a5adfa5's `impl-seq.mjs` (tapes, `--tape`, `--corpus`, `--gen 1|2`, span and chunk shrinking, `--record-tapes`), its `impl-invariants.mjs` changes and the corpus (`seed-1199.json`, `seed-12684.json`). Review the new invariants: each must follow from the server's documented tool contract, not from impl.mjs code, and every invariant at base stays, with none removed or loosened.

   **`test/test-impl-seq.sh` is edited, not replaced** (Stakes: no existing check removed). Every `check` line of the base file stays, with its name and threshold:
   - the 400-seed in-process run;
   - the 80% complete and some-wave_cap checks;
   - every `exercised:` COVER line;
   - the base `--seeds 12684,1199` regeneration run and its check "the seeds that found a defect pass";
   - the real-server run.

   On top of those it adds, as separate checks: the corpus replay (`--corpus test/corpus/impl-seq`), a generator-2 run with its own COVER floor, and `RT_IMPL_SEQ_DIR` (R-tmp).

   Add `test/counterexample-replay.test.mjs`, which:
   - (a) copies `server/` to a private temp dir, applies one fixed source replacement there (the 1199 fault: closing a task no longer retires its unmerged branch), runs impl-seq in-process on that copy until a seed fails, and requires a counterexample file with seed, generator version and tape;
   - (b) replays that file with `--tape` in a fresh process and requires the same failure class;
   - (c) replays it on the clean server and requires a pass;
   - (c2) shows that replay depends on the saved tape, not the seed. A copy of the counterexample with its `seed` field replaced by a seed that passes on the mutant must still fail with the same class. Running that replacement seed alone with `--seeds` must pass;
   - (d) runs `--corpus` on the clean server and requires the reported entry ids to equal the corpus directory's file list exactly (`seed-1199`, `seed-12684`), each passing. A fixture corpus directory with one known-failing tape added must make `--corpus` exit non-zero naming that entry;
   - (e) for receipts, copies `bin/` and `server/` (with `server/node_modules` linked, since check-delta finds `sh-syntax` through it, bin/check-delta.mjs:265-271) with check-delta's `nodeZero` rule switched off, and writes the `.rt-tracker-copy` marker into it (R-env). It first runs the same property against an unmutated copy, which must pass (the clean-copy control). It then runs `zero-test-property.test.mjs` against it (`RT_ALLOW_TRACKER_ROOT=1 RT_TRACKER_ROOT=<copy>`), reads the `PBT-REPLAY` line, re-runs a fresh process with that `RT_PBT_SEED`, `RT_PBT_PATH` and `RT_PBT_PROPERTY`, and requires the same property and an identical counterexample. It also shows that the path matters. Both replays run with the same setting, `RT_PBT_NO_SHRINK=1` and `RT_PBT_PROPERTY` set to the failing property: the run with `RT_PBT_PATH` must still report the shrunk counterexample, and must evaluate the property exactly once, while the same seed without `RT_PBT_PATH` must report the unshrunk first failure, which must differ from it for the fixture property it uses. A replay that ignores the path cannot shrink under this setting, so it fails the check;
   - (f) runs `zsh plugins/spec-workflow/review-tracker/test/test-impl-seq.sh` with a private `RT_IMPL_SEQ_DIR` and requires 0 failed;
   - (g2) compares against the base runtime inventory: every `PASS:` check name, including each `exercised: …` COVER item from the want list, with its want string. The inventory is a committed fixture, `test/fixtures/impl-seq-base-inventory.txt`, generated once by the step's lane from a detached worktree of 4c6a4fb (`git worktree add --detach`, removed afterwards) through `RT_ONLY=impl-seq zsh plugins/spec-workflow/review-tracker/test/run-all.sh`, so the base file runs unmodified in its own tree. The fixture's first line records that command and the base SHA. The test requires the current run to report every one of those names as PASS, with the same want strings;
   - (g) reads the base file from R-golden's base-file fixture (read only) and requires every base `check` line, its name and its want string, to appear verbatim in the current file. It also requires the base impl-seq invocation lines verbatim, the `--from`/`--count` slices and `--seeds 12684,1199`, apart from the scratch-dir variable, with no `--tape` or `--corpus` on them. The new corpus and generator-2 checks carry names no base check has. It also requires the base output lines `OUT=$(cat $SEQOUT/inproc-*.txt)`, `OUT=$(cat $SEQOUT/seeds.txt)` and `OUT=$(cat $SEQOUT/real-*.txt)` verbatim (test-impl-seq.sh:43, :82, :86), and that every generator-2 and corpus driver writes to a file outside those globs (`gen2-*.txt`, `corpus.txt`). That way the generator-1 gates read generator-1 output only.
   Depends on: step 1
   Builds on: `plugins/spec-workflow/review-tracker/test/impl-seq.mjs` (rng :42-58, call wrapper :587, refused check :608, raw() :318-322 and :437-441), `plugins/spec-workflow/review-tracker/test/impl-invariants.mjs`, `plugins/spec-workflow/review-tracker/test/test-impl-seq.sh` (:11-12 T, :33, :43-51, :79-84), `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/pbt.mjs` (step 1)
   Files: `plugins/spec-workflow/review-tracker/test/impl-seq.mjs`, `plugins/spec-workflow/review-tracker/test/impl-invariants.mjs`, `plugins/spec-workflow/review-tracker/test/test-impl-seq.sh`, `plugins/spec-workflow/review-tracker/test/corpus/impl-seq/seed-1199.json`, `plugins/spec-workflow/review-tracker/test/corpus/impl-seq/seed-12684.json`, `plugins/spec-workflow/review-tracker/test/counterexample-replay.test.mjs`, `plugins/spec-workflow/review-tracker/test/fixtures/impl-seq-base-inventory.txt`

3. **Preflight-generation model.** Import a5adfa5's model-based test of the preflight generations (`server/environment.mjs` reservePassGeneration, writePassRecord, deletePassRecord) against a Map model, in one process and across two child processes. Review the model against the documented generation contract (environment.mjs :385-436 comments). The model must not import environment.mjs internals beyond the functions under test.
   Depends on: step 1
   Builds on: `plugins/spec-workflow/review-tracker/server/environment.mjs` (:385-436), `plugins/spec-workflow/review-tracker/test/preflight-generation.test.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/pbt.mjs` (step 1)
   Files: `plugins/spec-workflow/review-tracker/test/preflight-generation-model.test.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/preflight-gen-child.mjs`

4. **Mutant runner and the tuning set.** Import `mutants-run.mjs`, the 14 tuning mutants and `test-mutants.sh`, and add the `mutants` shard to `run-all.sh`.

   Change the runner so that every outcome is bound to an expectation. A mutant file carries `expect`:
   - `{outcome: "killed", by: {kind: "node-test", file, test}}`: the named test must be among the failing tests;
   - `{outcome: "killed", by: {kind: "impl-seq", mode: "inproc"|"real", gen, from, count, match}}`: a sequence must fail with a message matching `match` (a regex string);
   - `{outcome: "survived", under: <one of the two forms above, without match>, reason}`: the named suite runs on the mutant and passes.

   The runner reports one of `killed`, `survived` or `error` per mutant. Any of these is an `error`, and the runner exits non-zero on any error:
   - a failure that doesn't match the expectation;
   - a crash, or a suite that didn't start;
   - `find` not matching exactly once;
   - "not run";
   - GAP;
   - a malformed file.

   Each tracker copy is a directory under `os.tmpdir()` holding `bin/`, `server/` (with `server/node_modules` linked), `test/` (copied, with `test/node_modules` linked) and the `.rt-tracker-copy` marker (R-env). A node-test kill or survivor runs the copy's own `test/<file>`, so contract tests that import `../server/` or `../bin/` exercise the mutated code, never the checkout. A probe in the clean pass checks this: a marker written into the copy's `server/` is read back through a test's relative import.

   A new `--clean-only` mode runs every suite any selected mutant names against the clean copy and reports the count, which must be positive. An impl-seq kill also replays from the tape it wrote (fails on the mutant, passes clean). A node-test kill also replays: the named test re-run alone fails on the mutant and passes clean.

   Rewrite each imported mutant's `killed_by` into `expect` without changing which code it mutates. For `impl-rollback-ignores-generation`, `under` names `impl-seq inproc gen 1` and the reason is kept.

   Add `test/mutants-tuning.test.mjs`. It runs `node plugins/spec-workflow/review-tracker/test/mutants-run.mjs --set tuning` and `--clean-only`, and asserts per mutant that the reported outcome equals the file's `expect.outcome`. It fails on any `error` line, and when the reported count differs from the number of `set: tuning` files.
   Depends on: step 1, step 2, step 3
   Builds on: `plugins/spec-workflow/review-tracker/test/run-all.sh` (SHARDS list), `plugins/spec-workflow/review-tracker/test/impl-seq.mjs` (step 2), `plugins/spec-workflow/review-tracker/test/zero-test-property.test.mjs` (step 1), `plugins/spec-workflow/review-tracker/test/preflight-generation-model.test.mjs` (step 3)
   Files: `plugins/spec-workflow/review-tracker/test/mutants-run.mjs`, `plugins/spec-workflow/review-tracker/test/test-mutants.sh`, `plugins/spec-workflow/review-tracker/test/run-all.sh`, `plugins/spec-workflow/review-tracker/test/mutants/check-delta-node-zero-off.json`, `plugins/spec-workflow/review-tracker/test/mutants/check-delta-test-kind-count-off.json`, `plugins/spec-workflow/review-tracker/test/mutants/env-delete-ignores-generation.json`, `plugins/spec-workflow/review-tracker/test/mutants/env-reserve-keeps-record.json`, `plugins/spec-workflow/review-tracker/test/mutants/env-write-ignores-token.json`, `plugins/spec-workflow/review-tracker/test/mutants/impl-attempt-id-kept.json`, `plugins/spec-workflow/review-tracker/test/mutants/impl-mergeable-held-branch.json`, `plugins/spec-workflow/review-tracker/test/mutants/impl-no-pause-off.json`, `plugins/spec-workflow/review-tracker/test/mutants/impl-record-retired-lane.json`, `plugins/spec-workflow/review-tracker/test/mutants/impl-resolve-keeps-branch.json`, `plugins/spec-workflow/review-tracker/test/mutants/impl-rollback-ignores-generation.json`, `plugins/spec-workflow/review-tracker/test/mutants/impl-route-no-path-clash.json`, `plugins/spec-workflow/review-tracker/test/mutants/impl-unowned-finding-dropped.json`, `plugins/spec-workflow/review-tracker/test/mutants/impl-unpause-touches-state.json`, `plugins/spec-workflow/review-tracker/test/mutants-tuning.test.mjs`

5. **Shrinking preserves the failure predicate.** Make the shrinker's predicate explicit and testable, for both kinds of counterexample.

   **impl-seq.** Next to each counterexample, impl-seq writes the original (unshrunk) tape and its failure class, plus the shrunk tape and its class. The failure class is the normalized message (numbers and ids removed) plus the invariant or check name. The shrinker accepts a candidate only when the candidate's class equals the original's, and the predicate function is exported, or reachable through `--self-test`.

   **Receipts.** `test/helpers/pbt.mjs` gets `classPreserving(property, classOf)`. It records the class of the first failure, then treats any later candidate whose class differs as a pass, so fast-check's shrinker cannot move to a different class. The class comes from the run model, never from check-delta.

   Add `test/shrink-predicate.test.mjs`. On a mutated server copy with two fixed faults (the 1199 fault and the 12684 fault) it:
   - (a) runs impl-seq with shrinking and requires the shrunk class to equal the unshrunk class, and the shrunk tape to be no longer than the original;
   - (b) replays both tapes and requires both to fail with that class;
   - (c) feeds the impl-seq shrinker a stub with two smaller candidates, one with the original class and one with a different class. The shrinker must accept the first and reject the second, the result must be strictly shorter than the original, and the accepted reduction must replay with the original class.

   For receipts it:
   - (d) runs the ordinary receipt entry point, `zero-test-property.test.mjs` with `RT_PBT_SEED` set to a fixed seed recorded in the test and `RT_PBT_PROPERTY` set to P1, on the `nodeZero`-off copy (`bin/` plus `server/` with its node_modules, as in step 2(e)), and records the first and the shrunk counterexample from its `PBT-REPLAY` output with their model classes and sizes (files plus tests). The shrink therefore goes through the same `runProperty` path the ordinary suite uses;
   - (e) requires equal classes and shrunk size no larger than the first;
   - (f) uses a stub property with a smaller same-class input and a smaller different-class input, the different-class one offered first. The stub records every candidate it evaluates. `classPreserving` must evaluate and reject the different-class candidate, then end on a counterexample strictly smaller than the first that keeps the first class, and re-running that counterexample must fail with the first class. The impl-seq stub in (c) likewise offers the different-class candidate first and records that it was evaluated and rejected.
   Depends on: step 2, step 1
   Builds on: `plugins/spec-workflow/review-tracker/test/impl-seq.mjs` (step 2), `plugins/spec-workflow/review-tracker/test/zero-test-property.test.mjs` (step 1), `plugins/spec-workflow/review-tracker/test/helpers/pbt.mjs` (step 1)
   Files: `plugins/spec-workflow/review-tracker/test/impl-seq.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/pbt.mjs`, `plugins/spec-workflow/review-tracker/test/shrink-predicate.test.mjs`

6. **Refused calls: authoritative state and the diagnostic allowlist.** Create `test/diagnostic-fields.mjs`. It exports `DIAGNOSTIC_FIELDS`, the top-level tracker fields a refused call may change, each with the source line that writes it:
   - `events` (server/review-tracker.mjs:494-505, pushEvent);
   - `revision` (:463, saveRunLocked);
   - `ready_log`, `ready_ctx` and `ready_log_dropped` (server/ready-time.mjs recordEvent, called from pushEvent for implement runs; `ready_log_dropped` is incremented when the log is trimmed, :776-779).

   Authoritative state is the tracker JSON minus those fields. Both impl-seq backends' `raw()` use this constant, replacing their inline deletes.

   The module's comment classifies the `route_wave` proposal save (server/impl.mjs:3920) with its lines:
   - every `route_wave` refusal before that save throws before it;
   - after it, the call can still be refused by a later Git lookup or the second save (:3965, :3923-4013), a post-save refusal window. Proposals saved there are authoritative, not diagnostic.

   The window is known issue KI-1 (see the known-issues file) and gets no new mechanism. Document the allowlist in `docs/development.md`, one line per field with its source line.

   Add two mutants under `test/mutants/` with `set: tuning`:
   - `refusal-writes-authoritative`: a refused `close_impl_run outcome=complete` persists a changed task or wave field before throwing. Its `expect` is killed by impl-seq, matching `refused .* changed the state`.
   - `refusal-writes-diagnostic-only`: the same refusal pushes an event and saves before throwing, changing only allowlisted fields. Its `expect` is survived under impl-seq, with reason "allowlisted diagnostic effect".

   Add `test/refused-state.test.mjs`. It asserts:
   - every field carries a source citation, and `docs/development.md` lists every field in `DIAGNOSTIC_FIELDS`;
   - both backends' `raw()` remove exactly `DIAGNOSTIC_FIELDS`;
   - a refused call leaves authoritative state byte-equal in a short in-process sequence and in a real-server call;
   - both mutants run through `mutants-run.mjs --only` in `inproc` mode and again in `real` mode. The authoritative one is killed in both. The diagnostic-only one survives in both. On the real backend the test reads the tracker before and after the refused call and requires that `events` and `revision` changed, that `ready_log` or `ready_ctx` changed (the ready-time path ran), and that no field outside `DIAGNOSTIC_FIELDS` changed (two-sided: the survival is not vacuous).
   Depends on: step 2, step 4, step 5
   Builds on: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (:449-463, :494-505), `plugins/spec-workflow/review-tracker/server/ready-time.mjs` (recordEvent), `plugins/spec-workflow/review-tracker/server/impl.mjs` (:3920, :3965, :3923-4013), `plugins/spec-workflow/review-tracker/test/impl-seq.mjs` (step 5), `plugins/spec-workflow/review-tracker/test/mutants-run.mjs` (step 4), `docs/development.md`
   Files: `plugins/spec-workflow/review-tracker/test/diagnostic-fields.mjs`, `plugins/spec-workflow/review-tracker/test/impl-seq.mjs`, `plugins/spec-workflow/review-tracker/test/mutants/refusal-writes-authoritative.json`, `plugins/spec-workflow/review-tracker/test/mutants/refusal-writes-diagnostic-only.json`, `plugins/spec-workflow/review-tracker/test/refused-state.test.mjs`, `docs/development.md`

7. **History mutants.** Add a `history` set: one mutant per fixed defect, each the reverse of its fix, with a `fix: {commit, ref, defect}` field and an `expect` as in step 4. `mutants-run.mjs` accepts `--set history`, and `test-mutants.sh` runs tuning and then history. There are no GAPs: every history mutant must be killed. One that no suite kills is a failing test and stops the step: report it and ask for a spec amendment, never declare it. The required set:
   - `history-1199-closed-branch-merged`: reverts the branch retirement of 3a668af in closeTask (server/impl.mjs). Killed by impl-seq inproc, and corpus `seed-1199.json` fails on it.
   - `history-12684-gate-close-unverified`: reverts 41257a8's "a gate close that leaves acceptance checks no merge has run is a change". Killed by impl-seq inproc, and corpus `seed-12684.json` fails on it.
   - `history-ki22-pass-record-generation`: reverts 617f005's generation check in writePassRecord (server/environment.mjs:421-428). Killed by the existing contract test `plugins/spec-workflow/review-tracker/test/preflight-generation.test.mjs`, which exercises build authorization after a superseded preflight. The test is named in `expect.by.test`.
   - `history-ki42-container-failure-refused`: reverts 617f005's container-failure branch (server/impl.mjs:4657). Killed by the existing contract test `plugins/spec-workflow/review-tracker/test/container-failed-iteration.test.mjs`, test named.
   - `history-ki53-node-zero-any-tag`: reverts 617f005's `nodeZero` rule (bin/check-delta.mjs:527) so a `static_assertion` Node TAP log with zero executed tests passes. Killed by zero-test-property, test named.

   A history mutant may share its `find` with a tuning one. It still exists, because its `fix` citation is the evidence of history.

   Add `test/mutants-history.test.mjs`, which runs `--set history` and asserts:
   - every history mutant is `killed`, never `error` or `survived`;
   - each kill replays (impl-seq from its tape, node-test by its test name);
   - every mutant names a fix commit that has an entry in R-golden's fix-hunks fixture (read only), and the mutant is the inverse of that entry's hunk: its `find` text appears there as added lines and its `replace` text as removed lines, ignoring whitespace;
   - each kill fails on the defect-specific assertion, by kind: for a `node-test` kill the failing test is `expect.by.test` and its failure message matches `expect.by.match`; for an `impl-seq` kill a sequence in `expect.by.mode` and `expect.by.gen` fails with a message matching `expect.by.match`, and the corpus tape the step names fails with the same failure class (it matches `expect.by.match`; the literal message carries seed-specific numbers and ids). Every history mutant carries a `match`;
   - the five ids above are present.
   Depends on: step 4, step 3, step 2
   Builds on: `plugins/spec-workflow/review-tracker/test/mutants-run.mjs` (step 4), `plugins/spec-workflow/review-tracker/server/impl.mjs` (:4536-4550), `plugins/spec-workflow/review-tracker/server/environment.mjs` (:421-436), `plugins/spec-workflow/review-tracker/bin/check-delta.mjs` (:524-529), `plugins/spec-workflow/review-tracker/test/preflight-generation.test.mjs`, `plugins/spec-workflow/review-tracker/test/container-failed-iteration.test.mjs`
   Files: `plugins/spec-workflow/review-tracker/test/mutants-run.mjs`, `plugins/spec-workflow/review-tracker/test/test-mutants.sh`, `plugins/spec-workflow/review-tracker/test/mutants/history-1199-closed-branch-merged.json`, `plugins/spec-workflow/review-tracker/test/mutants/history-12684-gate-close-unverified.json`, `plugins/spec-workflow/review-tracker/test/mutants/history-ki22-pass-record-generation.json`, `plugins/spec-workflow/review-tracker/test/mutants/history-ki42-container-failure-refused.json`, `plugins/spec-workflow/review-tracker/test/mutants/history-ki53-node-zero-any-tag.json`, `plugins/spec-workflow/review-tracker/test/mutants-history.test.mjs`

8. **The ordinary suite under restriction, no Rust, artifacts, docs.** This is the integrated scenario.

   Add `test/ordinary-suite.sh <out-dir>`. It runs the spec's ordinary suite in an allowlisted environment, started with `env -i`:
   - `HOME` is a private temp dir;
   - `PATH` and `SEQ_PATHENV` are both a private bin dir of symlinks to `node`, `git`, `zsh`, `jq` and `perl`, plus `/usr/bin:/bin`. impl-seq gives its tracker `SEQ_PATHENV` as path_env (test/impl-seq.mjs:40), so descendants get the same restriction;
   - `TMPDIR`, `LANG`, `REVIEW_TRACKER_JEV_FAKE=1` and `RT_ORDINARY_DRIVER=1` are set;
   - nothing else is passed: no `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `TYPESAFE_API_KEY` or other key, no `CODEX_*`, `CLAUDE_*`, `MUSE_*`, `GROK_*` or `*_COMPANION_MODEL`, no `RT_TD`, `RT_TRACKER_ROOT`, `RT_ALLOW_TRACKER_ROOT` or `RT_PBT_*`, and no `SEQ_INPROC` or `SEQ_REAL`.

   The driver's run inventory, stated once here and asserted by `clean-controls.test.mjs` and P-5.1, is exactly:
   - `run-all.sh` with `RT_ONLY` for each of `impl-seq`, `mutants`, `reliability`, `orchestration`, `state-dir` and `experiment`, from the repository root;
   - `run-all.sh` with `RT_ONLY=node-tests` twice: from the repository root, and from `plugins/spec-workflow/review-tracker/test` (the launcher inherits its caller's cwd, and the D7 failures depend on it);
   - `node --test plugins/spec-workflow/review-tracker/test/*.test.mjs` from the repository root;
   - every property suite at `RT_PBT_SEED=101` and at `RT_PBT_SEED=202`;
   - impl-seq in-process seeds 5001-5040 under gen 1 and under gen 2.

   Each run gets `RT_LOGS` under `<out-dir>` and an explicit cwd. The driver also asserts `claude`, `codex`, `muse`, `grok`, `cargo` and `rustc` do not resolve, both in the driver and in a probe child started through the same path as the tracker's children. The probe also prints its environment's key names, and the driver requires none of the excluded names among them.

   For node-tests, `test/node-tests.sh` gets one addition: when `RT_NODE_TAP` is set it also writes its full, unfiltered TAP there (filtered output and exit code unchanged). The driver sets it for both node-tests runs and reads failure identities from those files only.

   The driver writes `<out-dir>/summary.json`: each run's command, cwd, exit code, pass, fail and skip counts, failing test names and, for impl-seq, the observed sequence count. The impl-seq shard must report at least 400 in-process sequences. Each extra property seed and each generator run must appear with a positive case or sequence count.

   The D7 failure identities (file and test name) are a committed fixture, `test/fixtures/d7-base-failures.json`, generated once by this step's lane from a detached worktree of 4c6a4fb by `node --test --test-reporter=tap` over the base `test/*.test.mjs` from each of the two cwds, with the command and base SHA recorded in the file. From the tracker test directory the base has 5 failures across 4 files; from the repository root the measured base set is empty. Each current node-tests run must fail with exactly the fixture's set for its cwd. Every other run must report 0 failed and at least 1 passed. `clean-controls.test.mjs` is heavy: it runs only with `RT_S01_HEAVY=1`, which its AC check commands set and the driver never does. Everywhere else it registers one skipped test, which keeps the ordinary suite from rerunning itself; the driver counts that skip, and `P-9.4 regeneration` when the run is outside a git checkout (a deployment snapshot), as the only allowed skips.

   Add `test/clean-controls.test.mjs`, which runs the driver and asserts `summary.json`: the run inventory equals the list above, each node-tests run's failure set equals the fixture's set for its cwd, every other run is 0 failed, and no companion CLI or Rust tool resolved.

   **Artifacts (feeds the AC-10 manual receipt).** Every heavy or artifact-producing AC test (the driver, `counterexample-replay`, `shrink-predicate`, `mutants-tuning`, `mutants-history`, `refused-state`) writes its artifacts to its R-out directory and prints its `S01-OUT` line. The directory holds the run's logs, seeds, counterexample files, original and shrunk tapes, mutant-result JSON and, for the driver, `summary.json`, the per-seed and per-generator receipts, the shard logs and both node-tests TAP files. Each test also writes `bundle.json` there, listing every file it must hold, derived from its own run (for the driver, one entry per run in the inventory above), and asserts before it passes that every listed file exists and is non-empty. `clean-controls.test.mjs` checks the driver's `bundle.json` against the run inventory, so a missing per-seed receipt or shard log fails the AC-5/8 check, and a fixture bundle with one file removed must be rejected. Because the merge-check log of each invocation (bin/wave-merge.mjs:295-308) keeps those lines, the log of the accepted final merge check names exactly the bundle that backed it.

   Add `test/no-rust-dependency.test.mjs` (spec A1: an absence check relative to base). It asserts:
   - every package in `test/package-lock.json` `packages` is present under `test/node_modules` with the locked version;
   - `node -e "import('fast-check')"` run from `R/test` with `NODE_PATH` unset resolves to a path inside `R/test/node_modules`;
   - neither package.json declares `cargo`, `rust`, `napi`, `neon` or `ephyra` names;
   - no new invocation of `cargo`, `rustc` or `ephyra`. The scanned files are every `.sh`, `.zsh`, `.mjs` and `.js` file, and every file with a shebang or the executable bit, under `R/test`, `R/bin`, `R/server` and `plugins/spec-workflow/skills/*/scripts`, outside `node_modules` and `R/companions`. The test lists every line in them that mentions one of the three words (a whole-word scan of the files on disk, not `git grep`), and requires each to appear, by file and line text, in the 4c6a4fb listing held in R-golden's mention-listing fixture (read only). The current listing is read from the files themselves, not from git. In `*.test.mjs` files and `test/helpers/*.mjs`, where the words appear as parser fixture data (the cargo reporter cases of step 1, for example), a mention counts only when it is the command of a `spawn`/`spawnSync`/`execFile`/`execFileSync`/`exec`/`execSync` call (a string-literal first argument, or the start of an `sh -c`/`zsh -c` string); there, any such command naming one of the three words fails. Elsewhere every mention is compared against the base listing fixture. The base listing holds check-delta's optional `rustc --version` metadata probe (bin/check-delta.mjs:232-245) and log fixture strings such as `test/reliability.mjs:104`; a new mention anywhere fails, and a negative fixture adding one must fail. The two new files that must name the tools to check their absence, `test/no-rust-dependency.test.mjs` and `test/ordinary-suite.sh`, are compared differently: each of their mentions must sit in a single declared list (`ABSENT_TOOLS` in the test, `absent_tools` in the driver) used only for `command -v` or `which` lookups that must fail, and any other mention in them fails;
   - every `spawn`/`spawnSync`/`execFile`/`execFileSync`/`exec`/`execSync` call site whose command is not a string literal is in a frozen list, each with its file, the source text of its command expression and a note of what it runs, taken from a base reading (for example `server/env-preflight.mjs` runs approved recipe tools, `bin/check-delta.mjs:244` runs the metadata probe list). A new site or a changed expression fails until the list is updated, and a negative fixture with one expression changed must fail.

   The golden fixtures and their test come from step 1 (R-golden); this step reads the mention-listing fixture and does not change it.

   That the suite needs no Rust toolchain at run time is shown by the driver: `cargo` and `rustc` do not resolve in its environment, and the ordinary suite still passes (AC-8's run).

   Document in `docs/development.md` and the review-tracker README:
   - the property suites and R-env (`RT_PBT_SEED`, `RT_PBT_RUNS`, `RT_PBT_PATH`, `RT_PBT_NO_SHRINK`, `RT_PBT_PROPERTY`, `RT_TRACKER_ROOT` with `RT_ALLOW_TRACKER_ROOT` and the copy marker);
   - tapes and the corpus;
   - the mutant file format with `set` (tuning, history; held-out is reserved for S08), `expect` and `fix`;
   - `--clean-only`;
   - the ordinary-suite driver and the `S01-OUT` artifact directories;
   - the 5 pre-existing run-all node-tests failures (D7).
   Depends on: steps 1-7
   Builds on: `plugins/spec-workflow/review-tracker/test/run-all.sh` (step 4), `plugins/spec-workflow/review-tracker/test/node-tests.sh`, `plugins/spec-workflow/review-tracker/bin/wave-merge.mjs` (:295-308, per-invocation merge-check logs), `plugins/spec-workflow/review-tracker/bin/check-delta.mjs` (:232-245), `docs/development.md` (step 6), `plugins/spec-workflow/review-tracker/README.md`, `plugins/spec-workflow/review-tracker/test/mutants-run.mjs` (step 7)
   Files: `plugins/spec-workflow/review-tracker/test/ordinary-suite.sh`, `plugins/spec-workflow/review-tracker/test/node-tests.sh`, `plugins/spec-workflow/review-tracker/test/clean-controls.test.mjs`, `plugins/spec-workflow/review-tracker/test/no-rust-dependency.test.mjs`, `plugins/spec-workflow/review-tracker/test/fixtures/d7-base-failures.json`, `docs/development.md`, `plugins/spec-workflow/review-tracker/README.md`

## Critical files

- `plugins/spec-workflow/review-tracker/test/impl-seq.mjs` (steps 2, 5, 6, in that order through Depends on)
- `plugins/spec-workflow/review-tracker/test/helpers/pbt.mjs` (steps 1, 5)
- `plugins/spec-workflow/review-tracker/test/helpers/s01-out.mjs` (step 1; used by steps 2, 4-8)
- `plugins/spec-workflow/review-tracker/test/mutants-run.mjs` (steps 4, 7)
- `plugins/spec-workflow/review-tracker/test/run-all.sh` (step 4 only; likely overlap with S02)
- `docs/development.md` (steps 6, 8; likely overlap with S02)

## Reused utilities

- The `rng` in impl-seq (mulberry32) is the tape's source.
- `test/helpers/node-report.mjs` builds real Node reporter logs for calibration.
- The tracker's own `server/node_modules` convention is the model for `test/node_modules`.
- `check-delta.mjs` `checkResult` is the code under test for receipts.
- The existing contract tests `preflight-generation.test.mjs` and `container-failed-iteration.test.mjs` are the kill suites for KI-22 and KI-42.
- `run-all.sh` with `RT_ONLY` and `RT_LOGS` runs the shards in the ordinary-suite driver.

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 2 | `env -u RT_TRACKER_ROOT -u RT_ALLOW_TRACKER_ROOT -u RT_TD -u RT_PBT_SEED -u RT_PBT_RUNS -u RT_PBT_PATH -u RT_PBT_PROPERTY -u RT_PBT_NO_SHRINK -u NODE_TEST_CONTEXT node --test plugins/spec-workflow/review-tracker/test/counterexample-replay.test.mjs` [behavioral_test] [new] |
| AC-2 | 5 | `env -u RT_TRACKER_ROOT -u RT_ALLOW_TRACKER_ROOT -u RT_TD -u RT_PBT_SEED -u RT_PBT_RUNS -u RT_PBT_PATH -u RT_PBT_PROPERTY -u RT_PBT_NO_SHRINK -u NODE_TEST_CONTEXT node --test plugins/spec-workflow/review-tracker/test/shrink-predicate.test.mjs` [behavioral_test] [new] |
| AC-3 | 4 | `env -u RT_TRACKER_ROOT -u RT_ALLOW_TRACKER_ROOT -u RT_TD -u RT_PBT_SEED -u RT_PBT_RUNS -u RT_PBT_PATH -u RT_PBT_PROPERTY -u RT_PBT_NO_SHRINK -u NODE_TEST_CONTEXT node --test plugins/spec-workflow/review-tracker/test/mutants-tuning.test.mjs` [behavioral_test] [new] |
| AC-4 | 7 | `env -u RT_TRACKER_ROOT -u RT_ALLOW_TRACKER_ROOT -u RT_TD -u RT_PBT_SEED -u RT_PBT_RUNS -u RT_PBT_PATH -u RT_PBT_PROPERTY -u RT_PBT_NO_SHRINK -u NODE_TEST_CONTEXT node --test plugins/spec-workflow/review-tracker/test/mutants-history.test.mjs` [behavioral_test] [new] |
| AC-5 | 8 | `env -u RT_TRACKER_ROOT -u RT_ALLOW_TRACKER_ROOT -u RT_TD -u RT_PBT_SEED -u RT_PBT_RUNS -u RT_PBT_PATH -u RT_PBT_PROPERTY -u RT_PBT_NO_SHRINK -u NODE_TEST_CONTEXT RT_S01_HEAVY=1 node --test plugins/spec-workflow/review-tracker/test/clean-controls.test.mjs` [behavioral_test] [new] |
| AC-6 | 1 | `env -u RT_TRACKER_ROOT -u RT_ALLOW_TRACKER_ROOT -u RT_TD -u RT_PBT_SEED -u RT_PBT_RUNS -u RT_PBT_PATH -u RT_PBT_PROPERTY -u RT_PBT_NO_SHRINK -u NODE_TEST_CONTEXT node --test plugins/spec-workflow/review-tracker/test/zero-test-property.test.mjs` [behavioral_test] [new] |
| AC-7 | 6 | `env -u RT_TRACKER_ROOT -u RT_ALLOW_TRACKER_ROOT -u RT_TD -u RT_PBT_SEED -u RT_PBT_RUNS -u RT_PBT_PATH -u RT_PBT_PROPERTY -u RT_PBT_NO_SHRINK -u NODE_TEST_CONTEXT node --test plugins/spec-workflow/review-tracker/test/refused-state.test.mjs` [behavioral_test] [new] |
| AC-8 | 8 | `env -u RT_TRACKER_ROOT -u RT_ALLOW_TRACKER_ROOT -u RT_TD -u RT_PBT_SEED -u RT_PBT_RUNS -u RT_PBT_PATH -u RT_PBT_PROPERTY -u RT_PBT_NO_SHRINK -u NODE_TEST_CONTEXT RT_S01_HEAVY=1 node --test plugins/spec-workflow/review-tracker/test/clean-controls.test.mjs` [behavioral_test] [new] |
| AC-9 | 8 | `env -u RT_TRACKER_ROOT -u RT_ALLOW_TRACKER_ROOT -u RT_TD -u RT_PBT_SEED -u RT_PBT_RUNS -u RT_PBT_PATH -u RT_PBT_PROPERTY -u RT_PBT_NO_SHRINK -u NODE_TEST_CONTEXT node --test plugins/spec-workflow/review-tracker/test/no-rust-dependency.test.mjs plugins/spec-workflow/review-tracker/test/golden-fixtures.test.mjs` [behavioral_test] [new] |
| AC-10 | 1 | `env -u RT_TRACKER_ROOT -u RT_ALLOW_TRACKER_ROOT -u RT_TD -u RT_PBT_SEED -u RT_PBT_RUNS -u RT_PBT_PATH -u RT_PBT_PROPERTY -u RT_PBT_NO_SHRINK -u NODE_TEST_CONTEXT node --test plugins/spec-workflow/review-tracker/test/s01-out.test.mjs` [behavioral_test] [new] (the lane-side half: every run names a fresh artifact directory in its output. The copy to the program evidence directory is a manual receipt, spec A1, under Receipts, declared as `runtime.manual_checks`) |

## Pins

- P-1.1 a counterexample file written for a failing in-process sequence holds `seed`, `gen` and a non-empty `tape`
- P-1.2 `impl-seq.mjs --tape <that file>`, in a fresh process against the same mutated server, exits non-zero with the same failure class
- P-1.3 the same tape against the clean server exits 0
- P-1.4 `--corpus test/corpus/impl-seq` against the clean server reports exactly the entry ids of the corpus directory, each passing, and a fixture corpus with one failing tape exits non-zero naming it
- P-1.7 a counterexample whose `seed` is replaced by a passing seed still fails from its tape with the same class. With `RT_PBT_NO_SHRINK=1` and `RT_PBT_PROPERTY` set in both runs, the receipt replay with `RT_PBT_PATH` reports the shrunk counterexample after exactly one property evaluation, and the path-free replay reports a different, unshrunk one
- P-1.8 every base `PASS:` check name of test-impl-seq.sh at 4c6a4fb, each COVER item included, passes in the current run with the same want string
- P-1.9 a child started with an inherited `RT_TD` or `RT_TRACKER_ROOT` pointing at another checkout still runs against the test's own checkout or copy, and a child run that inherits `NODE_TEST_CONTEXT`, selects zero tests or sequences, or reports the expected name only as a skipped test or a bodyless todo is refused by the harness (R-child negative controls)
- P-1.5 a receipt property failing on the `nodeZero`-off copy prints a `PBT-REPLAY` line, and a fresh process run with its `RT_PBT_SEED` and `RT_PBT_PATH` reports the same property and an identical counterexample
- P-1.6 `test-impl-seq.sh`, run with a private `RT_IMPL_SEQ_DIR`, reports 0 failed, and every `check` line (name and want string) and every impl-seq invocation line and `OUT=` line of the base file at 4c6a4fb, read from the golden fixture, is present verbatim, apart from the scratch-dir variable. Generator-2 and corpus output goes to files outside the base globs. The `--seeds 12684,1199` regeneration takes no `--tape` or `--corpus`, and the new checks use names no base check has
- P-2.1 the shrunk impl-seq failure class equals the unshrunk class for both fixed faults (1199, 12684)
- P-2.2 the shrunk tape has no more draws than the original
- P-2.3 the shrunk and original tapes both fail on replay with that class
- P-2.4 the impl-seq shrinker rejects a candidate whose class differs from the original (stub predicate)
- P-2.5 for a receipt P1 failure raised through the ordinary `zero-test-property.test.mjs` entry point, the shrunk counterexample's model class equals the first counterexample's class, and its size is no larger
- P-2.7 given a smaller different-class candidate (offered first) and a smaller same-class candidate, each shrinker evaluates and rejects the different-class one, accepts the same-class one, and returns a strictly smaller counterexample that replays with the original class
- P-2.6 with a stub model whose class changes for smaller inputs, `classPreserving` keeps the first class
- P-3.1 every `set: tuning` mutant file is reported, and the reported count equals the file count
- P-3.2 every tuning mutant's reported outcome equals its `expect.outcome`, and every kill names the expected test or matches the expected message
- P-3.3 every impl-seq kill replays from its tape and every node-test kill replays by its test name: each fails on the mutant and passes clean
- P-3.4 `impl-rollback-ignores-generation` is reported `survived` after its `under` suite ran and passed on the mutant, never "not run" or GAP
- P-3.5 a mutant whose `find` matches zero or two times, a malformed mutant file, and a failure that matches no expectation are each reported `error`, and the runner exits non-zero (fixture mutants in a temp dir)
- P-3.7 a node-test kill runs the copy's own `test/` tree: the clean-pass probe reads back a marker written into the copy's `server/` through a test's relative import
- P-3.6 `--clean-only` runs every suite the selected mutants name on the clean copy and reports a positive count with 0 failed
- P-4.1 the history set contains the five ids of step 7
- P-4.2 each history mutant is reported `killed`, never `survived`, `error` or GAP, and each kill replays (tape or test name)
- P-4.3 `seed-1199.json` fails on `history-1199-closed-branch-merged` and `seed-12684.json` fails on `history-12684-gate-close-unverified`
- P-4.4 `history-ki22-pass-record-generation` is killed by a named test in `preflight-generation.test.mjs`, and `history-ki42-container-failure-refused` by a named test in `container-failed-iteration.test.mjs`
- P-4.5 each history mutant's `fix.commit` has an entry in R-golden's fix-hunks fixture, its find/replace is the inverse of that entry's hunk, and its kill fails on the defect-specific assertion for its kind: a `node-test` kill fails `expect.by.test` with a message matching `expect.by.match`, and an `impl-seq` kill fails a sequence in `expect.by.mode`/`expect.by.gen` with a message matching `expect.by.match`
- P-5.1 the ordinary-suite driver's `summary.json` lists exactly the run inventory of step 8 (six shards from the root, node-tests from both cwds, the root `node --test` run, every property suite at seeds 101 and 202, impl-seq seeds 5001-5040 under gen 1 and gen 2), each with its cwd and at least 1 passed
- P-5.2 each node-tests run's failures equal the committed base fixture's set for its cwd (the 5 D7 tests from the tracker test directory, none from the root), and every other run reports 0 failed
- P-5.4 the driver runs in an `env -i` allowlisted environment with a private HOME and `SEQ_PATHENV` equal to its private PATH. A probe child reports no excluded variable name and no resolvable model CLI, the impl-seq shard reports at least 400 sequences, and every extra seed and generator run appears with a positive count
- P-5.5 the current failure identities come from each node-tests invocation's own full TAP (`RT_NODE_TAP`), and the base fixture records the command and base SHA it was generated with
- P-5.6 `clean-controls.test.mjs` registers one skipped test without `RT_S01_HEAVY=1`, and runs in full with it
- P-5.8 the driver's `bundle.json` lists one receipt and one log per run in the step 8 inventory plus `summary.json` and both node-tests TAP files, every listed file exists and is non-empty, and a fixture bundle missing one file makes `clean-controls.test.mjs` fail
- P-9.4 each golden fixture's sha256 equals the constant in `golden-fixtures.test.mjs`'s own source, wherever it runs; inside a git checkout the fixtures regenerate byte-equal from the commands and commits held in that source and a missing commit fails; a fixture changed by one byte fails the digest test; outside a git checkout only the regeneration test is skipped
- P-9.3 a `*.test.mjs` fixture string containing `cargo test` is not a mention, while a test that spawns `cargo` fails AC-9
- P-5.7 every artifact-producing AC test prints an `S01-OUT` line naming a fresh directory that holds its artifacts (for the driver: `summary.json`, per-seed and per-generator receipts, shard logs, both node-tests TAP files), and two consecutive runs name different directories
- P-5.3 the property suites at seeds 101 and 202, and impl-seq seeds 5001-5040 under gen 1 and gen 2, report 0 failed
- P-6.1 P1 under `require_ran: true`: for every generated run with qualifying count 0 and kind `behavioral_test` or `regression_check`, `checkResult` does not pass the row (zero executed, filtered, missing summary, all-skipped, all-pending, cached)
- P-6.2 P1 in the ordinary mode: the same holds for every generated case except all-skipped, all-pending and cached, which are the known-issue todo property and print their counterexample
- P-6.3 P2: wrapping or relaying the generating command leaves the verdict unchanged
- P-6.4 P3: a generated Node run with at least one executed passing test and no failure is accepted
- P-6.5 P4: a log with no runner summary and no non-run phrase is never accepted for a test kind
- P-6.9 P1 also holds for every kind (`static_assertion`, `manual_evidence`, untagged) when the log is Node's own report
- P-6.10 counts and case eligibility come only from `modelOf(run)`, and a parser stub that reports a positive count and accepts every row makes P1 fail
- P-6.6 the test file uses nothing from `bin/check-delta.mjs` but `checkResult`, through static imports or the names destructured from `importRT`
- P-6.7 `RT_PBT_RUNS=0`, `RT_PBT_RUNS=-1`, `RT_PBT_RUNS=abc` and `RT_PBT_SEED=x` each make the suite throw, naming the variable. `RT_TRACKER_ROOT` without `RT_ALLOW_TRACKER_ROOT=1` throws, and with it throws unless the root is under `os.tmpdir()` and holds `.rt-tracker-copy` (a fixture pointing at another git checkout is refused)
- P-6.8 a passing full run evaluates exactly its run count, a failing run evaluates at least one case and reports a counterexample, and a saved-path replay with shrinking off evaluates exactly one case; with `RT_PBT_PROPERTY` set only that property is registered; and the `guard: executed-count` test passes only when every declared test ran
- P-6.11 every property in `zero-test-property.test.mjs` runs through `runProperty`, and no `fc.assert` or `fc.check` call exists outside `pbt.mjs`
- P-7.1 `DIAGNOSTIC_FIELDS` is exactly `events`, `revision`, `ready_log`, `ready_ctx` and `ready_log_dropped`, each with a source citation, and `docs/development.md` lists each one
- P-7.2 both backends' `raw()` remove exactly `DIAGNOSTIC_FIELDS` and nothing else
- P-7.3 a refused call leaves authoritative state byte-equal in the in-process backend and in the real-server backend
- P-7.4 `refusal-writes-authoritative` is killed in inproc and in real mode
- P-7.5 `refusal-writes-diagnostic-only` survives in inproc and in real mode, and on the real backend the refused call changed `events`, `revision` and at least one of `ready_log` or `ready_ctx`, and no field outside `DIAGNOSTIC_FIELDS`
- P-8.1 under the driver's environment, `claude`, `codex`, `muse`, `grok`, `cargo` and `rustc` do not resolve and no API key or companion variable is set, and the run passes with only the 5 D7 failures
- P-9.1 every locked test package is vendored at its locked version, and fast-check resolves from inside `R/test/node_modules`
- P-9.2 neither package.json declares a Rust or Ephyra package; every line in the scanned files mentioning `cargo`, `rustc` or `ephyra` also appears in the 4c6a4fb listing fixture (the unchanged base passes, including check-delta's optional `rustc --version` probe), and a fixture adding a new mention fails; every non-literal spawn/exec call site is in the frozen list with its expression, and a fixture changing one fails
- P-10.6 a fixture file with one todo counts as executed (pass+fail+todo) under R-exec
- P-10.3 the copy of the artifacts is a manual receipt (spec A1), declared as a `runtime.manual_checks` procedure at build creation; no lane or merge check copies or verifies the evidence bundle
- P-10.9 outside a git checkout `s01-out.mjs` prints `no-git` in both the HEAD and the clean field instead of failing
- P-10.7 `s01-out.mjs` creates a fresh empty directory per call under `RT_S01_OUT` or `os.tmpdir()`, never reuses one, and prints `S01-OUT <ac> <dir> <HEAD> <clean|dirty>`, reporting `dirty` when a tracked file differs from HEAD
- P-10.8 every AC check command in the trace table starts with the `env -u` scrub of R-env, and AC-6 run that way with `RT_TRACKER_ROOT`, `RT_ALLOW_TRACKER_ROOT=1` and `RT_PBT_SEED` exported to point at a marked copy still tests the checkout it runs in, with the default seed

## Verification

- `node --test plugins/spec-workflow/review-tracker/test/*.test.mjs` [regression_check] [existing]: every node test from the repository root (404 pass at base, plus the new files).

## Receipts (run once, by hand)

- AC-10 (manual receipt, spec A1): right after the final wave merge is accepted and before `close_impl_run outcome=complete`, the orchestrator takes the merge-check log of that accepted merge, as named by the tracker's final merge record (`impl_status`), and copies it immediately, with its sha256 and the record's id and time, into `/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s01/evidence/build/`. A log whose modification time is later than the record's acceptance time was overwritten by a rerun and is not used: the merge check is rerun through the gate and the new accepted record's log is taken instead. The copy does not rely on the log being the original, only on what it proves: the copied log must itself show every AC-1 to AC-9 check passing, and every `S01-OUT` line in it must name the final head and `clean`. So a log replaced by a later rerun is either another passing run of the same clean commit, which is equally valid evidence for it, or it fails these checks and the receipt is not met. It then reads every `S01-OUT` line in that log and copies each named directory. Every line must name the final head and `clean`, and every file listed in each directory's `bundle.json` must be present and non-empty after the copy, or the receipt is not met. It also checks that `git status --porcelain --untracked-files=no` is empty on the final integration head. It writes `receipt.md` listing each AC-1 to AC-9 check command, the commit, the merge record id, the log's sha256 and the copied directories. At build creation it is declared as a `runtime.manual_checks` procedure (or an `unprovable` reason the operator gives).
- `RT_ONLY=impl-seq zsh plugins/spec-workflow/review-tracker/test/run-all.sh` and `RT_ONLY=mutants zsh plugins/spec-workflow/review-tracker/test/run-all.sh`, logged to the same directory.

## Protected paths

- `plugins/spec-workflow/review-tracker/test/impl-invariants.mjs`
- `plugins/spec-workflow/review-tracker/test/mutants/*.json`
- `plugins/spec-workflow/review-tracker/test/diagnostic-fields.mjs`
- `plugins/spec-workflow/review-tracker/test/corpus/impl-seq/*.json`
- `plugins/spec-workflow/review-tracker/test/fixtures/base-test-impl-seq.sh.txt`
- `plugins/spec-workflow/review-tracker/test/fixtures/history-fix-hunks.json`
- `plugins/spec-workflow/review-tracker/test/fixtures/rust-mentions-base.txt`
- `plugins/spec-workflow/review-tracker/test/golden-fixtures.test.mjs`
- `.claude/specs/s01-property-reliability.plan.md`
- `plugins/spec-workflow/review-tracker/test/zero-test-property.test.mjs`
- `plugins/spec-workflow/review-tracker/test/preflight-generation-model.test.mjs`
- `plugins/spec-workflow/review-tracker/server/**`
- `plugins/spec-workflow/review-tracker/bin/**`
