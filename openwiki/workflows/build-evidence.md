---
type: workflow concept
title: Build Evidence and Proof
description: How lane checks, reproductions, effect observations, and gate receipts feed separate build records, and how the final Proof table selects saved evidence.
tags: [spec-workflow, acceptance-contracts, build-evidence, reference-oracles, runtime-receipts]
verified:
  - by: openwiki/0.11.0
    at: 2027-01-02T08:11:11.057Z
sources:
  - id: openwiki-source-db1a3dcf4a011d7372a37d95
    resource: repo://docs/plan-format.md
  - id: openwiki-source-0e11e55bb7db61651accf866
    resource: repo://plugins/spec-workflow/review-tracker/bin/check-delta.mjs
  - id: openwiki-source-5d92cc3f94124a65f41cba13
    resource: repo://plugins/spec-workflow/review-tracker/bin/contract-check.mjs
  - id: openwiki-source-42f793cd665ef55d39602bce
    resource: repo://plugins/spec-workflow/review-tracker/bin/lane-iter.mjs
  - id: openwiki-source-75a3a5540287f9fe2a48f0fc
    resource: repo://plugins/spec-workflow/review-tracker/bin/mutation-run.mjs
  - id: openwiki-source-b24c53ae7c5813203df7124f
    resource: repo://plugins/spec-workflow/review-tracker/bin/temporary-run.mjs
  - id: openwiki-source-ecb40a95621b947935637bed
    resource: repo://plugins/spec-workflow/review-tracker/bin/twin-run.mjs
  - id: openwiki-source-a2344b5bfe40624b6b651164
    resource: repo://plugins/spec-workflow/review-tracker/README.md
  - id: openwiki-source-c3e0c7a16bccf268f4bf410d
    resource: repo://plugins/spec-workflow/review-tracker/server/body-proof.mjs
  - id: openwiki-source-ef3407dc9cfa0f955842d074
    resource: repo://plugins/spec-workflow/review-tracker/server/check-identity.mjs
  - id: openwiki-source-19a29c2a8a8a2a89bda81b2b
    resource: repo://plugins/spec-workflow/review-tracker/server/contract.mjs
  - id: openwiki-source-2d533c6d37d0aa50a1bd4f34
    resource: repo://plugins/spec-workflow/review-tracker/server/effect-surface.mjs
  - id: openwiki-source-eb9640afef6c6f7b340210e5
    resource: repo://plugins/spec-workflow/review-tracker/server/evidence-report.mjs
  - id: openwiki-source-0e0fd0da03255e056218ba92
    resource: repo://plugins/spec-workflow/review-tracker/server/impl.mjs
  - id: openwiki-source-68daf2083f8cb63a71d3da8b
    resource: repo://plugins/spec-workflow/review-tracker/server/mutation.mjs
  - id: openwiki-source-a30734f4e7a86e92bdb913fb
    resource: repo://plugins/spec-workflow/review-tracker/server/obligations.mjs
  - id: openwiki-source-b6ec4c483ee9899aa11111e5
    resource: repo://plugins/spec-workflow/review-tracker/server/reference-oracle.mjs
  - id: openwiki-source-5a72974a076970a0ac908bd1
    resource: repo://plugins/spec-workflow/review-tracker/server/repro-evidence.mjs
  - id: openwiki-source-414b714eca3b326710951069
    resource: repo://plugins/spec-workflow/review-tracker/server/review-tracker.mjs
  - id: openwiki-source-69f1926ef5628a81ab93e133
    resource: repo://plugins/spec-workflow/review-tracker/server/runtime-proof-batch.mjs
  - id: openwiki-source-eac998be69c6cc7ebc5a01d3
    resource: repo://plugins/spec-workflow/review-tracker/server/ship-record.mjs
  - id: openwiki-source-9ba9de5674f112b830605951
    resource: repo://plugins/spec-workflow/review-tracker/server/test-lifecycle.mjs
  - id: openwiki-source-0e86f67bcda89e36a8d1c660
    resource: repo://plugins/spec-workflow/review-tracker/server/test-reports.mjs
  - id: openwiki-source-860330a7ea0cda5a647926b6
    resource: repo://plugins/spec-workflow/review-tracker/server/twins.mjs
  - id: openwiki-source-0ec6fb6a20489c7fc507e9a7
    resource: repo://plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs
  - id: openwiki-source-3f85778d8785ca169d711edc
    resource: repo://plugins/spec-workflow/review-tracker/test/earlier-test-flags.test.mjs
  - id: openwiki-source-a77ed4f3f1d00fba4d3b1804
    resource: repo://plugins/spec-workflow/review-tracker/test/evidence-labels.test.mjs
  - id: openwiki-source-9d9e79fb5f8c7b725c6e1ab2
    resource: repo://plugins/spec-workflow/review-tracker/test/oracle-unread-lines.test.mjs
  - id: openwiki-source-388c3eedaf6b592d0e041bf9
    resource: repo://plugins/spec-workflow/review-tracker/test/quoted-earlier-ok.test.mjs
  - id: openwiki-source-d19fb44d91b4d5e68d723d3f
    resource: repo://plugins/spec-workflow/review-tracker/test/ship-record.test.mjs
  - id: openwiki-source-c31adb2927d246b40e3f66c9
    resource: repo://plugins/spec-workflow/review-tracker/test/structured-receipt-credit.test.mjs
  - id: openwiki-source-6d689d0d727aaf0397237328
    resource: repo://plugins/spec-workflow/skills/spec-guard/scripts/guard-report.mjs
generated: { by: "openwiki/0.11.0", at: "2027-01-02T08:11:11.057Z" }
---

# Build Evidence and Proof

A receipt records a check on a particular source. Whether it counts depends on what you want to establish: acceptance requires a matching check at the current integration head, a wave-gate finding requires a receipt recorded for that finding, and the report’s Proof table displays saved receipt IDs rather than searching for new evidence. Use `impl_status.contract_obligations` for clause status and `verification_obligations` for the separate dispositions of verification commands. See [Tracker Runtime](../architecture/tracker-runtime.md) for how runtime receipts are produced.

## Declare the obligations

Each numbered acceptance criterion (`AC-n`) states an observable outcome and includes a fenced YAML `contract`. The [spec format](../../docs/plan-format.md#L32-L64) defines `requires`, `ensures`, `invariants`, and `assumes`; not all keys need to be present. Each `ensures` or `invariants` clause becomes a build obligation and needs a [citing pin](../../docs/plan-format.md#L299-L307). An `ensures` clause can designate reviewer judgment instead of machine verification.

The [contract checker](../../plugins/spec-workflow/review-tracker/bin/contract-check.mjs#L23-L36) checks the spec and plan for contract, citation, coverage, assumption registry, must-fail twin declaration, and failure-table problems. Each pin needs one indented `Wrong answer:` or `no twin:` line; invalid declarations are reported in `twin_problems`. Undefined assumption IDs are warnings. Only retained pins count toward [coverage](../../plugins/spec-workflow/review-tracker/server/contract.mjs#L682-L711): duplicate IDs and pins outside the trace table do not add coverage. Passing this check establishes the plan mapping, not the implementation outcome. See [Plan Review](plan-review.md) and [Verification Maps](verification-maps.md).

## Evaluate evidence at the integration head

```mermaid
flowchart TD
    AC[Contract clauses] --> Pins[Retained pins for plan coverage]
    AC --> Machine[Tracker checks and receipts]
    Repro[Strict reproduction rows] --> Iteration[Iteration verdict]
    Diff[Measured lane diff] --> Iteration
    Diff --> EffectFlags[Effect review flags]
    EffectFlags --> Review
    EffectFlags --> EffectReport[Effect surface report]
    AC --> Review[Aggregate review task standings]
    Freeze[Frozen reference and harness] --> Machine
    Review --> Landing[Landing revisions and operator rulings]
    Landing --> Ledger[Evaluate obligations at current head]
    Machine --> Ledger
    Merges[Final merge path history] --> Ledger
    Ledger --> Close[Completion checks]
    Ledger --> Classes[Evidence by class]
    Dispositions[Verification dispositions] --> Close
    Dispositions --> Verified[Conditional verified obligations list]
    Auto[Automatic runtime checks and replays] --> Runtime[Runtime receipts]
    Manual[Manual runtime procedures] --> Runtime
    Runtime --> Match[Match claim and check definition]
    Match --> Ledger
    Runtime --> MergeReceipt[Receipt IDs recorded by a wave merge]
    MergeReceipt --> Gate[Check finding and gated source for FIXED]
    MergeReceipt --> Latest[Last merge receipt IDs]
    Latest --> Proof[Criterion Proof table]
    Runtime --> Final[Manual receipt IDs saved at complete close]
    Final --> Proof
    Reasons[Explicit not-shown-locally reasons] --> Proof
    Executions[Recorded check executions] --> Timing[Tests and check time]
    Runtime -->|Container execution records| Timing
```
The ledger, wave gate, Proof table, effect report, and timing report use separate records; a receipt’s existence does not automatically give it credit.

### Passing checks do not settle test integrity

```mermaid
flowchart TD
    Row[Check result] --> Valid{Ran with valid acceptance and no failed oracle}
    Valid -->|No| Fail[Row fails]
    Valid -->|Yes| Exit{Zero exit or baseline delta credit}
    Exit -->|No| Fail
    Exit -->|Yes| Pass[Row passes]
```
The check-row verdict does not settle the separate test-integrity review.

Baseline delta credit means the candidate’s failure was accepted against recorded baseline signatures, not that the command passed outright or that a test body ran. The [delta comparator](../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs#L154-L182) does not award delta credit after a timeout, without failure signatures, or when comparison is refused.

For reproduction credit, a test summary is not enough to attribute a failure to a test body rather than setup. The [body-proof gate](../../plugins/spec-workflow/review-tracker/server/body-proof.mjs#L396-L410) uses tracker-owned Vitest reports, checks pytest and PHPUnit closing summaries for agreement, and checks failure attribution for validation runs. It does not credit Jest output. When body proof fails, the [reproduction classifier](../../plugins/spec-workflow/review-tracker/server/repro-evidence.mjs#L374-L397) counts no executed test.

A check row passes only if it ran, its acceptance is valid, any attached oracle passed, and it either exited zero or earned delta credit against the baseline. Delta credit cannot rescue a failed oracle. See [check verdicts](../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs#L1963-L1966).

Test integrity is a separate review of the lane’s test edits. The attester answers each flagged edit with `FLAG J-n: OK|PROBLEM`. The first missing answer triggers re-attestation without recording the verdict. A `PROBLEM` downgrades `FIXED` to `PARTIAL`; a flag still unanswered on the second attestation of the same head also downgrades `FIXED` when the task has an agreed review rule or the run uses `monotonic_gate`. Passing execution does not override those review decisions. See [attestation handling](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L9937-L10017).

An open flag from an earlier wave can also block linked clauses. A later attester reviewing changes to the flagged file is asked about the original edit under its full flag name, not just `J-n`. An `EARLIER` answer of `OK` for that exact flag clears it only when the reviewed repair is the lane’s final work and lands. Write `EARLIER <task>/<lane>/<flag>: OK — <why>` as a standalone line before the deciding `ATTEST` line. An OK quoted in code, an image description, link text, or a title is not an answer. The later task can still be `FIXED` while the original clause remains blocked and prevents complete close. See the [quoted-answer regression tests](../../plugins/spec-workflow/review-tracker/test/quoted-earlier-ok.test.mjs#L189-L214). An `OK` for the later lane’s own flag or a repair dropped in a merge conflict does not clear the earlier flag. See the [earlier flag tests](../../plugins/spec-workflow/review-tracker/test/earlier-test-flags.test.mjs#L332-L360) and [merge and answer cases](../../plugins/spec-workflow/review-tracker/test/earlier-test-flags.test.mjs#L515-L590).

### Replay a stored reproduction

The tracker marks merge reproduction rows as behavioral tests with `require_ran: true`. A zero exit does not establish a pass: the row needs a recognized positive executed-test count, and a reported failure behind a zero exit invalidates acceptance. Cached Go results and Node file-only entries do not count as executed tests on these strict rows. A recognized Node report with zero executed tests is rejected even on a row tagged as non-behavioral. See [merge reproduction rows](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L8185-L8195) and [check classification](../../plugins/spec-workflow/review-tracker/bin/check-delta.mjs#L1626-L1719).

Use [`temporary-run.mjs`](../../plugins/spec-workflow/review-tracker/bin/temporary-run.mjs#L1-L8) with `<tracker.json> <task>/<id> --commit <sha>` to rerun a stored reviewer test in a throwaway worktree after setup, or use `--here` to insert and remove the test in the current worktree. The JSON result identifies the test, commit, stored content hash, command, exit, and pass verdict; command output goes to stderr. With `--here`, the commit field identifies HEAD, not a snapshot of local edits. This replay is a diagnostic result, not a runtime claim receipt or an entry in the build report’s Proof table.

With `test_lifecycle` enabled, a later pass must show that every case that failed on the reviewed commit now passes. Duplicate names or a truncated report cannot establish that match. For unnamed pytest or PHPUnit summaries, the fallback requires one failed test on the reviewed commit and one passing test on replay, with no other outcomes. See [stored-test classification](../../plugins/spec-workflow/review-tracker/server/repro-evidence.mjs#L437-L489).

### Check that the test can detect a wrong answer

A must-fail twin applies one pin’s planned wrong answer in a throwaway worktree at the lane’s committed head, leaving the lane untouched. The [twin runner](../../plugins/spec-workflow/review-tracker/bin/twin-run.mjs#L450-L494) compares a passing unedited control, the patched run, and a fresh unedited confirmation. At least one named test must pass in both unedited runs and fail by assertion in the patched run; a crash or syntax error does not count. An owed twin that is not rejected fails the iteration. Attesters answer `TWIN <pin>: OK|WRONG`; an unconfirmed twin can turn `FIXED` into `PARTIAL`. See the [plan format](../../docs/plan-format.md#L299-L324), [twin verdicts](../../plugins/spec-workflow/review-tracker/server/twins.mjs#L75-L89), and [attestation handling](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L9937-L10017).

Twin and mutation verdicts rely on reports that identify individual tests. The [runner adapter](../../plugins/spec-workflow/review-tracker/server/test-reports.mjs#L81-L93) requests JUnit for recognized Vitest, Encore, pytest, and PHPUnit-family calls, or [uses the harness’s Node report](../../plugins/spec-workflow/review-tracker/server/test-reports.mjs#L136-L151) for supported Node commands. A wrapper that prevents the tracker from attaching its reporter can leave a check unjudgeable. A nonzero exit is not enough: the [patched-run judge](../../plugins/spec-workflow/review-tracker/bin/twin-run.mjs#L334-L364) distinguishes a newly failing assertion from an already failing test, an ambiguous identity, or a load error.

Mutation checks ask whether any check notices a small change. The [runner](../../plugins/spec-workflow/review-tracker/bin/mutation-run.mjs#L140-L210) first checks unchanged code, tries the checks against the mutation until one catches it, then checks unchanged code again to confirm the affected test can still pass. A survivor without a reasoned equivalence claim fails the iteration. Equivalence requires an attester whose model family is known and different from the executors’; an unconfirmed claim can turn `FIXED` into `PARTIAL`. See [mutation verdicts](../../plugins/spec-workflow/review-tracker/server/mutation.mjs#L75-L138) and [attestation recording](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L9804-L9805).

### Aggregate reviewer judgment across tasks

For a `verify: review` clause, the tracker starts with every plan step delivering the criterion and qualifying proposed re-judges. It follows `landed_by` and `superseded_by` handovers to the current work holders. An open contributing task keeps the clause pending. Reviewer credit requires a `FIXED` attestation matching the task's final lane head and is anchored to the merge that lands the lane, not to the attested commit. One landed judgment does not cover every contributing step. See [review aggregation](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L3844-L3955).

A waiver or operator acceptance can settle a review clause as `operator_accepted`, not as reviewer proof. A task closed `on_base` without review, or done without a `FIXED` judgment of its final head, can leave the clause pending with `needs_rejudge`. Route a fresh proposed task explicitly for that AC, not a finding or failed-check repair. It must start after the work lands (or after the resolution of a closed task) and must itself land. A qualifying `FIXED` re-judge can replace a ruling or fill a gap; an operator-accepted re-judge can settle an unreviewed gap without proof. Inheriting an AC through a handover does not make a task explicitly routed for another AC its re-judge or clear a separate waiver.

### Carry or invalidate evidence after a merge

Ordinary passing tracker checks and landed reviewer judgments may carry from a recorded final wave merge. Later final merges invalidate evidence if their changed paths intersect the dependency set. Slash-terminated entries cover subtrees; other entries match exactly. Carry fails closed if the origin is not a recorded final merge, the dependency set is empty, a later final merge lacks changed paths, or the current head is not the last final merge head. A ruling without a landing revision uses the last final merge before the ruling sequence, or the run base if there is none. Receipt and oracle evidence require the current head. See the [ledger rules](../../plugins/spec-workflow/review-tracker/server/obligations.mjs#L94-L223).

The [merge ledger](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L3440-L3478) groups consecutive attempts at the same head. When they share the final merge entry, later rows take precedence per command. Evidence at a different, non-final attempt head cannot carry. The final path list compares against the previous final wave merge, not the failed attempt: reverting an attempted dependency change can leave that path absent from the final diff without making the non-final attempt a valid carry origin. See [Build Waves](build-waves.md).

## Freeze the reference before verifying production

The plan's `## Reference oracles` section uses one declaration bullet per AC, naming the reference step, reference and harness files, a separate corpus directory ending in `/`, and an interface. Optional positive `min cases` defaults to 100. Inside the section, the parser ignores ordinary prose but reports malformed list items, AC-led lines that are not valid bullets, and duplicate declarations for the same AC. A separate whole-plan scan reports declaration-like lines the section reader did not handle, including declarations under another heading or obscured by HTML. Diagnostics quote the source line; move the declaration into the plan’s one `## Reference oracles` section as a plain bullet outside HTML. The reference step delivers no AC. Exactly one production step delivers the oracle-backed criterion, depends on the reference step, and does not list the reference files. Its trace check is exactly `node <harness>` or `python3 <harness>`. See [declaration parsing](../../plugins/spec-workflow/review-tracker/server/reference-oracle.mjs#L212-L272) and [plan validation](../../plugins/spec-workflow/review-tracker/server/reference-oracle.mjs#L301-L359).

The plan parser rejects multiple level-two headings starting with `Reference oracles`. Preview surfaces unread declarations as plan problems, and `create_impl_run` refuses such plans without creating a run. A declaration wholly inside a comment or fenced example, or in a table row, is intentionally excluded; a trailing comment on a valid bullet is fine. Ordinary mentions elsewhere do not count as declarations. See [heading validation](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L1537-L1539) and [parser regression tests](../../plugins/spec-workflow/review-tracker/test/oracle-unread-lines.test.mjs#L397-L474).

The [landing merge](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L10519-L10544) freezes the files at the merged head, not at attestation time. Naming a frozen path in a step does not authorize editing it: the iteration fails with `frozen-reference` unless the edit is approved. `approve_protected_edit` is specific to the task, path, and integration base. Approval at an older base does not carry forward; the merge landing an approved edit refreezes the reference. The corpus is append-only and replayed by the harness. See the [tracker reference](../../plugins/spec-workflow/review-tracker/README.md#L82).

A zero exit alone does not earn oracle credit. The [row judge](../../plugins/spec-workflow/review-tracker/server/reference-oracle.mjs#L411-L433) rejects counterexamples and reference files that change during the check or differ from the freeze outside approved paths. It requires the `holds` line, a seed, at least the minimum number of cases, and a replay count equal to the tracked corpus size. An oracle-backed machine obligation is pending before the freeze and needs a qualifying tracker-run result at the current head and frozen digest to earn property-tested credit.

## Read the measured effect surface

An optional step `Effects:` line declares `none` or a list drawn from `fs`, `net`, `clock`, `env`, `process`, `db`, and `deps`. `none` declares an empty boundary; omitting the line makes the scan observe-only. The [lane runner](../../plugins/spec-workflow/review-tracker/bin/lane-iter.mjs#L909-L945) can include a diagnostic `effect_surface` in `result.json`; the tracker recomputes the measurement instead of trusting that field. For a declared boundary, an unmeasurable diff fails the iteration; dependency or lockfile changes fail when `deps` is undeclared unless the operator approved that file for the task at the wave base. See [iteration recording](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L9227-L9245) and the [effect regression tests](../../plugins/spec-workflow/review-tracker/test/build-effect-surface.test.mjs).

Other undeclared effects go to the attester as `E-n` flags. Write `FLAG E-n: OK|PROBLEM — reason` as a visible standalone answer before `ATTEST`. The first missing answer requests re-attestation; on the same head a second missing effect answer, or a `PROBLEM`, downgrades `FIXED` to `PARTIAL` even without `monotonic_gate`. The report’s separate **Effect surface** section scans the run-base-to-final-head diff per repository and includes recorded flag verdicts, including earlier snapshots. The scan reports capabilities it recognizes on changed production lines, dependency changes, and files it did not scan. “Pure” means no capability was detected by that scan, not that the code was proved free of side effects. See [attestation recording](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L9860-L9863) and [effect reporting](../../plugins/spec-workflow/review-tracker/server/effect-surface.mjs#L870-L918).

## Distinguish dispositions from receipts

A verified runtime receipt is not automatically acceptance evidence. For an automatic runtime check, nonempty explicit `argv` takes precedence. Otherwise the tracker [synthesizes the command](../../plugins/spec-workflow/review-tracker/server/runtime-proof-batch.mjs#L89-L119) from a structured runner definition (`php-assert`, `vitest`, or `encore-vitest`) and its files. The [acceptance ledger](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L3612-L3654) looks for receipts for that claim on a merge target, matching the effective argument vector exactly, along with the service, expected output, and environment fingerprint when available. A definition with no usable command cannot match even a receipt with no command. Changes to the synthesized file or pin list, service, expected output, or environment can leave the clause pending even when a verified receipt exists. See the [receipt-credit tests](../../plugins/spec-workflow/review-tracker/test/structured-receipt-credit.test.mjs#L123-L167).

A finding check (`F-NNN`) adopted through `record_wave_gate` can acquire its initial runtime receipt through `run_claim_check`. For claims without an automatic check or manual procedure, the tracker can replay the definition of a qualifying verified receipt cited by a recorded lane iteration or merge. The new target receives a fresh receipt on its own source; a stray receipt or a baseline showing the defect is not replayable proof. See [runtime replay](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L2872-L2924).

On a runtime wave gate, a reviewer can cite the build’s finding-check receipt in a `FIXED` attestation instead of replaying the original adoption assertion. The cited `E-` ID must belong to the linked build run, be recorded in a wave merge’s runtime evidence for that finding, name the same claim, have outcome `verified`, and match the source under review. A receipt taken independently or on another source cannot substitute, even if it is verified. See [gate receipt validation](../../plugins/spec-workflow/review-tracker/server/review-tracker.mjs#L1506-L1527).

A [verification disposition](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L2969-L3008) is computed from task landing, the latest merge's host check, and, on a runtime build, a qualifying receipt for the current integration revision. `verified` need not have a receipt on a host-only build. `waived` is an operator reason for omitting container proof, not evidence: the host check must still pass, and a pre-existing host failure does not satisfy a waiver.

## Read check identity and timing separately from proof

With `test_lifecycle` enabled, [launch records](../../plugins/spec-workflow/review-tracker/server/check-identity.mjs#L99-L128) give each process a run ID and record its stage, start time, duration, file identity, and environment fingerprint. File identity includes the committed tree and a digest of local changes and untracked content; ignored files contribute by path and size. Workspace siblings are included when reachable through the workspace root. An unreadable component is not treated as a match.

The build report’s [**Tests and check time** section](../../plugins/spec-workflow/review-tracker/server/test-lifecycle.mjs#L95-L195) counts shared references to one run only once. A separate run is counted as repeated if an earlier run had the same command, file identity, and environment; records with incomplete inputs are not compared. The table sums recorded durations by stage and shows repeat counts and repeat time, noting missing measurements rather than assuming zero. A separate table shows the last try’s changes from each lane’s base: test lines, code lines, and tests added and removed. These are execution and change measurements, not acceptance credit. Container execution records can come from receipts without making every such receipt eligible for the Proof table.

## Close the build and interpret the report

The [end-to-end build-loop test](../../plugins/spec-workflow/review-tracker/test/build-loop-e2e.test.mjs#L53-L69) checks that a completed build's report contains `## Proof` and `AC-1`; the receipt selection rules are in `proofSection` itself.

A `no test` entry is an outside-scope classification in [Evidence by class](../../plugins/spec-workflow/review-tracker/server/evidence-report.mjs#L58-L101), not a manual check or a Proof result. A configured manual procedure can produce a verified runtime receipt; complete close saves required final manual receipt IDs separately. An explicit `unprovable` reason instead explains why a claim is not shown locally and takes precedence over a receipt in the Proof table. Without a saved receipt or explicit reason, the table says `no proof recorded`.

A hold or a violated linked assumption blocks an obligation even when evidence is present. For `close_impl_run` with `outcome: complete`, the [contract gate](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L3758-L3764) treats only `satisfied` and `operator_accepted` as settled. The latest merge must also pass its checks. Verification dispositions other than `verified` and `waived` are separate blockers. On runtime builds, close also rechecks required claims on the current merged target, including claims recorded in the latest merge's runtime evidence. An operator-supplied `unprovable` reason explains why evidence is not shown locally; it is not evidence. See the [completion checks](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L6330-L6408) and [plan format](../../docs/plan-format.md#L267-L281).

- **Proof** is the criterion-level view in a rules-2 report. Legacy reports omit this section. [`proofSection`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L13860-L13880) lists claims not shown locally and their reasons, then renders one row per AC in plan order. An explicit reason produces `not shown locally: <reason>`; otherwise the row uses the receipt recorded on the last merge, with saved final manual receipts taking precedence. Criterion rows do not look up live receipts or fall back to earlier merges. Receipt rows show the merged revision (repository aliases and heads in a workspace); without a reason or receipt, the row says `no proof recorded`. If any verification disposition is waived, Proof also includes a **Verified obligations** list from the computed dispositions, with receipt IDs where present.
- **Evidence by class** is the [clause-level view](../../plugins/spec-workflow/review-tracker/server/evidence-report.mjs#L1-L119). The headings retain their labels even when empty: tracker-run checks are **Tested**; reviewer judgment, operator acceptance, and unverified environmental assumptions are **Trusted**; bounded models are **Checked within bounds**; outside scope is **Not applicable**; and unsettled obligations are **Not established**. These labels do not say **Proven** ([report regression tests](../../plugins/spec-workflow/review-tracker/test/evidence-labels.test.mjs#L9-L57)). It separates satisfied machine checks, satisfied reviewer judgments, and **Accepted by the operator**. An operator-accepted clause appears once, with its revision and ruling reason, not as reviewer proof or under **Not established**. Unsettled clauses show their status and reason. Unverified environmental assumptions are listed separately; waived checks, attest-only tasks, no-test criteria, and undefined assumptions are outside verification scope. Property-tested entries show case count, seed, and a reference digest prefix: evidence from a finite run, not a general proof.

Read both views together. A Proof receipt does not establish every clause, and an obligation can remain satisfied through carried evidence without a new Proof receipt. At build close, **Checked within bounded models** says `none recorded`. After close, `/spec-guard` can update that section with checked and not-checked entries; it does not turn bounded results into tracker-run checks or change the build verdict. See the [guard report writer](../../plugins/spec-workflow/skills/spec-guard/scripts/guard-report.mjs#L290-L344) and [Property Guards](property-guards.md).

## Record the pull-request decision

A build outcome and a pull-request decision answer different questions. On builds with ship records enabled, `close_impl_run` returns `owner_questions` and `pull_request.decision_needed` with a reason. An incomplete close (`wave_cap` or `aborted`) needs an operator decision even when there are no owner questions. A complete close needs one only if owner questions remain. Older builds without `ship_decision` retain their original report and close result. Nothing is pushed at close.

- **Did not converge** lists unsettled tasks and clauses, and problems from the latest recorded merge or verification attempt: relevant failed checks, conflicts, errors, deferred checks, and unresolved gate findings. If no wave merged, the report says so. If the latest merge has no gate verdict, it lists that absence and any open critical or major findings from the linked gate. This is a snapshot of what prevented convergence, not a list of every earlier failure.
- **Owner questions** are known-issue rows with an `[owner: …]` marker whose status is not fixed or dropped, plus hold-policy issues not named in any row’s `From` cell. An unfiled hold must be entered in the known-issues file before an open decision can be recorded.

See the [close and report rules](../../plugins/spec-workflow/review-tracker/server/ship-record.mjs#L17-L104) and [ship-record tests](../../plugins/spec-workflow/review-tracker/test/ship-record.test.mjs#L112-L186).

Use [`record_ship_decision`](../../plugins/spec-workflow/review-tracker/server/impl.mjs#L14018-L14114) on a closed build with ship records enabled. Record `open_pull_request` or `no_pull_request` with the decision maker and their reason. Each answer names a filed known issue and records `ships`, the owner’s name, and their words. `open_pull_request` requires a latest positive answer for every open owner-marked issue and no unfiled holds; `no_pull_request` can be recorded while questions are unanswered. The tracker appends decisions, retains earlier answers, and displays the latest decision and latest answer per issue. **The call records intent only. It does not open a pull request, push, or merge.**

The decision updates only the report’s **Pull request** section, preserving Proof and any later guard notes. The tracker refreshes the retained `tracker.json` and `report.md` under the tracker state directory’s `records/<run_id>/`. If a newer build owns the checkout’s report, the decision goes to the earlier run’s archived tracker and retained report instead. If refreshing the copies fails, the decision remains stored and the tracker records the copy failure. See the [retention tests](../../plugins/spec-workflow/review-tracker/test/ship-record.test.mjs#L240-L291) and [Recovery](../operations/recovery.md).
