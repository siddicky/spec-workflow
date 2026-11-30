# Plan: Spec Guard verification integrity
> Status: APPROVED by user on 2026-11-29 (follow-up revision; codex plan attestation returned FIX, its four must-fixes were written in without re-attestation, operator approved). Revision for the follow-up build (operator ruling 2026-11-29): adds step 6 (KI-35, KI-2) and step 7 (KI-27) and a labelled P-7.6 test; steps 1-5 landed in build i-0e96a5bf (closed wave_cap at d0020b7) and are resolved on base. Previous status: APPROVED by user on 2026-11-28 (re-approved after revision: pin P-9.10 moved to the by-hand Docker receipt; step 5 prints the Docker identity on `LIVE a docker:` lines, not attested; AC-1 real-Docker binding rests on that host receipt). Earlier approval: APPROVED by user on 2026-11-28, review gate overridden (runs r-a74e9aae and r-69445478 closed HELD at their cycle caps). Residue carried into the build: F-029 (exact per-AC pin ids, known issue by operator ruling); F-081, F-083, F-084 and the five last-pass concerns, completed after a PARTIAL attestation with no further review; the cycle-2 fixes had no blind confirmation review; known issues F-078, F-079.

Spec: `.claude/specs/guard-integrity.md` (APPROVED by user on 2026-11-28).

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | program/s02-guard-integrity after the first build merged (c6eecd1; the original research base was 4c6a4fb, origin/main) | c6eecd1824efb2bd644e6722e543f7d16b349a9f |

Prior art read as evidence, not as a base: `origin/feat/spec-guard-lifecycle` commit `ec28eb1`. It is used as starting material for step 1 only (spec D1).

## Context
The guard stage runs TLC on a model of a known issue and records the result. Today:
- **tlc-check.sh**
  - Accepts one named violation as the negative control for every rule (`tlc-check.sh:243,377`).
  - Never reads TLC's exit code (`:185`).
  - Deletes the raw output when it exits (`:84`).
  - Accepts any checker through `TLC_CMD`, or an unchecked `TLA2TOOLS_JAR` (`:118-121,146-149`).
- **guard-record.mjs**
  - Decides from the runner's last printed line alone (`guard-record.mjs:167-181`).
  - Binds nothing: no revision, digests, checker or property.
  - Writes nothing on NOT CHECKED (`:204-207`), so an earlier `guarded` stays standing.
- **property-checks.md**
  - Says "Nothing is bound by digest" (`:18`).
  - Requires an unconditional Idle (`:30`).

This plan:
- Hardens the runner (step 1, starting from ec28eb1).
- Gives every recording an append-only evidence attempt bound to revision, model, configs, checker and approved property (step 2).
- Derives the guards section and Status from that history so a blocked, failed or superseded recheck can never leave a pass looking current (step 3).
- Updates the method, skill text and Status lists (step 4).
- Proves the credited outcomes against real TLC (step 5).

TLC 2.19 exit codes, observed in `fixtures/tlc/captured/*.rc`:
- 0: no error found
- 11: deadlock
- 12: invariant violated
- 150: parse error
- 255: configuration error

Every finished run ends with a `Finished in` line.

## Stakes
- Never acceptable: false credit. That is a Status `guarded`, or a guards section whose current result is `pass`, that is not backed by a complete run, on a clean checkout at or descending from the build head, under the pinned TLC, with a reachable witness and a one-constant negative control for every credited rule, under the bound Property.md. Also never acceptable: an earlier attempt's evidence lost or overwritten. (Plus the defaults: data loss, security exposure, anything irreversible.)
- Routine scale and workflow: a handful of guards per build, run by hand by the operator through the skill after a `complete` build. A model is about a dozen to a few hundred states. One person, one checkout.
- Acceptable to ship and fix later: false refusals (a model refused as blocked or NOT CHECKED that is really fine, for example because cfg parsing is stricter than TLC), wording, fixture gaps, and evidence dirs growing without pruning.

## Steps

### Step 1. Runner: one-constant negative control per rule, finished-run rule, raw evidence written in place, checker identity, safety-only
Depends on: none
Files:
- `plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh`
- `plugins/spec-workflow/review-tracker/test/test-tlc-check.sh`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/README.md`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/README.md`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/capture.sh`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/checkout/Property.md`
- `plugins/spec-workflow/review-tracker/test/ac13-tlc.sh`
- `plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/unfinished-footer.out`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/unfinished-footer.rc`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/signal-exit.out`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/signal-exit.rc`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/unfinished-clean.out`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/unfinished-clean.rc`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/unfinished-violation.out`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/unfinished-violation.rc`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/clean-nonzero-exit.out`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/clean-nonzero-exit.rc`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/broken-second-rule-violated.out`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/broken-second-rule-violated.rc`

Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh` (check_pin :319-393, classify :239-261, cfg_tool :204-235, run_tlc :174-186, prepare_runner :143-171, resolve_jar :117-141); `plugins/spec-workflow/review-tracker/test/test-tlc-check.sh` (mkmodel :34-38, the expect table :68-90, the file inventories :115-118 and :164-175); `plugins/spec-workflow/review-tracker/test/fixtures/tlc/fake-tlc.sh` (replays a captured .out and exits with its .rc); `plugins/spec-workflow/review-tracker/test/fixtures/tlc/capture.sh` (variants :38-63); `plugins/spec-workflow/review-tracker/test/fixtures/tlc/checkout/Normal.cfg`

Start from `git show ec28eb1 -- plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh plugins/spec-workflow/review-tracker/test/test-tlc-check.sh plugins/spec-workflow/review-tracker/test/fixtures/tlc/README.md`. The object is in this clone. Apply it to the step's files, then make the changes below.

**Taken as they are from ec28eb1:**
- `broken_run` and the per-rule loop over `Broken.<R>.cfg` ("no broken config violates <R>: add Broken.<R>.cfg ...")
- the refusal texts of `cfg_delta` ("differs from Normal.cfg outside its CONSTANTS", "drops the constant <n>", "adds the constant <n>", "is the same as Normal.cfg: it switches no guard off", "changes <N> constants; change exactly one (the guard)")
- the `<pin>: negative control: <rule> <- <config> (constant <name>)` detail line

**Changed from ec28eb1:**
1. **Literal-aware config comparison.** `cfg_tool norm` keeps a double-quoted string token verbatim, internal whitespace included, as one value token. Two values are equal only when their token lists are byte-identical. Example: `Label = "a b"` vs `Label = "a  b"` is a changed constant. A config whose CONSTANT values cannot be tokenized (an unterminated string) is NOT CHECKED: "Broken.cfg: cannot read its CONSTANTS".
2. **A run is decided only when TLC finished, and its exit code agrees.** `classify <out> <rc>`:
   - rc 126 or 127 (the command could not be started) → `error`, reason `TLC could not be started (exit <rc>)`, whatever the output (checked first).
   - rc > 128 other than 150 to 153 and 255 → `error`, reason `TLC was interrupted (exit <rc>)`, whatever the output, empty included (checked second).
   - No output at all → `error`, reason `TLC produced no output` (as today).
   - rc 150 to 153 or 255 (TLC's own parse, semantic and configuration errors) → `error` with its diagnostic, as today: "Parsing or semantic analysis failed. - ...", "TLC threw an unexpected exception. - ...".
   - rc 0 with "Model checking completed. No error has been found." and 0 distinct states → `zero`, reason `TLC explored 0 states` (as today).
   - Otherwise, no `Finished in` line → `error`, reason `TLC did not finish (no "Finished in" line)`.
   - Violated → requires rc 12. Deadlock → requires rc 11. Clean → requires rc 0, "Model checking completed. No error has been found." and at least 1 distinct state.
   - Any other pairing → `error` with reason `TLC output (<kind>) and exit <rc> disagree`.

   This applies to the normal, witness and every broken run. Existing assertions that change, each with its new expectation:
   - the `-continue` expect row (test-tlc-check.sh:85) → exit 2, 1 run, `'^P-3\.1: NOT CHECKED \(normal config: TLC output \(violated\) and exit 0 disagree\)$'`, no path argument
   - "...and holds nowhere in the output" (`check ... "VIOLATED"`) → `lacks "...VIOLATED is never claimed" "VIOLATED" "$OUT"`
   - "...only the first counterexample is printed" → `is "...no counterexample is printed" 0` (count of `^State 1: `)
   - "the -continue fixture really is that shape", "...and exits 0" and "...no line says holds" are unchanged (they describe the fixture or still hold)
   - "a TLC_CMD that cannot run is not checked" (TLC_CMD=/nonexistent/tlc, ec28eb1 test :253-255) → `'^P-3\.1: NOT CHECKED \(normal config: TLC could not be started \(exit 127\)\)$'`, still exit 2
   - ec28eb1's section 10 "No error has been found counts only when TLC exited 0" rows (its test-tlc-check.sh:588-591):
     - "a clean normal run that exits 1" → `'^P-3\.1: NOT CHECKED \(normal config: TLC output \(clean\) and exit 1 disagree\)$'`
     - "a clean normal run that exits 143 (killed)" → `'^P-3\.1: NOT CHECKED \(normal config: TLC was interrupted \(exit 143\)\)$'`
     - "a clean witness run that exits 1" → `'^P-3\.1: NOT CHECKED \(witness never reached: TLC output \(clean\) and exit 1 disagree\)$'`
     - "a clean broken run that exits 1" → `'^P-3\.1: NOT CHECKED \(broken config: TLC output \(clean\) and exit 1 disagree\)$'`
     - their exit codes and run counts (2 1, 2 1, 2 2, 2 3) and the two fixture checks after them are unchanged
   - unchanged, because their fixtures already pair (rc 12 with a violation and a footer): "VIOLATED and not checked: exit 1", "VIOLATED and holds: exit 1", "...and VIOLATED there: exit 1", and the shell-error case (exit 2, the runner itself fails)
   - the section-8 java/docker resolution cases (`lrun FAKE_JAVA_RC=1`, `FAKE_DOCKER_RC=1`, `FAKE_IMAGE_RC=1`, `FAKE_PULL_RC=1`) are runner resolution, not classification, and keep their outcomes; only their checker-line assertions change (change 4).
   - Every other existing expect row keeps its outcome and reason (empty output, zero states, parse error, config error, deadlocks, witness, other rule). The SYNTHETIC 60-state trace case (test-tlc-check.sh:255-285) gains a genuine `Finished in` footer and rc 12, so it stays VIOLATED. ec28eb1's exact assertions on its single `tlc-check: checker ...` line are rewritten for the three identity lines of change 4.
3. **Raw evidence written in place.** When `TLC_EVIDENCE_DIR` is set:
   - Each TLC run writes its combined output straight to `$TLC_EVIDENCE_DIR/<pin>.<run>.out`, opened with noclobber in a subshell around that one redirect only (`(set -C; exec >"$f" 2>&1; ...)`): noclobber never applies to the runner's other temp writes. There is no copy afterwards, so a run killed mid-way leaves its partial output there.
   - After TLC returns, the runner writes `<pin>.<run>.rc`.
   - An existing file of either name → NOT CHECKED "evidence file <name> already exists".
   - Run names are `normal`, `witness`, `broken` and `broken.<R>`.
   - The runner prints `<pin>: evidence <run>` for each run whose two files it wrote. When writing either file fails, it prints `<pin>: evidence <run> not written` instead and carries on; the recorder then blocks (step 2 item 9).
   - `TLC_EVIDENCE_DIR` inside the model directory → NOT CHECKED (TLC_EVIDENCE_DIR is inside the model directory), before any TLC run.
   - Without `TLC_EVIDENCE_DIR`, output goes to the temp dir as today.
4. **Checker identity: three anchored detail lines,** printed once when the runner is prepared. `check_pin` calls `prepare_runner` before it prints the pin's `<pin>: model in ..., rule: ...` line (tlc-check.sh:328-329 today print the model line first), so the identity lines always come before the first `<pin>:` line; when preparation fails, the model line is still printed, then the NOT CHECKED line:
   - `tlc-check: checker mode <custom|local|container>`
   - `tlc-check: checker jar sha256 <hex|none> pinned <yes|no> tla2tools <1.7.4|unknown>`. `pinned yes` only when the sha256 equals `TLA_SHA256`, computed for an explicit `TLA2TOOLS_JAR` too. Mode custom prints `none`, `no` and `unknown`.
   - `tlc-check: checker runtime <first line of java -version | image <name> id <docker image id> | custom>`
   - With `TLC_CMD` set, the runner also prints `tlc-check: warning: TLC_CMD replaces TLC; its results are never credited` to stderr.
   - ec28eb1's custom-mode assertions that no `tlc-check: checker` line is printed under `TLC_CMD` are replaced by exact assertions of the three lines: `tlc-check: checker mode custom`, `tlc-check: checker jar sha256 none pinned no tla2tools unknown`, `tlc-check: checker runtime custom`. (The no-java-and-no-docker case keeps its absence assertion: no checker was prepared.)
5. **Safety only.** A Normal.cfg with a `PROPERTY` or `PROPERTIES` directive (comments stripped as `cfg_tool` does) is `NOT CHECKED (Normal.cfg names a temporal PROPERTY: the guard checks safety invariants only)`, before any TLC run.
6. **Fixtures.** Synthetic ones are marked SYNTHETIC in `captured/README.md`:
   - `signal-exit`: pass-normal.out complete, rc 143
   - `unfinished-clean`: pass-normal.out cut before its "Model checking completed" line, rc 0
   - `unfinished-footer`: pass-normal.out with only its `Finished in` line removed (the clean marker and state count kept), rc 0
   - `unfinished-violation`: witness-reached.out cut after the violation and trace, before `Finished in`, rc 12
   - `clean-nonzero-exit`: pass-normal.out, rc 1
   - `broken-second-rule-violated` is real TLC output. `capture.sh only <variant>` first verifies that the jar's sha256 equals the pinned `936a2620…` (else exit 2, nothing written), writes only that variant's two files, never touches another fixture, and prints one receipt line `capture: <variant> jar <sha256> out <sha256 of .out> rc <rc>`. The executor keeps that line, the command and the commit in the session evidence dir. Variant `second_rule` adds `NoRetryWithoutTimeout` to the model with its own guard constant `UseTimeout`, so `Broken.NoRetryWithoutTimeout.cfg` violates it. The existing captured files are unchanged. The no-argument (full) capture keeps working: `record` gains a `direct` form used for `broken-clean`, `broken-other-rule` and `broken-cfg-error`, which the hardened runner refuses before TLC. It runs `record-tlc.sh` in a copy of the variant model with the runner's own Broken-run argument vector (`-workers 1 -metadir states -config Broken.cfg Rules`), so those fixtures stay real TLC output. With `CAPTURE_DRY_RUN=1` it only prints each variant's mode and argument vector and starts nothing (P-3.6).
7. **`fixtures/tlc/checkout/Property.md` is added here** because this step owns the shell inventories that list the model dir's files. It holds:
   - the sentence "For one purchase, the provider records at most one charge across all attempts."
   - `Bounds:` and `Assumptions:` lines in product words
   - `Rules: AtMostOneCharge`

   Every exact file list in test-tlc-check.sh includes it.
8. **test-tlc-check.sh gets a group selector.**
   - `--only <group>` runs only that group's cases. Groups: `delta`, `per-rule`, `finished`, `evidence`, `identity`, `safety`, and `all` (every case; its declared count is the total).
   - With `--only`, the script exits 1 when the group is unknown, or when it ran fewer than the group's declared case count. It prints `<group>: <n> cases run` and the usual `<p> passed, <f> failed` line, and exits 1 when f > 0.
   - Without arguments it runs everything, as today; run-all does not change.
   - `RT_TD` and `RT_RUNNER` stay for mutation runs, but when either is set the script prints `test-tlc-check: overrides in effect: RT_TD=... RT_RUNNER=...` as its first line; tlc-live.sh refuses to start (exit 2) when either is set.
   - Cases that need the real pinned jar (ec28eb1's `TLC_REAL_JAR` download-success block, today printed as SKIP when the jar is absent) form their own group `pinned-jar`, which `all` excludes and does not count. `all` fails if any case it counts prints SKIP. `tlc-live.sh`, which needs the pinned jar anyway, first resolves it the way the runner does (`TLA2TOOLS_JAR`, else the cache path, else the pinned download), checks its sha256 against the pin, then runs `TLC_REAL_JAR=<that path> test-tlc-check.sh --only pinned-jar` and fails if it does not pass.
9b. **Keep the node suite green at this step.** spec-guard.test.mjs's block-comment test (:231-256) adds the active invariants `SameLineGhost` and `NestedTail` with no broken config of their own, so under the adopted per-rule check (ec28eb1's broken_run loop) the runner says NOT CHECKED and its `rc === 0` fails. Step 1 also appends the same active INVARIANT lines (and the same comments) to the test's Broken.cfg, so the config delta still differs only in its one constant, and rewrites the test to assert the recorder exits 2 and its stderr or the runner's last line names `no broken config violates SameLineGhost`, which shows the first active ghost is recognised; it does not prove the commented ones are skipped (only the first uncovered rule is named), so this interim test is weaker until step 2 restores the rule_text check. Step 2 rewrites it again (its Test adaptations).
9. **`test/ac13-tlc.sh`** (new, zsh, run from the repo root) is the one command AC-13 and Verification name, so no shell pipe sits in a plan table cell:
   - first unsets `RT_TD`, `RT_RUNNER`, `RT_SHARDS`, `RT_ONLY`, `TLC_CMD`, `TLA2TOOLS_JAR` and `TLC_FORCE_CONTAINER` (its own `RT_ONLY` comes only from `AC13_RT_ONLY`, for P-13.2), and exits 1 unless the runner path test-tlc-check.sh will use resolves inside `git rev-parse --show-toplevel`
   - runs `zsh plugins/spec-workflow/review-tracker/test/test-tlc-check.sh --only all`; exits 1 if that fails. With `AC13_SKIP_SHARD=1` (test only) it skips this step, so the P-13.2 case inside the shard never re-enters the shard
   - runs `env RT_ONLY=${AC13_RT_ONLY:-tlc-check} zsh plugins/spec-workflow/review-tracker/test/run-all.sh`, captures its stdout and status, prints the output whatever happens, and exits 1 if the status is not 0
   - exits 1 unless that output has a line matching `^tlc-check +ok .* [1-9][0-9]* passed, 0 failed$`, printing `ac13-tlc: no tlc-check ok row with a positive pass count`
   - exits 0 with `ac13-tlc: ok` otherwise

### Step 2. Recorder: append-only evidence attempt, binding, crediting, consistency
Depends on: step 1
Files:
- `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`
- `plugins/spec-workflow/review-tracker/test/guard-record-evidence.test.mjs`
- `plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs`
- `plugins/spec-workflow/review-tracker/test/spec-guard-comment.test.mjs`

Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (checkBuild :44-56, cfgDirectives :106-118, modelWords :120-135, runChecker :167-181, main :183-221, the top-level call :223-229); `plugins/spec-workflow/review-tracker/server/impl.mjs` (final_head / final_heads set at close :6565-6566; repo / repos layout :1387-1396); `plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs` (sandbox :37-71, the fake-checker wrapper)

**Test sandbox layout** (spec-guard.test.mjs, spec-guard-comment.test.mjs, guard-record-evidence.test.mjs). The sandbox root holds two dirs:
- `repo/`: a `git init` repository. It holds a committed `src/app.txt` and `.claude/specs/`, which holds the known-issues file and `demo.guards/<KI>/` (the model dirs, each with Property.md). Commit A is the build head. Commit B, a child of A that changes `src/app.txt`, is the checkout HEAD, so `head` ≠ `build_head`.
- `outside/`: the tracker JSON (`repo` = the repo path, `final_head` = A), the checker wrapper, the marker log and `TMPDIR`.

guard-record's `<specs-dir>` argument is `repo/.claude/specs`.

guard-record, per run:
1. **Direct-execution guard.** `main` runs only when the file is executed directly (`path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)`), so tests can import its exported functions.
2. **Refusals** (exit 3, nothing written, no attempt dir), as today: usage, unreadable or non-JSON tracker, no build of the slug, build not closed `complete`, missing known-issues file or entry.
3. **Attempt dir.** Create `<specs>/<slug>.guards.evidence/<KI-n>/<attempt>/` with a non-recursive `mkdirSync`, so an existing dir throws. `<attempt>` = UTC `YYYYMMDDTHHMMSSZ-<nnn>`, where nnn is the smallest three-digit zero-padded counter (001, 002, ...) whose dir does not yet exist. Attempts are ordered by timestamp, then by the counter's numeric value. A new attempt always sorts after every existing one: when the clock's timestamp is not later than the newest existing attempt's, the new id takes that newest timestamp with the next counter. `GUARD_RECORD_NOW` (an ISO time) replaces the clock for the attempt id and nothing else, and only when `TLC_CMD` is set to a non-empty value (the runner's custom mode, which can never be credited; an empty `TLC_CMD` counts as unset); otherwise it is ignored and the recorder prints `guard-record: GUARD_RECORD_NOW ignored without TLC_CMD` to stderr. Every file in it is created with flag `wx`. guard-record exports `orderAttempts(dirNames)`, which returns attempt dir names in this order, and uses it to choose the next id.
4. **Blocked reasons,** evaluated in this order; the first that fails is the attempt's single reason:
   1. model content
   2. revision
   3. consistency
   4. checker
   5. the runner's NOT CHECKED reason

   This order deliberately swaps the spec's assumed order (checker before consistency): consistency reasons must stay observable through the fake checker, and neither order credits a pass.

   A blocked attempt still writes its result.json. The runner runs unless the model content check failed.
5. **Model content.** Blocked when:
   - the model dir is missing: "model directory <path> not found"
   - Rules.tla, Normal.cfg, Broken.cfg or Property.md is missing: "<file> not found in the model directory"
   - the names on Property.md's `Rules:` line and Normal.cfg's INVARIANTs (read by `cfgDirectives`) differ as sets, in either direction: "Property.md names <X>, which Normal.cfg does not list" or "Normal.cfg names <X>, which Property.md does not list"
   - Property.md lacks a rule sentence (its first non-empty line that is not a heading or a `Key:` line), a non-empty `Bounds:` line or a non-empty `Assumptions:` line: "Property.md lacks <sentence|Bounds|Assumptions>"
   - a credited rule has no `<name> ==` definition in Rules.tla itself: "rule <X> is not defined in Rules.tla"
6. **Revision.**
   - Read from the closed run: `repo` + `final_head`, or `repos[alias].path` + `final_heads[alias]`.
   - Missing or null head → "the build recorded no final head".
   - For each repo: `git rev-parse HEAD`, `git merge-base --is-ancestor <final_head> HEAD`, and `git status --porcelain --untracked-files=all`.
   - Paths under `.claude/specs/` go to `specs_changes` and never block. The first other path → "uncommitted changes outside .claude/specs: <path>".
   - A HEAD that is neither the build head nor a descendant → "HEAD <sha> does not descend from the build head <sha>".
   - In a workspace run every member is checked, in the order of `repos`, and `result.json.repos` lists each with `alias`, `path`, `build_head`, `head`, `dirty_outside_specs` and `specs_changes`. A reason about a member other than a single-repo run's names it: "... in <alias>" appended ("uncommitted changes outside .claude/specs in web: src/app.txt").
7. **Model digest.** A sorted `[{path, sha256}]` of every regular file under the model dir, computed before and after the runner. A difference → consistency "the model changed during the check".
8. **Runner.**
   - Run as `spawnSync("sh", [RUNNER, pin, modelDir])` with `encoding: "buffer"` and `env.TLC_EVIDENCE_DIR=<attempt>/tlc` (created first).
   - Write `runner.stdout` and `runner.stderr` byte-for-byte from the Buffers, plus `runner.json` with `{status, signal}`.
   - Decode stdout only for parsing.
9. **Consistency.** Blocked when:
   - no outcome line → "the checker printed no outcome line"
   - exit and outcome disagree (holds↔0, VIOLATED↔1, NOT CHECKED↔2) → "runner exit <n> disagrees with outcome <x>"
   - a signal → "runner killed by <signal>"
   - for each run the outcome requires (holds: `normal`, `witness`, `broken` and `broken.<R>` for every rule other than the one Broken.cfg violates; VIOLATED: `normal`) and for each `<pin>: evidence <run>` line, `tlc/<pin>.<run>.out` is missing → "raw output missing for <run>", or `.rc` is missing → "exit code missing for <run>"
   - for a holds, any Normal.cfg rule has no `negative control:` line → "no negative control recorded for <rule>"

   This check is exported as `checkRunner({stdout, status, signal}, pin, evidenceDir, rules)`. It returns `{ok, reason}`.
10. **Checker.** For a holds or VIOLATED result only (a NOT CHECKED result keeps the runner's own reason): the identity is read from the three `tlc-check: checker` lines that come before the runner's first `<pin>:` line, and if any of the three appears more than once there, is missing, says `pinned no` or says mode `custom` → "unpinned checker".
11. **result.json** (`wx`). Keys:
    - `schema_version: 1`, `entry`, `slug`, `attempt`, `date` (the local date `YYYY-MM-DD`, as today's `today()`; only the attempt id is UTC)
    - `outcome: pass|failed|blocked`, `reason` (blocked: the blocked reason; failed: the runner's outcome line, e.g. `P-1.1: VIOLATED`; pass: empty)
    - `repos: [{alias, path, build_head, head, specs_changes, dirty_outside_specs}]`
    - `model: [{path, sha256}]`, `model_digest` (the sha256 of the JSON of `model`)
    - `configs` (sha256 per Normal.cfg and each Broken*.cfg)
    - `checker: {mode, jar_sha256, pinned, tla2tools, runtime}`
    - `property: {sha256, sentence, rules: [{name, definition, definition_sha256}]}`. `definition` is the rule's full definition text from Rules.tla: the `<name> ==` line and its indented continuation lines, verbatim.
    - `rule_text` and `bounds` (what `modelWords` returns today, for the section)
    - `negative_controls: [{rule, config, constant}]`, `witness` (the runner's witness actions line), `trace` (for failed: the State lines)
    - `runner: {status, signal}`, `evidence_runs` (the run names reported)
12. **Writing in this step.**
    - A credited pass or failed writes the guards section and Status as today; step 3 replaces this.
    - Blocked writes no section and no Status; step 3 adds that.
    - Exit codes: pass 0, failed 1, blocked 2, refused 3. An unexpected error (an exception other than a refusal) exits 2 with `guard-record: internal error: <message>`, never 1. If it happens while step 3 publishes the section and Status after result.json was written, the message also says `the Status and section may still show the previous result; rerun to republish` (a known issue: publication is two atomic file writes, not one transaction).

**Test adaptations.** spec-guard.test.mjs and spec-guard-comment.test.mjs move to the sandbox layout above.
- Assertions that a TLC_CMD run writes `guarded` or `guard failed` become assertions that the attempt is blocked with reason "unpinned checker", guards.md and the known-issues file are unchanged, and the attempt dir and result.json exist.
- Each replaced assertion keeps its P-id in a comment naming its destination (the P-12.x pins below).
- The block-comment test (ec28eb1's failing 376, failing because its two extra active invariants have no broken config) gets `SameLineGhost ==` and `NestedTail ==` definitions in Rules.tla and a Property.md naming all three rules, so the model content check passes; the attempt is then blocked by the runner (or the unpinned checker), and the test asserts result.json `rule_text` as today's section assertions did. `rule_text`, `bounds` and `property` are recorded for every attempt that passes the model content check, whatever its outcome.

### Step 3. Recorder: guards section and Status derived from the attempt history
Depends on: step 2
Files:
- `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`
- `plugins/spec-workflow/review-tracker/test/guard-record-history.test.mjs`
- `plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs`
- `plugins/spec-workflow/review-tracker/test/spec-guard-comment.test.mjs`
- `plugins/spec-workflow/review-tracker/test/guard-record-evidence.test.mjs`

Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (sectionText :147-153, putSection :156-164, withStatus :69-73, as changed by step 2); `plugins/spec-workflow/review-tracker/test/spec-guard-comment.test.mjs` (:53 matches the old Result line)

1. **Export two pure functions.** `renderSection(id, attempts)` and `nextStatus(currentStatus, attempts, fixSlug)`. `main` orders the attempts with step 2's exported `orderAttempts`. An attempt dir whose result.json cannot be read for any reason (missing, not valid JSON, or an I/O error such as EACCES) is read as a blocked attempt with reason "attempt record unreadable" (never thrown), and its History line is `- <attempt id>: blocked (attempt record unreadable)`, so one broken attempt cannot stop later publications. `main` builds the new section text and the new Status before writing either, and writes the known-issues Status first, so a failure between the two writes leaves a demoted Status, never a stale `guarded`. `attempts` are the entry's result.json objects, ordered by timestamp, then by the counter's numeric value (step 2 item 3).
2. **After result.json is written,** `main` reads every `result.json` under `<slug>.guards.evidence/<KI-n>/`. It writes the section from `renderSection` and the Status from `nextStatus` for every outcome, blocked included, with the existing atomic writers, leaving every other row and section byte-identical.
3. **Binding equality.** Two attempts have the same binding when these are equal:
   - each repo's `build_head` and `head`
   - `model_digest`
   - `configs`
   - the whole `checker` object (`mode`, `jar_sha256`, `pinned`, `tla2tools`, `runtime`)
   - `property.sha256`
4. **History labels.** An earlier pass is:
   - **stale** when any later attempt is not a pass, or is a pass under a different binding
   - **superseded** when every later attempt is a pass under the same binding

   The latest attempt is never labelled.
5. **renderSection** writes:
   - `## <KI-n>`, `- Entry: <KI-n>`, `- Property: <property.sentence>`
   - `- Rule: <rule_text>` and `- Bounds:` (as today, from the latest attempt)
   - `- Checks: safety invariant(s) within the stated bounds; a pass does not establish liveness`
   - `- Current result: <pass|failed|blocked>`, plus `- Reason: <reason>` for blocked, and `- Date: <date>`
   - `- Binding:`
     - build head and HEAD per repo
     - `model <model_digest>`, `Normal.cfg <sha>`
     - `checker <jar_sha256> pinned <yes|no> tla2tools <v>`
     - `property <sha>`
   - `- Negative controls:` one `<rule> <- <config> (constant <name>)` per rule
   - `- Evidence: <slug>.guards.evidence/<KI-n>/<attempt>`
   - `- Trace:` fenced, for failed
   - `- History:` one line per earlier attempt: `<attempt> <outcome>[ stale| superseded]`
6. **nextStatus:**
   - latest pass (always credited: a pass outcome exists only for a pinned checker) → `guarded <date>`
   - latest failed → `guard failed <date>: <fixSlug>`
   - latest blocked while `currentStatus` starts with `guarded ` → `guard blocked <date> (last pass <D>)`. D is the date of the newest pass attempt, or, when the history has no pass, the date in `currentStatus` (an entry guarded before this change has no evidence).
   - latest blocked otherwise → `currentStatus` unchanged
7. **Tests.**
   - guard-record-history.test.mjs imports the two functions (seam: synthetic result.json, no crediting involved).
   - It also runs guard-record as a CLI on the step-2 sandbox with the fake checker, for the recorder-level blocked paths and the recheck sequences. In those, an earlier credited attempt is planted as a result.json fixture in the evidence dir, and the Status cell is set to `guarded 2026-11-01`.
   - spec-guard.test.mjs, spec-guard-comment.test.mjs and guard-record-evidence.test.mjs change only where the section format (`- Current result:`) or the new blocked section makes their step-2 assertions wrong. The P-15.6 text match on tlc-live.sh is left to step 5.

### Step 4. Method and skill text, Status lists
Depends on: step 1, step 2, step 3
Files:
- `plugins/spec-workflow/skills/spec-guard/property-checks.md`
- `plugins/spec-workflow/skills/spec-guard/SKILL.md`
- `plugins/spec-workflow/skills/spec-deep-dive/SKILL.md`
- `docs/how-it-works.md`
- `plugins/spec-workflow/skills/spec-flow/SKILL.md`
- `plugins/spec-workflow/review-tracker/test/spec-guard-docs.test.mjs`

Builds on: `plugins/spec-workflow/skills/spec-guard/property-checks.md` (:18, :30, :38, the example); `plugins/spec-workflow/skills/spec-guard/SKILL.md` (the result table); `plugins/spec-workflow/skills/spec-deep-dive/SKILL.md` (:115 Status values); `docs/how-it-works.md` (:100-101); `plugins/spec-workflow/review-tracker/test/fixtures/tlc/checkout/Checkout.tla` (Finished, a terminal-gated stutter)

**property-checks.md:**
- Replace line 18 with how a result is bound (revision, model and config digests, pinned checker, Property.md) and where the attempt history lives.
- Add `Property.md` and `Broken.<R>.cfg` to the file table, and state the enforced one-constant rule.
- Replace "A run that ends needs ... `Idle == UNCHANGED vars`" with a terminal-gated stutter: the example uses `Done == /\ done /\ UNCHANGED vars` in `Next`. Add the sentence "An unconditional `UNCHANGED vars` step hides deadlocks: TLC can no longer report a state where nothing useful can happen."
- Add "A pass establishes the safety invariants within the bounds. It does not establish liveness, and PROPERTY directives are refused." and "Gate the stutter on a terminal state: use a `Done` step."
- Rewrite the result section as pass, failed and blocked, with the reasons.

**SKILL.md:**
- The result table gets a blocked row: exit 2; section with result blocked; Status `guard blocked <date> (last pass <date>)` after a pass, else unchanged. Model-content problems are listed as blocked.
- Step 2 of the skill tells the drafter to write Property.md with the operator's agreed sentence.

**spec-deep-dive SKILL.md:115, spec-flow SKILL.md:201 (its Status list) and docs/how-it-works.md** list `guard blocked <date> (last pass <date>)`.

**spec-guard-docs.test.mjs:**
- Text assertions on those five files (property-checks.md, both spec-guard and spec-deep-dive SKILL.md files, spec-flow SKILL.md, docs/how-it-works.md).
- P-11.4's renderer case: it imports `renderSection` from guard-record.mjs (step 3's export).
- Two runner cases through the fake (`TLC_CMD` = `fixtures/tlc/fake-tlc.sh`): Normal.cfg plus `PROPERTY Live`, and plus `PROPERTIES Live`. Both exit 2 with the step-1 reason and make no TLC call.

### Step 5. Live proof with the pinned TLC
Depends on: step 1, step 2, step 3
Files:
- `plugins/spec-workflow/review-tracker/test/tlc-live.sh`
- `plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/two-rule/Rules.tla`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/two-rule/Checkout2.tla`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/two-rule/Normal.cfg`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/two-rule/Broken.cfg`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/two-rule/Broken.NoRetryWithoutTimeout.cfg`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/two-rule/Property.md`

Builds on: `plugins/spec-workflow/review-tracker/test/tlc-live.sh` (recording section :55-77); `plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs` (P-15.6 :190-201); `plugins/spec-workflow/review-tracker/test/fixtures/tlc/checkout/Checkout.tla`; `plugins/spec-workflow/review-tracker/test/fixtures/tlc/checkout/Rules.tla`

The one-argument copy inventory (`tlc-live.sh:41-45`) adds Property.md, which step 1 added to the checkout fixture.

**Layout.** The live recording uses `$W/repo` (a `git init` repo) and `$W/outside`:
- In `$W/repo`: `src/app.txt` committed, and `.claude/specs/` holding `live.known-issues.md` and `live.guards/<KI>/` (copies of the checkout or two-rule model).
- In `$W/outside`: the tracker, with `repo` = `$W/repo` and `final_head` = the build-head commit.

**Scenarios.** Entries: (a)=KI-1, (b)=KI-2, (c)=KI-1 again, (d)=KI-4 (three runs: a pass, an unchanged rerun, a rerun after a Checkout.tla comment edit), (e)=KI-5, (f)=KI-6, (g)=KI-7, (h)=KI-8; KI-3 is listed in `live.known-issues.md` and never checked; before scenario (a) the script writes a `## KI-3` section into the live guards.md and records the sha256 of KI-3's row and of that section. Each scenario is one entry, run with real TLC and no `TLC_CMD`, and prints `LIVE <id> ok` when its assertions pass. The script fails unless all eight lines print.
- (a) the checkout model as is. Under `FORCE_CONTAINER=1`, before cleanup the script prints scenario (a)'s `checker.mode`, `checker.runtime` and `checker.pinned` from its result.json, and the image id from its own `docker image inspect --format '{{.Id}}' <name>`, on lines starting `LIVE a docker:`, so the by-hand Docker receipt keeps the evidence.
- (b) its Normal.cfg replaced by Broken.cfg's content, with fix slug `live-custom`
- (c) on (a)'s entry: Property.md removed, then rechecked
- (d) on a new entry: pass, then a comment edit in that entry's Checkout.tla, then a recheck
- (e) on a new entry: pass, then an uncommitted edit to `src/app.txt` and a recheck, then `git checkout src/app.txt`
- (f) the two-rule model
- (g) on a new entry: pass, then Normal.cfg replaced by Broken.cfg's content, then a recheck
- (h) on a new entry: pass, then `MaxAttempts = 1` in Normal.cfg (witness unreachable), then a recheck

P-15.6 in spec-guard.test.mjs is updated to match the new tlc-live.sh layout and scenario lines.

**fixtures/tlc/two-rule/:**
- The checkout model plus `NoRetryWithoutTimeout`, guarded by its own constant.
- `Broken.cfg` switches off only `UseKey`.
- `Broken.NoRetryWithoutTimeout.cfg` switches off only the second guard.
- `Property.md` lists both rules.

### Step 6. Recorder: write-ahead publication, so no failed or interrupted recording leaves an earlier `guarded` on show
Depends on: step 3
Files:
- `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`
- `plugins/spec-workflow/review-tracker/test/guard-record-history.test.mjs`
- `plugins/spec-workflow/review-tracker/test/guard-record-evidence.test.mjs`
- `plugins/spec-workflow/review-tracker/test/guard-record-lock-entry-failure.test.mjs`
- `plugins/spec-workflow/review-tracker/test/guard-record-unreadable-lock.test.mjs`
- `plugins/spec-workflow/review-tracker/test/guard-record-abandoned-lock.test.mjs`
- `plugins/spec-workflow/review-tracker/test/guard-record-guards-read-recovery.test.mjs`
- `plugins/spec-workflow/review-tracker/test/guard-record-expired-writer.test.mjs`
- `plugins/spec-workflow/review-tracker/test/guard-record-overlapping-markers.test.mjs`

Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` as merged at d0020b7 (acquireLock :368-405, the publication block :745-840, publishAttempts :849-864).

Closes KI-35 and KI-2. Rule: the displayed Status and section never claim more than the entry's latest attempt. A recording that has created an attempt can fail or be interrupted at any point and still leave the entry showing a non-pass.

**Order of one recording**, after every refusal check (D11 refusals are unchanged: exit 3, nothing written):
1. Take the publication lock (step 7 adds the stale-lock rule).
2. Write ahead. First derive the Status from the entry's existing history plus the pending attempt and write it, so a `guarded` Status is demoted before anything else can fail. This also repairs a stale `guarded` inherited from d0020b7, where a newer incomplete or blocked attempt sits behind an old pass. Then read and validate the guards file, and publish the entry as if its latest attempt were a blocked attempt with the planned attempt id and the reason `recheck <attempt> in progress since <ISO time>; if this stays, the recorder was interrupted`. The Status goes first, so a `guarded` Status becomes `guard blocked <today> (last pass <date>)`. Any other Status stays (D2). Then the section shows `- Current result: blocked` with that reason.
3. Create the attempt dir and run the runner. Before result.json is finalized, do every read the final publication needs (the known-issues file and the guards file). If any of those reads fails, result.json is saved as blocked with the error as its reason. Then write result.json and publish from the full history as today.
4. Release the lock.

**Not recorded.** If step 1 or step 2 fails, nothing is recorded: no attempt dir is created and the lock is released if this process holds it. The recorder exits 2 and prints `guard-record: not recorded: <reason>; no attempt was recorded`. This covers a live or unreadable lock, a guards-file read or validation fault, and a known-issues read or write error. The entry's latest attempt is then still the earlier one. If the Status write of step 2 succeeded, the Status is already demoted. When the lock cannot be taken, nothing is written: a live holder publishes itself, and an unreadable lock is the operator's to delete (step 7). An inherited stale display is repaired by the next recording that gets the lock.
- If only the Status write of step 2 succeeded, the demoted Status stays. That is a non-pass display over a pass, which is allowed.

**After the attempt dir exists**, an error in the publication reads (step 3) records the attempt as blocked with the error as its reason. KI-35's "saved as failed without the error" is gone. Errors that KI-16 and KI-25 describe (the model dir vanishing mid-run, an unreadable symlink target) are out of scope and keep their current handling, except that the write-ahead display already shows a non-pass. A failed final publication leaves the write-ahead display (blocked) or a demoted Status, never `guarded` over a non-pass. A final publication of a credited pass that fails after the Status write may show `guarded <today>` with a blocked section, which is allowed.

**Tests to change**, each keeping its scenario, with the new expectation:
- `guard-record-lock-entry-failure.test.mjs`: each lock-entry failure now saves no attempt (`results.length` 0), exits 2, prints the `not recorded` line, and leaves both files byte-identical.
- `guard-record-unreadable-lock.test.mjs`: the unreadable lock saves no attempt, and the Status stays `guarded 2026-11-01` while the lock is there. Once the lock is deleted, the retry records and demotes as today.
- `guard-record-abandoned-lock.test.mjs`: a recorder that dies while taking the lock leaves no attempt; the remaining assertions stand.
- `guard-record-guards-read-recovery.test.mjs`: a transient guards read error during write-ahead saves no attempt, and the next recheck records one blocked attempt and publishes (`["blocked"]`).
- `guard-record-abandoned-lock.test.mjs` (also): the retry against the empty lock saves no attempt either. The manual-removal recovery check stays.
- `guard-record-guards-read-recovery.test.mjs` (also): assert the first run's read error and that no new attempt exists before the retry.
- `guard-record-expired-writer.test.mjs`: unchanged (its holder is released within the wait).
- `guard-record-overlapping-markers.test.mjs`: a marker-validation error at write-ahead saves no attempt and still demotes the Status (the step 2 Status write comes first). The neighbouring section's byte check stays.
- `guard-record-history.test.mjs`: the write-failure hook case (around :648) fires at write-ahead now, and the malformed-marker cases (around :744) expect no saved attempt plus a demoted Status. Each keeps its scenario.
- Every change above is named in the commit message.

**CLI test seam.** P-8.7 and P-8.8 run the recorder's `main` through a test-only Node preload (`--import`) that stubs the runner subprocess result and injects one filesystem fault after the checker has run. The preload is honoured only when `TLC_CMD` is set (custom mode, never credited). Each test asserts that the fault fired, and plants the old pass section explicitly.

**P-7.6.** A test titled `P-7.6 …` in `guard-record-evidence.test.mjs` proves pin P-7.6 as written: no `TLC_CMD`, a fake `java` on PATH, `TLA2TOOLS_JAR` at a file whose sha256 is not the pinned one, and the fake java replaying a pass. The result is blocked with reason exactly `unpinned checker`, and result.json's `checker.pinned` is false.

### Step 7. Recorder: a lock whose holder process is gone is removed
Depends on: step 6
Files:
- `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`
- `plugins/spec-workflow/review-tracker/test/guard-record-history.test.mjs`
- `plugins/spec-workflow/review-tracker/test/guard-record-abandoned-lock.test.mjs`

Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (acquireLock, as changed by step 6).

Closes KI-27 (it reverses the earlier "a crashed recorder's lock is deleted by hand" ruling only for a lock whose holder is known to be gone).

**The rule.** When the lock exists and its holder record parses, and the recorded pid is neither this process nor a running process (`process.kill(pid, 0)` fails with ESRCH), the recorder removes that lock and takes it.
- **Never a live holder:** it never removes a lock whose pid is running, whatever the recorded start time. A live holder past `LOCK_WAIT_MS` is `not recorded` (step 6).
- **Never by age.**
- **Unparseable records:** a holder record that cannot be parsed (for example, empty after a crash during creation) is left for the operator, as today. Because step 6 takes the lock before any attempt exists, such a crash leaves no attempt and a true display.
- **Removal is serialized.** Removal happens only while holding a second exclusive lock, `<lock>.reclaim`, created with O_EXCL and holding this process's holder record. Under it, the recorder re-reads the canonical lock and unlinks it only if its bytes still equal the dead holder's record; then it releases the reclaim lock and retries the acquisition. While the stale canonical lock exists, no creator can replace it (O_EXCL), and every remover holds the reclaim lock, so the re-read and the unlink see the same file. A reclaim lock that already exists means `not recorded`; a reclaim lock left by a crash is the operator's to delete, and the message names it. No rename is used.
- **Logging:** the removal is logged on stderr: `guard-record: removed stale publication lock of pid <pid> (not running)`.

## Critical files
- `plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh` (step 1 only)
- `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (step 2 then step 3, serialized by Depends on)
- `plugins/spec-workflow/skills/spec-guard/property-checks.md` (step 4)

## Reused utilities
- ec28eb1: `broken_run`, the per-rule loop, `cfg_delta`'s refusal texts.
- The runner's existing `first_irregular`, `private_copy`, `path_tool`.
- guard-record's existing `cfgDirectives`, `stripComments`, `modelWords`, `writeAtomic`, `findRow`, `withStatus`, `fence`.
- The fake checker `fixtures/tlc/fake-tlc.sh` (replays `.out` and `.rc`).

## AC trace
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 2, 3, 5 | [behavioral_test][new] `env -u RT_TD -u RT_RUNNER -u TLC_CMD -u TLA2TOOLS_JAR -u TLC_FORCE_CONTAINER node --test plugins/spec-workflow/review-tracker/test/guard-record-evidence.test.mjs plugins/spec-workflow/review-tracker/test/guard-record-history.test.mjs && env -u RT_TD -u RT_RUNNER -u TLC_CMD zsh plugins/spec-workflow/review-tracker/test/tlc-live.sh` |
| AC-2 | 1 | [behavioral_test][new] `env -u RT_TD -u RT_RUNNER -u TLC_CMD -u TLA2TOOLS_JAR zsh plugins/spec-workflow/review-tracker/test/test-tlc-check.sh --only delta` |
| AC-3 | 1 | [behavioral_test][new] `env -u RT_TD -u RT_RUNNER -u TLC_CMD -u TLA2TOOLS_JAR zsh plugins/spec-workflow/review-tracker/test/test-tlc-check.sh --only per-rule` |
| AC-4 | 1 | [regression_check][existing] `env -u RT_TD -u RT_RUNNER -u TLC_CMD -u TLA2TOOLS_JAR zsh plugins/spec-workflow/review-tracker/test/test-tlc-check.sh --only all` |
| AC-5 | 2 | [behavioral_test][new] `env -u RT_TD -u RT_RUNNER -u TLC_CMD -u TLA2TOOLS_JAR -u TLC_FORCE_CONTAINER node --test plugins/spec-workflow/review-tracker/test/guard-record-evidence.test.mjs` |
| AC-6 | 2, 3 | [behavioral_test][new] `env -u RT_TD -u RT_RUNNER -u TLC_CMD -u TLA2TOOLS_JAR -u TLC_FORCE_CONTAINER node --test plugins/spec-workflow/review-tracker/test/guard-record-evidence.test.mjs plugins/spec-workflow/review-tracker/test/guard-record-history.test.mjs` |
| AC-7 | 3, 5, 6 | [behavioral_test][new] `env -u RT_TD -u RT_RUNNER -u TLC_CMD -u TLA2TOOLS_JAR -u TLC_FORCE_CONTAINER node --test plugins/spec-workflow/review-tracker/test/guard-record-history.test.mjs && env -u RT_TD -u RT_RUNNER -u TLC_CMD zsh plugins/spec-workflow/review-tracker/test/tlc-live.sh` |
| AC-8 | 3, 5, 6, 7 | [behavioral_test][new] `env -u RT_TD -u RT_RUNNER -u TLC_CMD -u TLA2TOOLS_JAR -u TLC_FORCE_CONTAINER node --test plugins/spec-workflow/review-tracker/test/guard-record-history.test.mjs && env -u RT_TD -u RT_RUNNER -u TLC_CMD zsh plugins/spec-workflow/review-tracker/test/tlc-live.sh` |
| AC-9 | 5 | [behavioral_test][new] `env -u RT_TD -u RT_RUNNER -u TLC_CMD zsh plugins/spec-workflow/review-tracker/test/tlc-live.sh` |
| AC-10 | 2, 3, 5 | [behavioral_test][new] `env -u RT_TD -u RT_RUNNER -u TLC_CMD -u TLA2TOOLS_JAR -u TLC_FORCE_CONTAINER node --test plugins/spec-workflow/review-tracker/test/guard-record-evidence.test.mjs plugins/spec-workflow/review-tracker/test/guard-record-history.test.mjs && env -u RT_TD -u RT_RUNNER -u TLC_CMD zsh plugins/spec-workflow/review-tracker/test/tlc-live.sh` |
| AC-11 | 4 | [behavioral_test][new] `env -u RT_TD -u RT_RUNNER -u TLC_CMD -u TLA2TOOLS_JAR -u TLC_FORCE_CONTAINER node --test plugins/spec-workflow/review-tracker/test/spec-guard-docs.test.mjs` |
| AC-12 | 3, 5 | [regression_check][existing] `env -u RT_TD -u RT_RUNNER -u TLC_CMD -u TLA2TOOLS_JAR -u TLC_FORCE_CONTAINER node --test plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs plugins/spec-workflow/review-tracker/test/spec-guard-comment.test.mjs plugins/spec-workflow/review-tracker/test/guard-record-history.test.mjs && env -u RT_TD -u RT_RUNNER -u TLC_CMD zsh plugins/spec-workflow/review-tracker/test/tlc-live.sh` |
| AC-13 | 1, 2, 3, 4, 5, 6, 7 | [regression_check][existing] `zsh plugins/spec-workflow/review-tracker/test/ac13-tlc.sh && env -u RT_TD -u RT_RUNNER -u TLC_CMD -u TLA2TOOLS_JAR -u TLC_FORCE_CONTAINER node --test plugins/spec-workflow/review-tracker/test/*.test.mjs` |

## Pins
Where a pin asserts both an attempt's evidence (result.json, attempt dir, reason) and its publication (Status, section), the evidence half is a step 2 test in guard-record-evidence.test.mjs and the publication half is a step 3 CLI test in guard-record-history.test.mjs. This applies to P-10.4, P-10.6, P-10.8, P-7.11 and P-6.5. ACs whose spec text requires live proof (AC-1, AC-7, AC-8, AC-10, AC-12) run tlc-live.sh in their check, after step 5.

- P-1.1 With the fake checker replaying pass-normal, witness-reached and broken-violated in the step-2 sandbox, `<attempt>/result.json` has: `schema_version` 1; `repos[0].build_head` = commit A and `repos[0].head` = commit B (they differ); `dirty_outside_specs` false, and `specs_changes` listing the guards files; `model` listing Rules.tla, Normal.cfg, Broken.cfg, Checkout.tla and Property.md with sha256 equal to `crypto.createHash("sha256")` of each file, computed in the test; `configs["Normal.cfg"]` and `configs["Broken.cfg"]` computed the same way; `checker` = `{mode: "custom", jar_sha256: null, pinned: false, tla2tools: null, runtime: "custom"}`; `property.sha256` = the test's own hash of Property.md; `model_digest` = the test's own sha256 of `JSON.stringify` of the model list sorted by path (`[{path, sha256}]`, the canonical form step 2 item 11 names); `property.rules[0].definition_sha256` = the test's own sha256 of the `AtMostOneCharge ==` line from Rules.tla
- P-1.2 Rules.tla's AtMostOneCharge definition replaced by a two-line definition with the same name (`AtMostOneCharge ==` then an indented `charges <= 2`) → `property.rules[0].definition` holds both lines, and `definition_sha256` equals the test's own sha256 of those two lines and differs from P-1.1's.
- P-1.4 A fake-checker model with Normal.cfg naming AtMostOneCharge and NoRetryWithoutTimeout, a `Broken.NoRetryWithoutTimeout.cfg` and a matching Property.md → `configs["Broken.NoRetryWithoutTimeout.cfg"]` equals the test's own sha256 of that file.
- P-1.5 A workspace tracker run with `repos` {api, web} (two sandbox git repos, distinct paths) and `final_heads` for both, api clean at its build head and web clean at a commit descending from its build head (so web's `head` differs from its `build_head`) → `result.json.repos` has two entries whose `alias`, `path`, `build_head` and `head` equal the test's own values for each, and both have `dirty_outside_specs` false. Then an untracked `src/new.txt` in web only → blocked "uncommitted changes outside .claude/specs in web: src/new.txt", with result.json's web entry `dirty_outside_specs` true and api's false; and web's HEAD on an orphan commit (api clean) → blocked "HEAD <sha> does not descend from the build head <sha> in web".
- P-1.3 A tracker run closed `complete` with no `final_head` → exit 2, `outcome` blocked, reason "the build recorded no final head".
- P-2.1 `--only delta`: a Broken.cfg changing `UseKey` and `MaxAttempts` → `NOT CHECKED (broken config: Broken.cfg changes 2 constants; change exactly one (the guard))`, exit 2. The fake log shows no broken run.
- P-2.2 A Broken.cfg with an extra `CONSTRAINT` line → NOT CHECKED containing "differs from Normal.cfg outside its CONSTANTS", no broken run.
- P-2.3 A Broken.cfg identical to Normal.cfg apart from comments → NOT CHECKED containing "is the same as Normal.cfg: it switches no guard off".
- P-2.4 A Broken.cfg that adds or drops a constant → NOT CHECKED naming "adds the constant <name>" or "drops the constant <name>".
- P-2.5 Normal.cfg with `Label = "a b"` and Broken.cfg with `UseKey = FALSE` and `Label = "a  b"` → NOT CHECKED containing "changes 2 constants". With only `UseKey = FALSE` changed → holds, with `negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)`.
- P-2.7 With the two-rule model of P-3.1, a `Broken.NoRetryWithoutTimeout.cfg` that changes `UseTimeout` and `MaxAttempts` → `NOT CHECKED (Broken.NoRetryWithoutTimeout.cfg: Broken.NoRetryWithoutTimeout.cfg changes 2 constants; change exactly one (the guard))` (ec28eb1's `$bl: $bcfg <reason>` form, kept), exit 2, and the fake log shows no `broken.NoRetryWithoutTimeout` run. A `Broken.NoRetryWithoutTimeout.cfg` with an extra `CONSTRAINT` line → NOT CHECKED containing "Broken.NoRetryWithoutTimeout.cfg differs from Normal.cfg outside its CONSTANTS".
- P-2.6 `--only delta` prints `delta: <n> cases run` with n ≥ 9, one case per input config: P-2.1, P-2.2 and P-2.3 one each; P-2.4, P-2.5 and P-2.7 two each. `--only nosuch` exits 1.
- P-3.1 `--only per-rule`: Normal.cfg with INVARIANTS `AtMostOneCharge` and `NoRetryWithoutTimeout`, Broken.cfg violating only `AtMostOneCharge`, no `Broken.NoRetryWithoutTimeout.cfg` → `NOT CHECKED (no broken config violates NoRetryWithoutTimeout: add Broken.NoRetryWithoutTimeout.cfg ...)`, exit 2.
- P-3.2 The same with `Broken.NoRetryWithoutTimeout.cfg` replaying `broken-second-rule-violated` → `holds`, exit 0, and exactly two `negative control:` lines: `AtMostOneCharge <- Broken.cfg (constant UseKey)` and `NoRetryWithoutTimeout <- Broken.NoRetryWithoutTimeout.cfg (constant UseTimeout)`.
- P-3.3 A `Broken.NoRetryWithoutTimeout.cfg` whose run violates `AtMostOneCharge` → NOT CHECKED containing "violates AtMostOneCharge, not NoRetryWithoutTimeout".
- P-3.4 `--only per-rule` prints `per-rule: <n> cases run` with n ≥ 3.
- P-3.6 `CAPTURE_DRY_RUN=1 sh capture.sh` (no jar needed, TLC never started) prints one `<fixture> <through-runner|direct> <argv>` line per variant; `broken-clean`, `broken-other-rule` and `broken-cfg-error` print `direct -workers 1 -metadir states -config Broken.cfg Rules`, every other variant prints `through-runner`, and no file under `captured/` changes. (`--only identity` group, test-tlc-check.sh)
- P-3.5 `capture.sh only second_rule` with `TLA2TOOLS_JAR` pointing at a file whose sha256 is not the pinned one → exit 2, and no file under `captured/` changes. (`--only identity` group, test-tlc-check.sh)
- P-4.2 `--only identity`: in a holds run with the fake checker and in a local-mode run with fake java, the three `tlc-check: checker` lines appear exactly once each, all before the first line starting `P-3.1:`.
- P-4.1 witness-unreached → `NOT CHECKED (witness never reached: ...)`, exit 2 (existing case kept).
- P-5.1 Through guard-record (fake checker): a normal run replaying `clean-nonzero-exit` → blocked. `runner.stdout` holds `NOT CHECKED (normal config: TLC output (clean) and exit 1 disagree)`; result.json `reason` is that runner reason.
- P-5.2 `signal-exit` on the normal run → blocked, reason containing "TLC was interrupted (exit 143)"; an empty output with rc 143 (synthesized at test time) → the same reason, not "TLC produced no output". `unfinished-clean` → "TLC did not finish". `unfinished-footer` (clean marker and states present, no footer, rc 0) → exactly `TLC did not finish (no "Finished in" line)` in the normal-config reason. `unfinished-violation` on the witness run → blocked, reason containing "witness never reached" and "did not finish" (an incomplete witness never counts). `unfinished-violation` on the broken run → reason containing "broken config" and "did not finish".
- P-5.7 (fixtures synthesized at test time with the existing `synth` helper, no new captured files) Complete witness-reached.out replayed with rc 1 on the witness run → blocked, reason containing "witness never reached: TLC output (violated) and exit 1 disagree"; complete broken-violated.out replayed with rc 1 on the broken run → blocked, reason containing "broken config: TLC output (violated) and exit 1 disagree". Neither prints `holds`.
- P-5.3 A fake TLC that sends SIGKILL to the runner itself, not to one of its subshells: it walks up `ps -o ppid=` from its own pid and kills the outermost process whose command line contains `tlc-check.sh` (the one whose parent's command line does not), failing the test if it reaches pid 1 first → exit 2, blocked, reason "runner killed by SIGKILL". The fake writes the first 512 bytes of pass-normal.out, then kills: `tlc/P-1.1.normal.out` is exactly those 512 bytes, and `runner.json` is `{status: null, signal: "SIGKILL"}`.
- P-5.4 `checkRunner`: stdout ending `P-1.1: holds` with status 2 → `{ok: false, reason: "runner exit 2 disagrees with outcome holds"}`; no outcome line → "the checker printed no outcome line"; a holds whose stdout lacks a `negative control:` line for a Normal.cfg rule → "no negative control recorded for <rule>"
- P-5.5 A fake TLC wrapper that, on the broken run, deletes `$TLC_EVIDENCE_DIR/P-1.1.witness.out` → blocked "raw output missing for witness". A second wrapper deletes `P-1.1.witness.rc` → blocked "exit code missing for witness". In both, the reason is the consistency reason, not "unpinned checker" (consistency precedes checker).
- P-5.6 A wrapper around the fake that, when called for the broken run, creates a directory at `$TLC_EVIDENCE_DIR/P-1.1.broken.rc` before replaying (the .rc write then fails for any user, root included) → runner.stdout has `P-1.1: evidence broken not written`, and the attempt is blocked "exit code missing for broken".
- P-6.1 Two attempts on the same entry create two distinct attempt dirs. Every file of the first has the same bytes (sha256) and mtime after the second as before it.
- P-6.2 For a holds run through the fake: `tlc/P-1.1.normal.out`, `.witness.out` and `.broken.out` are byte-identical to the fixture `.out` files the fake replayed; with the two-rule fake model of P-1.4, `tlc/P-1.1.broken.NoRetryWithoutTimeout.out` is byte-identical to `broken-second-rule-violated.out` and its `.rc` holds 12; each `.rc` holds its fixture's rc; `runner.stdout` and `runner.stderr` are byte-identical to what a direct `sh tlc-check.sh` prints with the same env except a fresh, empty `TLC_EVIDENCE_DIR`, and `runner.stderr` is non-empty (it holds the TLC_CMD warning line); `runner.json` is `{status: 0, signal: null}`
- P-6.7 The P-6.2 byte and status comparisons repeated for a VIOLATED attempt (normal replaying `normal-violated`: `tlc/P-1.1.normal.out` byte-identical, `.rc` 12, `runner.json` `{status: 1, signal: null}`) and a witness-unreached attempt (normal and witness runs byte-identical, `runner.json` `{status: 2, signal: null}`); runner.stdout and runner.stderr byte-identical to the direct runs.
- P-6.4 With `GUARD_RECORD_NOW` fixed (and `TLC_CMD` set), eleven attempts on one entry create dirs `-001` to `-011`, and the exported `orderAttempts` returns `-011` last.
- P-6.5 Evidence half (step 2, guard-record-evidence.test.mjs): with a planted attempt dir `20991231T000000Z-001` (a timestamp after the clock), a recording through the fake creates `20991231T000000Z-002` and `orderAttempts` returns it last. Publication half (step 3, guard-record-history.test.mjs): with that dir holding a credited pass and Status `guarded 2026-11-01`, the recheck gives Status `guard blocked <today> (last pass 2026-11-01)` and section `- Current result: blocked`.
- P-6.6 `GUARD_RECORD_NOW` set with no `TLC_CMD`, and again with `TLC_CMD=''` (fake `java` on PATH, `TLA2TOOLS_JAR` at a sandbox file whose sha256 is not the pinned one, `XDG_CACHE_HOME` inside the sandbox, both times) → the attempt is blocked "unpinned checker", the attempt id's timestamp is the real clock's, not that value, and stderr has `guard-record: GUARD_RECORD_NOW ignored without TLC_CMD`.
- P-6.3 Pre-creating the attempt dir name guard-record would choose (fake clock through `GUARD_RECORD_NOW` with `TLC_CMD` set, affecting only the timestamp) makes it use `-002`. The pre-created dir's contents are unchanged.
- P-7.1 `nextStatus("guarded 2026-11-01", [pass@2026-11-01, blocked@2026-11-28], "demo-ki-1")` → `guard blocked 2026-11-28 (last pass 2026-11-01)`.
- P-7.2 `nextStatus("guarded 2026-11-01", [blocked@2026-11-28], …)` (legacy entry, no evidence) → `guard blocked 2026-11-28 (last pass 2026-11-01)`.
- P-7.3 `nextStatus("open", [blocked], …)` → `open`. `nextStatus("guard failed 2026-11-02: demo-ki-1", [failed, blocked], …)` → that status unchanged.
- P-7.4 `nextStatus(any, [..., failed@D], "demo-ki-2")` → `guard failed D: demo-ki-2`. `nextStatus(any, [..., pass@D], …)` → `guarded D`.
- P-7.5 CLI with the fake checker, with an earlier credited result.json planted and Status `guarded 2026-11-01`: a holds replay → blocked "unpinned checker"; Status `guard blocked <today> (last pass 2026-11-01)`; section `- Current result: blocked` and `- Reason: unpinned checker`; a VIOLATED replay → blocked "unpinned checker", Status the same
- P-7.6 CLI with no `TLC_CMD`, fake `java` on PATH and `TLA2TOOLS_JAR` pointing at a file whose sha256 is not the pinned one, the fake java replaying a pass → blocked "unpinned checker".
- P-7.7 CLI after an uncommitted edit to `src/app.txt` → blocked "uncommitted changes outside .claude/specs: src/app.txt". With edits only under `.claude/specs/`, the reason is not that, and `specs_changes` lists them.
- P-7.9 CLI on an entry planted `guarded 2026-11-01` with a credited result.json, with an untracked `src/new.txt` → blocked "uncommitted changes outside .claude/specs: src/new.txt", section `- Current result: blocked`, Status `guard blocked <today> (last pass 2026-11-01)`.
- P-7.10 CLI with the P-7.6 setup on an entry planted `guarded 2026-11-01`, the fake java replaying a violation → blocked "unpinned checker" (not failed), section blocked, Status exactly `guard blocked <today> (last pass 2026-11-01)`.
- P-7.11 Both mismatches (P-10.2, P-10.3) on an entry whose Status is `guarded 2026-11-01` → Status `guard blocked <today> (last pass 2026-11-01)` and section `- Current result: blocked` with the reason; on an `open` entry → Status stays `open`, section blocked. (CLI, step 3: the publication of the P-10.2 and P-10.3 attempts)
- P-7.8 CLI with HEAD checked out to an orphan commit (clean, unrelated to A) → blocked "HEAD <sha> does not descend from the build head <A>".
- P-8.1 For every sequence of length 1 to 3 over {pass, failed, blocked, pass-other-binding} (84 sequences), `nextStatus("guarded 2026-11-01", seq, "demo-ki-1")` starts with `guarded ` exactly when the last element is a pass or pass-other-binding. `renderSection` shows `- Current result: pass` exactly then.
- P-8.2 In each such sequence, every earlier pass is labelled `stale` when a later element is a non-pass or a pass under another binding, else `superseded`. The latest attempt carries no label.
- P-8.3 pass → pass with the same binding → the first labelled `superseded`. pass → pass with exactly one binding component changed, once each for build head, HEAD, model digest, a config sha, checker runtime and property sha → the first labelled `stale` in all six cases. All have current result pass.
- P-8.5 CLI: after a recorded attempt, the section's `- Evidence:` names the newest attempt dir (with eleven attempts, the `-011` one).
- P-8.6 CLI: an entry `guarded 2026-11-01` with a credited pass; a recheck whose recorder process is sent SIGKILL while its fake runner is still running (after the write-ahead). Without any rerun, the Status is exactly `guard blocked <today> (last pass 2026-11-01)`, and the section shows `- Current result: blocked` with a `- Reason: recheck <attempt> in progress since` line naming that attempt. (Step 6, guard-record-history.test.mjs)
- P-8.7 CLI: the same entry; a recheck replaying a violation with the pinned identity in the test seam, where the final publication's read of the known-issues file fails once. Exit 2, stderr names the error, the Status is not `guarded …` and the section does not show `- Current result: pass`. The saved result.json has `outcome` blocked, and its `reason` contains the injected error. (Step 6)
- P-8.8 CLI: the same entry; a recheck replaying a violation where the final guards-section write fails. The Status is not `guarded …` and the section does not show `- Current result: pass`. (Step 6)
- P-8.9 CLI: the same entry; the known-issues file cannot be written at write-ahead. Exit 2 with `guard-record: not recorded:`, no new attempt dir, and both files byte-identical. (Step 6)
- P-8.10 CLI: the same entry; the lock is held by a live process other than the recorder past `LOCK_WAIT_MS`. Exit 2 with `guard-record: not recorded:`, no new attempt dir, both files byte-identical, and the lock bytes unchanged. (Step 6)
- P-8.11 CLI: the same entry; a lock whose holder record names the pid of a child process that has exited and been reaped. The recheck removes it (stderr `removed stale publication lock of pid <pid>`), records one attempt, publishes from the history, and leaves no lock behind. (Step 7)
- P-8.12 CLI: a lock naming a live pid other than the recorder, with a recorded start time of 0 (1970). Exit 2 not recorded, lock bytes unchanged. (Step 7)
- P-8.14 CLI: two recorders race to remove one stale lock. A test hook (honoured only when `TLC_CMD` is set) pauses the first remover after it re-reads under the reclaim lock. The second exits `not recorded` naming `<lock>.reclaim`. After the first resumes, exactly one holder record is ever in the canonical lock at a time, and the second never removes the first's new lock. (Step 7)
- P-8.13 CLI: an empty lock file. Exit 2 with `publication lock unreadable: <lock>; delete it if no recorder is running`, no attempt, lock and files unchanged. (Step 7)
- P-8.4 CLI recheck sequences on one entry (planted credited pass, Status `guarded 2026-11-01`): runner NOT CHECKED (witness-unreached) → `guard blocked …`, History lists the planted pass as `stale`; runner killed (P-5.3's fake) → `guard blocked …`, `- Current result: blocked`, History lists the planted pass as `stale`; a replay that would be VIOLATED → blocked (unpinned), `guard blocked …`
- P-9.1 Live (a): exit 0, Status `guarded <today>`, section `- Current result: pass`; `- Property: For one purchase, the provider records at most one charge across all attempts.`, compared with the sentence the script reads from Property.md; `- Checks: safety invariant(s) within the stated bounds; a pass does not establish liveness`; result.json: `checker.pinned` true, `checker.jar_sha256` = `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`, `checker.tla2tools` = `1.7.4`, `checker.runtime` = the first line of the script's own `java -version` (local mode), `repos[0].build_head` and `repos[0].head` = the script's own `git rev-parse` values, `outcome` pass, `date` = today; the section's `- Binding:` lines equal the values in that result.json; the attempt dir holds exactly `result.json`, `runner.stdout`, `runner.stderr`, `runner.json` and `tlc/P-1.1.{normal,witness,broken}.{out,rc}` (rc 0, 12 and 12), and `- Evidence:` names that dir
- P-9.2 Live (b): exit 1, Status `guard failed <today>: live-custom`, section `- Current result: failed`, its Trace contains `charges = 2`, and `- Evidence:` names the new attempt dir; that dir's result.json has `outcome` failed, `reason` equal to the runner's outcome line (`P-1.1: VIOLATED`), `date` today, `checker.pinned` true with the pinned jar sha256, `repos[0].build_head` and `head` equal to the script's own `git rev-parse` values, and `model_digest` equal to the script's own canonical digest of the model dir.
- P-9.3 Live (c): exit 2, Status `guard blocked <today> (last pass <today>)`, section `- Current result: blocked` with `- Reason: Property.md not found in the model directory`, `- Evidence:` names the recheck's attempt dir, History lists the pass as `stale`.
- P-9.4 Live (d): an unchanged rerun exits 0 with the same `model_digest` as the first run (History lists the first pass as `superseded`); after the Checkout.tla edit the third run exits 0, its `model_digest` differs and equals the script's own canonical digest of the edited dir, Status is `guarded <today>`, the section shows `- Current result: pass`, its `- Binding:` model line shows that new digest, `- Evidence:` names the third attempt's dir, and History lists the earlier passes as `stale`.
- P-9.5 Live (e): exit 2, Status `guard blocked …`, section `- Current result: blocked` with `- Reason: uncommitted changes outside .claude/specs: src/app.txt`, and `- Evidence:` names that attempt's dir. After `git checkout`, scenario (f) runs on a clean tree.
- P-9.6 Live (f): its model's Property.md has its own sentence ("A retry happens only after a timeout."); exit 0, Status `guarded <today>`, `- Current result: pass`, the section's `- Property:` equals the sentence the script reads from that file, result.json `outcome` pass, two negative controls recorded (AtMostOneCharge ← Broken.cfg (constant UseKey) and NoRetryWithoutTimeout ← Broken.NoRetryWithoutTimeout.cfg (constant UseTimeout)), and `tlc/P-6.1.broken.NoRetryWithoutTimeout.{out,rc}` present.
- P-9.7 Live (g): the recheck exits 1, Status `guard failed <today>: live-ki-7`, section `- Current result: failed` with a Trace, the linked result.json has the same failed-attempt fields as P-9.2 checks (outcome, reason, date, pinned checker, heads, canonical model digest), `- Evidence:` names the recheck's attempt dir, and History lists the pass as `stale`.
- P-9.8 Live (h): the recheck exits 2, Status `guard blocked <today> (last pass <today>)`, section `- Current result: blocked` and `- Reason:` containing "witness never reached", `- Evidence:` names the recheck's attempt dir, and History lists the pass as `stale`.
- P-9.11 (runs under the AC-9 check `tlc-live.sh`, the only place a credited outcome exists, per D5; also evidence for AC-12) After scenario (a) (a credited pass) and after scenario (b) (a credited failure), KI-3's known-issues row and its guards.md section have the same sha256 as recorded before scenario (a), and the picked row (KI-1, then KI-2) differs from its bytes before the recording only inside its Status cell (the test compares the row with that cell blanked).
- P-9.9 The script prints the eight `LIVE <id> ok` lines and exits 0 only when all eight printed.
- P-10.1 A model dir without Property.md → exit 2, blocked, "Property.md not found in the model directory". The attempt dir is written, and there are no `tlc/` files (the runner did not run).
- P-10.2 Property.md `Rules: AtMostOneCharge, Other` against a Normal.cfg naming only AtMostOneCharge → blocked "Property.md names Other, which Normal.cfg does not list".
- P-10.3 Normal.cfg `INVARIANTS AtMostOneCharge Other` against `Rules: AtMostOneCharge` → blocked "Normal.cfg names Other, which Property.md does not list".
- P-10.7 A Property.md with only a `Rules:` line → blocked "Property.md lacks sentence"; with a sentence and a `Bounds:` line but no `Assumptions:` line → "Property.md lacks Assumptions"; with a sentence and an `Assumptions:` line but no `Bounds:` line → "Property.md lacks Bounds".
- P-10.8 A model dir missing Rules.tla, then one missing Normal.cfg, then one missing Broken.cfg → blocked "Rules.tla not found in the model directory" (and the same for the other two), no checker marker logged. The Normal.cfg case on an entry planted `guarded 2026-11-01` with a credited result.json → Status `guard blocked <today> (last pass 2026-11-01)` and section `- Current result: blocked`.
- P-10.6 For each of P-10.1, P-10.4, P-10.2, P-10.3, P-10.5, the three P-10.7 cases and the three P-10.8 cases: exit 2, exactly one new attempt dir is created, its `result.json` has `outcome` "blocked" and `reason` equal to that pin's text byte for byte, `runner.json` is absent, and there are no `tlc/` files. Each case is also run on an entry planted `guarded 2026-11-01` with a credited result.json → Status `guard blocked <today> (last pass 2026-11-01)` and section `- Current result: blocked` with that reason.
- P-10.5 Normal.cfg and Property.md naming `AtMostOneCharge` while Rules.tla does not define it (the definition moved into Checkout.tla) → blocked "rule AtMostOneCharge is not defined in Rules.tla".
- P-10.4 A missing model dir → exit 2 and blocked "model directory <path> not found", not exit 3. On an entry planted `guarded 2026-11-01` with a credited result.json: Status `guard blocked <today> (last pass 2026-11-01)` and section `- Current result: blocked`.
- P-11.1 Runner with Normal.cfg plus `PROPERTY Live` → exit 2, `NOT CHECKED (Normal.cfg names a temporal PROPERTY: the guard checks safety invariants only)`, no TLC call. The same with `PROPERTIES Live`.
- P-11.2 property-checks.md: after the test strips HTML comments (`<!-- ... -->`) and fenced code blocks, the remaining visible prose contains "does not establish liveness" and the sentence "An unconditional `UNCHANGED vars` step hides deadlocks"; in the example's ```tla code block, the `Next ==` definition names `Done`, `Done ==` is gated on a terminal condition, and no disjunct of `Next` other than `Done` is an `UNCHANGED vars` step; the visible prose also states that a pass establishes the safety invariant(s) within the stated bounds, and recommends a terminal-gated `Done` step; no longer contains "Nothing is bound by digest" or `Idle == UNCHANGED vars`
- P-11.3 The spec-guard SKILL.md result table has a `blocked` row. spec-deep-dive SKILL.md, spec-flow SKILL.md (its Status list, :201) and docs/how-it-works.md contain `guard blocked <date> (last pass <date>)`.
- P-11.4 (in spec-guard-docs.test.mjs, which imports `renderSection` from guard-record.mjs) `renderSection` for a pass contains `- Checks: safety invariant(s) within the stated bounds; a pass does not establish liveness`.
- P-12.1 Refusals: bad arguments (four instead of five), a tracker path that is a directory, a build open, aborted or another slug's, entry missing, known-issues file missing → exit 3, no checker marker logged, no attempt dir, guards.md and the known-issues file byte-identical (the existing P-15.3 plus the two new cases, in spec-guard.test.mjs).
- P-12.2 Two entries, two model dirs → each recording gives the checker its own entry's marker (the existing P-15.5 marker half, kept).
- P-12.3 Two entries recorded blocked through the CLI, then entry 1 rechecked → entry 2's section and row byte-identical, entry 1's row identical outside its Status cell, entry 1's section replaced (replaces P-15.5 and P-16.1's byte-identity half; in guard-record-history.test.mjs).
- P-12.4 `renderSection` from attempts with `rule_text` "AtMostOneCharge: AtMostOneCharge == charges <= 1" and bounds `["CONSTANTS", "UseKey = TRUE", "MaxAttempts = 2"]` → `- Rule: AtMostOneCharge: AtMostOneCharge == charges <= 1` and one bounds line each (replaces P-15.2's rule and bounds half).
- P-12.5 `nextStatus(..., [failed], "demo-late-response")` → `guard failed <D>: demo-late-response`; the default slug route through the CLI is covered by P-9.7 (replaces P-16.2).
- P-12.7 After a blocked attempt and then a re-record of the same entry, guards.md has exactly one `## KI-1` heading (replaces P-15.5's single-section half).
- P-12.10 CLI: an entry with a credited pass, Status `guarded 2026-11-01`, plus a later attempt dir holding a truncated result.json → the next recheck exits 2 (blocked), the truncated attempt is listed in History as blocked "attempt record unreadable", and Status becomes `guard blocked <today> (last pass 2026-11-01)`.
- P-12.8 `renderSection` for [failed, pass] has no `- Trace:` line (replaces the stale-trace-removal assertion of P-15.2).
- P-12.9 `renderSection` for an attempt with build head `aaa`, HEAD `bbb`, model digest `ccc`, Normal.cfg `ddd`, jar `eee` pinned, tla2tools 1.7.4 and property `fff` renders the `- Binding:` lines `build head aaa`, `HEAD bbb`, `model ccc`, `Normal.cfg ddd`, `checker eee pinned yes tla2tools 1.7.4` and `property fff`.
- P-12.6 The recorded rule skips block comments the way the runner does (the existing test, asserting result.json `rule_text`).
- P-13.1 `ac13-tlc.sh` on the merged head exits 0 and prints `ac13-tlc: ok`, after the dispatcher's own output containing a `tlc-check ok` row ending `<N> passed, 0 failed` with N > 0.
- P-13.2 `AC13_SKIP_SHARD=1 AC13_RT_ONLY=nosuch zsh ac13-tlc.sh` (the dispatcher then selects no shard and runs nothing, and the shard is not re-run, so the case is finite inside the `identity` group) exits 1 and prints `ac13-tlc: no tlc-check ok row with a positive pass count` after the dispatcher's output. (`--only identity` group, test-tlc-check.sh)
- AC-13 baseline: the Verification bullets run both suites at every wave merge against the baseline (404 node passes from the repo root; tlc-check 268 plus the new cases; the -continue expectation changes by design, P-5 runner rule).

## Verification
- `zsh plugins/spec-workflow/review-tracker/test/ac13-tlc.sh`
- `env -u RT_TD -u RT_RUNNER -u TLC_CMD -u TLA2TOOLS_JAR -u TLC_FORCE_CONTAINER node --test plugins/spec-workflow/review-tracker/test/*.test.mjs`

## Receipts (run once, by hand)
- `zsh plugins/spec-workflow/review-tracker/test/tlc-live.sh` on host Java (Java 27 is on the host), after step 5 merges. The output, command and commit go to `/Users/siddicky/Projects/spec-workflow-reliability-program/wave-1/s02/evidence/`.
- `FORCE_CONTAINER=1 zsh plugins/spec-workflow/review-tracker/test/tlc-live.sh` through Docker, once, on the host after step 5 merges, with its output, command and commit kept in the same evidence dir. It must show (formerly pin P-9.10, moved here because the deployment container cannot reach a Docker daemon): scenario (a)'s result.json has `checker.mode` "container" and `checker.runtime` = `image <name> id <id>` where the name is the runner's default image (or `TLC_IMAGE` when set) and the id is the script's own `docker image inspect --format '{{.Id}}' <name>`; `checker.pinned` true; the java -version expectation of P-9.1 is not applied in that mode.

## Protected paths
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/pass-normal.out`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/witness-reached.out`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/broken-violated.out`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/normal-violated.out`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/witness-unreached.out`
- `plugins/spec-workflow/review-tracker/test/fixtures/tlc/captured/continue-violations.out`
