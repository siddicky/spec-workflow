# Plan: EDGE findings stay known issues; lanes stop on plan drift
> Status: APPROVED by user on 2026-12-18 (override: gate HELD at the 1-cycle cap; 14 fixes unconfirmed, see Review record)

Spec: `/Users/siddicky/Projects/spec-workflow/.claude/specs/plan-adherence-edge-ki.md` (APPROVED by user on 2026-12-18).

## Context

ADS-366 (artist-studio build `i-b4fa6e0a`) spent 11 iterations on task T-1. The attester kept 8 reproductions as checks. Every one was rated `REALISM: EDGE`, and each was kept only because it cited `STAKES`: today an EDGE block is filed as a note "unless it cites STAKES" (`impl.mjs:1945`, `:5674-5676`). The executor answered those checks by building packet counting where the plan named `masterBox()`. It also changed the pinned P-4.11 test. Nothing stopped the lane: the attester was never asked whether the diff followed the plan's design.

This plan adds one run flag, `plan_adherence` (set at `create_impl_run`, frozen on resume, copied to the build's gate run). When the flag is on:

1. An attester REPRO block rated EDGE is filed as a note whatever it cites. A STAKES-citing one is marked `cites_stakes` (D1).
2. At the wave gate, an EDGE finding with `scope_kind: stakes` may be recorded MINOR `[EDGE]` with `downgrade_evidence`, or deferred as a known issue. Gate defects keep today's protection (D2).
3. The attester must give a `PLAN: FOLLOWS` or `PLAN: DEVIATES — <what>` line (D3). DEVIATES holds the lane in the new lane status `held` (D4).
4. A missing PLAN line triggers one re-attest. A second miss holds the lane (D8).
5. A new tool, `answer_plan_hold`, takes one of three answers from the operator (D5).
6. The dispatcher pauses the run on a hold, and headless decider sessions are denied the tool (D6).

Runs without the flag behave exactly as today (D7). Spec-ralph passes `plan_adherence: true` on every new build.

The `feedback-fix-known-issues` memory in the stack_united project is narrowed by hand after merge (D10). It is not a step here.

## Load-bearing assumptions
- **Existing tools take no `auto` argument.** `--auto` is a run audit flag (`impl.mjs:4486`); tool calls do not carry it. So "auto never answers a hold" (spec AC-9, Stakes) is enforced in four places. First, `answer_plan_hold` itself declares `auto` and refuses `auto: true` (step 5, P-7.5). Second, it is never mechanical, so the dispatcher stops on it. Third, the decider's `DENIED_TOOLS` blocks the tool in headless sessions. Fourth, spec-ralph and spec-flow list it among the stops `--auto` never answers. Falsified if a mechanical path can reach `answer_plan_hold`: P-6.2 and P-9.1/P-9.2 check that.
- **The gate run can read the flag from its own state.** `review-tracker.mjs` reconciles gate reviews without loading the build, so step 1 copies the flag into the gate run's state at creation. Falsified if `open_wave_gate` reuses a gate run created before the flag: the flag is fixed at build creation and the gate run is created by the same build, so this cannot happen on a new run.
- **The attester sees the step's named design.** The attest prompt already carries the plan step text and pins (ADS-366 `L-1/attest-1.prompt.md:6` onward). The PLAN line asks for a judgement on text the attester already has; it adds no new input.
- **Indirect consumers of a new lane status.** `held` is new. Readers that switch on lane status are the impl_status hints (`impl.mjs:9185-9230`), wave readiness (`:5002`, `:10722`), `reproRetirementOpen` (`:10118-10121`), the dispatcher's `laneWorking` (`dispatch.mjs:299`, running only) and `set_run_executor` repin (`:9963`). Step 4 treats `held` as open for wave readiness and not active for liveness. Each reader is checked in step 4's test (P-6.2).

## Research bases
| Repo | Ref | Commit |
|---|---|---|
| repo | origin/main | 71621780d5419f0c5090c61e7ebae18ba1ef2bbd |

(`origin/main` is one commit ahead of the local checkout. That commit touches only `openwiki/`; `plugins/` is identical, so line citations hold for both.)

## Service status
| Service | Status | Operator's answer | Evidence | Depends on it |
|---|---|---|---|---|
| Claude Code CLI `--disallowedTools` enforcement (the decider's headless sessions) | in service | Sid, 2026-12-18: "In service" | `plugins/spec-workflow/review-tracker/bin/decider.mjs:41-42` already denies `AskUserQuestion` and `git push` through it | Step 6 (P-9.2); the server-side refusal (P-7.5) and the dispatcher stop (P-9.1) do not depend on it |

No other step depends on a service: every other change is in the local review-tracker server, its bin scripts and skill text.

## Stakes
- Never acceptable:
  - An EXPECTED reproduction filed as a note under the new rule, or one citing an AC or pin filed as a note when today's rules keep it as a check.
  - A `PLAN: DEVIATES` verdict that lets the lane continue (next iteration or `done`) without an operator answer.
  - `--auto`, the unattended dispatcher or a headless session answering a hold.
  - The defaults: money moved wrongly, data lost or corrupted, a security or privacy exposure, anything that cannot be undone.
- Routine scale and workflow: one operator (Sid); a handful of builds a week, 1-10 tasks each, up to 5 iterations per lane; attesters are Codex or Claude; most runs attended, some unattended.
- Acceptable to ship and fix later: an attester that says FOLLOWS on a drifted diff (a missed hold) or DEVIATES on a faithful one (an extra question); wording of the hold prompt; report formatting.

## Steps

All paths are relative to the repo root. `RT` below means `plugins/spec-workflow/review-tracker`, written out in full in every `Files:` and `Builds on:` line.

### Step 1. The `plan_adherence` run flag, version and capability
Depends on: none
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/.claude-plugin/plugin.json`, `plugins/spec-workflow/.antigravity-plugin/plugin.json`, `plugins/spec-workflow/.codex-plugin/plugin.json`, `plugins/spec-workflow/plugin.json`, `.claude-plugin/marketplace.json`, `plugins/spec-workflow/review-tracker/test/release.test.mjs`, `plugins/spec-workflow/review-tracker/test/reach-f034-replay.test.mjs`, `plugins/spec-workflow/review-tracker/test/monotonic-review-tracker.test.mjs`, `plugins/spec-workflow/review-tracker/test/plan-adherence-flag.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (create_impl_run schema :4405-4410, param checks :4486-4490, cfg :4572, state :4113, summary :3600, gate run creation :8630-8640), `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (SERVER_VERSION :112, capabilities :5560-5575, gate_for :316), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs` (createNewRulesBuild :177-195)

- `create_impl_run` accepts `plan_adherence` (boolean, default false). It refuses a non-boolean with `plan_adherence must be a boolean`. On resume the stored value is kept and the parameter is ignored, as for `monotonic_gate`.
- The state stores `plan_adherence: true` only when it was passed true. The `create_impl_run` result, `impl_status` and the report's settings list echo `plan_adherence: true|false`.
- The gate run that `open_wave_gate` creates for a flagged build stores `plan_adherence: true` in its own state, so `review-tracker.mjs` can read it without loading the build.
- `SERVER_VERSION` becomes `1.32.0`. `capabilities` gains `"plan_adherence"`. The plugin version becomes `0.32.0` in every manifest that carries it: `plugins/spec-workflow/.claude-plugin/plugin.json`, `.antigravity-plugin/plugin.json`, `.codex-plugin/plugin.json`, `plugins/spec-workflow/plugin.json` and the marketplace entry. The existing tests that pin the version literals (`test/release.test.mjs:87-99`, `test/reach-f034-replay.test.mjs:262-266`, `test/monotonic-review-tracker.test.mjs:113`) are updated to 0.32.0 / 1.32.0 and run as Verification bullets.

Acceptance condition: a build created with `plan_adherence: true` reports it in the creation result, in `impl_status` and in its gate run's state. One created without it reports `false`, and a resume does not change it.
Falsifying example: a server that drops the parameter (`impl_status.plan_adherence` is `false` after `create_impl_run {plan_adherence: true}`) fails P-1.1.

### Step 2. EDGE blocks that cite STAKES are notes on flagged runs
Depends on: step 1
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/plan-adherence-edge-notes.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (REALISM_RULE :1945, reproCitePrompt :1948-1971, reproStakesPrompt :1975-1990, repro filing :5664-5790 with isEdge :5676 and the blocked list :5780, record_lane_attest finish :7478-7600), `plugins/spec-workflow/review-tracker/test/build-loop-realism.test.mjs` (fixture and drivers :1-60, P-2.3 :226), `plugins/spec-workflow/review-tracker/test/helpers/realign.mjs`

On a run with `plan_adherence: true`:
- `isEdge(b)` is true for every block whose REALISM rating is EDGE, STAKES-citing ones included. The STAKES exception stays on unflagged runs.
- The filed note keeps its trigger and signal, as today's EDGE notes do. A note filed from a STAKES-citing block also carries `cites_stakes: true` and the quoted Stakes words.
- A filed STAKES-citing EDGE block is not listed under "blocked: it cites STAKES and was not stored" (`:5780`).
- The report's "Filed as notes" section marks such notes `(cites Stakes)`. So does the close-time known-issue offer: `close_impl_run`'s filed notes carry `cites_stakes`.
- The attest prompt's REALISM rule drops "unless it cites STAKES". The no-AC prompt line (`:1984`) reads: "A block that cites STAKES and quotes words that stand in a Stakes line below is a check when it is EXPECTED; an EDGE one is filed as a note."
- EXPECTED blocks, blocks citing an AC or pin, and blocks without a REALISM line (counted as EXPECTED) keep today's handling.
- The existing notes-only closing rule applies unchanged: a PARTIAL whose every block was filed, with no PROBLEM flag, closes the task `done` with `accepted_on_notes`.

The tests run on a build created the way spec-ralph creates one today (`createNewRulesBuild` with its default runtime and the fake docker, so `repro_container` is on and `monotonic_gate: true`), not on the historical fixture that turns the container off. They assert stored-versus-filed (`task.repros` and `task.repro_notes`), never a fixed reproduction status string. AC-3's resume case lives in the same file and resumes a real run (second `create_impl_run` on the same plan and repo, which returns `resumed: true`). The test replays the ADS-366 shape: a PARTIAL attestation whose two REPRO blocks both read `REALISM: EDGE — trigger: ...; signal: ...` and `CITES: STAKES — "<words from the fixture plan's Never-acceptable line>"`.

Acceptance condition: on a flagged run that replay stores no reproduction, files two `cites_stakes` notes and closes the task `done`. An unflagged run stores both as reproductions, as today.
Falsifying example: leaving `isEdge` unchanged keeps both blocks in `task.repros` on the flagged run, so the task is not done and P-1.1 fails.

### Step 3. The gate lets an EDGE stakes finding be recorded MINOR on flagged builds
Depends on: step 1
Files: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`, `plugins/spec-workflow/review-tracker/server/prompts.mjs`, `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/plan-adherence-gate-edge.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/review-tracker.mjs` (mapResolution :3403-3428, reconcileOne :3432-3460, structured finding checks :3250-3262, reconcile_review :3463-3520), `plugins/spec-workflow/review-tracker/server/prompts.mjs` (finding fields :39, fix-lock lines :150-157), `plugins/spec-workflow/review-tracker/server/gate-model.mjs` (capOf :290-296)

On a review run whose state has `plan_adherence: true` (only gate runs of flagged builds have it):
- In `mapResolution`, a structured finding with `scope_kind: "stakes"` and `realism: "EDGE"` may map to a lower ledger severity when the resolution carries `downgrade_evidence`. Today's refusal `is a stakes finding: it keeps its ... severity at any realism` stays for EXPECTED or unrated stakes findings, and on every unflagged run.
- In `reconcileOne`, such a finding may be `deferred` with `downgrade_evidence` (both the monotonic and the CRITICAL/MAJOR branch). It is listed under `retained_risks` like any downgraded finding.
- A `gate_defect: true` finding is refused exactly as today. The structured contract already refuses one rated EDGE (`:3258`).
- **Known-issue linkage.** `knownIssueEligible` (`impl.mjs:10296-10297`), used by `record_build_known_issue` and `eligible_known_issues` (`:9529`), today refuses any root with `scope_kind` requirement or stakes. On a flagged build it also accepts an ADOPTED, non-must-fix root with `scope_kind: "stakes"` whose ledger severity is MINOR or NOTE and whose report was downgraded with `downgrade_evidence` (realism EDGE), and never a `gate_defect` root. Unflagged builds keep today's rule. On a monotonic gate a stakes report maps only onto a stakes ledger entry (`review-tracker.mjs:3310-3312`), so this is the path the downgraded finding takes.
- The gate-stage skeleton text for a flagged gate run says that an EDGE finding with `scope_kind: stakes` is reported at its severity, and that the orchestrator records it MINOR `[EDGE]` as a known issue. In the fix-lock lines (`prompts.mjs:154-156`), "findings with scope_kind: stakes" becomes "EXPECTED findings with scope_kind: stakes". The text is rendered only when the run is flagged (a `planAdherence` option on the skeleton builder, passed by the gate creation path in step 1's state).

Acceptance condition: on a flagged gate run, a lane's MAJOR `scope_kind: stakes`, `realism: EDGE` finding reconciles onto a MINOR ledger entry with downgrade evidence, does not hold the gate, and once adopted is accepted by `record_build_known_issue` and listed by `eligible_known_issues`. The same finding rated EXPECTED is refused. Both are refused on an unflagged run.
Falsifying example: keeping the unconditional stakes refusal makes the flagged downgrade throw `is a stakes finding`, failing P-4.1.

### Step 4. The PLAN line, its re-attest and the held lane
Depends on: step 2
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/server/orchestration.mjs`, `plugins/spec-workflow/review-tracker/test/plan-adherence-hold.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (LANE_ACTIVE :83, OPEN_TASK and the active task status :85 and :6599, reset_lane :10027-10090, resolve_task :10444-10495, assign_lane_attest :7098-7300 with the prompt :7205-7250, record_lane_attest :7342-7600 with needs_reattest :7380-7398 and lane status :7568-7575, impl_status next hints :9185-9230, wave readiness :5002 and :10722), `plugins/spec-workflow/review-tracker/server/orchestration.mjs` (IMPL_TOOLS / IMPL_TOOL_RES :355-363, nextActions :438-477)

On a run with `plan_adherence: true`:
- **Prompt.** `assign_lane_attest` adds a `## Plan adherence` section before the output contract. It tells the attester to compare the diff with this step's text and its pins, and to end with one line before the ATTEST line: `PLAN: FOLLOWS` when the diff uses the design the step names (its functions, mechanisms and files) and every test keeps each pin's expected values; otherwise `PLAN: DEVIATES — <the named design or pin value, and what the diff does instead>`. A design the step does not name, or a pinned expected value changed in a test, is DEVIATES whatever the ATTEST verdict.
- **Parse.** `record_lane_attest` reads the PLAN line outside fenced REPRO blocks, as it reads FLAG lines. Pattern: `^PLAN:\s*(FOLLOWS|DEVIATES)\b\s*(?:[—–:-]+\s*)?(.*)$`, case-insensitive, last line wins. DEVIATES with empty text counts as DEVIATES with the reason `no detail given`.
- **Missing line.** The first attestation of a head without a PLAN line is not recorded. It returns `needs_reattest: true` with `missing_plan_line: true`, the same way unanswered flags do, and both can be listed together. The second miss on the same head is recorded and holds the lane with the reason `the attester gave no PLAN line twice on <head>`.
- **Hold.** After the verdict, reproductions and notes are recorded as today, a DEVIATES line (or a second miss) sets `lane.status = "held"`, whatever the stance (FIXED, PARTIAL and NOT-FIXED). The task stays `active`. The lane stores `plan_hold: {reason, by, head, stance, would: <"done"|"checking"|"returned">, at}`, where `would` is the status today's branch would have set. The task is not marked done, no regression checks are added and the iteration counter is unchanged. The hold is decided before the close-only writes of a notes-only or unconfirmed PARTIAL (`accepted_on_notes`, `accepted_on_unconfirmed`, converged notes): on a held lane those are kept in `plan_hold.pending_close` and written only if the operator answers `accept_deviation` (step 5). The result returns `lane_status: "held"`, `plan_hold` and `next: "answer_plan_hold <lane> (operator decision)"`.
- **While held.** `held` is not added to `LANE_ACTIVE` (it has no process, so liveness and `interrupted` detection skip it). Every tool that could move the lane or close its task without an answer refuses it with `lane L-n is held for an operator decision: answer_plan_hold`: `assign_lane_iteration`, `assign_lane_attest`, `reset_lane`, and `resolve_task` (every kind) on the held lane's task. The wave cannot merge or close past it: a held lane counts as open wherever `checking` does for wave readiness (`:5002`, `:10722`), so `route_wave` and `assign_wave_merge` are not offered while it is held. `reproRetirementOpen` treats `held` like `checking`. `impl_status.next[]` carries `answer_plan_hold L-n (operator decision: <reason>)`.
- **Next actions.** `orchestration.mjs` adds `answer_plan_hold` to `IMPL_TOOLS`, and never to `MECHANICAL_TOOLS`. So `next_actions` carries `{tool: "answer_plan_hold", args: {run_id, lane_id}, mechanical: false}`.
- Unflagged runs never ask for or parse a PLAN line, and never hold.

Acceptance condition: on a flagged run, an attestation `PLAN: DEVIATES — packet counting instead of masterBox()` with `ATTEST T-1: FIXED` leaves the lane `held` and the task `active`. `next_actions` names a non-mechanical `answer_plan_hold`, and `assign_lane_iteration` is refused. A missing PLAN line re-attests once, then holds.
Falsifying example: parsing the line but keeping today's status branch marks T-1 `done` on the FIXED verdict, failing P-6.1.

### Step 5. `answer_plan_hold`: the operator's three answers
Depends on: step 4
Files: `plugins/spec-workflow/review-tracker/server/impl.mjs`, `plugins/spec-workflow/review-tracker/test/plan-adherence-answer.test.mjs`
Builds on: `plugins/spec-workflow/review-tracker/server/impl.mjs` (decisionFields :10108-10111, approve_protected_edit :10173-10200 as the pattern, lanePrompt :5430-5470, operator_notes on assign_lane_iteration :6545-6555, record_lane_attest status branch :7560-7580, addRegressionChecks, the report writer :10540-10640)

The new tool `answer_plan_hold {run_id, lane_id, answer: "back_to_plan"|"accept_deviation"|"return_task", reason, decision_ref}` works only on a `held` lane of an open run. `reason` and `decision_ref` are required strings: the operator's words and where they were given. Answers:
- **back_to_plan**: `task.plan_guidance` gets `{from_lane, head, deviates: <the stored reason>, reason, decision_ref, at}`. The lane goes to `checking`, or to `returned` (task `returned`, `last_branch` kept) when it is at `lane_iter_cap`. Every later iteration prompt of the task, on this or a new lane, gets a `## Return to the plan` section until the task is done. The section quotes the DEVIATES text and the operator's reason, and says: "Use the design this step names and restore each pin's expected values in the tests; do not keep the deviation."
- **accept_deviation**: `task.accepted_deviations[]` gets `{lane, head, deviates, reason, decision_ref, at}`. The lane then takes the status in `plan_hold.would`: `done` (task done and `addRegressionChecks`, as a FIXED verdict does today), `checking` or `returned`. A later DEVIATES on the same task holds again: acceptance covers that head only.
- **return_task**: the lane goes `returned` and the task `returned` with `last_branch` kept, as at the iteration cap. The note reads `returned by the operator after a plan hold`.
- Each answer is pushed to `lane.history` and to the task's notes, and `plan_hold` is cleared. The report gains a "Plan holds" section: lane, head, the DEVIATES text, the answer, the reason and the decision ref. `close_impl_run` returns `plan_holds` with the same rows.
- It refuses a lane that is not `held` (`lane L-n is not held`), an unknown answer, and a closed run. It refuses a call that carries `auto: true` with `a plan hold is answered by the operator, never under --auto`, before any change (the schema declares `auto` so the refusal is explicit rather than an ignored extra property).
- It works on a paused run (the dispatcher pauses on a hold). Answering does not unpause: the result's `next` names `unpause_impl_run` when the run is paused, and the operator unpauses once the answer is in.

Acceptance condition: each of the three answers moves a held lane as described and appears in the report's "Plan holds" section. back_to_plan's next iteration prompt quotes the DEVIATES text.
Falsifying example: an accept_deviation that always sets `checking` leaves a FIXED-held task open, failing P-7.2.

### Step 6. The dispatcher pauses on a hold; decider sessions cannot answer it
Depends on: step 4
Files: `plugins/spec-workflow/review-tracker/bin/dispatch.mjs`, `plugins/spec-workflow/review-tracker/bin/decider.mjs`, `plugins/spec-workflow/review-tracker/test/dispatch.mjs`
Builds on: `plugins/spec-workflow/review-tracker/bin/dispatch.mjs` (kindOf :250-261, operatorOnly :265-270, decide :304-325, the no-progress pause :505-520, main loop), `plugins/spec-workflow/review-tracker/bin/decider.mjs` (ALLOWED_TOOLS / DENIED_TOOLS :41-42), `plugins/spec-workflow/review-tracker/test/dispatch.mjs` (scenario filter :79-82, exit :1035-1040)

- `kindOf` maps `answer_plan_hold` to kind `plan_hold`. `operatorOnly` returns `a lane is held for a plan decision: only the operator answers it` for that kind. So `decide()` stops with `decide: false`, and an operator-only step wins over any decision beside it, as today.
- On a `plan_hold` stop, the dispatcher calls `pause_impl_run {run_id, reason: "plan hold on <lane>: <why>"}` before it writes `dispatch-stop.json` and exits 0. If the pause call fails, it exits 2 with the error, as the no-progress pause does. The dispatcher still never calls `answer_plan_hold` itself.
- `DENIED_TOOLS` in `decider.mjs` gains `mcp__plugin_spec-workflow_review-tracker__answer_plan_hold`, so a headless decider session cannot call it even though the tracker wildcard is allowed.
- `test/dispatch.mjs` exits 1 when a scenario filter matches no scenario. Today a filter that matches nothing exits 0, which would make the AC-9 check vacuous. It gains the scenario `plan hold: pauses the run and starts no decider`: a flagged unattended run whose attester answers `PLAN: DEVIATES`, run with the fake decider.

Acceptance condition: with a decider configured, the dispatcher stops at the hold, the run is paused with a reason naming the lane, `decider.log` has no entry and `answer_plan_hold` was never called. The decider's denied tools include `answer_plan_hold`.
Falsifying example: leaving `operatorOnly` unchanged hands the hold to the decider, so `decider.log` has an entry and P-9.1 fails.

### Step 7. Skill and reference text
Depends on: step 2, step 3, step 5, step 6
Files: `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `plugins/spec-workflow/skills/spec-flow/SKILL.md`, `plugins/spec-workflow/review-tracker/README.md`, `plugins/spec-workflow/review-tracker/test/plan-adherence-docs.test.mjs`
Builds on: `plugins/spec-workflow/skills/spec-ralph/SKILL.md` (create_impl_run call :71, realism of notes :167-168, gate realism :183, gate rules :247, unattended rules), `plugins/spec-workflow/skills/spec-flow/SKILL.md` (stage 3 brief and hard safety stops, section 3), `plugins/spec-workflow/review-tracker/README.md`

- spec-ralph `create_impl_run` call: add `plan_adherence: true` beside `monotonic_gate: true`. Require `capabilities` to include `"plan_adherence"`; when it is missing, give the same "the running tracker predates the installed plugin" stop as the other capabilities.
- spec-ralph realism text (`:167-168`, `:183`, `:247`): on a `plan_adherence` run an EDGE block or gate finding is a note or known issue even when it cites STAKES or has `scope_kind: stakes`. A gate defect is never EDGE. Remove "unless it cites STAKES" for these runs, and keep the old rule described for runs without the flag.
- spec-ralph: a new `### Plan holds` section covering the PLAN line (both `PLAN: FOLLOWS` and `PLAN: DEVIATES — <what>`), the PLAN line, the held status, and the three answers via `answer_plan_hold` (always asked with `AskUserQuestion`: **Back to the plan (Recommended)** · **Accept the deviation** · **Return the task**, with the DEVIATES text and the step's named design in the question). It states that `--auto` never answers a hold (the auto line at `SKILL.md:86` names `answer_plan_hold` among the calls never made under `--auto`), that the dispatcher pauses and a decider session never answers it, and that after answering on a paused run the operator unpauses with `unpause_impl_run`.
- spec-flow: add "a plan hold (`answer_plan_hold`)" to the hard safety stops under `--auto` and to the stage 3 `Open:` explanation of what pauses an unattended build.
- README: document `plan_adherence` on `create_impl_run`, the `held` lane status, `answer_plan_hold`, and the 1.32.0 capability.
- The docs test reads each file, cuts out the named section (from its heading to the next heading of the same level) and checks the required sentences inside that section, not anywhere in the file (P-10.x).

Acceptance condition: the skill and README text name the flag, the hold and its three answers, and the EDGE+STAKES rule, and spec-ralph passes `plan_adherence: true`.
Falsifying example: a spec-ralph SKILL.md without `plan_adherence: true` in its `create_impl_run` call fails P-10.1.

## Critical files
- `plugins/spec-workflow/review-tracker/server/impl.mjs`: flag, repro filing, attest prompt and record, held state, answer tool, report (steps 1, 2, 4, 5; serialized by shared file)
- `plugins/spec-workflow/review-tracker/server/review-tracker.mjs`: version, capability, gate reconcile (steps 1, 3)
- `plugins/spec-workflow/review-tracker/server/prompts.mjs`, `orchestration.mjs`
- `plugins/spec-workflow/review-tracker/bin/dispatch.mjs`, `bin/decider.mjs`
- `plugins/spec-workflow/skills/spec-ralph/SKILL.md`, `skills/spec-flow/SKILL.md`

## Reused utilities
- `test/helpers/realign.mjs`: `createNewRulesBuild`, `drivers`, `planText`, `installFakeDocker` for the server tests (as `build-loop-realism.test.mjs` uses them).
- The `needs_reattest` path for unanswered flags (`impl.mjs:7380-7398`) for the missing PLAN line.
- `decisionFields`-style `reason` / `decision_ref` checks for `answer_plan_hold`.
- The no-progress `pause_impl_run` call in `dispatch.mjs` for the hold pause.

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 2 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/plan-adherence-edge-notes.test.mjs` |
| AC-2 | 2 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/plan-adherence-edge-notes.test.mjs` |
| AC-3 | 2 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/plan-adherence-edge-notes.test.mjs` |
| AC-4 | 3 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/plan-adherence-gate-edge.test.mjs` |
| AC-5 | 4 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/plan-adherence-hold.test.mjs` |
| AC-6 | 4 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/plan-adherence-hold.test.mjs` |
| AC-7 | 5 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/plan-adherence-answer.test.mjs` |
| AC-8 | 4 | [behavioral_test] [new] `node --test plugins/spec-workflow/review-tracker/test/plan-adherence-hold.test.mjs` |
| AC-9 | 6 | [behavioral_test] [new] `node plugins/spec-workflow/review-tracker/test/dispatch.mjs 'plan hold'` |
| AC-10 | 7 | [static_assertion] [new] `node --test plugins/spec-workflow/review-tracker/test/plan-adherence-docs.test.mjs` |

Step 1's flag has its own test file, `plan-adherence-flag.test.mjs`, run by the Verification bullets. It delivers no AC of its own: AC-1..AC-9 all depend on it.

## Pins
- P-1.1 On a run created with `plan_adherence: true` (default container runtime, `monotonic_gate: true`), a PARTIAL attestation of T-1 whose two REPRO blocks each have `CITES: STAKES — "<words in the plan's Never-acceptable line>"` and `REALISM: EDGE — trigger: a multi-track export; signal: wrong box` leaves `task.repros` with 0 entries and adds 2 entries to `task.repro_notes`, each with `cites_stakes: true`, realism rating `EDGE` and the given trigger and signal.
- P-1.2 In that run the lane and T-1 end `done`, and the record answer lists both note ids under `accepted_on_notes`.
- P-1.3 The record answer of that run has no blocked entry whose reason contains "cites STAKES".
- P-1.4 On that run the `assign_lane_attest` prompt does not contain "unless it cites STAKES"; on an unflagged run it does.
- P-2.1 On the flagged run, a block `CITES: STAKES` with `REALISM: EXPECTED` is kept in `task.repros` (not in `task.repro_notes`).
- P-2.2 On the flagged run, a block citing `AC-1` with `REALISM: EXPECTED` is kept in `task.repros`, and a block citing `AC-1` with no REALISM line is kept in `task.repros`.
- P-2.3 On the flagged run, a block citing `AC-1` with `REALISM: EDGE — trigger: x; signal: y` is filed in `task.repro_notes` without `cites_stakes`.
- P-2.4 On the flagged run, a block citing the task's pin `P-1.1` with `REALISM: EDGE — trigger: x; signal: y` is filed in `task.repro_notes` without `cites_stakes`.
- P-3.1 On a run created without `plan_adherence`, the P-1.1 attestation keeps both blocks in `task.repros` and files no note.
- P-3.2 That unflagged run, resumed by calling `create_impl_run` again on the same plan and repo with `plan_adherence: true`, returns `resumed: true` and `plan_adherence: false`, and a second P-1.1-shaped attestation on the resumed run keeps both blocks in `task.repros`.
- P-4.1 On a gate run with `plan_adherence: true`, a review whose structured MAJOR finding has `scope_kind: "stakes"` and `realism: "EDGE"` reconciles `new` onto a MINOR stakes ledger finding with `downgrade_evidence`, and `gate_status` does not hold on it.
- P-4.2 On that gate run, the same finding with `realism: "EXPECTED"` mapped onto a MINOR ledger finding is refused with an error containing `is a stakes finding`.
- P-4.3 On that gate run, the EDGE stakes MAJOR resolved `deferred` with `downgrade_evidence` is accepted and listed under `retained_risks`.
- P-4.4 On a gate run without the flag, the EDGE stakes MAJOR mapped onto a MINOR ledger finding is refused with `is a stakes finding`.
- P-4.5 On the flagged build, once the P-4.1 ledger finding is adjudicated ADOPTED, `record_build_known_issue` with `known_issue_id: "KI-1"` accepts it and `impl_status.eligible_known_issues` lists it. On an unflagged build an adopted MINOR stakes finding is refused with `only an adopted non-required finding can be linked`.
- P-4.6 On the flagged build, an adopted finding with `gate_defect: true` is refused by `record_build_known_issue`.
- P-5.1 On a flagged run whose fixture step text contains none of the strings `PLAN:`, `named` or `expected value`, the `assign_lane_attest` prompt has a `## Plan adherence` section, and that section (from its heading to the next `## ` heading) contains `PLAN: FOLLOWS`, `PLAN: DEVIATES — `, `the design this step names` and `each pin's expected values`. On an unflagged run the prompt has no `## Plan adherence` section.
- P-6.1 On a flagged run, recording `PLAN: DEVIATES — packet counting instead of masterBox()` with `ATTEST T-1: FIXED — ...` returns `lane_status: "held"`, leaves T-1 `active`, and stores `plan_hold.would` `"done"` and `plan_hold.reason` containing `packet counting instead of masterBox()`.
- P-6.2 With the lane held, `impl_status.next_actions` contains `{tool: "answer_plan_hold", args.lane_id: <lane>, mechanical: false}`, no `route_wave` or `assign_wave_merge` action, and `assign_lane_iteration` for T-1 is refused with an error containing `held for an operator decision`.
- P-6.3 On a flagged run, `PLAN: DEVIATES — changed P-4.11's expected '1920x1080' to a 150-packet boundary` with `ATTEST T-1: PARTIAL` holds the lane (`plan_hold.would` `"checking"`), and with `ATTEST T-1: NOT-FIXED` also holds it.
- P-6.4 On a flagged run, `PLAN: FOLLOWS` with `ATTEST T-1: FIXED` ends the lane and T-1 `done`, as today.
- P-6.6 On a flagged run, a PARTIAL whose every REPRO block is EDGE (so it would close on notes) with `PLAN: DEVIATES — x` holds the lane with `plan_hold.would` `"done"`; `lane.attest.accepted_on_notes` and `task.accepted_on_unconfirmed` are not set while held, and are set after `accept_deviation`.
- P-6.5 With the lane held, `resolve_task` on T-1 (kinds `waived` and `accepted`) and `reset_lane` on the lane are refused with `held for an operator decision`, and T-1 stays `active`.
- P-7.1 `answer_plan_hold` `back_to_plan` on a held lane below the iteration cap sets the lane `checking`. The next `assign_lane_iteration` prompt for T-1 has a `## Return to the plan` section containing the DEVIATES text, `Use the design this step names` and `restore each pin's expected values`.
- P-7.2 `accept_deviation` on a lane held from a FIXED verdict sets the lane and T-1 `done` and lists the deviation in `task.accepted_deviations`. On a lane held from a PARTIAL verdict below the cap it sets the lane `checking`.
- P-7.3 `return_task` sets the lane and T-1 `returned`.
- P-7.4 After any answer, the run report has a "Plan holds" section with the lane id, the DEVIATES text, the answer and the reason. `answer_plan_hold` on a lane that is not held is refused with `is not held`.
- P-7.5 `answer_plan_hold` with `auto: true` and an otherwise valid answer is refused with `never under --auto`, and the lane stays `held`.
- P-7.6 On a paused run, `answer_plan_hold` `back_to_plan` succeeds, the run stays paused, and the result's `next` contains `unpause_impl_run`.
- P-8.1 On a flagged run, an attestation with `ATTEST T-1: FIXED` and no PLAN line returns `needs_reattest: true` with `missing_plan_line: true`, and the lane stays `attesting`.
- P-8.2 Re-attested on the same head again with no PLAN line, the lane becomes `held` with a reason containing `no PLAN line`.
- P-9.1 With a fake decider configured, the dispatcher run on a flagged unattended build whose attester answers `PLAN: DEVIATES` exits 0. `impl_status.pause.reason` contains `plan hold`, the decider log has no entry, and the dispatch log has no `answer_plan_hold` call.
- P-9.2 `DENIED_TOOLS` exported by `bin/decider.mjs` contains `mcp__plugin_spec-workflow_review-tracker__answer_plan_hold`.
- P-9.3 `node test/dispatch.mjs 'no-such-scenario-xyz'` exits 1.
- P-10.1 The `### Plan holds` section of `skills/spec-ralph/SKILL.md` contains `PLAN: FOLLOWS`, `PLAN: DEVIATES`, `answer_plan_hold`, `Back to the plan`, `Accept the deviation`, `Return the task` and `unpause_impl_run`; the file's `create_impl_run` call contains `plan_adherence: true`.
- P-10.2 The realism bullet of `skills/spec-ralph/SKILL.md` (the line starting `   - **Realism (citations on).**`) contains a sentence with `plan_adherence`, `EDGE`, `STAKES` and `filed as a note`.
- P-10.3 `skills/spec-flow/SKILL.md`'s hard safety stops bullet (the one starting `**Hard safety stops`) contains `answer_plan_hold`.
- P-10.4 `review-tracker/README.md` contains `plan_adherence`, `held` and `answer_plan_hold`.
- P-10.5 The `auto` bullet of `skills/spec-ralph/SKILL.md` (the line starting "- `auto`") contains `answer_plan_hold`.

## Verification
- `node --test plugins/spec-workflow/review-tracker/test/plan-adherence-flag.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/release.test.mjs plugins/spec-workflow/review-tracker/test/reach-f034-replay.test.mjs plugins/spec-workflow/review-tracker/test/monotonic-review-tracker.test.mjs` after step 1
- `node --test plugins/spec-workflow/review-tracker/test/build-loop-realism.test.mjs`
- `node --test plugins/spec-workflow/review-tracker/test/attest-citations-off-literal-repro-none.test.mjs plugins/spec-workflow/review-tracker/test/attest-unparseable-realism.test.mjs plugins/spec-workflow/review-tracker/test/attest-parser-boundaries.test.mjs`
- `zsh plugins/spec-workflow/review-tracker/test/test-dispatch.sh`

## Review record
- Run: `r-7ed7102a-9941-4696-8bad-74947bae2565` (closed). Mode adversary, gate rule consensus, confirmation scope diff, cycle cap 1 (operator's choice), 1 cycle used (strategy: review). No carry_from. Synthesis: `/Users/siddicky/Projects/spec-workflow/review-run/r-7ed7102a-9941-4696-8bad-74947bae2565/review-synthesis-c1.md`.
- Lanes (2, under 3): codex verify (gpt-6.3-astra, high, lens AC trace + check strength): FIX-FIRST 10; claude-blind discover (claude-fable-5-2, high, same-vendor to the Claude author): FIX-FIRST 3 plus 7 minor/notes. No failover. coverage_not_independent: none.
- Gate: HELD at close (snapshot 11b4c47a3fed3c84ed3444a681c428317f67bcb61a4b57eda37f1fede1ae8db6).
- Override: approved by Sid on 2026-12-18 over the HELD gate.
- Adopted and fixed in the plan, not confirmed: F-001 (KI linkage of EDGE stakes, step 3), F-002/F-015 (held lane closable around the hold, step 4), F-003 (`active` status), F-004/F-016 (`auto: true` refused), F-005 (EDGE AC/pin pins), F-006 (real resume for AC-3), F-007 (container-on tests), F-008 (P-5.1 section-scoped), F-009 (P-7.1 corrective text), F-010 (docs section-scoped), F-011 (Service status row), F-012 (= F-017, merged: all manifests and version tests). Codex attested each PARTIAL; the tracker refused 13 attest lines for lack of an OrbStack receipt (the untracked plan is not in the review container) and recorded F-012 PARTIAL. No blind confirmation review.
- Bound to build pins (runtime_obligation): F-001 P-4.5, F-002 P-6.5, F-003 P-6.1, F-004 P-7.5, F-005 P-2.3, F-006 P-3.2, F-007 P-1.1, F-008 P-5.1, F-009 P-7.1, F-010 P-10.1, F-011 P-9.2, F-014 P-6.6, F-015 P-6.5, F-016 P-7.5.
- F-014: reported EDGE by claude-blind; re-rated EXPECTED by the orchestrator (under D1 every all-EDGE PARTIAL closes on notes, so notes-only PARTIAL plus DEVIATES is the ADS-366 shape); fixed in step 4, pinned P-6.6. Ledger severity left MINOR.
- Rating disagreements: F-005, F-006, F-015, F-016 (codex MAJOR, claude-blind MINOR, both EXPECTED): adopted at MAJOR; each guards a Stakes Never item or is an AC's only coverage.
- Deferred: claude-blind D10 (NOTE: answering on a paused run), folded into step 5 and step 7 (P-7.6).
- Late findings: none. Escalated rejections: none.
- Unreviewed post-review edits (after the codex fix attestation): Load-bearing assumptions (`auto` enforced in four places), step 2 falsifying example wording, P-10.2 scoped to the realism bullet, step 4 hold-before-close-writes sentence and P-6.6 (F-014), Stakes line reworded by Sid. P-10.4 (README) is still unscoped.
- Known issues: `/Users/siddicky/Projects/spec-workflow/.claude/specs/plan-adherence-edge-ki.known-issues.md`, 1 open (KI-1).
