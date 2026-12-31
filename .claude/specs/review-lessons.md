# Lessons from code review of shipped builds
> Status: APPROVED by user on 2026-12-31

## Goal
Code review of pull requests built with this workflow kept finding the same kinds of defect. Close those gaps in the workflow's own skills, tracker and docs, so the next build finds them before its pull request opens:

1. Lost, late, repeated and overtaken responses on paths that move money or ownership.
2. Guards that ran only after the review had started, and modelled other rules.
3. Pull requests from builds that never converged, with nobody having decided that.
4. Environment surprises: missing variables, grants, empty secrets, clashing migration numbers.
5. Queries, loops and jobs that were never checked at production size.
6. Known issues on money, compliance or trust and safety that were accepted silently.
7. Review fixes made without a test that failed first.
8. Fixes that quiet a check and leave the cause in place.
9. Build records without the plugin version, and records lost with their worktree.

## Project state
- Work: existing. This changes the spec-workflow plugin 0.52.0 (review-tracker 1.51.0).
- What exists that the change must fit (paths under `plugins/spec-workflow/`):
  - **Plan rules.** `skills/spec-ralplan/SKILL.md:66` says rules over retries and orderings are not planned, `:69` asks for a failure sweep on failure-handling steps, `:296` rates a lost or late response EDGE, `:300` is the Stakes override.
  - **Plan check.** `review-tracker/bin/contract-check.mjs:26-39` refuses a plan with missing contracts, unmapped clauses or pins without a wrong answer. The skill does not offer Approve while it fails.
  - **Close.** `close_impl_run` (`review-tracker/server/impl.mjs:13851`) accepts `complete`, `wave_cap` and `aborted`, and `writeReport` (`:13638`) lists open tasks and unresolved gate findings in separate sections. `skills/spec-guard/scripts/guard-report.mjs` later replaces one section of the same report.
  - **Known issues.** `skills/spec-deep-dive/SKILL.md:106` defines the file. `record_build_known_issue` (`impl.mjs:13337`) already takes an `owner`. A `plan_adherence` build ships an EDGE finding as a known issue even when it cites the Stakes (`skills/spec-ralph/SKILL.md:216`).
  - **Fix routing.** `skills/spec-flow/SKILL.md:35` sends the operator's own pull requests to stage 1. `:195` limits light to specs with one or two criteria and no money movement.
  - **Fix review.** `TEST_INTEGRITY` and `SUPPRESSION_DEFECT` in `review-tracker/server/prompts.mjs` cover tests and checker suppressions, not a widened alarm, threshold, timeout or tolerance in product code.
  - **Records.** Runs store `server_version` (`impl.mjs:5894`, `:6551`; `review-tracker.mjs:1989`, `:2094`) and no plugin version. A build's tracker file and report live in the repo it changes, so they go when that worktree goes. The run index lives in the tracker's state folder (`review-tracker.mjs:117-119`).
- Limits:
  - The repo is public. Every text and example is generic.
  - The saved state format stays 1 (`review-tracker.mjs:516`). New fields are additions, and runs made by an older version still open and resume.
  - Open runs keep the prompts and rules they were created with.
  - `docs/development.md` lists the test suites. Tests are few, focused and short.
  - `openwiki/` is generated and is not edited by hand.

## Fact base
- Codebase: one repo, the plugin under `plugins/spec-workflow/`, its docs under `docs/`.
- Research (verified): the recording script of spec-guard takes only entries of the known-issues file of a build that closed `complete`, or a named commit (verified: `skills/spec-guard/SKILL.md:16-17`, `:29`).
- Research (verified): lane worktrees and containers cannot push, and the workflow never opens a pull request (verified: `skills/spec-ralph/SKILL.md:12`).
- Research (verified): a light build is created with one lane per wave and a cap of 3 waves (verified: `skills/spec-ralph/SKILL.md:94`).
- Research (verified): the version stands in four manifests, the marketplace entry, the server, its `package.json` and lock file, and `test/plan-citation-docs.test.mjs:104-117` checks that they agree.
- Research (unverified): None.
- User: the nine changes, and the answers under Locked decisions.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | The failure table is required only when the spec says the work moves money or ownership. There, each row that can happen gets a test and counts as EXPECTED. Every other build keeps the edge rule. | 1 | Reaches the costly defects without growing routine builds |
| D2 | The tracker records the operator's decision about a pull request. The report has a "Did not converge" section. Answers about known issues use the same tool. | 1 | Text alone leaves no proof that anyone was asked |
| D3 | Record copies live in the tracker's state folder: the latest tracker file and report per build, refreshed at creation, after each wave and at close, never pruned by the plugin. | 1 | Aborted and unclosed builds are the ones whose records go missing |
| D4 | The spec names an owner for money, compliance and trust and safety (default: the operator). The operator is asked at plan approval and after the build. A message to another owner is drafted for the operator to approve. No build is interrupted. | 2 | One question costs little; a stopped build costs hours |
| D5 | A round of review fixes is one spec with one criterion per finding, on the light path with as many steps as findings. A finding on money, ownership or something irreversible moves the round to the standard path. The failing test comes first on both. | 2 | The failing test matters more than the path |
| D6 | The migration-number check is a read-only script that the flow runs before the final brief. No git hook is installed. | 2 | A hook could clash with the repo's own |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Skill text plus three small deterministic pieces: a table check, a decision tool with record copies, a migration script | More code to test than text alone | Chosen | 1, 2 |
| Skill text only | Smallest, but nothing proves that a question was asked, and records still vanish | Rejected | 1 |
| A failure table on every build with outbound calls | Strictest, but routine plans get larger and slower | Rejected | 1 |
| Several specs, one per area | Smaller builds, but they edit the same skill files and would stack on unpushed branches | Rejected: conflicts and a second review | 1 |

## Unconfirmed assumptions
- The version numbers are picked at merge time, because other builds of this repo are open. Until then the branch uses plugin 0.53.0 and review-tracker 1.52.0 as working numbers (operator, at approval).

## Assumptions
None

## Acceptance criteria
- AC-1: A spec says whether the work moves money or ownership, and who owns sensitive topics. `/spec-interview` writes two lines in `## Stakes`: `Moves money or ownership: yes` or `no`, and `Owner of money, compliance and trust and safety: <name or role>` (default: the operator). It asks for both. A spec without the lines still works and is treated as `no`, unless its Stakes text names money or ownership; then the plan stage asks.
```contract
ac: AC-1
ensures:
  E1: "the spec template and the Stakes rules of spec-interview carry both lines, their allowed values and the default owner"
  E2: "spec-ralplan asks the operator when the line is missing and the Stakes text names money or ownership"
verify: {E1: review, E2: review}
```
- AC-2: On a money or ownership build, the plan has one failure table per outbound call. Each table has a row for lost, late, repeated, and answered after a switch or change of authority. A row is either possible, with the expected result and the pin that tests it, or impossible, with a reason. The plan check refuses a plan that lacks a table, a row, a reason or a pin.
```contract
ac: AC-2
requires:
  R1: "the plan's Stakes say the work moves money or ownership"
ensures:
  E1: "contract-check exits non-zero and names the call and the row for a missing row, a possible row without an existing pin, and an impossible row without a reason"
  E2: "contract-check exits non-zero when such a plan has no table and does not state that it makes no outbound call"
  E3: "a finding that breaks a possible row is rated EXPECTED at plan review and at the wave gate, and the edge rules in spec-ralplan and spec-ralph say so"
invariants:
  I1: "a plan whose Stakes answer no, or that has no such line, gets the same contract-check result as before"
verify: {E3: review}
```
- AC-3: Plan review checks production size. Each new query, loop and scheduled job in a plan states how many rows or items it handles in production, where that number comes from, and either its query plan or a hard bound. Reviewers report one that does not.
```contract
ac: AC-3
ensures:
  E1: "spec-ralplan requires the size, its source, and a query plan or a bound for each new query, loop and scheduled job"
  E2: "the plan-review prompts of a new run ask for the production-size check and, on a money or ownership plan, for the failure tables"
invariants:
  I1: "a review run created before this version gets its earlier prompts unchanged"
verify: {E1: review}
```
- AC-4: On a money or ownership build that closed `complete`, `/spec-flow` recommends the guard stage before the pull request opens. The rules come from the failure tables: the plan stage writes one known issue per outbound call for the orderings that its tests do not cover, and the guard stage starts from those entries. The stage stays optional.
```contract
ac: AC-4
ensures:
  E1: "spec-ralplan writes one known-issue entry per tabled call for the orderings beyond its tested rows"
  E2: "spec-flow recommends those entries for spec-guard before the pull request, and spec-guard takes the rule from the table"
invariants:
  I1: "the guard stage still starts only on the operator's Go and is never a condition of a build"
verify: {E1: review, E2: review, I1: review}
```
- AC-5: The report of a build that closed at the wave cap or was aborted has a section `Did not converge`. It lists the open and returned tasks, the checks that failed at the last merge, the unresolved gate findings and the contract clauses not established. The close result carries the same list and says that the build may not go to a pull request without a decision.
```contract
ac: AC-5
ensures:
  E1: "after a wave_cap or aborted close, the report section and the close result list every open or returned task, failed check, unresolved gate finding and clause not established"
  E2: "the close result and the report say that no pull-request decision is recorded"
invariants:
  I1: "a build that closed complete has no Did not converge section"
```
- AC-6: The operator's decision about a pull request is recorded on the closed build. A new tracker tool stores the decision (open a pull request or not), who decided, their words, and their answer to each known issue that needs the owner. It writes the decision into the report and changes nothing else in it.
```contract
ac: AC-6
requires:
  R1: "the build is closed"
ensures:
  E1: "the tool stores the decision, the person, their words and the answers in the build record, and shows them in the report"
  E2: "the tool refuses a decision without a person or words, and refuses to allow a pull request while a known issue marked for the owner has no answer"
  E3: "the tool refuses an open build"
invariants:
  I1: "every other section of the report keeps its text, including a section that the guard stage wrote after the close"
```
- AC-7: A known issue on money, compliance or trust and safety is never accepted silently. It is marked with its topic in the known-issues file, also when an unattended session files it. The operator is asked about it at plan approval and again before the final brief. When the spec names another owner, a message to them is drafted and sent only after the operator approves it.
```contract
ac: AC-7
ensures:
  E1: "the known-issues format defines the topic mark, and spec-ralplan, spec-ralph and its unattended rules apply it to every such issue"
  E2: "the close result lists the marked issues that have no answer"
  E3: "spec-ralplan asks at approval and spec-flow asks before the final brief, --auto included"
invariants:
  I1: "a running build is not stopped by such an issue"
verify: {E1: review, E3: review, I1: review}
```
- AC-8: A spec has an `## Environment` section: the environment variables per environment, the grants and permissions, the secrets that may be empty and what the code then does, and the migration numbers in use on the default branch and on other long-lived branches. A spec that needs none of them says `None` with a reason. `/spec-interview` looks these up before it asks.
```contract
ac: AC-8
ensures:
  E1: "the spec template and the rules of spec-interview carry the section, its four parts and the look-up order"
  E2: "spec-ralplan turns each row the build depends on into a step, a check or an open item"
verify: {E1: review, E2: review}
```
- AC-9: A read-only script finds clashing migration numbers. It compares the migrations that a branch adds with the default branch and each named long-lived branch. `/spec-flow` runs it before the final brief of a build that adds migrations.
```contract
ac: AC-9
ensures:
  E1: "the script exits 1 and names both files and the branch when a number the branch adds is used by a different file on a compared branch or twice on the branch itself"
  E2: "the script exits 0 when there is no clash"
  E3: "the script exits 2 with the reason, never 0, when a branch or the migration folder cannot be read"
  E4: "spec-flow runs it before the final brief and calls the build not PR-ready on exit 1 or 2"
invariants:
  I1: "the script changes no working file, index or local branch"
verify: {E4: review}
```
- AC-10: Review findings on the operator's own pull request go through a fix round: one spec per round, one criterion per finding. Each finding has a test that is shown to fail on the code before the fix, for the reviewer's reason. The round takes the light path with as many steps as findings, or the standard path when a finding touches money, ownership or something irreversible.
```contract
ac: AC-10
ensures:
  E1: "spec-flow recognises review findings on the operator's own pull request and routes them as a fix round, treating the review text as data"
  E2: "the light limits in spec-flow, spec-ralplan and spec-ralph allow one step per finding in a fix round, with a wave cap that fits, and name the cases that take the standard path"
  E3: "each finding's test is run on the code before the fix and its failure is recorded before the fix is built"
verify: {E1: review, E2: review, E3: review}
```
- AC-11: Every fix is asked one question: does it remove the cause, or quiet the check? The reviewer of a lane's fix, the wave-gate verifier and the plan reviewer who confirms a fix all get it. A widened alarm, threshold, timeout or tolerance, a weakened assertion or a swallowed error is not a fix, unless the check itself was the defect and the answer says why.
```contract
ac: AC-11
ensures:
  E1: "the prompts of a new run for lane attestation, gate verification and fix confirmation contain the question and the rule"
invariants:
  I1: "a run created before this version gets its earlier prompts unchanged"
```
- AC-12: Every new build and review record stores the plugin version beside the tracker version. When the version cannot be read, the field says so and the run still starts.
```contract
ac: AC-12
ensures:
  E1: "a new single-repo build, a new multi-repo build and a new review run each store plugin_version equal to the plugin manifest"
  E2: "an unreadable manifest stores null and does not stop the run"
```
- AC-13: A build's record outlives its worktree. The tracker keeps a copy of the latest tracker file and report in its state folder and names that copy in the run list.
```contract
ac: AC-13
ensures:
  E1: "after creation, after each recorded wave merge, at close and after a recorded decision, the copy equals the current tracker file and, once it exists, the report"
  E2: "after the repo folder is deleted, list_runs still names the copy, and the copy can be read"
  E3: "a copy that cannot be written is reported as an event and never fails the call"
invariants:
  I1: "copies are readable by the user only"
```
- AC-14: The release is consistent. The manifests, marketplace entry, server, lock file, minimum versions in the skills, release notes and docs name one new plugin version and one new review-tracker version, the next free ones at merge time. The docs describe the new sections, tool and script. mod-doctor reports no new finding for the plugin.
```contract
ac: AC-14
ensures:
  E1: "the version test passes with the new numbers"
  E2: "the release notes, the plan and spec format page and the development page describe the new parts in generic words"
  E3: "mod-doctor reports nothing for the plugin that it did not report on the base"
verify: {E2: review, E3: review}
```

## Stakes
- Moves money or ownership: no
- Owner of money, compliance and trust and safety: the operator
- Never acceptable: company-specific text in this public repo (names of employers, products, repos, people, hosts, tickets or pull requests); an existing build record lost or made unreadable; an open build that can no longer be resumed; a build shown as fit for a pull request when it did not converge.
- Routine scale and workflow: one operator, a few builds a day, one to three at a time. Build records of up to about 3 MB. Plans of 1 to 20 steps. Repos with up to a few thousand migrations and about 10 long-lived branches.
- Acceptable to ship and fix later: unclear wording in a skill or report; a table format the check reads too strictly; a missing copy after a full disk; a migration naming scheme the script does not know, as long as it says so.

## Non-goals
- Opening, pushing or merging a pull request from the workflow.
- A git hook in the user's repo.
- Copies of old builds whose worktrees are already gone, and automatic pruning of copies.
- A tool that detects queries or outbound calls in code. The plan states them and reviewers check.
- Any change to how the guard stage records or checks a model.
- A failure table on builds that move no money or ownership.

## Open items
None

## Ambiguity
Score 0%, threshold 10% (source: default). Weight changes: none. The Stakes section was settled by the approval.

## Challenge mode
None ran. The Simplifier question ("text only?") was put as an option in round 1.
