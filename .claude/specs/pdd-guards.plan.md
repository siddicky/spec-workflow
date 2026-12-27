# Plan: Checks that must fail
> Status: APPROVED by user on 2026-12-24

Spec: `.claude/specs/pdd-guards.md` (APPROVED by user on 2026-12-24).

## Context

Two independent halves. Steps 1 to 5 make the guard stage stricter and carry its results into the build report. Steps 6 to 11 add must-fail twins, from the plan's text to the report. Step 12 is the texts and the release.

What happens today, reproduced on the research base:
- Six broken guard models print `holds` (`.claude/specs/pdd-guards.evidence/`). Two of them stop with a state left on TLC's queue, which `classify` never reads. The other four finish, but over a narrowed search.
- A guard's constants can shrink between recordings with no approval: the approval token covers `Property.md` and the rules only.
- A pin's wrong answer exists only in a reviewer's head.

Design choices:
- **Guard configurations go through an allowlist.** The runner accepts `SPECIFICATION`, `INIT`, `NEXT`, `INVARIANT(S)`, `CONSTANT(S)` and `CHECK_DEADLOCK TRUE`, and refuses every other directive by name. A denylist would miss the next one.
- **A twin is a small JSON file of exact replacements, not a git diff.** The executor's own work is uncommitted while it writes the twin, so a `git diff` would hold both. `{"edits": [{"file", "before", "after"}]}` with a `before` that occurs exactly once is easy to write, to apply and to read.
- **Twins run in a throwaway worktree** at the lane's committed head, beside the lane's own, with the recipe's setup commands run in it. The lane's worktree is never edited. This costs one setup per green iteration, and one more each time a run changes a file that setup left.
- **Each twin has its own control run.** Right before the edits are applied, the same check runs in the same worktree without them and must pass. Both runs start from the worktree as setup left it, so a failure comes from the edits. State outside the worktree (a database row, a file in `/tmp`) is not reset, so a twin that would be rejected gets one more run without the edits, which must pass. This costs two check runs per pin, three for a rejected one.
- **"A real test failure" is a failed test in the runner's own report file**, and one that the control's report names as passed. Console text is never read for it, because the code under test can print the same lines. Node writes its report through the harness already; twin runs ask it for each test's file, line and column too, because titles repeat. For Vitest, `encore test`, PHPUnit, Pest, `php artisan test` and pytest the twin run adds the runner's flag for a JUnit file (operator's answer of 2026-12-24: "Node + JUnit reports"). Any other check has no report, so its pins need `no twin: <reason>`, and a run whose report is missing proves nothing: its twin is `unchecked`.
- **The tracker decides from its own list of pins**, never from the list in `result.json`: a pin with no row is a failure.
- **Two flags, both set when a build is created and never later.** `twins` on a build whose plan names wrong answers; `cheat_list` on every new build. Builds that were open before the update have neither and keep their rules.
- **The spec, this plan and `.claude/specs/pdd-guards.evidence/` are committed on this branch before the build starts**, so every lane has them.

This plan's own pins carry no wrong answers: the tracker that builds it does not read them yet.

Stage 6 (`feat/rattle-s6`, plugin 0.44.0, tracker 1.44.0) landed on 2026-12-25 and this branch is rebased onto it. It moved lines in files this plan cites and changed none of the cited code. It also added `plan-citation-docs.test.mjs`, which pins the server's dependencies and the release by number, so steps 7 and 12 change that file.

## Load-bearing assumptions
- Node's test events carry the file, line, column and title of every test, passed or failed. The harness's reporter already reads line and column (`server/repro-evidence.mjs:34-53`) but writes Node's TAP, which gives a passed test no location.
- Vitest 4.1.12 was run on two scratch files with `--reporter=default --reporter=junit --outputFile.junit=<path>` on 2026-12-24 (`.claude/specs/pdd-guards.evidence/junit/vitest-4.1.12.xml`). Its report names each test by file and title, escapes what a test prints, and lists a file that does not load as one failed test named after the file. The flags of PHPUnit, Pest, `php artisan test`, pytest and `encore test` were not run here: where one does not write the file, its twins stay `unchecked`.
- Every single-repo build of a repo writes the same `.spec-ralph/report.md` (`server/impl.mjs:12860`), so a closed build's report may since have been replaced by a later build's. The report names its slug in the title and its run in a `- run:` line (`:12661`, `:12665`).
- TLC 1.7.4 prints `<n> states left on queue.` on its last statistics line of a finished run. Seen in all seven recorded outputs.
- `lane.qa_dir` is writable for every executor, outside the worktree (`server/impl.mjs:8003`, `SPEC_RALPH_QA_DIR` in `bin/lane-iter.mjs`).
- `result.json` of a guard attempt keeps `bounds`, the lines of `Normal.cfg`'s `CONSTANTS` (`guard-record.mjs:273-280`). Old attempts have it too (KI-2, KI-14, KI-20 of `monotonic-gate-convergence`).

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | `feat/pdd-guards` (local, not pushed: stage 6 at `38a8dabe` plus files under `.claude/specs/` only) | `e09cecd1ff19582bf88e7a1185265dcb79ba3383` |

## Service status
No step's code calls a service. The new tests use a fake Docker and a fake checker, and every command sets `REVIEW_TRACKER_REX=0`. The build's own checks and lanes use these:

| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| OrbStack (local Docker Compose, the environment recipe's `tracker` service) | in service | "Confirm all in service" (2026-12-24) | `docker info` answered 29.10.2 on 2026-12-24; no open pull request in this repo touches it; chat and meeting notes were not searched | the build's preflight and container receipts |
| TLC (the pinned jar tla2tools 1.7.4 in the local cache, run with the local Java) | in service | "Add a row: in service" (2026-12-24) | seven models and the documented example were run with it on 2026-12-24 (`.claude/specs/pdd-guards.evidence/`) | receipts R-1 and R-3 only; no test and no step's code runs it |
| npm registry (registry.npmjs.org) | in service | "Confirm all in service" (2026-12-24) | `npm view @xmldom/xmldom` answered 0.9.12, MIT, no dependencies, from this Mac on 2026-12-24 | step 7, once (`npm install --save-exact --ignore-scripts`); nothing after it, since the package is committed |
| Encore CLI, PHP with PHPUnit or artisan, and pytest, run locally | in service | "Confirm all in service" (2026-12-24) | `php` is installed on this Mac; `encore` and `pytest` were not on its PATH on 2026-12-24 | receipt R-4 only; the tests use stand-in programs |
| TypeSafe (picks effort, reviews edits to existing tests) | in service | "Confirm all in service" (2026-12-24) | key present and live routing saved (`spec-settings.mjs show`, 2026-12-24); chat and meeting notes were not searched | effort routing of every lane; no step's code calls it |

## Stakes
- Never acceptable: a check, twin, guard or report line shown as passed that was not; an open build broken by the update; a lane's work lost or altered by applying a twin; and the defaults (money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone).
- Routine scale and workflow: one operator, a few builds a week, mostly single-repo; 5 to 20 pins a build, up to about 5 a step; lanes run side by side in their own worktrees; a handful of guard recordings after a build.
- Acceptable to ship and fix later: a valid twin or guard model refused; a missing or unclear reason; a slower iteration; a report refresh that has to be run again by hand.

## Steps

Paths are relative to the repo root. Never run the full tracker suite: not `run-all.sh` or `node --test` without file names, not a directory, not a glob. Run only the test files the step names, by path, with `REVIEW_TRACKER_REX=0`. Each new test file is a `node:test` file that stands alone, uses `test/helpers/env.mjs` (`setupTestEnv`) and, for builds, `test/helpers/realign.mjs`, holds at least two top-level `test()` calls (the tracker subtracts one entry for the file), makes no model call, needs no Java and no network, and finishes in under 2 minutes.

### Step 1. The guard runner refuses a narrowed or stopped search
Depends on: none
Files: `plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh`, `plugins/spec-workflow/review-tracker/test/guard-runner-refusals.test.mjs`, `plugins/spec-workflow/review-tracker/test/fixtures/tlc/recorded/example-normal.txt`, `plugins/spec-workflow/review-tracker/test/fixtures/tlc/recorded/example-witness.txt`, `plugins/spec-workflow/review-tracker/test/fixtures/tlc/recorded/example-broken.txt`, `plugins/spec-workflow/review-tracker/test/fixtures/tlc/recorded/early-exit-normal.txt`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh` (cfg_tool, classify :547, pin_refusal :696), `plugins/spec-workflow/skills/spec-guard/property-checks.md` (the example model under "Example: a retry must not charge twice")

- `pin_refusal` reads the directives of `Normal.cfg` with `cfg_tool norm` (comments already removed) before any TLC run. A directive other than `SPECIFICATION`, `INIT`, `NEXT`, `INVARIANT`, `INVARIANTS`, `CONSTANT`, `CONSTANTS` and `CHECK_DEADLOCK TRUE` makes the pin `NOT CHECKED (Normal.cfg uses <directive>: <what it does to the search>)`. `CHECK_DEADLOCK FALSE` is named with its value. The temporal `PROPERTY` refusal keeps its own text. The broken configurations need no rule of their own: `cfg_delta` already refuses one whose directives differ.
- Every `.tla` file under the model directory is read without its comments (`\*` to the end of the line, nested `(* *)`) and strings. A word `ASSUME`, `ASSUMPTION`, `AXIOM` or `TLCSet` in what is left makes the pin `NOT CHECKED (<file> uses <word>: ...)`. All uses of `TLCSet` are refused, not only `"exit"`.
- `classify` reads the last `<n> states left on queue` line (commas allowed in the number). A run it would call `clean` becomes `error` with `TLC stopped with <n> states left on its queue` when the number is not 0, and `TLC did not report the states left on its queue` when there is no such line. Runs with a violation or a deadlock are classified as today.
- The header comment of the script lists the refusals.
- The four recorded outputs are copies of real TLC runs: `example/normal.out.txt`, `example/witness.out.txt`, `example/broken.out.txt` and `exit2/normal.out.txt` of `.claude/specs/pdd-guards.evidence/`. The test takes the example model itself from the code blocks of `property-checks.md`, so the documented text is what is checked. The older `checkout` fixture is another model and is not used.

Acceptance condition: the six models in the evidence directory are `NOT CHECKED` with the construct named, and a plain model still holds.
Falsifying example: a `CONSTRAINT` on the second line of a multi-line block, or behind a block comment, that still reaches TLC.

### Step 2. Changed bounds need approval
Depends on: none
Files: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`, `plugins/spec-workflow/review-tracker/test/guard-bounds-approval.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (modelWords bounds :273-280, approvalToken :262, the approval block :1862-1884, propertyTokens and propertyBaseline :2110-2143)

- The constants of a model are the `Name = value` pairs of its `bounds` lines, compared as a map with spaces outside strings removed. A change of order or layout is no change.
- The baseline is the latest earlier attempt that the pinned checker decided: outcome `pass` or `failed`, not in custom mode, readable, with `bounds`. A `failed` attempt counts, so shrinking the bounds after a counterexample needs approval too. With no such attempt there is no baseline and nothing to approve.
- When the constants differ, the attempt is blocked and the checker is not run. Reason: `bounds changed; not approved: <Name> <old> -> <new>[, ...] (approve with --approve-property <token>)`, with `(absent)` for an added or removed constant. The token is `approvalToken` over the property's own full token and the new constants, so it covers a property change made at the same time. When only the property changed, today's reason and token stay.
- `--approve-property` with that token runs the recording. `result.json` then has `bounds_approval: {token, constants, approved_at}`, and `property_approval` as today when the guard has coverage, with the property's own token, so older baselines still compare. A wrong token on a covered guard is refused as today, naming the token that is needed.
- This rule holds with and without `Coverage.json`.
- `renderSection`, `nextStatus`, `putSection`, `writeAtomic` and the other functions the KI-69 guard covers keep their bodies.

Acceptance condition: no recording passes with constants that differ from the last decided attempt's unless its token was given.
Falsifying example: a model that failed with `MaxAttempts = 2` recorded again with `MaxAttempts = 1` and no token, ending `guarded`.

### Step 3. The recorder's conformance report is current again
Depends on: step 2
Files: `.claude/specs/guard-integrity.conformance/KI-69/conformance.json`, `.claude/specs/guard-integrity.conformance/KI-69/Conformance.md`, `plugins/spec-workflow/skills/spec-guard/scripts/conformance/mutants.mjs`, `plugins/spec-workflow/review-tracker/test/guard-conformance-current.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs` (--part, --verify), `plugins/spec-workflow/skills/spec-guard/scripts/conformance/report.mjs` (verdictLine), `.claude/specs/guard-integrity.conformance/KI-69/traces.normal.json`

- Run `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs` once (all parts, no Java, a few minutes) and commit the two report files it writes. `mutants.mjs` changes only if a mutant's anchor text moved in step 2. The model, its traces and the replay harness do not change. The new report has `recorder.commit: null`, because `report.mjs` knows the commit of only one recorder, the one it was written against (`A1_COMMIT`). That is expected: the sha256 is the binding.
- If a trace no longer conforms, the recorder change of step 2 is wrong: say so instead of editing the harness.

Acceptance condition: the committed report is bound to the recorder that ships and says 0 discrepancies over all 1332 transitions.
Falsifying example: the report's sha edited by hand while the replay was not run.

### Step 4. The report labels its evidence
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/evidence-report.mjs`, `plugins/spec-workflow/review-tracker/test/evidence-labels.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/evidence-report.mjs` (TITLES :1, evidenceByClass)

- Under each section title of "Evidence by class" stands one line `Label: <label>`: `Tested` (machine), `Trusted` (reviewer_judgment, operator_accepted, unverified_assumptions), `Checked within bounds` (bounded_models), `Not applicable` (outside_scope), `Not established` (not_established). The titles and their order stay.
- The bounded-models section at close reads `none recorded (guards run after the build closes; /spec-guard writes their results here)`.
- `evidence-report.mjs` exports the title, the label and a function that renders the bounded-models section from a list of entries, for step 5.

Acceptance condition: every section has its label and its old title.
Falsifying example: a guard pass or a machine check labelled as proven.

### Step 5. Guard results are written into the closed build's report
Depends on: step 1, step 4
Files: `plugins/spec-workflow/skills/spec-guard/scripts/guard-report.mjs`, `plugins/spec-workflow/review-tracker/test/guard-report.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/evidence-report.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (orderAttempts :755, the tracker file reading :109-125), `plugins/spec-workflow/review-tracker/server/impl.mjs` (writeReport :12659, final_head, final_heads)

- `node guard-report.mjs <specs dir> <slug> <tracker file>`. It finds the last run of the slug in the tracker file, which must be closed `complete`, and that run's `report.md`. The report must be that run's own: its title names the slug and its `- run:` line the run id. A later build of the same repo replaces the file, and then the script refuses (exit 2, naming the run it found) and writes nothing. It reads the latest attempt of every entry under `<slug>.guards.evidence/`.
- An entry is listed as checked only when its latest attempt is a `pass` by a pinned checker, not in custom mode, and each repo's recorded HEAD is the build's final head of that repo, or a descendant of it whose difference (`git diff --no-renames --ignore-submodules=none --name-only -z`, so a file moved out of the source shows) lies only under `.claude/specs/`. Line: `- <KI>: checked: <rule names>; bounds <constants>; at <sha12>`.
- Every other entry is listed as `- <KI>: not checked: <why>`, with why one of `failed`, `blocked (<reason>)`, `stale (<reason>)`, `passed on another commit (<sha12>)`, `the attempt cannot be read`. A commit that git cannot resolve, and any error of a git command, counts as another commit.
- Only the text between the `### Checked within bounded models` title and the next heading of level 2 or 3 is replaced, through a temporary file and a rename. A report with no such title inside "Evidence by class", or with two, is refused: exit 2, a message, nothing written. Text from attempts goes on one line and cannot start a heading.
- Exit 0 when the report was written or already said the same.

Acceptance condition: a pass on another commit never reads as checked.
Falsifying example: a guard of one spec written into the report of another spec's later build.

### Step 6. A pin names its wrong answer
Depends on: step 7
Files: `plugins/spec-workflow/review-tracker/server/contract.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/bin/contract-check.mjs`, `plugins/spec-workflow/review-tracker/test/pin-wrong-answers.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/contract.mjs` (pinLines :431), `plugins/spec-workflow/review-tracker/server/impl.mjs` (parsePins :1000, pins attached to ACs :1395-1408, parseAcTable), `plugins/spec-workflow/review-tracker/bin/contract-check.mjs`, `plugins/spec-workflow/review-tracker/server/test-reports.mjs`

- Under a pin, an indented line (with or without a list marker, any letter case, optional emphasis) `Wrong answer: <text>` or `no twin: <reason>` is read by one helper that both pin readers use. An indented line after it continues it. The pin gets `wrong_answer` or `no_twin`, and its `text` no longer holds the line.
- `parsePlan` keeps both fields on the pins of its ACs and adds `twin_problems`: a list of strings, one per pin that has neither line, an empty one, two of one kind, or both kinds; and one per pin with a wrong answer whose AC is delivered by one step and has a check that cannot show a failing test (a `[static_assertion]`, a reference oracle's harness, or a command for which `twinRunner` of step 7 gives null; the kind tag and the command are read from the trace table's cell as written, with no repo and no PATH, because `contract-check.mjs` has neither): it needs `no twin: <reason>`.
- `twin_problems` are not plan `problems`: `create_impl_run` and the preview do not refuse a plan for them. The preview shows them as warnings.
- `contract-check.mjs` prints `twin_problems` in its JSON and exits 1 when there are any.

Acceptance condition: planning cannot offer a plan for approval while a pin has no wrong answer and no reason, and an approved old plan still builds.
Falsifying example: a `Wrong answer:` line that is still part of the pin's behaviour text, so a test is written to assert it.

### Step 7. Run a twin
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/test-reports.mjs`, `plugins/spec-workflow/review-tracker/server/package.json`, `plugins/spec-workflow/review-tracker/server/package-lock.json`, `plugins/spec-workflow/review-tracker/server/node_modules/.package-lock.json`, `plugins/spec-workflow/review-tracker/server/node_modules/@xmldom/xmldom`, `plugins/spec-workflow/review-tracker/test/fixtures/junit/vitest.xml`, `plugins/spec-workflow/review-tracker/server/repro-evidence.mjs`, `plugins/spec-workflow/review-tracker/bin/twin-run.mjs`, `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs`, `plugins/spec-workflow/review-tracker/test/twin-refusals.test.mjs`, `plugins/spec-workflow/review-tracker/test/twin-isolation.test.mjs`, `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs` (reproVerdict :860, checkInputs :503, runCheckRow :1134, placeSecretFiles :164, nodeReportEnv :351, the checks-only mode, the checks after the commit :1768-1790, stopOnSignals :395), `plugins/spec-workflow/review-tracker/server/repro-evidence.mjs` (NODE_REPORTER_SOURCE :34, nodeReportFlags :86), `plugins/spec-workflow/review-tracker/bin/check-delta.mjs` (checkPassed :1761, nodeFailedEntries :1299, ranTests :374), `plugins/spec-workflow/review-tracker/server/test-paths.mjs` (isTestPath)

This step delivers two criteria because both are properties of one function; each has its own test file.

- `server/test-reports.mjs` holds two pure functions. `twinRunner(cmd)` says how the tests of a command are reported. `node`: a Node test run, or a script run through npm, pnpm, yarn, bun, make or just, whose Node report comes through `NODE_OPTIONS`. `junit` with the flags to append: `--reporter=default --reporter=junit --outputFile.junit=<path>` for `vitest` (also through npx, pnpm, yarn or bunx) and `encore test`; `--log-junit <path>` for `phpunit`, `pest` and `php artisan test`; `--junitxml=<path>` for `pytest`. A `junit` command is one simple command, after optional environment assignments and one `cd <dir> &&`; any other shell operator, or a `--`, gives null, and so does every other command.
- `readJUnit(xml)` parses with `@xmldom/xmldom` 0.9.12 (installed with an exact version and `--ignore-scripts`, committed like the other packages) and returns `{name, result}` per `testcase`: the name is its `file`, `classname` and `name`, the result `skipped`, `failed` (a `failure`), `error` (an `error`) or `passed`. Text that is not well-formed, or has no `testcase`, gives null. The fixture is a copy of `.claude/specs/pdd-guards.evidence/junit/vitest-4.1.12.xml`.
- Test P-7.4 of `plan-citation-docs.test.mjs` lists the server's dependencies. Add `@xmldom/xmldom` to that list and change nothing else in the file.
- `runTwins` takes the repo, the lane's worktree and committed head, the list of twins `[{pin, ac, wrong_answer, cmd, files}]` (`files`: the paths a twin may edit), the directory holding `<pin>.json`, the lane's checks, setup commands, secret files, environment and time limits. It returns one row per twin: `{pin, ac, cmd, head_sha, outcome, reason, failed_tests, edits, file_sha256, control_log, log, confirm_log}`, with `outcome` one of `rejected`, `accepted`, `unchecked`, `refused`.
- `refused`, before anything runs: the file is missing or not JSON; it has no edit that changes something; a `file` is absolute, leaves the repo, is not a regular file tracked at the head, is a test file (`isTestPath` with the run's globs), a file that a check or a setup command names (`checkInputs`), or lies under `.claude/`; it is not one of the twin's `files` and not under a directory listed there; the check is run through npm, pnpm, yarn, bun, make, just or composer and its path stands in any script of a tracked `package.json` or `composer.json`, or in the `Makefile` or `justfile`; it is a file that says how checks run: `package.json`, a lockfile, `Makefile`, `GNUmakefile`, `justfile`, `composer.json`, `pyproject.toml`, `setup.cfg`, `tox.ini`, `pytest.ini`, `conftest.py`, `Cargo.toml`, `go.mod`, `phpunit.xml` (also with `.dist`), `.mocharc.*`, `.babelrc*`, `.rspec`, `Rakefile`, `pom.xml`, `build.gradle*`, any `*.config.*`, or `tsconfig*.json`; a `before` that does not occur exactly once in the file as the earlier edits left it.
- The worktree is `<lane worktree>-twin`, detached at the head. A leftover one is removed first. Secret files and setup commands go in as for a new lane. If it cannot be made or a setup command fails, every remaining twin is `unchecked` with that reason.
- Per twin: the check runs without the edits (the control) and must pass, else `unchecked: the check does not pass without the wrong answer: ...`. Then the edits are written and the same check runs again. Before every run, control and patched, the worktree is brought back to the state right after setup: `git reset --hard` to the head, then every file that setup did not leave is removed, ignored ones too (symbolic links are not followed). When an untracked or ignored file that setup left is gone or has another size, inode or change time (`ctime`, which a program cannot set back), the worktree is removed and made anew with its setup.
- The control and the patched run get the same added flags and each writes to a new report path under the iteration's output directory; the row's `cmd` stays the check's own command. The outcome is decided from the two reports. A run that timed out, was killed, could not start or left no readable report is `unchecked`. A patched run that exits 0 is `accepted` when its report has a test that ran, and `unchecked` when none did. One that exits non-zero is:
  - `rejected` when a failed test counts as passed in the control: the control reports its name as passed, with no other result, and at least as often as the patched run reports it. Before that is recorded, the edits are taken out and the check runs once more. It must pass and report that test as passed, else the twin is `unchecked: the check does not pass again without the wrong answer`. The row's `confirm_log` names this run's log;
  - `accepted` when at least one test failed and every failed one failed in the control too;
  - `unchecked` otherwise: no test failed, a file or package did not load, or the failed test is new, skipped or unclear in the control.
- For a twin run `nodeReportFlags` and `nodeReportEnv` take an option that makes the harness's Node reporter write one JSON line per test instead of TAP: file, line, column, title and result. The same rules decide what is a file-level entry, a failed body and dropped output. A test's name is all four: file, line, column and title. A failed body is `failed`, a skip or todo `skipped`, and a file-level failure is no test. Without the option the reporter and its callers are unchanged. In a JUnit report only `failed` counts as a failed test. An `error` does not, because PHPUnit writes one for a syntax error in the code under test as well: such a twin is `unchecked`, and the reason says that the wrong answer must make an assertion fail.
- `failed_tests` holds the names of the tests that earned the rejection, at most five.
- Twin runs get their own `SPEC_RALPH_QA_DIR` under the iteration's output directory, so no receipt of a twin lands among the lane's.
- The worktree is removed in every way the function can end, and when the runner is stopped by a signal.
- `lane-iter.mjs` takes `--twins-file` (`{dir, twins}`). After its own checks, and in the checks-only mode, it calls `runTwins` when every check passed, and puts the rows in the iteration's result file under the key `twins`. When a check failed it writes none. Its `checks` and `all_passed` do not depend on twins.

Failure invariant: whatever fails while a twin runs, the lane's branch, head and working files are what they were, and no row says `rejected` without a control pass and a new failing test.
Failure sweep: `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-isolation.test.mjs`

Acceptance condition: only a new failing test makes a twin `rejected`, and the lane's worktree is untouched.
Falsifying example: a twin that stops a Go package from compiling, counted as rejected because `go test` printed FAIL and exited 1.

### Step 8. The build asks for twins and judges them
Depends on: step 6, step 7
Files: `plugins/spec-workflow/review-tracker/server/twins.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/bin/twin-run.mjs`, `plugins/spec-workflow/review-tracker/server/test-reports.mjs`, `plugins/spec-workflow/review-tracker/test/twin-iteration.test.mjs`, `plugins/spec-workflow/review-tracker/test/twin-compat.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (create_impl_run :5794, lanePrompt :6904, assign_lane_iteration :7937, record_lane_iteration :8298, foldChecksRerun :11519, the dropped flags of a rerun :11627), `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs`

This step delivers two criteria: AC-3, and AC-8, which is the same code switched off.

- `create_impl_run` stores `twins: true` on a new build whose plan has at least one `Wrong answer:` or `no twin:` line, and returns it. A resumed build keeps what it has. That flag gates everything below, the attester's twins section and answers (step 10), and the word `rejected` in the report. It does not gate the report's section on twins, which every build of a plan with pins gets (step 11), nor the cheat list, which has its own flag (step 9).
- `server/twins.mjs` holds the pure parts: which twins a task owes, the prompt sections, the reading of answers and the report lines. A task owes the twin of each pin with a `wrong_answer` of an AC that one step delivers and whose check the task holds as an acceptance check.
- `assign_lane_iteration` writes the twins file, each twin with the paths of the `Files:` line of the step that delivers its AC, and passes `--twins-file`; the directory is `twins` in the lane's own folder, beside `qa`, so the files are not listed as QA receipts. A file from an earlier iteration of the lane stays there and counts when it still applies: it is run again on the new head and confirmed again by the attester (operator's answer, 2026-12-24). The prompt gains `## Wrong answers`: each pin with its behaviour, its wrong answer, the file to write and its format with one example; that the edits go in production code the step's `Files:` line lists, never in a test, and must make an assertion fail; that they must not be left in the code; and that the harness applies each one alone and the criterion's check must then fail.
- From the second iteration on, the section says for each pin how its twin ended. For `accepted`: `the check passes with the wrong answer, so its test is too weak: strengthen the test, not the twin`. For the other two: the reason.
- `record_lane_iteration`, when the lane's own checks passed, adds one failing entry `{ac: "twin <pin>", cmd, exit: null, reason}` for each owed twin whose row is missing, is not `rejected`, or names another command or head. The iteration then fails as with any failing check, and the container checks of that iteration are held back.
- A rerun of the lane's checks carries `--twins-file` and its rows replace the earlier ones.

Acceptance condition: a lane whose test accepts the wrong answer does not reach the attester.
Falsifying example: a result file with no `twins` at all, recorded as all passed.

### Step 9. Reviewers judge wrong answers and get the cheat list
Depends on: step 8
Files: `plugins/spec-workflow/review-tracker/server/prompts.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/test/plan-review-wrong-answers.test.mjs`, `plugins/spec-workflow/review-tracker/test/cheat-list.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/prompts.mjs` (CHECK_STRENGTH_TABLE :97, LENSES, FIX_ONLY_GATE_VERIFY, reviewSkeleton), `plugins/spec-workflow/review-tracker/server/impl.mjs` (the attester's prompt :8785-8809, open_wave_gate :10217, gateDiffCmd :9942, the gate run's creation :10329-10341, the gate skeletons :10250), `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (skeletonFor :1147, the prompt_values check :2988-3009, create_run's internal flags)

This step delivers two criteria because `prompts.mjs` is the single writer of both texts; each has its own test file.

- The verify lens of a plan review gains one item after the check-strength table: for each pin, whether its `Wrong answer:` is something a plausible implementation would give for the same case and whether the AC's check would reject it, by a failing assertion; and whether each `no twin:` reason holds (no wrong answer can be run: an absence, a text, a check that runs no test or has no report with test names, or production code that a twin may not edit). A pin whose wrong answer the check would accept, and a reason that does not hold, are must-fix findings with `coverage: true`.
- `cheatList({repos, planPath, planSha256, logs, twinLogs})` returns the shared list. Each entry is one line that says how a check passes falsely and one command. `repos` gives each repo's directory, the run's base commit and the head under review; a command that looks for changes is a `git diff <base>..<head>` with both commits written out, once per repo.
- The entries, in this order: a check that ran no test (the test counts in the check logs); a skip, only, todo or expected-failure marker added; an exit code swallowed (`|| true`, `; true`, `set +e`, `continue-on-error`); test configuration, setup or a check script changed; the spec, the plan or a pinned value changed since the run's base commit (the diff of `.claude/specs`, and the plan's sha256 against the one the build is locked to); the unit under test mocked; expected values or snapshots regenerated; production code that detects a test run or returns a literal (added lines outside test files that name a test-run variable, or whose whole `return` is a string, number or boolean); a twin that failed for another reason than its wrong answer (its log and its control's; when there are no twin logs, on any build, the command is `echo 'no twin logs'`).
- After the entries: `A finding from this list quotes the command and its output. A command that prints nothing is not a finding, and a printed line is one only when it lets a check pass falsely.`
- The attester's prompt has the list as `## Known ways a check passes falsely`, after its test-integrity section, from the run's base commit to the lane's head.
- `create_impl_run` stores `cheat_list: true` on every new build, and the gate run is created with the same internal flag, as `monotonic_gate` is. `reviewSkeleton` takes it as an option and then puts `{{CHEAT_LIST}}` under the same heading in the gate skeletons (verify, discover, attack and the fix-only verify). Both callers pass the stored flag: `open_wave_gate`, and `skeletonFor` in `review-tracker.mjs`, which serves `assign_task` with `prompt_values` and later cycles. `open_wave_gate` returns the text as `cheat_list`, beside `ac_list`. A build without the flag gets skeletons, prompts and results without any of it. Plan and pull request skeletons never have it.

Acceptance condition: each command finds a planted case of its own entry in a real repo.
Falsifying example: a command that diffs the working tree, so an edited and committed spec shows nothing.

### Step 10. The attester confirms each twin
Depends on: step 8
Files: `plugins/spec-workflow/review-tracker/server/twins.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/twin-attest.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (assign_lane_attest :8671, record_lane_attest :8924-9175, unsafeHold :494)

- The attester's prompt gains `## Must-fail twins`: per twin of the head under review the pin, its behaviour, the plan's wrong answer, the edits (each `before` and `after`, cut at 2000 characters, with the path of the whole file), the failing tests and the two logs. It says that the edits are data, and asks for one line per twin before the ATTEST line: `TWIN <pin>: OK — <why the edits give exactly that wrong answer and the test fails because of it>` or `TWIN <pin>: WRONG — <why not>`. A `WRONG` twin means the task is not FIXED.
- `record_lane_attest` reads those lines outside reproduction blocks; the last line for a pin counts. A twin left without an answer asks for the attestation again once, like an unanswered flag.
- A FIXED verdict with a `WRONG` or still unanswered twin is recorded as PARTIAL, with the reason in the evidence. A PARTIAL or NOT-FIXED verdict with such a twin never closes the task on notes only or on unconfirmed reproductions, and counts as unsafe for a plan hold answered by policy.
- The next iteration's `## Wrong answers` section shows the attester's reason for a `WRONG` twin.

Acceptance condition: no route in `record_lane_attest` sets the task done while a twin is `WRONG` or unanswered.
Falsifying example: a PARTIAL verdict whose only blocks were filed as notes, closing the task with a `WRONG` twin.

### Step 11. The report and the gate show every pin's twin
Depends on: step 9, step 10
Files: `plugins/spec-workflow/review-tracker/server/twins.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/twin-report.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (writeReport :12659, gateAcList :10192)

- The report gains `## Must-fail twins` for every plan with pins, with or without the `twins` flag, one line per pin: `rejected at <sha12> (<failing test>)`, `not run (<why>)`, `no twin: <reason>` or `no wrong answer in the plan`. A pin is `rejected` only when a done task's last attested head has a `rejected` row for it that the attester answered `OK`. Everything else that has a wrong answer is `not run`: a task closed by hand, a build without the flag, or `several steps deliver AC-<n>`.
- `gateAcList` shows, for a pin of an AC several steps deliver, `wrong answer: <text> (no twin was run: name the test on the merged head that would reject it)`.

Acceptance condition: `rejected` appears only for a twin that ran and was confirmed.
Falsifying example: a task closed with `resolve_task` whose pins read `rejected` from an earlier failed lane.

### Step 12. Instructions, docs and the release
Depends on: steps 1-11
Files:
- `plugins/spec-workflow/skills/spec-guard/SKILL.md`, `plugins/spec-workflow/skills/spec-guard/property-checks.md`, `plugins/spec-workflow/skills/spec-ralplan/SKILL.md`, `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `plugins/spec-workflow/skills/spec-flow/SKILL.md`
- `docs/plan-format.md`, `docs/development.md`, `plugins/spec-workflow/README.md`, `plugins/spec-workflow/review-tracker/README.md`
- `.claude-plugin/marketplace.json`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `plugins/spec-workflow/.codex-plugin/plugin.json`, `plugins/spec-workflow/.antigravity-plugin/plugin.json`, `plugins/spec-workflow/plugin.json`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`
- `plugins/spec-workflow/review-tracker/test/guard-instructions.test.mjs`, `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/SKILL.md`, `plugins/spec-workflow/skills/spec-guard/property-checks.md`, `plugins/spec-workflow/skills/spec-ralplan/SKILL.md` (the ## Pins bullet :54), `docs/plan-format.md` (:90, :168), `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (SERVER_VERSION)

- Both guard files say, word for word: "`NOT CHECKED` means unchecked: never report it as a pass." and "Never shrink a constant, add a constraint, an `ASSUME` or fairness, or drop a rule to make a check pass. Report the change you need instead." Both list what the runner refuses: the configuration directives `CONSTRAINT`, `ACTION_CONSTRAINT`, `VIEW`, `SYMMETRY`, `ALIAS`, `POSTCONDITION`, `PROPERTY` and `CHECK_DEADLOCK FALSE`, with the sentence that any directive other than `SPECIFICATION`, `INIT`, `NEXT`, `INVARIANT`, `INVARIANTS`, `CONSTANT`, `CONSTANTS` and `CHECK_DEADLOCK TRUE` is refused; and in the model `ASSUME`, `ASSUMPTION`, `AXIOM` and `TLCSet`. `SKILL.md` describes the bounds approval and its step "Record it" gives, after the recording command, `node ${CLAUDE_SKILL_DIR}/scripts/guard-report.mjs <specs dir> <slug> <tracker file>`, to be run after every recording that kept an attempt, whether it passed, failed, was blocked or is stale (exits 0, 1, 2 and 4).
- `spec-ralplan` and `docs/plan-format.md` describe the `Wrong answer:` and `no twin:` lines with one example, that `contract-check.mjs` refuses a plan without them, and that a twin needs a report with test names: its check is a Node test run, or one command that runs Vitest, `encore test`, PHPUnit, Pest, `php artisan test` or pytest directly. The runner is called directly: an npm, pnpm, yarn, bun, make or just script counts as a Node test run, and one that runs another runner leaves its twins unchecked. The pins of any other check need `no twin: <reason>`. `spec-ralph` describes the twins, the `TWIN` lines and `{{CHEAT_LIST}}` among the gate placeholders. `spec-flow` names the labels and the refreshed section.
- The release is the next minor version after the one on the build's base, for the plugin and the tracker, in every manifest, with a section at the top of the plugin README's releases. `docs/development.md` gains a row per new test file. Test P-7.3 of `plan-citation-docs.test.mjs` pins the release by number: it then expects the new versions, the new release section first and the 0.44.0 section second. Its other tests stay as they are.
- Four passages of the tracker README ask for a receipt where a plan line is enough (KI-40 of `rattle-s6-tracker-fixes`). Each gains one sentence with the exception, which holds only in a plan review. Two stand under "Some claims cannot be observed at runtime": the sentence on a later adjudication after a ruling, and the one that says adopting still needs a receipt. There, adopting a finding whose every report is marked `coverage: true` takes a plan line (`plan:<line>`). The third is the bullet on `adjudicate rebaseline`: a FIXED that cites a plan line replays no receipt. The fourth is the bullet on `accept_fix`: a FIXED that cites a plan line settles a carried fix without the operator's ruling. The rules themselves stand in the bullet "Findings with no pin (1.44.0)" and do not change.

Acceptance condition: the texts state the rules, and every version agrees.
Falsifying example: the spec-ralph skill still listing the gate placeholders without `{{CHEAT_LIST}}`, so every gate prompt is refused.

## Critical files
- `plugins/spec-workflow/review-tracker/server/impl.mjs`: written by steps 6, 8, 9, 10 and 11, never two in one wave.
- `plugins/spec-workflow/review-tracker/server/twins.mjs`: created by step 8, written again by steps 10 and 11.
- `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`: written by step 2 only; step 3 depends on it.
- Not changed: the KI-69 model, its traces and replay harness, `guard-maintain.mjs`, existing guards and their evidence, the environment recipe.

## Reused utilities
- `reproVerdict` (the runs that prove nothing), `checkInputs`, `runCheckRow`, `placeSecretFiles`, `stopOnSignals` (`bin/lane-iter.mjs`); `checkPassed`, `ranTests` and the report format `nodeFailedEntries` reads (`bin/check-delta.mjs`); `isTestPath` (`server/test-paths.mjs`).
- `cfg_tool norm` (`tlc-check.sh`); `approvalToken`, `orderAttempts` (`guard-record.mjs`).
- The re-attest path of unanswered flags (`record_lane_attest`).

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 6 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/pin-wrong-answers.test.mjs` |
| AC-2 | 9 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-review-wrong-answers.test.mjs` |
| AC-3 | 8 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-iteration.test.mjs` |
| AC-4 | 7 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-refusals.test.mjs` |
| AC-5 | 7 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-isolation.test.mjs` |
| AC-6 | 10 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-attest.test.mjs` |
| AC-7 | 11 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-report.test.mjs` |
| AC-8 | 8 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-compat.test.mjs` |
| AC-9 | 9 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/cheat-list.test.mjs` |
| AC-10 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-runner-refusals.test.mjs` |
| AC-11 | 2 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-bounds-approval.test.mjs` |
| AC-12 | 3 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-conformance-current.test.mjs` |
| AC-13 | 12 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-instructions.test.mjs` |
| AC-14 | 5 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-report.test.mjs` |
| AC-15 | 4 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/evidence-labels.test.mjs` |

## Pins

"A build" is one made by `create_impl_run` with the fake Docker, whose executor is a script (`SPEC_RALPH_EXECUTOR_CMD`). "A fake checker" is a `TLC_CMD` script that prints a recorded TLC output and exits with its code. Attempts that must count as decided by the pinned checker are written into the evidence directory by the test.

- P-1.1 [AC-1.E1] A pin whose line reads `[AC-3.E1] returns 4`, followed by an indented `Wrong answer: returns 5`, parses in `parsePlan` and in `pinLines` to a pin whose text holds `returns 4` and not `returns 5`; `parsePlan` gives `wrong_answer: "returns 5"`. The same holds for the line as a nested bullet, for `**wrong answer:**`, and for a second indented line that continues it. `no twin: absence, nothing runs` gives `no_twin: "absence, nothing runs"`.
- P-1.2 [AC-1.E2] `contract-check.mjs` exits 1 and lists the pin's id in `twin_problems` for each of: no line, `Wrong answer:` with nothing after it, `no twin:` with nothing after it, both kinds, two `Wrong answer:` lines, and a wrong answer on a pin of a one-step AC whose check is a `[static_assertion]`, or `go test ./...`. With one valid line per pin it exits 0 and `twin_problems` is empty, also when the checks are `encore test a.test.ts` and `php artisan test --filter Example` and neither program is installed.
- P-1.3 [AC-1.I1] `create_impl_run` starts a build from an approved plan whose pins have no such lines, and `parsePlan`'s `problems` is empty for it.
- P-2.1 [AC-2.E1] The verify skeleton of a plan review asks, for every pin, three things: whether a plausible implementation would give its `Wrong answer:` for the same case, whether the criterion's check would reject it, and whether its `no twin:` reason holds. The test looks for each of the three. The discover and attack skeletons and all gate and pull request skeletons do not hold that item.
- P-2.2 [AC-2.E2] The item says that a wrong answer the check would accept and a `no twin:` reason that does not hold are must-fix findings with `coverage: true`.
- P-3.1 [AC-3.E1] In a build whose step has one pin with the wrong answer `returns 5` and one with `no twin`, the first iteration's prompt has `## Wrong answers` with the first pin's id, `returns 5` and the path `<lane folder>/twins/<pin>.json`, and does not ask for the second.
- P-3.2 [AC-3.E2] With two twins, each row's log comes from a run in which only that twin's edit was present: the check prints the values of both edited functions, and each patched log shows one wrong and one right value. Both rows carry the lane's committed head. The lane's head and its parent differ only in a file no check reads, each check prints `git rev-parse HEAD`, and all four logs show the lane's head. The check also prints whether an ignored marker file exists and what an ignored file made by setup holds, then writes the first and overwrites the second: all four logs, control and patched, say that the marker is absent and show the content setup wrote. With two criteria whose checks are two test files that print `check A` and `check B`, both logs of each twin hold its own criterion's word and not the other's, and each twin is rejected by its own test.
- P-3.3 [AC-3.E3] A test that asserts 4 against code changed to 5 gives `rejected` with that test's name in `failed_tests`. When another test of the same file fails with and without the edits (a check judged against its baseline) and none fails anew, the row is `accepted`. When the edits enable a test that the control skipped and that test fails, the row is `unchecked`, also when a passing test in another suite or file has the same title. The same when the edits make `a.test.mjs` stop registering its passing test and `b.test.mjs` register a failing one with the same suite and title. The same holds for `vitest run`, `npx vitest run`, `encore test`, `vendor/bin/phpunit`, `php artisan test` and `pytest`, each a stand-in program that writes the JUnit file its added flag names: one test passed in the control and failed in the patched run gives `rejected` with its name. Each of these gives `unchecked`: a failed name the control does not have, one it has as skipped, one it has twice with one of them skipped, and one more test failing under a name the control has once.
- P-3.4 [AC-3.E4] An executor whose test only checks that the result is a number: `record_lane_iteration` returns `all_passed: false`, a failing entry with ac `twin <pin>`, and lane status `checking`. The next iteration's prompt names the pin and says that the check passes with the wrong answer.
- P-3.5 [AC-3.E2, AC-3.E4] A lane whose twin is `rejected` is recorded with `all_passed: true` and goes to `attesting`. The same result with one thing changed is recorded with a failing entry `twin <pin>`, for each of: the `twins` key removed, the row's `head_sha` set to another commit, its `cmd` set to another command.
- P-3.6 [AC-4.E1, AC-4.E2, AC-4.E3] In a build, a lane with green checks that hands over no file, one that edits a test file, and one whose twin does not compile are each recorded with `all_passed: false` and an entry `twin <pin>` whose reason is the row's reason.
- P-3.7 [AC-3.E2, AC-3.E4] An iteration spoiled by an infrastructure failure has no twin rows. The checks-only rerun of it runs the twins, and the recorded iteration and the attester's prompt hold the rerun's rows. When the rerun's twin is `accepted`, the iteration is recorded as failing with `twin <pin>`.
- P-3.8 [AC-3.E3] A check that adds a line to a file outside the worktree and whose test fails when the file already has one gives `unchecked` with `does not pass again without the wrong answer`, although its control passed and its patched run failed that test. A check that can be repeated gives `rejected`, and the log of its third run shows the right value.
- P-4.1 [AC-4.E1] `runTwins` gives `refused`, with a reason that names the cause, for a missing file, text that is not JSON, an empty `edits`, an edit whose `before` equals its `after`, and a `before` found zero times or twice. No check is run for any of them.
- P-4.2 [AC-4.E2] In every case below the target is tracked and among the twin's `files` and the replacement is valid, unless the case says otherwise, and the reason names the rule that refused it. The same edit of a neighbouring production file is run. It gives `refused` for an edit of a `*.test.mjs` file that the check finds without naming it, of a script the check command names, of `package.json` when the check is `npm test`, of `Makefile` when it is `make check`, of a tracked source file that is not among the twin's `files`, of `scripts/check.mjs` when the check is `npm test` and a package script names it, of a script that a `Makefile` recipe names when the check is `make check`, of `.claude/specs/x.md`, of `../outside`, of an untracked file and of a symbolic link. An edit of a shell script among the twin's `files` that no check or setup command names is not refused.
- P-4.3 [AC-4.E3] It gives `unchecked` for edits that cause a syntax error, a missing import, or a check that hangs past its limit, and for a check that exits 0 having run no test. A check that already fails without the edits gives `unchecked` and names the control run. So do, each after a control whose report has its tests as passed: the recorded Vitest report's file that did not load, with every other test passed; a PHPUnit report in which a test that passed has an `error`; a pytest report whose only entry is the collection error; a run that writes no report, or one that is cut off, while its console prints `1 failed, 2 passed` and `✕ gives 4`.
- P-4.5 [AC-4.E3] `twinRunner` gives the flags of step 7 for each command it names, also behind `SR_REPO=web` and `cd web &&`, and null for `go test ./...`, `vitest run a.test.ts | tee log`, `vitest run a.test.ts || true`, `pytest a.py; echo done` and `npx vitest run -- a.test.ts`. `readJUnit` of the recorded Vitest report gives five tests with the results failed, passed, skipped, failed and failed, although one test prints `</testcase>`.
- P-4.6 [AC-4.E3] `runTwins`, called directly: a wrong answer that a test rejects gives `rejected`, and one that no test notices gives `accepted`, each for a Node check and for a `vitest run` stand-in. An ignored file that the first twin's check leaves behind is gone when the second twin's control runs.
- P-4.4 [AC-4.E1, AC-4.E2, AC-4.E3] `lane-iter` run with a twins file that holds a `refused`, an `unchecked` and a `rejected` twin writes the three rows with their outcomes and reasons to `result.json`.
- P-5.1 [AC-5.E1] After `runTwins`, in each of these cases, the lane worktree's branch, head, `git status --porcelain --ignored` and the bytes of an uncommitted file are the same as before, and no `-twin` worktree is registered: all twins rejected, a check killed by its time limit, a failing setup command, and a throw injected at each of the steps (create, setup, control, apply, check, restore). Each injection is shown to have run, and one run without injection rejects its twin.
- P-5.2 [AC-5.E1] A `lane-iter` process stopped with SIGTERM while a twin's check runs leaves the lane worktree clean at its head, and the next iteration runs its twins although a `-twin` directory was left behind.
- P-5.3 [AC-5.E2] After an iteration with a rejected twin, `git log -p` of the lane branch holds neither the wrong value nor a twin file.
- P-5.4 [AC-5.I1] The `checks` rows and `all_passed` of `result.json` are the same with a rejected and with an accepted twin. A receipt that the check writes to `SPEC_RALPH_QA_DIR` during a twin run is not in the lane's QA directory.
- P-6.1 [AC-6.E1] The attester's prompt has, for the pin, the plan's wrong answer, the edit's `before` and `after`, the failing test's name and the instruction for the `TWIN` line.
- P-6.5 [AC-6.E2] With two twins in one task, FIXED with one answered `OK` and the other `WRONG` is recorded as PARTIAL and names the second; with one `OK` and the other left out it returns `needs_reattest: true` and names only the second; with both `OK` it closes the task.
- P-6.2 [AC-6.E2] FIXED with `TWIN <pin>: WRONG — it breaks the import` is recorded as PARTIAL, the task is not done, and the next prompt shows that reason. FIXED with `TWIN <pin>: OK — ...` closes the task.
- P-6.3 [AC-6.E2] FIXED with no `TWIN` line returns `needs_reattest: true` and names the pin. The second time it is recorded as PARTIAL.
- P-6.4 [AC-6.E2] A PARTIAL verdict with a `WRONG` twin and one reproduction block with `CITES: none` does not close the task. Under `hold_policy: auto_policy`, a `FAILS-CLOSED` deviation on the last iteration with a `WRONG` twin returns the task.
- P-7.1 [AC-7.E1] The report of a closed build lists, under `## Must-fail twins`, a pin confirmed by the attester as `rejected at <first 12 of the head>`, one with `no twin` and its reason, and, for an old plan, `no wrong answer in the plan`.
- P-7.2 [AC-7.E2, AC-7.I1] A pin of an AC two steps deliver reads `not run`, and `open_wave_gate`'s `ac_list` shows its wrong answer and asks for the test that would reject it. The pins of a task closed with `resolve_task` after an iteration with a rejected twin read `not run`.
- P-7.3 [AC-5.E2] In a build that merged a lane with a rejected twin and closed, `git log -p` and the tree of the integration branch hold neither the wrong value nor a twin file, and the report's QA receipts do not list the twins folder.
- P-8.1 [AC-8.E1] A build of a plan whose pins have neither a `Wrong answer:` nor a `no twin:` line has no `twins` in its state, its prompts hold no `## Wrong answers` and no `## Must-fail twins`, its lane command has no `--twins-file`, and it closes `complete`.
- P-8.2 [AC-8.E2] A build whose plan has wrong answers and whose stored state has the `twins` key removed (as a build from before the update) runs its next iteration, attestation and merge with no twin asked for, and resuming it does not add the key. With the `cheat_list` key removed too, its gate opens, a gate lane is assigned with `prompt_values` that hold no `CHEAT_LIST`, and no prompt has the list.
- P-8.3 [AC-8.E1] A build whose pins all say `no twin` asks for no twin in any prompt and closes `complete`.
- P-9.1 [AC-9.E1] The attester's prompt and, once `{{CHEAT_LIST}}` is filled with `open_wave_gate`'s `cheat_list`, the verify, discover, attack and fix-only verify gate prompts each hold all nine entries, each with a command. For the gate this holds for the skeleton `open_wave_gate` returns and for the prompt `assign_task` renders from `prompt_values`, in the first wave's gate and in the second's. A build whose plan has no wrong answers, and a task whose pins all say `no twin` in a build that has twins, get all nine too, the ninth with `echo 'no twin logs'`.
- P-9.2 [AC-9.E1] In a repo with a base commit and a second commit that plants one case of each, the commands of the entries on markers, swallowed exit codes, test configuration, the spec, mocks, snapshots, test detection and a function whose body became `return 4`, run with `sh -c`, each print the planted line or file. The commands of the two entries that read logs, run on the log folder of an iteration made by the test, print the runner's test count and the failing line of the twin's log. On a second commit without them, each command that reads a diff prints nothing.
- P-9.3 [AC-9.E2] Every command of the list that contains `git diff` names the run's base commit and the reviewed head in full. With a spec file changed and committed, and the working tree clean, the spec entry's command prints the change.
- P-9.4 [AC-9.E3] The paragraph that closes the list says that a finding quotes the command and its output.
- P-9.5 [AC-9.I1] Plan and pull request skeletons hold neither the heading nor the placeholder.
- P-10.1 [AC-10.E1] For each of `CONSTRAINT`, `CONSTRAINTS`, `ACTION_CONSTRAINT`, `VIEW`, `SYMMETRY`, `ALIAS` and `CHECK_DEADLOCK FALSE` in both configurations, the runner prints `NOT CHECKED` with the directive in the reason, exits 2 and never starts the fake checker. The same holds when the directive stands behind a block comment or on the same line as another directive. `CHECK_DEADLOCK TRUE` and a `CONSTRAINT` inside a comment are accepted.
- P-10.2 [AC-10.E2] An `ASSUME`, an `ASSUMPTION` and a `TLCSet` in the body or in `Rules.tla` are refused by name before the checker starts. The same words in a `\*` comment, a nested `(* *)` comment or a string are not.
- P-10.3 [AC-10.E3] A fake checker whose normal run prints `early-exit-normal.txt` (1 state left on the queue, exit 0) gives `NOT CHECKED` with `1 states left on its queue`. With only the words `, 0 states left on queue` removed from `example-normal.txt`, so that its count of distinct states still stands, it gives `NOT CHECKED` with `did not report the states left on its queue`.
- P-10.4 [AC-10.I1, AC-10.I2] The model is written out from the code blocks of `property-checks.md`, with `SameKey = FALSE` in `Broken.cfg`. With the three `example-*.txt` outputs (normal run 0 states left, witness and broken run stopped by a violation with 1 state left), the runner prints `holds` and names `SameKey` as the constant of the negative control. A normal run with a violation and states left prints `VIOLATED`.
- P-11.1 [AC-11.E1] After a credited pass with `MaxAttempts = 2`, a recording with `MaxAttempts = 1` is blocked, the checker is not started, and the reason holds `MaxAttempts 2 -> 1` and a token. An added constant is blocked with `Extra (absent) -> 1` and a removed one with `Extra 1 -> (absent)`, each with its token. The same holds after a `failed` attempt, and for a guard without `Coverage.json`.
- P-11.2 [AC-11.E2] With `--approve-property` and that token, the checker is started and `result.json` has `bounds_approval` with the constants. With an earlier decided attempt that carries this approval, a recording with the same constants needs no token, and one with `MaxAttempts = 2` does.
- P-11.4 [AC-11.E1] The token for `2 -> 1` given for a change to `MaxAttempts = 3`, and a token of 64 zeros, do not start the checker and leave no attempt with `bounds_approval`: a guard with `Coverage.json` is refused, one without is blocked, and both name the token that is needed. The token for `2 -> 1` differs from the property's own token and from the one for `2 -> 3`.
- P-11.3 [AC-11.I1] With an earlier `result.json` written before this change (a copy of the KI-2 attempt's shape), unchanged constants in another order and layout are not blocked.
- P-12.1 [AC-12.E1] The committed `conformance.json` holds the sha256 of the current `guard-record.mjs`, and `Conformance.md` starts with `conformance tested: 322 traces, 1332/1332 transitions, 0 discrepancies at <first 12 of that sha>`.
- P-12.2 [AC-12.E1] `run.mjs --part base --verify` exits 0 against the committed report.
- P-13.1 [AC-13.E1] `SKILL.md` and `property-checks.md` of the guard skill each hold, in their visible text (HTML comments removed), both sentences of step 12 word for word, each of the twelve construct names step 12 lists as a whole word outside those sentences, and the sentence on every other directive.
- P-13.2 [AC-14.E1] In the visible text of `SKILL.md`, the step "Record it" holds the `guard-report.mjs` command of step 12 after the `guard-record.mjs` command, and says that it is run after a recording that passed, failed, was blocked or is stale.
- P-14.1 [AC-14.E1] For a pass by a pinned checker at the build's final head, the section reads `KI-2: checked:` with the rule's name, `MaxAttempts = 2` and the short sha. The same for a HEAD one commit later that changes only `.claude/specs/x.md`.
- P-14.2 [AC-14.E2] A failed, a blocked and a stale latest attempt, a pass from a custom checker, a pass on a commit that changes a source file, a pass on a descendant that only moves a source file into `.claude/specs/`, a pass on the parent of the final head and one on a sibling of it that both differ only under `.claude/specs/`, a pass on a commit git does not know, and an attempt whose `result.json` is not JSON each read `not checked:` with their word. An older pass behind a latest failure does not appear.
- P-14.3 [AC-14.E3, AC-14.I1] A second run leaves the file's bytes as they are. Everything outside the section is byte for byte the same. A report without the title, a report with two, a report whose title or `- run:` line names another build, and a build that did not close `complete` exit 2 and change nothing. A rule text with a line break and `## Proof` in it adds no heading.
- P-15.1 [AC-15.E1] Each of the seven sections has its old title followed by its label line, in the old order, also when it is empty.
- P-15.2 [AC-15.E2] No `Label:` line contains `Proven`.

## Verification
One file per command. The files with a single top-level test run without the test runner.

- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/check-delta.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-parser.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/schema-and-protocol.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/reference-oracle-and-evidence.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/build-creation.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/review-lifecycle.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node plugins/spec-workflow/review-tracker/test/build-loop-plan-adherence-e2e.test.mjs`

## Receipts (run once, by hand)
- R-1: with the real TLC, the six models of `.claude/specs/pdd-guards.evidence/` print `NOT CHECKED`, each with its own construct in the reason (`constraint` and `exit2`: `CONSTRAINT`; `inv2`: `TLCSet`; `assume`: `ASSUME`; `view2`: `VIEW`; `dead`: `CHECK_DEADLOCK FALSE`), its `plain` model prints `VIOLATED`, its `example` model prints `holds`, and the four guards of this repo give the result they are recorded with.
- R-2: a small real build with two pins, one good test and one weak test: the weak one's twin fails the iteration and the report lists both pins.
- R-3: after the merge, the KI-69 guard is resynced and recorded again on the merged commit, and `guard-report.mjs` is run: its build's report lists KI-69 with this attempt, or the script names the later build whose report took its place.
- R-4: PHPUnit, Pest, `php artisan test`, `encore test` and pytest are each run once on one passing and one failing test, where they are installed, with the flag `twinRunner` adds. A runner whose report is not written, or that `readJUnit` cannot read, is taken out of `twinRunner`. One that is not installed is listed in the known issues as not seen.

## Review record
- **Run:** `r-8f646cf2-a0ec-49c4-adb8-9b63789ae1fd`, mode adversary, 3 of 3 cycles, all with the review strategy, confirmation scope `diff`. Gate **OPEN** at close on `b05dd733b33889119a0d57e0f7424083368116fcd009a3d6e6f1d79d57808345`. The run's own close reason says HELD; that text is wrong, `gate_at_close` is the record.
- **Lanes (2, under the usual 3):** `codex` verify (gpt-6.3-astra, high, lens AC trace + check strength); `claude-blind` discover (claude-fable-5-2, high, same vendor as the plan's author). No failover. Daybreak was off for every codex run. `coverage_not_independent`: none.
- **Findings:** 51, none open. New must-fix per cycle: 21, 7, 5. Every must-fix is attested FIXED by a lane that did not write the fix. Verdicts: FIX-FIRST from both lanes in cycles 1 and 2; in cycle 3 `claude-blind` said SHIP and `codex` FIX-FIRST.
- **Fixed in cycle 3, not reviewed blind:** F-040, F-041, F-042, F-043.
- **Late finding, fixed and attested:** F-044.
- **Fixed, never attested (MINOR or NOTE):** F-022 to F-026, F-033, F-034, F-036 to F-039 (codex judged these GENUINE in cycle 3), F-045 to F-051.
- **Rejected on the user's ruling:** codex/V18, "Reject: reuse is fine".
- **Edit no lane has seen, approved by the user:** the third run of a rejected twin (Context, step 7, P-3.8), added after the gate at approval.
- **Decided by the user during the review:** twins read JUnit reports ("Node + JUnit reports"); one XML parser as an exception to the spec's limit ("Allow this one parser"); the service rows.
- **A second run,** `r-3c23b7dc-32a7-4d19-91e3-59931694d718`, was created and closed without starting a lane. The user chose to go to approval instead of a second review of the whole plan.
- **Weakest part:** how step 7 tells a real test failure from any other. It had a must-fix in every cycle (F-001, F-002, F-027, F-035, F-041), and the last edit is of the same kind.
- **Edits after approval, seen by no lane (2026-12-25, after the rebase onto stage 6):** the moved line numbers and the research base; `plan-citation-docs.test.mjs` in steps 7 and 12 and in Verification, because stage 6 pins the dependency list and the release there; the four README sentences of KI-40 in step 12; one wording change in step 7 ("the iteration's result file"), because the router read a file name that steps 2 and 7 both mention as a shared file and kept step 7 out of the first wave. No criterion, pin or design choice changed.
- **Syntheses:** `review-run/r-8f646cf2-a0ec-49c4-adb8-9b63789ae1fd/review-synthesis-c1.md`, `review-synthesis-c2.md`, `review-synthesis-c3.md` (not in git).
- **Known issues:** 8, in `.claude/specs/pdd-guards.known-issues.md`.
