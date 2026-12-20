# Evidence ledger: assumption registry, evidence-class report, dependency-based invalidation
> Status: APPROVED by user on 2026-12-19 (decided under Sid's standing instruction of 2026-12-19: Go at spec approval); spec amendments of plan review r-03356cb7 (F-003, F-007, F-011, F-024, F-032) written in at plan approval on 2026-12-19, decided under the same standing instruction

## Goal
Spec 2 of 4 from `docs/proposals/rattle-lessons.md` section 6 (items 3 and 4), built on S1 (`acceptance-contracts`). Give the `A-n` ids that contracts already list in `assumes` a registry: a claim, an optional tracker-run check, and a status derived only from tracker-run results. Write a completion report that sorts every obligation and assumption by evidence class (proposal 2.4). Replace S1's rule "satisfied evidence goes stale once the integration head moves" with a dependency rule: evidence taken at head H still holds at a later head when no path the obligation depends on changed in between, and goes stale, naming the changed paths, when one did. Reviewer judgments follow the same rule, which folds in S1 known issue KI-8.

## Project state
- Work: existing. A change to the review-tracker MCP server (`server/contract.mjs`, `server/obligations.mjs`, `server/impl.mjs`, the wave-merge runner `bin/wave-merge.mjs`, `bin/contract-check.mjs`), the spec-interview, spec-ralplan, spec-ralph and spec-flow skills, and the review-tracker README.
- What exists that the change must fit:
  - Obligation definitions are derived at `create_impl_run` and stored in `tracker.json` as `contract_obligations` with `dependencies` = the union of the `Files:` paths of the steps delivering the AC, `assumptions` = the AC's `assumes` ids, `checker`, `verify` and `pins` (verified: plugins/spec-workflow/review-tracker/server/impl.mjs:2195-2222).
  - Status is computed on read, never stored: `contractStatuses(s)` feeds the merges (`verification`, `merge_checks`, `local_checks` rows with `head_sha`), the current integration head, the review-accepted ACs, test-integrity holds and receipts into the pure `obligationStatuses` (verified: impl.mjs:3168-3220; plugins/spec-workflow/review-tracker/server/obligations.mjs:141-262).
  - Today's stale rule: every passing result must be at `currentHead`, otherwise `stale` with the oldest revision (verified: obligations.mjs:239-261). A `verify: review` clause is `satisfied` with `revision: head` once its AC's task is done on a FIXED attestation and never goes stale (verified: obligations.mjs:174-193; KI-8).
  - Every merge re-runs the AC checks that done tasks hold; a check whose delivering task is open or held back is deferred (`deferred_merge_checks`), and receipts may come from older revisions, so stale evidence comes from deferred or skipped checks, receipts and review judgments (verified: impl.mjs:8387, 8594).
  - The wave-merge runner already computes changed paths, but from the run's base to the merged head (`changed-files/merged.txt`), not from the previous merge (verified: plugins/spec-workflow/review-tracker/bin/wave-merge.mjs:158-163, 651). No merge record stores a changed-path list today.
  - `contract.mjs` accepts `assumes` as a list of `A-<n>` ids and nothing defines them (verified: plugins/spec-workflow/review-tracker/server/contract.mjs:213-222). Contract drift is classified by `classifyContractChanges` and cleared through `approve_contract_change` (S1 plan step 5).
  - The report is written by `writeReport`, which already has `## Contract obligations` and `## Contract changes` sections, and lists attest-only tasks and waived checks (verified: impl.mjs:11488, 11630-11670).
  - Tracker server 1.33.0, capability `acceptance_contracts`; dependencies are vendored (`server/node_modules`, exact pins).
- Limits:
  - Rattle is never a dependency.
  - `tracker.json` stays the only store; `assumptions.json` is a derived export written with the report.
  - Changed paths come only from stored merge records: no git diff while computing status (the current integration head is read as S1 reads it).
  - Runs opened before this ships keep building on resume: merges without stored changed paths fall back to the head rule, and specs without an assumption registry keep working (their `A-n` ids are reported `undefined`).
  - Merge execution is unchanged: every merge still runs every check it runs today. Dependency invalidation changes what the tracker concludes, not what it runs.
  - Tests stay lean: one test per behaviour in new `*.test.mjs` files under `review-tracker/test/`.
  - Work on `feat/rattle-lessons` in the worktree; the live tree `~/Projects/spec-workflow` is not edited except by the merge and install Sid approved after the build.

## Fact base
- Codebase: `~/Projects/spec-workflow-rattle` (branch `feat/rattle-lessons`, head d7178f5b), single repo.
- Research (verified): see Project state.
- Research (unverified): `currentIntegrationHead` (impl.mjs:3044-3052) returns the last integration head per repo, a `headsSnapshot` for workspace builds; receipts carry a `revision` via `receiptRevision`.
- User: proposal `docs/proposals/rattle-lessons.md` (Sid, 2026-12-18) sections 2.4, 2.6 and 6; S1 spec D1 and Non-goals; Sid's standing instruction (2026-12-19) to drive S2-S4 and decide interview questions with the recommended option, checked with the advisor where scope or safety changes.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | One spec for items 3 and 4 (S1 D1). | S1 R1 | Serial specs, one build per repo. |
| D2 | Assumptions are defined in the spec, in a `## Assumptions` section holding one fenced ```` ```assumptions ```` YAML block: a mapping `A-<n>` → `{claim, check?}`. Human-approved with the spec, like contracts. Decided under Sid's standing instruction. | R1 | Same reason as S1 D2: the plan or a lane must not redefine what the build assumes. |
| D3 | An assumption is `validated` only by a tracker-run check: its `check` command runs at every wave merge on the merged head; pass at the current head → `validated`, fail → `violated`, infrastructure error → `unverified` with the reason; no `check` or no result → `unverified`. No operator or model tool marks one validated. Decided under Sid's standing instruction. | R1 | S1 D3: authority rests on which process writes the result. |
| D4 | An `unverified` assumption is reported and does not block `complete`. A `violated` assumption makes every obligation that assumes it `blocked` (reason `assumption A-n violated`), so `complete` is refused through S1's existing rule. A failing assumption check creates no verification task. Decided under Sid's standing instruction. | R1 | Ship and fix; lanes cannot repair the environment, so a task would loop. |
| D5 | `assumptions.json` is a derived export written beside `report.md` every time the report is written; `tracker.json` stays the store and `impl_status` returns the same data. Decided under Sid's standing instruction. | R1 | S1 limit: no parallel result store. |
| D6 | Each recorded wave merge stores `changed_paths`: the paths changed between the previous merge's head (the run's base for the first merge) and this merge's head, per repo with the alias prefixed on a workspace build. Status reads them and runs no git diff (the current head is read as S1 reads it). Decided under Sid's standing instruction. | R1 | Keeps status computed on read. |
| D7 | Dependency rule: a passing result (merge row or receipt) taken at head H counts as current at the current head when every merge after H has stored `changed_paths` and none of them touches the obligation's dependency set; the obligation is then `satisfied` with `evidence_class: machine`, `revision: H` and `carried: true`. When one touches it, the obligation is `stale` with `invalidated_by`, a list of `{wave, paths}` entries, one per merge that touched the set. Dependency set = the definition's `dependencies` plus the explicit file operands of its checker commands (every literal operand that contains `/`). Decided under Sid's standing instruction. Amended 2026-12-20 (post-approval, approved by Sid during the build): a receipt never carries; its entry always takes the head rule. | R1 | Finer than "head moved", as item 4 asks. |
| D8 | Fallback: an empty dependency set, or any merge after H with no stored `changed_paths` (merges recorded before this ships), uses S1's head rule. Decided under Sid's standing instruction. | R1 | The failure to avoid is a false `satisfied`. |
| D9 | Reviewer judgments follow D7/D8: a review judgment's revision is the head of the latest recorded merge that landed an accepted (FIXED) lane of a task carrying the AC (the head current when the attester answered predates the lane's own change, which would invalidate it at once); it is re-judged when a new task for that AC is accepted and lands, or when the operator closes a re-judge task whose lane made no change with `resolve_task accepted` and that lane's branch appears in a recorded merge (an operator re-judgment, F-024/F-032); a later dependency change makes the review obligation `stale` with `invalidated_by`. Folds in KI-8. KI-1, KI-22 and other S1 known issues stay out. Decided under Sid's standing instruction. | R1 | Review judgments today never go stale. |
| D10 | Report: a `## Evidence by class` section with six buckets: established by tracker-run checks (machine, at the current head or carried), supported by reviewer judgment, checked within bounded models (always `none` in S2; spec-guard evidence is S4), environmental assumptions still unverified (each with the obligations that assume it), outside verification scope (waived checks, attest-only tasks, ACs with a `no test:` line, `undefined` assumption ids), and not established (every obligation not satisfied, with status and reason). Decided under Sid's standing instruction. | R1 | Proposal 2.4. |
| D11 | Assumption registry drift is classified like contract drift: a changed `claim` or a changed or removed `check` → `pending_approval`; an added assumption → `permitted`; removing an assumption that a contract still names → `block`. It clears through `approve_contract_change`. Decided under Sid's standing instruction. | R1 | Prevents weakening an assumption silently mid-build (proposal 2.3). |
| D12 | An `assumes` id with no registry entry is reported as `undefined` (in `impl_status`, the report and `assumptions.json`) and `contract-check.mjs` prints it as a warning; it is not refused. Decided under Sid's standing instruction. | R1 | Specs approved under 1.33.0 write bare ids. |
| D13 | Release 1.34.0 / plugin 0.34.0 with capability `evidence_ledger`, added to spec-flow's server preflight. Decided under Sid's standing instruction. | R1 | The repo's release convention. |
| D14 | Stakes as S1: ship and fix; nothing release-blocking beyond the defaults. | S1 R3 | Sid's choice for this series. |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Leave invalidation at "head moved"; report only | Smallest; delivers item 3 but not item 4, and review judgments stay never-stale | Rejected | R1 |
| Skip unaffected checks at merges (true incremental reverification) | Saves merge time; changes what runs, so a wrong dependency set hides a failure on the final head | Rejected (non-goal) | R1 |
| Compute changed paths with git at status time | No new merge field; makes status impure and slow, and breaks for removed worktrees | Rejected | R1 |
| Operator tool to mark an assumption validated | Covers assumptions with no check; a recorded judgment would read as machine evidence unless classed separately | Rejected | R1 |
| Separate `assumptions.json` as an operator-maintained store | Editable outside the spec; a second store and no approval trail | Rejected | R1 |
| Refuse builds whose contracts name undefined assumption ids | Strict; breaks specs approved under 1.33.0 | Rejected | R1 |

## Unconfirmed assumptions
- A merge's `changed_paths` can be computed in the wave-merge runner (it already diffs from the base) or in `record_wave_merge` from the previous merge head; the plan chooses.
- An assumption check row is kept apart from `merge_checks` so a failing one does not count against the merge's `all_checks_passed` or create a task (D4).
- A `Files:` entry ending in `/` matches every path under it; other entries match exactly.

## Assumptions
```assumptions
A-1:
  claim: "Every wave merge recorded after this ships runs under a tracker that stores changed_paths"
A-2:
  claim: "The Files: lines of the plan steps list the paths whose change can alter the outcome of the AC checks"
```

## Acceptance criteria
AC-1 Assumption registry parsing. A spec with a `## Assumptions` section holding one ```` ```assumptions ```` block parses into one entry per `A-<n>` with `claim` (required, non-empty) and optional `check`. Invalid YAML, an unknown key, a bad id, an empty claim or two blocks are refused with an error naming the problem. A contract `assumes` id with no entry is reported `undefined`, and `contract-check.mjs` prints it as a warning and still exits 0 when coverage is complete. Fails today: no registry parser exists.
```contract
ac: AC-1
ensures:
  E1: "A valid assumptions block parses into one entry per A-n id with its claim and optional check"
  E2: "A malformed assumptions block is refused with an error naming the problem"
assumes:
  - A-2
```

AC-2 Assumption status from tracker-run checks. A build created from a spec with a registry stores it with the contract snapshot. Each assumption with a `check` has that command run at every wave merge on the merged head, recorded apart from the merge checks. Its status is `validated` when the check passed at the current head, `violated` when it failed, `unverified` (with the reason) on an infrastructure error, with no check, or with no result yet. A failing assumption check creates no task and does not fail the merge. `impl_status.assumptions` lists `{id, claim, status, evidence, affects}` where `affects` names the obligations that assume it. Fails today.
```contract
ac: AC-2
ensures:
  E1: "An assumption's status is validated, violated or unverified computed only from its tracker-run check results at the current head"
  E2: "A failing assumption check creates no task and does not fail the merge"
```

AC-3 Violated assumptions block their obligations. Every obligation whose AC assumes a `violated` assumption shows `blocked` with reason `assumption A-n violated`, and `close_impl_run complete` is refused listing it. An `unverified` assumption changes no obligation status and does not block `complete`. Fails today.
```contract
ac: AC-3
ensures:
  E1: "An obligation that assumes a violated assumption is blocked and complete is refused"
invariants:
  I1: "An unverified assumption never changes an obligation status or blocks complete"
```

AC-4 Changed paths per merge. Each wave merge recorded after this ships stores `changed_paths`: the repo-relative paths changed between the previous merge's head (the run's base for the first merge) and the new head, alias-prefixed per repo on a workspace build. Fails today: no merge stores changed paths.
```contract
ac: AC-4
ensures:
  E1: "A recorded wave merge stores changed_paths equal to the paths changed since the previous merge head"
```

AC-5 Dependency-based invalidation of machine evidence. An obligation whose passing evidence was taken at head H shows `satisfied` with `evidence_class: machine`, `revision: H` and `carried: true` at a later head when every merge after H stored `changed_paths` and none touches its dependency set (its `dependencies` plus the explicit file operands of its checker commands; an entry ending in `/` covers paths under it). When a later merge touches the set, it shows `stale` with `invalidated_by: [{wave, paths}, ...]`, one entry per merge that touched it. With an empty dependency set, or a later merge with no stored `changed_paths`, S1's head rule applies unchanged. Fails today: any head move makes it stale.
```contract
ac: AC-5
ensures:
  E1: "Passing evidence carries to a later head as satisfied with carried true when no later merge touches the dependency set"
  E2: "A later merge that touches the dependency set makes the obligation stale naming the changed paths"
invariants:
  I1: "With an empty dependency set or a later merge lacking changed_paths the head rule decides"
assumes:
  - A-1
  - A-2
```

AC-6 Reviewer judgments go stale on dependency change. A `verify: review` obligation takes as its revision the head of the latest merge that landed an accepted lane of a task carrying its AC (a lane attested FIXED, or a no-change re-judge lane the operator accepted); it stays `satisfied` (`reviewer_judgment`) while the AC-5 rule finds no dependency change after that head, and shows `stale` with `invalidated_by` once one is found (or, under the fallback, once the head moves). Fails today: review judgments never go stale (KI-8).
```contract
ac: AC-6
ensures:
  E1: "A review obligation becomes stale with invalidated_by once a merge after the merge that landed its accepted lane touches its dependency set"
```

AC-7 Assumption drift. When a resumed or re-read build's assumption registry differs from the stored snapshot, a changed `claim` or a changed or removed `check` is `pending_approval`, an added assumption is `permitted`, and removing an assumption a contract still names is `block`; each is recorded in `contract_changes` and held or blocked exactly like a contract change, clearing through `approve_contract_change`. Fails today: the registry is not snapshotted.
```contract
ac: AC-7
ensures:
  E1: "A changed assumption claim or check is held for approve_contract_change and an added assumption is permitted"
  E2: "Removing an assumption that a contract names blocks the build until restored"
```

AC-8 Evidence-class report and assumptions.json. The report gains `## Evidence by class` with the six buckets of D10, every obligation in exactly one bucket and each unverified or undefined assumption listed with the obligations it affects. Each time the report is written, `assumptions.json` is written beside it with `revision` (the current integration head) and `assumptions: [{id, claim, status, evidence, affects}]`. Fails today.
```contract
ac: AC-8
ensures:
  E1: "The report lists every obligation in exactly one of the evidence-class buckets"
  E2: "assumptions.json is written beside the report with the revision and every assumption's status, evidence and affected obligations"
```

AC-9 Skills, docs and release. `skills/spec-interview/SKILL.md` adds the `## Assumptions` section with an `assumptions` block to its template; `skills/spec-ralplan/SKILL.md` says assumption checks run at every merge and how `contract-check.mjs` reports undefined ids; `skills/spec-ralph/SKILL.md` and `skills/spec-flow/SKILL.md` describe `impl_status.assumptions`, carried and invalidated evidence and the evidence-class report; spec-flow's server preflight requires `evidence_ledger`; the review-tracker README gets an `## Evidence ledger (1.34.0)` section and its status-precedence text matches the code (KI-17). `SERVER_VERSION` is 1.34.0 and the plugin 0.34.0. Checked by a static test and the release test.
```contract
ac: AC-9
ensures:
  E1: "The skills and README describe the assumption registry, dependency invalidation and the evidence-class report"
  E2: "The server reports version 1.34.0 with capability evidence_ledger and the plugin manifests say 0.34.0"
```

## Stakes
- Never acceptable: None beyond the defaults (Sid: ship and fix all). The standing instruction asks that findings touching contract integrity, evidence or completion verdicts be fixed when MAJOR.
- Routine scale and workflow: one operator; a few builds a week, each with 5-15 ACs and up to 8 waves; tracker.json per build is the store.
- Acceptable to ship and fix later: a stale shown where a carry was possible, report wording, an assumption shown `unverified` that a check could have validated, misclassified registry drift.

## Non-goals
- Skipping checks at merges for unaffected obligations (true incremental reverification).
- An operator or model tool that marks an assumption validated.
- Spec-guard (bounded-model) evidence in the report beyond the empty bucket, E1-E5 classes, and conformance (S4).
- Reference implementations and property-based differential testing (S3).
- S1 known issues other than KI-8 and KI-17.
- Lean or any proof assistant; Rattle as a dependency.

## Open items
- The build needs the worktree's environment recipe for `base_branch: feat/rattle-lessons` in the S2 build clone (stage 3 precondition), as for S1.

## Ambiguity
Score 4.5%, threshold 10% (source: default). Weight changes: none. Round 1 decided under Sid's standing instruction (2026-12-19) with the advisor's review.

## Challenge mode
Simplifier: the smallest version (report-only, head rule kept) was weighed and rejected because it leaves item 4 and KI-8 undone; true incremental reverification was rejected as larger and riskier.
