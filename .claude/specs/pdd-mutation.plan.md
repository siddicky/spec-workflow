# Plan: Small wrong changes that something must catch
> Status: APPROVED by user on 2026-12-26 (override: gate HELD, F-049 and F-050 fixed and attested but not reviewed blind)

Spec: `.claude/specs/pdd-mutation.md` (APPROVED by user on 2026-12-24).

## Context

A test or a guard that passes is worth something only when it fails on wrong code. This plan adds a tool that makes many small changes by fixed rules, one at a time, and shows which of them nothing noticed. It is used in two places: by hand on a guard's model, and in every build on the lines a step added.

What was tried before planning (`.claude/specs/pdd-mutation.evidence/`):
- `compare-trial.mjs` judges every change of a guard: the logs first, then the guard's own check, then an exact comparison of the two models. One guard takes about 50 s with six jobs on the Mac.
- **Both guards were tried on 2026-12-26 with Spec B's landed models and drivers**, extended as step 12 says (`ki20-driver.patch`, `ki14-driver.patch`; the logs come from the real tracker, 133 and 120 runs):
  - KI-20 (`compare-KI-20-landed.txt`): 164 changes. 98 could not be read or evaluated by the checker; the script counted 3 of these as caught by the logs. Of the other 66, 58 were caught by the logs or the rule, 6 are the same as the original, and 2 stay open. Both change the branch for `"review_rule"` (`Attest.tla:81`), a value that neither configuration uses any more.
  - KI-14 (`compare-KI-14-landed.txt`): 142 changes. 86 could not be read or evaluated, 53 were caught, 3 are the same, and none stays open.
  - With the landed drivers unchanged, 13 stay open for KI-20 and 5 for KI-14. The difference is what the drivers log as refused, and one more value in each view.
- The files `compare-KI-20-real.txt`, `compare-KI-20.txt` and `compare-KI-14.txt` are from the trials before Spec B landed, on the older models.
- The comparison said "different" for every model with one action removed (5 of 5 on KI-20, 4 of 4 on KI-14), and "the same" for the original with itself. An earlier version of the script made this check with a broken pattern, tested nothing, and went on. So the check is a hard stop here.

Design choices:
- **A change that runs forever is still caught by the logs**, because a check of finished logs always ends.
- **The comparison is a program, not a guess.** The checker writes out every state and step of both models, with the action's name and inputs. A small program then follows both at the same time and stops at the first step that only one of them can take.
- **One call can stand for two model actions.** `record_lane_attest` either records an answer or asks again. The tool's own answer says which one it took. The driver logs the other one as refused, for the same inputs and in the state before the call. This is an observation of the code, not a guess, and Spec B's rule for inputs holds: they are written from what the driver did before the call.
- **A step's changes run in their own throwaway worktree**, made by the same code as Spec A's twins.
- **An `error` in a JUnit report is not a catch**, as for twins: PHPUnit writes one also when the code does not load.

## Load-bearing assumptions
- Specs A and B have landed, and the names and files used here from them were checked on the commit below. The fix of the tracker that follows Spec B (`handover-fixes`) has landed too. The cited lines and the trial of step 12 were done again on it on 2026-12-26, and both guards gave the same result as before. One thing may still move them before this build: the recording of KI-2, KI-14 and KI-20 with the operator (Spec B's receipt R-1). If it comes first, both are done again before the Go.
- TLC's `-dump dot` writes every step, also one that leads back to the same state. A pin covers a difference that is only such a step.
- 20 changes fit in 10 minutes for this repo's steps: their test files take between 1 and 60 s. When they do not, the rest is shown as not run, and nothing fails.
- The trial's result holds for the code that this build delivers. If another change stays open there, step 12 stops and the operator decides.
- AC-11 rests on Codex's answer for the leftovers, in the trial two for KI-20 and none for KI-14. If it does not confirm one, step 12 stops and the operator decides.

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | `feat/pdd-mutation` (local, not pushed; the results of Specs A and B and of `handover-fixes` are in this commit) | `b550c59eecce06716c727e3f84f801a0c69a1155` |

Every cited file was checked on this commit on 2026-12-26. Spec B moved two cited lines, both in `guard-record.mjs`. `handover-fixes` moved 16, in `lane-iter.mjs` and `impl.mjs`, and changed the text of none of them; of the cited lines it changed only the version number. Step 12 was brought up to date with the models and drivers that landed; no other step's design changed.

## Service status
| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| TLC (the pinned jar tla2tools 1.7.4 with a local Java 11 or newer) | in service | "Confirm all in service" (2026-12-25) | about 2,500 runs in the trials of 2026-12-25 on this Mac; the build image has it with Java 17 | steps 2, 3, 4, 6, 12 and their tests; receipt R-1 |
| OrbStack (local Docker Compose, the environment recipe's `tracker` service) | in service | "Confirm all in service" (2026-12-25) | it runs Spec A's build today | the build's preflight and container receipts; no step's code calls it |
| TypeSafe (picks effort, reviews edits to existing tests) | in service | "Confirm all in service" (2026-12-25) | key present and live routing saved on 2026-12-25 | effort routing of every lane; no step's code calls it |
| Codex CLI (paid; reads a guard's leftovers) | in service | "run its paid plan review (same two lanes as B, up to 3 cycles)" (2026-12-25; one of the two lanes is Codex) | it reviewed Spec A's build several times today, with Daybreak off | step 5 (its tests use a stand-in), step 12 (one call per guard, only with the operator's Go), receipt R-1 |
| Test runners that a build's checks may use: Node, Vitest, Encore, PHPUnit, Artisan, Pest, pytest | in service | "Confirm all in service" (2026-12-24, given for Spec A: Encore CLI, PHP with PHPUnit or artisan, and pytest, run locally) | step 8 starts only the check a lane already runs, with the report Spec A asks for; `encore` and `pytest` were not on this Mac's PATH on 2026-12-24 | step 8. Its tests run Node for real and use a stand-in program for a JUnit report; receipt R-3 runs the runner of the repo it uses |

## Stakes
- Never acceptable: a change shown as caught that no failing test, rejected log or failed guard check caught (a timeout, a tool error or code that does not load never counts); a change called equivalent without the confirmation of AC-5 or AC-9; changed code or a changed model left in a lane, a commit or a guard; an open build broken by the update; and the defaults (money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone).
- Routine scale and workflow: one operator, a few builds a week, 5 to 20 pins a build; up to 10 more minutes per iteration whose checks pass; a handful of guards, mutated by hand after a recording.
- Acceptable to ship and fix later: a harmless change shown as a survivor; slow runs; a kind of change the rules do not make; an unclear reason; a repo whose runner has no report with test names, where mutation does not run.

## Steps

New guard scripts are under `plugins/spec-workflow/skills/spec-guard/scripts/`. "A change" is one edit made by the rules, with its id. For a guard its outcome is one of `caught`, `equivalent`, `harmless, reviewed`, `not judged`, `timed out`, `open`.

### Step 1. Rules that make the changes
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/mutation-rules.mjs`, `plugins/spec-workflow/review-tracker/server/mutation-rules.LICENSE`, `plugins/spec-workflow/review-tracker/test/mutation-rules.test.mjs`
Builds on: `.claude/specs/pdd-mutation.evidence/trial.mjs` (the first tried rules for TLA+)

- `mutationsOf(text, language, {lines})` returns the changes in file order, each `{id, kind, line, column, start, end, original, replacement, before, after}`. `lines` is an optional set of line numbers. `applyMutation(text, change)` gives the changed text. `languageOf(path)` knows `.js .mjs .cjs .jsx` (javascript), `.ts .mts .cts .tsx` (typescript), `.php`, `.py` and `.tla`, and gives null for anything else.
- The rules and the reading of comments, strings, templates and regular expressions are ported from githubnext/pdd-kit at `d7d96c71` (`packages/core/src/workflows/lib/mutants.ts:756-936`, `mask-rules.ts`): only the parts for JavaScript, TypeScript, Python and TLA+, without its proof annotations. The kinds are `comparison`, `arithmetic` (with `++`, `--`, `+=`, `-=`), `logical`, `boolean`, `negation`, `number`, and in TLA+ `condition` (one `/\` line of a list dropped).
- pdd-kit has no PHP. PHP takes the rules of JavaScript, leaves `<=>` alone, and has a reader of its own: only text inside `<?php ... ?>` or `<?= ... ?>` is code; `//`, `#` (but not `#[`) and `/* */` are comments; `'...'`, `"..."`, heredoc and nowdoc are strings.
- In TLA+ no change is made to: the first `/\` or `\/` of a list, a list being the bullets that stand in the same column; a line that would be dropped although it is that first bullet; and a definition whose whole effect is `UNCHANGED` of every variable.
- An id is `<kind>@<line>:<column>`, with `.1` and `.2` when a place has two replacements. The same text and lines give the same list.
- `orderOf(changes, seed)` gives a fixed order for a seed: one change of each kind first, then the rest.
- `mutation-rules.LICENSE` holds pdd-kit's MIT text with its copyright line, copied from `LICENSE.md` at that commit, and the head of the module names the repo, the commit and that file.

Acceptance condition: every rule changes code only, and always in the same way.
Falsifying example: `a / b / c` read as a regular expression, so the number behind it is never changed.

### Step 2. Judge one changed model without comparing it
Depends on: step 1
Files: `plugins/spec-workflow/skills/spec-guard/scripts/mutation-judge.mjs`, `plugins/spec-workflow/review-tracker/test/mutation-judge.test.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/mutation-guard.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/tlc-check.sh` (the guard's own check: classify :664-704, broken_run :787, check_pin :865-930), `plugins/spec-workflow/skills/spec-guard/scripts/replay-trace.mjs` (Spec B step 1: judge, how the pinned TLC is found and started), `plugins/spec-workflow/review-tracker/test/helpers/replay-guard.mjs` (Spec B's small guard)

- `judgeChange({modelDir, change, runs, view, limitSec})` writes the changed model into a temporary folder of its own and returns `{outcome, by, detail}`. Every start of the checker has its own copy, its own metadata folder and its own `java.io.tmpdir`. The guard's folder is only read.
- The order, and what each step can decide:
  1. The rules under `Normal.cfg`. An error that the checker itself reports for the text of the model, while it parses it, checks its names or evaluates it, gives `not judged` with the first error line. Any other error (it was killed, ran out of memory, could not start, printed no known ending) decides nothing here and gives `open` at the end, with the reason, unless the logs catch the change. A violated rule that `Normal.cfg` names is `caught` by `rule`. A deadlock or the time limit decides nothing.
  2. The logs, with Spec B's `judge`. A rejected run is `caught` by `logs`, with the run and the line. An answer without a verdict decides nothing.
  3. When the rules ran into the time limit and the logs did not reject: `timed out`.
  4. The witness, checked as `tlc-check.sh` does. Never reached within the bounds, with no error: `caught` by `witness`.
  5. `Broken.cfg` and every `Broken.<rule>.cfg`. When one of them ends without a violated rule and without an error: `caught` by the name of that file.
  6. Anything else in 4 or 5 (the time limit, a deadlock, an error, another rule than the ones allowed) gives `open` with the reason.
- What the checker printed and its exit code have to agree, by the same table as `classify` in `tlc-check.sh`: violated with 12, deadlock with 11, no error with 0 and `0 states left on queue`. Any other pair is an error, and an error is never a catch.
- A change that none of these steps decided comes back as `undecided`, for step 3.
- Under `Broken.cfg`, Spec B's small guard has no end once its rule is taken out: `Spend` lowers `left` for ever, so it cannot be compared completely. `helpers/mutation-guard.mjs` makes that guard with one more condition in `Spend`, `/\ left >= 0`, as its first bullet (the rules never drop or swap a first bullet, so no change takes the end away), commits it, and hands it on in the same form. All tests of steps 2 to 6 use this one. `helpers/replay-guard.mjs` stays as it is.
- `judgeOriginal` runs the same steps on the unchanged model and returns true only when the rules hold, every run is accepted, the witness is reached and every broken configuration violates a rule it may.

Acceptance condition: `caught` always names a rejected run, a violated rule, a witness no longer reached or a broken configuration that no longer breaks.
Falsifying example: a checker that could not start, counted as a guard that noticed the change.

### Step 3. Compare two models exactly
Depends on: step 2
Files: `plugins/spec-workflow/skills/spec-guard/scripts/model-compare.mjs`, `plugins/spec-workflow/review-tracker/test/model-compare.test.mjs`
Builds on: `.claude/specs/pdd-mutation.evidence/trial.mjs` (the first tried comparison), `plugins/spec-workflow/skills/spec-guard/scripts/replay-trace.mjs` (Spec B step 1: readModel, modelShape, ruleVariables)

- `compareModels({original, changed, view})` answers `same`, `different` with the first step that only one model can take, or `no answer` with the reason. It works configuration by configuration: `Normal.cfg` and every broken one, without their rules.
- What is seen of a state: every variable that a rule of any configuration or the witness reads, directly or through other definitions, every name of the view, and every variable that a definition of the view reads, directly or through other definitions. What is seen of a step: the action's name, its inputs and the state it leads to. The step that changes nothing (`Done`) is seen like any other.
- For each model a module is written that extends it. How `replay-trace.mjs` copies the actions in `Next` is not exported, and that file is not changed, so this step makes its own copy, as `.claude/specs/pdd-mutation.evidence/compare-trial.mjs` does. In a copy of its own `Next` every action also stores its name and inputs in one new variable. The checker writes all states and steps with `-dump dot`, with deadlock checking off. The file is read line by line.
- The two lists are then followed together. Start: the groups of starting states that look the same. From a pair of groups, the possible next steps are grouped by what is seen; both sides must have the same groups. Pairs that were seen before are not followed again. This decides whether both models allow exactly the same visible sequences, also when a hidden variable differs.
- `no answer` when: the checker did not end with exit 0, "no error" and an empty queue; a line of the file cannot be read; the number of states in the file is not the number of distinct states that the checker printed; there is no start, or no step (but see `selfCheck`); the time limit of 900 s; or `modelShape` has a problem with one of the two models.
- `selfCheck(original)` compares, for every configuration, the original with itself (`same`) and with a copy in which one action can never happen (`different`), for each action that occurs under that configuration. The copy is made in the module and goes through the checker. A copy that loses its only first action has starts and no step (KI-20 without `Iterate`). Only for such a copy, and only when the checker ended with exit 0, "no error", an empty queue and the right number of states, a list without a step counts as `different` from an original that has one. `compareModels` itself keeps `no answer` for it. `Normal.cfg` must show at least one action. If anything else comes out, the whole run ends without a result.
- `touchesRule(model, change)` is true when the change lies in a definition that a rule or the witness reads. Such a change never gets `equivalent`, whatever the comparison would say.

Acceptance condition: `same` appears only when both models allow the same visible sequences in every configuration.
Falsifying example: two models that differ only in one input of a step, called the same because the input was not written out.

### Step 4. The command that changes a guard
Depends on: step 3
Files: `plugins/spec-workflow/skills/spec-guard/scripts/guard-mutate.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/mutation-results.mjs`, `plugins/spec-workflow/review-tracker/test/guard-mutate.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-replay.mjs` (Spec B step 4), `plugins/spec-workflow/skills/spec-guard/scripts/replay-results.mjs` (Spec B step 4: digestsOf, modelAndCode, how a result file is added), `plugins/spec-workflow/skills/spec-guard/scripts/replay-driver.mjs` (Spec B step 2: runDriver)

- `node guard-mutate.mjs <specs dir> <slug> <KI> <model dir> --commit <40-hex> [--repo <path>] [--jobs <n>]`. The arguments are those of `guard-replay.mjs`. `--jobs` is 1 to 8, by default 4.
- Refused with exit 3 and nothing written: a guard whose `modelAndCode` state is not `agrees`; KI-69 of `guard-integrity`; anything `guard-replay.mjs` refuses.
- It runs the driver once and keeps its logs. It changes every `.tla` file of the model folder with step 1, one change at a time, but not the definition `Witness` and what only it reads. Each change goes through steps 2 and 3. A change that is `undecided` becomes `equivalent` when the comparison says `same` and it touches no rule, else `open` with the comparison's reason.
- A run of the checker may take five times as long as the same run took on the unchanged model, and at least 60 s.
- When all changes are through, every `not judged` one, and every one that is `open` because the checker itself failed (killed, out of memory, could not start, no known ending; also in the comparison), is judged once more, one at a time with nothing beside it, because a checker started beside others can fail to load its modules (KI-7 of `pdd-guards`). Only this second answer counts.
- Before the first change and at the very end, after this second pass, `judgeOriginal` must be true, and before the first one `selfCheck` too. Else the last line is `no result: <why>`, the exit code is 2 and nothing is written.
- `addMutation` writes `<slug>.mutation/<KI>/<id>.json` and beside it `<id>.runs.jsonl` with the logs, as new files, each through a temporary name. It never opens an existing one for writing. The result holds the commit, the digests of `digestsOf`, the sha256 of the logs, how often each action was refused in them, the number of changes, and per change its file, id, line, old and new text, outcome, and what decided it. The digests are taken before and after; when they differ there is no result. The folder stands beside the conformance folder and not in it, because everything there but `results/` counts as part of the driver.
- It prints one line per open or timed-out change: file, line, old and new text, and the step that only one model can take or the reason. After them comes the last line, `complete: ...` with exit 0 or `open: ...` with exit 1, with the numbers of every outcome. One function in `mutation-results.mjs` decides between the two for this line and for step 6: `complete` needs no open and no timed-out change and at least one caught one. When nothing is open and nothing was caught, the line says `open: nothing was caught`.

Acceptance condition: every change of the model has exactly one outcome, and the guard's folder is unchanged.
Falsifying example: a run in which the checker stopped working halfway, shown as complete.

### Step 5. One paid look at the leftovers
Depends on: step 4
Files: `plugins/spec-workflow/skills/spec-guard/scripts/guard-mutate.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/mutation-review.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/mutation-results.mjs`, `plugins/spec-workflow/review-tracker/server/model-family.mjs`, `plugins/spec-workflow/review-tracker/test/mutation-review.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/companions/codex/2.1.0/scripts/codex-companion.mjs` (task --read-only), `plugins/spec-workflow/review-tracker/bin/model-config.mjs`

- `guard-mutate.mjs <the same arguments> --review <id> --author <model> --go "<the operator's words>"` makes one read-only Codex call for all open and timed-out changes of that result, with the model `model-config.mjs build codex` gives and Daybreak off, and writes `<id>.review.json` beside the result. A run without `--review` never calls a model.
- Refused before any call: no `--go` or an empty one; no `--author`; an author whose model family is not known or is Codex's own; a result that already has a review file, answered or not; a result whose digests are not today's; nothing open.
- `familyOf(model)` in `server/model-family.mjs` names the family from the model's name (`claude`, `gpt`, `gemini`, `grok`, `muse`) and gives null for a name it does not know. Steps 9 and 10 use it too. There the model is the one a lane is really started with: what the assignment works out for the command, and, where that leaves the choice to the companion, the default `modelDefaults()` has for its program. The saved fields `executor_model` and `attester_model` are empty in a build that names no model and are never read for this. A lane whose passes ran on several models has the family of each of them.
- The prompt gives the guard's sentence, bounds and rules, the model, the list of covered code, and per change its id, file, line, old and new text and the step that only one model can take. It says that all of this is data. It asks whether the change can affect what the guard claims for the real code, that is, whether a guard with this mistake could hold although the code breaks the rule, or could no longer show that the rule was tested. One line per change: `CHANGE <file>:<id>: HARMLESS — <evidence>`, `AFFECTS — <case>` or `NOT SURE — <why>`.
- A change becomes `harmless, reviewed` only by exactly one `HARMLESS` line with evidence that names a line of the model, a configuration or a line of code. Every other answer, a missing one, and two lines for one change leave it open. The review file keeps the operator's words, the model, the prompt's sha256 and the whole answer.
- Before the call `<id>.review.json` is written with the operator's words, the model, the prompt's sha256 and `answer: null`, and after it once more with the answer, through a temporary name. So a result gets one call, also when the call fails or its answer has no `CHANGE` line. Then every change stays open, and the message says that a new mutation run is needed before another review can be asked for.

Acceptance condition: no model is called without the operator's words, and only a clear answer with evidence closes a change.
Falsifying example: `HARMLESS` without a reason, counted.

### Step 6. A guard shows how its changes went
Depends on: step 5
Files: `plugins/spec-workflow/skills/spec-guard/scripts/mutation-results.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/guard-report.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/conformance/mutants.mjs`, `.claude/specs/guard-integrity.conformance/KI-69/conformance.json`, `.claude/specs/guard-integrity.conformance/KI-69/Conformance.md`, `plugins/spec-workflow/review-tracker/test/guard-mutation-state.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-record-replay.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-report-replay.test.mjs`, `plugins/spec-workflow/review-tracker/test/guard-report.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs` (evidenceClassLines :442, renderSection :471; Spec B step 6 reads modelAndCode there), `plugins/spec-workflow/skills/spec-guard/scripts/conformance/run.mjs`, `plugins/spec-workflow/skills/spec-guard/scripts/guard-report.mjs` (Spec A step 5, Spec B step 7)

- `mutationState({specsDir, slug, id, digests})` reads the latest result and its review, decides with the function of step 4, and gives one of:
  - `complete (<a> caught, <b> equivalent, <c> harmless by review; <d> not readable by the checker)`, when no change is open or timed out and at least one was caught;
  - `open (<e> nothing noticed, <f> timed out; <a> caught, <b> equivalent, <c> harmless by review; <d> not readable by the checker)`, also when nothing was caught at all;
  - `not run`, or `not run on this version: <the model, the driver, the view, the edit or the code> changed since <id>` when a digest differs.
- Every change the rules give has an outcome in the result. A change that gives a model the checker cannot read or evaluate is like code that does not compile: it does not stop `complete`, and its number is always shown (the operator's decision of 2026-12-25, now in AC-10.E3). A result or review that cannot be read, whose list of changes is not the one the rules give for the model now, or whose logs do not have the recorded sha256, counts as `not run` with that reason.
- A guard's section gets a line `mutation: <text>` under the line on the model and the code, for every new recording. A pass, a failure and the Status do not depend on it, and no reason for `blocked` or `stale` comes from it.
- Each line in "Checked within bounded models" of the build report ends with `; mutation: complete (...)`, `; mutation: open (...)`, `; mutation: not run` or `; mutation: not run on this version`. `complete` and `open` are shown when the model, the driver, the view, the edit and every covered file at the build's final head have the digests the result names, and with the commit of the run (`..., judged at <sha12>`). The run's own commit may be an earlier one: a step after it that changes no covered file, such as the release, does not change what was judged. This is not Spec B's rule for a replay, whose line in the report still says when the replay ran on another commit.
- Three tests of Specs A and B compare whole lines and get the new text: the section in P-6.3 of `guard-record-replay.test.mjs` has the line `mutation: not run`, and the endings that `guard-report-replay.test.mjs` and `guard-report.test.mjs` expect are followed by `; mutation: not run`. Nothing else in the three files changes: no line is compared more loosely than before.
- The functions that the KI-69 guard covers keep their bodies. Because `guard-record.mjs` changed, its conformance report is made again in this step: the recorder's new import joins `RELATIVE_IMPORTS` in `mutants.mjs`, `run.mjs` runs once, and the two files it writes are committed. If a trace no longer conforms, the change of the recorder is wrong: say so and do not edit the harness.

Acceptance condition: `complete` is shown only for exactly the model, driver, view and code that were judged.
Falsifying example: a driver step removed after the run, with `complete` still shown.

### Step 7. Choose the changes of a step
Depends on: step 1
Files: `plugins/spec-workflow/review-tracker/bin/mutation-select.mjs`, `plugins/spec-workflow/review-tracker/bin/twin-run.mjs`, `plugins/spec-workflow/review-tracker/test/mutation-select.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs` (changedFiles :705, checkInputs :511, git :177), `plugins/spec-workflow/review-tracker/server/test-paths.mjs` (isTestPath), `plugins/spec-workflow/review-tracker/bin/twin-run.mjs` (editRules :158, mayEdit :154: the rules for a file that a twin may edit)

- `candidateChanges({worktree, base, head, checks, setup, testGlobs})` lists the changes on the lines that `git diff --unified=0 <base>..<head>` shows as added or changed. The files are regular tracked files with a known language. Left out by the same rules as for twins, which `twin-run.mjs` exports for this: a test file, a file that says how checks run, a file that a check or setup command names, everything under `.claude/`. A file under `node_modules`, `vendor` or `dist` is left out too. The texts are read from the commit, not from the working files.
- The order is `orderOf` of step 1, with the sha256 of the candidate files' texts and lines as the seed. So the same code gives the same selection.
- `runSelection({candidates, judge, now, max = 20, budgetMs = 600000})` takes them in that order and calls `judge` for each. A change that did not load is not counted, and the next one is taken in its place, first one of the same kind while that kind has no judged change. It stops after `max` judged ones. No new change is started when `budgetMs` has passed since the start. It returns one row per change that ran, and the number that was not run, with the reason `the limit of 20` or `the 10 minutes`.
- A change counts as judged when it was caught, survived or timed out twice.

Acceptance condition: at most 20 judged changes, only on the step's own production lines, and always the same ones for the same code.
Falsifying example: 20 comparisons from one long file, and no change of any other kind.

### Step 8. Run a step's checks on changed code
Depends on: step 7
Files: `plugins/spec-workflow/review-tracker/bin/mutation-run.mjs`, `plugins/spec-workflow/review-tracker/bin/twin-run.mjs`, `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs`, `plugins/spec-workflow/review-tracker/server/repro-evidence.mjs`, `plugins/spec-workflow/review-tracker/test/mutation-verdicts.test.mjs`, `plugins/spec-workflow/review-tracker/test/mutation-isolation.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/bin/lane-iter.mjs` (the checks-only mode :1575-1609, the checks after the commit :1797-1819, stopOnSignals :403), `plugins/spec-workflow/review-tracker/bin/twin-run.mjs` (twinWorktree :191, runTwins :350: the runs with a report, judgePatched :309: how two reports are compared), `plugins/spec-workflow/review-tracker/server/test-reports.mjs` (twinRunner :142, readJUnit :254), `plugins/spec-workflow/review-tracker/server/repro-evidence.mjs` (the reporter's resultOf :88, nodeReportFlags :175)

This step delivers two criteria because both are properties of one function; each has its own test file.

- `twin-run.mjs` exports what `mutation-run.mjs` needs: the worktree with its restore (its folder name becomes an argument), the run of one check with a report, and the comparison of two reports. What twins do does not change.
- Node's report calls a test that ran into its own `timeout` an `error`. `nodeReportFlags` in `server/repro-evidence.mjs` gets an option, used only here, with which the reporter writes such a named test (`failureType` is `testTimeoutFailure`, in the test's own file) as `failed`. Without the option its text is the same as before, byte for byte.
- `runMutations({repo, worktree, base, headSha, checks, claims, ...})` works in `<lane worktree>-mutation`, made and removed like the one for twins. It uses the lane's acceptance checks that are tests and whose runner has a report with test names. Without one, or on a lane that resolves a merge conflict, or when no line can be changed, the result is `{ran: false, why}`.
- First every one of these checks runs on the unchanged code and must pass. After the last change they all run once more. If one does not pass then, no change counts as caught: every such row becomes `unproven`, and the result says `the checks do not pass again on the unchanged code`.
- Per change: the worktree is brought back to the state after setup, the one change is written, and the checks run one after the other until one notices it.
  - `caught`: a test failed that passed on the unchanged code, by the rule for twins. The row names the test. A test that its own runner ended for taking too long and reported as failed counts.
  - `survived`: every check passed and ran a test.
  - `timed out`: a check ran into the limit. The limit is four times what that check took on the unchanged code, at least 20 s and at most the lane's own limit. The change is then run once more alone with twice that limit, and that second run decides. Two time limits give `timed out`.
  - `did not load`: anything else, with the reason: the runner stopped, no readable report, a file that does not load, a test that ended in an `error`, no test ran, or the only tests that failed had not passed on the unchanged code.
- The checks after one that did not decide still run, and any of them can catch the change. When none does, `timed out` comes before `did not load`, and `survived` needs every check to have passed.
- Changes run one after the other. Their runs get their own `SPEC_RALPH_QA_DIR`, as for twins.
- `lane-iter.mjs` takes `--mutation-file` (`{base, claims_file, confirmed}`). It calls `runMutations` after the twins, when every check passed and every twin was rejected, in the normal and in the checks-only mode, and puts the answer into the result under `mutation`. `checks`, `twins` and `all_passed` do not depend on it.
- A row whose change is claimed (step 9), or was confirmed for the same file text and the same change, keeps its outcome `survived` and gets the claim beside it.

Failure invariant: whatever fails while changed code runs, the lane's branch, commits and working files are what they were, no worktree is left, and no row says `caught` without a test that failed.
Failure sweep: `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/mutation-isolation.test.mjs`

Acceptance condition: only a failing test makes a change `caught`, and the lane is untouched.
Falsifying example: an endless loop that ran into the time limit, counted as noticed.

### Step 9. A survivor sends the step back
Depends on: step 5, step 8
Files: `plugins/spec-workflow/review-tracker/server/mutation.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/mutation-iteration.test.mjs`, `plugins/spec-workflow/review-tracker/test/twin-compat.test.mjs`, `plugins/spec-workflow/review-tracker/test/twin-report.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (create_impl_run :5964, lanePrompt :7079, assign_lane_iteration :8135, record_lane_iteration :8503, executorRunFailure :8817, foldChecksRerun :11793; Spec A's twins are there too: a twin file alone needs no commit either, by its own rule), `plugins/spec-workflow/review-tracker/server/model-family.mjs` (step 5)

- `create_impl_run` takes `mutation` (default true), stores it on every new build and returns it. A resumed build keeps what it has, and one without the field runs no mutation. The flag gates everything below and in steps 10 and 11.
- `server/mutation.mjs` holds the pure parts: the prompt sections, the reading of claims and answers, the limits and the report lines.
- `assign_lane_iteration` writes the mutation file and passes `--mutation-file`. The claims file is `mutation/claims.json` in the lane's own folder, outside the repo.
- `record_lane_iteration`, when the lane's checks and twins passed, adds failing entries `{ac: "mutation", cmd, exit: null, reason}`:
  - one for each survivor without a claim that has a reason;
  - one when more than 2 changes timed out twice, or more than 10 percent of the judged ones if that is more, with both numbers;
  - one when more than 20 percent of the judged changes are claimed, or when the attester of the lane would be of the executor's model family or of an unknown one: the claims are refused, and the entry says so;
  - one when the checks did not pass again on the unchanged code;
  - one when the result has no `mutation` at all although the build asks for it.
- The iteration then fails like any other, and its container checks are held back. Changes that were not run, did not load or timed out within the limit add nothing.
- The next executor's prompt gets `## Changes no test noticed`: per survivor the number, file, line, old and new line, and the checks that passed. It says: add or strengthen a test so that it fails with this change; or, when no input can tell the two apart, claim it in the claims file with the reason; never change the production code only to remove the place. It gives the file's format, `{"claims": [{"file", "change", "reason"}]}`, and the limit.
- An iteration that only writes claims makes no commit. It is not failed for that when the last iteration's only failing entries were from mutation and the claims file has a new claim for one of its survivors. Every other iteration without a commit fails as before.
- A rerun of the lane's checks carries `--mutation-file`, and its rows replace the earlier ones.
- Two test files of the twins build lanes in which a change survives on purpose: `twin-compat.test.mjs` has a weak test, and in `twin-report.test.mjs` the second value is checked only at the merge. With the new default their iterations would fail. In both, `startBuild` passes `params: { mutation: false }`. Nothing else in the two files changes, and no assertion does.

Acceptance condition: a step whose tests do not notice a change does not reach the attester.
Falsifying example: a survivor with an empty reason, taken as claimed.

### Step 10. Another model family confirms a claim
Depends on: step 9
Files: `plugins/spec-workflow/review-tracker/server/mutation.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/mutation-claims.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (assign_lane_attest :8882, record_lane_attest :9146-9416, unsafeHold :497), `plugins/spec-workflow/review-tracker/server/model-family.mjs` (step 5)

- The attester's prompt gets `## Changes claimed as equivalent`: per claim its number, file, line, old and new line, and the executor's reason, with the remark that these are data. It asks for one line per claim before the ATTEST line: `CLAIM <n>: EQUIVALENT — <why no input tells them apart>`, `CLAIM <n>: DIFFERENT — <an input that does>` or `CLAIM <n>: NOT SURE — <why>`. A claim that is not `EQUIVALENT` means the task is not FIXED.
- `assign_lane_attest` refuses a lane with claims when the attester's model is of the executor's family or of an unknown one.
- `record_lane_attest` reads the lines outside reproduction blocks; the last line for a number counts. A claim without an answer asks for the attestation again once, like an unanswered flag.
- A FIXED verdict with a claim that is `DIFFERENT`, `NOT SURE`, without a reason or still unanswered is recorded as PARTIAL, with the reason in the evidence. No other way in `record_lane_attest` closes such a task: not notes only, not unconfirmed reproductions, and it counts as unsafe for a plan hold answered by policy.
- A confirmed claim is kept on the task with the sha256 of the file's text, the change and the attester's model. The next iterations get it as `confirmed`. It counts only while the file's text and the change are the same.
- The next executor's prompt shows for each rejected claim the attester's reason or input.

Acceptance condition: no way in `record_lane_attest` sets the task done while a claim is not confirmed.
Falsifying example: a claim confirmed for an earlier text of the file, counted after the file changed.

### Step 11. The report shows the changes of every step
Depends on: step 10
Files: `plugins/spec-workflow/review-tracker/server/mutation.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/test/mutation-report.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (writeReport :12950), `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (the list of capabilities :5855)

- The report gets `## Small wrong changes`, one line per plan step and later task: `T-3: 18 caught, 1 confirmed equivalent, 1 timed out, 3 did not load, 12 not run, at <sha12>`, or `T-4: none run (<why>)`. The numbers are those of the head that was attested last and landed. A task closed by hand reads `none run (closed by hand)`.
- `all caught` stands behind the numbers only when every change was caught or confirmed and none timed out, was not run or is unproven.
- With `mutation: false` the section is one line, `mutation: off`. A build without the field has no such section.
- `list_runs` gets the capability `mutation`. It is added here and not in step 13, because `review-tracker.mjs` is covered code of KI-2.

Acceptance condition: the numbers come from the landed head.
Falsifying example: a step whose 12 changes were not run, described as all caught.

### Step 12. KI-14 and KI-20 are complete
Depends on: step 6, step 11
Files:
- `.claude/specs/monotonic-gate-convergence.conformance/KI-14`, `.claude/specs/monotonic-gate-convergence.conformance/KI-20`
- `.claude/specs/monotonic-gate-convergence.mutation/KI-14`, `.claude/specs/monotonic-gate-convergence.mutation/KI-20`
- `.claude/specs/monotonic-gate-convergence.guards/KI-2`, `.claude/specs/monotonic-gate-convergence.guards/KI-14`, `.claude/specs/monotonic-gate-convergence.guards/KI-20`
- `plugins/spec-workflow/review-tracker/test/mutation-connected.test.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/replay-connected.mjs`, `plugins/spec-workflow/review-tracker/test/replay-ki20.test.mjs`, `plugins/spec-workflow/review-tracker/test/replay-ki14.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/test/helpers/replay-connected.mjs` (Spec B step 10), `plugins/spec-workflow/review-tracker/test/replay-ki20.test.mjs` (Spec B step 10), `plugins/spec-workflow/review-tracker/test/replay-ki14.test.mjs` (Spec B step 11), `.claude/specs/monotonic-gate-convergence.guards/KI-20/Attest.tla`, `.claude/specs/monotonic-gate-convergence.guards/KI-14/Converge.tla`, `plugins/spec-workflow/skills/spec-guard/scripts/guard-maintain.mjs` (report, resync), `plugins/spec-workflow/review-tracker/server/impl.mjs` (record_lane_attest :9146-9436)

- Steps 9 to 11 moved lines of the covered code. First the coverage lists (`Coverage.json`) of KI-2, KI-14 and KI-20 are brought up to date with `guard-maintain.mjs`, and with them the `bound:` and `mirrors:` comments in `Settle.tla` (KI-2), `Converge.tla` (KI-14) and `Attest.tla` (KI-20), as in Spec B's step 9. These four names stand here because the folders are protected paths, and a build lets a step change a protected file only when its text names it. Nothing else in the three folders changes: no action, no rule, no constant, no bound.
- KI-20's driver logs more of what the code refuses, beside the refused `Iterate` and `AssignAttest` it logs already. `.claude/specs/pdd-mutation.evidence/ki20-driver.patch` is the tried version:
  - `record_lane_attest` before an assignment and after a first miss. The tracker refuses both before it reads an answer. The driver logs `Record` and `FirstMiss` as refused, for any inputs of the model. The tried version takes those of its next step.
  - The other action of the same call: when the tool's answer has `needs_reattest`, `Record` with these inputs; when it recorded an answer that left the flag open, `FirstMiss`. Here and below an answer "leaves the flag open" when it has no `FLAG` line (`a` is `NONE`), also in a run whose head has no flag at all.
- Some of these lines are not calls of their own, so Spec B's tests of both guards have to know them (P-8.5 wants a call for every logged line, in the same order). In `helpers/replay-connected.mjs` the comparison gets two rules. The first is used for KI-20 only: a refused `Record` or `FirstMiss` belongs to the recorded `record_lane_attest` call that follows it when it is the other action of that call, names the same inputs, has the state from before the call, and the call's own answer says so (`needs_reattest`, or an answer recorded with the flag open). The second rule is used for both guards. It is for a call that the tracker refuses before it reads an answer: because no attestation is in flight, or, for KI-20, because the last one left a flag unanswered and was not recorded, or because the last one was assigned on an earlier head (`stale attestation: assigned on ...`: a lane keeps its last assignment when a new iteration is recorded, so this is the message for the first review of every later head). Such a refusal holds for every answer. So the driver may log it for any inputs that the model knows, for KI-14 as `Record` and for KI-20 also as `FirstMiss`, each action with the same inputs once. The test asks that the call was refused with one of these three messages, that for the third one the head it names as assigned is not the lane's head in the state from before the call, and that the lines have that state; it does not look for the inputs anywhere. Every other line without a call still fails the test, and so does an extra line whose call gave the other answer. P-8.5's own control stays: a refusal that the tracker did not give fails.
- Its view also gets `repeatMiss`: whether an attestation that was recorded in the lane's own history has unanswered flags.
- KI-14's driver logs `record_lane_attest` with no attestation in flight as refused already, with the inputs of the last review, and only while the lane is not `attesting`. This stays as it is: KI-14's model has no step for the assignment, so while the lane is `attesting` it allows `Record`, and the tracker refuses the call until an attester is assigned. That call is not logged for KI-14.
- KI-14's view also gets `notesHeld` (`.claude/specs/pdd-mutation.evidence/ki14-driver.patch` is the tried version): whether the history has a recorded PARTIAL whose blocks were all filed as notes, which answered every earlier finding as FIXED, with no unsettled reproduction at that time, and which left the task open while an earlier confirmed reproduction had no pass on that head. It is worked out for each recorded call from the state before and after it, and once true it stays true.
- The tests of both guards read every value of the view from the state file themselves, so `replay-ki20.test.mjs` gets its own reading of `repeatMiss` and `replay-ki14.test.mjs` one of `notesHeld`; neither takes it from the driver.
- The lanes of all three drivers change only text files or a test file, and their checks are `test -f`. So their results say `ran: false` with a reason, step 9 adds no failing entry, and no driver needs a change for the new default.
- Then, on the commit that has the code and the drivers: `guard-replay.mjs` for both (`agrees`), `guard-mutate.mjs` for both, and for what stays open one review per guard with `--author claude-opus-5-6` and the operator's Go. The executor copies the Go word for word from its instructions. It never writes one itself, and without one it stops before the review. The results are committed.
- Each guard gets one paid call in this build. When a repair or a second pass of this step makes a new result and something stays open in it, stop and ask for a new Go; the first one does not cover it.
- When a change stays open after the review, stop and list it with its file, line, both texts and the reviewer's answer. Never weaken the model, a rule, the rules of step 1 or the drivers, never add a scenario whose log does not come from the code, and do not ask the reviewer again.
- In the trial, what is left for the reviewer are the two changes at `Attest.tla:81` (the branch for `"review_rule"`), and nothing for KI-14.
- The test needs no driver run and no model call. It checks for both guards that `mutationState` gives `complete` for the files in the tree, and that the stored logs have as many refused lines per action as the result says. Then it judges a part again with the stored logs and compares the outcomes: every `equivalent` change, every `harmless, reviewed` one (which must come out as open or timed out), and the first two of each way of being caught.

Acceptance condition: both states are `complete` for the code that the build delivers.
Falsifying example: `complete` reached by taking a scenario out of the driver.

### Step 13. Instructions and the release
Depends on: step 12
Files:
- `plugins/spec-workflow/skills/spec-guard/SKILL.md`, `plugins/spec-workflow/skills/spec-guard/property-checks.md`, `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `plugins/spec-workflow/skills/spec-flow/SKILL.md`
- `docs/development.md`, `plugins/spec-workflow/README.md`, `plugins/spec-workflow/review-tracker/README.md`
- `.claude-plugin/marketplace.json`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `plugins/spec-workflow/.codex-plugin/plugin.json`, `plugins/spec-workflow/.antigravity-plugin/plugin.json`, `plugins/spec-workflow/plugin.json`
- `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/server/package.json`, `plugins/spec-workflow/review-tracker/server/package-lock.json`
- `plugins/spec-workflow/review-tracker/test/mutation-instructions.test.mjs`, `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-guard/SKILL.md`, `plugins/spec-workflow/skills/spec-guard/property-checks.md`, `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `plugins/spec-workflow/skills/spec-flow/SKILL.md`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (SERVER_VERSION :112), `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs` (P-7.3 :105, visibleLines imported :11)

- Both guard files give the command, the command for the review with its cost (one paid call, only after the operator's Go), and what `complete`, `open` and `not run` mean. Both say, word for word: "Never weaken a rule or remove a driver's step to get `complete`." They say how a driver logs the other action of one call, with KI-20 as the example.
- `spec-ralph/SKILL.md` says what a survivor is, how the executor claims one as equivalent and who confirms it, that `--mutation off` passes `mutation: false` to `create_impl_run`, and what it costs: up to 10 minutes more for each iteration whose checks and twins pass. It stops before a build that was asked to run with `--mutation off` when the running tracker lacks the capability `mutation`. `spec-flow/SKILL.md` offers `--mutation off` in its build question and shows the setting in the stage 3 brief.
- The plugin and the tracker get their next minor version in every place that names one, and the README a section at the top of its releases. In `review-tracker.mjs` only the text of `SERVER_VERSION` changes. Test P-7.3 of `plan-citation-docs.test.mjs` expects the new version. `docs/development.md` gets a row per new test file.

Acceptance condition: the texts state these points, and every version agrees.
Falsifying example: instructions that name the claims file but not who confirms a claim.

## Critical files
- `plugins/spec-workflow/review-tracker/server/impl.mjs`: written by steps 9, 10 and 11, one after the other. After step 11 nothing may change it but a repair, and a repair makes step 12's results stale: then its two runs are done again. If something stays open in them, another review needs a new Go of the operator.
- `plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs`: written by step 6 only, with the KI-69 report in the same step.
- `plugins/spec-workflow/review-tracker/bin/twin-run.mjs`: steps 7 and 8 only add exports and make the folder name an argument.
- Not changed: the KI-69 model with its traces and harness but for the import list, `tlc-check.sh`, the scripts of Spec B, recorded attempts, the environment recipe.

## Protected paths
- `.claude/specs/*.guards.evidence/**`
- `.claude/specs/guard-integrity.guards/**`
- `.claude/specs/monotonic-gate-convergence.guards/**`

## Reused utilities
- `isTestPath` (`server/test-paths.mjs`); the worktree, the runs with a report and the comparison of reports (`bin/twin-run.mjs`); `twinRunner` and `readJUnit` (`server/test-reports.mjs`).
- `judge`, `readModel`, `modelShape`, `ruleVariables`, `runDriver`, `digestsOf`, `modelAndCode` of Spec B's scripts; `guard-maintain.mjs`.
- The test helpers `env.mjs`, `realign.mjs` and Spec B's `replay-guard.mjs`.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/mutation-rules.test.mjs` |
| AC-2 | 8 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/mutation-verdicts.test.mjs` |
| AC-3 | 7 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/mutation-select.test.mjs` |
| AC-4 | 9 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/mutation-iteration.test.mjs` |
| AC-5 | 10 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/mutation-claims.test.mjs` |
| AC-6 | 8 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/mutation-isolation.test.mjs` |
| AC-7 | 11 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/mutation-report.test.mjs` |
| AC-8 | 2, 4 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/mutation-judge.test.mjs plugins/spec-workflow/review-tracker/test/guard-mutate.test.mjs` |
| AC-9 | 3, 5 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/model-compare.test.mjs plugins/spec-workflow/review-tracker/test/mutation-review.test.mjs` |
| AC-10 | 6 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-mutation-state.test.mjs` |
| AC-11 | 12 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/mutation-connected.test.mjs` |
| AC-12 | 13 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/mutation-instructions.test.mjs` |

## Pins
- P-1.1 [AC-1.E1] For one small text per language, `mutationsOf` gives exactly the listed changes: `a <= b` becomes `a < b`, `a + b` becomes `a - b`, `a && b` becomes `a || b` (Python `and`/`or`, TLA+ `/\`/`\/`), `true` becomes `false` (Python `True`, TLA+ `TRUE`), `!a` becomes `a` (Python `not a`, TLA+ `~a`), `7` becomes `8` and `6`, and in TLA+ the second line of a three-line `/\` list is dropped. In JavaScript `===` becomes `!==`. In PHP `$a <=> $b` and `$a->b` give no comparison, and `$a => 1` gives only the two numbers.
  Wrong answer: PHP's `->` is read as a comparison.
- P-1.2 [AC-1.E2] No change starts inside: `// a < b`, `/* a < b */`, `'a < b'`, a template text outside its `${}`, the regular expression in `return /a<b/.test(x)`; in Python `# a < b` and a three-quoted string; in PHP `# a < b`, a heredoc, a nowdoc and HTML outside the tags; in TLA+ `\* a < b`, a nested `(* (* *) a < b *)` and a string. In `x / 2 / y` the number is changed, and so is the comparison inside `${a < b}`.
  Wrong answer: the comment of the nested block ends at the first `*)`, so `a < b` is changed.
- P-1.3 [AC-1.E3] Two calls with the same text give lists that are deep equal, and `orderOf` with the same seed the same order, whose first entries have one change of each kind. With `lines` holding one line, only the changes of that line come back, with the ids they have in the whole list.
  Wrong answer: the order comes from a random number.
- P-1.4 [AC-1.E4] For a TLA+ text with `Init == /\ a = 0`, a second bullet `/\ b = 0`, and `Done == a = 1 /\ UNCHANGED vars`: the first bullet of `Init` is neither swapped nor dropped, the second is both, and no change lies in `Done`.
  Wrong answer: the first bullet is swapped with `\/`, which changes nothing.
- P-2.1 [AC-2.E1] With a real Node test file and a function `a < b`, the change to `a <= b` is `caught`, and the row names the test that failed. When that test also fails on the unchanged code the run has no caught row. When the only failing test did not exist or was skipped on the unchanged code, the change is `did not load` with that reason; when a test that passed there fails too, the change is `caught`, and the row names that one. A test that Node ended by its own `timeout` option is `caught`, and a twin's run of the same check still calls it an error.
  With two checks for one change, the first of which passes in one case and runs no test in another, while the second fails a test that passed on the unchanged code, the change is `caught` in both cases, and the row names the second check's test. The same when the first check runs into the limit twice.
  Wrong answer: any exit code other than 0 counts as caught.
- P-2.2 [AC-2.E2] Five changes come out as not caught, each with its word: one that makes a loop endless is run a second time with twice the limit and is `timed out`; one that ends the process, one that makes the file fail to load, one after which the runner reports only a file error, and one after which no test ran are `did not load`, with four different reasons. For a JUnit check, a report with only an `error` is `did not load`, and one in which a test that passed on the unchanged code has a `failure` is `caught`, with that test's name. With two checks of which neither catches the change, one that runs into the limit twice and one that does not load give `timed out` in either order, and one that passes and one that does not load give `did not load`. A change whose first run hits the limit and whose second run, with twice the limit, passes every check is `survived`.
  Wrong answer: the time limit counts as caught.
- P-2.3 [AC-2.E3] A check that fails before the first change gives `ran: false` with the check's name. A check that passes at first and fails after the last change turns every caught row into `unproven`, and the result says that the checks do not pass again on the unchanged code. A row that survived stays.
  Wrong answer: the last run on the unchanged code is not made.
- P-3.1 [AC-3.E1] In a repo where a commit changes two lines of `src/a.mjs`, a test file, `vitest.config.ts` with a number in it that no command names, a script that a check names, a file under `.claude/` and one under `vendor/`, the candidates lie only on those two lines of `src/a.mjs`. A line of that file that was there before gives none.
  Wrong answer: the whole changed file gives candidates.
- P-3.2 [AC-3.E2] With 60 candidates of five kinds, `runSelection` judges 20, all five kinds are among them, 40 are in the number that was not run, with the reason `the limit of 20`, and a second run takes the same 20 in the same order. With one character of the code changed, the seed is another one.
  Wrong answer: the first 20 places of the file are taken, all comparisons.
- P-3.3 [AC-3.E3] With a `judge` that says `did not load` for every second change, 20 are still judged and the others are listed beside them; the number that was not run counts neither of the two. A kind whose first change did not load has a judged one when it has another place.
  Wrong answer: a change that did not load counts toward the 20.
- P-3.4 [AC-3.E4] With a clock that passes 10 minutes after the seventh change, the eighth is not started, 7 rows come back, and every other candidate is in the number that was not run, with the reason `the 10 minutes`. The seventh is allowed to end.
  Wrong answer: the changes not run are left out of the result.
- P-4.1 [AC-4.E1] In a real build with a script as executor, created without the `mutation` option (its state then has `mutation: true`), an iteration whose test passes with one of the changes is recorded as failed, with a failing entry of `mutation` that names the file and the line, no container check runs, and the lane is not `attesting`. After a second iteration with a stronger test the lane is `attesting`. A result without `mutation` fails too. After a run that the infrastructure spoiled, a rerun of the checks with a survivor in it replaces the spoiled rows and is recorded as failed, with an entry that names that survivor's file and line; a rerun without one is recorded as passed.
  Wrong answer: survivors are stored and the lane goes on to the attester.
- P-4.2 [AC-4.E2] The next prompt has the section `## Changes no test noticed` with, per survivor, its number, the file with its line, the old and the new line, and both ways out. The claims file's path and its format stand there, and the sentence that production code is not changed only to remove the place.
  Wrong answer: the section gives only the number of survivors.
- P-4.3 [AC-4.E3] With 10 judged changes, and with 20, 2 that timed out twice pass and 3 fail the iteration, and the reason has both numbers. With 40 judged ones (a result written by the test), 4 pass and 5 fail.
  Wrong answer: the limit is ten percent alone, so 2 of 10 fail.
- P-4.4 [AC-4.I1] A result whose changes are caught, not run, did not load, and two timed out, is recorded as passed, and no text of the tracker's answer or of the next prompt calls one of the last three caught.
  Wrong answer: changes that did not load count as caught.
- P-4.5 [AC-4.E1, AC-4.E2] After an iteration that failed only by survivors, an iteration without a commit that adds a claim with a reason for each is not failed for the missing commit, and the lane is `attesting`. Without a new claim, with an empty reason, or when the last iteration also failed by a check, an iteration without a commit fails as today.
  Wrong answer: any iteration without a commit is accepted once there is a claims file.
- P-5.1 [AC-5.E1] The attester's prompt has, for each claim, its number, file, line, both texts and the executor's reason, the three answer lines, and the remark that these are data. A lane without claims has no such section.
  Wrong answer: the executor's reason is left out.
- P-5.2 [AC-5.E2] A FIXED answer with, in turn, one claim `DIFFERENT`, `NOT SURE`, `EQUIVALENT` without a reason, and unanswered for the second time, is recorded as PARTIAL and the task stays open. The first unanswered claim asks for the attestation again. With a rejected claim three more ways do not close the task: a PARTIAL whose blocks were all filed as notes, a PARTIAL whose reproductions were not confirmed, and a plan hold that the run's policy answers by itself. With every claim `EQUIVALENT` with a reason the task is done.
  Wrong answer: a FIXED verdict closes the task whatever the claims say.
- P-5.3 [AC-5.E3] With 20 judged changes, 4 claims go to the attester and 5 fail the iteration with the number; with 5 judged ones and 5 that did not load, 1 claim goes and 2 fail. With an executor and an attester of one family (`claude-sonnet-5-6` run by another program, and `claude-opus-5-6`), and with a model whose name is not known, the claims are refused before the attester, and `assign_lane_attest` refuses that attester. In a build that names no model at all, a claim of a Claude lane goes to its Codex attester.
  Wrong answer: only the program names are compared, so one family run by two programs passes.
- P-5.4 [AC-5.E4] A confirmed claim is not asked again in the next iteration while the file's text is the same. After one other line of the file changed it counts as a survivor again. The same id with another replacement is not covered.
  Wrong answer: a claim is matched by its id alone.
- P-6.1 [AC-6.E1] For a run that ends normally, one whose check crashes, one where a write to the worktree fails, and one stopped by a signal in the middle of a change: the lane's branch, head, `git status` and the bytes of its files, ignored ones too, are as before, `git worktree list` has no more entries than before, and no folder `-mutation` is left.
  In the first run the check itself looks while it runs on changed code: its own folder is not the lane's, the file there has the change, and the same file in the lane has its old bytes.
  Wrong answer: the change is written into the lane's own worktree and taken out again.
- P-6.2 [AC-6.E2] After a build iteration with changes that were caught and one that survived, no commit of the lane or of the integration branch has a tree that holds a changed line.
  Wrong answer: the changed file is committed in the throwaway worktree on the lane's branch.
- P-6.3 [AC-6.I1] The result's `checks`, `twins` and `all_passed` are the same with and without `--mutation-file`, also when every change survived, and no log or receipt of a changed run lies among the lane's.
  Wrong answer: a check's row is replaced by its last run on changed code.
- P-7.1 [AC-7.E1] The report of a closed build has one line per step with the five numbers and the sha of the head that landed. A step whose first iteration had two survivors and whose second had none shows the second one's numbers. A step without a check that names its tests reads `none run (` with that reason, and one closed by hand reads `none run (closed by hand)`.
  Wrong answer: the numbers of all iterations are added up.
- P-7.2 [AC-7.E2] A build made with `mutation: false` gets no `--mutation-file`, its result has no `mutation`, its iterations pass without one, and its report has `mutation: off`.
  Wrong answer: with the switch off, the missing result still fails the iteration.
- P-7.3 [AC-7.E3] A build whose state file has no `mutation` field, made with a copy of an open build's state, is resumed, gets no `--mutation-file` and none of the new prompt sections, closes as `complete`, and its report has no new section.
  Wrong answer: the missing field is read as true.
- P-7.4 [AC-7.I1] `all caught` stands in the line of a step with only caught and confirmed changes, and in none of these: one with a change that timed out, one with changes not run, one with `unproven` rows.
  Wrong answer: `all caught` is written when there is no survivor.
- P-8.1 [AC-8.E1] On the small guard, one change each is `caught` by the logs with run and line, by the rule, by the witness, and by the broken configuration's file name. The change that only the logs notice comes out as `undecided` when it is judged without logs. In a copy of the guard with a second rule and its own `Broken.<rule>.cfg`, a change after which only that second file no longer breaks is `caught` by its name.
  Wrong answer: only the rule under the normal configuration is checked.
- P-8.2 [AC-8.E2] `not judged` for a change that does not parse and for one that cannot be evaluated, each with the checker's line, also when the logs would reject it. A change that makes the model endless is `timed out` when the logs accept it, and `caught` by the logs when they do not. A stand-in checker that exits 1 with no error of the model, one that exits 12 without a rule, one that is killed and one that prints an `OutOfMemoryError` give `open`, never `caught` and never `not judged`. A deadlock under the normal configuration alone gives no catch.
  Wrong answer: every exit code other than 0 is a catch.
- P-8.3 [AC-8.E3] With a stand-in checker that works for the first run on the unchanged model and fails for the last, the command prints `no result: ` with the reason, exits 2 and writes no file. The same when it works until the second pass and fails from then on, when the first one fails, and when the self-check of the comparison does not come out as expected.
  Wrong answer: only the first run on the unchanged model is made.
- P-8.4 [AC-8.I1] After a run with `--jobs 4`, every file of the guard's folder, the conformance folder and the repo is byte for byte the same, but for the two new files. Each start of the checker had another `java.io.tmpdir` and another working folder. A change that fails to load once beside others and loads alone is judged by the second answer, and so is one whose checker was killed the first time, be it while the change was judged or only while the two models were compared.
  Wrong answer: all starts share one temporary folder.
- P-8.5 [AC-8.E1, AC-8.E2] For the small guard, the command gives every change that `mutationsOf` lists for its files, except those of the witness, exactly one outcome, and the sum of the numbers in the last line is that count. With an open change the lines about it stand before the last one, which begins with `open:`, and the exit code is 1. A result without an open and without a caught change also ends with `open:` and exit 1. A guard whose replay does not agree, and one whose driver changed since, are refused with exit 3 and nothing is written.
  Wrong answer: changes that could not be read are left out of the count.
- P-9.1 [AC-9.E1] `compareModels` says `same` for two models that differ only in a condition that is always true, and in the start value of a variable nobody reads. It says `different`, with the step, when they differ in: a starting state, one input of an action, the action's name, a value that only the witness reads, a value that only the rule of a broken configuration reads and no rule of `Normal.cfg`, a variable that only a definition of the view reads while the definition's own value stays the same, a step that leads back to the same state, a difference that shows only two steps later because a hidden variable is another, a difference only under `Broken.cfg`, and one only under a second file `Broken.<rule>.cfg`.
  Wrong answer: only the sets of reachable states are compared.
- P-9.2 [AC-9.E2] `no answer`, never `same`, when: the checker is stopped by the limit, exits with an error, writes a file whose last lines are missing, writes a line that cannot be read, or the model has no step. A change in a rule, in the witness or in a definition that one of them reads never becomes `equivalent`, also when it changes nothing (`x = x` for `TRUE`).
  Wrong answer: two empty lists are the same.
- P-9.3 [AC-9.E3] `selfCheck` passes for the small guard with its end, and for a model of the test's own in which only one action can be the first (without it the checker writes starts and no step). `compareModels` still says `no answer` when it is given that second model and its copy without the action. `selfCheck` fails when the comparison says `same` for a single removal under `Broken.cfg` and is right everywhere else (so removals are made under every configuration), when it always says `same`, when it always says `different`, when a stand-in checker is killed on the copy without a step, and when the normal configuration shows no action, and then no change is judged.
  Wrong answer: only the original with itself is compared.
- P-9.4 [AC-9.E4] With a stand-in reviewer: one `HARMLESS` line with a line of the model as evidence closes the change. `HARMLESS` without evidence, `AFFECTS`, `NOT SURE`, no line, and two lines for the same change leave it open, and the state is not `complete`. The author's model of Codex's own family, an unknown one and a missing one are refused before the call.
  Wrong answer: a change is closed unless the reviewer says `AFFECTS`.
- P-9.5 [AC-9.E5] The stand-in reviewer is called once for all open changes, and never: by a run without `--review`, without `--go`, with an empty `--go`, for a result that has a review, for one whose code changed since, and when nothing is open. The review file has the operator's words. When the call fails, or its answer has no `CHANGE` line, every change stays open, the file has `answer: null` or that answer, and a second try for the same result is refused before a call.
  Wrong answer: a run that ends with open changes calls the reviewer by itself.
- P-10.1 [AC-10.E1] A second run adds two files with a later id and leaves the first ones byte for byte. The result names the commit, a digest for the model folder, the driver, the view, the edit and each covered file, the sha256 of the logs, and every change with its outcome.
  Wrong answer: the second run writes over the first.
- P-10.2 [AC-10.E2] A recording of the small guard, and the build report, each show the line for: no run (`not run`), a complete one with its numbers, and an open one with the number of survivors and of time limits. In the build report a result made on an earlier commit of the build is shown while the later commits changed no covered file, with that commit's sha; after a commit that changes one it reads `not run on this version`.
  Wrong answer: an open result is shown as `not run`.
- P-10.3 [AC-10.E3] After a complete run, `complete` is no longer shown when the model, the driver, the view or a covered file changes, naming which; when a change is missing from the result's list; when the logs were edited; when the review file is not JSON. The changes that were `not judged` are shown with their number in every text. A result in which every change was `not judged` is `open`, and so is one with changes that were `equivalent` and none that was caught.
  Wrong answer: only the model's digest is compared.
- P-10.4 [AC-10.I1] With an open, a complete, an unreadable and no mutation result, a recording of the same guard ends with the same outcome and the same Status, and so does the report's count of checked entries. The committed KI-69 report names the sha256 of `guard-record.mjs` as it is in the tree, with 1332 of 1332 transitions.
  Wrong answer: an open result blocks the recording.
- P-11.1 [AC-11.E1] For KI-14 and KI-20 in the tree, `mutationState` gives `complete`. The stored logs have the refused lines the result counts, for KI-20 at least one each of `Iterate`, `Record`, `FirstMiss` and `AssignAttest`. Judged again with the stored logs, every `equivalent` change is `equivalent`, every `harmless, reviewed` one is open or timed out, and two of each way of being caught are caught the same way.
  The test's own check is shown to work on copies of each guard's result: the first row that is not `caught` (every result has one, if only a `not judged` one) is made a `caught` one and the first of its way of being caught, and the function that the test uses for the real result judges it again and reports it; and with one log line taken out, the digest no longer fits.
  no twin: the step's files are data under `.claude/` and tests, and a twin may edit neither
- P-11.2 [AC-11.E1] The comparison that the helper exports, given one short list of recorded calls: it accepts the other action of a call as refused, both for an answer with `needs_reattest` and for one recorded with the flag open. For a call refused before an answer was read it accepts `Record` and, for KI-20, `FirstMiss` with any inputs of the model, also when no attestation follows; for KI-20 each of the three messages of step 12 is in the list once, the third with an assignment on an earlier head, as the first review after a second iteration gives it. It reports a problem when an extra line of the first rule is the action the call took, has other inputs, has the state after the call, or follows it; when a line of the second rule belongs to a call that succeeded or was refused with another message, has another state, or is there twice; when a line stands for a `stale attestation` although the assignment is on the lane's own head; and when KI-14 uses the first rule, logs a `FirstMiss`, or logs a refused `Record` while the lane is `attesting`.
  no twin: the step's files are data under `.claude/` and tests, and a twin may edit neither
- P-12.1 [AC-12.E1] In their visible text, `SKILL.md` and `property-checks.md` of spec-guard each hold both commands, a sentence for each of `complete`, `open` and `not run`, and the sentence of step 13 word for word.
  Wrong answer: only one of the two files has the sentence.
- P-12.2 [AC-12.E2] The visible text of `spec-ralph/SKILL.md` says what a survivor is, says where the claims file lies, shows an entry with `file`, `change` and `reason`, says who confirms a claim, `--mutation off` with `mutation: false`, and the 10 minutes. `spec-flow/SKILL.md` has `--mutation off` among the build options.
  Wrong answer: the switch is named without what it costs.
- P-12.3 [AC-12.E3] `mutation-rules.LICENSE` stands beside `mutation-rules.mjs` and holds the copyright line and the whole permission text of the MIT licence. The head of the module names githubnext/pdd-kit, the commit and that file.
  no twin: a missing notice is an absence, and the file is a text

## Verification
One file per command. AC-8 and AC-9 are each delivered by two steps, so their checks run at the merge that lands the later one. Until then steps 2, 3, 4 and 5 are each checked in the container under their task id, by their own test file.

- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-refusals.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-isolation.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-iteration.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-attest.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-compat.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/twin-report.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-record-replay.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-report-replay.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-report.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/cheat-list.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/guard-conformance-current.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/connected-guards-current.test.mjs` after step 12
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-ki2.test.mjs` after step 12
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-ki20.test.mjs` after step 12
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/replay-ki14.test.mjs` after step 12
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/handover-guards.test.mjs` after step 12
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/handover-refused.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/handover-allowed.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/handover-closings.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/review-rule.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`

## For the build
- The operator's Go for this build has to name the paid Codex calls of step 12: one for KI-14 and one for KI-20, only for what stays open, and no second one for either. Its words go into that step's instructions unchanged.
- Step 12 waits for every other change of `impl.mjs`. When a gate finding of steps 9 to 11 is still open, it is repaired first.

## Receipts (run once, by hand)
- R-1: after the merge, with the operator: KI-2 is changed with `guard-mutate.mjs`. This also measures how long 450,324 states take. If something stays open, the operator decides on the paid call.
- R-2: KI-14 and KI-20 are recorded again on the merged commit, and each section shows `mutation: complete`.
- R-3: one real build of another repo with mutation on: the report has the section, and the time per iteration is written down.
- R-4: a mutation run in a lane is stopped by hand, and `git status` and `git worktree list` are as before.

## Review record
- **Run:** `r-b4a777aa-4e4e-4685-84d4-e6288b80baf2`, mode adversary, 3 of 3 cycles, all with the review strategy, confirmation scope `diff`. Gate **OPEN** at close on `87410bc8832a83e7ddb533ec325344b606fbab33fc25b134d338397869eeed93`. Not approved yet: the user approves after Specs A and B have landed, the cited lines are checked again and the preview is clean.
- **Lanes (2, under the usual 3):** `codex` verify (gpt-6.3-astra, lens AC trace + check strength); `claude-blind` discover (claude-fable-5-2, same vendor as the plan's author). High effort in cycle 1 and for every check of a fix; the live routing gave medium for the reviews of cycles 2 and 3. No failover. Daybreak was off for every codex run. `coverage_not_independent`: none.
- **Findings:** 41, none open but F-037. New must-fix per cycle: 16, 5, 3. Every must-fix is attested FIXED by a lane that did not report it. Verdicts: cycle 1 FIX-FIRST from both, cycle 2 FIX-FIRST from codex and SHIP from claude-blind, cycle 3 FIX-FIRST from both.
- **Late findings (outside the diff of their cycle, fixed and attested):** F-027, F-035, F-036. F-036 also cites P-9.1, which cycle 2 had changed; it is filed as outside the diff because the missing case was missing before that change.
- **Not reviewed blind:** F-034, a must-fix of cycle 3 in text that cycle 2 had added (which refused calls KI-14's driver logs, and with which inputs). Its fix was attested FIXED by codex.
- **Edited after the gate, not reviewed:**
  - P-4.1 now asks that a rerun names its survivor, and that a clean rerun passes (F-037, MINOR, was PARTIAL).
  - On 2026-12-26, after Spec B landed: the research table and the cited lines; the Context and the assumptions with the new trial; step 3 says that it makes its own copy of `Next`; step 12 follows the landed models and drivers (`notesHeld` also asks that every earlier finding was answered and nothing was unsettled; the bullet on a second `assign_lane_attest` is gone, because the landed model has that step); step 9 also edits `twin-compat.test.mjs` and `twin-report.test.mjs`, whose builds would fail under the new default, and both joined the Verification list. No pin and no other step changed.
- **Review of those edits (2026-12-26):** run `r-825a0860-25dc-4caf-a43b-efdb2e4ecc4e`, carried from the run above, one cycle, the same two lanes. The tracker could not verify the continuation, so the prompts limited both lanes to the changed text. Gate **HELD** at close on `41ec41ad8444625fee675c7793afd5e692be0ee227bf5f4faa6135ce5d34e8fc`, for one reason: the fixes of this cycle have had no blind review, and the cap was one cycle. Seven new findings, all fixed; the five must-fixes are attested FIXED by codex, F-047 and F-048 (MINOR) are not attested.
  - F-042: step 12 did not know the tracker's third refusal message (step 12, P-11.2). Both lanes found it.
  - F-043: the self-check could not pass on KI-20 without its only first action (step 3, P-9.3).
  - F-044: the small guard has no end under `Broken.cfg` without its rule (step 2, `helpers/mutation-guard.mjs`).
  - F-045: three tests that compare whole lines were in no step (step 6, Verification).
  - F-046: no pin had two checks for one change (P-2.1, P-2.2).
  - F-047, F-048: a killed comparison (P-8.4), two test files for Verification.
  - F-043 to F-046 lie outside the changed text: the three cycles before had missed them.
- **Review of those fixes (2026-12-26):** run `r-df581b00-7b18-42f8-bbe2-69d27ae1215d`, one more cycle at the user's request, the same two lanes, limited to the changed text by the prompts. claude-blind: SHIP; codex: FIX-FIRST with two missing cases in pins. Both lanes found the fixes above sound. Gate **HELD** at close on `054461ccb0122e836f97b2a4671fcc9412d96e34793e7a5f3ea6e0e54bed177f`, only because the last two fixes have had no blind review.
  - F-049 (P-9.3: actions are removed under every configuration) and F-050 (P-2.1, P-2.2: a time limit before a catch, and a doubled second run that passes): attested FIXED by claude-blind.
  - F-051 to F-053, small: the first bullet of `Spend`; a checker killed on the copy without a step. Fixed, not attested.
  - Named by the attester and left: P-9.3 names `Broken.cfg` and not each `Broken.<rule>.cfg`; no pin says that a change caught after a time limit is not counted as a time limit. Steps 3 and 8 say both.
- **For the user at approval:** AC-10.E3 was reworded after the spec's approval (D16, the user's answer of 2026-12-25). The build's Go has to name up to two paid Codex calls; the trial needs one.
- **Approved by the user on 2026-12-26** over the HELD gate of `r-df581b00-7b18-42f8-bbe2-69d27ae1215d` ("Approve"). The build waits for the hand-over fix (`handover-fixes`), a recheck of the cited lines and its own Go.
- **Edited after the approval, not reviewed (2026-12-26, after `handover-fixes` landed):** 16 cited lines, the research commit, the first assumption, and five more commands under Verification: four tests of `handover-fixes` for code that steps 8 to 11 change, and its test of the three guards after step 12. No step, pin or criterion changed. The trial of step 12 was repeated on the fixed code with the two tried drivers: 142 changes for KI-14 and 164 for KI-20, with the same result as in `compare-KI-14-landed.txt` and `compare-KI-20-landed.txt`.
- **As built (2026-12-27, run `i-fba44e23-cb21-4a02-a879-1543de4012ad`, head `168fa2cb`).** The operator changed or settled during the build:
  - Step 2, rule 6: the witness check searches all reachable states, so a deadlock no longer ends it. Before, a changed model could stay open only because it stops earlier.
  - Step 5: a change of a guard is settled only by a copied line of the cited text and a reason of four words or more. Since the last gate an answer counts only when each of its lines is a plain verdict line (F-042).
  - Step 4: the comparison of two models has a bound on its states and cleans up after itself. KI-2 is beyond that bound, so it was not mutated (KI-22).
  - Step 10: a claim is confirmed only in plain visible words, over the whole answer.
  - Step 12: accepted as built. One search pattern and its quoted line in KI-20's coverage list follow a line that step 10 changed; that change goes to the operator with the recording of KI-20.
  - 54 known issues are open, in `.claude/specs/pdd-mutation.known-issues.md`.
- **Weakest part:** step 12. The trial leaves two changes to one Codex answer for KI-20. If that answer is not `HARMLESS`, the build stops there and the operator decides.
- **Syntheses:** `review-run/r-b4a777aa-4e4e-4685-84d4-e6288b80baf2/review-synthesis-c1.md`, `review-synthesis-c2.md`, `review-synthesis-c3.md` (not in git).
- **Known issues at the approval:** 3 open (KI-2 is dropped, KI-4 was added in the recheck), in `.claude/specs/pdd-mutation.known-issues.md`.
