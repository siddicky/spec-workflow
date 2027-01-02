# Property checks

How to draft the model for one known issue in the guard stage. SKILL.md says when the stage runs; this file says how to write the model so that `holds` means something.

A rule check replaces "one test per ordering" with one rule and a bounded check of every ordering. It only helps if the rule is observed in the right place and the model can reach the scenario that matters. The parts below (witness, broken configuration) exist for those.

## What you draft

Under the specs directory, in `<slug>.guards/<KI id>/` (for example `.claude/specs/demo.guards/KI-2/`):

| File | Holds |
|---|---|
| `Rules.tla` | The rule, and `Witness`. Module `Rules`, `EXTENDS` the body. |
| `Normal.cfg` | The bounds. Its `INVARIANT` lines are the rules. |
| `Broken.cfg` | `Normal.cfg` with the guard off and nothing else changed. |
| `Broken.<R>.cfg` | Only when the model has more than one rule, and then for every rule, beside `Broken.cfg`: the broken configuration that violates rule `<R>`. |
| `Property.md` | The rule sentence the operator agreed, a `Bounds:` line, an `Assumptions:` line and a `Rules:` line naming the same rules as `Normal.cfg`'s `INVARIANT` lines. |
| `<Body>.tla` | The body: the actions, mirroring the shipped code. |
| `Coverage.json` | Only when the guard covers shipped code: the registry of what the body mirrors (below). |
| `Review.md` | Only when a recording may find a counterexample: the step-by-step review of the trace (below). |

Each broken configuration differs from `Normal.cfg` in exactly one constant (the guard), and the runner enforces it: a config that changes more than one constant, changes something outside `CONSTANTS`, or is the same as `Normal.cfg` is refused as `NOT CHECKED`. Every rule needs its own broken configuration that violates that rule.

A result is bound to what it was checked against: the revision of each repo (the build head and the checkout's HEAD, with no uncommitted change outside `.claude/specs/`), the digest of every file in the model directory, the digest of each config, the checker (the pinned TLC jar or its pinned container) and `Property.md`. Change any of them and the earlier result no longer describes the model. Each recording that is not `refused` or `not recorded` is an attempt kept under `<slug>.guards.evidence/<KI id>/<attempt>/`: its `result.json`, the runner's output and TLC's raw output and exit code for every run. Attempts are only added, never replaced; the guards section's History lists them. No copy of the runner goes in the model directory: the recording script runs the skill's own runner on it, in a private copy, and writes nothing into it. The directory holds regular files only (a symlink makes the entry `NOT CHECKED`).

Draft the files with the operator, in product language first: what the known issue is, what must never happen, how many attempts or users count. Then write the model from that. The rule and the bounds go into the guards file in the model's own words, so the operator reads them back there.

## Never pass by checking less

`NOT CHECKED` means unchecked: never report it as a pass. Never shrink a constant, add a constraint, an `ASSUME` or fairness, or drop a rule to make a check pass. Report the change you need instead.

The runner refuses a model that narrows or stops the search. It decides this from the files, before the checker starts, and the reason names the construct:

- In a configuration: the directives `CONSTRAINT`, `ACTION_CONSTRAINT`, `VIEW`, `SYMMETRY`, `ALIAS`, `POSTCONDITION`, `PROPERTY` and `CHECK_DEADLOCK FALSE`. The list is not complete: any directive other than `SPECIFICATION`, `INIT`, `NEXT`, `INVARIANT`, `INVARIANTS`, `CONSTANT`, `CONSTANTS` and `CHECK_DEADLOCK TRUE` is refused.
- In the model (every `.tla` file, outside comments and strings): the words `ASSUME`, `ASSUMPTION`, `AXIOM` and `TLCSet`.

A normal run without any violation is `NOT CHECKED` too when TLC ended it with states left on its queue, or without saying how many are left. A normal run that found a violation reads `VIOLATED`, whatever is left on its queue: report the counterexample.

## Where to observe the rule

Write the rule where the damage is observed, not where the code reports success. "The provider records at most one successful charge" is the promise. "The client sees one success response" is not: it is true while the provider charges twice. So the model keeps the provider's own record (a variable) and the invariant reads that. The same applies to every promise: the order total in the database, the messages the recipient got, the rows left in the table.

## The body

- One action per thing that can happen between two lines of code: send, timeout, retry, late response. Do not copy the code's structure.
- Every action that models shipped code carries a `\* mirrors: <path>:<line> "<anchor text>"` comment, and the first line of the body is `\* bound: <40-hex>`, naming the commit the citations were read at: `<path>:<line>` is the file and line at that commit, and `<anchor text>` is a quote of that line. When a guard's coverage is resynced to a newer commit, the citations are redone for the new synced commit.
- Put the guard in a `CONSTANT` (`SameKey`). Then `Broken.cfg` differs from `Normal.cfg` in one value.
- A run that ends needs a stutter step so TLC does not report the end as a deadlock. Gate the stutter on a terminal state: use a `Done` step. In the example it is `Done == /\ done /\ UNCHANGED vars`, a disjunct of `Next`. An unconditional `UNCHANGED vars` step hides deadlocks: TLC can no longer report a state where nothing useful can happen. A deadlock before the terminal state is `NOT CHECKED`, and it is a real finding about the model.
- A pass establishes the safety invariants within the bounds. It does not establish liveness, and PROPERTY directives are refused: a `Normal.cfg` with a `PROPERTY` or `PROPERTIES` line is `NOT CHECKED`.

## The witness

`Witness` is a state predicate that is true in the state the scenario produces: a timeout, then a retry, then the late response processed. After a violation the runner also looks for this scenario in the failing model. A predicate cannot say "then", so add a history variable that the last action of the scenario sets (`lateAfterRetry`). The runner checks that `Witness` is reachable with the bounds of `Normal.cfg`. Without it, a model that cannot retry passes every rule vacuously.

## The broken configuration

Same module, same bounds, only the guard off. Every other difference makes a violation prove nothing. The run needs TLC to report the named rule violated: a deadlock, a parse error, a different invariant or a clean pass is `NOT CHECKED`. If the broken configuration passes, the rule does not depend on the guard and the model is not testing what you think.

## Coverage.json

A guard that models shipped code declares what the body mirrors in `Coverage.json`, in the model directory. The recorder reads it with the model: its drift report decides whether the covered code still matches, and the result records the state it saw.

```
{ "schema_version": 1,
  "repos": { "<alias>": { "synced": "<40-hex commit>" } },
  "items": [ { "repo", "path", "symbol", "definition": "<JS regexp, one line>", "lines": [first, last], "pending"?, "head_lines"? } ],
  "writers"?: [ { "repo", "pattern": "<JS regexp, one line>", "label"? } ],
  "excluded_writers"?: [ { "repo", "path", "text", "reason" } ],
  "replay"?: { "repo"?, "argv": [...], "reproduces_exit"?, "timeout_sec"? } }
```

- `repos.<alias>.synced` is the commit of repo `<alias>` the registry was written against; a result is bound to it.
- Each item covers one function: `definition` is a pattern whose first match in `path` starts the range, and the range ends within the file at the revision the item is read at. An ordinary item's `lines` is `[first, last]` at `synced`; an item marked `pending`, one re-added for a resync at its new location, is validated with its own `lines` at HEAD, and a pending item carries no `head_lines`; a changed item's restated range in `head_lines` is validated at HEAD the same way. The covered hash is those lines joined and hashed; a range that moved inside its file without changing is not drift.
- `writers` are patterns for the lines that write what the rule observes; the scan is of HEAD, and a hit outside every covered range is a finding. A hit that is not a writer of this rule goes in `excluded_writers` with its exact line text and a non-blank `reason`; an exclusion names a line of the HEAD scan, so its `path` must be a regular file at HEAD, and a `path` that is missing there is a validation reason: the attempt is `blocked`, never `stale` (the outcome ladder in Which result means what).
- `replay` declares the counterexample replay: `argv` runs without a shell in a throwaway checkout of the replay repo's bound head and is killed after `timeout_sec` (default 600); it counts as reproduced when it exits `reproduces_exit` (default 1) and printed `replay: reproduced`, as not reproduced when it exits 0 and printed `replay: not reproduced`, and any other outcome is inconclusive.

The registry is synced to the code by hand, with the operator: `guard-maintain.mjs report <model dir>` prints the drift, and `guard-maintain.mjs resync <model dir>` rewrites `Coverage.json` to the code at HEAD. An item the report cannot find anywhere (`unlocated`) is removed from `items` and re-added as `pending` at its new location; a changed item's range is restated in `head_lines` first. The `pending` marker is itself a finding of the report, so the guard stays `stale` until the next resync clears it. A registry that does not match the code never passes; a registry that cannot be read or validated is a broken input, and the attempt is `blocked`. Validated means at the revision the item names: an ordinary item's `lines` at `synced`, a pending item's `lines` at HEAD, a restated `head_lines` at HEAD. An ordinary item whose range validated at `synced` but whose definition and body are found nowhere at HEAD is reported `unlocated`, a finding of the drift report. It makes the attempt `stale`, unless something else blocks the recording first, for example a replay that disagreed or did not finish, or an approval that is missing.

## Counterexample review

When the checker reports a violation, `Review.md` in the model directory says what the trace shows, in the operator's words. The recorder validates it against the trace and prints it in the guards section:

```
# Counterexample review
| Step | Action | Code | Verdict | Note |
|---|---|---|---|---|
| 1 | <action name> | `<repo-relative path>:<line>` | Real bug | <what breaks> |
Not modeled: <what the model leaves out>
Bounds: <the bounds that were checked>
```

- The table has the columns `Step`, `Action`, `Code`, `Verdict`, `Note`, and a row needs at least the five cells: fewer is invalid, and whatever follows the fourth cell is joined into the `Note` with `|`, so a `Note` may carry pipe characters; a `\|` inside a cell is a literal `|` of that cell.
- One row per trace step, in order, after the initial state; the `Step` cell is the row's 1-based number and the `Action` cell is the action name the trace names.
- A `Verdict` is `Real bug` (the trace shows the defect), `Unverified` (its `Note` names what would settle it) or `Model artifact` (the model, not the code, is at fault). It is a judgment and confirms nothing: whether a failure is confirmed does not depend on it (SKILL.md, `## Steps`).
- A `Code` cell is a repo-relative `path:line`, with no leading slash and no empty or `..` segment. The file is tried with `git cat-file blob` at the repo's bound head (the revision's `build_head`), the preferred repo first, then searched in each of the other repositories of the revision in order; the preferred repo is the replay's `repo` alias, else `repo`, else the run's first repo. A row is invalid when no repo has the file, or when the line is past the end of the file in the first repo that has it.
- `Not modeled:` and `Bounds:` are required; a review without them is invalid, and the guards section prints `- Review: missing (Review.md invalid: <reason>)` (a failed attempt whose `Review.md` is absent prints `- Review: missing`).

## Which result means what

Every attempt has one of four results; a recording that is `refused` or `not recorded` makes none (SKILL.md, `## Steps`). The guards section shows the latest; the History lists the earlier ones.

The recorder decides the outcome in one place, in this order, and the first that applies counts:

1. `blocked`, exit 2: an input or an earlier attempt that cannot be read, the model content, `Coverage.json`, constants of `Normal.cfg` that cannot be read, a replay that blocks, or a missing approval of a changed rule, description, read definition or constant.
2. `stale`, exit 4: the drift report has a finding. The checker is not run, and the reasons below are not looked at: a repo with uncommitted changes whose covered code drifted is `stale`.
3. `blocked`, exit 2: the revision, then consistency, then a checker that is not the pinned one, then the runner's own `NOT CHECKED`.
4. The checker's result: `holds` is `pass`, exit 0, and `VIOLATED` is `failed`, exit 1.

A file of the guard that cannot be read or validated is `blocked`, never `stale`. An error while the result is saved or published makes the attempt `blocked` too.

- **pass**: the rule holds in the normal bounds, `Witness` is reached there, every rule has a broken configuration that violates it with one constant changed, TLC finished each run with an exit code that agrees with its output, and the checker is the pinned one. The entry is `guarded <date>` when the model agrees with the code, else `guarded (model only) <date>`: the rule was checked in a model that was not compared with the code, so do not pass it on as evidence about the code. A pass establishes the safety invariants within the bounds and nothing about liveness.
- **failed**: the rule fails in the normal bounds, with the shipped behaviour modelled, and the guards file keeps the counterexample trace. The failure is confirmed when the counterexample replay reproduced it, or when the scenario is reached in the failing model and the model agrees with the code; a disagreement overrides both. Confirmed, it is a product defect, the Status is `guard failed <date>: <fix slug>` and the entry is offered as a fix spec. Else it is a failure that only the model shows, `guard failed (model only) <date>: <fix slug>`, and the Disposition names why and what to do next (the table in SKILL.md, `## Steps`).
- **blocked**: the attempt proves nothing, and the section says why. The reason is the first that applies: an input or an earlier attempt that cannot be read; the model content (a missing file, `Property.md` and `Normal.cfg` naming different rules, a rule not defined in `Rules.tla`, a `Property.md` without its sentence, `Bounds:` or `Assumptions:`); the coverage (a `Coverage.json` that cannot be read, is not valid JSON or is not a valid registry, an integer field that is not a plain decimal integer, or one that cannot be evaluated; a coverage head that does not map repo aliases to revisions, a repo alias with no repo path, a `synced` that is not a commit of its repo, a HEAD that is not a revision or not a commit of its repo; a range that cannot be validated at the revision the item names — the item's file not found there, the definition not found in the file, the definition not on the range's first line, or the range ending past the file's last line — whether that is an ordinary item's `lines` at `synced`, a pending item's `lines` at HEAD or a restated `head_lines` at HEAD, so a pending or restated item missing at HEAD is blocked; a rename lookup that cannot diff; a scan that cannot read a file from the object store; an `excluded_writers` entry whose `path` is not a regular file at HEAD); constants of `Normal.cfg` that cannot be read; the replays (one that disagreed, has not finished or could not save its result, or replays that cannot be read); a missing approval of a changed rule, description, read definition or constant; and, only when the drift report has no finding, the revision (no build head, uncommitted changes outside `.claude/specs/`, a HEAD that does not descend from the build head); consistency (the model changed during the check, a missing raw output or exit code, no negative control for a rule); the checker (not the pinned one, or a custom `TLC_CMD`); or the runner's own `NOT CHECKED` reason (no witness, a broken configuration that does not break, a deadlock, a parse error, an unfinished run, Java missing). A blocked attempt is kept as evidence. If the entry was `guarded`, its Status becomes `guard blocked <date> (last pass <date>)`, so an old pass never looks current. A failure whose model disagrees with the code becomes `guard blocked <date> (last failure <date>: <fix slug>)`. Any other Status stays as it was. What to do depends on the reason. A model or a file of the guard that cannot be read or checked is repaired with the operator, never by checking less. The other reasons are no repair of the guard's files: a missing approval is asked for, a repo that is not clean or not on the right commit is put in order, a checker that is not there is provided, and after a replay that disagreed, has not finished or could not be saved the section on the replay below says what to do. Then record again and write the build's report, also when the entry stays blocked.
- **stale**: the drift report of `Coverage.json` has a finding, and no reason up to a missing approval blocks the attempt: the covered code changed under the guard. The report's findings are exactly: a range whose content changed at HEAD (`changed`, with the rename named when the item moved too), a definition that moved with its `synced` body intact (`moved`), an item whose path was renamed since `synced` (`renamed`), an ordinary item whose definition and `synced` body are found nowhere at HEAD (`unlocated`: its range validated at `synced`, so this is drift, not a broken input), a `pending` item still in the registry, and a `new writer` hit outside every covered range and not excluded. The checker is not run and the section's Disposition is `verification drift; next: /spec-guard <slug> --maintain`. Update the registry with the operator (`guard-maintain.mjs report`, then `resync`) and record again.

## Replay: compare the model with the code

`holds` is about the model. When the code does something that the model leaves out, `holds` can be false for the code and nothing in the recording shows it. A replay runs the real code through scenarios you write, logs each step, and asks the pinned checker whether the model allows each logged run. It compares the runs that the driver made; it says nothing about others. SKILL.md has the command and what to do after each verdict. Its exit code and its last line say the same:

- 0, `agrees`: the model allows every run, and both controls passed.
- 1, `disagrees: <reason>`: a run does not fit the model. The reason names the run and its line.
- 2, `not established: <reason>`: nothing was decided, also when the replay itself failed.
- 3, `refused: <reason>`, on stderr: the driver was not started and nothing was written.

A replay runs the repo's own code: run it only after the operator's Go. `not established` is never reported as agreeing.

The files are under the specs directory in `<slug>.conformance/<KI id>/`, never in the model directory: `replay.json`, `edit.json`, the driver (every other file of the folder) and `results/`, which the replay fills.

The driver prints one JSON object per line for each step, and nothing else on stdout:

- the start of a run: `{"run": 1, "action": "Init", "inputs": {}, "state": {"iter": 0}}`
- a step the code took: `{"run": 1, "action": "Record", "inputs": {"v": "FIXED"}, "state": {"iter": 1}}`
- a step the code refused: `{"run": 1, "action": "Record", "inputs": {"v": "PARTIAL"}, "state": {"iter": 1}, "refused": true}`
- the end of the run: `{"run": 1, "end": true}`

The view, `replay.json`, has exactly these keys: `{"schema_version": 1, "driver": ["node", "driver.mjs"], "timeout_sec": 600, "runs": 120, "control_runs": 20, "view": ["<name>", ...]}`

The edit that removes the guard, `edit.json`, is a list of exact replacements: `{"edits": [{"file": "<covered file>", "before": "<exact text>", "after": "<text>"}]}`

### The driver

- It is a script in the repo's own language that calls the real code for each step. It is started with `--runs <n>` added to the command in `replay.json`, prints exactly n runs, numbered from 1, and exits 0. When it fails, or takes longer than `timeout_sec` for all its runs, nothing is decided.
- Each run starts with an `Init` line and ends with the `end` line. `action` is a definition that the model's `Next` names as a step. `inputs` has a value for each parameter of the action and no other name; `state` has a value for each name of the view, as it is after the step.
- A value is `true` or `false`, a whole number, a printable ASCII string, a list, a record, or a set, written `{"$set": [...]}`.
- **An input is written from what the driver did before the call, never from the call's result.** An input that the driver cannot bring about on the real code is left out of the scenarios. An input chosen to fit the result can make a wrong model agree.
- Read every value in `state` from what the code left (its state file, its database), never from the driver's own bookkeeping. A driver that works out the state itself can agree with any code.
- Log refused steps too, with `"refused": true`: make the call and see the code refuse it. Its `state` is what the code shows after the call, as for any other step. The replay disagrees when the model could take that step with those inputs, which is how a model that allows too much can be noticed.
- **One call can stand for two actions of the model.** Then log the action that the code took, and the other one as refused, when the call's own answer says which one it took. The refused line stands before the line of the step, with the inputs that the driver gave and the state from before the call. KI-20 is the example: `record_lane_attest` either records an answer (`Record`) or asks for it again (`FirstMiss`). When the tool's answer has `needs_reattest`, KI-20's driver logs `Record` as refused; when the tool recorded an answer without a `FLAG` line, the driver logs `FirstMiss` as refused. When the code refuses a call before it reads the answer, the refusal holds for both actions, and the driver logs both as refused.
- Go on from the state you find. When the code ends a scenario earlier than you expected, end the run there.
- A driver has to make the same runs for the same number: a replay that gets to its end runs it three times, once with `runs` and twice with `control_runs`, without and with the edit. One that is decided earlier stops earlier. No random choice, no clock.
- It runs in a throwaway copy of the commit, which is its working directory, with a home, temp, state, config, cache and data folder of its own and none of the caller's variables. Load the code by a path relative to the working directory. A driver can reach any file whose absolute path it names, and nothing on the disk stops it: it must use only the folders it is given.

### The view

- `view` names what is compared: variables of the model, or a definition without parameters that reads only the current state and whose value the code also decides, like `Gate` of KI-2.
- It must hold every variable that a rule of `Normal.cfg` reads, directly or through a definition.
- When a variable that the model chooses freely is left out, more than one state can fit a line, and the replay decides nothing. Add that variable.
- `runs` is at least 100. Runs count as different by the actions they ask for and their inputs, not by what the code did with them.

### The edit that removes the guard

- It makes the code behave as `Broken.cfg` does. Each `before` must be found exactly once in its file, and `file` must be a file that `Coverage.json` covers, not a test, not a file under `.claude/` and not one that a package script or the environment recipe names. Scripts that only a CI workflow runs are not looked at.
- The driver must still complete its runs on the edited code, and at least one of the `control_runs` runs must then be rejected, at a line up to which the run with the guard asked for the same steps. So put a scenario that breaks the rule without the guard among the runs that the driver makes for that number.

### What makes a replay `not established`

- Fewer than 100 different runs, or an action of the model that no taken step shows. A refused step does not count as showing an action. A step that changes nothing, like `Done`, need not be shown.
- A view that leaves out a variable a rule reads.
- A step in `Next` that is not a named definition, `INSTANCE` or `LOCAL` in the model, or a line that cannot be read.
- A control that did not pass. There are two: for each name of the view a log with one wrong value must be rejected, and a run of the code without the guard must be rejected. A name that the model leaves free after every action fails the first one.
- A model, driver, view or edit that changed while the replay ran.

### After every replay

A replay that ends `agrees` or `not established`, is refused or is stopped changes no text that shows the guard's state. One that ends `disagrees` takes back a pass or a failure in the guards section and in the Status at once, but not in the build's report. The Status then reads `guard blocked <date> (last pass <date>)` in place of a pass, and `guard blocked <date> (last failure <date>: <fix slug>)` in place of a failure. So after every replay, whatever it ended with, an old agreement or an old pass can still be on show until you have done both:

1. Record the entry again, also when you know that it will be `blocked`: `node ${CLAUDE_SKILL_DIR}/scripts/guard-record.mjs <specs dir> <slug> <KI id> <model dir> --commit <40-hex> [<fix slug>]`, or with the tracker file in place of `--commit <40-hex>`. This writes the section and the Status.
2. Then write the build's report: `node ${CLAUDE_SKILL_DIR}/scripts/guard-report.mjs <specs dir> <slug> <tracker file>`

When either command refuses, or the recording says `not recorded`, its text can still be the old one: remove the cause, run it again, and tell the operator until then which text is out of date.

### When a run is rejected

Never change a model to accept a run that breaks the rule: that run is a defect in the code. Tell the operator and offer a fix spec. When the driver logged something that did not happen, correct the driver. After a rejected run a model may change only when the rule holds in that run. For every change of a model:

- A model may gain a step that the code takes, as long as the rule holds in it. The rule, its bounds and what the broken configuration breaks stay as they are.
- In a model file other than `Rules.tla`, an edit of a definition that a rule or `Witness` reads asks for the operator's approval; which other edits ask for one too, and which do not, is in SKILL.md, "Never pass by checking less". Only a comparison with the code checks a step that no rule reads, so on a guard that has neither a driver nor a harness nothing would show a wrong one.
- Any edit of `Rules.tla`, also of a comment or of a definition that no rule reads, and any edit of the description asks for one approval, on every guard. `guard-changes.mjs` lists past changes without approval. It compares recorded attempts with each other and does not look at the files in the model folder. When the later attempt of a pair was approved with an earlier recorder, whose approval covers only the rules' own lines, and `Rules.tla` differs between the two attempts, the later one is listed once as `cannot be compared`. When the pair is so old that neither attempt has a hash of a whole definition, that approval counts and nothing is listed.
- While a replay runs, and after one that disagreed, was stopped or could not save its result, no recording of that guard passes, and the build's report, once it is written again, lists the guard as not checked. SKILL.md, "What blocks a recording", says what ends this. When no replay is running any more, run the replay again.

### Guards with and without a driver

A guard without a driver has no `replay.json` in `<slug>.conformance/<KI id>/`. One of them, KI-69 of `guard-integrity`, is compared by its own harness, so its `model and code` line can read that the model agreed or that the comparison is no longer current (SKILL.md, `### Conformance (E4, KI-69)`). The section of any other says `model not compared with the code`. A guard with a driver shows that line too until it is recorded after a replay, so look for the file. A pass reads `guarded (model only) <date>` unless the recording finds a comparison, by a replay or by that harness, that agrees for the model and code as they are. In this repo KI-2, KI-14 and KI-20 of `monotonic-gate-convergence` have a driver and are the examples to read.

## Mutation: change the model and see what notices

A guard that also passes with a mistake in its model shows little. `guard-mutate.mjs` makes every small change that fixed rules give to the model, one at a time and in a copy, such as `<` to `<=` or a dropped condition. A change is caught by the rule, by the logs of the driver, by the witness or by a broken configuration. One that none of them catches is compared with the original, exactly and under every configuration, and is `equivalent` when both models allow the same steps and neither a rule nor the witness reads what was changed. An error of the checker or a time limit can keep a change from that comparison; it is then open or timed out. It needs a guard whose replay agrees. It runs the repo's own code once: run it only after the operator's Go.

`node ${CLAUDE_SKILL_DIR}/scripts/guard-mutate.mjs <specs dir> <slug> <KI> <model dir> --commit <40-hex> [--repo <path>] [--jobs <1 to 8>]`

- `complete` means that no change is open or timed out and at least one was caught: every change that the checker could read was caught, is equivalent or was settled by the review. It holds only for the model, driver, view, edit and covered code that were judged.
- `open` means that at least one change was noticed by nothing or ran into the time limit, or that nothing was caught at all: a mistake like that in the model could go unseen.
- `not run` means that there is no result that can be relied on: no run has stored one, or its files cannot be read or do not fit the model. `not run on this version: <what> changed since <id>` means that the model, the driver, the view, the edit or the code is another one now, so the command has to run again.

Never weaken a rule or remove a driver's step to get `complete`. A change that stays open can show what the guard cannot see. Its line names the step that only one of the two models can take, or gives a reason in place of a step, for example that the checker failed, that a time limit was reached, or that a rule reads what was changed. When it names a step:

- Only the changed model can take it: the model could allow too much and nobody would notice. Let the driver ask the real code for that step and log that it was refused.
- Only the original can take it: no scenario shows the step. Add one that does.
- The difference shows only in a value that the view does not have. Add the variable or definition to the view when the code decides it too.

When it gives a reason, read the reason first: there is no step to add to the driver. Leave the change open, or ask the operator for the review below.

After a change of the driver or the view, run the replay again, record the entry, and run the command again.

What still stays open can get one review: one paid call to Codex for all open and timed-out changes of a result, only after the operator's Go, with the operator's own words in `--go` and the model that wrote the guard in `--author`:

`node ${CLAUDE_SKILL_DIR}/scripts/guard-mutate.mjs <specs dir> <slug> <KI> <model dir> --commit <40-hex> [--repo <path>] --review <id> --author <model> --go "<the operator's words>"`

It settles a change only with a copied line of the model, a configuration or the covered code as evidence and a reason. A result gets one call, also when it fails. SKILL.md has the exit codes, the outcomes and what to do after a run.

## Bounds and assumptions

Bounds live in `Normal.cfg` (`MaxAttempts = 2`) and are told to the operator in product words: up to two attempts per purchase, responses may be late or lost. Once the pinned checker has decided an attempt, a recording with other constants, another `Rules.tla`, another description or another definition that a rule or `Witness` reads is `blocked` until the operator approves the change (SKILL.md, "Never pass by checking less"). Then record with `--approve-property <token> --go "<the operator's words>"`: words copied from the operator and never written by you, a record and not a proof that a person was asked. A wrong token never starts the checker (SKILL.md, "Never pass by checking less", says whether it is refused or `blocked`). When the history of an earlier result is missing, the recording is refused too: restore the evidence folder, or record with the token and the operator's words as an approved new baseline (SKILL.md, "Never pass by checking less"). State what the model assumes too (the provider honours a key it has seen). Keep the model small: the example below has 13 states. TLC needs Java. The runner uses a local `java` when there is one, otherwise a pinned container through Docker or OrbStack.

## Running it

The recording script runs the checker for you:

```
node ${CLAUDE_SKILL_DIR}/scripts/guard-record.mjs <specs dir> <slug> KI-2 <specs dir>/<slug>.guards/KI-2 <tracker file>
```

To try the model alone first, run the runner on the directory:

```
sh ${CLAUDE_SKILL_DIR}/scripts/tlc-check.sh P-2.1 <specs dir>/<slug>.guards/KI-2
```

It prints detail lines, the counterexample path last, and one final line: `P-2.1: holds`, `P-2.1: VIOLATED` or `P-2.1: NOT CHECKED (<reason>)`. It exits 0 only when every pin holds. Before a `VIOLATED` line it says whether the scenario is reached in the failing model; that search has a limit of 300 seconds by default (`TLC_SCENARIO_LIMIT_SEC` sets another one), so give a recording or a run that long in addition, or run it in the background, or the result is lost.

## Example: a retry must not charge twice

The known issue: KI-2, "a retry after a timeout charges the customer twice". The rule in product words: for one purchase the provider records at most one successful charge across all attempts; up to two attempts; responses may be late or lost.

`Checkout.tla`, the body:

```tla
---- MODULE Checkout ----
EXTENDS Naturals, FiniteSets
CONSTANTS MaxAttempts, SameKey
VARIABLES sent, recorded, pending, timedOut, done, lateAfterRetry
vars == <<sent, recorded, pending, timedOut, done, lateAfterRetry>>

Key(n) == IF SameKey THEN 1 ELSE n

Init == /\ sent = 0 /\ recorded = {} /\ pending = {} /\ timedOut = {}
        /\ done = FALSE /\ lateAfterRetry = FALSE

\* The provider charges unless it has seen the key. A retry follows a timeout.
Send == /\ sent < MaxAttempts /\ ~done /\ (sent = 0 \/ sent \in timedOut)
        /\ sent' = sent + 1
        /\ recorded' = recorded \cup {Key(sent + 1)}
        /\ pending' = pending \cup {sent + 1}
        /\ UNCHANGED <<timedOut, done, lateAfterRetry>>

Timeout(n) == /\ n \in pending /\ n = sent /\ n \notin timedOut
              /\ timedOut' = timedOut \cup {n}
              /\ UNCHANGED <<sent, recorded, pending, done, lateAfterRetry>>

\* A response arrives. After a timeout and a retry, it is the late one.
Respond(n) == /\ n \in pending
              /\ pending' = pending \ {n}
              /\ done' = TRUE
              /\ lateAfterRetry' = (lateAfterRetry \/ (n \in timedOut /\ sent > n))
              /\ UNCHANGED <<sent, recorded, timedOut>>

\* A finished purchase stays finished. The stutter is gated on the terminal state.
Done == /\ done /\ UNCHANGED vars
Next == Send \/ (\E n \in 1..MaxAttempts : Timeout(n) \/ Respond(n)) \/ Done
Spec == Init /\ [][Next]_vars
====
```

`Rules.tla`:

```tla
---- MODULE Rules ----
EXTENDS Checkout
AtMostOneCharge == Cardinality(recorded) <= 1   \* what the provider recorded
Witness == lateAfterRetry                       \* timeout, retry, late response
====
```

`Normal.cfg`; `Broken.cfg` is the same file with `SameKey = FALSE`:

```
SPECIFICATION Spec
CONSTANTS MaxAttempts = 2
          SameKey = TRUE
INVARIANT AtMostOneCharge
```

`Property.md`, the sentence the operator agreed and the lines the recorder reads:

```
A retry after a timeout never makes the provider record a second successful charge for one purchase.
Bounds: up to two attempts per purchase; a response may be late or lost.
Assumptions: the provider honours a key it has seen.
Rules: AtMostOneCharge
```

With `SameKey = FALSE` the second attempt records a second key, and TLC reports `AtMostOneCharge` violated after send, timeout, send. A model of the code as it shipped (no key on the retry) has that value in `Normal.cfg`: the check is `VIOLATED`, the guards file keeps the trace, and once the failure is confirmed the fix spec is offered, `<slug>-ki-2` unless another name was given to the recorder.
