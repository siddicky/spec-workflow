# Harness realign: local proof gate, fixed environment, grounded plans, guardrails after the build
> Status: APPROVED by user on 2026-11-25
> Amended by user on 2026-11-25 (plan review finding F-012): AC-25 is now the integrated scenario; the paid toy build moved to Open items as O-7.
> Narrowed by user on 2026-11-25 (plan review finding F-041, plan decision PD-13): under AC-20, a changed remote ref whose new commit is already in the local clone holds the wave even when it is not a commit of this run.

## Goal

Bring the pipeline back to its purpose: interview, then the best plan the repo's facts allow, then a build that produces working software. Five changes and a set of small fixes, shipped as one release (plugin 0.22.0, tracker 1.26.0):

1. **Local proof gate, unconditional.** The gate that refuses `complete` without a local receipt per acceptance criterion exists, but only when the orchestrator sets it up. The tracker makes it a condition of every build. This is the operator's one gate before a PR: the software must match what the PR and docs claim.
2. **A fixed environment.** Each repo has one environment recipe the operator approves once. One preflight call checks it before any paid lane starts, and proofs count only on a deployment started from it, so the orchestrator no longer builds the environment from judgement on each run.
3. **Grounded plans.** Every spec states whether the work is new or changes existing work, what exists that it must fit, and the limits that apply. Every plan step cites what it builds on, and the reviewer checks both.
4. **Edge-case guardrails after the build.** Property pins (model-checked rules) leave the plan and build stages. A new stage after the build lets the operator pick deferred edge cases and get a model-checked rule for each, before production.
5. **Plan reviews that can end open.** A review whose last allowed cycle fixed everything it found opens its gate.
6. **Small fixes** to defects that are live at HEAD.

## Project state

Existing work. The change is to the spec-workflow plugin itself (three stage skills, spec-flow, the review-tracker MCP server and its `bin/` runners, about 20k lines). It must fit the tracker's current run state files, which open runs depend on, and the receipt and deployment machinery already in place. Limits: one operator; the harness builds itself, on the installed server version, not the checkout; paid lanes cost money per call.

## Fact base

- Codebase: `/Users/siddicky/Projects/spec-workflow`, single repo. Plugin 0.21.0 (`plugins/spec-workflow/.claude-plugin/plugin.json:3`), tracker 1.25.0 (`review-tracker/server/review-tracker.mjs:109`). Paths below are relative to `plugins/spec-workflow/`.
- Research (verified):
  - When a build has `runtime` set, `complete` is refused unless every acceptance criterion, manual verification and unchecked plan step has a receipt from a local deployment on the merged head (verified: `review-tracker/server/impl.mjs:2999-3003`, `1277-1281`). Without `runtime` the requirement is skipped (verified: `impl.mjs:1278`, `2999`).
  - `runtime` and `require_runtime_coverage` are optional parameters of `create_impl_run`; the build skill tells the orchestrator to pass them on every run (verified: `impl.mjs:2538`, `2688`; `skills/spec-ralph/SKILL.md:20-25`).
  - `preflight_impl_run` exists and is a dry run of `create_impl_run` (verified: `impl.mjs:2855-2862`).
  - A local deployment takes a Compose file found in the repo or an inline recipe; when none exists or it is "unsuitable" the skill tells the orchestrator to derive one (verified: `review-tracker/server/orbstack.mjs:239-268`; `skills/spec-ralph/SKILL.md:20`). Nothing stores an approved environment for a repo. Lane setup commands default from lockfiles (verified: `impl.mjs:1105-1116`).
  - The build report writes a free-text "QA receipts" section (verified: `impl.mjs:5785`).
  - No skill mentions greenfield or brownfield (verified: grep over `skills/`, no match).
  - Property pins are present in all three stage skills, the tracker and its tests (verified: grep `property` over `skills/`, `review-tracker/server/`, `review-tracker/test/`; `skills/spec-ralplan/property-checks.md`, `skills/spec-ralplan/scripts/tlc-check.sh`, `review-tracker/test/property-pins.mjs`).
  - A review cycle that adopts a new CRITICAL or MAJOR holds the gate because its fix has had no blind review; at the cycle cap the run closes HELD (verified: `review-tracker/server/review-tracker.mjs:783-798`). Cycles 2 and later already review only the plan's diff, and a fixed and attested finding outside the diff does not hold (verified: `review-tracker.mjs:789-795`; `skills/spec-ralplan/SKILL.md:108`, `161`).
  - 15 plan reviews closed at their cycle cap. Of the nine that stored gate data, five had no unresolved must-fix and only last-cycle fixes unconfirmed; four also had one or two unresolved must-fixes. Their last cycles found 3 to 16 new must-fixes (verified: `~/.local/state/review-tracker/runs-index.json` and each run's `gate_at_close`, read 2026-11-25).
  - Every remote ref change is classed `possible_publication` and holds the wave, whatever the ref (verified: `impl.mjs:1405-1435`).
  - `resolve_task` does not move `task.repros`; merge reproduction rows are added as `static_assertion` with no executed-test rule (verified: `review-tracker/KNOWN-ISSUES.md` "Reproduction handoff" 2 and 3; `impl.mjs:3636-3650`).
  - The gate test writes `merge.runtime_evidence` into build state instead of running a second wave (verified: `review-tracker/test/orbstack.mjs:227-234`).
  - `planRepos` strips underscores from repo aliases (verified: `impl.mjs:614`).
  - `preview_plan.mjs` calls `git rev-parse` with no guard (verified: `skills/spec-flow/scripts/preview_plan.mjs:25`).
  - Tool descriptions still mention `red_first` (verified: `impl.mjs:3676`, `5488`).
  - `error.log` is tracked at the repo root and `.gitignore` lists only `.DS_Store` (verified: `git ls-files error.log`; `.gitignore`).
  - Server floors disagree: spec-flow 1.15.0 (`skills/spec-flow/SKILL.md:59`, `115`, `135`), spec-pr-review 1.20.0 (`skills/spec-pr-review/SKILL.md:16`), spec-ralplan and spec-ralph 1.25.0 (`SKILL.md:20` in each). The only git tag is `v0.5.0`.
  - Already fixed at HEAD, so not in this spec: setup runs in the `_merge` worktree before the baseline and after the merge (verified: `review-tracker/bin/wave-merge.mjs:124-153`, `247-280`); a baseline whose setup failed is not used for delta judging (verified: `impl.mjs:1689`); a step that landed on the base can be closed with `resolve_task` kind `on_base` (verified: 52 uses of `on_base` in `impl.mjs`; run `i-e501d462` was aborted on 2026-11-09 for lack of it).
- Research (unverified):
  - Orchestrator environment mistakes in past runs: an improvised deployment with no recipe (incident 23), services skipped to save time although a recipe existed (65), a missing Playwright browser revision found mid-run (54), attesters without Docker or MySQL access (398), preflight worked around and disclosed afterwards (46), a receipt from a bare SQL query accepted for an app-level claim (26) (`/Users/siddicky/Projects/stack_united/notes/specflow-audit/trace-incidents-all.json`; a model's reading of session digests).
  - 13 of 20 approved plans were approved over a HELD gate; 16 of 29 implement runs aborted; Muse and Grok account for 16 of 19 failed lanes (`/Users/siddicky/Projects/stack_united/notes/specflow-audit/REPORT.md`, `docs/run-data-recommendation.md`). Counts were not recomputed here.
  - `spec-deep-dive` carries a 1.17.0 floor (`docs/run-data-recommendation.md:32`); the grep here did not show its line.
- User:
  - The purpose is interview, ralplan, ralph: working software that is not buggy. Formal verification and the other recent additions pull the build away from the spec and belong after it.
  - Deferred edge cases should not wait for production. After the build, the operator decides which to focus on and guardrails are designed for those.
  - Everything is grounded in proof that has been tested. Plans must be grounded in what exists and in current limits, and must know whether the work is new or existing.
  - The operator's one gate: before a PR ships, the feature is seen built and working locally, with local checks. Working software that matches what the PR or docs claim matters most.
  - The operator saw many orchestrator failures in past builds, in setting up the environment. Tools or guidance are wanted so the orchestrator itself is not the problem.
  - `Yeachan-Heo/gajae-code` (deep-interview, ralplan, ultragoal) is a reference for a successful general implementation, not something to adopt: our needs differ because of the proof requirement.

## Locked decisions

| # | Decision | Round | Why |
|---|---|---|---|
| D-1 | One spec and one release for all six parts | 3, 6 | Operator's choice over separate specs |
| D-2 | Only property pins leave the plan and build. Runtime evidence receipts, reproduction handoff and test-edit review stay | 3 | Receipts are the tested proof the operator wants |
| D-3 | The tracker refuses to create a build unless every acceptance criterion has a proof check or a stated reason it cannot be shown locally. The report opens with a table of criterion against proof. The existing receipt machinery is reused | 7 | The gate exists but is optional at the tracker (`impl.mjs:1278`) |
| D-4 | Each repo has one saved environment recipe the operator approves once: setup commands, the services that must run, required tools, needed local secret files, the base branch. One preflight call checks it end to end before any paid lane starts. A build cannot start without it, skip one of its services or use a different recipe | 6 | The orchestrator rebuilt the environment from judgement on each run |
| D-5 | A proof counts only on a deployment started from the approved recipe | 7 | A proof from a cut-down environment is not proof |
| D-6 | Recipe approval is recorded only by a command the operator runs in the terminal; no orchestrator tool can record it. *(2026-11-26, plugin 0.23.0: an approval may also be recorded by `bin/check-environment.mjs --trial --approve` after a full trial pass of that exact hash, run by `/spec-environment`; no tracker tool records one and a build never does.)* A "cannot be shown locally" reason is asked in session, and every one is listed at the top of the report | 7 | The tracker cannot tell who typed an approval |
| D-7 | The spec states project state and limits; plan steps cite what they build on; the verify reviewer treats a step that ignores a stated limit or cites code that does not exist as a must-fix | 4 | Plans must be grounded in what exists |
| D-8 | A new stage after the build, offered at spec-flow's final brief: the operator picks deferred edge cases, the stage designs and runs a model-checked rule for each. A failure becomes a small fix spec; shipping stays the operator's call | 4 | Guardrails after the build, operator-led |
| D-9 | At the cycle cap, a must-fix found in the last cycle that is fixed and attested FIXED by a lane other than its author does not hold the gate; it is listed at approval as not blind-reviewed. An unfixed or unattested must-fix still holds | 5, 7 | Would have opened 5 of the 9 past held reviews with gate data |
| D-10 | A remote ref change holds the wave only when the ref is under `spec-ralph/<slug>-<run8>` or points at a commit of this run. Any other change is a warning in the report | 1 | A teammate's push should not stop a build |
| D-11 | Pins stay disabled on gate runs; the known issue stays | 2 | Deliberate: the pin route has no receipt validation; opening it is a feature |
| D-12 | Plugin 0.22.0, tracker 1.26.0; every skill floor and spec-flow's preflight move to 1.26.0 | 2 | Behaviour changes, and no skill may run against an older server |
| D-13 | Never acceptable: a gate or close that reports pass or complete when a check did not run or failed. Everything else ships as a known issue | 1 | Stakes |
| D-14 | Acceptance: a test per part in the tracker's suite that fails today, plus one real build in `spec-ralph-toy` (after the amendment: as release acceptance, O-7) | 5 | Applies the operator's own gate to this work |
| D-15 | Not in scope: setup in `_merge`, baseline after dependency install, refusing a poisoned baseline, a close-as-landed path | verified | Already handled at HEAD (Fact base) |

## Alternatives considered

| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Live defects only (the recommendation's steps 1-3 plus five small bugs) | Cheapest and lowest risk, but leaves the optional proof gate, the improvised environment, ungrounded plans and in-build guardrails as they are | Superseded: the operator redirected to the pipeline's purpose after round 2 | 1 |
| Adopt the reference implementation's workflow | Proven and general, but it has no requirement that findings and completion rest on tested local proof | Rejected by the operator | user |
| Restructure spec, small fixes as a separate light spec | Two reviews; the trivial fixes would ship sooner and the plan would be smaller | Rejected: operator chose one spec | 3 |
| Move pins out now, add the after-build stage in a follow-up (smallest version) | Smaller spec, but no model checking exists anywhere until the follow-up ships | Rejected | 4 |
| Leave the proof requirement in skill text; add only the table and the recipe | No new refusal at creation, but a run created without runtime checks still closes complete with no local run | Rejected | 7 |
| Also have the plan review confirm each proof check exercises its behaviour | Addresses receipts that proved less than claimed (incident 26), but adds a review duty and cost to every plan | Not chosen; noted in Open items | 7 |
| Preflight check only, no saved recipe | Cheaper, but the orchestrator still decides what the environment is when the repo does not say | Rejected | 6 |
| Environment guidance in skill text only | Fastest to ship, but it relies on the orchestrator following text, which is what failed | Rejected | 6 |
| Operator-run command for every "cannot be shown" reason as well | Strictest, but one manual step per unprovable criterion | Rejected | 7 |
| Last cycle may not add findings; new ones are listed unfixed | Opens more reviews, but a plan can be approved with a known unfixed must-fix | Rejected | 7 |
| Consensus or stop: a plan at the cap without agreement cannot be built | Strictest gate, but removes the override and stalls plans on one disputed finding | Rejected | 5 |
| Full ralplan rework (a role per provider, quota detection, backups) in this spec | Addresses multi-provider reliability and non-converging reviews, but roughly doubles the spec | Deferred to the next spec | 3 |
| Open pins on gate runs with receipt validation | Closes a known issue, but it is a new feature on the FIXED attestation path | Rejected | 2 |

## Unconfirmed assumptions

- U-1: A proof check is an existing `runtime.checks` entry or `runtime.manual_checks` procedure. A stated reason is a new per-criterion field on the run.
- U-2: The recipe is a file under the repo's `.spec-ralph/` directory. Its approval is a record of the file's hash, written by a new `bin/` command. A changed file is unapproved until the command is run again. The recipe names secret files by path and never holds their contents.
- U-3: A recipe always lists at least one service. A repo with no services of its own lists one container that runs its commands.
- U-4: The preflight is the existing `preflight_impl_run`, extended to run the recipe's setup commands, start its services and check its tools and secret files.
- U-5: Migration. A run opened before 1.26.0 resumes under its old rules. A plan approved before 1.26.0 can be built, but the build needs an approved recipe and proof checks like any other; its missing `Builds on:` lines are warnings, not problems. Light builds and workspace builds follow the same rules; a workspace build needs an approved recipe in every repo its plan changes.
- U-6: Review runs that deploy (plan reviews, PR reviews, deep dives) use the approved recipe when the repo has one and behave as today when it has none.
- U-7: An unattended build that lacks a proof stops for the operator instead of closing `complete`.
- U-8: `create_impl_run` refuses a plan that carries a property pin, with a message that points to the after-build stage.
- U-9: The after-build stage reuses `skills/spec-ralplan/property-checks.md` and `scripts/tlc-check.sh`, moved under the new stage's skill. It is named `spec-guard` and writes `.claude/specs/<slug>.guards.md`.
- U-10: Plan steps cite what they build on with a `Builds on:` line: existing paths, or `nothing (new)`.

## Acceptance criteria

**Local proof gate**

- AC-1: `create_impl_run` without `runtime` is refused, with or without `--light`, single-repo or workspace. Fails today: the run is created and can close `complete` with no local run.
- AC-2: `create_impl_run` where an acceptance criterion has no proof check and no stated reason is refused, and the error names those criteria, whether or not `require_runtime_coverage` is passed. Fails today: refused only when the flag is true.
- AC-3: The build report opens with a table of every acceptance criterion and its proof (receipt id and the revision it ran on) or its stated reason, and the reasons are also listed together above the table. Fails today: a free-text "QA receipts" section.
- AC-4: A receipt from a deployment that was not started from the approved recipe does not satisfy the `complete` check, and the error says so. Fails today: any deployment's receipt counts.

**Environment**

- AC-5: `create_impl_run` on a repo with no approved recipe is refused, and the error names the approval command. Fails today: the run is created with lockfile defaults.
- AC-6: The approval command, run in a terminal, records the recipe file's hash. No tracker tool accepts a parameter that records or replaces an approval (absence check over the tool schemas). A recipe file whose content no longer matches its recorded hash is unapproved for AC-4, AC-5, AC-7 and AC-8. Fails today: no such record.
- AC-7: `preflight_impl_run`, given an approved recipe, runs its setup commands on the base, starts every service it lists, checks each required tool and each named secret file, and returns one list of what is missing or failed. With a required tool missing, or a service that does not come up, it reports that item and `create_impl_run` with the same arguments is refused. Fails today: a missing browser or service is found mid-run.
- AC-8: `start_deployment` for a run whose repo has an approved recipe refuses an inline recipe or Compose file that differs from it, and refuses to start with a listed service left out. Fails today: any recipe is accepted.

**Grounded plans**

- AC-9: The spec template has a `## Project state` section (new or existing work; what exists that the change must fit; limits). spec-interview treats it as a weight-3 entity and does not offer a spec for approval while it is empty. Cannot fail as a test on today's code: skill text; checked by reading the skill and in AC-25's run.
- AC-10: `preview_plan.mjs` and `create_impl_run` report a plan problem for a `Builds on:` path that neither exists at the base nor is declared in the `Files:` line of a step this one depends on, and a warning for a step with no `Builds on:` line. spec-ralplan does not offer a plan for approval while that warning stands. Fails today: neither is reported.
- AC-11: The verify lane's prompt skeleton tells the reviewer to check each step against the spec's `## Project state`, and to report a step that ignores a stated limit or cites code that does not exist as a must-fix rated EXPECTED. Fails today: the skeleton has no such section.

**Guardrails after the build**

- AC-12: spec-interview no longer offers a property pin, and spec-ralplan no longer writes `.claude/specs/<slug>.model/` or a seam criterion. Cannot fail as a test on today's code: skill text; checked by reading the skills (absence of the instructions).
- AC-13: `create_impl_run` on a plan that carries a property pin is refused with a message naming the after-build stage. Fails today: the run is created.
- AC-14: For a run created at 1.26.0 or later, no wave merge or wave gate runs a property check, and a change to a former bound file does not pause the run. Fails today.
- AC-15: The new stage, given a build closed `complete` and one or more entries of `.claude/specs/<slug>.known-issues.md`, writes a rule and its bounds for each, runs the model checker, and records per entry either a pass or the failing trace in `.claude/specs/<slug>.guards.md`. A fixture with a known-broken rule yields a failing trace; the same fixture with the fix yields a pass. Fails today: no such stage.
- AC-16: After the stage, each chosen entry's status in the known-issues file reads `guarded <date>` or `guard failed <date>: <fix spec slug>`. Fails today.
- AC-17: spec-flow's stage table lists the stage after stage 3, its final brief lists the deferred edge cases and offers the stage, and the stage starts only on the operator's Go. Cannot fail as a test on today's code: skill text; checked in AC-25's run.

**Plan reviews**

- AC-18: In a diff-scoped review at its cycle cap, where every must-fix found in the last cycle is fixed and attested FIXED by a lane other than its author and nothing else is unresolved, `gate_status` reports OPEN and lists those findings as not blind-reviewed for the approval record. Fails today: it reports HELD.
- AC-19: In the same review with one such must-fix unfixed, or attested only by its author, `gate_status` reports HELD. Before the cap, a cycle that adopts a new must-fix still calls for a confirmation cycle. Both pass today; kept as the regression checks for AC-18.

**Small fixes**

- AC-20: A remote ref change on a ref outside `spec-ralph/<slug>-<run8>` that does not point at a commit of this run opens no hold and appears as a warning in the report. Fails today: it holds the wave.
- AC-21: A change on a ref under `spec-ralph/<slug>-<run8>`, or one pointing at a commit of this run, still holds the wave, and an unavailable remote is still classed `verification_unavailable`. Passes today; regression check for AC-20.
- AC-22: `resolve_task` hands a closed task's reproductions to its replacement, and the replacement's executor receives them. Fails today.
- AC-23: A merge reproduction row whose command exits 0 without running a test fails. Fails today: it passes.
- AC-24: Each of these holds:
  - `planRepos("## Repos\n- admin_v2: ...")` returns `["admin_v2"]` (fails today: `["adminv2"]`);
  - `preview_plan.mjs <plan>` outside a git repo exits non-zero with a one-line message and no stack trace (fails today: uncaught exception);
  - no tool description mentions `red_first` (absence check);
  - `error.log` is untracked and ignored (absence check);
  - `plugin.json` reads 0.22.0, `SERVER_VERSION` reads 1.26.0, and every skill's stated server floor, spec-flow's preflight included, reads 1.26.0 (fails today);
  - the gate test in `test/orbstack.mjs` reaches its finding-check receipt through a real second wave and no longer writes `runtime_evidence` into build state (a test refactor: it cannot fail on today's code; checked by absence of the direct write);
  - `review-tracker/KNOWN-ISSUES.md` no longer lists the entries this spec fixes, and the README has release notes for 0.22.0 / 1.26.0.

**End to end**

- AC-25: An integrated scenario in the tracker's own suite, with scripted lanes and a stand-in for Docker, walks one small plan through the new rules: creation is refused until the repo's recipe is approved; the preflight passes; the plan's steps have `Builds on:`; the build closes `complete` only with a receipt per criterion from the recipe's deployment; the report opens with the proof table. Fails today: none of these rules exist.

## Stakes

- Never acceptable: a gate or close that reports pass or complete when a check did not run or failed. That includes `complete` without local proof, a proof credited to an environment other than the approved one, an approval the operator did not give being recorded as theirs, and a relaxed remote-ref rule that hides a push made from this run's own branches or commits.
- Routine scale and workflow: one operator; a few plan reviews and builds a day; plans of 1 to 17 steps, two or three lanes per wave; teammates push to the same remotes while builds run; several repos, each with its own services.
- Acceptable to ship and fix later: a spurious hold, a wrong warning, a manual retry, a guard stage run that has to be repeated, a preflight that reports a tool missing which is present, a recipe that has to be approved again after an edit that changed nothing material.

## Non-goals

- Reworking ralplan's review beyond D-9: a role per provider, quota and balance detection, backups for Muse and Grok lanes, reviews that keep finding new must-fixes in their last cycle. Next spec.
- Reviewing whether each proof check exercises its behaviour (Alternatives, round 7).
- Tracker refusal friction (receipt rules, error text, `submit_review` schema, oversized tool results).
- Moving runtime evidence receipts, reproduction handoff or test-edit review out of the build.
- Opening property pins on gate runs.
- The property-pin pilot and pin hardening from `docs/run-data-recommendation.md` step 4; reconsidered once the after-build stage exists.
- Lane tool and sandbox mismatches (an attester without Docker access, a lane with Write disabled) beyond what the preflight reports.
- Automatic cleanup of leftover worktrees and repo claims; enforcing the Go checkpoint in the server.
- Adopting the reference implementation's workflow or state model.

## Open items

- O-1: The git tag `v0.22.0` is the operator's step after the integration branch is merged; the build does not tag.
- O-2: The harness under change builds itself. This spec's own build runs on the installed 1.25.0 server under today's rules, so the new gate and rules take effect only after the plugin is reinstalled and a new session started. O-7 needs that.
- O-3: U-1 to U-10 are assumptions for the plan review to confirm or the operator to correct at approval.
- O-4: D-9 removes the blind review of last-cycle fixes at the cap. Those fixes are attested, not reviewed blind; the approval record must say so. Four of the nine past held reviews would still have ended held, and last cycles kept finding new must-fixes: reviews that do not converge are left to the next spec.
- O-5: The proof gate trusts each check the plan defines. A check that proves less than its criterion claims (incident 26) passes it. Not addressed here.
- O-7: Release acceptance, by the operator after the integration branch is merged and a new session has loaded 1.26.0 (was AC-25 until the amendment): one real build of a small plan in `/Users/siddicky/Projects/spec-ralph-toy`, with paid lanes. Expected: refused until the operator has approved the toy repo's recipe with the command; the preflight passes; the spec has `## Project state` and the plan's steps have `Builds on:`; `complete` only with a receipt per criterion from the recipe's deployment; the report opens with the proof table; the final brief offers the after-build stage. It cannot run inside this spec's own build.
- O-6: This spec has six parts and 25 criteria. spec-flow's step-size warnings may ask for the plan to be split by part; the operator chose one spec knowing that.

## Ambiguity

| # | Entity | W | State | Basis |
|---|---|---|---|---|
| 1 | Scope | 3 | Locked | rounds 1, 3, 6 |
| 2 | Approach | 3 | Locked | rounds 2, 3; alternatives weighed |
| 3 | Current state of each defect | 3 | Locked | verified lines in Fact base |
| 4 | Acceptance | 3 | Locked | round 5 |
| 5 | Remote-ref policy | 2 | Locked | round 1 |
| 6 | Tracker defect fix shapes | 2 | Locked | KNOWN-ISSUES fixes, verified |
| 7 | Versions | 2 | Locked | round 2 |
| 8 | Property pin placement | 2 | Locked | rounds 3, 4 |
| 9 | Stakes | 2 | Locked | round 1 |
| 10 | Slug | 1 | Locked | this file |
| 11 | Proof gate | 3 | Locked | rounds 4, 7 |
| 12 | Grounding | 3 | Locked | round 4 |
| 13 | After-build stage | 3 | Locked | round 4 |
| 14 | Cap rule | 2 | Locked | rounds 5, 7 |
| 15 | Environment | 3 | Locked | round 6 |
| 16 | Operator sign-off | 2 | Locked | round 7 |
| 17 | Migration | 2 | Assumed | U-5, U-6 |
| 18 | Recipe format and location | 2 | Assumed | U-2, U-3 |
| 19 | Stage name and file formats | 1 | Assumed | U-9, U-10 |

Score 5.7% (2.5 of 44), threshold 10% (source: default). Weight changes: none to entities 1-10 from round 1. Entities 11-19 were added when the operator redirected the idea after round 2 and added environment setup before approval; they are new scope, not dilution.

## Challenge mode

Simplifier, round 4: "move pins out now, add the stage later" was offered as the smallest version and rejected (Alternatives considered).
