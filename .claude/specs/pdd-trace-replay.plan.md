# Plan: Guard models compared with the real code
> Status: DRAFT

Spec: `.claude/specs/pdd-trace-replay.md` (APPROVED by user on 2026-12-24).

## Context

A guard that says "holds" checks a small model, not the code. This plan adds a command that runs the real code, logs each step, and lets the model checker say whether the model allows the log. It connects the three guards of this repo that were never compared with the code, and it closes the gap by which a rule could change without approval after a failed first recording.

What was tried before planning (`.claude/specs/pdd-trace-replay.evidence/`):
- A trace check made from the model's own `Next` was run on KI-20 and KI-2 with the pinned TLC. It rejects a wrong input, a step left out, a changed value and a refusal the model does not share, and names the line. 400 logs took 1 s, 150 of KI-2's larger logs 1.3 s.
- 72 KI-20 runs (60 different) were made with the tracker's own tools and judged (`ki20-trial.txt`). The committed model rejects the six in which a FIXED leaves a flag unanswered for the second time. With `DemoteUnanswered = "always"` all 72 are accepted.
- One real build with one real iteration was made first (4 to 5 s on the Mac). Each run then restored the saved state files and went on with real calls. That took 0.4 to 0.6 s a run.
- KI-2's steps were made with the tracker's own tools too, over two review cycles (`ki2-trial.mjs`): 6 to 8 s for a run made from nothing.
- The committed KI-20 model prints `VIOLATED` today: it still describes the code before its fix.

Design choices:
- **The model's own `Next` is reused, not written again.** Every action call in `Next` is replaced by a copy of the action that also demands the logged name and inputs. So the values an input may take are the model's own, and a guard needs no trace module of its own. The copies have names of the same length, because TLA+ reads lists by column.
- **The checker fills in nothing.** The spec allows steps the log does not show (D5). Leaving them out is stricter and simpler: a driver that skips a step is rejected.
- **The code runs in a plain copy of the commit, not a git worktree.** `git read-tree` into an index file outside the repo and `git checkout-index` into a temporary folder write nothing to the repo. Nothing is left behind there even when the command itself is killed.
- **The driver is told how many runs to make.** The control with the guard removed needs only the first few, which halves the time.

## Load-bearing assumptions
- The pinned TLC evaluates `~ENABLED` of the copied `Next`, and prints one `PrintT` line per step with one worker. Seen on KI-20 and KI-2 (`trace.mjs`, `trace-trial.txt` in the evidence folder).
- `Next` of all 12 models on this machine names its actions, except KI-11 of `messages-v2-ppm` and KI-1 of `messages-v2-ppm-ki-11`, which have an unnamed conjunction. Those two get `not established` until their model names the step.
- Each replay test ends within two minutes on the Mac. Measured for KI-20 only (0.4 to 0.6 s a run after a shared start). KI-2 needs a new start for every different first cycle, about 5 s each. KI-14 was not run: a reproduction adds a stand-in deployment, which took 0.4 s in the KI-2 trial. Step 10 says what a driver does if it does not fit.
- The build does not change `review-tracker/server/`. The covered files therefore stay as they are from the base to the merge.

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | `feat/pdd-guards` (local, not pushed; Spec A's build is running, its result is not in this commit) | `388f0c8f1dd976d855d32372784a84826c400d7b` |

The paths Spec A creates or changes (`guard-report.mjs`, the bounds rule in `guard-record.mjs`, several tests) are checked again, and this table is updated, once Spec A has landed.

## Service status
| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| TLC (the pinned jar tla2tools 1.7.4 with a local Java 11 or newer) | in service | "Confirm all in service" (2026-12-25) | it checked KI-2, KI-14 and KI-20 on this Mac on 2026-12-25 (39 s, 2 s, 1 s), and the build image of recipe `8371e8f6` has it with Java 17; chat and meeting notes were not searched | steps 1, 3, 4, 6, 7, 9, 10, 11, 12 and their tests; receipts R-1 and R-2 |
| OrbStack (local Docker Compose, the environment recipe's `tracker` service) | in service | "Confirm all in service" (2026-12-25) | `docker info` answered 29.10.2 on 2026-12-25; no open pull request in this repo | the build's preflight and container receipts; no step's code calls it (the drivers use the stand-in Docker) |
| TypeSafe (picks effort, reviews edits to existing tests) | in service | "Confirm all in service" (2026-12-25) | key present and live routing saved on 2026-12-25 | effort routing of every lane; no step's code calls it |

## Stakes
- Never acceptable: a model shown as agreeing with the code when it was not compared, disagreed, or has changed since; a rule changed without approval that still passes; a replay that touches real data, the repo's files or an open build; an open build broken by the update; and the defaults (money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone).
- Routine scale and workflow: one operator; a handful of guards recorded after a build; a replay of 100 to a few hundred runs, by hand after a build and by this repo's own build checks; one replay at a time.
- Acceptable to ship and fix later: a good model or a valid driver refused; an unclear reason; a slow replay; a small guard that cannot reach 100 different runs and so stays `not established`; a replay that has to be run again by hand.

## Steps

All new scripts are under `plugins/spec-workflow/skills/spec-guard/scripts/`. "The conformance folder" of an entry is `<specs dir>/<slug>.conformance/<KI>/`. It holds:
- `replay.json`, the view: `{"schema_version": 1, "driver": ["node", "driver.mjs"], "timeout_sec": 600, "runs": 120, "control_runs": 20, "view": ["<variable>", ...]}`;
- `edit.json`, the edit that removes the guard, in the form of Spec A's twins: `{"edits": [{"file", "before", "after"}]}`;
- the driver: every other file outside `results/`;
- `results/<id>.json`, one file per replay, named like a guard attempt (`20261225T120000Z-001`).

A driver is started with `--runs <n>` added to its command. It prints one JSON object per line: `{"run": 1, "action": "Record", "inputs": {"v": "FIXED"}, "state": {"iter": 1}}`, with `"refused": true` when the code did not take the action. The first line of a run has the action `Init`. The last is `{"run": 1, "end": true}`. In `state`, a TLA+ set is written `{"$set": [...]}`.

### Step 1. Judge logged runs against a model
Depends on: none
Files: `plugins/spec-workflow/skills/spec-guard/scripts/replay-trace.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/replay-guard.mjs`, `plugins/spec-workflow/review-tracker/test/replay-trace.test.mjs`
Builds on: `.claude/specs/pdd-trace-replay.evidence/trace.mjs` (the tried version), `.claude/specs/monotonic-gate-convergence.guards/KI-20/Attest.tla`, `plugins/spec-workflow/skills/spec-guard/scripts/conformance/gen-traces.mjs` (pinnedJar, how TLC is started), `plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh` (the pinned sha256 :75)

- `readModel(dir)` reads the `.tla` files without comments and strings: top-level definitions with their parameters, and the variables. A definition whose head it cannot read, a name defined twice, or `INSTANCE` is a problem that ends in `not established`.
- `modelShape(model, cfg)` finds `Init` and `Next` from `SPECIFICATION` (which must be `Init /\ [][Next]_<vars>`) or from `INIT` and `NEXT`. The actions are the definitions named in `Next` that contain a primed variable. A definition named there that only says `UNCHANGED` changes nothing and need not be shown. A primed variable in `Next` itself, or an action reached only through another definition, is a problem that names it.
- `ruleVariables(model, cfg)` lists the variables that the rules of the normal configuration read, following every definition by name. Indented definitions count as part of the definition above them and also under their own name, so a variable can be listed too often but never missed.
- `judge(dir, runs, view)` copies the model to a temporary folder, writes the trace module and its configuration (the constants of the normal configuration, no rules), runs the pinned TLC with one worker and deadlock checking off, and returns per run `accepted`, or the first line the model cannot follow. For each line in order the model must take the named action with the logged inputs and end with the logged values. For a refused line the action must be impossible with those inputs in the state reached, and the logged values must be the current ones.
- The verdicts count only when TLC exited 0, said that no error was found, reported 0 states left on its queue, and every run printed its start line. Anything else, also a time limit of 300 s, is `no verdict` with TLC's first error line.
- A value is a boolean, a whole number, a printable ASCII string, a list, a record or a set; anything else, or an input whose name is not a parameter of the action, is `a line cannot be read`.
- When the model has more than one state that fits the log after a line, there is no verdict, and the reason names the run and the line: a free choice of a variable outside the view could otherwise explain a run in a way the code did not take. Each fitting state prints its own line, so the count shows it.
- Comments in the configuration nest, as in TLC. A `<-` in the constants is a problem like the ones above, because a rule could then read a definition by another name.
- The jar and its sha256 are resolved as `gen-traces.mjs` does; an unpinned jar or no Java 11 is refused. The test helper finds the jar from the real home folder before a test replaces `HOME`, and passes it on as `TLA2TOOLS_JAR`. When there is no jar or no Java the tests fail; they are not skipped.
- The test helper builds a small guard in a temporary repo: a model with two actions, one of them with an input, and a rule; a script that is the "real code"; a driver; an edit. Later steps use it.

Acceptance condition: a log is accepted only when the model can take every line with its own inputs.
Falsifying example: a log whose input is wrong but whose end state is right, accepted because the checker chose another input.

### Step 2. Run a driver on a copy of a commit
Depends on: step 1
Files: `plugins/spec-workflow/skills/spec-guard/scripts/replay-driver.mjs`, `plugins/spec-workflow/review-tracker/test/replay-driver.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (replayCounterexample :1372, how a declared command is run and limited), `plugins/spec-workflow/review-tracker/server/test-paths.mjs` (isTestPath)

- `runDriver({repo, commit, driverFiles, config, runs, edit})` makes one temporary folder with the copy of the commit, a copy of the driver's files, and a home, temp, state, config, cache and data folder of its own. The copy is made with `git read-tree` into an index file in that folder and `git checkout-index`. No command writes to the repo.
- The driver runs with the copy as its working directory. A word of its command that names one of its files means the copied file. Its environment holds only: `HOME`, `TMPDIR` and the `XDG_*` folders above, `PATH` made of the folders of `node` and `git` and the system folders, and `LANG`. None of the caller's variables is passed on.
- After `timeout_sec` the driver, its process group and its descendants are killed.
- With `edit`, the edits are applied to the copy first, by the rules of Spec A's twins. The edit is refused when a `before` does not occur exactly once, when it changes nothing, or when a file is not one that `Coverage.json` covers, or is a test file.
- The output is read into runs. A line that is not such an object, a run without `Init` first or `end` last, a number of runs other than the one asked for, an exit code other than 0, or a time limit gives a reason and no runs.
- The temporary folder is removed in every way the function can end.

Failure invariant: whatever fails, the repo's files, branches, worktree list and `.spec-ralph` folder are what they were.
Failure sweep: `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-driver.test.mjs`

Acceptance condition: the driver sees only its own copy and folders, and the repo is unchanged.
Falsifying example: a driver that reads the real `HOME` and writes into the open build's state.

### Step 3. Decide the verdict
Depends on: steps 1, 2
Files: `plugins/spec-workflow/skills/spec-guard/scripts/replay-verdict.mjs`, `plugins/spec-workflow/review-tracker/test/replay-verdict.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs` (readCoverage :163)

- `decide({modelDir, folder, config, repo, commit})` reads the model, runs the driver and the checker with the functions of steps 1 and 2, and returns `{verdict, reason, facts}`. It writes nothing.
- Order: check that the view holds every variable the rules read; run the driver; judge the runs; judge the changed logs; run the driver again with the guard removed (`control_runs` runs) and judge those. It stops at the first thing that decides the verdict.
- `disagrees` when any run is rejected. This comes before every reason for `not established` that is found after the runs are judged. The reason is `run <r>, line <l>: the model cannot take <action> with <inputs>`, for a refused line `the model can take <action> with <inputs>, which the code refused`, for the first rejected run.
- `not established` when: the model or the driver gives a reason (steps 1 and 2); fewer than 100 runs differ in their actions, inputs and refusals; an action is not shown by any line that was taken, naming it; the view leaves out a variable a rule reads, naming it; a changed log is accepted, naming the variable; the edit is refused; the driver without the guard does not complete its runs; none of those runs is rejected.
- The changed log of a variable: the first line, not the first or last of its run, whose value of that variable is the same as on the line before and after it, gets another value of the same type. When no run has such a line, the first line of the first run is changed. Another value is one the logs show for that variable, else `TRUE` for `FALSE`, the number plus one, or the string with a letter added; in a list, record or set the first such value inside it.
- `facts` holds the numbers of runs and of different runs, how often each action was taken and refused, the first rejected run and line, the outcome of each control, and the checker's jar and Java.

Acceptance condition: `agrees` appears only with 100 different runs, every action shown and both controls passed.
Falsifying example: a driver that logs one step 200 times and gets `agrees`.

### Step 4. The replay command and its results
Depends on: step 3
Files: `plugins/spec-workflow/skills/spec-guard/scripts/guard-replay.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/replay-results.mjs`, `plugins/spec-workflow/review-tracker/test/guard-replay.test.mjs`, `plugins/spec-workflow/review-tracker/test/replay-results.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (parseArgs :1161, resolveCommit :1235, findRow :131, walkModel :832), `plugins/spec-workflow/skills/spec-guard/scripts/conformance/report.mjs` (verdictLine :158), `.claude/specs/guard-integrity.conformance/KI-69/conformance.json`

- `node guard-replay.mjs <specs dir> <slug> <KI> <model dir> --commit <40-hex> [--repo <path>]`. Its last line is `agrees`, `disagrees: <reason>` or `not established: <reason>`. Exit 0, 1 or 2.
- Exit 3 and nothing written: no `replay.json`, driver or `edit.json`; a `replay.json` with a missing or unknown key; no row for the entry in the known-issues file; no `Coverage.json`, or one that names more than one repo; an unknown commit; no pinned checker.
- `addResult(folder, result)` writes `results/<id>.json` as a new file with an id after every existing one. It never opens an existing one for writing. The result holds the verdict, the reason, the date, the repo, the commit, the facts of step 3 and the digests.
- `digestsOf` gives the sha256 of the model folder (computed as the recorder's `model_digest`), the driver, the view, the edit, and each file that `Coverage.json` covers, read at the commit. The command takes them before the driver runs. When they differ at the end, the verdict is `not established: <what> changed during the replay`.
- `modelAndCode({specsDir, slug, id, digests})` reads the results and gives one of four states with its text:
  - `disagrees` when a result `disagrees` and no later result `agrees`. A later `agrees` counts only when its commit is the one that disagreed or not an ancestor of it. A result that is there but cannot be read counts as one that disagreed. `not established` in between changes nothing.
  - `agrees` when the latest result is `agrees` and every digest is the same.
  - `changed`, naming the model, the driver, the view, the edit or the code files that differ, when the latest result is `agrees` and a digest differs.
  - `not compared` otherwise; after a `not established` it gives that reason.
- For `guard-integrity` KI-69 it reads that guard's own `conformance.json` instead. The state is `agrees` when the verdict line starts with `conformance tested:`, the file's recorder sha256 is that of `guard-record.mjs` at the commit, and its model digest is that of the current model folder. Otherwise it is `changed` or `not compared`.
- `replay-results.mjs` imports nothing from `guard-record.mjs`, which will import it.

Acceptance condition: a result counts only while everything it was made from is unchanged.
Falsifying example: a driver edited after the replay, with the old result still read as `agrees`.

### Step 5. A changed rule always needs approval
Depends on: none
Files: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`, `plugins/spec-workflow/review-tracker/test/guard-rule-baseline.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (propertyTokens :2110, propertyBaseline :2126, propertyChanged :2139, the approval block :1862-1884, the token check :1770-1782, and Spec A's rule for bounds with its baseline)

- The baseline of the rules and the description is the latest attempt the pinned checker decided: outcome `pass` or `failed`, readable, not in custom mode. That is the same attempt Spec A's rule for bounds uses, and one function finds it for both.
- An attempt recorded with full definition hashes is compared by them, an older one by the shorter hashes it has.
- The rule holds for every guard, with or without a coverage list. New attempts always record the full hashes and an approval.
- When something differs, the attempt is blocked and the checker is not run. The reason is `property changed; not approved: <the description, or the names of the rules> (approve with --approve-property <token>)`. A change of rules and bounds at the same time gives one reason with one token, as Spec A's combined token does. The reason comes before drift, like the one for bounds.
- A wrong token is refused on every guard, as it is today on a covered one.
- An approval given with a recording that the checker then did not decide has to be given again.

Acceptance condition: no recording runs the checker with a rule that differs from the last decided one unless its token was given.
Falsifying example: a guard that failed, then passes with a weaker rule and no question.

### Step 6. The recorder knows the replay
Depends on: steps 4, 5
Files: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/guard-replay.mjs`, `plugins/spec-workflow/review-tracker/test/guard-record-replay.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (evidenceClassLines :433, renderSection :460, nextStatus :534, record :1724, the order of the reasons :2010-2025, writeAhead :2225, publishAttempts :2291)

- `record` asks `modelAndCode` before it takes the publication lock, beside the reading of the model. A replay that ends later withdraws the pass itself, under the lock. In the state `disagrees`, or when the conformance folder is there but cannot be read, the attempt is blocked and the checker is not run. The reason names the replay's id and run. It comes after an unreadable input or a broken model, and before drift.
- `result.json` keeps the state and its text under `model_and_code`.
- A section gets a fourth line under its evidence classes, `model and code: <text>`, with the text one of:
  - `agreed with the code at <sha12> in <n> runs (replay <id>)`;
  - `model not compared with the code`, with the reason of a `not established` when there is one;
  - `disagrees with the code (replay <id>, run <r>, line <l>)`;
  - `no longer current: <what> changed since replay <id>`.
  An attempt from before this change reads `model not compared with the code`.
- The new export `withdrawPass({specsDir, slug, id, reason})` takes the publication lock and publishes the entry as if its latest attempt were a blocked one with that reason, as the write-ahead does. A Status that starts with `guarded` is demoted. An entry with no attempt and no `guarded` Status is left alone.
- `guard-replay.mjs` calls it when a replay ended with `disagrees`, after the result was written. When the lock cannot be had, the message says that the entry still shows its old result and that the command has to be run again. The next recording is blocked in any case.
- A guard with no conformance folder is recorded as before.
- The functions that the KI-69 guard covers keep their bodies: the new line comes from `evidenceClassLines`, and `withdrawPass` calls `publishAttempts`.

Acceptance condition: a model that disagreed cannot be recorded as a pass until a later replay agrees.
Falsifying example: the model edited after a disagreement, recorded, and shown as `guarded`.

### Step 7. The build report says whether the model was compared
Depends on: step 6
Files: `plugins/spec-workflow/skills/spec-guard/scripts/guard-report.mjs`, `plugins/spec-workflow/review-tracker/test/guard-report-replay.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-report.mjs` (Spec A step 5: which commits count as the build's final one)

- Each entry's line in "Checked within bounded models" ends with one of `; the model agrees with the code (<n> runs)`, `; the model disagrees with the code (replay <id>)`, `; the model was not compared with the code at this commit`.
- It says `agrees` only when `modelAndCode` gives `agrees` for the code at the build's final head, and the replay's commit is that head or a later commit that differs from it only under `.claude/specs/`. The function that decides this for the attempt decides it for the replay.
- An entry whose state is `disagrees` is listed as `not checked: the model disagrees with the code`, also when its latest attempt passed.
- KI-69 of `guard-integrity` has no commit in its own result. Its line says `agrees` while the result matches the recorder at the final head and the model.

Acceptance condition: a replay of other code never reads as agreeing.
Falsifying example: a replay made before the last fix of the build, shown in that build's report as `agrees`.

### Step 8. List past rule changes without approval
Depends on: step 5
Files: `plugins/spec-workflow/skills/spec-guard/scripts/guard-changes.mjs`, `plugins/spec-workflow/review-tracker/test/guard-changes.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (readAttempts :306, orderAttempts :755, approvalToken :262, recordedRules :2120)

- `node guard-changes.mjs <specs dir>` reads every `<slug>.guards.evidence/<KI>/` in the folder and prints one line per pair of consecutive decided attempts whose rules or description differ and whose later one has no approval of its own rules: `<slug> <KI>: <attempt> -> <attempt>: changed <the description, rule names>`. A rule that only one of them has is named too.
- Two attempts are compared by the full hashes when both have them for every rule, else by the shorter ones. An attempt that cannot be read, or a pair with no hash in common, is listed as `<slug> <KI> <attempt>: cannot be compared: <why>`.
- Exit 0 with nothing to list, 1 with a list, 2 for a usage error. It writes nothing.

Acceptance condition: the known case (KI-11 of `messages-v2-ppm`) would be listed.
Falsifying example: an unreadable attempt between two others, silently skipped.

### Step 9. The three models describe today's code
Depends on: none
Files: `.claude/specs/monotonic-gate-convergence.guards/KI-2`, `.claude/specs/monotonic-gate-convergence.guards/KI-14`, `.claude/specs/monotonic-gate-convergence.guards/KI-20`, `plugins/spec-workflow/review-tracker/test/connected-guards-current.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs` (report, resync), `plugins/spec-workflow/review-tracker/server/impl.mjs` (record_lane_attest :8960-9195, settleCapped :10514), `plugins/spec-workflow/review-tracker/server/gate-model.mjs` (capOf :290), `.claude/specs/monotonic-gate-convergence.guards.evidence/KI-20`

- Bring each coverage list up to date with `guard-maintain.mjs`: KI-2 loses the three exclusions in a test file that is gone; the items of KI-14 and KI-20 that the report calls `unlocated` are found again. Every other line of the report is dealt with the same way. Then `resync`, and the `bound:` and `mirrors:` comments of the models get today's commit and lines.
- KI-20: `Normal.cfg` sets `DemoteUnanswered = "always"`, because an unanswered FIXED is lowered on every flagged run. The comments of `Attest.tla` say so. `Broken.cfg` keeps `"never"`.
- KI-14 and KI-2: a change in a model's actions is allowed only when step 11 or 12 shows that the code does something else and the rule still holds. `Property.md`, the definitions in `Rules.tla`, and every other constant stay as they are.
- If today's code breaks a rule, stop and say so in the final message. No model is changed to accept it.

Acceptance condition: the drift report is empty for the three guards, and each holds with its guard and is violated without it.
Falsifying example: a rule reworded so that a changed model passes.

### Step 10. Connect KI-20
Depends on: steps 4, 9
Files: `.claude/specs/monotonic-gate-convergence.conformance/KI-20`, `plugins/spec-workflow/review-tracker/test/helpers/replay-connected.mjs`, `plugins/spec-workflow/review-tracker/test/replay-ki20.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (createNewRulesBuild :177, drivers :232, installFakeDocker :206), `plugins/spec-workflow/review-tracker/test/helpers/env.mjs` (setupTestEnv), `plugins/spec-workflow/review-tracker/server/impl.mjs` (record_lane_attest :8960-9195), `.claude/specs/pdd-trace-replay.evidence/ki20-trial.mjs` (the tried version)

What every driver of steps 10 to 12 does:
- It creates real builds with `monotonic_gate` and `plan_adherence` on, through the test helpers of the checked-out commit, with the stand-in Docker and a script as executor. It takes each step by calling the tracker's tool for it. It reads every logged value from the state file the call leaves, never from its own bookkeeping.
- **An input is written from what the driver did before the call, never from the call's result.** An input it cannot bring about on the real code is left out of the scenarios.
- It logs a refused step by making the call and seeing the tracker refuse it. A call that is not refused is logged as taken.
- It goes on from the state it finds. When a lane closes earlier than the scenario expects, the run ends there.
- Runs share a start: the build and its first steps are made once with real calls, the run's state files are saved, and each run restores them and goes on with real calls. The log of the shared steps is part of each run. A step that changes the git repo (an iteration, a merge) needs a start of its own.
- The scenarios have a fixed order, and one of the first 20 breaks the rule when the guard is removed. At most four processes run them side by side.
- The whole test file ends within two minutes on the Mac. If it does not, the scenarios that need a start of their own are cut first, to no fewer than 105 runs. If it still does not fit, say so.
- The test copies the plugin and the three guards into a temporary repo, commits it, runs `guard-replay.mjs` there and checks the verdict. The helper does this for all three.

For KI-20:
- The view is `iter`, `laneStatus`, `taskStatus`, `flagged`, `misses`, `lastUnanswered`, `reviewRule`. A flag comes from an executor that removes an assertion. `converges` is true when the attester's answer has a reproduction block that is filed as a note.
- The edit makes `record_lane_attest` lower no FIXED for an unanswered flag.
- Refused: an iteration while the lane waits for its attestation, an attestation before the iteration, and an iteration after the task is done.

Acceptance condition: the replay ends with `agrees` on the build's code.
Falsifying example: a driver that works out `laneStatus` itself and so agrees with any code.

### Step 11. Connect KI-14
Depends on: step 10
Files: `.claude/specs/monotonic-gate-convergence.conformance/KI-14`, `.claude/specs/monotonic-gate-convergence.guards/KI-14`, `plugins/spec-workflow/review-tracker/test/replay-ki14.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (execRules :116), `plugins/spec-workflow/review-tracker/server/impl.mjs` (priorVerifiedPass :7122, notesOnly :9119, unconfirmedPartial :9132)

- The view is every variable of the model but `notesHeld`. `verified` and `credit` come from the task's reproductions and their recorded container runs. The stand-in Docker answers each run of a reproduction with a pass, a failure or an error.
- `others` is false when the attester leaves an earlier finding without an answer, and true when every earlier finding is answered FIXED.
- The edit takes `allVerifiedPass` out of the notes-only condition.
- Refused: an iteration while the lane waits for its attestation, and an attestation of a lane that is done.
- Most runs have one or two iterations and a few have three.
- When a run is rejected because the model leaves out something the code does, and the rule holds in that run, the model gets it. When the rule is broken in that run, stop and say so.

Acceptance condition: the replay ends with `agrees` on the build's code.
Falsifying example: `others` set to whatever makes the model follow the result.

### Step 12. Connect KI-2
Depends on: step 10
Files: `.claude/specs/monotonic-gate-convergence.conformance/KI-2`, `.claude/specs/monotonic-gate-convergence.guards/KI-2`, `plugins/spec-workflow/review-tracker/test/replay-ki2.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (ledger_add :4137, link_duplicate :5470), `plugins/spec-workflow/review-tracker/server/impl.mjs` (record_wave_gate, settleCapped :10514), `.claude/specs/pdd-trace-replay.evidence/ki2-trial.mjs`

- The view is `findings`, `reports`, `seq`, `cycle` and `gated`. Findings are numbered in the order they were added. A report's `seq` is its place among the reports, in the tracker's own event order. `st.keys` are the places of the reports that the recorded settlement names.
- `NewFinding` is `ledger_add`, `ReReport` is `ledger_add` with `duplicate_of`, `Link` is `link_duplicate`, `WaveGate` is `record_wave_gate`, and `NextCycle` is the next wave up to `open_wave_gate`. Receipts come from the stand-in Docker.
- The shared start is a build whose first gate has just opened. A second cycle needs a start of its own per different first cycle, so a few first cycles carry many different second ones.
- The edit makes a report from a later cycle cappable whenever it is an original one.
- Refused: linking a finding to itself, linking one that is already linked, and linking one that has duplicates of its own.
- Known limit: the tracker still takes a finding after the wave's gate was recorded, and the model does not have that step. No scenario does it. It goes into the known-issues file of this plan.

Acceptance condition: the replay ends with `agrees` on the build's code, with runs that link in both directions in the second cycle.
Falsifying example: a driver that logs only first-cycle steps, so the later-cycle rule is never exercised.

### Step 13. The recorder's own conformance report is current again
Depends on: steps 5, 6
Files: `.claude/specs/guard-integrity.conformance/KI-69/conformance.json`, `.claude/specs/guard-integrity.conformance/KI-69/Conformance.md`, `plugins/spec-workflow/skills/spec-guard/scripts/conformance/mutants.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs`, `plugins/spec-workflow/review-tracker/test/guard-conformance-current.test.mjs` (Spec A step 3), `.claude/specs/guard-integrity.conformance/KI-69/traces.normal.json`

- Run `node plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs` once and commit the two files it writes. `mutants.mjs` changes only if a mutant's anchor text moved. The model, its traces and the replay harness do not change.
- If a trace no longer conforms, the recorder change of step 5 or 6 is wrong: say so instead of editing the harness.

Acceptance condition: the committed report is bound to the recorder that ships and says 0 discrepancies over all 1332 transitions.
Falsifying example: the report's sha edited by hand while the replay was not run.

### Step 14. Instructions and the release
Depends on: steps 7, 8, 11, 12, 13
Files:
- `plugins/spec-workflow/skills/spec-guard/SKILL.md`, `plugins/spec-workflow/skills/spec-guard/property-checks.md`
- `docs/development.md`, `plugins/spec-workflow/README.md`
- `.claude-plugin/marketplace.json`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `plugins/spec-workflow/.codex-plugin/plugin.json`, `plugins/spec-workflow/.antigravity-plugin/plugin.json`, `plugins/spec-workflow/plugin.json`
- `plugins/spec-workflow/review-tracker/test/replay-instructions.test.mjs`, `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/SKILL.md` (Modes, Conformance (E4, KI-69) :91-100), `plugins/spec-workflow/skills/spec-guard/property-checks.md`, `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs` (P-7.3 :105)

- Both guard files say how to write a driver, a view and an edit that removes the guard, with the formats above, and the rule about inputs of step 10. Both say, word for word: "A replay runs the repo's own code: run it only after the operator's Go.", "`not established` is never reported as agreeing." and "Never change a model to accept a run that breaks the rule: that run is a defect in the code."
- `SKILL.md` has the replay command, the command of step 8, the texts of the new section line, what blocks a recording after a disagreement, and that a changed rule needs approval on every guard. Its list of evidence classes has the fourth line. Its table and its quoted text still match the recorder's own words.
- The plugin gets the next minor version in every manifest and a section at the top of the README's releases. The tracker's version stays, because the tracker does not change. Test P-7.3 of `plan-citation-docs.test.mjs` expects the new plugin version. `docs/development.md` gains a row per new test file.

Acceptance condition: the texts state the four points, and every version agrees.
Falsifying example: `SKILL.md` still telling the operator to change the model until the replay agrees.

## Critical files
- `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`: written by step 5, then by step 6. Step 13 runs after both.
- `.claude/specs/monotonic-gate-convergence.guards/`: written by step 9, then KI-14 by step 11 and KI-2 by step 12, only as those steps allow.
- Not changed: everything under `plugins/spec-workflow/review-tracker/server/`, the KI-69 model with its traces and harness, `tlc-check.sh`, `guard-maintain.mjs`, recorded attempts, the environment recipe.

## Protected paths
- `plugins/spec-workflow/review-tracker/server/**`
- `.claude/specs/*.guards.evidence/**`
- `.claude/specs/guard-integrity.guards/**`

## Reused utilities
- `readCoverage` (`guard-maintain.mjs`); `approvalToken`, `orderAttempts`, `publishAttempts` and the publication lock (`guard-record.mjs`); `isTestPath` (`server/test-paths.mjs`).
- The test helpers `realign.mjs` and `env.mjs`, also for the drivers.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 4 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-replay.test.mjs` |
| AC-2 | 3 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-verdict.test.mjs` |
| AC-3 | 3 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-verdict.test.mjs` |
| AC-4 | 2 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-driver.test.mjs` |
| AC-5 | 4 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-results.test.mjs` |
| AC-6 | 6 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-record-replay.test.mjs` |
| AC-7 | 7 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-report-replay.test.mjs` |
| AC-8 | 10, 11, 12 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-ki20.test.mjs plugins/spec-workflow/review-tracker/test/replay-ki14.test.mjs plugins/spec-workflow/review-tracker/test/replay-ki2.test.mjs` |
| AC-9 | 9 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/connected-guards-current.test.mjs` |
| AC-10 | 5 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-rule-baseline.test.mjs` |
| AC-11 | 8 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-changes.test.mjs` |
| AC-12 | 13 | [behavioral_test] [existing] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-conformance-current.test.mjs` |
| AC-13 | 14 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-instructions.test.mjs` |
| AC-14 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-trace.test.mjs` |

## Pins

"The small guard" is the one step 1's helper builds. Its checker runs are real runs of the pinned TLC. Attempts and results that must already exist are written into their folders by the test. A pin's test is in the test file of its criterion, with these exceptions: P-1.1 and P-1.4 are in `replay-trace.test.mjs`, P-5.1 and P-5.3 are in `guard-replay.test.mjs`, P-7.1 is in `guard-record-replay.test.mjs`, and P-8.1, P-8.2 and P-8.3 are in `replay-ki20.test.mjs`, `replay-ki14.test.mjs` and `replay-ki2.test.mjs`.

- P-1.1 [AC-1.E1] `judge` accepts a run of the small guard's code. It rejects the same run with, in turn: an input changed to another value the model allows, the action name changed to the other action, one value of the state changed, and a line left out. Each rejection names that line, or for the missing line the one after it.
  Wrong answer: the run with the changed input is accepted because its end state fits.
- P-1.2 [AC-1.E1, AC-1.E2] `guard-replay.mjs` on the small guard ends with `agrees` and exit 0. With the code changed so that one input is handled differently it ends with `disagrees`, exit 1, and the output names the first run with that input and its line.
  Wrong answer: the output names the last rejected run.
- P-1.3 [AC-1.E3] With `replay.json`, the driver's file or `edit.json` missing, or an unknown key in `replay.json`, it exits 3 and the specs folder's files are byte for byte the same.
  Wrong answer: it exits 2 and leaves a result file.
- P-1.4 [AC-1.E1] With a small guard whose model also changes a variable outside the view by a free choice, `judge` gives no verdict, and the reason names the run and the line. With that variable in the view the same runs are judged.
  Wrong answer: the runs are accepted because one of the choices fits.
- P-2.1 [AC-2.E1] With `decide`, a driver that prints 150 runs of which 99 differ gives `not established` and the reason holds `99`. With 100 different ones it gives `agrees`. Runs that differ only in their logged values count as the same.
  Wrong answer: 150 runs count as enough.
- P-2.2 [AC-2.E2, AC-2.I1, AC-14.I1] A driver that never takes the second action gives `not established` naming that action, also when the second action appears in refused lines only. The model's step that changes nothing is not asked for.
  Wrong answer: the refused lines count as showing the action.
- P-2.3 [AC-2.E3] A view without a variable that the rule reads only through another definition gives `not established` naming the variable, and the driver was not started.
  Wrong answer: only variables written in the rule itself are looked for.
- P-2.4 [AC-2.E4] Each of these gives `not established` with its own reason: the driver exits 1 after printing valid runs, it runs past its limit, it prints a line that is not JSON, a run has no `end`, it prints one run fewer than asked, and the checker is stopped by a run whose value has another type than the model's.
  Wrong answer: the valid runs printed before the exit are judged and agree.
- P-3.1 [AC-3.E1] With a model that sets one observed variable freely at every step, the verdict is `not established` and the reason names that variable. With the small guard, the result lists every observed variable as `rejected`.
  Wrong answer: one rejected change is taken as enough for all variables.
- P-3.2 [AC-3.E2] With an edit that changes a covered file but not its behaviour, the verdict is `not established` and says that no run without the guard was rejected. The result holds the number of runs of that control.
  Wrong answer: an edit that applied counts as a control that passed.
- P-3.3 [AC-3.E3] Each of these gives `not established` with a reason naming the edit: a `before` found twice, a `before` that is not there, a file that no covered item names, a test file, and an edit after which the driver crashes.
  Wrong answer: the crash of the driver counts as a rejected run.
- P-4.1 [AC-4.E1] A driver that prints its environment and folders shows a `HOME`, a temp and a state folder inside the run's own folder, no `REPLAY_CANARY` that the caller had set, and a working directory that is not the repo. The same holds for the run with the edit, and the repo's own copy of the edited file is unchanged.
  Wrong answer: the caller's variable is visible.
- P-4.2 [AC-4.E2] After `runDriver` with a driver that ended well, one that crashed, one that was killed by its limit while a child process of it was still writing, and one with the edit: the repo's `git status --porcelain --ignored`, branches, worktree list, index file and `.spec-ralph` folder are the same as before, its temporary folder is gone, and the child process has ended. When the process that called `runDriver` is itself killed, the same things in the repo are unchanged.
  Wrong answer: the child process goes on after the driver was killed.
- P-5.1 [AC-5.E1] The result of an agreeing replay of the small guard has the verdict, the commit, 120 runs, both actions with their counts, both controls, and a sha256 for the model folder, the driver, the view, the edit and the covered file. Each equals one the test computes from the files.
  Wrong answer: the covered file's hash is that of the working copy and not of the commit.
- P-5.2 [AC-5.E2] `modelAndCode` gives `agrees` for a result whose digests match. With one byte changed in, in turn, a model file, the driver, `replay.json`, `edit.json` and the covered file at the commit, it gives `changed` and names exactly that one.
  Wrong answer: a changed driver is not noticed.
- P-5.3 [AC-5.I1] After three replays there are three result files, and the first two are byte for byte what they were. A replay started when a result with a later id than the clock's exists gets an id after it.
  Wrong answer: a replay in the same second replaces the earlier file.
- P-5.4 [AC-5.E2, AC-6.E2] `modelAndCode` gives `disagrees` for each of: a result `disagrees` followed by `not established`; one followed by an `agrees` of an earlier commit in its history; and a latest result file that is not JSON. A later `agrees` on the same commit gives `agrees`.
  Wrong answer: the latest result alone decides.
- P-6.1 [AC-6.E1, AC-6.E2] With a result that disagreed, a recording of the small guard is `blocked`, exits 2, leaves no checker output, and its reason names the result's id. The same after the model, the driver and the code were each changed. After a later result that agrees, the recording is decided by the checker.
  Wrong answer: a changed model lifts the block.
- P-6.2 [AC-6.E3] A guard that is `guarded` and whose replay then disagrees has a Status that does not start with `guarded`, and its section says `disagrees with the code` and not `Current result: pass`.
  Wrong answer: only the next recording changes the Status.
- P-6.3 [AC-6.I1] A guard with no conformance folder that is recorded as a pass has the same Status, exit code and section as before this change, but for the one new line.
  Wrong answer: the recording is blocked because nothing was compared.
- P-7.1 [AC-7.E1, AC-7.I1] The section written by a recording has exactly one `model and code:` line. It reads as step 5 says for each of the four states, and for an old attempt with no such field. After a replay that agrees, the guards file is byte for byte the same until the next recording.
  Wrong answer: a replay that agreed writes its line into the section at once.
- P-7.2 [AC-7.E2] In a closed build's report, a guard whose replay ran on the build's final head says `the model agrees with the code`, and so does one that ran on a later commit that changed only `.claude/specs/`. It says `was not compared with the code at this commit` when the replay ran on the commit before the final head, when the later commit also changed a source file, and when the driver changed since. A guard with a passing attempt and a replay that disagreed reads `not checked: the model disagrees with the code`.
  Wrong answer: any agreeing replay of the guard counts.
- P-7.3 [AC-7.E3] For `guard-integrity` KI-69 the section line and the report line say that the model agrees while `conformance.json` names the current recorder and model. With one byte added to the recorder or to the model both stop saying so.
  Wrong answer: the verdict line of the file is shown without the comparison.
- P-8.1 [AC-8.E1, AC-8.E2, AC-14.E2] The replay of KI-20 on a copy of this tree ends with `agrees`, and its result has refused lines. On a copy whose tracker does not lower an unanswered FIXED, with everything else the same, it ends with `disagrees`; this second replay makes 20 runs.
  Wrong answer: the driver works out the lane's status itself, so the changed tracker still agrees.
- P-8.2 [AC-8.E1, AC-8.E2, AC-14.E2] The replay of KI-14 on a copy of this tree ends with `agrees`, and its result has refused lines and both ways to close a PARTIAL.
  Wrong answer: only FIXED closes a task in the logged runs.
- P-8.3 [AC-8.E1, AC-8.E2, AC-14.E2] The replay of KI-2 on a copy of this tree ends with `agrees`. Its result has refused links, and its runs have links in both directions in the second cycle.
  Wrong answer: all runs end in the first cycle.
- P-8.4 [AC-8.I1] The files under `plugins/spec-workflow/review-tracker/server/` are those of the build's base. The build's own container check compares their combined sha256 with the one taken when the build was created. No test in the repo holds that number, because it would fail at the next change of the tracker.
  no twin: the check compares digests given at creation and runs no test
- P-9.1 [AC-9.E1] With each of the three guards copied into a temporary repo made from this tree, and `synced` set to that repo's commit, `guard-maintain.mjs report` prints `drift: 0 finding(s)`.
  no twin: the wrong answer would be a change under .claude/, which a twin may not make
- P-9.2 [AC-9.E2] `tlc-check.sh` prints `holds` for each of the three guards.
  no twin: the wrong answer would be a change under .claude/, which a twin may not make
- P-9.3 [AC-9.I1] For each of the three guards the sha256 of `Property.md`, the hash of every rule and every constant equal those of its latest decided attempt in the evidence folder, except `DemoteUnanswered` of KI-20, which is `"always"`.
  no twin: the wrong answer would be a change under .claude/, which a twin may not make
- P-10.1 [AC-10.E1, AC-10.E3] A guard whose only decided attempt failed is recorded with one rule weakened: the attempt is `blocked`, there is no checker output, and the reason names that rule and holds the token. The same with a changed description. Both hold with and without `Coverage.json`.
  Wrong answer: a failed attempt sets no baseline and the recording passes.
- P-10.2 [AC-10.E2] With the token from that reason the recording is decided by the checker. A second recording with the same rules needs no token, and one that goes back to the old rule is blocked.
  Wrong answer: the old rule still counts as the approved one.
- P-10.3 [AC-10.I1] A recording with unchanged rules, description and constants is decided without a token against an earlier attempt that has only the shorter hashes, and against one that has no approval field.
  Wrong answer: every guard recorded before this change asks for approval.
- P-10.4 [AC-10.I2] Between a decided attempt and the recording lies, in turn, a blocked, a stale, an unreadable and a custom-checker attempt with a weakened rule. A recording with that weakened rule is blocked each time.
  Wrong answer: the custom-checker attempt becomes the baseline.
- P-11.1 [AC-11.E1] In a specs folder with two slugs, `guard-changes.mjs` lists the pair whose rule changed with no approval, with the slug, the entry, both attempts and the rule's name. It does not list a pair with an approval of the later rules, or one with the same rules.
  Wrong answer: an approval of other rules hides the pair.
- P-11.2 [AC-11.E2] An attempt that is not JSON, and one with no hashes, are each listed as `cannot be compared`, and the pair around the unreadable one is still compared.
  Wrong answer: the unreadable attempt is left out.
- P-11.3 [AC-11.I1] After the run, also on a folder it may not write to, every file is byte for byte the same.
  Wrong answer: a report file is left in the specs folder.
- P-12.1 [AC-12.E1] The committed KI-69 report names the sha256 of `guard-record.mjs` as it is in the tree, 322 traces, 1332 of 1332 transitions and 0 discrepancies.
  no twin: the wrong answer would be a change under .claude/, which a twin may not make
- P-13.1 [AC-13.E1] `SKILL.md` and `property-checks.md` each hold the three sentences of step 14 word for word and describe the driver's lines, the view and the edit. `SKILL.md` holds both commands, and the texts of the new section line as the recorder writes them.
  Wrong answer: only `SKILL.md` has the sentences.
- P-14.1 [AC-14.E1] `judge` accepts a run with a refused line for an action that the model cannot take there with those inputs. It rejects the run at that line when the model can take it with those inputs, also when it could not with others, and when the refused line's values are not the current ones.
  Wrong answer: a refused line is accepted whenever its values are the current ones.

## Verification
One file per command. AC-8 is delivered by three steps, so its check runs at the merge that lands the last of them. Until then steps 10, 11 and 12 are each checked in the container under their task id, by their own test file, and P-8.1, P-8.2 and P-8.3 by the same files.

- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/spec-guard.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-runner-refusals.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-bounds-approval.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-report.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-instructions.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`

## Receipts (run once, by hand)
- R-1: after the merge, on the merged commit and with the operator: the three guards are resynced, replayed and recorded again. The operator approves KI-20's `DemoteUnanswered`. Each section says `agreed with the code`.
- R-2: KI-69 is resynced and recorded again on the merged commit.
- R-3: `guard-changes.mjs` is run over stack_united's specs folders, read-only. KI-11 of `messages-v2-ppm` is expected in the list.
- R-4: a driver is killed by hand during a replay in the real repo, and `git status`, `git worktree list` and an open build are as before.

## Review record
(none yet)
