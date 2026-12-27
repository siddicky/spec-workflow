# Plan: Stage 6 tracker fixes
> Status: APPROVED by user on 2026-12-24

Spec: `.claude/specs/rattle-s6-tracker-fixes.md` (APPROVED by user on 2026-12-24).

## Context

Three independent fixes in the review tracker. Everything below was reproduced on the research base with throwaway scripts, and the rules of steps 1, 2, 4, 5 and 6 were tried in a throwaway copy of the tracker before they were written down.

What happens today:
- **Plan fixes with no pin.** `adjudicate` and `applyAttestation` accept only container receipts for such a finding, and the plan is never in the container. The gate has the same rule a second time: `reviewRuntimeStatus` looks up the receipt behind the adoption and the FIXED verdict, and reports the finding as `blocked` when there is none. Accepting the verdict alone would leave the gate HELD, so step 1 changes both places and step 2 both again for adoption.
- **Oracles that vanish.** `sections` keeps the last of two headings with one name, `parsePlan` takes the first name that starts with "reference oracles", and lines of an HTML block are blanked before the section's reader sees them. A declaration under any other heading is never looked at.
- **Flags across repos.** `contractHolds` skips every task of another repo before it looks at that task's checks, and it matches a check against the flagged path without asking which repo the check runs in.

Design choices:
- A verdict or adoption that rests on a plan line is stored as such (`plan_citation: true` on the attestation, `plan_adoption: true` on the finding), so the gate does not have to guess later from the evidence text.
- A FIXED by citation counts while the lines it cites stand in the gated plan. The tracker compares their text, not their numbers, so an edit elsewhere costs no new verdict. A CRITICAL fixed in the same cycle is the exception and keeps today's stricter rule.
- "The current plan" is what `gatedPlan` returns: the plan file while it hashes to the gated revision. When it does not, today's receipt rules apply unchanged.
- The oracle section keeps its reader and its rules. One new scan over the whole plan reports each line that starts like a declaration and that the section's reader neither read nor reported.
- For flags, a multi-repo command is read as if it ran in the workspace: it starts in its own repo's folder, `$SPEC_RALPH_WS` is the workspace root, and the flagged file is `<repo folder>/<path>`. A path that leaves the repo then resolves by itself. That is how the merge lays the repos out (`bin/wave-merge.mjs:435-452`).

## Spec amendment (applied)
The operator chose this on 2026-12-24 ("Only CRITICAL and MAJOR hold"), before the review.
- AC-2.E3 becomes: "a CRITICAL or MAJOR finding adopted this way holds the gate until a fix lands and another lane judges it FIXED or the operator accepts it; a MINOR or NOTE does not hold it, as with a receipt or a pin today". New row D12 records it.

The operator chose this on 2026-12-24 ("While cited lines stand"), during the review.
- AC-1.E3 gains: "a FIXED by plan citation stops counting when a line it cites is edited or removed in a later gated revision, and another verdict is then needed". New row D13 records it. A change elsewhere in the plan that undoes the fix is not noticed; that ships as a known issue.

## Load-bearing assumptions
- `gatedPlan` returns the plan only while the file hashes to the gated revision (`server/review-tracker.mjs:1356-1364`). P-1.8 edits the file and checks that a citation then settles nothing.
- `reviewRuntimeStatus` is the only place besides `applyAttestation` and `adjudicate` that turns a missing receipt into a held gate. P-1.4 checks the gate's own answer, not only the stored verdict.
- markdown-it's token maps say which source lines are a fence, an HTML block, indented code or a table row. `markdownOf` already relies on them.
- `s.repos[alias].rel` is the repo's folder in the workspace and in the merge tree (`server/impl.mjs:5691`, `:2546-2547`).
- `taskAcCommands` lists every stored check of a task's ACs, each with its leading `SR_REPO=<alias>` in a multi-repo build. P-6.1 uses a build made by `create_impl_run`, not a hand-made state.

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | `origin/main` (fetched after the test suite was replaced; the branch is 0 behind and holds only the spec and plan commits on top) | `991a5090b34217e5e2067a065be65853f8f13a97` |

The code this plan changes (`server/`, `bin/` and `skills/`) is the same at `991a5090` as at `97bf3cae`, where the plan was first reviewed. The test suite is not: `991a5090` replaced it with 21 test files. The old files can be read with `git show 97bf3cae:<path>`.

## Service status
No step's code calls a service: the new tests use a fake Docker, and every command below sets `REVIEW_TRACKER_REX=0`, so no test asks a live Rex terminal session (`server/rex.mjs`, `rexLive`). The build's own checks run on one.

| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| OrbStack (local Docker Compose, the approved environment recipe's `tracker` service) | in service | "Confirm both in service" (2026-12-24) | `docker info` answered 29.8.2 on 2026-12-24; the previous build used it the day before; no open pull request touches it | the build's preflight and the container receipts for every AC, pin and Verification command |
| TypeSafe (outside service that picks effort, and reviews edits to existing tests when a lane iteration is recorded) | in service | "Confirm both in service" (2026-12-24) | key present and live routing saved (`spec-settings.mjs show`, 2026-12-24); chat and meeting notes were not searched | effort routing of every lane; no step edits an existing test file, and no step's code calls it |

When a TypeSafe call and one retry fail, the build records that iteration with `jev: false` and a `jev_skip_reason` naming the failure. The built-in check then reviews the edits, and the build report names the iteration.

## Stakes
- Never acceptable: something shown as passed that wasn't: an oracle declared in one of the forms of AC-4 and AC-5 that is not running and is not reported, a finding that reads FIXED when no lane other than the fix's author judged it on the current plan and the operator did not accept it, or a build that closes `complete` over a missed test-edit flag of the kinds in AC-6.
- Routine scale and workflow: one operator; plan reviews of 2 lanes over up to 3 cycles with 20 to 50 findings; builds of 3 to 12 tasks, a few of them across 2 or 3 repos; no plan uses reference oracles yet.
- Acceptable to ship and fix later: a check or a refusal that is too strict and stops valid work; a review or build already open at the update that meets the new rules; unclear wording.

## Steps

Paths are relative to the repo root. Never run the full tracker suite: not `run-all.sh` or `node --test` without file names, not a directory, not a glob. Run only the test files the step names, by path, with `REVIEW_TRACKER_REX=0` as in the commands below. Each new test file holds at least two top-level `test()` calls: the tracker subtracts one entry for the file from the runner's count, so a file with a single one is judged to have run nothing. New tests are `node:test` files that stand alone, like the 21 that exist: `test/helpers/env.mjs` (`setupTestEnv`) isolates the environment, `test/helpers/realign.mjs` makes repos, workspaces and builds and installs the fake Docker. No test makes a model call, needs a real container or adds a dependency. New test files need no registration. No existing test covers the behaviours these steps keep "as today", so the pins below state them. The removed tests at `97bf3cae` show working setups: `pinned-verdict-citation` and `pinned-attest-prompt` for a plan review with a deployment, `flagged-test-in-check` and `helpers/contract-fixture` for a build with contracts and an open flag. Copy only the lines a new test needs; do not bring the old files back.

"A plan review with a deployment" below means: `state.runtime` is set, `gate_for` is not, `skeleton_stage` is `ralplan` (the default), and `gatedPlan(state)` returns the plan. Steps 1 to 3 share one helper for it, written in step 1.

### Step 1. A plan line settles a fix verdict on a finding with no pin
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/server/gate-model.mjs`, `plugins/spec-workflow/review-tracker/test/plan-citation-verdict.test.mjs`, `plugins/spec-workflow/review-tracker/test/helpers/plan-review.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (migrateState :294, carryFindings :1258-1275, gatedPlan and citesPlanLine :1356-1396, reviewRunEvidence :1410-1428, reviewRuntimeStatus :1490-1527, applyAttestation :2999-3069), `plugins/spec-workflow/review-tracker/server/gate-model.mjs` (buildDefect :332-411), `plugins/spec-workflow/review-tracker/test/helpers/env.mjs` (setupTestEnv), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (makeRepo, installFakeDocker, planText, createNewRulesBuild and drivers, for the wave gate run of P-1.9), `plugins/spec-workflow/review-tracker/test/review-lifecycle.test.mjs` (a review run from create_run to close)

- `applyAttestation`, for FIXED, PARTIAL or NOT-FIXED on an ADOPTED finding of a plan review with a deployment that is bound to no pin of the gated plan (never bound, or its pin is gone):
  - evidence that cites a line of the plan (`citesPlanLine`) is recorded, whatever else it holds, and the stored attestation gets `plan_citation: true`;
  - otherwise evidence that cites a receipt id goes through today's receipt rules unchanged. When they refuse it, the message is today's, followed by ` Or cite the plan as it stands now: write plan:<line> (1 to N) in the evidence.`;
  - otherwise it is refused with `<F-id>: <stance> needs a citation of the plan as it stands now: write plan:<line> (1 to N) in the evidence. No receipt is needed.` This also covers a verdict with no evidence at all, under every `review_contract_version`.
- `assign_task kind=attest` stores the plan file's own sha256 at that moment on the task (`snapshot`), whether or not it is the gated one, in every run with `state.runtime`, an `artifact_path`, no `gate_for` and `skeleton_stage` `ralplan`. `record_result` lists a plan-line verdict in `rejected` when the task's `snapshot` is not the gated hash: `<F-id>: this answer was written about plan revision <12 hex>, and the gated revision is now <12 hex>: assign a new attest task`. Nothing is stored for that finding, and a new task can be assigned in the same cycle. A task from before the update has no `snapshot` and is recorded as today. The hash and the prompt come from one read of the plan.
- The `attest` tool takes the same care, because it is also used to copy a lane's output by hand. A plan-line verdict on a finding with no live pin needs `snapshot`; without it: `<F-id>: say which plan this verdict is about: pass snapshot = the sha256 of the plan file the lane read`. The message does not name the gated hash. A `snapshot` that is not the gated hash is refused as today. When the latest attest task of that lane in this cycle that names the finding has another `snapshot` than the gated hash, the verdict is refused with `record_result`'s message, whether that task is open or recorded. Nothing is stored in any of these cases. The refusals come in this order: missing citation, missing `snapshot`, the task's revision, a stale `snapshot`. A latest task with no `snapshot` (from before the update) is skipped, as in `record_result`.
- The other guards of `applyAttestation` run as before: a fix's author is refused, only ADOPTED findings take fix verdicts, a stale `snapshot` is refused, one verdict per lane and cycle without `force`. Findings bound to a live pin keep their three rules and messages and do not get `plan_citation`.
- `reviewRuntimeStatus`: an ADOPTED finding whose current `fix_attestation` has `plan_citation` is `{status: "plan_citation", evidence_id: null}` when the stance is FIXED, and `blocked` with reason `fix attested <stance>` otherwise. A FIXED whose cited lines are gone is no verdict (next bullet), so a CRITICAL or MAJOR is `pending` with reason `awaiting fix verification`. `plan_citation` is not one of the statuses that hold the gate. When the run is not a plan review with a deployment at that moment (the plan file was edited and not recorded), it is `blocked` with reason `the plan file does not match the gated revision: record it with gate_status`, as a pinned finding is held then today. The plan is read once per call of `reviewRuntimeStatus` (`planMemo`).
- How long a FIXED by citation counts. The attestation stores `plan_lines`: the text of each cited line that is not blank, without trailing spaces, and how often that text stands in the plan. After a citation's colon, numbers and ranges joined by commas are all cited (`plan:64,68`, `plan:64-70`), and those past the end of the plan are left out.
  - The cited lines stand when each stored text is in the gated plan at least as often as when it was cited. A citation of blank lines only stands for the revision it was given on.
  - Whenever a review run is loaded, and again in the same call after `gate_status`, `next_cycle` or `create_run` records a revision, each FIXED with `plan_citation` gets `plan_lines_gone: true` or loses that mark, by comparison with `gatedPlan(state)`. When that is null the marks stay as they are, because `reviewRuntimeStatus` then blocks the finding anyway. The plan is read for this only when the run holds a FIXED with `plan_citation`.
  - `buildDefect` in `server/gate-model.mjs` treats a latest fix verdict that has the mark as no verdict: `fix_attestation` is null, and an older verdict does not take its place. The gate, `status` and `next_action` all read that view, so the finding holds as landed but not judged, and `next_action` asks for a new attest task. No file is read in `gate-model.mjs`.
  - Findings that `carry_from` copies into a restarted review keep `plan_citation` and `plan_lines` and follow the same rule on the new run's plan.
  - A FIXED on a receipt, on a live pin or by `accept_fix` never gets the mark.
  - Today's rule for a CRITICAL fixed in the current cycle stays: any new gated revision asks for its verdict again, whatever changed.
- `test/helpers/plan-review.mjs` is new and shared by the tests of steps 1 to 3: it starts a plan review with a deployment on a fake Docker, adds a finding, adopts one on a receipt or on a pin, and records an attest output. It holds no assertion about the rules under test.

Acceptance condition: the three verdicts are recorded from a plan line and refused without one, and the gate itself lets go of the finding after FIXED, holds it after the other two, and holds it again once a line the FIXED cites is gone.
Falsifying example: accepting the citation in `applyAttestation` only. `attest` succeeds and `unresolved_must_fix` is empty, but `runtime_claims` reports the finding `blocked` and the gate stays HELD.

### Step 2. A plan line adopts a finding about the plan's text
Depends on: step 1
Files: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/test/plan-citation-adoption.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (adjudicate :4194-4305, the coverage mark of ledger_add :4007 and :4026-4031, reviewRuntimeStatus :1490-1527), `plugins/spec-workflow/review-tracker/server/gate-model.mjs` (buildDefect :332-400), `plugins/spec-workflow/review-tracker/test/helpers/plan-review.mjs` (from step 1)

- `adjudicate` ADOPTED in a plan review with a deployment, with no pin and no usable receipt: it is recorded when the evidence cites a line of the plan and every report of the defect carries the coverage mark. That means the finding, every finding merged into it, and each of their `independent_reports` have `coverage: true`. The copies that `link_duplicate` adds (`from_finding`) are skipped: the merged finding itself carries the mark. The finding gets `plan_adoption: true` and keeps `runtime_disposition: null`.
- A valid receipt in the evidence is still used first and stored as today, also when a plan line stands beside it.
- Landing the fix (`force`, `note`, `cycle_fixed`, no `evidence`) on a finding that is ADOPTED with `plan_adoption` and was not reported again needs no new evidence, also when the plan file was just edited. This mirrors how an adoption receipt is kept.
- `plan_adoption` is removed when the finding is re-adjudicated with a receipt, bound to a pin, rejected or marked STALE. `rebaseline` still needs a receipt.
- When nothing qualifies, a finding whose every report has the mark is refused with today's message followed by ` This finding is marked coverage: evidence that cites the plan as it stands now, plan:<line> (1 to N), or a runtime_obligation pin also adopts it.` One without the mark is refused with today's message followed by ` A runtime_obligation pin also adopts it; a plan line does not, because the finding is not marked coverage.`
- `reviewRuntimeStatus`: a MINOR or NOTE finding with `plan_adoption` and no fix verdict is `plan_citation`, as one adopted on a receipt is `verified` today. It stays `plan_citation` after PARTIAL or NOT-FIXED too, so it never holds the gate (spec amendment). A CRITICAL or MAJOR stays `pending` until a verdict, as today.
- The rules for rejecting, for new scope, for rating disagreements and for reachability do not change. The descriptions of `ledger_add coverage` and `adjudicate` say what the mark now does; the `coverage` description says it covers a test, a check or the plan's text.

Acceptance condition: only a finding whose every report is marked can be adopted on a plan line, and it holds the gate like any other must-fix finding.
Falsifying example: looking at the mark of the root finding only. A behaviour report merged into a marked finding would then be adopted without anyone running it.

### Step 3. The attest prompt and `next_action` ask for what is accepted
Depends on: step 2
Files: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/test/plan-citation-prompt.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (renderAuxPrompt :2686-2736, nextActions :4440-4497, the runtime adjudicate step :4644-4656), `plugins/spec-workflow/review-tracker/test/helpers/plan-review.mjs` (from step 1), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (a build whose wave gate is open)

- `renderAuxPrompt`, in a plan review with a deployment: the paragraph that starts "This run has a deployment" is for open findings only. It gets its `For <ids>: ` prefix whenever the task also holds an adopted finding, and is left out when it holds no open one. The section of an adopted finding with no live pin ends with: `No receipt is needed: this fix is judged on the plan. Read the plan as it stands now and cite its lines in every verdict, as plan:<line>. Cite the lines that hold the fix: a FIXED counts only while those lines stand. E.g. "ATTEST <id>: PARTIAL — plan:<line> <what the line says>".` and has no replay sentence. The `<line>` in the example is a real line number: the first line of the plan's `## Steps` heading, or 1 when it has none, so the example can be recorded as it stands.
- `nextActions`, attest steps: a landed fix with no live pin gets no `runtime_evidence` entry in a plan review with a deployment, and `evidence_guidance` gains `Fixes with no pin: <ids>; no receipt is needed, so read the plan as it stands now and cite its lines in every verdict, as plan:<line>. Cite the lines that hold the fix: a FIXED counts only while those lines stand.`
- `nextActions`, adjudicate steps: when the finding could be adopted by step 2's rule, `needs` gains ` This finding is marked coverage: evidence that cites a line of the plan as it stands now, plan:<line>, also adopts it, with no receipt.`
- Prompts and guidance for pinned findings, for open findings, for wave gates, for pull request reviews, and for a plan file that does not match the gated revision stay as they are.

Acceptance condition: every verdict written as the prompt shows is accepted, and no text asks for a receipt that is not needed.
Falsifying example: changing the paragraph but leaving "A FIXED line needs a replay of the adoption command" in the finding's section.

### Step 4. Refuse a second oracle heading
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/oracle-headings.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (sections :499-522, the oracle part of parsePlan :1446-1454), `plugins/spec-workflow/review-tracker/test/plan-parser.test.mjs` (runs the preview and parsePlan), `plugins/spec-workflow/skills/spec-flow/scripts/preview_plan.mjs`

- `parsePlan` counts the top-level level-two headings, written with `##` or underlined, whose text starts with "reference oracles" in any letter case. With two or more there is one problem: `reference oracles: <n> headings start with "Reference oracles" ("<heading line as written, trimmed>", ...): keep one`. The headings are listed in plan order.
- markdown-it's tokens decide what a heading is, so one inside a fence, a comment or another HTML block is not counted. `sections` keeps its return value; the heading lines are carried beside it, the way `REF_DEFS` is.
- One such heading parses as today.

Acceptance condition: any second heading is a problem that quotes every one of them, wherever the declarations stand.
Falsifying example: counting the keys of `sections()`. Two identical headings share one key and stay silent.

### Step 5. Report every oracle declaration that is not read
Depends on: step 4
Files: `plugins/spec-workflow/review-tracker/server/reference-oracle.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/oracle-unread-lines.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/reference-oracle.mjs` (BULLET, STARTS_WITH_AC and parseReferenceOracleSection :6-107), `plugins/spec-workflow/review-tracker/server/impl.mjs` (markdownOf :218-311, sections :499-522, parsePlan :1446-1454), `plugins/spec-workflow/skills/spec-ralplan/SKILL.md` (a valid declaration :92), `plugins/spec-workflow/review-tracker/test/plan-parser.test.mjs` (calls parsePlan with a PATH and a repo)

- For the oracle parser, each plan line carries its source text as written, the text the section's reader sees today, and the text to scan:
  - a line of a fence or of a table row (`tr_open` maps): nothing to scan;
  - a line of an HTML block: the block's source with comments and tags removed across lines, line breaks kept. A comment runs to its `-->` or to the end of the block; `<!-->` and `<!--->` are whole comments;
  - a line of indented code: its source with each whole comment and each whole tag on that line removed. A comment that does not end on the line hides nothing, as today;
  - every other line: the visible line `markdownOf` already makes, with inline comments and tags cut out.
- A scanned line starts like a declaration when, after any mix of spaces, list markers (`-`, `*`, `+`, `1.`, `1)`), a task box (`[ ]`, `[x]`), `>`, `#`, `*`, `_`, `~` and backticks, its text is `AC-<digits>`, then only spaces, `:`, `.`, `)`, dashes, `*`, `_`, `~` or backticks, then `reference step` as whole words, in any letter case.
- Each such line that the section's reader neither turned into an entry nor reported is one problem: `reference oracle declaration that is not read: "<the source line, trimmed>": write it as <DECLARATION_FORM> in the plan's one "## Reference oracles" section, outside HTML`. These follow the section's problems, in plan order.
- The section's reader keeps its rules, and which lines it accepts. Its quoted lines are now the source line, trimmed, so a comment at the end of a line shows. `parseReferenceOracleSection(text)` keeps its signature and its result for its direct callers.
- Prototype result to keep: 142 different plans on the author's machine gave no new problem.

Acceptance condition: a declaration in any form of AC-5 is either running or quoted in a problem, and hidden or quoted text stays quiet.
Falsifying example: scanning only the oracle section. A declaration under a level-three "Reference oracles" heading, in a plan with no such section, still vanishes.

### Step 6. Match a check to a flagged file by the repo it runs in
Depends on: none
Files: `plugins/spec-workflow/review-tracker/bin/check-delta.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/flagged-check-across-repos.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/bin/check-delta.mjs` (commandRunsFile and treeNamesFile :777-1044), `plugins/spec-workflow/review-tracker/server/impl.mjs` (SR_REPO_RE and checkRepo :1122-1127, commandNamesFile :2345-2361, repo accessors :2517-2547, contractHolds :3389-3445), `plugins/spec-workflow/review-tracker/bin/wave-merge.mjs` (where a check runs :435-452), `plugins/spec-workflow/review-tracker/test/build-loop-workspace-e2e.test.mjs` (a two-repo build from routing to close), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (makeWorkspace, createNewRulesBuild and drivers), `plugins/spec-workflow/review-tracker/test/check-delta.test.mjs`

It shares `impl.mjs` with steps 4 and 5; routing keeps them out of one wave. The build with contracts and an open flag is set up inside its own test file.

- `commandRunsFile(cmd, file, workspace)` gets an optional third argument `{folder, repo}`: the workspace-relative folder the command starts in, and the flagged file's repo folder. Without it nothing changes. With it:
  - the flagged file is `<repo>/<file>`, the shell starts in `folder`, and folders are followed inside the workspace: `cd ..` and `../web` are ordinary moves until they leave the workspace root. A path above the root cannot be worked out, so the file's name counts;
  - `$SPEC_RALPH_WS` and `${SPEC_RALPH_WS}`, quoted or not, stand for the workspace root, as a path word, in a `cd` target and in script text.
- When the command starts in a repo other than the flag's:
  - a command whose text has neither `SPEC_RALPH_WS` nor a `..` path part cannot name the file, whatever the rest looks like (`bash -c 'node test/t.test.mjs'` in `api` is not held by a flag in `web`);
  - the command counts when any word has the flagged file's name and the command also holds a path that leaves the repo and cannot be resolved: one with another expansion in it (`"../web/$F"`), or another use of the variable (`${SPEC_RALPH_WS:-..}`);
  - it counts in the same way when a word other than the target of a followed `cd` resolves to a folder that holds the flagged file (`pnpm -C ../web exec vitest run test/t.test.mjs`), because the other words may be relative to that folder.
- `contractHolds`: in a multi-repo build every task's checks are looked at. A check starts in the folder (`rel`) of its `SR_REPO` alias, with that assignment removed, or in the workspace root when it has none. A step's `Files:` entries count only for tasks in the flag's repo, as today. A single-repo build calls the matcher without the third argument.
- `commandNamesFile`'s fallback for a server without `bin/` applies the same first rule for another repo, then matches by name.
- The matcher stays free of file access. Globs, brace lists that split the file's name, directories and package scripts stay unmatched (spec Non-goals).

Acceptance condition: on a build of two real repos, each form of AC-6.E1 to E3 holds the other AC's obligation and refuses `complete`, and the same path in the other repo holds nothing.
Falsifying example: removing the repo test in `contractHolds` and nothing else. The tagged check is held, but so is a check that runs `test/t.test.mjs` in `api`.

### Step 7. Docs, known issues and the release
Depends on: steps 1-6
Files:
- `plugins/spec-workflow/skills/spec-ralplan/SKILL.md`, `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `plugins/spec-workflow/review-tracker/README.md`, `plugins/spec-workflow/README.md`, `docs/development.md`
- `.claude/specs/rattle-s5-tracker-fixes.known-issues.md`, `.claude/specs/reference-oracle.known-issues.md`, `.claude/specs/acceptance-contracts.known-issues.md`
- `.claude-plugin/marketplace.json`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `plugins/spec-workflow/.codex-plugin/plugin.json`, `plugins/spec-workflow/.antigravity-plugin/plugin.json`, `plugins/spec-workflow/plugin.json`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`
- `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-ralplan/SKILL.md` (:22-29, :253, :326-333), `plugins/spec-workflow/skills/spec-ralph/SKILL.md` (:253), `plugins/spec-workflow/review-tracker/README.md` (:38, :79, :107), `plugins/spec-workflow/README.md` (the 0.43.0 section :20), `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (SERVER_VERSION :112), `docs/development.md` (the table of test files), `plugins/spec-workflow/review-tracker/test/schema-and-protocol.test.mjs` (the version agreement test)

- These two sentences stand word for word in the spec-ralplan skill, in "Local deployment evidence" and in step 6 of "Combo and adversary", and in the tracker README beside the pinned-finding bullet (:107):
  - "In a plan review, a fix for a finding with no pin is judged from the plan text too: FIXED, PARTIAL and NOT-FIXED each cite a line of the plan as it stands now (`plan:<line>`) and need no receipt."
  - "A finding recorded with `coverage: true` can be adopted on such a citation; a finding about how code behaves still needs a receipt or a pin."
- The README also says: "A FIXED by citation says that the plan as it stands answers the finding. It does not make the build verify a behaviour; only a pin does." and "It counts while the cited lines stand: when a later plan revision edits or removes one, the finding needs a new verdict; a change elsewhere in the plan is not noticed." It says that wave gates and pull request reviews keep their receipt rules, and names the `plan_citation` status of `runtime_claims`.
- Sentences that state the old rule are replaced, not added to: the README's "Findings without a pin keep their receipt rules", and the skill's **Two-sided adoption checks** opening, which now says that a FIXED verdict that cites a receipt instead of a plan line replays the adoption receipt.
- The passages that tell the orchestrator to take a receipt first are scoped, and keep their headings: the skill's :25 ("cite its `E-` receipt when adjudicating or attesting"), both paragraphs that hold **Receipt first on a runtime run** (:328, and :369, which starts "After record_result") and step 3 of "Combo and adversary" (:330) each gain this sentence, word for word: "In a plan review, a fix verdict on a finding with no pin and the adoption of a finding marked `coverage: true` take a plan line (`plan:<line>`) and no receipt." The `attest` tool description in `server/review-tracker.mjs` gains: "In a plan review, FIXED, PARTIAL and NOT-FIXED on a finding with no pin cite plan:<line>, need no receipt, and need snapshot = the sha256 of the plan the lane read." Two sentences that speak of every FIXED are limited to one that cites a receipt: the same description's "On a runtime run FIXED cites a replay" becomes "On a runtime run a FIXED that cites a receipt cites a replay", and in the README's claim-check step (:235) "a FIXED attestation replays it" becomes "a FIXED attestation that cites a receipt replays it".
- README :79 and the skill's "Reference oracles" part say that a second heading and a declaration outside the section, or hidden by HTML, are plan problems. The flag rule in README :38 and the spec-ralph skill :253 keeps its sentence and gains: "In a multi-repo build the check is followed from the repo it runs in, and a path through `$SPEC_RALPH_WS` or `../` leads to the repo it names."
- Known-issues rows, the Status cell only, all `fixed by rattle-s6-tracker-fixes (0.44.0 / 1.44.0)`: KI-6, KI-7 and KI-8 of `rattle-s5-tracker-fixes`, KI-28 of `reference-oracle`, KI-12 of `acceptance-contracts`.
- Version: plugin `0.44.0` in the four manifests and the marketplace entry (its description's tracker version too), `SERVER_VERSION` `1.44.0`, a `## 0.44.0` section at the top of the plugin README's releases with one bullet per fix. No existing test holds a version number. If main has moved past 0.43.0 at the merge, the number is raised there; that is not a build step.
- `docs/development.md`: the table of test files gains one row for each of the seven new test files.
- No dependency is added to `server/package.json` or its lockfile, and `test/` gets no `package.json`.

Acceptance condition: the texts state the new rules and no longer state the old ones, the five rows name this spec, and every version agrees.
Falsifying example: adding the new sentences while the README still says that findings without a pin keep their receipt rules.

## Critical files
- `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`: written by steps 1, 2, 3 and 7 (the version line), in that order.
- `plugins/spec-workflow/review-tracker/server/gate-model.mjs`: written by step 1 only.
- `plugins/spec-workflow/review-tracker/server/impl.mjs`: written by steps 4, 5 and 6, never two in one wave.
- Not to be changed: `guard-record.mjs`, `guard-maintain.mjs`, the KI-69 model and conformance directories, the environment recipe.

## Reused utilities
- `gatedPlan`, `citesPlanLine`, `planLineCount` and `planObligation` (`server/review-tracker.mjs`).
- `markdownOf` and its markdown-it tokens (`server/impl.mjs`); `DECLARATION_FORM` and the section reader (`server/reference-oracle.mjs`).
- The folder tracking of `treeNamesFile`, `scriptNames` and `lastSegment` (`bin/check-delta.mjs`).

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-citation-verdict.test.mjs` |
| AC-2 | 2 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-citation-adoption.test.mjs` |
| AC-3 | 3 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-citation-prompt.test.mjs` |
| AC-4 | 4 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/oracle-headings.test.mjs` |
| AC-5 | 5 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/oracle-unread-lines.test.mjs` |
| AC-6 | 6 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/flagged-check-across-repos.test.mjs` |
| AC-7 | 7 | [behavioral_test] [new] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs` |

## Pins

In the pins of AC-1 to AC-3 the plan has N lines, every line a pin cites holds text (line 3 of `planText` is blank, so the shared helper fills it), and "unpinned" means adopted on a receipt with no `runtime_obligation`. A plan-line verdict given through `attest` passes `snapshot` = the gated hash, unless the pin says otherwise. In those of AC-4 and AC-5, `<fields>` is the field list of the spec-ralplan skill's example (`reference step 2; files ...; corpus ...; min cases 200; interface ...`). The plan around it has two steps: step 2 lists the two reference files in `Files:` and depends on nothing, step 1 lists `src/price.mjs` and depends on step 2, and AC-4's row names step 1 and the one command `node test/oracle/price.oracle.mjs`, tagged `[behavioral_test]`. Each file first asserts that this plan, with `- AC-4: <fields>` in its section, gives exactly one entry and no problem; only then does a test move or hide the line. `parsePlan` needs the PATH and a repo folder, or every check in the table is refused. Also, "refused" means that `create_impl_run` rejects with a message holding the quoted text and writes no `.spec-ralph/tracker.json`.

- P-1.1 [AC-1.E1] On an unpinned finding whose fix landed, `attest` records FIXED with `plan:3 now names the body`, PARTIAL with `<plan file name>:3 ...` and NOT-FIXED with `<absolute plan path>:3 ...`, each on its own finding, with no deployment started. The stored attestation has that stance, that evidence and `plan_citation: true`.
- P-1.2 [AC-1.E1] The same three verdicts written as `ATTEST` lines are applied by `record_result` with `rejected` empty. When `gate_status` records a new plan revision between `assign_task` and `record_result`, the same output is listed in `rejected` with both revisions named, the findings have no attestation, and the output of a task assigned afterwards is applied. The commands `assign_task` returns hold no `SPEC_LANE_META=`, which shows that the test reached no live Rex session. The same rejection comes when the task was assigned while the plan file held an unrecorded edit and `gate_status` then records another text.
- P-1.3 [AC-1.E2] For each of the three stances, no evidence, `the body is there`, `plan:0`, `plan:<N+1>` and `other.md:3` are refused through `attest` and listed in `rejected` by `record_result`. The message contains `write plan:<line> (1 to N) in the evidence`, and the finding has no attestation afterwards. A receipt id the run does not hold, with no plan line, is refused with a message that names the receipt's fault and contains the same words. The cases with no evidence run under `review_contract_version` 0 and 1.
- P-1.4 [AC-1.E3] In a run whose lanes have returned and whose only finding is one unpinned MAJOR with a landed fix, `gate_status` is HELD before a verdict and after PARTIAL and NOT-FIXED by plan line, with the finding in `unresolved_must_fix`. After FIXED by plan line, `unresolved_must_fix` is empty, no reason names the finding, and its `runtime_claims` entry has status `plan_citation`.
- P-1.5 [AC-1.E4] A finding adopted on pin P-1.1, after `next_cycle` to a plan without that pin, takes FIXED, PARTIAL and NOT-FIXED by plan line, and refuses each without one.
- P-1.6 [AC-1.E5] FIXED that cites a contradicted replay of the adoption command, with no plan line, is recorded without `plan_citation`, and its `runtime_claims` entry is `verified` with that receipt's id. PARTIAL that cites a verified receipt is recorded too.
- P-1.7 [AC-1.I1] A lane that authored the landed proposal is refused FIXED with evidence `plan:3 ...`, with the message about the lane that authored the fix; another lane's identical verdict is recorded.
- P-1.8 [AC-1.I4] With the plan file edited and not recorded by `gate_status`, `plan:3 ...` is refused for all three stances with the receipt message, and a FIXED recorded by plan line before the edit is `blocked` in `runtime_claims`. Once `gate_status` records the new revision it is `plan_citation` again when the edit left the cited line as it was.
- P-1.9 [AC-1.I2] On a wave gate run of a build, and on a run with `skeleton_stage: "pr"` that has an `artifact_path`, FIXED, PARTIAL and NOT-FIXED with `plan:3 ...` on an adopted finding are refused and leave no attestation. The message contains `OrbStack evidence`, except for FIXED on the wave gate, which keeps the gate's own message (`FIXED on a gate run cites either`).
- P-1.10 [AC-1.I3] On a finding bound to a live pin, FIXED with evidence `P-1.1 names the response` is recorded. PARTIAL and NOT-FIXED with no plan line are each refused with today's message naming the pin, and each is recorded with `plan:3 ...`. All of it holds through `attest` and through `record_result`, and no stored attestation has `plan_citation`.
- P-1.11 [AC-1.E3, AC-1.I4] An unpinned MAJOR is judged FIXED with `plan:<L>` and the gate lets go of it. `gate_status` then records a revision in which line L's text is changed: the finding is in `unresolved_must_fix`, and `next_action` offers an `assign_task` `attest` step that names it. The same holds after a revision that deletes line L, after one recorded by `next_cycle` (there the step is offered once the new cycle's lanes have returned), and, for `plan:<L>,<M>` and `plan:<L>-<M>`, after one that changes only line M. A new FIXED by plan line on that revision releases the finding. After a revision that inserts lines above L and changes other lines, the finding stays out of `unresolved_must_fix` and its `runtime_claims` entry is `plan_citation`. When line L's text stood twice in the plan and one of the two is deleted, the finding is held. A CRITICAL fixed in the same cycle is asked for again after an edit that leaves line L alone, as today.
- P-1.13 [AC-1.E1, AC-1.I4] Through `attest`, for each of the three stances: a plan-line verdict with no `snapshot` is refused with a message that contains `pass snapshot` and does not contain the gated hash. After an attest task assigned on revision A and `gate_status` for B, the lane's verdict is refused with both revisions named, with `snapshot` = B while the task is open and again after `record_result` rejected its output, and with `snapshot` = A. Each time the finding has no attestation. After a new task is assigned on B, the verdict with `snapshot` = B is recorded.
- P-1.12 [AC-1.E3, AC-1.I4] A run with an unpinned MAJOR judged FIXED by `plan:<L>` is closed. A run created with `carry_from` on the unchanged plan does not list the finding in `unresolved_must_fix`; one created on a plan whose line L was changed does, and `next_action`, once the lanes of its first cycle have returned, offers an `attest` step for it. A FIXED on a receipt and a fix accepted with `accept_fix` stand over the same edit.
- P-2.1 [AC-2.E1] `adjudicate` ADOPTED on an open MAJOR recorded with `coverage: true`, evidence `plan:3 names no body`, no deployment started, is recorded with `runtime_disposition: null`, on a run with `reachability_rules: true`. Landing the fix afterwards with `force`, `note` and `cycle_fixed` and no evidence succeeds, also after the plan file was edited.
- P-2.2 [AC-2.E2] The same call with evidence `the body is missing`, `plan:0`, `plan:<N+1>` or none is refused, leaves the finding unadjudicated, and the message names `run_claim_check`, `plan:<line>` and `runtime_obligation`.
- P-2.3 [AC-2.E3] A MAJOR adopted by plan line holds the gate before its fix lands, after it lands, and after PARTIAL. FIXED by plan line from a lane that did not author the fix releases it, and so does `accept_fix` in a second run. A MINOR and a NOTE adopted by plan line never hold the gate: not before a fix, not after it lands, and not after PARTIAL or NOT-FIXED by plan line.
- P-2.4 [AC-2.I1] A finding without the mark is refused on `plan:3 ...` alone, and the message says that a plan line does not adopt it. So is a marked finding that an unmarked finding was merged into, and one with an unmarked independent report. A marked finding with a marked finding from another lane merged into it by `link_duplicate` is adopted on `plan:3 ...`. A verified receipt adopts the unmarked finding, and so does a pin.
- P-2.5 [AC-2.I2] ADJUDICATED-INVALID and STALE on a marked finding with evidence `plan:3 ...` are refused with `needs contradicted OrbStack evidence`; ADJUDICATED-INVALID with `user_decision` is recorded.
- P-2.6 [AC-2.I3] On a wave gate run and on a `pr` stage run with an `artifact_path`, ADOPTED on a marked finding with evidence `plan:3 ...` is refused with `needs verified OrbStack evidence`.
- P-3.1 [AC-3.E1] The default attest prompt for one unpinned adopted finding contains `cite its lines in every verdict, as plan:<line>` and `Cite the lines that hold the fix: a FIXED counts only while those lines stand`, and none of `run_claim_check`, `E- id` and `This run has a deployment`. It is the same for a finding whose pin is gone.
- P-3.2 [AC-3.E2] The example line of that prompt, taken from the prompt text, is recorded by `record_result` as it stands, and with FIXED and with NOT-FIXED in place of PARTIAL.
- P-3.3 [AC-3.E3] The `next_action` attest step for a landed fix with no pin has an empty `runtime_evidence`, and an `evidence_guidance` that names the finding, contains `plan:<line>` and `Cite the lines that hold the fix: a FIXED counts only while those lines stand`, and does not contain `use a current receipt`.
- P-3.4 [AC-3.E4] The `next_action` adjudicate step for an open finding with the mark has a `needs` that ends with the whole sentence ` This finding is marked coverage: evidence that cites a line of the plan as it stands now, plan:<line>, also adopts it, with no receipt.` In the step for one without the mark, `needs` is today's text exactly.
- P-3.5 [AC-3.I1] In a prompt with one open and one unpinned adopted finding, exactly one paragraph contains `This run has a deployment`. It is `For <the open id>: ` followed by today's whole sentence, which says that a CONFIRM, REFUTE or FIXED line counts only when its evidence cites the E- id of an OrbStack receipt; it does not name the adopted finding. The open finding's section asks for CONFIRM, REFUTE or CANNOT-VERIFY. The section of a finding bound to a live pin still contains `bound to pin <id> of the plan. No receipt is needed or possible`, and does not contain `Cite the lines that hold the fix`.
- P-3.6 [AC-3.I2] The default attest prompt of a wave gate run for an adopted finding still contains `This run has a deployment` and the replay sentence with its adoption receipt's id, and no `plan:<line>`.
- P-4.1 [AC-4.E1] The preview's `problems` has exactly one entry that starts `reference oracles: 2 headings`, and it quotes both heading lines as written, for: two `## Reference oracles` headings with the declaration under the first, the same with it under the second, `## Reference oracles` with `## Reference oracles (pricing)`, `## reference ORACLES` with `## Reference oracles`, and one written with `##` with one underlined with `---`. Three headings give one entry that quotes three.
- P-4.2 [AC-4.E2] `create_impl_run` refuses each plan of P-4.1.
- P-4.3 [AC-4.I1] A plan with one `## Reference oracles` heading and a valid declaration gives the entry it gives today and no problem that starts `reference oracle`. So does the same plan with a `### Reference oracles` note without a declaration elsewhere.
- P-4.4 [AC-4.I2] A second heading inside a fence, inside a one-line comment and inside a comment of several lines gives no problem.
- P-5.1 [AC-5.E1] In the section, `- <!-- TODO -->AC-4: <fields>` and `- <!-- TODO --> AC-4: <fields>` each give exactly one oracle problem, which contains the whole source line, comment included, and `reference_oracles` is `[]`.
- P-5.2 [AC-5.E2] A valid declaration line gives one problem that quotes it, and no entry, when it stands directly under `<br>`, under `<details>`, after `<!-- x -->` on its own line's start, after the `-->` that ends a comment begun on the line before, and after `<div>` on its own line's start.
- P-5.3 [AC-5.E3] A valid declaration gives one problem that quotes it under each of: `### Reference oracles`, `# Reference oracles`, an underlined "Reference oracles", `## 5. Reference oracles`, `## **Reference oracles**`, `## Reference oracle`, `- ## Reference oracles` and `> ## Reference oracles`, each in a plan with no other oracle heading; and under `## Notes` in a plan whose oracle section holds another valid declaration, which is still an entry.
- P-5.4 [AC-5.E3] Under `## Notes`, each of `**AC-4**: <fields>`, `` `AC-4`: <fields> ``, `1. AC-4 <fields>`, `- [ ] AC-4: <fields>`, `> AC-4 - <fields>` and a declaration indented by four spaces is one problem that quotes it. So are `- <!-- TODO --> AC-4: <fields>` indented by four spaces under `## Notes`, and `<span>AC-4: <fields></span>` indented by four spaces in the oracle section.
- P-5.5 [AC-5.E4] `create_impl_run` refuses one plan of each of P-5.1, P-5.2, P-5.3 and P-5.4.
- P-5.6 [AC-5.E5] In the section, `- **AC-4**: <fields> <!-- check me -->` and `- AC-4: reference step 2 <!-- check me -->` give problems that quote the line with `<!-- check me -->`.
- P-5.7 [AC-5.I1] A declaration inside `<!-- ... -->` on one line, inside a comment of several lines with and without blank lines in it, inside a comment within a `<details>` block, and inside backtick and tilde fences gives no problem, in the section and under `## Notes`. So does `| AC-4 | <fields> |` in a table under `## Notes`.
- P-5.8 [AC-5.I2] `- AC-4: <fields>` and `- AC-4: <fields> <!-- note -->` in the section give the same entry, with no oracle problem.
- P-5.9 [AC-5.I3] No oracle problem comes from a pin `- P-4.1 [AC-4.E1] AC-4: <fields>`, a step line `2. Write AC-4: <fields>`, prose `See AC-4: <fields>`, or `AC-4 uses reference step 2`, all under `## Notes`. In the oracle section `See AC-4: <fields>` gives none either; a line there that starts with an AC id is still refused, as today.
- P-6.1 [AC-6.E1] In a build of repos `api` and `web` made by `create_impl_run`, T-1 in `web` weakens `test/t.test.mjs` and its flag J-1 is open. AC-2, delivered by T-2 in `api`, is checked by `[web] node test/t.test.mjs`. `impl_status` shows AC-2.E1 `blocked` with a reason that starts `pending_review: J-1 test/t.test.mjs`.
- P-6.2 [AC-6.E2] The same holds when AC-2's check runs in `api` and is each of `node $SPEC_RALPH_WS/web/test/t.test.mjs`, `node "${SPEC_RALPH_WS}/web/test/t.test.mjs"` and `cd "$SPEC_RALPH_WS/web" && node test/t.test.mjs`.
- P-6.3 [AC-6.E3] The same holds for `node ../web/test/t.test.mjs` and `cd ../web && node test/t.test.mjs`.
- P-6.4 [AC-6.E4] With J-1 answered PROBLEM, T-1 accepted by the operator, T-2 attested FIXED and the merge's checks passed, `close_impl_run` `complete` is refused with a message that starts its list with `contract obligations outstanding:` and holds `AC-2.E1 (blocked)` in any position (AC-1.E1 is blocked too and comes first), for every form in P-6.1, P-6.2 and P-6.3, each driven from the same table as those pins. T-2 depends on T-1, so T-1 merges in an earlier wave: that merge makes the folder `$SPEC_RALPH_WS` leads to, and T-2's own check needs it in its lane. For the two forms of P-6.3 the test puts the `web` checkout where `../web` leads from T-2's lane checkout, because the check runs there before the merge.
- P-6.5 [AC-6.E5] With the flag in `web`, AC-2 checked in `api` by `node test/t.test.mjs`, `bash -c 'node test/t.test.mjs'`, `node "$SPEC_RALPH_WS/api/test/t.test.mjs"` and `grep -q x "$SPEC_RALPH_WS/web/routes.txt" && node test/t.test.mjs` is not `blocked`. With the flag in `api`, a check of the `api` task tagged `[web]` that runs `node test/t.test.mjs` is not `blocked`.
- P-6.6 [AC-6.E2, AC-6.E3] `commandRunsFile(cmd, "test/t.test.mjs", {folder: "api", repo: "web"})` is true for: `(cd ../web && node test/t.test.mjs)`, `bash -c 'cd "$SPEC_RALPH_WS/web" && node test/t.test.mjs'`, `W=$SPEC_RALPH_WS/web; node "$W/test/t.test.mjs"`, `F=test/t.test.mjs; node "../web/$F"`, `cd $SPEC_RALPH_WS && cd web && node test/t.test.mjs`, `node "$SPEC_RALPH_WS/$R/test/t.test.mjs"`, `node "${SPEC_RALPH_WS:-..}/web/test/t.test.mjs"`, `node ../../elsewhere/test/t.test.mjs`, `true || cd ../web; node test/t.test.mjs` and `pnpm -C ../web exec vitest run test/t.test.mjs`. It is false for `node ../web/other/t.test.mjs` and `cd ../web && node a.mjs && cd ../api && node test/t.test.mjs`.
- P-6.9 [AC-6.E2, AC-6.E5] In a workspace whose marker maps the alias `web` to the folder `clients/site`, a flag in `web` holds AC-2 checked in `api` by `node "$SPEC_RALPH_WS/clients/site/test/t.test.mjs"`, and does not hold it when the check is `node "$SPEC_RALPH_WS/api/test/t.test.mjs"`.
- P-6.7 [AC-6.I1] In the build of P-6.1, the obligations of T-1's own AC-1 are `blocked` by J-1, and those of a second `web` task that lists `test/t.test.mjs` in `Files:` too. An `api` task that lists a file with the same path in its own `Files:` is not held by it.
- P-6.8 [AC-6.I2] The existing `check-delta`, `build-loop-e2e` and `build-loop-workspace-e2e` test files pass unchanged, each as its own Verification command. In a single-repo build, AC-2 checked by `cd ../x && node t.test.mjs` is held and by `node ../x/t.test.mjs` is not, as before this change; and `commandRunsFile(cmd, "test/t.test.mjs")` without the third argument keeps today's results. True: `node test/t.test.mjs`, `node "test/t.test.mjs"`, `cd test && node t.test.mjs`, `(cd pkg && node t.test.mjs)`, `bash -c 'node test/t.test.mjs'`, `F=test/t.test.mjs; node "$F"`, `cd $X && node t.test.mjs`, `cd ../x && node t.test.mjs`, `node --test test/t.test.mjs --test-name-pattern=a`, `npm test -- test/t.test.mjs` and `echo test/t.test.mjs`. False: `node ../x/t.test.mjs`, `node other/t.test.mjs`, `cd other && node t.test.mjs`, `node test/other.test.mjs`, `node test/xt.test.mjs` and `exit 0; node test/t.test.mjs`.
- P-7.1 [AC-7.E1] The two sentences of step 7 stand word for word, outside comments and fences, in the spec-ralplan skill's "Local deployment evidence" section and its "Combo and adversary" step 6, and in the tracker README. The README also holds the sentence that only a pin makes the build verify and the one that starts "It counts while the cited lines stand", and no longer holds "Findings without a pin keep their receipt rules". The skill has exactly two paragraphs that contain `**Receipt first on a runtime run.**`, and each of them, the paragraph that starts `Open findings as hypotheses` and step 3 of "Combo and adversary" contain step 7's sentence that starts "In a plan review, a fix verdict on a finding with no pin". The skill's one paragraph that starts `**Two-sided adoption checks.**` says that a FIXED verdict replays the adoption receipt when it cites a receipt instead of a plan line, and no longer holds "For a finding adopted on a receipt, not for one bound to a plan pin". The `attest` tool description contains its sentence and "a FIXED that cites a receipt cites a replay", and the README contains "a FIXED attestation that cites a receipt replays it"; the two old wordings are gone from both.
- P-7.2 [AC-7.E2] The Status cell of each of the five rows is `fixed by rattle-s6-tracker-fixes (0.44.0 / 1.44.0)`, and no other row of the three files names this spec as its fix.
- P-7.3 [AC-7.E3] The four manifests and the marketplace entry read `0.44.0`, `list_runs` returns `1.44.0`, and `## 0.44.0` stands above `## 0.43.0` in the plugin README.
- P-7.4 [AC-7.I1] `server/package.json` depends on exactly `@typesafe-ai/sdk`, `acorn`, `ajv`, `markdown-it`, `picomatch`, `sh-syntax` and `yaml`, the root entry of its lockfile lists the same, and `test/` holds no `package.json`.

## Verification
One file per command: the tracker reads one file's summary and subtracts an entry for every file, so a command with several files can be judged to have run nothing. The last two files hold a single test each and run without the test runner, where nothing is subtracted. The `[regression_check]` tag makes the tracker refuse a run that shows no test, which it would otherwise accept from those two.

- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/review-lifecycle.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/schema-and-protocol.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/plan-parser.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/reference-oracle-and-evidence.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/build-creation.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node --test plugins/spec-workflow/review-tracker/test/check-delta.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs`
- [regression_check] `REVIEW_TRACKER_REX=0 node plugins/spec-workflow/review-tracker/test/build-loop-workspace-e2e.test.mjs`

## Review record

### Second review: the plan adapted to the new test suite
- **Approval:** gate OPEN, approved by the operator on 2026-12-24. Gated revision `0454107f0b26bd1fdde30a503de9640314d01bb59664046d5ad2c92b85180282`; after it only this record and the status line changed.
- **Why:** `main` replaced the whole test suite after the first approval. The test files, helpers, `Builds on:` lines, Verification commands and several pins were rewritten for it. The rules in steps 1 to 6 did not change.
- **Run:** `r-607066a3-9836-4063-b947-975a775a107f`; mode `adversary`, gate rule consensus, confirmation scope `diff`, cycle cap 2, both used (the first on the whole plan), strategy `review`; `carry_from` `r-3c00054a-6651-4ca7-80a3-3148ba4b392c`. 6 paid calls of about 8.
- **Lanes (2, under the usual 3):** `codex` verify (gpt-6.3-astra, high, lens AC trace + check strength); `claude-blind` discover (claude-fable-5-2, high; same vendor as the plan's author). No failover. `coverage_not_independent`: none.
- **Verdicts:** codex FIX-FIRST, FIX-FIRST; claude-blind FIX-FIRST, SHIP. New must-fix findings: 3, 1. All 4 are fixed: F-032, F-033 and F-037 judged FIXED by codex, F-040 by claude-blind.
- **Not blind-reviewed:** F-040, the `[regression_check]` tag on every Verification command. The cap left no cycle for it; claude-blind judged it FIXED and ran the judge on it.
- **Edits no lane has reviewed:** F-042 (the replay wording in step 7 and P-7.1) and F-043 (cited lines hold text), made after the last reviews.
- **Fixed, never attested (MINOR or NOTE):** F-034 to F-036, F-038, F-039, F-042, F-043. Codex judged the first five GENUINE in its cycle 2 review.
- **Moot:** F-010 and F-015 were about tests that `main` removed; both are tied to P-7.3.
- **Edit after approval, approved by the operator on 2026-12-24:** the commit in "Research bases" is written in full, as the build requires. Nothing else changed.
- **Late findings:** none. **Escalated rejections:** none.
- **Process note:** codex could not call `submit_review` and handed in through the fallback line.
- **Syntheses:** `review-run/r-607066a3-9836-4063-b947-975a775a107f/review-synthesis-c1.md`, `-c2.md` (not in git).
- **Known issues:** 7, in `.claude/specs/rattle-s6-tracker-fixes.known-issues.md`.

### First review: before the test suite was replaced
- **Approval:** gate OPEN, approved by the operator on 2026-12-24. Gated revision `62f75d5231f7c308966763388e1a5172ebf817e93b696667d3e35b57be37815c`; after it only this record, the status line and the wording of "Spec amendment" (now applied) changed.
- **Run:** `r-3c00054a-6651-4ca7-80a3-3148ba4b392c`; mode `adversary`, gate rule consensus, confirmation scope `diff`, cycle cap 3, all 3 used, strategy `review` in each; no `carry_from`. 8 paid calls of about 18.
- **Lanes (2, under the usual 3):** `codex` verify (gpt-6.3-astra, high, lens AC trace + check strength); `claude-blind` discover (claude-fable-5-2, high; same vendor as the plan's author). No failover. `coverage_not_independent`: none.
- **Verdicts:** codex FIX-FIRST, FIX-FIRST, SHIP; claude-blind SHIP in all three. New must-fix findings: 5, 1, 0. All 6 (F-001 to F-005, F-014) are fixed. Codex judged each FIXED; it had reported all six itself and wrote none of the fixes.
- **Rating disagreement:** F-014, codex MAJOR and claude-blind NOTE. Kept MAJOR, because the damage is in the Stakes.
- **Fixed, never attested (MINOR or NOTE):** F-006 to F-012, F-015 to F-023. Codex judged them GENUINE in its cycle 3 review.
- **Edits no lane has seen:** the fixes of F-024, F-026, F-027, F-028, F-030 and F-031 in step 1 and pins P-1.3, P-1.9 and P-6.4, made after the last reviews.
- **Late findings:** none. **Escalated rejections:** none.
- **Process note:** codex could not call `submit_review` (its approval policy blocked it) and handed in through the fallback line.
- **Syntheses:** `review-run/r-3c00054a-6651-4ca7-80a3-3148ba4b392c/review-synthesis-c1.md`, `-c2.md`, `-c3.md` (not in git).
- **Known issues:** 6, in `.claude/specs/rattle-s6-tracker-fixes.known-issues.md`.
