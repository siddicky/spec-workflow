# Known issues: plan-adherence-edge-ki

| KI | From | Trigger | Signal in production | Fix if it happens | Status |
|---|---|---|---|---|---|
| KI-1 | plan F-013 | An attester EDGE REPRO block (citing STAKES or not) that fails the path or command validation (a FILE that already exists at the reviewed commit, a CMD that does not name it) is dropped before the EDGE filing branch, so it is neither a note nor a check and the lane may iterate again. | `repros.notes` says "R-n not kept" for a block rated EDGE; `blocked_convergence` lists an EDGE block. | File rated-EDGE blocks before the path and command checks in the repro filing loop (`impl.mjs` ~5733-5741). | open |

## KI-2 (build wave 1 gate, codex/V1): marketplace description names tracker 1.31.0
- Trigger: always; `.claude-plugin/marketplace.json` spec-workflow 0.32.0 entry description still says "tracker 1.31.0".
- Signal: an operator reading the marketplace entry sees the old tracker version. Receipt E-6d6de2bf84f93ca022e188af34e34869.
- Fix: change the description to tracker 1.32.0.
- Status: fixed on main in cf9c0689 (2026-12-19)

## KI-3 (build wave 1 gate, codex/V2, test hardening): flag suite does not assert the MCP schema
- Trigger: a future edit drops `plan_adherence` from the create_impl_run / create_run input schema; plan-adherence-flag.test.mjs stays green.
- Signal: an MCP caller's `plan_adherence: true` is ignored or refused. Receipt E-c06d97d7279c47eb6acf65e6b300a125.
- Fix: assert through tools/list that both creation tools advertise the optional boolean.
- Status: open

## KI-4 (build wave 1 gate, codex/V3, test hardening): flag suite has no workspace case
- Trigger: a future edit drops the flag from the workspace state initializer; the suite stays green.
- Signal: a workspace build created with `plan_adherence: true` reports false. Receipt E-9f51cb038e6527cde1663a57287980d3.
- Fix: add a workspace create + resume case to plan-adherence-flag.test.mjs.
- Status: open

## KI-5 (build waves 1 and 2): dispatcher `--once` scenario is timing-flaky on the host
- Trigger: `zsh plugins/spec-workflow/review-tracker/test/test-dispatch.sh` under load; the scenario "--once takes one action per lane and leaves; two lanes of a wave run at the same time" fails "both workers outlive the dispatcher" (36 passed, 1 failed). Seen on the first merge run of waves 1 and 2; passed on each retry and at the base.
- Signal: that FAIL line in a wave merge's vcheck log, cleared by retry_wave_verification.
- Fix: widen the liveness wait in that scenario, or poll for both workers before the dispatcher exits. Pre-existing test, not touched by this build.
- Status: fixed by T-8 (wave 4, 4d92b0f)

## KI-6 (build wave 2 gate, codex/V1): flagged attest prompt still says `CITES: none` for note-only defects
- Trigger: an attester on a `plan_adherence` run follows the prompt line near `impl.mjs:1969` and writes `CITES: none` on an EDGE block that matches a Stakes line.
- Signal: the note is filed (realism, trigger, signal kept) but without `cites_stakes`, so the report and close-time offer do not mark it "(cites Stakes)". Receipt E-832d68200d14e1d75f7a00ec81c1463a.
- Fix: on flagged prompts, tell attesters to keep any valid citation on an EDGE block and use `CITES: none` only when none applies.
- Status: open

## KI-7 (build wave 2 gate, test hardening): edge-note tests leave four cases unpinned
- codex/V2: P-2.3/P-2.4 do not assert which block or reason produced each note (E-fee7ea0a5836449504db327a2d0005eb).
- codex/V3: the P-3.2 resume test does not assert the returned run_id (E-c4fe4e7e327803c3a3c004abe8fe9d80).
- claude-blind/F-1: no test for a mixed EXPECTED+EDGE block on a no-AC FIXED attestation; the guard `notesOnly && !contract && !isEdge(b)` is correct today (E-564884c5fa79ca67316e88b47f6afe60).
- claude-blind/F-2: `reproRealismPrompt` (citations off) has no test (E-5afc045d7af5e56eadc40f1a3994829d).
- Signal: a future edit to repro filing passes the suite while breaking one of these. Fix: add the four assertions.
- Status: open

## KI-8 (T-3 attests, unreachable via skills): non-monotonic gates lose a stakes classification
- Realism: EDGE. Trigger: a run created by direct API (create_run / create_impl_run) with `monotonic_gate: false`. Every skill create path passes `monotonic_gate: true` (spec-ralplan SKILL.md:114/132/183, spec-ralph SKILL.md:71), and so did this build.
- Cases: (a) L-3#2 / R-4: on an unflagged non-monotonic gate an adopted MINOR stakes entry loses its classification and is offered and linked as a known issue (review-tracker.mjs:3990, impl.mjs:10337). (b) L-3#3 / R-5: on a flagged non-monotonic gate a stakes entry merged into a plain ledger root leaves the live finding unclassified, so an EDGE downgrade is accepted (review-tracker.mjs:3424, gate-model.mjs:261).
- Signal: a stakes finding shown as plain MINOR or listed in `eligible_known_issues` on a run whose `monotonic_gate` is false.
- Fix: treat stakes as a property of the defect (any report of it, across duplicates and merges), computed once the way gate-model takes the highest severity, and used by every downgrade, deferral and known-issue path.
- Ruling: Sid, 2026-12-18, "STOP + NARROW"; T-3 accepted at 518b2b1 (resolution `accepted`, notes N-3..N-7).
- Status: open

## KI-9 (T-3 attest 2 notes N-1, N-2)
- N-1 (EDGE): a flagged build on review contract v0 with monotonic gating and reachability rules off ignores structured review receipts; a returned EDGE gate defect leaves `gate_status` OPEN. Same reachability: no skill creates that configuration.
- N-2: a dismissed equal-severity mapping can supply downgrade provenance after a merge (no citation).
- Status: open

## KI-10 (build wave 3 gate, claude-blind): T-3 wording and coverage gaps
- M1: the refusal when an EDGE stakes MAJOR is mapped onto a plain entry suggests a fix that records a MAJOR stakes entry with no downgrade evidence (review-tracker.mjs:3378/3422). Following it literally holds the gate instead of recording MINOR [EDGE]. E-f087283148ceb477bf288ceb26182938.
- M2: `knownIssueEligible` checks every member of a defect, dismissed ones included, on unflagged builds too. Stricter than the plan only when a dismissed stakes report was force-merged into an adopted MINOR defect. E-de9e5617e2dfcc787fcaba18d412c806.
- T1: no test pins "a gate-defect finding rated EDGE is still refused" on a flagged gate. E-5af140149ed3be55ac89d6c9758fd868.
- T2: plan-adherence-repro-known-issue-severity.test.mjs puts its setup in a try/catch. E-bc61c5fe11afc77357fa557b6ee32ce6.
- T3: pin P-4.5 says `eligible_known_issues`; the field is `eligible_known_issue_findings`. E-1aae29c929a66b774661678fbd45e2d3.
- Status: open

## KI-11 (build wave 5 gate, claude-blind): plan-hold edge and coverage gaps
- F-002 (EDGE, D1): the PLAN-miss counter resets when an attempt with a PLAN line leaves a test-integrity flag unanswered, so a lane alternating between the two holds on the fourth attempt instead of the second (impl.mjs:7377). Signal: more than two re-attests on one head with `missing_plan_line`. Fix: keep `plan_misses` per head across `needs_reattest` returns.
- F-003 (D2): no test for the hold of an unconfirmed PARTIAL (`accepted_on_unconfirmed` path); production holds it correctly in the lane's probe. Fix: add that hold test.
- F-004 (D3): reverting the `held` checks in `completeBlockers` (impl.mjs:5036) or the close_impl_run wave_cap check (:10856) fails no test. Signal: a run closes with a held lane. Fix: test that close_impl_run is refused while a lane is held.
- F-005 (D4): `plan_hold.would: "returned"` at the iteration cap is untested. Signal: after `accept_deviation` a capped lane goes to `checking`. Fix: add a hold test at lane_iter_cap.
- Status: open

## KI-12 (T-5 attest, R-1 → note N-1): answer_plan_hold does not refuse on an unattended run
- Realism: EDGE (unreachable by automated callers). `answer_plan_hold` refuses only a call carrying `auto: true`; on a run with `unattended: true` an answer that omits `auto` is accepted (impl.mjs answer_plan_hold).
- Why not fixed: the headless decider denies the tool (`bin/decider.mjs:42` DENIED_TOOLS) and the dispatcher pauses on a hold without calling it (P-9.1). Only a human operator, or a hand-made direct MCP call, reaches it.
- Signal: a "Plan holds" report row whose answer arrived while `impl_status.unattended` was true and the run was not paused.
- Fix: refuse `answer_plan_hold` on an unattended run unless it is paused.
- Ruling: Sid, 2026-12-18, "Accept + known issue"; T-5 accepted at 1bd03d0.
- Status: open

## KI-13 (build wave 6 gate, claude-blind D3/D4): plan-hold paths without tests
- D3 (also F-005): `accept_deviation` on a hold at lane_iter_cap (outcome `returned`) and answering a hold caused by a second missing PLAN line have no test.
- D4 (NOTE): the dispatcher's plan-hold pause is tested only with a decider configured. The `pause_impl_run` failure branch (exit 2) and the `--no-decider` path to the pause have no scenario. E-203d95b3c8150720275d44b34eff0f84.
- Signal: a held lane on an unattended run that is not paused, or a dispatcher that exits 2 with `pause_impl_run failed`.
- Fix: add those dispatch scenarios and a hold-at-cap answer test.
- Status: open

Note (2026-12-19): stored reproduction T-2/R-1 was retired by Sid's decision (sid-2026-12-19-retire-t2-r1). Its stored bytes predate step 4's PLAN-line rule. The live `plan-adherence-edge-filing-boundaries.test.mjs` passes 13/13.
