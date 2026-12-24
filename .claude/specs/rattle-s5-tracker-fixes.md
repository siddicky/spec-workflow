# Stage 5 tracker fixes: four results that read better than they are
> Status: APPROVED by user on 2026-12-23

## Goal

Stage 5 of the Rattle lessons work (`docs/proposals/rattle-lessons.md`; items 1-6 are merged, item 7 is optional research). Four independent fixes in the review tracker:

1. A malformed reference-oracle bullet is dropped silently and the build runs without the oracle (KI-27 of `reference-oracle`).
2. A review clause delivered by several steps reads as passed by the reviewer when only one of them was judged FIXED (KI-22 of `acceptance-contracts`).
3. A weakened-test flag is missed when a check command quotes the test path or starts with `cd` (KI-11 of `acceptance-contracts`).
4. In a plan review, the tracker takes FIXED without a receipt on a finding tied to a plan pin but refuses PARTIAL and NOT-FIXED, and the default prompt asks for a receipt that cannot exist (GitHub issue #94).

And one failure: the experiment export stops with `Invalid string length` on a large archive (reported in PR #98).

## Project state
- Work: existing. Changes to tracker code that ships today (plugin 0.42.1, tracker 1.42.1).
- What exists that the change must fit:
  - Oracle section parser: `parseReferenceOracleSection` skips every line that does not match `BULLET` (`- AC-<n>:`), with no problem reported. verified: review-tracker/server/reference-oracle.mjs:6, :75-92. The plan parser adds its problems to the plan's problems, which the preview prints and `create_impl_run` refuses. verified: server/impl.mjs:1440-1448.
  - Review clauses: `reviewJudgments` credits an AC as soon as any one task carrying it is done with a FIXED judgment; `landingHead` gives the revision. verified: server/impl.mjs:3493-3524. `reviewStatus` turns that into `satisfied` / `reviewer_judgment`, or `stale` when a later merge changed a dependency (`carries`). verified: server/obligations.mjs:106-150, :169-209. `complete` is refused while any obligation is not `satisfied`. verified: server/impl.mjs:3665-3669. The report sorts obligations into evidence groups. verified: server/evidence-report.mjs:1-17, :56-85.
  - Test-edit flags: `contractHolds` blocks the obligations of an AC whose check names the flagged file, through `commandNamesFile` and `namedPathsOf`. `namedPathsOf` reads only the first simple command, only unquoted words, and nothing after `cd`. verified: server/impl.mjs:2339-2344, :3374-3426, :12898-12912. `namedPathsOf` also decides which step a Verification command waits for. verified: server/impl.mjs:12867.
  - Plan review attestations: a verdict on a runtime run needs an OrbStack receipt, except FIXED on a finding tied to a pin of the gated plan. verified: server/review-tracker.mjs:2982-3010. The plan under review is always left out of the container snapshot. verified: server/review-tracker.mjs:1748, :1794; server/orbstack.mjs:112. The default prompt says every FIXED needs a receipt. verified: server/review-tracker.mjs:2672-2673.
  - Export: `exportExperiment` returns one object with every snapshot under `histories`, and the command prints it with one `JSON.stringify`. verified: server/experiment.mjs:321-423, bin/experiment.mjs:31-32. The study tools call `exportExperiment` directly and never read the printed file. verified: bin/study.mjs:45, bin/study-packet.mjs:145, bin/study-analyze.mjs:307.
- Limits:
  - `guard-record.mjs`, `guard-maintain.mjs` and the KI-69 model and conformance directories are not changed: the S4 report is bound to their hashes.
  - `exportExperiment`'s return value does not change.
  - `namedPathsOf`'s result for Verification commands does not change.
  - No new dependency.

## Fact base
- Codebase: `plugins/spec-workflow/` in this repo: the tracker (`review-tracker/`), and the spec-ralph, spec-ralplan and spec-flow skill texts.
- Research (verified, reproduced 2026-12-23 on 22526bc9 with throwaway scripts against temporary repos):
  - A plan with `- **AC-1**: reference step ...` or `- AC-1 reference step ...` creates a build with 0 oracles, and the preview says nothing about oracles.
  - A two-step AC with a `verify: review` clause closes `complete` with the clause `satisfied` / `reviewer_judgment` when step 1 is FIXED and step 2 is waived, and when step 2 is rated PARTIAL and then operator-accepted.
  - With the flagged step carrying no AC and accepted by the operator while its flag is answered PROBLEM, `node "test/t.test.mjs"` and `cd . && node test/t.test.mjs` close `complete`; `node test/t.test.mjs` is refused.
  - On a finding tied to a pin, FIXED with no receipt is taken; PARTIAL and NOT-FIXED are refused. The same with the plan committed and untracked, and the container source holds the spec but not the plan in both cases.
  - On the real `rattle-lessons` archive the export fails. Pretty-printed, `histories` is 814 MB (1786 snapshots, largest single one 2 MB) and everything else 17 MB. Node's string limit is about 537 MB.
- Research (unverified): that the default prompt is what made reviewers answer PARTIAL in the S1 runs behind issue #94. The code contradiction is reproduced; its effect on those runs is inferred.
- User: rounds 0 to 4 below.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Scope is these fixes and nothing else. | 0 | Operator's answer to the short list. |
| D2 | A review clause with a step the operator accepted without a FIXED judgment, or waived, reads "accepted by operator". It has its own group in the report with the step and the operator's reason, does not block `complete`, and never counts as reviewer judgment. | 1 | Operator's answer: the ruling finishes the build but is shown for what it is. |
| D3 | On a finding tied to a plan pin, PARTIAL and NOT-FIXED are taken without a receipt when the evidence cites plan lines. The prompt names the pin and says no receipt is needed. The plan stays out of the container. | 1 | Operator's answer. |
| D4 | Never acceptable: something shown as passed that wasn't. | 1 | Operator's answer; the other three offered were left out. |
| D5 | A list item in the oracle section that does not parse is refused at preview and at build creation, with the line quoted. The parser does not learn bold or other variants. | 2 | Operator's answer. |
| D6 | The flag check reads every command in the line, quoted paths and a plain `cd`. When the folder cannot be worked out, it matches on the file name. | 3 | Operator's answer: holding too much is better than missing a flag. |
| D7 | A plain export leaves histories out and says so; an option writes everything in pieces. | 0, 3 | Operator's answer: 17 MB instead of 814 MB. |
| D8 | One release for all of it: a minor version bump of the plugin and the tracker over what main carries at merge time. | 3 | Operator's answer. |
| D9 | A step closed `on_base` is not an operator ruling: a review clause with such a step stays pending until a re-judge task for its AC is judged FIXED, or the operator accepts that re-judge task, which reads as accepted by operator (D11). | 4 | Operator's answer: spec-ralph may close a step this way without the operator. |
| D10 | An accepted-by-operator clause goes stale like a reviewer's judgment when a later merge changes its dependencies, and a re-judge task clears it. | 4 | Operator's answer: the ruling covers the code it was made on. |
| D11 | The operator's acceptance of a later re-judge task clears a step closed `on_base`, or done with only reviewer notes, as accepted by operator, never as reviewed. | plan review | Operator's answers on 2026-12-23: a re-judge lane that changes nothing is never sent to a reviewer, so the clause would have no way out. |
| D12 | `*` and `+` stay valid markers of an oracle declaration. | plan review | Operator's answer on 2026-12-23: "Keep * and + working". |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Leave the review clause pending until a new review says FIXED | Stricter, but the operator's ruling alone could no longer finish a build | Rejected | 1 |
| Put the plan in the review container | Reviewers could take receipts on plan text, but every plan edit would change the snapshot receipts are checked against | Rejected | 1 |
| Exact path only for test-edit flags | Never holds the wrong check, but a flag is still missed when the folder is unclear | Rejected | 3 |
| Refuse a check whose folder is unclear at build creation | Strictest, but existing plans would need editing | Rejected | 3 |
| Export everything by default, in pieces | Keeps today's content, but the file is too large for Node to load in one piece | Rejected | 3 |
| Export a folder with one history file per run | Every file loads, but the output is no longer one file | Rejected | 3 |
| Split into two or four releases | Easier to undo one fix, but more reinstalls | Rejected | 3 |
| Leave all of it as known issues (smallest) | No work, but three of them let a build or review pass wrongly | Rejected | 0 |

## Unconfirmed assumptions
None

## Assumptions
None

## Acceptance criteria

AC-1 Oracle bullets. In a plan's `## Reference oracles` section, outside fenced code, every list item that is not a valid `- AC-<n>: ...` declaration, and every other line that starts with an AC id (with or without emphasis or backticks), is a plan problem that quotes the line. A `*` or `+` marker in place of the `-` is valid too, as today. The preview lists it and `create_impl_run` refuses the plan. Other prose is ignored, and valid sections parse as before. Fails today: such lines are skipped and the build is created without the oracle.
```contract
ac: AC-1
requires:
  R1: "a plan with a Reference oracles section, for a build that does not exist yet"
ensures:
  E1: "each of the forms bold id, backticked id, missing colon, dash instead of colon, and numbered item is reported by the preview as a problem that quotes the line"
  E2: "create_impl_run refuses a plan with such a line and creates no run"
  E3: "a line that starts with an AC id without being a list item is reported and refused the same way"
invariants:
  I1: "a section of valid declarations with ordinary prose between them parses to the same oracles as before, with no new problem"
assumes: []
```

AC-2 Review clauses over several steps. For a `verify: review` clause, the tasks that count are the plan's tasks for its AC, whoever holds their work after a hand-over, and re-judge tasks routed for that AC. The clause is `pending` while any of them is open. It is `satisfied` / `reviewer_judgment` only when each is done with a FIXED judgment of its final head and has landed. When every one is closed and at least one was operator-accepted without a FIXED judgment, or waived, its status is `operator_accepted`, with a reason naming each such task and the operator's words. When one was closed `on_base`, the clause stays `pending` and names it. The same holds for one that is done with no FIXED judgment and no ruling. Either becomes `operator_accepted` when the operator accepts a later re-judge task for the AC and that task's lane lands. A later merge that changes the clause's dependencies makes an `operator_accepted` clause `stale` by the same rule as a reviewer's judgment. A later re-judge task for the AC that is judged FIXED and lands settles the whole clause. A task made from a gate finding, a failed verification or a merge conflict never settles a clause its plan tasks left open or unreviewed. Fails today: one FIXED task satisfies the clause.
```contract
ac: AC-2
requires:
  R1: "a contracted build with a verify: review clause on an AC"
ensures:
  E1: "with one of two delivering tasks FIXED and landed and the other still open, the clause is pending and names the open task"
  E2: "with one task FIXED and the other waived, the clause is operator_accepted and its reason names the waived task and the operator's reason"
  E3: "with one task FIXED and the other rated PARTIAL and then operator-accepted, the clause is operator_accepted, also when both land in the same merge"
  E4: "with every delivering task FIXED and landed, the clause is satisfied with evidence class reviewer_judgment"
  E5: "a later re-judge task for the AC that is judged FIXED and lands turns an operator_accepted clause into satisfied with evidence class reviewer_judgment"
  E6: "a gate-finding, verification or merge-conflict task judged FIXED leaves an operator_accepted clause operator_accepted"
  E7: "with one task FIXED and the other closed on_base, the clause is pending and names the on_base task"
  E8: "a later merge that changes a dependency of an operator_accepted clause makes it stale, and complete is refused for it"
invariants:
  I1: "a clause is never satisfied with evidence class reviewer_judgment while a task that counts for it is open, waived, or closed without a FIXED judgment, unless a later re-judge task was judged FIXED and landed"
  I2: "machine clauses keep their status rules"
assumes: []
```

AC-3 What the operator sees for an accepted clause. `complete` is not refused because of an `operator_accepted` clause; it is still refused for every other unsatisfied status. The build report's `## Evidence by class` has a group "Accepted by the operator" that lists each such clause with the task and reason, and no such clause appears under "Supported by reviewer judgment". An operator-accepted single-step review clause, which blocks `complete` today, is treated the same way. Fails today: no such status or group exists.
```contract
ac: AC-3
requires:
  R1: "a build whose tasks are all closed and whose only non-satisfied obligations are operator_accepted"
ensures:
  E1: "close_impl_run complete is not refused for the operator_accepted obligations"
  E2: "the report lists each one in the group Accepted by the operator with its task and reason"
  E3: "close_impl_run complete is refused when any obligation is pending, stale, violated, inconclusive or blocked"
invariants:
  I1: "each obligation is listed in exactly one evidence group"
assumes: []
```

AC-4 Test-edit flags. A check command counts as running a flagged test file when any simple command in the line names it: as a quoted or unquoted literal word, relative to the folder set by the literal `cd` commands before it, or relative to the repo root when there are none. When the folder cannot be worked out (a `cd` with an expansion or outside the repo, a subshell or shell script string, or a line the parser cannot read), a word with the same file name counts. Fails today: quoted paths and anything after `cd` are missed.
```contract
ac: AC-4
requires:
  R1: "a build with an open test-edit flag on a file, and another AC whose check command runs that file"
ensures:
  E1: "a single- or double-quoted path holds the AC's obligations as blocked, naming the flag"
  E2: "a path after a literal cd, and a path in a later command of the line, hold them the same way"
  E3: "a command whose folder cannot be worked out holds them when a word has the flagged file's name"
  E4: "with the flagged task operator-accepted while its flag is answered PROBLEM, complete is refused for the quoted and the cd form"
invariants:
  I1: "a command whose folder is known and that names only a different file with the same name is not held"
  I2: "which step a Verification command waits for does not change"
assumes: []
```

AC-5 Verdicts on a finding tied to a plan pin. In a plan review with a deployment, on an adopted finding tied to a pin of the gated plan, PARTIAL and NOT-FIXED are recorded without a receipt when their evidence cites at least one line of the plan (`plan:<line>` or `<plan path>:<line>`, within the file). Without a citation they are refused with a message that says how to cite. A recorded PARTIAL or NOT-FIXED holds the gate as it does today. FIXED on such a finding, and every verdict on a finding with no pin, keep today's rules. Fails today: PARTIAL and NOT-FIXED are refused for want of a receipt.
```contract
ac: AC-5
requires:
  R1: "a plan review run with a deployment and an adopted finding whose fix has landed and is tied to a pin of the gated plan"
ensures:
  E1: "PARTIAL and NOT-FIXED citing a line of the plan are recorded with no receipt, through attest and through record_result"
  E2: "PARTIAL or NOT-FIXED with no plan citation, or one past the end of the file, is refused and the message says how to cite"
  E3: "after a recorded PARTIAL or NOT-FIXED the gate is not OPEN for that finding"
invariants:
  I1: "a verdict on a finding with no pin still needs a receipt"
  I2: "the result is the same whether the plan file is committed or untracked"
assumes: []
```

AC-6 The default attestation prompt. For a finding tied to a pin of the gated plan, the prompt names the pin, says that no receipt is needed or possible for it because the plan is not in the container, and asks for plan line citations in every verdict. The receipt rule is stated only for the findings it applies to. The spec-ralplan skill text says the same, and no text says that committing the plan puts it in the container. Fails today: the prompt says every FIXED needs a receipt and never names the pin.
```contract
ac: AC-6
requires:
  R1: "assign_task kind=attest with no prompt_file on a plan review run with a deployment"
ensures:
  E1: "for a pinned finding the prompt names its pin, says no receipt is needed, and asks for plan line citations"
  E2: "in a prompt with one pinned and one unpinned finding, the receipt rule applies by name to the unpinned one only"
  E3: "an answer that follows the prompt for the pinned finding is accepted for each of FIXED, PARTIAL and NOT-FIXED"
invariants:
  I1: "the prompt for a run with no pinned finding keeps its receipt rule"
assumes: []
```

AC-7 Experiment export. `experiment.mjs export <manifest|archive>` prints one JSON document with everything it has today except `histories`, plus a field that says histories were left out, how many runs and snapshots that is, and which option includes them. With the option, it prints the same content as today, written in pieces so that no single string holds the whole output. A failed write ends with a non-zero exit code. `docs/experiments.md` describes both forms. Fails today: a large archive fails with `Invalid string length`, and there is no option.
```contract
ac: AC-7
requires:
  R1: "a readable experiment archive"
ensures:
  E1: "the default output is valid JSON with manifest, runs, calls, observations, diagnostics and limitations, no snapshot content, and the counts of left-out runs and snapshots"
  E2: "with the option, the output parses to the same value as exportExperiment returns, apart from exported_at"
  E3: "with the option, an export whose total size is over the largest string the process may build succeeds"
  E4: "a write error ends the command with a non-zero exit code"
invariants:
  I1: "the return value of exportExperiment does not change"
assumes: []
```

AC-8 Docs and release. The spec-ralph skill text and the tracker README describe `operator_accepted` and the flag rule. The known-issues rows are updated: `reference-oracle` KI-27, `acceptance-contracts` KI-11 and KI-22 as fixed by this spec, and `acceptance-contracts` KI-8 as fixed by the evidence-ledger work. The plugin and the tracker carry one minor version bump over the base. Fails today: none of this text exists.
```contract
ac: AC-8
requires:
  R1: "AC-1 to AC-7 delivered"
ensures:
  E1: "a test asserts that the spec-ralph skill and the tracker README describe operator_accepted and its report group"
  E2: "the four known-issues rows carry a fixed status that names the spec that fixed them"
  E3: "the plugin manifests and the tracker's server version carry one minor bump over the base, and agree with each other"
invariants:
  I1: "no package manifest or lockfile gains a dependency"
assumes: []
```

## Stakes
- Never acceptable: something shown as passed that wasn't: an oracle that was declared and is not running, a clause credited to a reviewer who did not judge it FIXED, a build that closes `complete` over a missed test-edit flag of the kinds in AC-4, or a finding that reads FIXED because the reviewer's other verdicts could not be recorded.
- Routine scale and workflow: one operator; builds of 3 to 12 tasks; plan reviews of 2 lanes over up to 3 cycles with 20 to 50 findings; experiment archives up to about 1 GB; exports by hand.
- Acceptable to ship and fix later: a check that is too strict and stops valid work; an older run that needs a workaround after the upgrade; an export that leaves something out without saying so; unclear wording; a slow full export.

## Non-goals
- Showing E4 in the guards section, conformance for guards other than KI-69, and Lean.
- Every other open known issue, including `acceptance-contracts` KI-12 (the same flag miss across repos of a workspace) and `reference-oracle` KI-28 (the oracle section given twice).
- Commands that run a flagged test without naming its file: a glob, a directory or a package script. They are missed today and stay a known issue.
- A receipt rule for plan findings that have no pin.
- Changes to how a machine clause of a waived AC is reported.

## Open items
- Receipt by hand, after the build: a full and a default export of the real `rattle-lessons` archive.
- Issue #94's text names the wrong cause. Correcting it on GitHub is outward, so it waits for the operator.

## Ambiguity
| # | Entity | W | State | Basis |
|---|---|---|---|---|
| 1 | Scope | 3 | Locked | D1 |
| 2 | Project state | 3 | Locked | verified lines above |
| 3 | Approach | 3 | Locked | Alternatives, rounds 0, 1 and 3 |
| 4 | Review-clause rule | 3 | Locked | D2 |
| 5 | Verdicts on pinned findings | 2 | Locked | D3 |
| 6 | Export contents | 2 | Locked | D7 |
| 7 | Oracle refusal | 2 | Locked | D5 |
| 8 | Flag matching | 2 | Locked | D6 |
| 9 | Stakes | 2 | Locked | D4 |
| 10 | Release | 1 | Locked | D8 |
| 11 | `on_base` and staleness of accepted clauses | 1 | Locked | D9, D10 |

Score 0% (0 / 24), threshold 10% (source: default). Weight changes: entity 11 added in round 3, when the code showed the two cases.

## Challenge mode
Simplifier ran: the smallest version is the three wrong-pass fixes and the verdict rule, with the export left as a known issue. The operator chose to include the export.
