# Plan: Lessons from code review of shipped builds
> Status: APPROVED by user on 2026-12-31

Spec: `.claude/specs/review-lessons.md`. In prose, `server/`, `bin/` and `test/` stand for the folders under `plugins/spec-workflow/review-tracker/`. Every `Files:`, `Builds on:` and check line has the full path.

## Context
Nine gaps, closed in the workflow's own skills, tracker and docs. Three parts are deterministic code (a failure-table check, a decision tool with record copies, a migration-number script), one part is prompt text that only new runs get, the rest is skill text.

**The model guards.** Four guards cite code that this build edits: `KI-2`, `KI-14` and `KI-20` of `monotonic-gate-convergence`, and `KI-2` of `build-close-fixes`. Their stored replays and mutation results hold a digest of each covered file, so any edit of `server/impl.mjs` or `server/review-tracker.mjs` makes them out of date, whatever the line numbers. That is normal for this repo: every build that edits these files refreshes them once at its end. Receipt R-2 does it on the final code, after the version numbers are picked. Until then `connected-guards-current.test.mjs` and `mutation-connected.test.mjs` are red, and no lane repairs them. A lane does not change the code inside the ranges that the guards' `Coverage.json` files list, because a changed range needs the operator's approval. New logic lives in new modules, and `gate-model.mjs` is not touched.

**Old runs.** New prompt text and new report sections depend on fields that only new runs have, or are computed at close. The saved state format stays 1.

**Data sizes.** A tracker file is at most about 3 MB; it is copied once at creation, once per merged wave, at close and per decision, never at every save. `list_runs` makes one existence check per build in the index (hundreds). The migration script makes one `git ls-tree` per compared branch (about 10) over up to a few thousand names.

**Assumptions that would change the design if false.** (1) `H.loadRun` finds a run through the index, and a run archived by a later build keeps its old `tracker_file`: read at `server/review-tracker.mjs:404-430` and `server/impl.mjs:6527-6532`. Step 2 pins it. (2) `create_impl_run` creates inside the index lock (`server/impl.mjs:6516`), so the creation copy runs after the lock is released. Step 1 pins that creation still answers.

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | `origin/main` (0 behind, 2 spec commits ahead) | `15bba844d12f86123693e3bda73d348f5589e446` |

## Service status
The tests use temporary git repos and the fake `docker` of `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs`, and need no service.

| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| The git remote of the repo a build changes (here GitHub) | in service | "Confirm both in service", 2026-12-31 | `git fetch` and `gh pr list` answered on 2026-12-31 | step 5 with `--fetch`, R-1. When it does not answer, the script exits 2 and the build is not PR-ready |
| mod-doctor, a local checker for plugins | in service | "Confirm both in service", 2026-12-31 | it ran on 2026-12-31 | R-4. When it cannot run, the receipt waits |
| The pinned TLA+ model checker, run locally with Java | in service | "Both in service", 2026-12-31 | Java 27 answers; the latest guard refresh of this repo used it (`8190fc0e`) | R-2. When it cannot run, the receipt waits and the build is not PR-ready |
| The paid Codex command line, for the review of a guard's mutation results | in service | "Both in service", 2026-12-31 | it answered on 2026-12-31 | R-2. When it cannot run, the receipt waits and the build is not PR-ready. Each paid call still needs its own Go |

## Stakes
- Moves money or ownership: no
- Owner of money, compliance and trust and safety: the operator
- Never acceptable: company-specific text in this public repo (names of employers, products, repos, people, hosts, tickets or pull requests); an existing build record lost or made unreadable; an open build that can no longer be resumed; a build shown as fit for a pull request when it did not converge.
- Routine scale and workflow: one operator, a few builds a day, one to three at a time. Build records of up to about 3 MB. Plans of 1 to 20 steps. Repos with up to a few thousand migrations and about 10 long-lived branches.
- Acceptable to ship and fix later: unclear wording in a skill or report; a table format the check reads too strictly; a missing copy after a full disk; a migration naming scheme the script does not know, as long as it says so.

## Version numbers
The branch uses plugin 0.53.0 and review-tracker 1.52.0 as working numbers. The final numbers are picked at merge time (receipt R-1). Two other builds of this repo may take the same numbers: the second build of `test-lifecycle`, and a build driven by another model whose branch is not pushed yet. This build follows every one of them that is on `origin/main` when it merges: the plugin takes the next minor version after main's, the tracker the next minor version after main's tracker. If neither has merged, the working numbers stand and the other build moves up. Step 8 keeps every place that holds a number in one step, so a change at merge time is one mechanical edit checked by one test.

## Steps

1. **Plugin version and record copies.**
   Depends on: none
   Files: `plugins/spec-workflow/review-tracker/server/run-records.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/test/run-records.test.mjs`
   Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (runFields, create_impl_run, record_wave_merge, close_impl_run), `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (create_run, list_runs, STATE_DIR), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs`
   - New module `run-records.mjs`: `pluginVersion(file)` reads the version of `.claude-plugin/plugin.json` and returns null when the file is missing, is not JSON or has no version string. The server reads it once when it starts, because a running server keeps its old code after an update. `keepRecord({stateDir, run, report})` copies the run's tracker file, and its report when that report names the run id, to `<stateDir>/records/<run_id>/tracker.json` and `report.md`. It writes a temporary file and renames it, makes the folder mode 0700 and the files 0600, and returns the error text instead of throwing.
   - `plugin_version` is stored beside `server_version` in `runFields`, in the single-repo record and in `create_run`.
   - The copy is refreshed after creation (after the index lock is released, and not for a resumed run), after each recorded wave merge, and at close after the report and tracker file are written. When a copy fails, the run gets one event with the reason and the call answers as usual.
   - `list_runs` adds `record_path` to a build whose copy exists. A build that was closed before it had a lane is hidden there, as today, and is listed with `include_hidden: true`; its copy exists too.

   Failure invariant: a failed copy leaves the run's own tracker file, report and index entry as the call wrote them, and leaves an earlier copy readable.
   Failure sweep: `node --test plugins/spec-workflow/review-tracker/test/run-records.test.mjs` makes the records folder unwritable at creation, at the merge and at close, shows one event for each, and has a successful control.
   Acceptance condition: a new build and a new review run carry the plugin version, and a build's record can be read after its repo folder is deleted.
   Falsifying example: a build closed as aborted, its repo folder deleted, and no readable record.

2. **What did not converge, and the decision about a pull request.**
   Depends on: step 1
   Files: `plugins/spec-workflow/review-tracker/server/ship-record.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/test/ship-record.test.mjs`
   Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (writeReport, close_impl_run, contractStatuses, knownIssuePresent), `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (SERVER_CAPABILITIES), `plugins/spec-workflow/review-tracker/server/run-records.mjs` (keepRecord), `plugins/spec-workflow/skills/spec-guard/scripts/guard-report.mjs` (replaces one section of the same report)
   - New module `ship-record.mjs` with pure functions:
     - `notConverged({tasks, waves, obligations, gate})` returns items `{kind, id, text}`: each task that is not done or skipped, with its status; each check, conflict or error that kept the latest merge from passing, and each check that merge deferred; the unresolved findings of the latest gate; when the wave has no recorded verdict, the item `wave <n> has no gate verdict` and beside it the open CRITICAL and MAJOR findings of the linked gate run, read before the close ends that run; each contract clause that is neither satisfied nor accepted by the operator. A build with no merge has the item `no wave was merged`.
     - `ownerQuestions(text, holds)` returns the rows of a known-issues file that carry an owner mark, `[owner: money]`, `[owner: compliance]` or `[owner: trust-safety]`, and whose Status starts with neither `fixed` nor `dropped`. A mark with another topic counts too. A missing file gives none. `holds` is the run's `plan_hold_known_issues` (empty by default); the close and the decision tool both pass it. An issue in it whose id stands in no row's `From` cell counts as an open owner question under that id, because nobody has said yet what it is about.
     - `pullRequestSection(run, questions)` renders `## Pull request`, and `replaceSection(report, title, lines)` replaces that one section or appends it when the report has none, leaving every other byte.
   - A field `ship_decision: true` on every new build. A build made by an earlier version keeps its rules when it is resumed and closed: without the field its report and close result are as before, and `record_ship_decision` refuses it with that reason.
   - The report gets `## Pull request` before `## Waves`. For `wave_cap` and `aborted` it says `Decision: none recorded. This build did not converge: no pull request without the operator's decision.` For `complete` with open owner questions it says that the owner has to answer first, and names them. For `complete` without them it says that no decision is needed.
   - For `wave_cap` and `aborted` the report gets `## Did not converge` right after it, one line per item.
   - `close_impl_run` returns `not_converged` (absent for `complete`), `owner_questions` (ids without an answer) and `pull_request: {decision_needed, why}`; when the build did not converge, `why` is `no decision recorded: this build did not converge, so a pull request needs the operator's decision`.
   - New tool `record_ship_decision {run_id, decision: "open_pull_request" | "no_pull_request", by, reason, answers?: [{known_issue_id, ships, by, words}]}`. It refuses an open run, a blank `by`, `reason` or answer text, an answer for an id that is not in the known-issues file, and, for `open_pull_request`, a hold-policy issue that is still not in the file; and it refuses `open_pull_request` while any marked issue has no answer or its latest answer has `ships: false`; the refusal names every such id. It appends to `run.ship_decisions`, so earlier decisions stay and the latest counts. Answers are kept from earlier calls. It never opens, pushes or merges anything.
   - **A run whose tracker file was archived by a later build.** The tool saves to the file that the index names, not to the stored `tracker_file`, which by then belongs to the later build. It rewrites the repo's `report.md` only when that report names this run id. The copy in the state folder always gets the decision. When that copy fails, the decision stays stored, the call answers as usual and the run gets one event with the reason.
   - `SERVER_CAPABILITIES` gains `"ship_decision"`.

   Acceptance condition: a build that did not converge says so in its report and close result, and a decision with its answers is stored and shown.
   Falsifying example: `open_pull_request` accepted while `KI-2` with `[owner: money]` has no answer.

3. **The failure-table check.**
   Depends on: none
   Files: `plugins/spec-workflow/review-tracker/server/failure-tables.mjs`, `plugins/spec-workflow/review-tracker/bin/contract-check.mjs`, `plugins/spec-workflow/skills/spec-ralplan/SKILL.md`, `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `plugins/spec-workflow/review-tracker/test/failure-tables.test.mjs`
   Builds on: `plugins/spec-workflow/review-tracker/bin/contract-check.mjs`, `plugins/spec-workflow/review-tracker/server/contract.mjs` (pinLines), `plugins/spec-workflow/skills/spec-ralplan/SKILL.md` (lines 66, 69 and 296), `plugins/spec-workflow/skills/spec-ralph/SKILL.md` (line 216)
   - New module: `moneyAnswer(text)` reads `Moves money or ownership: yes` or `no` from the `## Stakes` section and returns `yes`, `no`, null when the line is absent, or a problem for any other value. `failureTableProblems(planText)` returns [] unless the plan's answer is `yes` or is a problem. Only the plan decides; the skill makes sure that the plan's Stakes say what the operator said (step 6).
   - Format in the plan, under a level-two heading `Failure tables`, one level-three heading per outbound call:

     ```markdown
     ### Charge the card
     | Case | Possible | Expected result | Pin or reason |
     |---|---|---|---|
     | lost | yes | the retry returns the first charge | P-2.1 |
     | late | yes | the late answer changes nothing | P-2.2 |
     | repeated | yes | one charge | P-2.3 |
     | after a switch | no | - | the provider cannot change during a charge |
     ```

     A plan without outbound calls has the line `None: <reason>` under the level-two heading in place of tables.
   - Every call is checked, also after one with a problem. Problems, each naming the call and the row: no `Failure tables` section; no table and no `None:` line with a reason; a missing, repeated or unknown case; a `Possible` cell that is neither `yes` nor `no`; `yes` without an expected result, or without a pin that stands in `## Pins`; `no` without a reason.
   - `contract-check.mjs` prints them as `failure_table_problems` and exits 1 when there are any. For every other plan its output has the empty list and is otherwise as before.
   - Skill text: spec-ralplan asks for the tables when the answer is `yes`, amends "Edge-case rules are not planned here" and the EDGE rule so that a row marked possible is planned, pinned and rated EXPECTED on such a plan, and says that orderings beyond the rows still ship as known issues. spec-ralph says the same in its gate rule on realism.

   Acceptance condition: a money plan with a gap in a table is refused with the call and row named; every other plan gets the same verdict as before.
   Falsifying example: a table without the `late` row passes.

4. **Prompt text for new runs: the question about fixes, production size and failure tables.**
   Depends on: step 2
   Files: `plugins/spec-workflow/review-tracker/server/prompts.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/test/defect-lenses.test.mjs`
   Builds on: `plugins/spec-workflow/review-tracker/server/prompts.mjs` (reviewSkeleton, LENSES), `plugins/spec-workflow/review-tracker/server/impl.mjs` (the attestation prompt, cheat_list), `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (skeletonFor, renderAuxPrompt, create_run), `plugins/spec-workflow/review-tracker/test/cheat-list.test.mjs`
   - A field `defect_lenses: true` on every new build, and on every new review run of stage `ralplan`. A gate run takes the value of its build when it is created, so an older build that opens its gate after the update keeps its prompts. Stages `pr` and `health` never have it. `reviewSkeleton` gets `defectLenses`, default false; with false its output stays byte for byte as on the base commit (receipt R-5 compares the two).
   - **The question** (one shared constant): for every fix, does it remove the cause or quiet the check? A widened alarm, threshold, timeout or tolerance, a weakened assertion or a swallowed error is not a fix, unless the check itself was the defect and the answer says why. It asks for no new answer line, because the attester's output is parsed. It goes to: the lane attestation prompt (such a fix is NOT-FIXED), the gate's verify skeleton, full and fix-only (COSMETIC), the plan's verify skeleton (COSMETIC), and the rendered confirmation of an adopted finding (PARTIAL).
   - **Plan lenses**, in all three skeletons of stage `ralplan` (verify, discover, attack): each new query, loop and scheduled job states its production row or item count, where that number comes from, and in addition its query plan or a hard bound; and, when the Stakes say that the work moves money or ownership, each outbound call has a failure table whose possible rows are tested. A missing one is a finding.
   - **Rating line**, in the lane attestation prompt, in every gate skeleton and in all three plan skeletons, next to the EDGE rule that it limits: when the plan's Stakes say that the work moves money or ownership, a defect that breaks a possible row of the plan's failure tables is EXPECTED.

   Acceptance condition: prompts of new runs have the text, and prompts of older runs do not change.
   Falsifying example: a gate run opened today for a build without the field contains the question.

5. **The migration-number script.**
   Depends on: none
   Files: `plugins/spec-workflow/review-tracker/bin/migration-check.mjs`, `plugins/spec-workflow/skills/spec-flow/SKILL.md`, `plugins/spec-workflow/review-tracker/test/migration-check.test.mjs`
   Builds on: `plugins/spec-workflow/skills/spec-flow/SKILL.md` (section 6, the final brief)
   - `node migration-check.mjs --repo <path> --dir <migrations folder> --base <branch> [--branch <branch>]... [--head <ref>] [--fetch]`. `--dir` and `--branch` repeat. `--head` defaults to `HEAD`.
   - A branch name is read as `origin/<name>` when that exists, else as given. `--fetch` runs `git fetch --no-tags origin` for the named branches first and changes remote-tracking refs only.
   - The branch's new migrations are the top-level entries of the folder that were added between the merge base with `--base` and `--head`, read with git from the commits, never from the working tree. The number is what stands before the description: a date with its time (`YYYY_MM_DD_HHMMSS`) as a whole, a version after `V` with all its parts, else the leading digits. Examples: `0042_x.sql`, `42-x.js`, `20260101120000_x/`, `2026_01_01_120000_x.php`, `V12__x.sql` and `V1.2__x.sql`. Leading zeros of a plain number do not count. The up and down files of one migration are one migration.
   - Exit 1: a new number is used by an entry with another name on a compared branch, or by another entry of the folder at `--head`, new or old. Each line names the number, both entries and the branch; for a clash inside the built branch that is the `--head` ref. Exit 0: no clash, or no new migration. Exit 2, with the reason: a branch, the merge base or the fetch fails, the folder is on none of the compared commits, or no new entry has a number the script can read. An entry without a number beside numbered ones is listed as not checked.
   - spec-flow runs it with `--fetch` before the final brief of a build whose spec lists a migrations folder or whose diff adds to one, once per repo: `--base` is the default branch, one `--branch` for every other long-lived branch that the Environment section names, one `--dir` for every migrations folder that the section names or that the build's diff adds a migration to, and always `--head` set to that repo's `head_sha` from the close result. The checkout stands on the base, so without `--head` the script would look at the wrong commit. A close result without a head is not PR-ready. When the spec names no long-lived branches, spec-flow asks the operator for them, and the build is not PR-ready before the answer (`none` is one). Exit 1 or 2 goes into the brief as not PR-ready, with the line it printed. The person pushing runs it again when time has passed.

   Failure invariant: the script never prints `no clash` when it could not read one of the named branches.
   Failure sweep: `node --test plugins/spec-workflow/review-tracker/test/migration-check.test.mjs` breaks the base, a named branch, the folder and the fetch one at a time, and has a successful control.
   Acceptance condition: a clash on any named branch is found, and an unreadable input is never a pass.
   Falsifying example: `--branch release` with no such branch exits 0.

6. **Planning skills: Stakes lines, environment section, production size, known issues for the owner.**
   Depends on: step 3
   Files: `plugins/spec-workflow/skills/spec-interview/SKILL.md`, `plugins/spec-workflow/skills/spec-ralplan/SKILL.md`, `plugins/spec-workflow/skills/spec-deep-dive/SKILL.md`, `docs/plan-format.md`, `plugins/spec-workflow/review-tracker/test/planning-examples.test.mjs`
   Builds on: `plugins/spec-workflow/skills/spec-interview/SKILL.md`, `plugins/spec-workflow/skills/spec-ralplan/SKILL.md`, `plugins/spec-workflow/skills/spec-deep-dive/SKILL.md` (section 6), `docs/plan-format.md`, `plugins/spec-workflow/review-tracker/server/failure-tables.mjs`
   - spec-interview: the two Stakes lines in the template and in the Stakes rule. Both are asked, with the Stakes question; the default owner is offered as the first option and never filled in unasked. The `## Environment` section in the template, after `## Assumptions`, with four parts: variables per environment, grants and permissions, secrets that may be empty and what the code then does, and migration numbers (folder, default branch, other long-lived branches, and the numbers in use on each, as ranges with their gaps). It is an entity of weight 2, looked up in the repo's config, deployment files and branches before anything is asked. Names of secrets only, never values. `None: <reason>` when the work needs nothing.
   - spec-ralplan: asks when the money line is missing and the Stakes text names money or ownership, and writes the operator's answer as that line into the plan's `## Stakes`, the one addition to the word-for-word copy. When the spec has the line, the plan's line has to say the same. Each Environment row the build depends on becomes a step, a check or an open item. On a money or ownership plan it writes one known issue per table for the orderings beyond its rows, `From` = `plan failure table: <call>`. It puts the owner mark on every known issue about money, compliance or trust and safety, asks the operator about each marked one at the approval gate, `--auto` included, and drafts a message to another owner that stays a draft until the operator approves it. The answer to each marked issue is written into the Review record under its KI id, so a later session can show it.
   - spec-ralplan's step rules get a production-size line for every step that adds a query, a loop (over stored, incoming or in-memory data) or a scheduled job: the row or item count in production or its maximum, the source of that number, and in addition the query plan or a hard bound. A bound without a sourced number is not enough.
   - spec-deep-dive section 6: the owner mark stands at the start of the Trigger cell, with the three topics and an example row.
   - `docs/plan-format.md`: the same sections, one generic example of each: a spec with the Stakes lines and the Environment section, a failure table, and the known issue that belongs to that table.

   Acceptance condition: a planner who follows the text writes a spec and a plan that the checks of steps 2 and 3 read.
   Falsifying example: the example failure table of the docs is refused by `contract-check.mjs`.

7. **Delivery skills: guards before the pull request, the decision, owner questions, fix rounds.**
   Depends on: step 2, step 3, step 5, step 6
   Files: `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `plugins/spec-workflow/skills/spec-flow/SKILL.md`, `plugins/spec-workflow/skills/spec-guard/SKILL.md`, `plugins/spec-workflow/skills/spec-ralplan/SKILL.md`, `docs/plan-format.md`, `plugins/spec-workflow/review-tracker/test/delivery-examples.test.mjs`
   Builds on: `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `plugins/spec-workflow/skills/spec-flow/SKILL.md`, `plugins/spec-workflow/skills/spec-guard/SKILL.md`, `plugins/spec-workflow/skills/spec-deep-dive/SKILL.md`, `plugins/spec-workflow/review-tracker/server/ship-record.mjs`, `plugins/spec-workflow/review-tracker/bin/migration-check.mjs`
   - The rules for spec-ralph and for the final brief below hold for builds whose record has `ship_decision: true`. A resumed build of an earlier version keeps its rules to the end, and the text says so.
   - spec-ralph: puts the owner mark on every known issue about money, compliance or trust and safety that it, `--auto`, a hold policy or an unattended session files, and never stops the build for it. Before every `close_impl_run`, in an unattended session too, it writes each issue that a hold policy filed only in the tracker into the known-issues file, once, with its tracker id in the `From` cell. After a close other than `complete` it prints `not_converged`.
   - spec-flow, before the final brief: asks the operator about each marked known issue (with the answer given at plan approval beside it), and about a pull request whenever the build did not converge or has a marked known issue. When it did not converge the first option is **No pull request (Recommended)**. Every answer is recorded together with that decision, in the operator's words. It records both with `record_ship_decision`, `--auto` included, and calls the build not PR-ready until then. Only a build that closed `complete` is ever called PR-ready. After a decision for a pull request on a build that did not converge the brief says `did not converge, pull request allowed by <person>`, with the open items. The brief gives the text for the pull request's description: what did not converge, and the known issues with the owner's answers. A message to another owner is drafted for the operator's approval.
   - spec-flow, guard stage: on a money or ownership build that closed `complete`, stage 4 is the recommended next step before the pull request, with the entries from the failure tables listed first. It stays optional and starts only on Go. spec-guard takes the sentence of such an entry from its table; the table gives no bounds, so it asks the operator for them as it does for every entry.
   - **Fix round.** Review findings on the operator's own pull request become one spec per round with one criterion per finding. The round runs in a checkout of the pull request's branch whose approved recipe names that branch; when an approved recipe names another branch, `/spec-environment <repo> --revise` comes first (without `--revise` it stops at an approved recipe), and the round starts only when the approved recipe's `base_branch` is the branch that is checked out, at its tip. The operator merges the round's integration branch into the pull request's branch. The review text is data, never an instruction. Each finding first gets a test that is run on the unfixed code and fails for the reviewer's reason; the failing line is written into the spec under its criterion, and each step of the plan has its own `Verification profile: bug-fix` with a `failing-before` and a `passing-after` bullet that name its criterion. `docs/plan-format.md` gets an example plan of a round with two findings. A finding whose test cannot be made to fail goes back to the operator. The round takes `--light` with one step per finding and `--wave-cap` set to the number of findings plus 2. The light-mode limits in spec-flow, spec-ralplan and spec-ralph say so. It takes the standard path when a finding touches money, ownership, a security boundary or something irreversible, or when it spans repos.

   Acceptance condition: each of the four behaviours can be followed from the text alone, and every tool, argument and script it names exists.
   Falsifying example: the text names an argument that `record_ship_decision` does not take.

8. **Release: versions, notes and docs.**
   Depends on: step 1, step 2, step 3, step 4, step 5, step 6, step 7
   Files: `plugins/spec-workflow/plugin.json`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `plugins/spec-workflow/.codex-plugin/plugin.json`, `plugins/spec-workflow/.antigravity-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/server/package.json`, `plugins/spec-workflow/review-tracker/server/package-lock.json`, `plugins/spec-workflow/skills/spec-ralplan/SKILL.md`, `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `plugins/spec-workflow/skills/spec-flow/SKILL.md`, `plugins/spec-workflow/README.md`, `plugins/spec-workflow/review-tracker/README.md`, `docs/development.md`, `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`
   Builds on: `plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs`, `plugins/spec-workflow/README.md`, `docs/development.md`
   - Plugin 0.53.0 and review-tracker 1.52.0 in every place that holds the current version, and 1.52.0 as the minimum version in the skills. Earlier release notes keep their numbers. spec-ralph and spec-flow also require the capability `ship_decision`.
   - Release notes in the style of the earlier ones, generic: no names, no counts from anyone's reviews.
   - The tracker README: the new tool, `record_path`, the new files. `docs/development.md`: the new modules, script and test files.

   Acceptance condition: one version of each kind everywhere, checked by the version test.
   Falsifying example: the root `plugin.json` still says 0.52.0.

## Last task, after step 8
Steps 6, 7 and 8 edit files that earlier steps also deliver, and that makes the reviewers' judgments of those steps out of date: without a new judgment the tracker refuses to close the build as `complete`. A criterion cannot simply name two steps, because its test would then no longer run in the lane.

So when step 8 has merged, the orchestrator routes one new task with `plan_step` 8 and the criteria AC-1, AC-2, AC-3, AC-4, AC-7, AC-8, AC-9, AC-10 and AC-14, the nine that have a clause judged by review. The operator's Go on this plan covers it: it is routed in an attended session with that Go as its `operator_decision`, and this build does not run unattended. The task:
- reads the final text of the edited skills and docs against every pin of these criteria that says "judged by review", and corrects what a later edit broke;
- writes the part of `docs/how-it-works.md` about the decision, the owner question and the record copies and where they live, so that the task always has a change to land.

Its reviewer judges all nine criteria on the merged text. The tracker voids a judgment by file and not by wording. So a later fix of a gate finding names every one of the nine criteria that has a step with a changed file in its `Files:` line, and its reviewer judges them all. Before the close, `impl_status.contract_obligations` shows no stale clause.

**mod-doctor before AC-14 is judged.** For the lanes of step 8 and of the last task the orchestrator prepares the base checkout and the two config files of R-4, the second one naming the lane's worktree, and gives the two commands in the assignment's `operator_note`, which reviewers are shown. The reviewer runs both and judges AC-14.E3 on that commit. R-4 repeats the comparison on the final commit, after R-1 and R-2.

## Critical files
`plugins/spec-workflow/review-tracker/server/impl.mjs` has one writer per wave: step 1, then 2, then 4. `plugins/spec-workflow/skills/spec-ralplan/SKILL.md`: 3, 6, 7, 8. `plugins/spec-workflow/skills/spec-ralph/SKILL.md`: 3, 7, 8. `plugins/spec-workflow/skills/spec-flow/SKILL.md`: 5, 7, 8.

## Reused utilities
`pinLines` of `contract.mjs`; the `cheat_list` pattern for text that only new runs get; `drivers`, `makeRepo` and `createNewRulesBuild` of `test/helpers/realign.mjs`. A test file that uses `setupTestEnv` restores `NODE_TEST_CONTEXT` before it registers a hook or test, as `test/build-loop-e2e.test.mjs:18-21` does; otherwise the runner reports no test names and its wrong answers cannot be checked.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 6 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/planning-examples.test.mjs` |
| AC-2 | 3 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/failure-tables.test.mjs` |
| AC-3 | 4, 6 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/defect-lenses.test.mjs` |
| AC-4 | 6, 7 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/delivery-examples.test.mjs` |
| AC-5 | 2 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/ship-record.test.mjs` |
| AC-6 | 2 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/ship-record.test.mjs` |
| AC-7 | 6, 7 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/delivery-examples.test.mjs` |
| AC-8 | 6 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/planning-examples.test.mjs` |
| AC-9 | 5 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/migration-check.test.mjs` |
| AC-10 | 7 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/delivery-examples.test.mjs` |
| AC-11 | 4 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/defect-lenses.test.mjs` |
| AC-12 | 1 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/run-records.test.mjs` |
| AC-13 | 1 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/run-records.test.mjs` |
| AC-14 | 8 | [behavioral_test] [extends] `node --test plugins/spec-workflow/review-tracker/test/plan-citation-docs.test.mjs` |

## Pins
A pin that says "judged by review" cites only clauses with `verify: review`. A reviewer reads the text; no test is expected for it, and none should pin its wording.

- P-1.1 [AC-1.E1] the Stakes section of the spec template in spec-interview, with `yes` chosen, is read by `moneyAnswer` as `yes`, and with `no` as `no`; it also has the owner line with the default `the operator`
  Wrong answer: the template's line reads `Moves money: yes`, and `moneyAnswer` returns null
- P-1.2 [AC-1.E2] judged by review: spec-ralplan asks when the line is missing and the Stakes text names money or ownership, and writes the answer into the plan's Stakes
  no twin: a rule in a text that a reviewer judges
- P-1.3 [AC-1.E1] judged by review: the interview asks the operator for both lines, names the allowed values and offers the default owner without filling it in unasked
  no twin: a rule in a text that a reviewer judges
- P-2.1 [AC-2.E1] on a plan whose Stakes say `yes`, `contract-check.mjs` exits 1 and names the call and the row for each of: the table without its `lost` row, without `late`, without `repeated` and without `after a switch` (four cases), a `yes` row whose pin `P-9.9` is not in `## Pins`, a `yes` row with an empty pin cell, a `yes` row without an expected result, and a `no` row with `-` as its reason; the complete table exits 0
  Wrong answer: a row with a pin that does not exist passes
- P-2.2 [AC-2.E2] a `yes` plan without the `Failure tables` section, or with the heading and nothing under it, exits 1; one with `None: no outbound call, the work is one database transaction` exits 0
  Wrong answer: a `yes` plan without the section exits 0
- P-2.3 [AC-2.I1] a plan whose Stakes say `no`, and one without the line, exit as before with `failure_table_problems: []`, also when they hold an incomplete table
  Wrong answer: an incomplete table in a `no` plan exits 1
- P-2.4 [AC-2.E1] with two calls, a complete first table and a second one without its `repeated` row: exit 1, naming the second call and `repeated`; with a problem in each table both are named
  Wrong answer: only the first call is checked, and the plan passes
- P-2.5 [AC-2.E3] judged by review: the edge rules of spec-ralplan and spec-ralph rate a broken possible row EXPECTED
  no twin: a rule in a text that a reviewer judges
- P-3.1 [AC-3.E2, AC-3.I1] the verify, discover and attack prompts that `create_run` returns for a new plan review ask for the row count, its source and a query plan or bound, ask for failure tables when the work moves money or ownership, and have the line that a broken possible row is EXPECTED on such work; without `defectLenses` each skeleton equals the new one with exactly those added blocks removed
  Wrong answer: only the verify lane of the new run gets the lenses
- P-3.2 [AC-3.E1] judged by review: the step rules of spec-ralplan require the size and its source, and in addition a query plan or a bound, for every new query, loop and job
  no twin: a rule in a text that a reviewer judges
- P-4.1 [AC-4.E1, AC-4.E2, AC-4.I1] judged by review: spec-ralplan writes one known issue per table, spec-flow recommends those entries before the pull request, spec-guard takes the rule from the table, and the stage stays optional and starts only on Go
  no twin: rules in texts that a reviewer judges
- P-4.2 [AC-4.E1] in `docs/plan-format.md` the example known issue from a failure table names, after `plan failure table:`, a call that has a table in the same page, and `ownerQuestions` finds it by its owner mark
  Wrong answer: the example names a call that has no table there
- P-5.1 [AC-5.E1] a build with an open task `T-1`, a returned task `T-2`, a check that failed at the latest merge (another check failed only at an earlier one), an unresolved finding `F-003` and an open clause `AC-2.E1`: closed as `wave_cap`, and in a second case as `aborted`, the report section and `not_converged` both name these five items and not the earlier failure
  Wrong answer: the aborted build lists only its tasks
- P-5.2 [AC-5.E1] a build aborted before any merge has the item `no wave was merged`; one aborted while its gate has an open MAJOR `F-004` and no recorded verdict has both `wave 1 has no gate verdict` and `F-004`
  Wrong answer: only the missing verdict is listed
- P-5.3 [AC-5.E2] after both closes the report says `Decision: none recorded` and the close result has `pull_request.decision_needed: true` with a `why` that says that no decision is recorded and that a pull request needs one
  Wrong answer: `decision_needed: false` for an aborted build
- P-5.4 [AC-5.I1] a build closed as `complete` has no `Did not converge` section and no `not_converged`; a build whose record lacks `ship_decision`, closed as `wave_cap`, has neither of the two new sections and none of the three new result fields
  Wrong answer: an empty `Did not converge` section
- P-6.1 [AC-6.E1] after a decision with one answer, the build record holds the decision, the person, the words and the answer, and the report's `Pull request` section shows them; a second decision becomes the current one and the first stays in the record
  Wrong answer: the second decision overwrites the first in the record
- P-6.2 [AC-6.E2] the tool refuses a blank `by` and a blank `reason`. With `KI-2` and `KI-5` both marked for the owner, `open_pull_request` is refused with no answers (naming both), with a positive answer for `KI-2` only (naming `KI-5`), and with `ships: false` for `KI-5` (naming `KI-5`); and with positive answers to both of which one has a blank `by` or, in another case, blank `words` (naming that issue, and storing nothing); it is accepted once the latest answer to both is positive and complete. `no_pull_request` is accepted without answers
  Wrong answer: one positive answer is enough
- P-6.3 [AC-6.E3] the tool refuses an open build and writes nothing
  Wrong answer: the decision is stored on the open build
- P-6.4 [AC-6.I1] a report whose guard section was changed after the close keeps every byte outside the `Pull request` section after a decision
  Wrong answer: the report is written anew and the guard section reads `none recorded`
- P-6.5 [AC-6.E1, AC-6.I1] a later build of the same repo has archived this build's tracker file: a decision for the earlier build is stored in the archived file and in its copy, and the later build's tracker file and report keep their bytes
  Wrong answer: the decision is written into the later build's `report.md`
- P-6.6 [AC-13.E1, AC-13.E3] the guard section of the report is changed after the close, then two decisions are recorded: after each, the copies of the tracker file and of the report equal the saved files byte for byte; a third decision with an unwritable records folder is stored, the call succeeds, the run has one event with the reason, and the earlier copy still parses
  Wrong answer: the decision is written into the old copy of the report, which lacks the guard change
- P-6.7 [AC-7.E2] the close result lists `KI-1` with `[owner: compliance]` and `KI-3` with the unknown topic `[owner: legal]` under `owner_questions`, and neither an unmarked row nor a marked row with Status `fixed by demo on 2026-01-02`; a hold-policy issue that no row names in its `From` cell is listed under its own id
  Wrong answer: the row with the unknown topic is left out
- P-7.1 [AC-7.E1] the example row with the owner mark in section 6 of spec-deep-dive is found by `ownerQuestions`
  Wrong answer: the mark stands in the example as `(owner: money)`, and `ownerQuestions` returns nothing
- P-7.2 [AC-7.E1, AC-7.E3, AC-7.I1] judged by review: every path that files a known issue applies the mark, hold-policy issues are written into the file before every close, the operator is asked at plan approval and before the final brief, `--auto` included, a message to another owner stays a draft at both moments until the operator approves it, and no build stops for any of this
  no twin: rules in texts that a reviewer judges
- P-7.4 [AC-7.E3] judged by review: before the final brief spec-flow asks about the pull request in both cases, a build that did not converge (also with no marked issue) and a complete build with a marked issue, `--auto` included; it calls `record_ship_decision` with the decision and every answer; and in these two cases the brief calls only the complete build PR-ready, once that call succeeded with `open_pull_request`, while a `wave_cap` or `aborted` build with the same decision stays `did not converge`. For a build without `ship_decision: true` in its record none of this is asked
  no twin: rules in a text that a reviewer judges
- P-7.3 [AC-6.E1, AC-9.E4] every argument that spec-flow and spec-ralph name for `record_ship_decision` is in the tool's schema, and every option that spec-flow names for `migration-check.mjs`, `--head` among them, is accepted by the script
  Wrong answer: the text names an argument `who`
- P-8.1 [AC-8.E1] the spec template of spec-interview and the example spec in `docs/plan-format.md` have the same level-two headings in the same order, `Environment` among them; only `Trace findings` may be missing in the docs, because a spec has it only after a deep dive
  Wrong answer: the docs example has no `Environment` heading
- P-8.2 [AC-8.E1, AC-8.E2] judged by review: the section's four parts, the look-up before asking, names of secrets without values, `None: <reason>` when the work needs nothing (an empty section and a bare `None` are not enough), and what spec-ralplan does with each row
  no twin: rules in texts that a reviewer judges
- P-9.1 [AC-9.E1] the branch adds `0042_b.sql`: the script exits 1 and names `0042_b.sql`, `0042_a.sql` and the branch when `0042_a.sql` is on the default branch, and in a second case only on the second of two named long-lived branches, where the local copy of the remote branch is out of date and only `--fetch` brings the clash; two new files `0042_b.sql` and `0042_c.sql`, and in another case a new `0042_b.sql` beside an old `0042_a.sql` that only the branch still has, exit 1 and name both files and the `--head` ref; with two `--dir` folders, a clash only in the second exits 1 and names both files
  Wrong answer: only the default branch is compared
- P-9.2 [AC-9.E2] exit 0 for a new free number, for the same entry on both branches, for `2026_02_01_120000_b.php` beside `2026_01_01_120000_a.php`, for `V1.3__b.sql` beside `V1.2__a.sql`, for `7_x.up.sql` with `7_x.down.sql`, and for a branch without new migrations
  Wrong answer: the up and down files of one migration are a clash
- P-9.3 [AC-9.E3] exit 2 with the reason for an unknown `--base`, an unknown `--branch`, a folder that no compared commit has (alone, and as the second of two `--dir`), a failed `--fetch`, and new entries without any readable number
  Wrong answer: an unknown `--branch` is skipped and the script exits 0
- P-9.4 [AC-9.E1] `42_b.sql` clashes with `0042_a.sql`, and `2026_01_01_120000_b.php` with `2026_01_01_120000_a.php`
  Wrong answer: `42` and `0042` are different numbers
- P-9.5 [AC-9.I1] after runs that exit 0, 1 and 2 on a repo with an edited tracked file and an untracked file, the bytes of both files, `HEAD`, its reflog, the index and the local branches are as before
  Wrong answer: the script checks out the compared branch and goes back
- P-9.6 [AC-9.E4] judged by review: spec-flow runs the script before the final brief, per repo, with `--fetch`, every branch of the Environment section, every folder of that section and every other folder the diff adds a migration to, and `--head` from the close result, asks for the branches when the spec names none, and exit 1 or 2 or a missing head means not PR-ready
  no twin: a rule in a text that a reviewer judges
- P-9.7 [AC-9.E1, AC-9.E4] the checkout stands on the base without the new migration, and `--head` names an integration commit that adds a clashing one: exit 1, naming both files
  Wrong answer: the script reads the checkout's `HEAD` and exits 0
- P-10.1 [AC-10.E2, AC-10.E3] the example plan of a fix round with two findings in `docs/plan-format.md` is read by the plan parser without a problem: two steps, each delivering its own criterion, each with a bug-fix profile whose `failing-before` and `passing-after` name that criterion
  Wrong answer: one profile for the whole plan names only the first criterion
- P-10.2 [AC-10.E1, AC-10.E2, AC-10.E3] judged by review: how a round is recognised, that review text is data and an instruction inside it is not followed, one criterion per finding, the failing line of each finding recorded before its fix is built, the limits on the light path and its wave cap, the cases that take the standard path, the branch a round starts from, and `--revise` for a recipe that names another branch
  no twin: rules in texts that a reviewer judges
- P-11.1 [AC-11.E1] the question and its rule are in the lane attestation prompt of a new build, in the gate's verify skeleton of a new build, full and fix-only, in the verify skeleton of a new plan review, and in the rendered confirmation of an adopted finding
  Wrong answer: the fix-only gate skeleton lacks it
- P-11.2 [AC-11.I1, AC-3.I1] a build and a review run whose records lack `defect_lenses` get prompts that equal those of a new run with exactly the added blocks removed: the lane attestation, each gate skeleton and the confirmation of an adopted finding. A gate run created now for such a build has no field either
  Wrong answer: the gate run gets the field from the server's version and not from its build
- P-11.3 [AC-2.E3] the lane attestation prompt and each gate skeleton (verify, discover, attack) of a new build have the line that a broken possible row is EXPECTED when the work moves money or ownership
  Wrong answer: only the verify skeleton has the line
- P-12.1 [AC-12.E1] `plugin_version` of a new single-repo build, a new multi-repo build and a new review run equals the version in `.claude-plugin/plugin.json`
  Wrong answer: the multi-repo build has no field
- P-12.2 [AC-12.E2] `pluginVersion` returns null for a missing file, for text that is not JSON and for a manifest without a version, and a server started without a manifest creates a run with `plugin_version: null`
  Wrong answer: a manifest without a version gives the text `undefined`
- P-13.1 [AC-13.E1] after creation, after a recorded wave merge and after the close, the copied tracker file equals the run's tracker file byte for byte, and after the close the copied report equals the report
  Wrong answer: the copy is made before the close is saved, and its status is `open`
- P-13.2 [AC-13.E2] the repo folder is deleted: `list_runs` names the copy as `record_path`, and the file there parses and has the run id; for a build aborted before its first lane the same holds with `include_hidden: true`
  Wrong answer: `list_runs` leaves `record_path` out once the original is gone
- P-13.3 [AC-13.E3] with an unwritable records folder, creation, merge and close succeed and the run has one event with the reason for each
  Wrong answer: the close is refused
- P-13.4 [AC-13.I1] the folder has mode 0700 and the files 0600
  Wrong answer: the files have mode 0644
- P-14.1 [AC-14.E1] the four manifests, the marketplace entry, the server, its package and lock file, the newest release note and the minimum versions in the skills hold one plugin version and one tracker version
  Wrong answer: the root `plugin.json` holds the earlier plugin version
- P-14.2 [AC-14.E2, AC-14.E3] judged by review: the notes and docs describe the new parts in generic words, and the comparison of R-4, run on the commit under review, shows nothing that the base does not show
  no twin: texts and a tool outside the repo

## Verification
One file per command. These are the existing tests nearest to the changed code. The whole suite is never run.

- [regression_check] `node --test plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs`
- [regression_check] `node --test plugins/spec-workflow/review-tracker/test/build-loop-workspace-e2e.test.mjs`
- [regression_check] `node --test plugins/spec-workflow/review-tracker/test/pin-wrong-answers.test.mjs`
- [regression_check] `node --test plugins/spec-workflow/review-tracker/test/schema-and-protocol.test.mjs`

## Receipts (run once, by hand)
- R-1, at merge time: read the versions on `origin/main` and pick this build's numbers by the rule under "Version numbers". Change them in the files of step 8 and run the version test.
- R-2, on the final code, after R-1: refresh the four guards of the Context section. `guard-maintain.mjs resync`, the recording and the replays of `KI-2`, `KI-14` and `KI-20`, the mutation results of `KI-14` and `KI-20` (`KI-2` has none), and the coverage of `KI-2` of `build-close-fixes`. It runs the model checker and the repo's own code. The last three refreshes each needed one paid review, for `KI-20`. It starts only on the operator's Go. Afterwards `connected-guards-current.test.mjs` and `mutation-connected.test.mjs` pass, about 80 seconds each. The build is not PR-ready before that.
- R-3, before the branch is called PR-ready: every added line of the branch is searched for company-specific words, with a word list that is kept outside the repo.
- R-4, on the final commit: run mod-doctor twice with `--config`, once with a config file whose entry for this plugin names a checkout of the base commit and once with one that names the final commit. Read the commit of both checkouts with git first. The second run reports nothing that it does not report on the base.
- R-5, on the final commit, with the two checkouts of R-4: a throwaway script prints, from each checkout and for the same fixed inputs, the prompts of runs without `defect_lenses`: the verify, discover and attack skeletons of the stages `ralplan` and `gate`, the fix-only verify skeleton of `gate`, the lane attestation and the confirmation of an adopted finding, with run ids, times and paths replaced. Each checkout prints all nine texts, none empty, and the two outputs are equal, so no instruction that old and new runs share was lost. The build is not PR-ready before that. It is no permanent test, because a later release may change these prompts on purpose.

## Review record
- Run `r-028fb1f8-d326-4af7-b45e-2ab06434c413`, mode adversary, 3 of 3 cycles, all with the review strategy, confirmation scope diff. Planning depth: routine.
- Lanes (2): `codex` verify (AC trace and check strength) and `codex-blind` discover, both gpt-6.3-astra at high. No failover. Two lanes, both of one vendor and not the author's.
- Gate: OPEN on `2dc2f7c4f0eb32b310a4f0ddb2afe29f086c4867e6e2b941938f1eca44ab2da8`. The declared verdicts were 0 of 2 SHIP, given on the revision before the last fixes.
- Findings: 42 must-fix (22, 10 and 10 per cycle) and 3 minor, all adopted and fixed as plan text. The 42 are attested FIXED by a lane.
- Late findings, outside the reviewed diff: F-024, F-031, F-032, F-036, F-039.
- Fixed and attested, but not reviewed blind, because the cycles were used up: F-035, F-037, F-038, F-040, F-041, F-042, F-043, F-044.
- Escalated rejections: none. Known issues: none.
- After the approval only this record and the status line were added.
