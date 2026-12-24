# Stage 6 tracker fixes: plan findings with no pin, hidden oracles, flags across repos
> Status: APPROVED by user on 2026-12-24

## Goal

Three independent fixes in the review tracker, all left open by stage 5:

1. In a plan review with a deployment, a finding with no pin can be adopted and its fix judged only with a container receipt. The plan is never in the container, so a plan edit cannot produce that receipt unless someone smuggles the plan in (rest of GitHub issue #94).
2. A reference oracle can still vanish without a message: under a second `Reference oracles` heading (KI-6 of `rattle-s5-tracker-fixes`, KI-28 of `reference-oracle`), behind an HTML comment after its list marker (KI-7), directly under an HTML tag line (KI-8), or under a heading the parser does not recognise.
3. In a multi-repo build, an open test-edit flag in one repo is missed when a check of an AC built in another repo runs the flagged file (KI-12 of `acceptance-contracts`).

## Project state
- Work: existing. Changes to tracker code that ships today (plugin 0.43.0, tracker 1.43.0).
- What exists that the change must fit:
  - Fix verdicts: `applyAttestation` takes FIXED without a receipt, and PARTIAL and NOT-FIXED with a cited plan line, on a finding bound to a pin of the gated plan. Every other fix verdict on a run with a deployment goes to `reviewRunEvidence`, and FIXED also needs a replay of the adoption command that prints something different. verified: review-tracker/server/review-tracker.mjs:2999-3050. `gatedPlan` and `citesPlanLine` read the plan at its gated revision. verified: server/review-tracker.mjs:1356-1396.
  - Adoption: `adjudicate` on a run with a deployment needs a verified receipt for ADOPTED unless the finding is bound to a pin. verified: server/review-tracker.mjs:4250-4269.
  - The `coverage` mark on `ledger_add` already exists and is stored on the finding. verified: server/review-tracker.mjs:4026-4031. The spec-ralplan skill tells the orchestrator to set it for findings about a test, a check or the plan's text.
  - Operator acceptance of a landed fix without a receipt: `accept_fix`. verified: server/review-tracker.mjs:4310-4350.
  - Prompts: the default attest prompt and `next_action` ask for receipts on every finding with no pin. verified: server/review-tracker.mjs:2699-2724, :4466-4480, :4644-4654.
  - The plan under review is always left out of the deployed source. verified: server/review-tracker.mjs:1774.
  - What a plan review is here: a run with a deployment, no `gate_for`, stage `ralplan` (the default), and a plan file that still hashes to the gated revision (`gatedPlan` returns it). When the hash does not match, the receipt rules of today apply.
  - Oracle section: `parsePlan` takes the first section whose name starts with "reference oracles", and `sections` keeps only the last of two sections with the same name. verified: server/impl.mjs:499-522, :1446-1454. Lines of an HTML block, and inline comments, are removed before `parseReferenceOracleSection` sees them. verified: server/impl.mjs:208-300.
  - Flags: `contractHolds` skips every task whose repo is not the flag's repo, before it looks at the task's check commands. verified: server/impl.mjs:3389-3445. Each stored check of a multi-repo build carries its repo as a leading `SR_REPO=<alias>`. verified: server/impl.mjs:1122-1127.
- Limits:
  - Wave gates of a build and pull request reviews keep their receipt rules.
  - The plan stays out of the container.
  - A single-repo build's flag matching does not change.
  - `guard-record.mjs`, `guard-maintain.mjs` and the KI-69 model and conformance directories are not changed.
  - No new dependency.

## Fact base
- Codebase: `plugins/spec-workflow/` in this repo: the tracker (`review-tracker/`) and the spec-ralplan skill text.
- Research (verified, reproduced 2026-12-24 on 97bf3cae, tracker 1.43.0):
  - On an adopted finding with no pin, FIXED and PARTIAL citing a plan line are both refused, and the gate stays HELD. Adoption with a plan citation is refused too. `accept_fix` clears the finding.
  - Of 105 readable plan reviews, 86 had a deployment, and 16 of those had adopted must-fix findings with no pin. 15 of the 16 closed HELD (restarts of one review are counted separately, and other findings held some of them too). Seven such findings needed the operator's `accept_fix`, 25 were never judged, and 4 ended PARTIAL.
  - Twenty did get a FIXED from a lane. The receipts read there show how: the plan was copied into the container, served to it over HTTP from the host, or passed to the command as base64.
  - The `coverage` mark is in regular use: since 2026-12-14 most findings of nearly every plan review carry it.
  - An oracle vanishes with no problem in each of these: declared under a second heading with a longer name, declared under the first of two identical headings, `- <!-- TODO -->AC-4: ...` with and without a space, and a declaration directly under `<br>` or `<details>`. With a blank line after the tag it is read. An AC declared under both headings is not reported. The same happens under `### Reference oracles`, an underlined heading, a numbered, bold or singular heading, a heading in a list or a quote, and when a comment or `<div>` stands before the declaration on its own line.
  - None of the 384 plans found on this machine has a `Reference oracles` section, and none has a line that starts like an oracle declaration.
  - On a hand-made two-repo build state with a flag in `web`: an AC of an `api` task whose check is `SR_REPO=web node test/t.test.mjs` reads `satisfied`, and so does one whose check runs `"$SPEC_RALPH_WS/web/test/t.test.mjs"`. With the flag in `api`, a check that runs the same path in `web` is held although it does not run the flagged file.
- Research (unverified): None
- User: rounds 0 to 3 below.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Scope is these three items and nothing else. | 0 | Operator's pick from the list of leftovers. |
| D2 | In a plan review, FIXED, PARTIAL and NOT-FIXED on an adopted finding with no pin count when the evidence cites a line of the current plan. Another lane than the fix's author still judges it. Build gates keep the receipt rule. | 1 | Operator's answer: the fix is always a plan edit, and the operator had to accept such fixes by hand. This reverses AC-5.I1 of `rattle-s5-tracker-fixes`. |
| D3 | A cited plan line is enough to adopt a finding recorded with the `coverage` mark. A finding about how code behaves still needs a receipt. | 1 | Operator's answer. |
| D4 | A check is matched to the flagged file by the repo it runs in. This covers the check tagged for another repo, the check that reaches the file through `$SPEC_RALPH_WS`, and the false hold on the same path in another repo. | 1 | Operator's answer: all three cases. |
| D5 | A plan with more than one `Reference oracles` heading is refused, naming the headings. | 2 | Operator's answer. |
| D6 | A declaration behind a comment or directly under a tag line is refused with its line quoted. A declaration entirely inside a comment stays ignored. | 2 | Operator's answer; same rule as stage 5. |
| D7 | Never acceptable: something shown as passed that wasn't. Being too strict ships as a known issue. | 2 | Operator's answer; the other two offered were left out. |
| D8 | One general rule for oracles: a line that starts like an oracle declaration and is not read as one is refused and quoted, wherever it stands in the plan. Comments and fenced code stay ignored. | 3 | Operator's answer, after tests showed more spellings that vanish. |
| D9 | A check that reaches the flagged file through a relative path that leaves its repo counts like one through `$SPEC_RALPH_WS`. | 3 | Operator's answer. |
| D10 | The new rules also apply to a review or build that is already open when the plugin is updated. | approval | Stated in the approval question; the operator approved. |
| D11 | One release for all three fixes: a minor version bump of the plugin and the tracker. | approval | Stated in the approval question; the operator approved. |
| D12 | A finding adopted on a plan line holds the gate only when it is CRITICAL or MAJOR. A MINOR or NOTE does not, as with a receipt or a pin. | plan | Operator's answer while planning: "Only CRITICAL and MAJOR hold". |
| D13 | A FIXED by plan citation counts while the lines it cites stand in the gated plan. A change elsewhere in the plan that undoes the fix is not noticed (known issue). | plan | Operator's answer during the plan review: "While cited lines stand". |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Plan-line verdicts only for findings with the `coverage` mark | Narrower, but a forgotten mark brings back the operator's acceptance by hand | Rejected | 1 |
| Leave plan fixes to `accept_fix` (no change) | No work, but every such fix needs the operator although a lane has judged it | Rejected | 1 |
| Adopt every finding on a plan line | Simplest rule, but a wrong claim about code could be adopted without anyone running it | Rejected | 1 |
| Keep the receipt for adoption | Smallest change, but the receipts that prove nothing continue | Rejected | 1 |
| Fix only the check tagged for another repo | Smallest flag fix, but a check through `$SPEC_RALPH_WS` would still read as satisfied | Rejected | 1 |
| Read every `Reference oracles` section | The plan works without an edit, but more code and a duplicate rule across sections | Rejected | 2 |
| Read a hidden declaration as a normal one | No edit needed, but it counts a line the rendered page may not show | Rejected | 2 |
| Refuse only the known oracle cases (second heading, comment after the marker, line under a tag) | Less code, but other spellings of the heading would still lose the oracle silently | Rejected | 3 |
| Drop the oracle item | No plan uses oracles yet, but the first one that does could lose its oracle silently | Rejected | 2 |

## Unconfirmed assumptions
None

## Assumptions
None

## Acceptance criteria

AC-1 Fix verdicts on findings with no pin. In a plan review with a deployment, on an adopted finding whose fix has landed and that is not bound to a pin of the gated plan, FIXED, PARTIAL and NOT-FIXED are recorded without a receipt when the evidence cites at least one line of the current plan (`plan:<line>` or `<plan path>:<line>`, within the file). A verdict with neither a valid citation nor a valid receipt is refused, and the message says how to cite. A valid receipt still counts, as today. The rules for who may judge a fix do not change. A FIXED by citation says that the plan as it stands answers the finding. It does not make the build verify a behaviour; only a pin does, and the README says so. Fails today: all three are refused for want of a receipt. The tests that assert today's rule (P-5.4 and the removed-pin test in `test/pinned-verdict-citation.test.mjs`) change with it.
```contract
ac: AC-1
requires:
  R1: "a plan review run with a deployment and an adopted finding whose fix has landed and that is bound to no pin of the gated plan"
ensures:
  E1: "FIXED, PARTIAL and NOT-FIXED citing a line of the current plan are recorded with no receipt, through attest and through record_result"
  E2: "each of the three with no plan citation and no receipt, or with a line past the end of the plan, is refused, stores nothing, and the message says how to cite"
  E3: "after a recorded FIXED the finding no longer holds the gate, and after a recorded PARTIAL or NOT-FIXED it does; a FIXED by plan citation stops counting when a line it cites is edited or removed in a later gated revision, and another verdict is then needed"
  E4: "a finding whose pin is no longer in the gated plan follows the same rule"
  E5: "a fix verdict that cites a valid receipt, as accepted today, is still recorded"
invariants:
  I1: "a lane that authored the fix cannot judge it, and a plan citation does not change that"
  I2: "on a wave gate of a build and on a pull request review, a fix verdict that cites only a file line is refused as today"
  I3: "verdicts on a finding bound to a pin of the gated plan keep their rules"
  I4: "when the plan file does not hash to the gated revision, a plan citation settles nothing"
assumes: []
```

AC-2 Adoption of plan-text findings. In a plan review with a deployment, a finding recorded with `coverage: true` can be adopted without a receipt or a pin when the evidence cites at least one line of the current plan. A finding without the mark still needs a verified receipt or a pin. Rejecting a finding keeps its rules. Fails today: adoption is refused for want of a receipt.
```contract
ac: AC-2
requires:
  R1: "a plan review run with a deployment and an open finding"
ensures:
  E1: "adjudicate ADOPTED on a finding with the coverage mark and evidence citing a line of the current plan is recorded with no receipt"
  E2: "the same call with no valid plan citation, receipt or pin is refused and the message names the ways to adopt"
  E3: "a CRITICAL or MAJOR finding adopted this way holds the gate until a fix lands and another lane judges it FIXED or the operator accepts it; a MINOR or NOTE does not hold it, as with a receipt or a pin today"
invariants:
  I1: "a finding without the coverage mark is not adopted on a plan citation alone"
  I2: "ADJUDICATED-INVALID still needs a contradicted receipt or the operator's quoted ruling"
  I3: "on a wave gate of a build and on a pull request review, adoption keeps its receipt rules"
assumes: []
```

AC-3 What the lanes and the orchestrator are told. In a plan review with a deployment, the default attest prompt asks for plan line citations in every fix verdict and does not demand a receipt for one. `next_action` does the same for a landed fix, and for an open finding with the coverage mark it names the plan citation as a way to adopt. Fails today: both ask for a receipt on every finding with no pin.
```contract
ac: AC-3
requires:
  R1: "a plan review run with a deployment and a finding bound to no pin"
ensures:
  E1: "for an adopted finding with no pin, the default attest prompt asks for a plan line citation and does not say that a receipt is needed"
  E2: "an answer that follows the prompt is accepted for each of FIXED, PARTIAL and NOT-FIXED"
  E3: "next_action for the attestation of a landed fix with no pin asks for a plan line citation and lists no receipt as required"
  E4: "next_action for an open finding with the coverage mark names the plan citation as a way to adopt it"
invariants:
  I1: "for a CONFIRM or REFUTE on an open finding, the prompt keeps its receipt rule"
  I2: "the attest prompt of a wave gate keeps its receipt rule"
assumes: []
```

AC-4 More than one oracle heading. A plan with more than one level-two heading whose name starts with "Reference oracles" (in any letter case, identical names included) has a plan problem that quotes the headings. The preview lists it and `create_impl_run` refuses the plan. Fails today: one section is read and the other is ignored.
```contract
ac: AC-4
requires:
  R1: "a plan with two or more Reference oracles headings outside fenced code and comments"
ensures:
  E1: "the preview reports a problem that quotes the headings, for two identical headings and for two that differ after the prefix, whichever section holds the declarations"
  E2: "create_impl_run refuses the plan and creates no run"
invariants:
  I1: "a plan with one such heading parses as before"
  I2: "a second heading inside fenced code or a comment is not counted"
assumes: []
```

AC-5 Oracle declarations that are not read. A line of the plan starts like an oracle declaration when, after any list marker, quote mark, emphasis, backtick, comment or HTML tag, its first visible text is an AC id followed by `reference step`. Every such line that is neither read as an oracle nor already reported is a plan problem that quotes the line as written. This holds in the oracle section, under any other heading, and inside an HTML block. The preview lists it and `create_impl_run` refuses the plan. Text inside an HTML comment, inside fenced code, or in a table row is ignored. The stage 5 rule for other list items in the section stays. Fails today: such lines vanish with no problem.
```contract
ac: AC-5
requires:
  R1: "a plan with a line that starts like an oracle declaration"
ensures:
  E1: "a declaration with a comment between its list marker and the AC id, with or without a space, is reported and the original line is quoted"
  E2: "a declaration directly under a tag line such as <br> or <details>, or after a comment or a block tag on its own line, is reported and quoted"
  E3: "a declaration under a heading that is not read as the oracle section (level three, underlined, numbered, bold, singular, in a list or in a quote) is reported and quoted, also when the plan has no Reference oracles section"
  E4: "create_impl_run refuses a plan with any of these and creates no run"
  E5: "the quoted line of an unreadable declaration includes a comment at its end"
invariants:
  I1: "text entirely inside an HTML comment or fenced code, on one line or several, is ignored with no problem"
  I2: "a valid declaration in the oracle section, with or without a comment at its end, parses to the same oracle as before with no new problem"
  I3: "a pin, a step or prose that mentions a declaration after other visible text gets no problem"
assumes: []
```

AC-6 Test-edit flags across repos. In a multi-repo build, a check counts as running a flagged file when it runs in the flag's repo and names the file, or when it runs in another repo and reaches the file through `$SPEC_RALPH_WS` or a relative path that leaves its repo. When such a path's repo cannot be worked out, a word with the file's name counts. A check that runs in another repo and names only its own file with the same path does not count. A step's `Files:` entries are matched in the step's own repo, as today. Fails today: a check of a task in another repo is never looked at, and a check of a task in the same repo counts wherever it runs.
```contract
ac: AC-6
requires:
  R1: "a multi-repo build with an open test-edit flag on a file in repo web, and an AC delivered by a task in repo api"
ensures:
  E1: "a check of that AC tagged for web that names the file holds the AC's obligations as blocked, naming the flag"
  E2: "a check that runs in api and names the file through $SPEC_RALPH_WS, quoted or not, with or without braces, or after a cd into the web repo, holds them the same way"
  E3: "a check that runs in api and names the file through a relative path that leaves its repo holds them the same way"
  E4: "with the flagged task operator-accepted while its flag is answered PROBLEM, complete is refused for the forms in E1, E2 and E3"
  E5: "a check that runs in one repo is not held by a flag on a file with the same path in the other repo"
invariants:
  I1: "the ACs of the flagged task itself are held as today"
  I2: "in a single-repo build, which checks are held does not change"
assumes: []
```

AC-7 Docs and release. The spec-ralplan skill text and the tracker README say how a finding with no pin is adopted and judged in a plan review. The known-issues rows KI-6, KI-7 and KI-8 of `rattle-s5-tracker-fixes`, KI-28 of `reference-oracle` and KI-12 of `acceptance-contracts` are marked fixed by this spec. The plugin and the tracker carry one minor version bump over the base. Fails today: the texts state the old rule and the rows are open.
```contract
ac: AC-7
requires:
  R1: "AC-1 to AC-6 delivered"
ensures:
  E1: "a test asserts that the spec-ralplan skill and the tracker README state the plan-citation rule for findings with no pin and for adopting a plan-text finding"
  E2: "the five known-issues rows carry a fixed status that names this spec"
  E3: "the plugin manifests and the tracker's server version carry one minor bump over the base and agree with each other"
invariants:
  I1: "no package manifest or lockfile gains a dependency"
assumes: []
```

## Stakes
- Never acceptable: something shown as passed that wasn't: an oracle declared in one of the forms of AC-4 and AC-5 that is not running and is not reported, a finding that reads FIXED when no lane other than the fix's author judged it on the current plan and the operator did not accept it, or a build that closes `complete` over a missed test-edit flag of the kinds in AC-6.
- Routine scale and workflow: one operator; plan reviews of 2 lanes over up to 3 cycles with 20 to 50 findings; builds of 3 to 12 tasks, a few of them across 2 or 3 repos; no plan uses reference oracles yet.
- Acceptable to ship and fix later: a check or a refusal that is too strict and stops valid work; a review or build already open at the update that meets the new rules; unclear wording.

## Non-goals
- CONFIRM and REFUTE on open findings, and rejecting a finding: they keep their receipt rules.
- Every other open known issue, and a second heading of any other plan section.
- An oracle written in a form that does not start with an AC id and `reference step`, for example in a table row.
- Making a finding adopted without a pin bind the build to verify it.
- Commands that run a flagged test without naming its file (a glob, a directory, a package script). They stay a known issue.
- Any outward change, such as closing issue #94.

## Open items
- No real multi-repo build was used to reproduce the third fix, only a hand-made build state.

## Ambiguity
| # | Entity | W | State | Basis |
|---|---|---|---|---|
| 1 | Scope | 3 | Locked | D1, D4 |
| 2 | Project state | 3 | Locked | verified lines above |
| 3 | What settles a plan fix with no pin | 3 | Locked | D2 |
| 4 | What adopts a plan-text finding | 2 | Locked | D3 |
| 5 | Second oracle heading | 2 | Locked | D5 |
| 6 | Hidden oracle declaration | 2 | Locked | D6, D8 |
| 7 | Multi-repo matching | 3 | Locked | D4, D9 |
| 8 | Approach | 3 | Locked | Alternatives, rounds 1 to 3 |
| 9 | Stakes | 2 | Locked | D7 |
| 10 | Release | 1 | Locked | D11 |
| 11 | Acceptance | 2 | Locked | approved |

Score 0% (0 / 26; 6% when offered for approval), threshold 10% (source: default). Weight changes: none.

## Challenge mode
Simplifier ran: no plan uses reference oracles yet, so the smallest version drops that item. The operator chose to keep it, with refusals instead of new parsing.
