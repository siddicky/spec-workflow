# Reference oracles: frozen reference implementations and property-tested evidence
> Status: APPROVED by user on 2026-12-20 (decided under Sid's standing instruction of 2026-12-19: Go at spec approval)

## Goal
Spec 3 of 4 from `docs/proposals/rattle-lessons.md` section 6 (item 5, proposal section 2.5, evidence class E2 of section 3), built on S1 (`acceptance-contracts`) and S2 (`evidence-ledger`). Let a plan give an acceptance criterion a **reference oracle**: a simple reference implementation written by its own plan step on the other executor vendor, frozen by digest once it lands, that the production implementation is compared against on generated inputs by the project's own property-testing library, with minimised counterexamples kept as an append-only corpus. The build credits such an AC only on strict, revision-bound evidence (cases run, a recorded seed, the frozen reference's digest, every corpus case replayed), and the completion report says the evidence was property tested, not example tested.

## Project state
- Work: existing. A change to the review-tracker MCP server (`server/impl.mjs`, `server/obligations.mjs`, `server/evidence-report.mjs`, the merge runner `bin/wave-merge.mjs`, the plan preview), the spec-ralplan, spec-ralph and spec-flow skills, and the review-tracker README.
- What exists that the change must fit:
  - Protected paths: a changed file matching a `## Protected paths` glob fails the iteration unless the step names it; `strictPaths` (today only the spec file) are never exempted by naming; `approve_protected_edit` is the operator's exception (verified: plugins/spec-workflow/review-tracker/server/impl.mjs:1605-1625).
  - Digest binding of plan-approved files already exists for legacy property pins: sha256 of each bound file, symlinks refused (verified: plugins/spec-workflow/review-tracker/bin/check-delta.mjs:1173-1197).
  - New builds refuse `[property: ...]` pins, a `## Property files` section and checks that run `tlc-check.sh`: "a new build has no property pins (the spec-guard stage checks properties, not this build)" (verified: impl.mjs:4779-4783). This spec does not revive them.
  - Dedicated visual tasks are routed to another provider by a step marker (`VISUAL_STEP_MARKER_RE`) and attested cross-vendor (verified: impl.mjs:7441-7454). It is the routing pattern a reference step reuses.
  - Verification profiles parse `visual-parity: frozen-reference, independent-comparison` and other requirement keys but nothing checks the claimed evidence (verified: plugins/spec-workflow/review-tracker/server/verification-tier.mjs:33-39; research: `claims` is read nowhere).
  - Structured runtime checks: runners `encore-vitest`, `vitest`, `php-assert`, with a strict per-file and per-pin predicate (verified: plugins/spec-workflow/review-tracker/server/runtime-proof-batch.mjs:21, 121-133). No node:test or property runner form exists.
  - Machine obligations are `satisfied` with `evidence_class: "machine"` when every passing result is at the head (verified: plugins/spec-workflow/review-tracker/server/obligations.mjs:356-365). S2 added carry and invalidation by dependency set, with receipts always on the head rule.
  - The report's `## Evidence by class` has six buckets in a pinned order; a satisfied machine obligation goes to "Established by tracker-run checks" (verified: plugins/spec-workflow/review-tracker/server/evidence-report.mjs:1-17).
  - spec-guard records three evidence-class lines, one of them `implementation verifier: unavailable (no implementation verifier configured)` (verified: plugins/spec-workflow/skills/spec-guard/scripts/guard-record.mjs:433-439). This spec leaves spec-guard unchanged.
  - Tracker server 1.35.0, capabilities include `acceptance_contracts`, `evidence_ledger`, `hold_policy`; dependencies are vendored. `fast-check` is vendored for the tracker's own tests only (plugins/spec-workflow/review-tracker/test/node_modules/fast-check).
- Limits:
  - Rattle is never a dependency. The tracker never generates inputs or shrinks: the project's own library does (fast-check, Hypothesis or equivalent), inside the project's check.
  - Plans without `## Reference oracles` build exactly as today; runs opened before this ships resume unchanged.
  - S2's six report buckets, their titles and order, and spec-guard's evidence-class lines stay as they are.
  - `tracker.json` stays the only store.
  - The release number is assigned when the build merges into main (main may have moved), so a renumbered release pin is not a deviation.
  - Tests stay lean: one test per behaviour in new `*.test.mjs` files under `review-tracker/test/`.
  - Work on `feat/rattle-lessons` in the worktree; the live tree `~/Projects/spec-workflow` is not edited except by the merge and install Sid approved after the build.

## Fact base
- Codebase: `~/Projects/spec-workflow-rattle` (branch `feat/rattle-lessons`, head 24dc8274), single repo.
- Research (verified): see Project state.
- Research (unverified): per-task executor choice does not exist (`assign_lane_iteration` takes no executor; `set_run_executor` is run-wide); the visual route is the only per-task provider switch. The tracker's own tests use fast-check through `test/helpers/pbt.mjs` with a fixed per-property seed and shrinking on by default.
- User: Sid's standing instruction of 2026-12-19: drive S2, S3 and S4 to completion; interview questions take the recommended option (run past the advisor when the choice changes scope or safety), recorded as "decided under Sid's standing instruction".

## Locked decisions
| # | Decision | Round | Why |
|---|---|---|---|
| D1 | Approach: a plan convention plus a frozen binding plus a strict, tracker-read output protocol, satisfied by the project's own property-testing library. The tracker owns no generator or shrinker. Decided under Sid's standing instruction (advisor consulted). | 1 | Smallest change that delivers proposal 2.5 steps 1-6 in any language the project uses; keeps the tracker out of each language's tooling. |
| D2 | A new plan section `## Reference oracles` declares one oracle per AC: `AC-n`, the reference step (`step N`), the reference files (backticked: the reference implementation and the comparison harness, which holds the generator, the comparison and the protocol output), the corpus directory (backticked), `min cases: K` (default 100) and `interface:` (one line naming the production entry point the harness calls). Ordinary pins and checks carry the behaviour; `[property: ...]` pins stay refused. Decided under Sid's standing instruction. | 1 | Reviving property pins reverses an approved decision (impl.mjs:4779-4783); a separate section keeps that decision intact. The harness is frozen with the reference so the code under test never reports on itself (advisor, round 2). |
| D3 | Independence: the reference step is its own task, not a delivering step of the AC (the trace table names the production step, so the AC's check runs in the production lane every iteration). Its lane runs on the run's attester vendor and is attested by the run's executor vendor, exactly as a dedicated visual task gets `lane.executor = visual_provider` (impl.mjs:7553-7554). It needs a runtime check of its own (the harness run against the reference alone on a few stated examples), claimed under its task id. The production step of that AC depends on the reference step and does not list the reference files. Decided under Sid's standing instruction (advisor flagged it as the first-slice question; kept in, since independent authorship is the point of the lesson and the per-task switch exists). | 1 | One model writing both reference and production proves little; the visual route already sets a different executor per lane. |
| D4 | Freeze: at the merge that lands the reference step, the tracker records the sha256 of each reference file and one oracle digest (sha256 over the sorted `path NUL sha256 LF` lines). From then on any lane change to a frozen file fails the iteration, whether or not its step names it. `approve_protected_edit` on a frozen file unfreezes it for one task; the next merge that lands that task records the new digests. Existing corpus files are append-only (a modified or deleted corpus file fails the iteration; a new one is allowed). Decided under Sid's standing instruction. | 1 | "Freeze its approved behaviour" (proposal 2.5 step 2), on top of the existing protected-path enforcement. |
| D5 | Output protocol: the harness prints, per oracle, `REFERENCE AC-n: cases=<N> seed=<S> corpus=<C>` and then the exact line `REFERENCE AC-n: holds`, or `REFERENCE AC-n: COUNTEREXAMPLE <path>`. The host runners (lane-iter and wave-merge) read these lines from the check output, compute the oracle digest of the reference files and count the corpus files at that head themselves, and store `{cases, seed, corpus_replayed, corpus_files, oracle_digest}` on the check row. A row passes only when the check exits 0 and has the holds line, N ≥ K, a seed, C equal to the corpus file count, and the computed digest equal to the frozen digest; otherwise the runner fails the row with the reason. A container receipt for the AC expects the exact holds line. Counterexample files come only from host lane runs (containers cannot write the repo). Decided under Sid's standing instruction (advisor, round 2). | 1 | A run that generated nothing, skipped the corpus or used another reference must never be credited; S2 status reads stored data only, so the facts are stored on the row; a failed row keeps the lane red instead of the KI-27 dead end. |
| D6 | Evidence: a credited oracle obligation keeps `evidence_class: "machine"` and adds `evidence_method: "property_tested"` with `cases`, `seed` and `oracle_digest`. Obligations of ACs without an oracle get no new field. The report shows the method on the credited obligation's line inside the existing buckets. S4 can add `conformance_tested` the same way. Decided under Sid's standing instruction (advisor: keep the six pinned buckets; leave runs without oracles byte-identical). | 1 | Records E2 independently of E1 without breaking S2's report contract or AC-4.I1. |
| D7 | Carry: an obligation credited by an oracle always takes the head rule (never `carried`), like receipts. Decided under Sid's standing instruction. | 1 | The test reads the reference, generator and corpus as imports and data, not command operands, so S2's dependency set would miss an edit; failing closed is the S2 exit rule. |
| D8 | No structured runner change and no tracker-shipped library: the skills document the protocol with a fast-check (node) and a Hypothesis (python) example. The first slice is any AC check command run by the host runners (lane-iter, wave-merge), whose output they already capture. Decided under Sid's standing instruction. | 1 | Keeps the tracker language-agnostic; the protocol lines are the contract. |
| D9 | Plan-review changes to AC-1 and D8 (post-approval, 2026-12-20, decided under Sid's standing instruction: the spec's Stakes forbid a false pass and accept a too-strict refusal). AC-1 gains these refusals: a reference step that delivers any AC; two oracle ACs sharing one check command; an oracle AC delivered by more than one step besides the reference step (so its check runs in that step's lane every iteration, D3); and an oracle AC check command other than exactly `node <harness>` or `python3 <harness>` with a reference file as the harness. That last refusal narrows D8 for this slice: other runners and languages are a follow-up. AC-1.E2 ("each malformed case is refused") covers them; the contract block is unchanged. | plan review r-4b54d3b9 c1-c3 | Findings F-004, F-010, F-035 and F-042 of the plan review. |

## Alternatives considered
| Option | Trade-offs | Verdict | Round |
|---|---|---|---|
| Tracker-owned generator and shrinker (vendored fast-check in the server, a property runner) | Works only for JavaScript targets; every other language needs its own runner; large surface in the server | Rejected | 1 |
| spec-guard implementation verifier only | Runs after the build, never gates `complete`; S4 already targets spec-guard conformance (E4) | Rejected | 1 |
| Plan convention only (docs, no tracker change) | Nothing enforces the freeze, the case count or the reference digest; the report cannot tell E2 from E1 | Rejected | 1 |
| Revive `[property: reference]` pins | Reverses the approved refusal of property pins in new builds; Sid's call, not a standing-instruction pick | Rejected | 1 |
| A seventh report bucket for property-tested evidence | Breaks S2's pinned six buckets and their tests | Rejected for D6 | 1 |
| Same-vendor reference step (separate lane only) | No extra routing, but the same model writes reference and production | Rejected for D3 | 1 |

## Unconfirmed assumptions
- The project under build has a property-based testing library its check can import (fast-check, Hypothesis or equivalent). A plan with no such library simply declares no oracle.
- The run's attester vendor can execute code tasks when routed (it already executes visual tasks).

## Assumptions
None

## Acceptance criteria
AC-1 Reference oracle declaration. A plan with a `## Reference oracles` section parses into one oracle per listed AC with its reference step, reference files (implementation and harness), corpus directory, min cases (default 100) and interface line. `create_impl_run` and the preview refuse, naming the problem: an AC not in the trace table; a reference step that does not list every reference file in `Files:`; a reference step that the trace table names as delivering the AC; a delivering step of that AC that lists a reference file or does not depend on the reference step; a corpus directory inside a reference file path; a non-integer or zero min cases; a missing interface line; and two oracles for one AC. A plan without the section parses as today. Fails today: no such section exists.
```contract
ac: AC-1
requires:
  R1: "a plan file whose trace table lists the AC"
ensures:
  E1: "a well-formed section parses into oracles {ac, step, files, corpus, min_cases, interface} stored on the run"
  E2: "each malformed case is refused at create_impl_run and listed by the preview with a message naming it"
invariants:
  I1: "a plan with no Reference oracles section creates a run whose stored oracle list is empty and builds as before"
```
AC-2 Cross-vendor reference step. The reference step's lane runs on the run's attester vendor and is attested by the run's executor vendor; the lane records the vendor it ran on and why (`reference oracle AC-n`). Production steps of the AC run on the run's executor as usual. Fails today: every code task runs on the run's executor.
```contract
ac: AC-2
requires:
  R1: "a run with a reference oracle whose reference step is routed"
ensures:
  E1: "the reference step's lane executor is the run's attester vendor and its attester is the run's executor vendor, recorded on the lane with reason reference oracle AC-n"
invariants:
  I1: "no lane is attested by the vendor that executed it"
  I2: "tasks that are not a reference step keep today's routing"
```
AC-3 Freeze and append-only corpus. The merge that lands the reference step records `{path, sha256}` for every reference file and the oracle digest (sha256 over the sorted `path NUL sha256 LF` lines) on the run. After that, an iteration that changes a frozen file fails with `frozen reference <path>` even when its step names the file; `approve_protected_edit` on a frozen path lets one task change it, and the merge that lands that task records the new digests. An iteration that modifies or deletes an existing corpus file fails with `corpus file <path> is append-only`; adding a corpus file passes. Fails today: nothing is frozen by digest at landing.
```contract
ac: AC-3
requires:
  R1: "a run with a reference oracle"
ensures:
  E1: "the landing merge stores the sha256 of each reference file and the oracle digest"
  E2: "a later lane that changes a frozen file fails its iteration with frozen reference <path>, whether or not its step names the file"
  E3: "approve_protected_edit on a frozen path lets that one task change it and the merge that lands the task stores the new digests"
  E4: "modifying or deleting an existing corpus file fails the iteration with corpus file <path> is append-only; a new corpus file is allowed"
invariants:
  I1: "before the reference step lands, its files are not frozen and the reference step may edit them"
```
AC-4 Strict credit. For an AC with an oracle, the host runners (lane-iter for the lane's checks, wave-merge for merge checks) read the harness lines from the AC check's output, compute the oracle digest of the reference files and count the corpus files at that head, and store `{cases, seed, corpus_replayed, corpus_files, oracle_digest}` on the check row. The row passes only when the check exits 0 and prints `REFERENCE AC-n: holds`, cases ≥ min cases, a seed is present, corpus_replayed equals corpus_files, and oracle_digest equals the frozen digest; otherwise the runner marks the row failed with the reason (`no holds line`, `ran <N> cases, needs <K>`, `no seed`, `corpus <C> of <D> cases replayed`, `reference digest differs from the frozen one`, or `counterexample <path>`), so the iteration fails. Before the reference step lands, the AC's obligations are `pending` with `reference oracle AC-n not landed`. A credited obligation is `satisfied` with `evidence_class: "machine"`, `evidence_method: "property_tested"`, `cases`, `seed` and `oracle_digest`, and takes the head rule (never `carried`). Fails today: any passing check credits the AC.
```contract
ac: AC-4
requires:
  R1: "a run with a reference oracle for the AC"
ensures:
  E1: "a check row meeting every condition makes the obligation satisfied with evidence_class machine, evidence_method property_tested, cases, seed and oracle_digest"
  E2: "a check that exits 0 but misses any condition is a failed row whose reason names the failed condition, and the iteration or merge fails"
  E3: "before the reference step lands the obligation is pending with reason reference oracle AC-n not landed"
  E4: "after a later merge without a new qualifying row the obligation is stale under the head rule and never carried"
invariants:
  I1: "a run with no oracle computes check rows and obligation statuses exactly as before, with no new fields"
  I2: "close_impl_run complete is refused while an oracle obligation is not satisfied"
```
AC-5 Counterexamples reach the next executor. A lane whose check prints `REFERENCE AC-n: COUNTEREXAMPLE <path>` records the path on the iteration result, and the next executor prompt for that task names it with the instruction to keep the file in the corpus and make the check pass. Counterexample files come only from host lane runs; container checks never write the repo. Fails today: the line means nothing to the tracker.
```contract
ac: AC-5
requires:
  R1: "a lane iteration whose check log has a COUNTEREXAMPLE line for its AC"
ensures:
  E1: "the iteration result lists the counterexample path"
  E2: "the next executor prompt for that task names the path and says the file stays in the corpus"
```
AC-6 Report. The obligation's line in `## Contract obligations` and in `## Evidence by class` shows `property tested: <N> cases, seed <S>, reference <digest12>` for a credited oracle. Lines of obligations without an oracle are unchanged, and the six bucket titles and their order are unchanged. Fails today: no method is recorded.
```contract
ac: AC-6
requires:
  R1: "a closed run with at least one credited oracle obligation"
ensures:
  E1: "the credited obligation's report lines show property tested with its cases, seed and oracle digest prefix"
invariants:
  I1: "the six Evidence by class titles and their order are unchanged"
  I2: "report lines of obligations without an oracle are byte-identical to a run without oracles"
```
AC-7 Skills, docs and release. spec-ralplan explains when to give an AC a reference oracle (pricing, state transitions, pagination and filtering, scheduling, permission rules, data transformations), the section format and the output protocol, with a fast-check and a Hypothesis example; spec-ralph describes the cross-vendor reference step, the freeze, the append-only corpus, strict credit and counterexamples; spec-flow's stage-3 paragraph mentions property-tested evidence; the review-tracker README gets a `## Reference oracles` section; `list_runs` advertises the capability `reference_oracles`, and the manifests carry the release number assigned at merge. Fails today: none of this text exists.
```contract
ac: AC-7
requires:
  R1: "the skills, README and manifests at the merged head"
ensures:
  E1: "each document contains the named text"
  E2: "list_runs capabilities contain reference_oracles beside evidence_ledger and acceptance_contracts"
verify: {E1: review}
```

## Stakes
- Never acceptable: an AC shown `satisfied` (or `property tested`) when its check generated zero or too few cases, skipped corpus cases, compared against a reference other than the frozen one, or after the reference was changed without the operator's approval. Each is a false pass of a completion verdict.
- Routine scale and workflow: zero to two oracles per spec, on ACs with a pure computation or state transition; builds otherwise run as today; one operator; a few waves per build.
- Acceptable to ship and fix later: report wording, edge parsing of the section, a too-strict refusal or a block with the wrong reason (fails closed), and the routing fallback when the other vendor is unavailable (the lane fails and the operator decides).

## Non-goals
- A generator, shrinker or property runner inside the tracker; a structured runner form for property tests.
- Any spec-guard change (its implementation verifier line stays); trace replay and conformance testing (E4, S4); proofs (item 7).
- Reviving `[property: ...]` pins or `## Property files` in new builds.
- Checking that production code does not import the reference (left to the gate reviewers).
- Rattle as a dependency.

## Open items
- Notes from research, not part of S3 (file separately): the visual-parity profile comparison at impl.mjs:7444-7445 compares an object to a string and is never true; `claimCheckProblem` skips `pins` validation for structured checks; the plugin README cites `skills/spec-ralplan/scripts/tlc-check.sh` and `property-checks.md`, which live under `skills/spec-guard/`.

## Ambiguity
Score 3%, threshold 10% (source: default). Weight changes: none. D3's routing was confirmed in round 2 (impl.mjs:7553-7554: a dedicated visual task's lane gets `executor = visual_provider`).

## Challenge mode
Simplifier: the smallest version that meets the goal is a convention the tracker can enforce from the check's log (D1, D8), not a tracker-owned property runner; the cross-vendor reference step (D3) was kept because without it the reference is not independent.
