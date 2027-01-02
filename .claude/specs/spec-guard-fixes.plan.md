# Plan: A guard's label says no more than what was checked
> Status: APPROVED by user on 2027-01-02

Spec: `.claude/specs/spec-guard-fixes.md`. In prose, `scripts/` stands for `plugins/spec-workflow/skills/spec-guard/scripts/` and `test/` for `plugins/spec-workflow/review-tracker/test/`. Every `Files:`, `Builds on:` and check line has the full path.

## Context
Eight fixes in the guard stage, no change to the tracker's server process. The recorder (`scripts/guard-record.mjs`) is one file with one writer, so its three steps run one after another. The build report's script is separate and runs beside them.

**What stays as it is.** The order in which the recorder decides (`blocked`, `stale`, `blocked`, then the checker), its exit codes 0 to 4, the publication lock, the write-ahead and the order of its writes. The KI-69 model describes these, and its six mutants patch exact lines of the recorder (`scripts/conformance/mutants.mjs`, the constants `DEMOTION` to `MISSING_RESULT`). Those lines stay word for word. If a step has to change one, it says so in its hand-in, and step 7 changes the constant.

**The trace in the runner's output.** The recorder takes the counterexample from the state lines that stand directly above the outcome line (`parseRun`). Whatever the runner adds after a violation is printed above the trace.

**Old attempts.** `result.json` keeps `schema_version` 1. Every new field is an addition, and an attempt without it reads as "not known": not compared, not confirmed, no recorded definitions. Nothing rewrites an attempt.

**What the replay already protects, and what it does not.** A replay compares the steps and the variables of the view with the real code. A rule reads variables through definitions, and those are not compared. That is the hole of fix 1, and the reason why definitions are frozen and steps are not.

**Assumptions that would change the design if false.**
1. `readModel` (`scripts/replay-trace.mjs`) keeps the text of each definition with comments blanked and strings kept. Read at `scripts/replay-trace.mjs:185-231`. P-1.1 and P-1.3 would fail otherwise.
2. `driftReport(registry, paths, {head})` can be asked about any commit, not only `HEAD`. Read at `scripts/guard-maintain.mjs:423-450`. P-4.1 and P-4.3 would fail otherwise.
3. The tracker's copy of a report is at `<state folder>/records/<run id>/report.md`. Read at `plugins/spec-workflow/review-tracker/server/run-records.mjs:15`, `:46-49`. The state folder's default is in `plugins/spec-workflow/review-tracker/bin/experiment.mjs:16`.
4. The runner's container image has the program `timeout` (coreutils, in every Ubuntu base image). Receipt R-4 would fail otherwise.

**Indirect consumers checked.** `scripts/guard-changes.mjs` imports `approvalToken`, `orderAttempts` and `recordedRules`; `scripts/guard-replay.mjs` calls `withdrawPass`; `scripts/conformance/abstraction.mjs:56` reads the Status by its start `guarded `, which the new form keeps; `scripts/mutation-results.mjs` and `scripts/model-compare.mjs` use `readModel`.

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | `origin/main` (0 ahead, 0 behind) | `137b4cc464b95a72c8344e2eaee03be0d7b69afc` |

## Service status
| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| Local Docker, as the runner's fallback when there is no local Java, with the two downloads that the runner already makes: the image `eclipse-temurin:21.0.13_9-jre-noble` from Docker Hub and the pinned `tla2tools` 1.7.4 jar from GitHub | in service | "Local Docker is in service as the checker's fallback on machines without Java. R-4 may pull eclipse-temurin:21.0.13_9-jre-noble; remove that image and its container afterwards, nothing else in Docker." (2027-01-01) | `docker info` on 2027-01-01: server 29.10.2 answers; the image is not on this machine; the jar is in the local cache; `plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh` (resolve_jar, prepare_runner, tlc_exec); no pull request changes them | step 1's time limit in a container; receipt R-4 |

With local Java, as on this machine, the runner does not use Docker. The new tests replace the checker with a stub and need neither; receipts R-1 to R-3 run the real checker with local Java. No step adds a download.

## Stakes
- Never acceptable: a guard shown as compared, confirmed or approved when it was not; recorded evidence lost or rewritten; private details in the public repo.
- Routine scale and workflow: one operator, a few guards per build, at most a few hundred attempts in a repo. Specs are often kept in a workspace folder that is not a git repo, and builds are often squash merged.
- Acceptable to ship and fix later: everything else, for example a result shown as not checked although it could count, an approval asked once too often, or a wrong reason in a refusal.
- Moves money or ownership: no
- Owner of money, compliance and trust and safety: the operator

## Steps

1. **The runner: the scenario after a violation, and all missing control files.**
   Depends on: none
   Files: `plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh`, `plugins/spec-workflow/review-tracker/test/guard-scenario.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-runner-refusals.test.mjs`
   Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh` (check_pin, pin_refusal, tlc_run, run_tlc, tlc_exec, classify), `plugins/spec-workflow/review-tracker/test/guard-runner-refusals.test.mjs` (the fake checker)
   Effects: process, fs, env, clock
   - When the normal run reports a violation, the runner also makes the `witness` run that a pass gets, in a copy of its own, and prints one line: `<pin>: scenario after the violation: reached`, `... : not reached (<why>)` or `... : not established (<why>)`. Only a clean, finished search that never meets the witness is `not reached`. A deadlock, an error, a time limit, a copy that cannot be made or an evidence file that already exists is `not established`.
   - The order of the output: the scenario line, then the line `normal config: rule <R> is violated; counterexample path:`, then the path, then `<pin>: VIOLATED`. The path comes from the normal run's output, not from the witness run's. Nothing in this branch may print `NOT CHECKED`, and the exit code stays 1.
   - This one run has a time limit: `TLC_SCENARIO_LIMIT_SEC`, a whole number above 0, default 300; any other value means 300. A model that fails can have an endless state space, which the normal run never met because it stopped at the violation. At the limit the runner ends the checker's process itself, not only the shell around it. In a container the limit is set inside: the container's command is `timeout -s KILL <seconds> java ...`, so the container ends by itself and `--rm` removes it; the runner stops nothing through Docker. An image without `timeout` gives `not established`. The runs of a passing model keep having no limit.
   - No negative control runs after a violation.
   - `pin_refusal` names every missing control file of a model with more than one rule: `no broken config for <R1>, <R2>: add Broken.<R1>.cfg, Broken.<R2>.cfg (each is Normal.cfg with the guard of its rule switched off)`. Which models are refused does not change. This list is printed in full: the limit of 200 characters that the runner puts on a reason does not apply to it, and the recorder stores it whole.
   - The header comment says what the runner does now: with more than one rule, each rule needs its own file, beside `Broken.cfg`; the run after a violation; the new variable.

   Size: one added run of the checker per violated model, at most 300 seconds. The list of rules is a handful (the audited guards had 1 to 6).
   Failure invariant: whatever the added run does, the output has exactly one outcome line, `VIOLATED`, with the normal run's path above it, and no process of the run is left.
   Failure sweep: `node --test plugins/spec-workflow/review-tracker/test/guard-scenario.test.mjs` lets the added run deadlock, fail to parse, run past the limit and find its evidence file taken, and has a control that reaches the scenario.
   Acceptance condition: a violated model's output says whether its scenario can be reached, and a violation is never hidden.
   Falsifying example: a violated model whose witness run hits the limit ends as `NOT CHECKED`.

2. **The recorder's labels.**
   Depends on: step 1
   Files: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`, `plugins/spec-workflow/review-tracker/test/guard-labels.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-record-replay.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-mutation-state.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-conformance-current.test.mjs`
   Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (parseRun, nextStatus, dispositionOf, evidenceClassLines, renderSection, checkRevision, buildResult), `plugins/spec-workflow/skills/spec-guard/scripts/replay-results.mjs` (modelAndCode), `plugins/spec-workflow/review-tracker/test/guard-rule-baseline.test.mjs` (stub checker that counts as the pinned one)
   Effects: none
   - **Status of a pass.** `guarded <date>` when the attempt's `model_and_code.state` is `agrees`, else `guarded (model only) <date>`. The places that read the last pass out of a Status accept both forms and take the date alone, so `(last pass <date>)` looks as today.
   - **The scenario.** `parseRun` reads step 1's line into `result.json` as `scenario: {state: "reached" | "not reached" | "not established", why}`. After a violation without such a line it is `not established`.
   - **Confirmation.** One pure function decides it from an attempt: confirmed when `replay.verdict` is `reproduced`; or when `scenario.state` is `reached` and `model_and_code.state` is `agrees`. Nothing else confirms, and `Review.md` never does. A counterexample replay that gave `not reproduced` or `inconclusive` confirms nothing and changes no reason. One that gave `reproduced` confirms also when the model was not compared or the comparison is out of date, because it ran on the real code. A disagreement comes before both: an attempt whose `model_and_code.state` is `disagrees` is never confirmed.
   - **A confirmed failure** reads as today: `product defect; next: fix spec <slug> through /spec-flow` and `guard failed <date>: <fix slug>`.
   - **Any other failure:** Disposition `fails in the model, not confirmed (<why>); next: <what>` and Status `guard failed (model only) <date>: <fix slug>`. The reason is the first that applies: the scenario is not reached (next: correct the model), the scenario is not established (next: record again, or a smaller model with the operator's approval), the comparison is out of date or the model was not compared with the code (next for both: compare it with `guard-replay.mjs`, or reproduce the counterexample with `--run-replay`). A replay that disagrees blocks the recording before the checker runs, as today, so it gives no failure; when such a replay is stored while the checker runs, the failure is not confirmed either, with the disagreement as the reason and the same next step.
   - **A failure that a later replay contradicts** (asked for by the operator on 2027-01-01: no Status may say a confirmed failure once the model disagrees with the code). `nextStatus` turns `guard failed <date>: <fix slug>`, and the `(model only)` form, into `guard blocked <day> (last failure <date>: <fix slug>)` when the latest attempt is blocked because the model disagrees with the code. That is every attempt that `withdrawPass` publishes, also when the result of the replay could not be stored, and a recording whose `model_and_code.state` is `disagrees`. It holds for a failure that a counterexample replay had reproduced as well: the section says `blocked`, and the Status says the same. Any other blocked or stale attempt leaves a failure as it was, as today, and the new form stays until the next pass or failure.
   - **The section of a failure** has the line `- Scenario: <state>` and, under `- Negative controls:`, `(not run: the rule already fails with the guard on)` in place of `(none)`.
   - **Evidence classes.** The line `implementation verifier` is gone. The others keep their text and order.
   - **The build's history.** When a recording with the tracker file is blocked because `HEAD` does not descend from the build's head, the reason goes on: `; after a squash merge or a rebase record it with --commit <HEAD>` when the specs folder lies in the build's repo, and `--commit <alias>=<HEAD>` when it does not, also for a build of one repo that has no alias in its tracker file. The alias is the one that the workspace gives to the repo's path; without one this part of the reason is left out.
   - Two existing test files assert the old Status and the removed line; they are corrected, and no assertion is dropped.
   - The test `P-10.4 the committed report on KI-69 names the recorder in the tree` moves from `guard-mutation-state.test.mjs` to `guard-conformance-current.test.mjs`, with the same three assertions. The helpers that it calls (`sha256`, `readJson`, `read`, `short`) are not in that file, so it gets them too or uses the values that the file has already read. It fails from this step until step 7, as the other tests of that file do, and `guard-mutation-state.test.mjs` runs at every merge.

   Acceptance condition: the words `guarded <date>` and `product defect` appear only for a guard whose model was compared with the code or whose counterexample was reproduced, and no Status says a confirmed failure (`guard failed <date>` without `(model only)`) once a replay disagreed.
   Falsifying example: a violated model whose review says "Real bug" in every row and that was never compared reads "product defect".

3. **The freeze of what a rule reads.**
   Depends on: step 2
   Files: `plugins/spec-workflow/skills/spec-guard/scripts/rule-reads.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/replay-trace.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/guard-changes.mjs`, `plugins/spec-workflow/review-tracker/test/guard-rule-reads.test.mjs`
   Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/replay-trace.mjs` (readModel, reachedFrom), `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (propertyChange, boundsChange, approvalProblem, approvalToken, normalCfgInGit, readConstants), `plugins/spec-workflow/skills/spec-guard/scripts/guard-changes.mjs` (the comparison of two decided attempts)
   Effects: fs, process
   - **New module `rule-reads.mjs`**, a computation over a model folder: `ruleReads(dir, ruleNames)` returns `{definitions, problem}`. `definitions` maps the name of every definition that a rule or `Witness` reads, directly or through others, and that does not stand in `Rules.tla`, to `{file, sha256}`. `problem` is a text when `readModel` reports one, or when a rule is not found; then `definitions` is null.
   - **Where a definition starts and ends** comes from the `parts` of `readModel`, which cut a module at every definition and statement outside a LET, wherever on its line it starts. `defs` and `inner` are not used here: they join an indented definition to the text of the one before it. Each part gains `text`, the same stretch with strings kept; nothing else in `readModel` changes. Parts with the same name are hashed together, in order.
   - **What is hashed:** the definition's tokens, strings included, comments not, with the grouping that TLA+ takes from columns: for each token, which bullets (`/\` or `\/` that start an item of a list) stand left of it, at its column or right of it. So a comment, a blank line, a trailing space or a whole definition moved sideways changes nothing, and a change of columns that could regroup a list does.
   - **Recorded** in `result.json` as `rule_reads: {definitions, problem}` with every attempt whose model could be read.
   - **The comparison**, with the latest decided attempt, as for the rules:
     1. Every `.tla` file but `Rules.tla` has the sha256 that the attempt lists: no change, whatever else is known. This is the normal case for attempts of older versions.
     2. The current model has a `problem`, or the attempt recorded one: every such file whose sha256 differs counts as a change, named as `the model file <file>`.
     3. Otherwise the two `definitions` are compared. An older attempt has none: its files are looked up in git by their sha256, as `Normal.cfg` is today, and read from a temporary folder. When a file is not found, the change is named as `the model files of attempt <id> were not found; changed since: <files>`.
   - **The refusal** is the existing one: `property changed; not approved: <the description, rule names, ...>, <definition> in <file> (approve with --approve-property <token>)`, `blocked`, exit 2, checker not run. The token covers the change: when a read definition changed, it is `approvalToken(<the property's own token>, [[<name or file>, <sha256>], ...])`, and a changed bound then goes on top of that, as today on top of the property's token. When nothing that a rule reads changed, all tokens are as today. The approval is recorded as `reads_approval: {token, definitions, approved_at}` beside `property_approval`.
   - **The warning.** For each rule and each definition that it reads, in any file, whose text names a constant in which a broken configuration differs from `Normal.cfg`: one line on stderr, `guard-record: <KI> warning: <definition> in <file> uses <constant>, which switches the guard off; the rule may hold for that reason alone`, and one line `- Warning: ...` in the section, also at the first recording and on a blocked attempt. It changes no result.
   - **`guard-changes.mjs`** compares `rule_reads` of two decided attempts in a row when both have definitions, and lists `changed <definition> in <file>` unless the later one has a `reads_approval` of exactly its own definitions. A pair in which one has none prints nothing new, so the lists of existing repos do not grow.

   Size: counted at the research base, the 10 guard modules of this repo have at most 152 lines each (`wc -l`), and a model file has at most 39 versions in git (`git log --all`). The look-up makes one `git cat-file --batch` call per file, over at most the 500 newest commits that touch it. An older text counts as not found, and then the change is named and needs approval.
   Acceptance condition: a model cannot be made to pass by rewriting a definition that its rule reads, unless the change is named and approved.
   Falsifying example: `Overdrawn == left < 0` becomes `Overdrawn == ~CheckFunds /\ left < 0` in the body, and the recording passes without a question.

4. **The operator's words, and a history that is missing.**
   Depends on: step 3
   Files: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`, `plugins/spec-workflow/review-tracker/test/guard-approval-words.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-rule-baseline.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-bounds-approval.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-changes.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-rule-reads.test.mjs`
   Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (parseArgs, record, readAttempts, renderSection, approvedTag, writeAhead), `plugins/spec-workflow/skills/spec-guard/scripts/mutation-review.mjs` (reviewChanges, which refuses blank words)
   Effects: fs
   - **`--go "<words>"`** is a new option of the recorder, with the name that the paid mutation review uses. `--approve-property` without it, with blank words, or `--go` alone is a usage refusal: exit 3, nothing written, the checker not run. Every refusal that offers a token now ends `(approve with --approve-property <token> --go "<the operator's words>")`.
   - The words are stored as `words` in `property_approval`, which every approved attempt has. The section of an approved attempt has the line `- Approved: <token8> on <date>: "<words>"`, and its History line ends ` property approved <token8>: "<words>"`. Words are shown on one line, like every value of a section. An older approval without words reads as today.
   - **A missing history.** Before the lock, the recorder compares what is shown with what is there. A decided result is shown when the entry's section says `Current result: pass` or `failed`, when a History line of it names a `pass` or `failed` attempt, or when the Status starts with `guarded`, `guard failed`, `guard blocked` or `guard stale`. It is missing when a decided attempt that the section names has no folder or no `result.json`, each attempt by itself and whatever else is still there; or when the evidence folder holds no attempt that the Status can stand for. `guarded <date>` and `last pass <date>` stand for a decided pass of that date or a later one; `guard failed <date>` and `last failure <date>` stand for a decided failure of that date or a later one. The `(model only)` forms are read in the same way. After a decided new baseline (below) a Status of an earlier date asks for nothing.
   - Then the recording is refused, exit 3, and nothing is written: `the history of <KI> is missing: <ids, or "every decided attempt">; restore <slug>.guards.evidence/<KI>, or approve a new baseline with --approve-property <token> --go "<the operator's words>"`. The token covers all that becomes the baseline: it is `approvalToken(<the property's own token>, ...)` over the missing ids, every read definition with its sha256 (every `.tla` file but `Rules.tla` with its sha256 when the definitions cannot be read) and every constant with its value, each pair marked with its kind so that two kinds cannot be confused. After a change of any of these the earlier token is refused and the message gives the new one.
   - With the token and the words the recording goes on as a first one, and `result.json` records `baseline_approval: {token, missing, approved_at}`, beside the `property_approval` with the property's own token that every approved attempt has and, when the definitions could be read, a `reads_approval` of them, so that `guard-changes.mjs` takes the attempt as approved. Once such an attempt is decided, it is the start of the history for the recorder: every earlier decided attempt is ignored in its comparisons, also one that is still there, no second token is asked for, and neither the ids in its `missing` nor any earlier attempt count as missing. Until then the ids in the `missing` of an undecided attempt are still missing. The section then has the line `- New baseline: the earlier attempts <ids> are missing`, and the History line of that attempt says `new baseline`.
   - An undecided attempt never counts: a section that only shows `recheck ... in progress`, a first recording that was interrupted or blocked, and a row whose Status is `open` are recorded as before. A `result.json` that is there but cannot be read keeps today's answer (`blocked`, with the read error).
   - Existing tests that pass a token now pass words too.

   Size: at most 8 attempts per guard in this repo and 5 in the audited workspaces (folders counted), at most a few hundred in a repo by the Stakes. The comparison reads no file that a recording does not read today: it walks the attempts and the lines of one section once.
   Failure invariant: a refusal leaves the specs folder byte for byte as it was.
   Failure sweep: `node --test plugins/spec-workflow/review-tracker/test/guard-approval-words.test.mjs` removes the whole folder, one decided attempt, and one `result.json`, checks the folder's bytes after each refusal, and has a control with the history in place.
   Acceptance condition: a weakened rule cannot become a first recording by moving the history away, and every approval shows whose words it rests on.
   Falsifying example: the evidence folder is moved away and the weakened rule is recorded as `pass` without a question.

5. **The build's report.**
   Depends on: step 2
   Files: `plugins/spec-workflow/skills/spec-guard/scripts/guard-report.mjs`, `plugins/spec-workflow/review-tracker/server/evidence-report.mjs`, `plugins/spec-workflow/review-tracker/test/guard-report-binding.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-report.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-report-replay.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-mutation-state.test.mjs`
   Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-report.mjs` (commitBinding, isBuildCommit, passEntry, withModelAndCode, reportFileOf, checkReportIsOf), `plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs` (readCoverage, driftReport), `plugins/spec-workflow/review-tracker/server/evidence-report.mjs` (boundedModelLine), `plugins/spec-workflow/review-tracker/server/run-records.mjs` (where the copies are)
   Effects: fs, env, process
   - **Which repo.** A recorded repo belongs to the build's repo of the same alias. When the build has one repo and the recording one, they belong together whatever their names. Otherwise the same real path decides. What is left over makes the entry `not checked: no repo of the build matches <alias>`. The covered repo of a replay is found in the same way.
   - **A guard with coverage** counts when its covered code is the build's. `driftReport` of the model folder's `Coverage.json` is asked about the build's final commit, and the ranges it finds there must have the hashes that the attempt recorded, one to one, with no new writer. The `Coverage.json` must still be the one of the attempt (its sha256 is in the attempt's `model` list); else `not checked: Coverage.json changed since the recording; record it again`. When the code differs: `not checked: the covered code is not the build's: <symbol> in <path>, ...`.
   - **A guard without coverage** counts when no file outside `.claude/specs/` differs between the two commits, in either direction and whatever their history; else `not checked: passed on another commit (<sha12>)`.
   - **A build commit that is gone:** `not checked: the build's commit <sha12> is not in this repo`.
   - **The line of a pass.** `checked: <rules>; bounds <...>; at <sha12>`, and when that is not the build's final commit: `; the covered code is the same as in the build (<sha12>)`, or for a guard without coverage `; nothing outside .claude/specs/ differs from the build (<sha12>)`. A pass whose model does not agree with the code reads `checked in the model only: ...` in place of `checked: ...`. `boundedModelLine` takes `model_only: true` for that; the tracker's own calls do not pass it and print as before.
   - **The comparison.** An entry says `the model agrees with the code (<n> runs)` when the latest attempt is a pass or a failure of the model as it is now, and the model, driver, view, edit and covered files of the build's commit are those of the replay. The commit of the replay itself does not matter. Any other entry reads as today.
   - **The summary on stdout:** `<a> checked, <b> checked in the model only, <c> not checked`.
   - **The repo's folder was renamed.** When the folder that the run records is there, nothing changes, wherever the tracker file lies: a workspace run's file in `.spec-ralph/runs/<run8>/` and the tracker's own copy in `records/<run id>/` work as today. When it is gone, the report is looked for beside the tracker file. Only for a run of one repo is the repo's new place worked out from the tracker file, as the folder above `.spec-ralph`; when that file does not lie directly in a folder named `.spec-ralph`, the command refuses as today.
   - **A later build's report.** When `report.md` is missing or names another run, the results go into `<state folder>/records/<run id>/report.md`, and the command prints `guard-report: <report.md> is of run <id>; wrote the tracker's copy <path> (<summary>)`. The state folder is `REVIEW_TRACKER_STATE_DIR`, else `${XDG_STATE_HOME:-~/.local/state}/review-tracker`. Without a copy that names the run, the command refuses as today and adds `and the tracker has no copy of the report of run <id>`. When the repo's report is the run's own, a copy that is there gets the same section too; when that fails, the command says so and still ends with 0.

   Size: 28 entries in the five audited runs together, and 2,117 files in this repo's tree at the research base (`git ls-tree -r`). An entry costs at most one `driftReport` at one commit, the scan that a recording makes today, and an entry without coverage at most one `git diff --name-only`.
   Failure invariant: a command that exits 2 leaves every report and copy as it was, and another run's `report.md` is never written.
   Failure sweep: `node --test plugins/spec-workflow/review-tracker/test/guard-report-binding.test.mjs` removes the build's commit, the copy and the repo's folder, makes the copy unwritable, and has a control with everything in place.
   Acceptance condition: after a squash merge, a rename or a later build, the results of a guard whose code is the build's are in a report of that build.
   Falsifying example: a pass is listed as checked although the covered function differs in the build's commit.

6. **The texts.**
   Depends on: steps 4, 5
   Files: `plugins/spec-workflow/skills/spec-guard/SKILL.md`, `plugins/spec-workflow/skills/spec-guard/property-checks.md`, `plugins/spec-workflow/skills/spec-flow/SKILL.md`, `plugins/spec-workflow/skills/spec-deep-dive/SKILL.md`, `docs/how-it-works.md`, `docs/development.md`, `plugins/spec-workflow/review-tracker/test/guard-label-texts.test.mjs`, `plugins/spec-workflow/review-tracker/test/replay-instructions.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-instructions.test.mjs`
   Builds on: `plugins/spec-workflow/skills/spec-guard/SKILL.md` (the result table, Steps, Never pass by checking less, After a replay), `plugins/spec-workflow/skills/spec-guard/property-checks.md` (What you draft, Which result means what), `plugins/spec-workflow/skills/spec-deep-dive/SKILL.md` (Status values), `plugins/spec-workflow/skills/spec-flow/SKILL.md` (the guard stage), `plugins/spec-workflow/review-tracker/test/replay-instructions.test.mjs` (the texts it asserts)
   Effects: none
   - **Status values** in the guard skill, the deep-dive skill, the flow skill and `how-it-works.md`: the three new forms, and what they mean: the rule was checked in a model that was not compared with the code; a failure that only the model shows; `guard blocked <date> (last failure <date>: <fix slug>)`, a failure whose model a later replay found to disagree with the code. The paragraph on what happens after `disagrees` names the last one beside the pass that is taken back. Both guard texts say that `guarded (model only)` is not to be passed on as evidence about the code.
   - **Failures:** "a failure is a product defect" becomes the rule of step 2, with the next step for each reason. "An edit of a definition in a model file other than `Rules.tla` asks for no approval" becomes the rule of step 3.
   - **Control files:** with more than one rule, `Broken.<rule>.cfg` for every rule, beside `Broken.cfg`, in `SKILL.md` step 2 and in the table of `property-checks.md`.
   - **Approval:** every command with `--approve-property` shows `--go`. The words are the operator's own, copied and never written by the agent. They are a record, not a proof that a person was asked. What to do when the history is missing.
   - **Report:** what makes a result count for a build, the three numbers, and where the results go when a later build replaced the report.
   - The implementation verifier is gone from the evidence classes and from the section on the KI-69 conformance; that section says that the result shows on the `model and code` line.
   - `docs/development.md` gets a row for each new test file. No release note and no version number.

   Acceptance condition: a reader who follows either guard text gives the recorder what it asks for and reads its labels as it means them.
   Falsifying example: `SKILL.md` step 2 still asks for a file "for each further rule".

7. **The recorder's own conformance.**
   Depends on: step 4
   Files: `plugins/spec-workflow/skills/spec-guard/scripts/conformance/mutants.mjs`, `plugins/spec-workflow/review-tracker/test/guard-conformance-current.test.mjs`, `.claude/specs/guard-integrity.conformance/KI-69/conformance.json`, `.claude/specs/guard-integrity.conformance/KI-69/Conformance.md`
   Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/conformance/mutants.mjs` (RELATIVE_IMPORTS, PATCHES), `plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs` (replayPart, runBase, runTiming), `plugins/spec-workflow/skills/spec-guard/scripts/conformance/report.mjs` (buildReport, sharedFields, render)
   Effects: none
   - `RELATIVE_IMPORTS` gets the recorder's new import `./rule-reads.mjs`, and `REPOINTED` in the test the same.
   - The report is made again for the finished recorder. `run.mjs --part all` would take about ten minutes in one run, so the parts are run one by one, each under five minutes, by a throwaway script outside the repo that calls the exported functions, saves each part and writes the report from them with `buildReport` and `render`. The script is not committed.
   - When a trace shows a discrepancy, the recorder is wrong, not the report: the step goes back with the trace's name. The model, the traces and the fixtures are not edited.

   Acceptance condition: the committed report names the recorder that ships, with 322 traces, all 1332 transitions and no discrepancy.
   Falsifying example: the report's first line names the sha256 of the old recorder.

## Critical files
- `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`: one writer at a time, steps 2, 3, 4.
- `plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh`: POSIX `sh`, step 1 only.
- `plugins/spec-workflow/skills/spec-guard/scripts/guard-report.mjs`: step 5 only.

## Reused utilities
`readModel` and the walk over what a rule reads, `approvalToken`, `normalCfgInGit` (made general over the file name), `readConstants`, `driftReport`, `readCoverage`, `replaceFile`, the stub checker of `guard-rule-baseline.test.mjs`, and `makeBuild` of `guard-report.test.mjs` as the pattern for new tests.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 3 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/guard-rule-reads.test.mjs` |
| AC-2 | 2, 5, 6 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/guard-labels.test.mjs plugins/spec-workflow/review-tracker/test/guard-report-binding.test.mjs plugins/spec-workflow/review-tracker/test/guard-label-texts.test.mjs` |
| AC-3 | 1, 2 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/guard-scenario.test.mjs plugins/spec-workflow/review-tracker/test/guard-labels.test.mjs` |
| AC-4 | 2, 5 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/guard-labels.test.mjs plugins/spec-workflow/review-tracker/test/guard-report-binding.test.mjs` |
| AC-5 | 5 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/guard-report-binding.test.mjs` |
| AC-6 | 5 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/guard-report-binding.test.mjs` |
| AC-7 | 4, 6 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/guard-approval-words.test.mjs plugins/spec-workflow/review-tracker/test/guard-label-texts.test.mjs` |
| AC-8 | 1, 6 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/guard-scenario.test.mjs plugins/spec-workflow/review-tracker/test/guard-label-texts.test.mjs` |
| AC-9 | 2, 6 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/guard-labels.test.mjs plugins/spec-workflow/review-tracker/test/guard-label-texts.test.mjs` |
| AC-10 | 7 | [regression_check] [existing] `node --test plugins/spec-workflow/review-tracker/test/guard-conformance-current.test.mjs` |

## Pins
- P-1.1 [AC-1.E1] After a decided pass, the body's `Overdrawn == left < 0` becomes `Overdrawn == ~CheckFunds /\ left < 0`. The recording exits 2, the reason is `property changed; not approved: Overdrawn in Budget.tla (approve with ...)`, and the stub checker was not started. A definition that the rule reads only through another one, and one that only `Witness` reads, give the same with their names. All of it holds as well when the first decided attempt is a failure and only the body was changed after it.
  Wrong answer: the recording runs the checker and passes
- P-1.2 [AC-1.E1] After the change of P-1.1 the token of the property alone, which has not changed, is refused like no token: exit 2, and the stub checker was not started. With the token of that refusal the recording runs and passes, `reads_approval.definitions` holds the new hash, and the same token does not approve a further change of `Overdrawn`.
  Wrong answer: the token of the unchanged property approves the change
- P-1.3 [AC-1.I1] After a decided pass, each of these alone passes without a question: a changed `\* mirrors:` line inside `Overdrawn`, a block comment and a blank line added to it, the definition moved two columns to the right as a whole, the same move of only the second of two neighbouring definitions that the rule reads, and a changed guard of the step `Spend`. A list item of `Overdrawn` moved so that it belongs to another list is a change.
  Wrong answer: the changed comment asks for approval
- P-1.4 [AC-1.E2] With a second definition of the same name in the body, which the reader reports as a problem, any edit of that file is a change, named `the model file Budget.tla`.
  Wrong answer: the recording passes because no definition could be compared
- P-1.5 [AC-1.I2] An earlier pass without `rule_reads` and with unchanged model files asks for nothing. With a changed `Overdrawn` the old text is found in git and the change is named; with an old text that no commit has, the reason says that the model files of that attempt were not found.
  Wrong answer: an attempt without `rule_reads` lets every change pass
- P-1.6 [AC-1.E3] At the first recording of a model with `Overdrawn == ~CheckFunds /\ left < 0`, stderr and the section name `Overdrawn`, `Budget.tla` and `CheckFunds`, and the result is unchanged. A model whose rule does not read `CheckFunds` has no warning.
  Wrong answer: no warning at a first recording
- P-1.7 [AC-1.E4] `guard-changes.mjs` lists `changed Overdrawn in Budget.tla` for two decided attempts with different recorded hashes, nothing when the later one has a `reads_approval` of its own definitions, and nothing for a pair in which one attempt has no `rule_reads`.
  Wrong answer: the pair with the changed definition is not listed
- P-2.1 [AC-2.E1] A pass without a replay leaves the Status `guarded (model only) <date>`. After a replay result that agrees and a new recording it is `guarded <date>`, and after an edit of the model and a further recording that passes it is `guarded (model only) <date>` again.
  Wrong answer: `guarded <date>` without a replay
- P-2.2 [AC-2.I1] `nextStatus`, given the Status `guarded (model only) 2026-01-02` or `guarded 2026-01-02` and attempts without a dated pass, turns a blocked attempt of `<day>` into `guard blocked <day> (last pass 2026-01-02)` and a stale one into `guard stale <day> (last pass 2026-01-02)`. `guard blocked 2026-02-01 (last pass 2026-01-02)` keeps its date in the same way after a stale attempt.
  Wrong answer: `(last pass (model only) 2026-01-02)`
- P-2.3 [AC-2.E2] A build with one compared pass, one pass that was not compared and one failure gives the lines `checked:`, `checked in the model only:` and `not checked: failed`, and the summary `1 checked, 1 checked in the model only, 1 not checked`.
  Wrong answer: `2 checked`
- P-2.4 [AC-2.E3] The guard skill, the method file, the deep-dive skill, the flow skill and `how-it-works.md` each hold `guarded (model only)` and say beside it that the model was not compared with the code. The guard skill and the deep-dive skill name `(last failure <date>: <fix slug>)` too.
  Wrong answer: the deep-dive skill lists only `guarded <date>`
- P-3.1 [AC-3.E1, AC-3.I1] For a violated model whose witness can be reached the output has `scenario after the violation: reached`, then the path of the normal run, then `VIOLATED`, and exit 1. For one whose witness the finished search never meets it says `not reached`. The section shows the state and the counterexample in both cases.
  Wrong answer: the path shown is that of the witness run
- P-3.2 [AC-3.I2] A stub checker that never ends in the witness run, with a limit of 1 second: `not established`, one outcome line `VIOLATED`, exit 1 within 15 seconds, and the stub's process is gone. The same holds for a fake `java` on the PATH that never ends in that run, in place of the stub; it answers `java -version` with 21, and `TLA2TOOLS_JAR` names a local file, so nothing is downloaded. A deadlock and a parse error in that run are `not established` too. Recorded through the recorder, the attempt at the limit is saved as `failed` with the scenario `not established`, its next step is to record again, and the section shows the counterexample.
  Wrong answer: the pin ends as `NOT CHECKED`
- P-3.3 [AC-3.E2] A violated model with a reached scenario and an agreeing replay, and one whose counterexample replay reproduced it, read `product defect; next: fix spec ...` with the Status `guard failed <date>: <fix slug>`.
  Wrong answer: an agreeing replay leaves the failure unconfirmed
- P-3.4 [AC-3.E3, AC-3.I3] A violated model that was not compared, whose `Review.md` is valid and says `Real bug` in every row, reads `fails in the model, not confirmed`, names the missing comparison, and has the Status `guard failed (model only) <date>: <fix slug>`. So do a compared one whose scenario is not reached and one whose agreeing replay is out of date because the model was edited after it, each with its own reason. The next step fits the reason: for a comparison that is missing or out of date it names `guard-replay.mjs` and `--run-replay`, for the scenario that is not reached it is to correct the model, and for one that is not established to record again. None of these Dispositions has the words `fix spec`. With a replay that disagrees the recording is `blocked` with that reason, and the checker was not started.
  Wrong answer: `product defect` because of the review
- P-3.6 [AC-3.E2, AC-3.E3] A violated model whose scenario is reached and that was not compared, recorded with `--run-replay`, where the replay gives `not reproduced`, and the same where it gives `inconclusive`: exit 1, the Status `guard failed (model only) <date>: <fix slug>`, the reason is the missing comparison with its next step, and the Disposition has neither `product defect` nor `fix spec`.
  Wrong answer: `product defect`, because a replay was recorded
- P-3.7 [AC-3.E2] After a confirmed failure of 2026-01-02, `withdrawPass` leaves the Status `guard blocked <today> (last failure 2026-01-02: <fix slug>)` and a section whose result is `blocked`. So it does after a failure that a counterexample replay had reproduced, and from the `(model only)` form. A recording that is blocked because a stored replay disagrees does the same to a Status that still says `guard failed 2026-01-02: <fix slug>`. A second withdrawal leaves the new form as it is, a recording that is blocked for another reason leaves `guard failed 2026-01-02: <fix slug>` as it is, and the next failure or pass writes its own Status.
  Wrong answer: `guard failed 2026-01-02: <fix slug>` beside a section that says `blocked`
- P-3.5 [AC-3.E4] The section of a failure has `(not run: the rule already fails with the guard on)` under `Negative controls`.
  Wrong answer: `(none)`
- P-4.1 [AC-4.E1] A build on a branch, a squash merge with the same files, a later commit that changes an uncovered file, and a pass recorded there: the line starts `checked`, names the recorded commit and says `the covered code is the same as in the build`.
  Wrong answer: `passed on another commit`
- P-4.2 [AC-4.E2] A tracker of one repo without an alias and a recording whose one repo is named `app`, on the build's own commit: the line starts `checked`. With two repos in the recording and one in the build it does not.
  Wrong answer: `passed on another commit (unknown)`
- P-4.3 [AC-4.E3] The covered function differs in the build's commit: `not checked`, with the function's name and path. The same when only a line that a writer pattern finds stands in the build's commit outside the covered ranges, and when `Coverage.json` was edited after the recording.
  Wrong answer: `checked`, because the recorded commit holds the right code
- P-4.4 [AC-4.E4] Without `Coverage.json`, a squash merge with the same files is checked, and one more changed file outside `.claude/specs/` makes it `passed on another commit`.
  Wrong answer: checked although another source file differs
- P-4.5 [AC-4.E5] The build's commit is not in the repo: `not checked: the build's commit <sha12> is not in this repo`.
  Wrong answer: `passed on another commit`
- P-4.6 [AC-4.E6] The repo's folder is renamed after the build, and the command gets the tracker file at its new place: the report beside it is written. Without a rename, a workspace run's tracker file in `.spec-ralph/runs/<run8>/` and a copy of a tracker file in another folder each write the report that they write today.
  Wrong answer: refused, because the old path has no report
- P-4.7 [AC-4.E7] A recording with the tracker file on a squash-merged checkout is `blocked`, and its reason ends with `record it with --commit <HEAD>` and the full sha. In a workspace whose specs folder is in no git repo, with the member `app`, it ends with `--commit app=<HEAD of app>`, and a recording with exactly that form is not blocked for its history. The same holds there for the tracker file of a build of one repo, which has no alias.
  Wrong answer: the reason names no other form
- P-5.1 [AC-5.E1, AC-5.I1] `report.md` names a later run and the state folder has a copy of the earlier one: exit 0, the copy has the new lines, stdout has its path, and `report.md` has the same bytes as before. When the report is the run's own, both are updated.
  Wrong answer: the later run's report gets the lines
- P-5.2 [AC-5.E2] The same without a copy, and with a copy that names another run: exit 2, the reason says that there is no copy, and no file changed.
  Wrong answer: a new copy is made from the later run's report
- P-6.1 [AC-6.E1] A failed attempt of the current model whose replay agrees on the build's covered code reads `not checked: failed; the model agrees with the code (<n> runs)`. After an edit of the model it reads `was not compared with the code at this commit`. It reads so too when the model is unchanged and only the covered function differs in the build's commit. With the same covered code at another commit than the replay's it reads as agreeing.
  Wrong answer: a failure always reads as not compared
- P-7.1 [AC-7.E1] The right token without `--go`, with `--go ""` and with `--go "  "`: exit 3, and every file of the specs folder has the same bytes.
  Wrong answer: the recording passes with the token alone
- P-7.2 [AC-7.E2] With the words `Yes, two attempts are enough` the attempt stores them, the section shows them, and after one more recording the History line of that attempt shows them. Words with a line break and with a guard marker in them stay on one line, and the file's markers stay whole.
  Wrong answer: the History shows the token only
- P-7.3 [AC-7.E3] With two decided attempts, a failure and then a pass, one of these is moved away: the evidence folder, the folder of the failure, the folder of the pass, or the `result.json` of either. Each time the recording is refused with exit 3, names exactly what is missing and both ways out, and changes no file. With the guards file gone as well, the Status alone decides. `guarded <date>`, `guarded (model only) <date>` and `guard blocked <later date> (last pass <date>)` are refused when the folder is empty and when only a failure is there, of an earlier date or of the same. `guard failed <date>: <slug>`, its `(model only)` form and `guard blocked <later date> (last failure <date>: <slug>)` are refused when only a pass of the same date is there.
  Wrong answer: recorded, because one decided attempt is still there
- P-7.6 [AC-7.E3] After such a refusal, an edit of a definition that the rule reads and an edit of a constant each make the token of that refusal wrong: exit 3, no file changed, and the message has another token. With the right token and words it is recorded, also while an older decided attempt with other rules is still there, and the section says which attempts are missing. The next recording of the unchanged model asks for nothing, and `guard-changes.mjs` lists nothing for the new baseline. When the recording with the token ends as blocked, the next one is refused again for the same ids.
  Wrong answer: the token of the refusal approves the edited model
- P-7.4 [AC-7.I1] A first recording that is blocked, one that was ended after the write-ahead and left `recheck ... in progress`, and one whose attempt folder was then deleted are each recorded again without a question.
  Wrong answer: refused, because the section names an attempt that is not there
- P-7.5 [AC-7.E4] Both guard texts show `--go` with every `--approve-property`, and say that the words are copied from the operator, never written by the agent, and prove nothing.
  Wrong answer: a command with `--approve-property` and no `--go`
- P-8.1 [AC-8.E2] Three rules with only `Broken.cfg`: one refusal that names all three files, and no run of the checker. With two of the three files it names the third. With six rules whose six missing names make the reason longer than 200 characters, the runner's output and the `reason` in `result.json` each have all six file names.
  Wrong answer: only one missing file is named
- P-8.2 [AC-8.E1] `SKILL.md`, `property-checks.md` and the runner's header say that with more than one rule every rule needs its own file, and none of them says `each further rule`.
  Wrong answer: `SKILL.md` asks for a file for each further rule
- P-9.1 [AC-9.E1] No section that the recorder writes, for a pass, a failure, a blocked and a stale attempt, has the words `implementation verifier`, and neither guard text nor `how-it-works.md` has them.
  Wrong answer: the line is still printed for a blocked attempt
- P-10.1 [AC-10.E1] The committed report's recorder sha256 is that of `guard-record.mjs`; its first line has 322 traces, 1332/1332 transitions and 0 discrepancies; and each mutant was built from this recorder.
  no twin: the wrong answer is an edit of the committed report under `.claude/`, which a twin may not make

## Verification
- `node --test plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/guard-runner-refusals.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/guard-rule-baseline.test.mjs plugins/spec-workflow/review-tracker/test/guard-bounds-approval.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/guard-changes.test.mjs plugins/spec-workflow/review-tracker/test/guard-changes-approval-scope.test.mjs plugins/spec-workflow/review-tracker/test/guard-changes-record-shape.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/guard-changes-malformed.test.mjs plugins/spec-workflow/review-tracker/test/guard-changes-null-record-fields.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/guard-report.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/guard-instructions.test.mjs plugins/spec-workflow/review-tracker/test/replay-instructions.test.mjs plugins/spec-workflow/review-tracker/test/mutation-instructions.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/replay-trace.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/guard-mutation-state.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/guard-report-replay.test.mjs`

The last three need Java, which the host has and the repo's container does not. They took 10, 28 and 25 seconds at the research base. In the build's proof list they need the operator's reason that the container cannot show them.

`guard-conformance-current.test.mjs` is red from step 2 until step 7, because the committed report names the recorder by its sha256. No lane but step 7 repairs it.

## Receipts (run once, by hand)
These need Java and the pinned checker, which the repo's container does not have. They run on the host before the build is called ready.
- R-1: the reproduction of every defect in the spec's table, in a throwaway repo with the real checker, shows the new behaviour on the finished code.
- R-2: the existing files `guard-record-replay` (76 seconds, too long for every merge) and `guard-replay`, one file per command. `guard-record-replay` runs after each merge of step 2, 3 or 4, and both run at the end.
- R-3: the eight parts of `run.mjs --verify`, one per command.
- R-4: a violated model with `TLC_FORCE_CONTAINER=1` and `TLC_SCENARIO_LIMIT_SEC=1`, whose search for the scenario takes longer than a second: `not established` with exit code 137 in the reason (127 would mean that `timeout` is not there), one outcome line `VIOLATED`, exit 1, and `docker ps -a` shows no container of the run. The same model with the default limit gives `reached`. It may pull the image; afterwards that image is removed, and nothing else in Docker.

## Protected paths
- `.claude/specs/guard-integrity.guards/KI-69/**`
- `.claude/specs/guard-integrity.conformance/KI-69/traces.normal.json`
- `.claude/specs/guard-integrity.conformance/KI-69/traces.broken.json`
- `.claude/specs/monotonic-gate-convergence.*/**`
- `.claude/specs/build-close-fixes.*/**`

## Review record
- Two runs, mode adversary, confirmation scope diff. Run `r-fd1eaf23-2c61-4f7a-8faf-38b098a59f75`: 2 cycles of 2, closed with the gate OPEN on revision `652547187179` (first 12 characters). Run `r-d4f64fe7-9d39-4b9e-89a4-f8adf1d3e7a4`, carried from the first: 1 cycle, one blind look, closed with the gate OPEN on revision `046c8944640f8967c46ac407e0aeeaab63c9898bc62b67b2b3ef1662ffad2e4e`.
- Lanes: `codex` verify, gpt-6.3-astra, high (first run only); `claude-blind` discover, claude-fable-5-2, high (both runs). Under 3 lanes, and only one in the second run, of the same vendor as the plan's author. No failover, no lens in-session. 9 of 12 paid calls.
- Findings: 15 MAJOR, 17 MINOR and 3 NOTE, all adopted. All are fixed in the plan except F-022, which ships as a known issue. Every MAJOR is attested FIXED by a lane that did not write the fix. Late findings: F-020, F-021. Escalated rejections: none.
- Last verdict: SHIP, with 1 MINOR and 3 NOTE. They are fixed in the plan, and the reviewer attested F-029 to F-032 as fixed.
- Operator's answers: F-026 (a replay that disagrees after a confirmed failure) is fixed in the plan, with a pin (P-3.7), and does not ship as a known issue; F-022 is accepted as a known issue; local Docker is in service (see Service status).
- Unreviewed residue: Codex did not see the edits after revision `652547187179`. The minor fixes of the first run have no attestation of their own, except F-026; the blind look covered the edits made after that revision.
- Approval: the operator said before the blind look that the plan is approved if it finds no must-fix. It found none.
- After approval, unreviewed: the status line and this record.
- Syntheses: `review-synthesis-c1.md` and `review-synthesis-c2.md` (two revisions) of the first run, `review-synthesis-c1.md` of the second, each in `review-run/<run id>/`.
- Known issues: 1, in `.claude/specs/spec-guard-fixes.known-issues.md`.
