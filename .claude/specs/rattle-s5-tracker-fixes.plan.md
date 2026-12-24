# Plan: Stage 5 tracker fixes
> Status: DRAFT — unapproved

Spec: `.claude/specs/rattle-s5-tracker-fixes.md` (APPROVED by user on 2026-12-23).

## Context

Four places where the review tracker shows a better result than it has, and one export that fails on a large archive. The fixes are independent, but three of them edit `server/impl.mjs` and two edit `server/review-tracker.mjs`, so the steps that share a file are ordered.

What happens today, reproduced on the research base with throwaway scripts against temporary repos:
- `parseReferenceOracleSection` skips every line that is not `- AC-<n>: ...`. A build whose oracle bullet reads `- **AC-1**: ...` is created with no oracle and no message.
- `reviewJudgments` credits a `verify: review` clause as soon as one task with that AC is FIXED. A build whose second delivering task was waived, or rated PARTIAL and accepted by the operator, closes `complete` with the clause shown as `reviewer_judgment`.
- `commandNamesFile` reads only the first simple command, only unquoted words, and nothing after `cd`. `node "test/t.test.mjs"` and `cd . && node test/t.test.mjs` miss an open test-edit flag.
- `applyAttestation` takes FIXED without a receipt on a finding tied to a plan pin, but refuses PARTIAL and NOT-FIXED. The default prompt asks for a receipt for every FIXED. The plan is never in the container, committed or not.
- `experiment.mjs export` makes one string of the whole export and stops with `Invalid string length`.

Design choices:
- Obligation status stays computed on read and never stored. `impl.mjs` works out which tasks count for a review clause and what state they leave it in; `obligations.mjs` turns that into a status with the existing carry rule. Both stay free of git diffs.
- `operator_accepted` is a new `status` value with `evidence_class: null`. The `evidence_class` values stay `machine`, `reviewer_judgment` and `null`, so nothing that reads `reviewer_judgment` can take a ruling for a judgment.
- `namedPathsOf` is left alone (spec Limits). Test-edit flags get their own matcher.
- The reviewer verdict rule and the prompt that describes it are two steps, because a prompt that promises a verdict the tracker refuses is the defect being fixed. The prompt step depends on the verdict step.

**One shipped rule changes with this plan.** `evidence-ledger` (1.35.0) counts an operator-accepted re-judge lane that made no change as reviewer judgment (`operatorRejudgedLane`, `server/impl.mjs:3486-3492`). No reviewer looked at that lane. AC-2.I1 and decision D2 say a task closed without a FIXED judgment never counts as reviewer judgment, so such a clause now reads `operator_accepted`. It still gets the new revision and still lets the build finish. The operator confirmed this on 2026-12-23 ("Accepted by operator").

Existing tests that assert the old rules are changed in the step that changes the rule: `evidence-build.test.mjs` P-6.4 and P-8.4, `contract-create.test.mjs` P-4.6, `contract-complete.test.mjs` P-7.1 (the review-verified one), `evidence-review-superseded-attest.test.mjs`, `evidence-report.test.mjs` P-8.1, `reference-oracle-report.test.mjs` P-6.1.

## Load-bearing assumptions
- `s.acs[].steps` holds the plan steps that deliver each AC and never changes after creation, while `closeTask` empties a closed task's `ac_refs` (`server/impl.mjs:4590-4600`). If that were false, a waived task would drop out of the count. P-2.2 closes a task and checks that it still counts.
- `resolution.by_task` leads from a handed-over task to the one that holds its work; `landed_by` and `superseded_by` are the only kinds that set it.
- A merge's `merged` and `already` lists name every lane whose branch the merged head holds, a lane retired by a conflict repair included (`server/impl.mjs:9526-9533`, `:9695-9696`). `landingHead` already relies on this.
- A plan-review finding's pin is valid only while the plan file hashes to the gated revision (`gatedPlanPins`), so line numbers in a verdict are checked against the gated text.

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | `origin/main` (fetched 2026-12-23; the branch is 0 behind and holds only the spec commit on top) | `22526bc991858e49a1821a452bdb15bb82a33471` |

## Service status
None: no step depends on a service.

## Stakes
- Never acceptable: something shown as passed that wasn't: an oracle that was declared and is not running, a clause credited to a reviewer who did not judge it FIXED, a build that closes `complete` over a missed test-edit flag of the kinds in AC-4, or a finding that reads FIXED because the reviewer's other verdicts could not be recorded.
- Routine scale and workflow: one operator; builds of 3 to 12 tasks; plan reviews of 2 lanes over up to 3 cycles with 20 to 50 findings; experiment archives up to about 1 GB; exports by hand.
- Acceptable to ship and fix later: a check that is too strict and stops valid work; an older run that needs a workaround after the upgrade; an export that leaves something out without saying so; unclear wording; a slow full export.

## Steps

Paths are relative to the repo root. Never run the full tracker suite, `run-all.sh`, or `node-tests.sh` with any flag: run only the test files the step lists. Tests use the existing helpers `test/helpers/contract-fixture.mjs` and `test/helpers/realign.mjs`; no test makes a model call or needs a real container (`installFakeDocker`). New test files need no registration: `node-tests.sh` puts an unlisted file in its regression tier.

### Step 1. Refuse unreadable lines in the oracle section
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/reference-oracle.mjs`, `plugins/spec-workflow/review-tracker/test/oracle-section-lines.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/reference-oracle.mjs` (BULLET :6, parseReferenceOracleSection :75-92), `plugins/spec-workflow/review-tracker/server/impl.mjs` (parsePlan's oracle section :1440-1448; its sections() :484-503 passes visible lines, so fenced code never reaches the parser), `plugins/spec-workflow/review-tracker/test/reference-oracle-plan.test.mjs` (setup, preview and createCall helpers), `plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs`

- `parseReferenceOracleSection` keeps its signature and its handling of every line that matches `BULLET`. A line that does not match is a problem when it is one of these, and is ignored otherwise:
  - a list item: optional indentation and `>` markers, then `-`, `*`, `+`, `<digits>.` or `<digits>)`, then a space or the end of the line. A thematic break (only `-`, `*` or `_` with spaces, three or more) is not a list item;
  - a line whose first text is an AC id (`AC-<digits>` at a word boundary) after nothing but spaces and the characters `>`, `#`, `|`, `*`, `_`, `~`, `` ` ``, `-`, `+` and `[`. This takes `**AC-1**: ...`, `` `AC-1`: ... ``, `-AC-1: ...`, `### AC-1` and `AC-1 is ...`.
- The problem text is ``reference oracle section: cannot read "<the line, trimmed>": write `- AC-<n>: reference step <N>; files ...; corpus ...; interface ...` ``. The whole trimmed line is quoted. One problem per line.
- A list item with no text (`-` alone) and `- none` are list items and are refused: a plan without oracles leaves the section out.
- The parser does not learn any new form: a refused line never becomes an entry.
- Nothing else changes: `parsePlan` already adds these problems to the plan's problems, the preview prints them and `create_impl_run` refuses them.

Acceptance condition: each malformed form is quoted by the preview and refuses creation with no tracker file written; a valid section with prose gives the same entries and no new problem.
Falsifying example: a parser that reports only list items passes the bold-bullet case and still drops `**AC-4**: reference step 2; ...` written as a plain line.

### Step 2. Count every delivering task of a review clause
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/server/obligations.mjs`, `plugins/spec-workflow/review-tracker/test/review-clause-steps.test.mjs`, `plugins/spec-workflow/review-tracker/test/evidence-build.test.mjs`, `plugins/spec-workflow/review-tracker/test/evidence-review-superseded-attest.test.mjs`, `plugins/spec-workflow/review-tracker/test/contract-create.test.mjs`, `plugins/spec-workflow/review-tracker/test/contract-complete.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (acsOf :117, dependencySetOf :3585, reviewJudgedLane :3493, landingHead :3501, reviewJudgments :3511, contractStatuses :3627, closeTask :4457-4640, route_wave's proposed tasks :6609-6627, contract next hints :10746-10756, acceptTask :12326), `plugins/spec-workflow/review-tracker/server/obligations.mjs` (carries :106-150, reviewStatus :169-209, obligationStatuses), `plugins/spec-workflow/review-tracker/test/evidence-build.test.mjs` (newBuild, landWave, rejudge, staleReviewBuild)

**Which tasks count for an AC** (in `impl.mjs`, replacing `reviewJudgments`):
- Plan tasks: `source: "plan"` and the task's `plan_step` is in the AC's stored `s.acs[].steps`. Use the stored steps, not `ac_refs`, which `closeTask` empties. A task closed `landed_by` or `superseded_by` is replaced by the task `resolution.by_task` names, followed until a task that is not closed that way; that holder counts whatever its source, because it carries the plan task's work.
- Re-judge tasks: `source: "proposed"`, with the AC in `ac_refs` (or in `resolution.handed.acs` once closed), and not made from a finding or a failed check. On a run with `proposal_gate` that is a `proposal` with neither `covers_findings` nor `failed_check`; on a run without it, a task with no finding ids (`taskFindings`). The same hand-over rule applies.
- Nothing else counts: `gate-finding`, `verification` and `merge-conflict` tasks, and proposals that cover findings or a failed check, never settle a clause.

**What each counting task is:**
- open: status `pending`, `returned` or `active`;
- judged: done, and its latest lane's last judgment is FIXED on that lane's final head (the first half of today's `reviewJudgedLane`; `operatorRejudgedLane` is removed);
- ruled: done with `resolution.kind: "accepted"` and not judged, or closed `waived`. The operator's words are `resolution.reason`; for a task closed together with its conflict repair (`resolution.with`), those of the task it names;
- unreviewed: anything else, which is a task closed `on_base` (or by an old server's skip) and a task that is done with no FIXED judgment of its final head and no ruling (accepted on notes, or closed by a hold-policy rule).
- A ruled or unreviewed task is settled, and no longer counts, when a re-judge task is judged, its lane has landed, and that FIXED judgment was recorded (`history[].ts`) after the task was closed (`resolution.at`; for a task with no resolution, the last entry of its lane's history).

**The clause's state, first match wins:**
1. a counting task is open: `pending`, reason `awaiting an accepted attestation: T-2 (pending)`, naming every open one with its status, joined with `, `. With no counting task at all: `pending`, `awaiting an accepted attestation`.
2. the lane of a judged or accepted task is in no recorded merge's `merged` or `already` list: `pending`, `awaiting the merge that lands the attested lane`.
3. an unreviewed task is left: `pending`, reason `T-2 was closed on_base and nobody reviewed it: route a new task for AC-1 to re-judge it`, or `T-2 is done with no FIXED judgment of its final head: route a new task for AC-1 to re-judge it`; several are joined with `; `. The obligation carries `needs_rejudge: true`.
4. a ruled task is left: `operator_accepted`, `evidence_class: null`, reason `accepted by the operator: T-2 waived: <reason>` or `accepted by the operator: T-2 accepted: <reason>`; several are joined with `; `.
5. otherwise `satisfied` with `evidence_class: "reviewer_judgment"`, as today.

**Revision and staleness.** In state 4 the revision is the head of the latest merge that landed a counting lane. In state 5 it is the latest merge that landed a counting lane or the FIXED-judged lane of any other task with the AC, as today, so an attested gate fix does not make a reviewed clause stale. In state 4 such a fix does not move the revision: the ruling covers the code it was made on. Both states then use the existing carry rule. A stale `operator_accepted` clause has `status: "stale"`, `evidence_class: null`, the same `invalidated_by` or `head_rule`, and a reason that starts with the state-4 text and ends `route a new task for AC-1 to re-judge it`.
- When every counting task was waived, no lane landed: the revision is `null`, and the carry rule starts from the last final merge whose `seq` is below the latest ruling's `resolution.seq` (from the run's base when there is none), so only a later merge can make the clause stale. `ledgerMerges` carries each merge's `seq` for this.
- In a workspace build, `dependencySetOf` for a `verify: review` clause also reads the `files_line` of counting tasks that are closed. Machine clauses keep today's set.

**Interface.** `obligationStatuses` takes a new optional input `reviewStates` (`{[ac]: {state, reason, revision, ...}}`), used for `verify: review` clauses when given. `reviewAccepted` and `reviewHeads` keep working as they do for callers that pass no `reviewStates`: the pure tests in `contract-status.test.mjs` and `evidence-status.test.mjs` pass unchanged. Holds and violated assumptions still come before the review rule.

The contract next hint that asks for a re-judge task also covers obligations with `needs_rejudge`, with the text `review obligation <id> needs a review: route a new task for <AC> to re-judge it`.

Existing tests to update here: `evidence-build.test.mjs` P-6.4 (the accepted no-change re-judge lane gives `operator_accepted` at the new merge's head; the accepted PARTIAL lane that changed the file also gives `operator_accepted`, at its landing merge); `contract-create.test.mjs` P-4.6 (the pending reason now names `T-1 (active)`); `evidence-review-superseded-attest.test.mjs` (give the tasks a `source`, `plan_step` and the AC a `steps` entry; the clause is `operator_accepted` at the current head and never `satisfied`); `contract-complete.test.mjs` P-7.1, the review-verified one (`operator_accepted` in place of `pending`; `complete` is still refused until step 3).

Acceptance condition: the clause's status, evidence class, reason and revision are the ones above in every case of P-2.1 to P-2.10, and no machine clause changes.
Falsifying example: counting tasks by `ac_refs` passes the PARTIAL-then-accepted case and still shows `reviewer_judgment` when the second task was waived, because `closeTask` emptied its `ac_refs`.

### Step 3. Let an accepted clause finish the build and show it as accepted
Depends on: step 2
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/server/evidence-report.mjs`, `plugins/spec-workflow/review-tracker/test/operator-accepted-report.test.mjs`, `plugins/spec-workflow/review-tracker/test/contract-complete.test.mjs`, `plugins/spec-workflow/review-tracker/test/evidence-report.test.mjs`, `plugins/spec-workflow/review-tracker/test/evidence-build.test.mjs`, `plugins/spec-workflow/review-tracker/test/reference-oracle-report.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (contractBlocker :3665-3669, report section :12682-12707), `plugins/spec-workflow/review-tracker/server/evidence-report.mjs` (TITLES :1-8, bucketOf :12-17, evidenceByClass :56-85), `plugins/spec-workflow/review-tracker/test/contract-complete.test.mjs` (P-7.1 :149-207)

- `contractBlocker` treats `satisfied` and `operator_accepted` as not outstanding. Every other status blocks `complete` as today.
- `evidenceByClass` gains the bucket `operator_accepted`, titled `Accepted by the operator`, after `reviewer_judgment`. It is always printed, with `none` when empty, like the others. A line reads `- <id> (revision <revision or none>): <reason>`, where the reason is the obligation's reason on one line, so it names each task and the operator's words. `bucketOf` returns it only for `status: "operator_accepted"`; a stale one goes to `not_established`.
- Update the existing tests that list six groups to seven (`evidence-report.test.mjs` P-8.1, `reference-oracle-report.test.mjs` P-6.1, `evidence-build.test.mjs` P-8.4), and `contract-complete.test.mjs` P-7.1, the review-verified one: `completion_blockers` no longer names the clause and `complete` closes the build.

Acceptance condition: a build whose only unsatisfied obligation is `operator_accepted` closes `complete`, and its report lists that clause once, under "Accepted by the operator".
Falsifying example: skipping every review clause in `contractBlocker` passes P-3.1 and also closes a build whose clause is `stale`.

### Step 4. Match a flagged test file in every form of a check command
Depends on: step 3
Files: `plugins/spec-workflow/review-tracker/bin/check-delta.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/flagged-test-in-check.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/bin/check-delta.mjs` (shellWord :631-648, shellInputOverBudget :655, shellCommands :661-681, firstSimpleCommand :688-712, shellCScript :724), `plugins/spec-workflow/review-tracker/server/impl.mjs` (lazy import of check-delta :52-61, commandNamesFile :2339-2344, contractHolds :3374-3426, namedPathsOf :12898-12912), `plugins/spec-workflow/review-tracker/test/contract-lane.test.mjs` (flag fixtures GOOD_TEST, WEAK_TEST, attestWithText), `plugins/spec-workflow/review-tracker/test/verification-obligations-parse.test.mjs` (pins namedPathsOf)

- `check-delta.mjs` exports `commandRunsFile(cmd, file)`: whether the command line names `file` (a repo-relative path). It walks the parsed line in order and keeps the current folder, which starts at the repo root.
  - A `cd` with exactly one operand that is literal after quote removal, relative, and stays inside the repo changes the folder, when the `cd` stands in a plain sequence: only `;`, newline, `&&` or `||` between it and the top of the line, not in the background.
  - Any other `cd`, and `pushd` or `popd`, makes the folder unknown from there on: an operand with an expansion, `cd` alone, `cd -`, `cd ~...`, an option, an absolute path, a path that leaves the repo, or a `cd` inside a pipe, a control structure, a function or a brace group.
  - A command inside a subshell, a substitution or a function body has an unknown folder; the folder after a subshell is the one before it.
  - Known folder: an operand counts when it is a literal word (quoted or not) and `path.posix.normalize(join(folder, word))` is `file`. The program word counts by the same rule when it contains `/`.
  - Unknown folder: an operand, or a program word with `/`, counts when its last path segment is the file's name.
  - A word that is absolute or holds an expansion has no known folder of its own: it counts when its last segment is spelled in the command and is the file's name (`"$ROOT/test/t.test.mjs"`).
  - A shell run with `-c`, and `eval`: the script text is split at spaces, quotes and `;&|()<>=` and a piece counts when its last path segment is the file's name.
  - A line the parser cannot read, a line over the parser's budget, or no parser: the whole line is split the same way and matched by file name.
- `commandNamesFile` calls it. When `bin/` is absent (the lazy import failed), it splits the line the same way and matches by file name. `commandRunsFile` joins the lazy import list in both branches.
- `namedPathsOf` and its other caller (`verificationObligation`) are not touched.
- Commands that run a flagged test without naming its file (a glob, a directory, a package script) stay missed: spec Non-goals.

Acceptance condition: a quoted path, a path after `cd`, and a path in a later command hold the other AC's obligations and refuse `complete`; a different file with the same name in a known folder does not.
Falsifying example: matching every word by file name passes P-4.1 to P-4.3 and P-4.5 and wrongly holds `cd other && node test/t.test.mjs` for a flag on `test/t.test.mjs`.

### Step 5. Record PARTIAL and NOT-FIXED on a pinned finding from plan lines
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/test/pinned-verdict-citation.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (gatedPlanPins :1357-1365, planObligation :1367-1370, applyAttestation :2966-3040, collectAux's parsed attest lines :3095-3115, the attest tool :4927), `plugins/spec-workflow/review-tracker/test/plan-obligation-single-read.test.mjs` (a runtime plan review with a pinned finding), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs`

- In `applyAttestation`, on a runtime run, a PARTIAL or NOT-FIXED on a finding whose `runtime_obligation` is a pin of the gated plan no longer goes through the receipt rule. It is recorded when its evidence cites at least one line of the plan, and refused otherwise.
- A citation is `plan:<line>` or `<plan path>:<line>`, where the path is the plan's absolute path or any trailing part of it from a folder boundary (`x.plan.md:12`, `.claude/specs/x.plan.md:12`). The character before it is not a letter, a digit, `.`, `_`, `-` or `/`. The line is from 1 to the number of lines of the gated plan (a final newline adds no line). A range `plan:12-18` cites line 12. One valid citation is enough.
- The refusal reads `<F-id>: <stance> on a finding bound to plan pin <P-id> needs a citation of the plan as it stands now: write plan:<line> (1 to <count>) in the evidence. No receipt is needed.` Nothing is recorded.
- A verdict on a pinned finding stands on the citation alone: an E- id in the same text is neither needed nor checked, as for FIXED today.
- FIXED on a pinned finding, every verdict on a finding with no pin (or with a pin the gated plan no longer has), CONFIRM and REFUTE, and runs with `runtime_skipped` keep today's rules. The one function serves `attest` and `record_result`.

Acceptance condition: both verdicts are recorded through both tools with a valid citation and hold the gate; without one they are refused with the text above.
Falsifying example: dropping the receipt rule for every fix verdict passes P-5.1 and lets an unpinned PARTIAL in with no evidence.

### Step 6. Say the pin rule in the attestation prompt and the skill text
Depends on: step 5
Files: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/skills/spec-ralplan/SKILL.md`, `plugins/spec-workflow/review-tracker/test/pinned-attest-prompt.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (renderAuxPrompt :2663-2706, planObligation :1367-1370, next_action's attest guidance :4427-4437), `plugins/spec-workflow/skills/spec-ralplan/SKILL.md` (Local deployment evidence, the attest step of Combo and adversary), `plugins/spec-workflow/review-tracker/test/aux-task-default-prompt.test.mjs`, `plugins/spec-workflow/review-tracker/test/plan-text-attest.test.mjs`

- In `renderAuxPrompt` for `attest` on a runtime run, a finding is pinned when it is ADOPTED and `runtime_obligation` is a pin of the gated plan. Read the plan once per prompt (`planObligation`'s memo).
  - No pinned finding: the prompt is today's, byte for byte.
  - Some pinned: today's receipt paragraph starts `For <the unpinned ids, comma separated>: ` and is otherwise unchanged.
  - All pinned: the receipt paragraph is left out.
- A pinned finding's own section adds: `This finding is bound to pin <P-id> of the plan. No receipt is needed or possible: the plan is not in the container. Read the plan as it stands now and cite its lines in every verdict, as plan:<line>, e.g. "ATTEST <F-id>: PARTIAL — plan:<n> <what the line says>".` The example's `<n>` is the number of the line that declares the pin, so the example itself is a valid citation. The sentence about replaying the adoption command is not printed for it.
- `next_action`: an attest step that names a pinned finding carries `evidence_guidance` that says the same in one sentence. When the step also has unpinned findings, today's sentence stays and names them.
- `spec-ralplan` skill: the "Local deployment evidence" section and step 6 of "Combo and adversary" say that a fix bound to a pin is attested from the plan text, that FIXED, PARTIAL and NOT-FIXED all take plan line citations and no receipt, and that the plan is never in the container, committed or not.

Acceptance condition: the prompt names the pin and asks for plan lines, limits the receipt rule to the unpinned findings by id, and an answer written as it says is recorded for all three verdicts.
Falsifying example: adding the pin sentence without scoping the receipt paragraph passes a check for the pin id and still tells the reviewer that every FIXED needs a receipt.

### Step 7. Export without histories by default, and everything in pieces
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/experiment-export.mjs`, `plugins/spec-workflow/review-tracker/bin/experiment.mjs`, `docs/experiments.md`, `plugins/spec-workflow/review-tracker/test/experiment-export-pieces.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/experiment.mjs` (exportExperiment :321-423, not changed), `plugins/spec-workflow/review-tracker/bin/experiment.mjs` (:12-32), `plugins/spec-workflow/review-tracker/test/experiment.mjs` (CLI export checks :146-162), `docs/experiments.md` (Export and compare; Recovery and version 2 export)

- New module `server/experiment-export.mjs`:
  - `exportPieces(data, { histories = false })`: a generator of strings that together are one JSON document followed by a newline. Every top-level field keeps its order. Arrays are written one element per piece, and `histories` one snapshot per piece, so no piece holds more than one element. Without `histories`, the field is replaced by `histories_omitted: { runs, snapshots, option: "--histories" }`, where `runs` counts the histories with at least one snapshot and `snapshots` counts all of them.
  - `writePieces(stream, pieces)`: writes each piece, waits for `drain` when `write` returns false, and resolves when the last write has been flushed. It rejects on the first `error` of the stream or of a write callback and writes nothing after it.
- `bin/experiment.mjs export <manifest|archive> [--histories]`: the option may stand before or after the path. Any other argument that starts with `--` is refused with the usage line, which names the option. The command writes with `writePieces`; a failed write prints one line on standard error and sets a non-zero exit code. `init` and `observe` do not change.
- `exportExperiment` is not edited. The study tools keep calling it.
- `docs/experiments.md`: the default export, what it leaves out and the `histories_omitted` field, `--histories` for everything, and that a file from a large full export can be over Node's string limit, so it has to be read in pieces.

Failure invariant: when any write fails, the exit code is not 0 and nothing is written after the failure; when none fails, the exit code is 0 and the output is one complete JSON document.
Failure sweep: `node --test plugins/spec-workflow/review-tracker/test/experiment-export-pieces.test.mjs` (P-7.5 fails the k-th write for every k of a small export and checks that each injected failure was reached, with a control run that fails none).

Acceptance condition: the default output parses and holds no snapshot; the full output equals the returned value apart from `exported_at`; an export over the string limit succeeds; a closed reader gives a non-zero exit code.
Falsifying example: writing `JSON.stringify(data.histories)` as one piece passes the equality check on a small archive and fails on the large one.

### Step 8. Docs, known issues and the release
Depends on: steps 1-7
Files:
- `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `plugins/spec-workflow/skills/spec-flow/SKILL.md`, `plugins/spec-workflow/review-tracker/README.md`, `plugins/spec-workflow/README.md`
- `.claude/specs/reference-oracle.known-issues.md`, `.claude/specs/acceptance-contracts.known-issues.md`
- `.claude-plugin/marketplace.json`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `plugins/spec-workflow/.codex-plugin/plugin.json`, `plugins/spec-workflow/.antigravity-plugin/plugin.json`, `plugins/spec-workflow/plugin.json`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`
- `plugins/spec-workflow/review-tracker/test/tracker-fixes-docs.test.mjs`, `plugins/spec-workflow/review-tracker/test/contract-docs.test.mjs`, `plugins/spec-workflow/review-tracker/test/evidence-docs.test.mjs`, `plugins/spec-workflow/review-tracker/test/monotonic-review-tracker.test.mjs`, `plugins/spec-workflow/review-tracker/test/plan-adherence-flag.test.mjs`, `plugins/spec-workflow/review-tracker/test/reach-f034-replay.test.mjs`, `plugins/spec-workflow/review-tracker/test/release.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-ralph/SKILL.md` (:253-274), `plugins/spec-workflow/skills/spec-flow/SKILL.md` (:147), `plugins/spec-workflow/review-tracker/README.md` (:37, :66, :67), `plugins/spec-workflow/README.md` (the 0.42.1 section :20), `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (SERVER_VERSION :112)

- `spec-ralph` skill and tracker README: the status list gains `operator_accepted`; which tasks count for a review clause and the five states of step 2; that an accepted re-judge lane with no change is an operator's ruling and not a review; that `complete` is not refused for `operator_accepted`; the seventh report group, "Accepted by the operator"; and how a check command is matched to a flagged test file (every command, quoted words, a literal `cd`, by file name when the folder is unclear; a glob, a directory or a package script is not matched). Sentences that say the old rule are replaced, not added to: "exactly one of six buckets", and the ones that count an operator-accepted no-change lane as a review judgment (skill :272, README :66).
- Tracker README also: PARTIAL and NOT-FIXED on a pinned finding take plan line citations; an unreadable line in the oracle section is a plan problem; `experiment.mjs export` and `--histories`.
- `spec-flow` skill :147: the list of report groups gains what the operator accepted.
- Known-issues rows, the Status cell only: `reference-oracle` KI-27, `acceptance-contracts` KI-11 and KI-22: `fixed by rattle-s5-tracker-fixes (0.43.0 / 1.43.0)`. `acceptance-contracts` KI-8: `fixed by evidence-ledger (0.35.0 / 1.35.0)`.
- Version: plugin `0.43.0` in the four manifests and the marketplace entry, `SERVER_VERSION` `1.43.0`, a `## 0.43.0` section at the top of the plugin README's releases with one bullet per fix, and the version assertions of the six existing test files listed above. If main has moved past 0.42.1 at the merge, the number is raised there (D8); that is not a build step.
- No dependency is added to `server/package.json`, `test/package.json` or their lockfiles.

Acceptance condition: the texts describe the new status, group and flag rule and no longer state the old ones; the four rows name the spec that fixed them; every version agrees.
Falsifying example: adding a paragraph about `operator_accepted` while the README still says an operator-accepted no-change lane counts as review passes a check for the new words only.

## Critical files
- `plugins/spec-workflow/review-tracker/server/impl.mjs`: written by steps 2, 3 and 4, in that order.
- `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`: written by steps 5, 6 and 8 (the version line), in that order.
- Not to be changed: `guard-record.mjs`, `guard-maintain.mjs`, the KI-69 model and conformance directories, `server/experiment.mjs`, `namedPathsOf`.

## Reused utilities
- `carries` and the merge ledger (`server/obligations.mjs`, `ledgerMerges`) for staleness; `landingHead` for landing.
- `shellWord`, `shellCScript` and the vendored `sh-syntax` parser (`bin/check-delta.mjs`).
- `gatedPlanPins` and `planObligation` for what a pinned finding is.
- Test helpers `createNewRulesBuild`, `drivers`, `installFakeDocker`, `contractPlanText`, `specText`.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/oracle-section-lines.test.mjs` |
| AC-2 | 2 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/review-clause-steps.test.mjs` |
| AC-3 | 3 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/operator-accepted-report.test.mjs` |
| AC-4 | 4 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/flagged-test-in-check.test.mjs` |
| AC-5 | 5 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/pinned-verdict-citation.test.mjs` |
| AC-6 | 6 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/pinned-attest-prompt.test.mjs` |
| AC-7 | 7 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/experiment-export-pieces.test.mjs` |
| AC-8 | 8 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/tracker-fixes-docs.test.mjs` |

## Pins
- P-1.1 [AC-1.E1] For each of `- **AC-4**: <fields>`, `` - `AC-4`: <fields> ``, `- AC-4 <fields>` (no colon), `- AC-4 - <fields>` and `1. AC-4: <fields>` as the only line of the section, the preview's `problems` holds exactly one entry starting `reference oracle section: cannot read "` that contains the whole trimmed line, and `reference_oracles` is `[]`.
- P-1.2 [AC-1.E2] `create_impl_run` on the bold-id plan of P-1.1 rejects with a message that contains the quoted line, and `<repo>/.spec-ralph/tracker.json` does not exist afterwards.
- P-1.3 [AC-1.E3] The lines `**AC-4**: <fields>` and `AC-4: <fields>`, written without a list marker, are each reported by the preview and refused by `create_impl_run` as in P-1.1 and P-1.2.
- P-1.4 [AC-1.I1] A section with an intro sentence, the valid AC-4 bullet, a blank line, a sentence that mentions AC-4 in its middle, a thematic break `---` and a fenced block holding `- **AC-9**: x` gives the same single entry as the bullet alone and no problem starting `reference oracle`.
- P-2.1 [AC-2.E1] Steps 1 and 2 deliver AC-1, whose E2 is `verify: review`. With T-1 FIXED and landed and T-2 not started, AC-1.E2 is `pending` with `evidence_class: null` and reason `awaiting an accepted attestation: T-2 (pending)`.
- P-2.2 [AC-2.E2, AC-2.I1] From P-2.1, after `resolve_task T-2 waived` with reason `dropped: not needed`, AC-1.E2 is `operator_accepted` with `evidence_class: null`, revision the head of T-1's merge and reason `accepted by the operator: T-2 waived: dropped: not needed`.
- P-2.3 [AC-2.E3, AC-2.I1] With T-1 FIXED and T-2 rated PARTIAL and then `resolve_task accepted` with reason `good enough`, AC-1.E2 is `operator_accepted` with reason `accepted by the operator: T-2 accepted: good enough`, both when T-2 lands in a later merge than T-1 and when both land in the same merge. Before T-2's lane is in a merge it is `pending`.
- P-2.4 [AC-2.E4] With T-1 and T-2 both FIXED and landed in two merges, AC-1.E2 is `satisfied`, `reviewer_judgment`, revision the head of the second merge.
- P-2.5 [AC-2.E5, AC-2.I1] From P-2.2, a proposed task for AC-1 with an operator decision makes the clause `pending` while it is open; judged FIXED and landed, it makes the clause `satisfied`, `reviewer_judgment`, revision its landing merge. A re-judge task judged FIXED before T-2 was waived does not: the clause is `operator_accepted`.
- P-2.6 [AC-2.E6, AC-2.I1] On a stored state with AC-1.E2 `operator_accepted` as in P-2.2, adding a done, FIXED-judged and landed task with `ac_refs: ["AC-1"]` leaves it `operator_accepted` with the same revision for each of: source `gate-finding`, `verification`, `merge-conflict`, and `proposed` with `covers_findings`, when its merge changed no dependency; when its merge changed `src/a.mjs` (a dependency) the clause is `stale`, never `satisfied`.
- P-2.7 [AC-2.E7, AC-2.I1] With T-1 FIXED and landed and T-2 closed `on_base`, AC-1.E2 is `pending`, its reason contains `T-2 was closed on_base`, and `impl_status.next` has a hint naming AC-1.E2 and AC-1; a re-judge task judged FIXED and landed makes it `satisfied`.
- P-2.8 [AC-2.E8] From P-2.2, a later merge that changes `src/a.mjs` (step 1's file) makes AC-1.E2 `stale` with `evidence_class: null` and `invalidated_by` naming that wave and path, and `close_impl_run complete` is refused with `AC-1.E2 (stale)`; a later merge that changes only another file leaves it `operator_accepted`.
- P-2.9 [AC-2.I1] With T-2 `superseded_by` a proposed task T-3: `pending` naming T-3 while T-3 is open, `operator_accepted` naming T-3 when T-3 is then waived. With both T-1 and T-2 waived before the first merge, the clause is `operator_accepted` with revision `null`, and a later merge that changes `src/a.mjs` makes it `stale`.
- P-2.10 [AC-2.I2] In the builds of P-2.1, P-2.2 and P-2.4 the machine clause AC-1.E1 has the status, evidence class and revision its check rows give it (`satisfied`, `machine`), and `obligationStatuses` called without `reviewStates` gives the same result as before for a review clause with `reviewAccepted` and `reviewHeads`.
- P-3.1 [AC-3.E1] The build of P-2.2, with every other obligation satisfied and a merge that ran after the waiver, closes `complete`, and `impl_status.completion_blockers` before it names no obligation. A one-step AC whose task was rated PARTIAL and operator-accepted closes `complete` the same way.
- P-3.2 [AC-3.E2, AC-3.I1] The report of P-3.1 has `### Accepted by the operator` after `### Supported by reviewer judgment`, holding one line that contains `AC-1.E2`, `T-2` and `dropped: not needed`; the reviewer-judgment group does not contain `AC-1.E2`; and each obligation id starts exactly one line in the whole `## Evidence by class` section.
- P-3.3 [AC-3.E3] With an `operator_accepted` clause and one more obligation that is, in turn, `pending`, `stale`, `violated`, `inconclusive` and `blocked`, `complete` is refused each time and the message names that obligation with its status and not the accepted one.
- P-3.4 [AC-3.I1] `evidenceByClass` on one obligation of every status (`satisfied` machine, `satisfied` reviewer_judgment, `operator_accepted`, `stale`, `pending`, `violated`, `inconclusive`, `blocked`) puts each id in exactly one bucket, with the keys `machine, reviewer_judgment, operator_accepted, bounded_models, unverified_assumptions, outside_scope, not_established` in that order.
- P-4.1 [AC-4.E1] T-1 has an open flag J-1 on `test/t.test.mjs`; AC-2 of another task is checked by `node "test/t.test.mjs"`, and in a second build by `node 'test/t.test.mjs'`: AC-2's obligations are `blocked` with a reason starting `pending_review: J-1 test/t.test.mjs`.
- P-4.2 [AC-4.E2] `commandRunsFile(cmd, "test/t.test.mjs")` is true for `cd . && node test/t.test.mjs`, `cd test && node t.test.mjs`, `cd "test"; node ./t.test.mjs`, `cd test && cd .. && node test/t.test.mjs`, `node a.mjs && node test/t.test.mjs` and `cd test || exit 1; node t.test.mjs`; and one build with the check `cd test && node t.test.mjs` shows AC-2 `blocked` as in P-4.1.
- P-4.3 [AC-4.E3] It is true for `cd "$DIR" && node t.test.mjs`, `cd /srv/app && node t.test.mjs`, `cd ../x && node t.test.mjs`, `(cd pkg && node t.test.mjs)`, `bash -c "cd pkg && node t.test.mjs"`, `node "$ROOT/test/t.test.mjs"`, `if true; then cd pkg; fi; node t.test.mjs` and the unreadable `node "test/t.test.mjs`; and one build with the check `(cd pkg && node t.test.mjs)` shows AC-2 `blocked`.
- P-4.4 [AC-4.E4] The flagged step has no AC, its reviewer answers `FLAG J-1: PROBLEM` and PARTIAL, and the operator accepts it. For each of the checks `node "test/t.test.mjs"` and `cd test && node t.test.mjs`, `close_impl_run complete` is refused with a message naming AC-2's obligation as `blocked`.
- P-4.5 [AC-4.I1] It is false for `cd other && node test/t.test.mjs`, `node other/t.test.mjs`, `cd test && node test/t.test.mjs`, `node "test/u.test.mjs"` and `(cd pkg && node a.mjs); node other/t.test.mjs`; and in a build with the check `node other/t.test.mjs` AC-2 is not `blocked`.
- P-4.6 [AC-4.I2] `namedPathsOf('node "scripts/x.mjs"', declared)` and `namedPathsOf("cd . && node scripts/x.mjs", declared)` are `[]` and `namedPathsOf("node scripts/x.mjs", declared)` is `["scripts/x.mjs"]` for `declared = {scripts/x.mjs}`, and a Verification command `cd . && node scripts/x.mjs` on a plan whose step creates that file is `active`, waiting on nothing.
- P-5.1 [AC-5.E1] On a runtime plan review with an ADOPTED, landed finding bound to P-1.1, `attest` with PARTIAL and evidence `plan:3 still omits the body` is recorded with no receipt, and so is NOT-FIXED on a second such finding citing `<file name of the plan>:3`. The same two verdicts are recorded through `record_result kind=attest` from an output file with `ATTEST F-n: PARTIAL — plan:3 ...` and `ATTEST F-n: NOT-FIXED — <absolute plan path>:3 ...`.
- P-5.2 [AC-5.E2] PARTIAL and NOT-FIXED with evidence `the body is missing`, `plan:0`, `plan:<line count + 1>`, `myplan:3` and `other.md:3` are refused through `attest` with a message that contains `P-1.1` and `plan:<line>`, and through `record_result` land in `rejected` with that message; no attestation is stored.
- P-5.3 [AC-5.E3] After each recorded verdict of P-5.1, `gate_status` is not `OPEN` and lists that finding as unresolved; the same run with FIXED on every pinned finding does not list them.
- P-5.4 [AC-5.I1] PARTIAL, NOT-FIXED and FIXED with evidence `plan:3 ...` on an ADOPTED finding that was adopted on a receipt and has no pin are refused for want of a receipt.
- P-5.5 [AC-5.I2] P-5.1's `attest` calls and P-5.2's first refusal give the same results with the plan committed in the repo and with it untracked.
- P-6.1 [AC-6.E1] The rendered prompt for one pinned finding contains `P-1.1`, `No receipt is needed or possible`, `plan:<line>` and `not in the container`, and contains neither `This run has a deployment` nor `run_claim_check`. `spec-ralplan`'s skill text says a fix bound to a pin takes plan line citations and no receipt, and that the plan is never in the container, committed or not.
- P-6.2 [AC-6.E2] With pinned F-001 and unpinned, adopted F-002 in one prompt, the receipt paragraph starts `For F-002: ` and does not contain `F-001`, F-001's section has the pin text, and F-002's section has the replay sentence naming its adoption receipt.
- P-6.3 [AC-6.E3] For each of FIXED, PARTIAL and NOT-FIXED, an output file whose line is the prompt's own example with that stance is applied by `record_result` with no rejection.
- P-6.4 [AC-6.I1] The prompt for a runtime run with only unpinned findings contains today's receipt paragraph unchanged, `This run has a deployment: a CONFIRM, REFUTE or FIXED line counts only when its evidence cites the E- id of an OrbStack receipt (run_claim_check) on the current review target, verbatim. CANNOT-VERIFY needs none.`, and no pin text.
- P-7.1 [AC-7.E1] On an archive with 2 runs and 5 snapshots, the default output parses, has `manifest`, `runs`, `calls`, `observations`, `diagnostics` and `limitations` equal to those `exportExperiment` returns, has no `histories` key, and has `histories_omitted` equal to `{ runs: 2, snapshots: 5, option: "--histories" }`. A marker string that stands only in an older snapshot is not in the output.
- P-7.2 [AC-7.E2] On the same archive the output with `--histories`, before or after the path, is `deepEqual` to `exportExperiment(root)` once `exported_at` is removed from both; `--history` is refused with the usage line and a non-zero exit code.
- P-7.3 [AC-7.E3] On an archive of 28 snapshots of 20 MB each (one file, hard-linked), `export --histories` exits 0 and writes more bytes than `buffer.constants.MAX_STRING_LENGTH`, counted from the pipe and never joined into a string; the output starts with `{` and ends with `}` and a newline, and the snapshot marker is counted 28 times. The default export of the same archive exits 0.
- P-7.4 [AC-7.E4] With the reading end of standard output closed at once, `export` and `export --histories` of the P-7.1 archive end with a non-zero exit code and one line on standard error.
- P-7.5 [AC-7.E4] `writePieces` on a stream whose k-th write fails rejects for every k from 1 to the number of pieces, the k-th write was reached each time, and no write follows it; with no failure it resolves and the written pieces joined equal the document.
- P-7.6 [AC-7.I1] `exportExperiment` on the P-7.1 archive still returns `histories` with 2 arrays holding 5 snapshots, and its keys are `schema_version, exported_at, manifest, runs, calls, observations, histories, diagnostics, limitations`.
- P-8.1 [AC-8.E1] The `spec-ralph` skill and the tracker README each contain `operator_accepted`, `Accepted by the operator`, and a sentence that a check command names a flagged test file by file name when its folder is unclear; neither contains `six buckets`, and no paragraph of either says that an operator-accepted lane is or counts as a review judgment or `reviewer_judgment`.
- P-8.2 [AC-8.E2] The Status cell of `reference-oracle` KI-27 and of `acceptance-contracts` KI-11 and KI-22 contains `fixed by rattle-s5-tracker-fixes`, that of `acceptance-contracts` KI-8 contains `fixed by evidence-ledger`, and the Status cells of `reference-oracle` KI-28 and `acceptance-contracts` KI-12 are `open`.
- P-8.3 [AC-8.E3] The four plugin manifests and the marketplace entry read `0.43.0`, `list_runs` returns `server_version` `1.43.0`, and the plugin README has a `## 0.43.0` section that names tracker 1.43.0 above the `## 0.42.1` one.
- P-8.4 [AC-8.I1] The dependency names of `server/package.json` are exactly `@typesafe-ai/sdk, acorn, ajv, markdown-it, picomatch, sh-syntax, yaml`, those of `test/package.json` are exactly `fast-check`, and the root `dependencies` of each lockfile hold the same names.

## Verification
- `node --test plugins/spec-workflow/review-tracker/test/reference-oracle.test.mjs plugins/spec-workflow/review-tracker/test/reference-oracle-plan.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/contract-status.test.mjs plugins/spec-workflow/review-tracker/test/evidence-status.test.mjs plugins/spec-workflow/review-tracker/test/evidence-review-superseded-attest.test.mjs plugins/spec-workflow/review-tracker/test/evidence-report.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/evidence-build.test.mjs plugins/spec-workflow/review-tracker/test/contract-create.test.mjs plugins/spec-workflow/review-tracker/test/contract-complete.test.mjs plugins/spec-workflow/review-tracker/test/reference-oracle-report.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/contract-lane.test.mjs plugins/spec-workflow/review-tracker/test/verification-obligations-parse.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/aux-task-default-prompt.test.mjs plugins/spec-workflow/review-tracker/test/plan-text-attest.test.mjs plugins/spec-workflow/review-tracker/test/plan-obligation-single-read.test.mjs`
- `node plugins/spec-workflow/review-tracker/test/experiment.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/contract-docs.test.mjs plugins/spec-workflow/review-tracker/test/evidence-docs.test.mjs plugins/spec-workflow/review-tracker/test/evidence-docs-final-brief.test.mjs plugins/spec-workflow/review-tracker/test/monotonic-review-tracker.test.mjs plugins/spec-workflow/review-tracker/test/plan-adherence-flag.test.mjs plugins/spec-workflow/review-tracker/test/reach-f034-replay.test.mjs` after step 8

## Receipts (run once, by hand)
- R-1 After the build closes: export the real `rattle-lessons` archive twice, plain and with `--histories`, into files outside the archive. Both exit 0; the plain file parses and its `histories_omitted` counts match the archive; the full file is over 537 MB.
- R-2 After the build closes: `node --test plugins/spec-workflow/review-tracker/test/release.test.mjs` on the integration branch. It is not under Verification because its P-24.8 starts a shard of `run-all.sh`.
