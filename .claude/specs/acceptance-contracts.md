# Acceptance contracts and verification obligations
> Status: APPROVED by user on 2026-12-18

## Goal
Spec 1 of 4 from `docs/proposals/rattle-lessons.md` section 6 (items 1 and 2). Give every acceptance criterion a machine-readable contract (requires / ensures / invariants / assumptions) in the approved spec, turn each ensures and invariant clause into a verification obligation the tracker owns, let only tracker-run checks mark an obligation satisfied, and refuse or hold any change that weakens the approved contract (the dispositions table of proposal 2.3). The tracker, not the orchestrator, decides which obligations remain outstanding.

Later specs, each interviewed after this one lands on `feat/rattle-lessons`: S2 evidence ledger (items 3, 4: `assumptions.json`, completion report by evidence class, dependency-based invalidation), S3 reference implementation and property testing (item 5), S4 KI-69 model-to-code conformance (item 6).

## Project state
- Work: existing. A change to the review-tracker MCP server and the spec-interview, spec-ralplan, spec-ralph and spec-flow skills.
- What exists that the change must fit:
  - The plan parser `parsePlan` (`plugins/spec-workflow/review-tracker/server/impl.mjs:1167`) reads the AC trace table, `## Pins` (`P-n.m` per AC) and `## Verification` bullets; each Verification bullet already becomes an obligation `{claim, cmd, state: active|deferred|blocked, waiting_on}` (verified: impl.mjs:11070-11100).
  - The spec is found beside the plan as `<slug>.md` (verified: impl.mjs:2086-2105); the tracker hashes the plan at `create_impl_run` and never the spec.
  - Run-level change tracking `stamp` / `unverified` against the last merge's `seq` (verified: impl.mjs:3260-3272); `completeBlockers` (impl.mjs:5013) refuses `complete`.
  - Results the tracker itself produces: lane `result.json` written by the runner `bin/lane-iter.mjs`, wave merge check rows `{ac, cmd, exit, env}` on `wave.merge`, OrbStack receipts from `run_claim_check` bound to a source fingerprint (`orbstack.mjs:638`, `:1867`).
  - Tamper checks on check scripts and protected paths (verified: impl.mjs:1554-1575) and the operator-approval pattern `approve_protected_edit` (verified: impl.mjs:10298-10330); test-edit weakening heuristics in `jev-integrity.mjs:697`.
  - `impl_status` with `next` from `nextHints` (impl.mjs:9292) and `next_actions` (`orchestration.mjs:439`).
  - Run options fixed at creation such as `monotonic_gate` and `plan_adherence` (review-tracker.mjs:1619-1620).
  - Dependencies are vendored: `server/node_modules` is committed and `package.json` pins exact versions (ajv, markdown-it, acorn, picomatch, sh-syntax).
- Limits:
  - Rattle is never a dependency.
  - Runs already open when this ships keep building on resume (they are not refused for lacking a contract).
  - Reuse the existing receipts, merge results, `impl_status.next` and approval patterns; no parallel result store.
  - Tests stay lean: one test per behaviour, in new `*.test.mjs` files under `review-tracker/test/`.
  - No edits on `main` of `~/Projects/spec-workflow` (the live tree); work on `feat/rattle-lessons` in the worktree. No install into the live tree without Sid's approval.

## Fact base
- Codebase: `~/Projects/spec-workflow-rattle` (branch `feat/rattle-lessons`), single repo.
- Research (verified): see Project state; tracker server 1.32.0 with capabilities `plan_adherence`, `effort_only_routing`, `visual_verification_routing`, `auto_mode_audit`.
- Research (unverified): `validateIterationReceipt` (impl.mjs:6292) checks only the shape, iteration number and ancestry of a runner result; the report writer is `writeReport` (impl.mjs:10788).
- User: proposal `docs/proposals/rattle-lessons.md` (Sid, 2026-12-18); scope and decisions from rounds 1-3 below.

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Four specs, serial: S1 items 1+2 (this), S2 items 3+4, S3 item 5, S4 item 6. Each later spec is interviewed after the previous one's integration branch is merged into `feat/rattle-lessons` (Sid's merge). | R1 | One open review and build per repo; later specs build on code that does not exist yet. |
| D2 | The contract lives in the spec (one block per AC, human-approved); the plan maps each ensures/invariant clause to the pins that discharge it. | R1 | The plan must not be able to weaken the spec unseen (proposal 2.3). |
| D3 | Machine-verified means tracker-run: only a result the tracker or a runner it spawned produced (lane runner local checks, wave merge checks, `run_claim_check` receipts), running the plan-fixed command on the bound revision. Anything a model records (attestation verdicts, gate findings) is classed `reviewer_judgment`. No signing. | R1 | Authority already rests on which process writes the result. |
| D4 | A stored registry: `create_impl_run` derives `obligations[]` into tracker.json; status is computed from tracker-run results only; `impl_status.next` names outstanding obligations; `close_impl_run` `complete` is refused while a required obligation is not satisfied. | R2 | Proposal 2.2: the tracker decides what is outstanding. |
| D5 | Integrity checks at three points: plan approval (spec-ralplan runs a deterministic contract check), `create_impl_run` (contract snapshot and hash; diff on resume), during the build (the spec file is a protected path for lanes). Changes needing approval clear only through a new operator-only `approve_contract_change`, modeled on `approve_protected_edit`, refused under `auto`. | R2 | Dispositions table 2.3. |
| D6 | Always on: no run flag. | R2 | Sid's choice. |
| D7 | A new build whose spec has an AC with no contract block is refused by `create_impl_run`, naming the ACs; a run opened before this ships resumes unaffected. | R3 | Sid's choice; specs approved earlier are re-interviewed to build. |
| D8 | The contract block is a fenced ```` ```contract ```` block in YAML, parsed with a vendored YAML library (pinned, committed in `server/node_modules`). | R3 | Sid chose a YAML dependency; vendoring matches the repo convention. |
| D9 | Stakes: nothing release-blocking; ship and fix what production shows. | R3 | Sid's choice. |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| 2 specs (1-4, 5-6) | Fewer paid reviews; S1 would be 10-17 days of work and too large to plan well | Rejected | R1 |
| 1 spec / 6 specs | One cannot be locked now; six settles the contract format twice and costs most | Rejected | R1 |
| Contract in plan only | Smaller; the plan could weaken the spec unseen | Rejected | R1 |
| HMAC-signed runner results | Guards a forged result.json; adds key handling | Rejected | R1 |
| View-only obligations | Smallest; enforces nothing new | Rejected | R2 |
| Separate obligations.json + CLI | Duplicates tracker machinery the brief says to reuse | Rejected | R2 |
| Build-creation-only or report-only integrity | Plan review would not see weakening / weakening stays possible | Rejected | R2 |
| Creation flag (legacy-tolerant) | Safer for open runs; Sid chose always on | Rejected | R2 |
| Markdown lines or JSON for the contract | No dependency; Sid chose YAML with a dependency | Rejected | R3 |

## Unconfirmed assumptions
- Clause ids are local to an AC (`R1`, `E1`, `I1`); an obligation id is `AC-n.E1` / `AC-n.I1`. Requires clauses are diffed for integrity but are not obligations of the build (the caller establishes them).
- A pin cites the clauses it discharges with a tag after its id, e.g. `- P-4.1 [AC-4.E1, AC-4.I1] ...`; an obligation's checker is the set of tracker-run commands that run its pins (the AC row's "Verified by" command, a pin's property file, a Verification bullet citing the clause).
- A contract may declare `verify: review` on a clause, meaning reviewer judgment is the accepted evidence: that obligation is satisfied by an accepted attestation and is reported as `reviewer_judgment`, never as machine-verified. Every other clause needs a tracker-run result to be satisfied.
- "Stale" in this spec means satisfied at an integration head older than the current one with no rerun since; finer dependency-based invalidation is S2.
- The `assumes` field is stored on obligations as ids only; the assumption registry (`assumptions.json`) is S2.

## Acceptance criteria
AC-1 Contract parsing. A spec whose ACs each carry a ```` ```contract ```` YAML block (`ac`, `requires`, `ensures`, `invariants`, `assumes`, optional `verify`) parses into one contract per AC. A block with invalid YAML, an unknown key, an `ac` that names no AC in the spec, or a clause id used twice in one AC is refused with an error naming the AC and the problem. Fails today: no contract parser exists.

AC-2 Contract required for new builds. `create_impl_run` on an approved plan whose spec has an AC with no contract block is refused with an error naming every such AC. Calling `create_impl_run` again on a run that was opened before (a resume) is not refused for that reason. Fails today: the spec is not read at creation.

AC-3 Coverage check at plan approval. `node plugins/spec-workflow/review-tracker/bin/contract-check.mjs <spec> <plan>` exits 0 when every ensures and invariant clause is cited by at least one pin and every pin citation names an existing clause; otherwise it exits non-zero and lists each unmapped clause (disposition `block: approved postcondition not discharged`) and each unknown citation. The spec-ralplan skill runs it before offering Approve and does not offer Approve while it fails. Fails today: no such script.

AC-4 Obligation registry. A build created from a contracted spec stores the contract snapshot and its sha256, and one obligation per ensures/invariant clause with `id`, `acceptance_criterion`, `predicate` (the clause text), `dependencies` (the delivering steps' `Files:` paths), `checker` (the tracker-run commands mapped to it), `revision`, `assumptions`, `evidence` (references to the merge rows, lane results or receipts it rests on), `evidence_class` and `status` (one of pending, satisfied, violated, stale, inconclusive, blocked). `impl_status` returns them. Fails today: no obligations exist on a build.

AC-5 Only tracker-run results satisfy. An obligation becomes `satisfied` with `evidence_class: machine` only from a passing tracker-run result for one of its checker commands at the current integration head; `violated` from a failing one; `inconclusive` from an infrastructure or environment error; `blocked` when it has no checker and no `verify: review`. An attester's FIXED verdict does not satisfy a machine obligation; on a `verify: review` clause an accepted attestation satisfies it with `evidence_class: reviewer_judgment`. Fails today.

AC-6 Staleness by revision. An obligation satisfied at integration head H shows `stale` once a later merge moves the head past H and its checker has not passed again at the new head. Fails today.

AC-7 The tracker decides what remains. While any obligation is not satisfied, `impl_status.next` includes an entry naming the outstanding obligation ids, and `close_impl_run` with outcome `complete` is refused with an error listing them. With all satisfied, `complete` is accepted as today. Fails today.

AC-8 Contract dispositions. When a resumed build's spec contract differs from the stored snapshot, the tracker classifies each change per proposal 2.3: a removed ensures or invariant clause → `block` (the run refuses merges and `complete` until the clause is restored); an added or changed requires clause, or a changed ensures/invariant text → `pending_approval`; an added `assumes` id → `needs_justification`; an added ensures/invariant clause → `permitted` (a new obligation is added). Pending and justification items hold the run until `approve_contract_change` records the operator's reason and decision reference for each; that tool refuses `auto: true`. The result and the report list every classified change and its answer. Fails today.

AC-9 Weakening by lanes. A lane diff that modifies the build's spec file fails the lane with a tamper failure naming the spec, unless approved through `approve_protected_edit`; a test-edit weakening flag (assertion removed or loosened, skip marker) on a file that runs a pin is attached to that pin's obligations as `pending_review` and the obligation stays unsatisfied until the flag is answered. Fails today: the spec is not protected and flags are not tied to obligations.

AC-10 Skills and docs. `skills/spec-interview/SKILL.md` writes a contract block under every AC in its spec template; `skills/spec-ralplan/SKILL.md` tells the planner to cite clauses in pins and to run `contract-check.mjs` before approval; `skills/spec-ralph/SKILL.md` and `skills/spec-flow/SKILL.md` describe obligations in `impl_status`, the new refusals and `approve_contract_change` (listed among the hard safety stops, never auto-answered); the review-tracker README documents the contract block, obligation fields and statuses. Checked by a static test.

## Stakes
- Never acceptable: None beyond the defaults (Sid: ship and fix all).
- Routine scale and workflow: one operator; a few builds a week, each with 5-15 ACs and up to 8 waves; tracker.json per build is the store.
- Acceptable to ship and fix later: wrongly blocked valid changes (the operator clears them through `approve_contract_change`), misclassified dispositions, report wording, stale-status false positives.

## Non-goals
- Assumption registry, completion report by evidence class, and dependency-based invalidation finer than "integration head moved" (S2).
- Reference implementations and property-based differential testing (S3).
- Spec-guard conformance and E1-E5 classes (S4).
- Lean or any proof assistant; SpecFlowBench arms; SR&ED (proposal items 7, 5, 7).
- Semantic equivalence of changed clause text (classified `pending_approval`, judged by the operator).
- Signing runner results.

## Open items
- S1 itself is built by the tracker installed in the live tree, which predates contracts, so this spec carries no contract blocks. S2-S4 need this spec's build installed in the live tree before they can build under its rules; that install is Sid's call.
- The experiment manifest froze `cycles: 3`; Sid asked for review until clean with no cap. Settle at the stage 2 brief (raise `--cycles` or record a deviation).

## Ambiguity
Score 5.6%, threshold 10% (source: default). Weight changes: none.

## Challenge mode
None run: the dispositions, obligation shape and evidence classes come from the proposal, and the smaller alternatives (view-only, report-only) were weighed in R2.
