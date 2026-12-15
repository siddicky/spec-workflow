# Gate findings prove their trigger can happen before they become tasks
> Status: APPROVED by user on 2026-12-10 (amended 2026-12-10 by operator decisions D13, D14 at plan review preflight)

## Goal

A gate finding becomes must-fix work only when its trigger can actually happen. Before a CRITICAL or MAJOR is adopted, the orchestrator names the entry point and each precondition and checks them. The receipt is a test run or an app call that shows the wrong output, not a grep of the code's shape. A lane that rates a finding lower is a signal to check, not a duplicate to merge away. A gate-finding task carries the acceptance criteria of its finding, so its attester cannot add rules nobody asked for. All of this ships natively in spec-workflow (skills, gate prompt skeletons, review tracker), with no add-on skill.

Source incident: PPM build i-3d857c09 (`/Users/siddicky/Projects/stack_united/.spec-ralph/runs/3d857c09`), wave 4 gate run r-99c8e1fd, finding F-034 ("creator views carry another artist's PPM price", AC-7). F-034 was adopted as MAJOR on a grep receipt, became gate task T-16 with no AC and cost two paid iterations. Its trigger (an artist-to-artist thread) cannot exist.

## Project state

- Work: existing. This changes the review tracker (1.30.0 at HEAD 878480f), the gate prompt skeletons and two stage skills that ship today.
- What exists that the change must fit:
  - Review prompt skeleton: the realism rules (`review-tracker/server/prompts.mjs:31-42`) and the structured-review contract, which requires scope_kind, scope_ref, trigger and consequence on CRITICAL/MAJOR (`prompts.mjs:44-51`). There is no reachability field. (verified: prompts.mjs:31-51)
  - submit_review / structured-review validation: `review-tracker/server/review-tracker.mjs:2880-2892` refuses a CRITICAL/MAJOR without those four fields, and a gate_defect below MAJOR. (verified)
  - Adoption: on runtime runs `adjudicate` binds a finding to a receipt (`runtime_disposition`) or a plan pin (`runtime_obligation`) (`review-tracker.mjs:3554-3576`). A must-fix needs "evidenced corroboration", and a blind re-discovery by another lane counts as corroboration (`review-tracker.mjs:3578-3585`). A defect takes the highest severity any report gave (comment at `review-tracker.mjs:3577`). (verified)
  - Receipts: `run_claim_check` records `argv` and a self-declared `level` (`sql|unit|app`, `orbstack.mjs:767`). F-034's receipt E-5cccd496 is `sh -c "sed -n ... | grep -c ..."` labelled `level: "unit"` (`~/.local/state/review-tracker/orbstack/r-99c8e1fd-.../E-5cccd496....json`). (verified)
  - Shell classification already exists: `review-tracker/bin/check-delta.mjs:586` `INSPECT_ONLY` (grep, sed, cat, awk, ...), `RUNNER_WORD` and `mayRunTests` (`check-delta.mjs:585-730`), all on the vendored `sh-syntax` parser. (verified)
  - Gate-finding tasks: `record_wave_gate` makes a single-finding task with no `ac_refs` (default `[]`), while bundles take `b.ac_refs` (`review-tracker/server/impl.mjs` at HEAD, lines 7780-7816; addTask defaults at 2571-2574). F-034's claim had `scope_ref: "AC-7 / P-7.2"`, yet T-16 has `ac_refs: []` (PPM `tracker.json` tasks[15]). (verified)
  - Attester CITES rule: `citeContract` is null for a task with no AC or pin (`impl.mjs` HEAD:5159-5163). That task's prompt then says "a block needs no CITES line" (`impl.mjs:1691`), so every block is kept as a check. (verified)
  - Skills: spec-ralplan "Realism" and "Claims no check can settle" (`skills/spec-ralplan/SKILL.md:27,146-157,182-198`). spec-ralph gate step 7 and the headless decider (`skills/spec-ralph/SKILL.md` at HEAD, lines 43, 162-167, 222). A headless decider takes the option marked Recommended (`spec-ralph/SKILL.md:222`). (verified)
- Limits:
  - Open runs keep the rules they were created with: the PPM build i-3d857c09 and its gate run r-99c8e1fd resume unchanged.
  - Existing legal adoption paths stay open: pin binding (`runtime_obligation`), gate defects, operator rulings (`user_decision`, `accept_fix`) and re-adoption of a carried finding.
  - The live checkout `/Users/siddicky/Projects/spec-workflow` is not edited until Sid says so. Another session (Antigravity, branch feat/orchestrator-lessons) has uncommitted edits in impl.mjs, orchestration.mjs, lane-iter.mjs, ready-time.mjs, docs and `skills/spec-ralph/SKILL.md`. This work must not overwrite them.
  - No AI attribution anywhere. Sid pushes and opens PRs.

## Fact base

- Codebase: `/Users/siddicky/Projects/spec-workflow`, plugin at `plugins/spec-workflow/` (review-tracker server, companions, skills).
- Research (verified): every line cited under Project state. The F-034 ledger entry in `.../3d857c09/gate/review-run/tracker.json` findings[33] keeps D1's NOTE in `independent_reports`, while the reconciliation marked D1 and A1 `duplicate` of V1's report, and `adoption_evidence` cites E-5cccd496 plus "blind re-discovery by claude-blind (D1) and codex-attack (A1)". D1's report (`gate/review-run/c4/claude-blind-a1.md:19`) says the plan's rule allows this and votes SHIP. T-16's attester kept R-1 "a refused find returns the artist's price inside the blocked fan's existing thread", rated EXPECTED with no AC to cite (`lanes/L-13/attest-1.out.md:3-6`).
- Research (unverified): none.
- User (Sid): artist-to-artist threads cannot exist. Every thread is one fan (type U) and one artist (M/O/S), enforced by `messaging/gate.ts`, `startAdmission` in `member-start.ts` and `legacy-ingest.ts:491-493` (stack_united). The only reachable path was a direct GET `/messaging/member/with/:artist` by an inbox-admitted creator, showing a price any fan can already see: a MINOR wording breach.

## Locked decisions

| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Orchestrator rule in the spec-ralph and spec-ralplan gate steps: before adopting a CRITICAL/MAJOR, name the entry point and each precondition (who can call it, and which code creates the data state it needs), then check them. The receipt calls the entry point as the stated caller and shows the wrong output. | Sid (brief) | F-034 was adopted on a grep of code shape |
| D2 | A disagreement between lanes on severity or realism triggers the reachability check, and duplicate reconciliation does not merge it away. | Sid (brief) | D1's NOTE was lost in the merge |
| D3 | A wording breach with no user harm goes to the operator as an `AskUserQuestion` with **Ship as a known issue (Recommended)** first, not as a recommended fix. A headless decider takes the Recommended option. | Sid (brief); headless rule verified spec-ralph/SKILL.md:222 | Wording is the operator's call |
| D4 | Gate prompt skeletons require a reachability line on every EXPECTED finding: the entry point and its callers, plus a code reference (`path:line`, or `plan:line` for behaviour the plan adds) for each precondition. A missing or unproven precondition makes the finding EDGE. | Sid (brief) | |
| D5 | Gate-finding tasks carry their finding's AC(s), taken from `scope_ref`, so the attester's CITES rule applies and uncited blocks are filed as notes. The orchestrator never widens a rule in `operator_note` beyond the finding and its AC. | Sid (brief) | T-16 had no AC and its note widened the rule |
| D6 | Static receipt = every command in the receipt's argv (after unwrapping `sh -c`) is an inspect-only program (check-delta's `INSPECT_ONLY`), with no test runner and no request, whatever `level` says. Adopting a CRITICAL/MAJOR EXPECTED whose only receipts are static is refused. Findings with `gate_defect: true` are exempt. | R1 | Lanes set `level` themselves; E-5cccd496 was a grep labelled unit. Gate defects' documented receipts are grep counts |
| D7 | A duplicate report rated below MAJOR, or EDGE, no longer counts as blind re-discovery for must-fix adoption. reconcile/gate_status keep the lower rating visible, and adopting that finding needs a non-static receipt plus a note that answers the lower rating. | R1 | |
| D8 | Plan reviews: a finding about behaviour the plan adds is bound to a pin (`runtime_obligation`) as today and needs only the reachability line with refs. A finding about behaviour already on the baseline needs a non-static receipt from the baseline deployment, as on build gates. | R1 | Unbuilt code has no endpoint to call |
| D9 | The reachability field is enforced by submit_review / structured-review validation, which refuses an EXPECTED finding without it (gate defects exempt), the way trigger and consequence are enforced today. | R2 | |
| D10 | Only runs created on the new server version get the new rules. Open runs resume under their creation rules. | R2 | Never break a running build |
| D11 | Light gates (one lane) are covered: D1 and D6 apply to every CRITICAL/MAJOR adoption, whatever the number of lanes. | Sid (brief, D1 "before adopting a MAJOR") | No disagreement is possible with one lane |
| D12 | Native change only: skills, prompt skeleton and tracker. No add-on skill. | Sid (brief) | |
| D13 | The static-receipt refusal (D6) and the reachability field (D9) apply to behaviour findings only. A finding flagged `coverage: true` (a test gap, a weak check, a plan-text finding) is exempt, like a gate defect. | Sid, plan review preflight 2026-12-10: "Behaviour findings only (Recommended)" | A replay of r-99c8e1fd and r-8ae70509 showed coverage findings (F-027, F-016, F-017) can only be evidenced by reading code |
| D14 | Rollout amends D10: the rules apply to runs created with `reachability_rules: true`, which spec-ralplan and spec-ralph pass on every new run. They stop when the create result does not echo it back, so an older server cannot silently drop it. The tracker default stays off, so open runs and existing tests are unchanged. | Sid, plan review preflight 2026-12-10: "Opt-in flag, skills check echo (Recommended)" | A default-on rule changes every existing test run, and the skills' 1.29.0 floor would let an old server ignore the flag |

## Alternatives considered

| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Skill and prompt text only (smallest) | Costs nothing in the tracker, but relies on the orchestrator, which is the part that failed on F-034. A headless decider would repeat it. | Rejected: decision 4 requires a tracker refusal | R1 |
| Skill text + prompt skeleton + tracker enforcement (static-receipt refusal, disagreement accounting, reachability field, ac_refs on gate tasks) | More code and a server version bump. Enforcement holds for headless runs too. | Chosen | R1 |
| Trust the receipt's `level` (add `static`) | Cheap, but lanes label their own receipts. E-5cccd496 was a grep labelled `unit`. | Rejected | R1 |
| Allowlist receipts (test runner or app request only) | Stricter, but refuses SQL receipts that show real data state. | Rejected | R1 |
| Hold every severity disagreement for the operator | Safe, but puts an operator stop on every gate where lanes differ, and a headless run would ship it as a KI anyway. | Rejected | R1 |
| Add-on skill | Sid ruled it out | Rejected | brief |

## Unconfirmed assumptions

- SQL client receipts (`psql`, `mysql`) and HTTP clients (`curl`, `wget`, a node or python script that makes a request) are not static.
- An argv the shell parser cannot read is treated as not static (fail open), so a legal adoption is never refused because of an odd receipt shape.
- `scope_ref` is parsed for `AC-<n>` ids, and a pin `P-<n>.<m>` maps to `AC-<n>`. `"AC-7 / P-7.2"` gives `["AC-7"]`. A `stakes` finding keeps today's STAKES contract, and a `new_scope` finding is never adopted as a task (existing rule).
- "Every EXPECTED finding" (D4) includes MINOR and NOTE ones, not only CRITICAL/MAJOR.
- The new rules are keyed to the server version that creates the run (the next version after the one HEAD reports, 1.30.0). The plan settles the exact number against any version bump the concurrent agy work makes.

## Acceptance criteria

AC-1 Static receipts are classified by argv. A tracker function classifies a receipt as static or not:
- E-5cccd496's argv (`sh -c` with `sed` and `grep`, labelled `level: "unit"`) is static.
- `encore test <file>`, `node --test <file>`, `curl -s <url>` and `psql -c <sql>` are not static.
- An argv the parser cannot read is not static.
This fails today because no such classifier exists for receipts.

AC-2 The static-only refusal. On a run created with the new rules, `adjudicate disposition=ADOPTED` of a CRITICAL/MAJOR finding refuses when the finding is not a gate defect, not a coverage finding (D13), is not bound to a pin, and every receipt it cites is static. The message names the receipt and asks for a test run or a call as the stated caller. The F-034 adoption on E-5cccd496 is refused. Today it succeeds.

AC-3 Lane disagreements stay visible. On a run created with the new rules, when duplicate reports of one finding differ on severity (one below MAJOR) or realism (one EDGE):
- that lower report does not count as corroboration for must-fix adoption;
- `gate_status` and the reconcile result list the finding with each lane's severity and realism;
- `adjudicate ADOPTED` refuses without a non-static receipt and a `note`.
The F-034 fixture (V1 MAJOR, A1 MAJOR, D1 NOTE) is listed. Adopting it with E-5cccd496 is refused, and adopting it with an app-call receipt and a note succeeds. Today D1 counts as blind re-discovery.

AC-4 Reachability field. The review skeleton (`prompts.mjs`) asks for a reachability field on every EXPECTED finding: entry point, callers, and each precondition with a `path:line` or `plan:line` ref. It says a missing or unproven precondition makes the finding EDGE. On a run created with the new rules, structured-review validation refuses an EXPECTED finding without the field, or with a precondition that has no ref, unless `gate_defect: true` or `coverage: true` (D13). A finding carrying the field is accepted. Today no such field exists.

AC-5 Gate tasks carry their finding's ACs. On a run created with the new rules, `record_wave_gate` gives a single-finding gate task the `ac_refs` parsed from its finding's `scope_ref` (requirement findings). A bundle with no `ac_refs` of its own gets the union of its findings' ACs. The task's attester prompt then carries the CITES contract, and a REPRO block that cites nothing is filed as a note, not kept as a check. The F-034 fixture task gets `ac_refs: ["AC-7"]`. Today it gets `[]`.

AC-6 What must stay possible (against today's behaviour, these must still pass):
- adopting a CRITICAL/MAJOR on an app-call or test-run receipt;
- adopting a `gate_defect: true` finding on a grep-count receipt;
- adopting a plan-review finding bound to a pin with no receipt;
- an operator ruling (`user_decision`, `accept_fix`);
- re-adopting a carried finding on its existing receipt;
- adopting a `coverage: true` finding on a grep receipt (D13).

AC-7 Old runs are unchanged. A run created without `reachability_rules: true` (every open run, and any run a caller does not opt in; D14) behaves as today:
- F-034's adoption on E-5cccd496 succeeds;
- submit_review accepts a finding with no reachability field;
- the gate task gets `ac_refs: []`.

AC-8 Skill text.
- spec-ralplan's Realism / adoption section and spec-ralph's gate step (step 7 and the headless decider list) state the reachability check of D1 and the disagreement trigger of D2.
- The "Claims no check can settle" question for a wording breach with no user harm puts **Ship as a known issue (Recommended)** first, and a headless decider takes that option.
- Both skills say `operator_note`, the replan note included, never widens a rule beyond the finding and its AC.
A doc test reads both SKILL.md files for these rules. It fails today.

## Stakes

- Never acceptable:
  - an open or resumed build stops or is refused because of the new rules;
  - a legal adoption path (pin binding, gate defect, operator ruling, re-adoption of a carried finding) is refused;
  - this work overwrites or discards the concurrent uncommitted edits in the live checkout.
- Routine scale and workflow: one orchestrator per build, 2-3 gate lanes per full wave gate (one on a light gate), a few CRITICAL/MAJOR adoptions per gate, usually headless deciders on unattended builds. Receipts are shell commands run in an OrbStack deployment.
- Acceptable to ship and fix later:
  - a real defect rated EDGE that ships as a known issue;
  - a receipt shape the classifier misjudges, such as a test wrapped in an unusual script, until production shows it.

## Non-goals

- An add-on skill or plugin.
- Changing the EDGE / known-issues flow, the realism definitions, or how gate defects are rated.
- Re-rating or reopening findings on existing runs, including F-034 and KI-22 in the PPM build.
- Changing the attester's REPRO, CITES or REALISM format beyond giving gate tasks their ACs.
- Proving reachability automatically: the tracker checks receipt shape and fields, and the orchestrator and lanes judge reachability.

## Open items

- **Base and checkout for stages 2 and 3.** The live checkout is frozen until Sid says so, and the Antigravity session (agy, pid 92629) is editing the same files right now on feat/orchestrator-lessons: `impl.mjs`, `skills/spec-ralph/SKILL.md`, docs, and a likely server version bump. Sid picks the base (after agy's work is committed, or `main`) and a separate worktree before the plan review.
- **Version number.** The plan picks the server version that turns these rules on, after checking agy's bump. spec-flow's stage preflight (`1.29.0` minimum) may need raising so new builds get the rules.
- **Executor effort** is high for the build. Every lane's model and effort is shown at the stage 3 checkpoint, and any deviation is re-asked.

## Ambiguity

Score 0%, threshold 10% (source: default). Weight changes: none. ACs locked at approval.

## Challenge mode

None ran. Round 1 weighed the smallest version (skill text only) against tracker enforcement.
