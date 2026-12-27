# Guards: monotonic-gate-convergence
Rules checked after the build closed complete, one section per known issue. Written by the guard stage; each re-run replaces its own section, found by the guard markers around it.

<!-- guard:KI-20:begin -->
## KI-20
- Entry: KI-20
- Property: On a flagged run, a task never closes done on an attestation that left a test-integrity flag unanswered.
- Rule: NoCloseOnUnanswered: NoCloseOnUnanswered == taskStatus = "done" => ~lastUnanswered
- Bounds:
  - `CONSTANTS`
  - `MaxIter = 2`
  - `DemoteUnanswered = "review_rule"`
- Checks: safety invariant(s) within the stated bounds; a pass does not establish liveness
- Current result: failed
- Disposition: product defect; next: fix spec monotonic-gate-convergence-ki-20 through /spec-flow
- Evidence classes:
  - model checker: violated
  - counterexample replay: not run
  - implementation verifier: unavailable (no implementation verifier configured)
- Date: 2026-12-14
- Binding:
  - build head ce1d07284d1c18d9f51fef9cfc6baf7ff72c514f
  - HEAD 144cb99f46de8201fc7c3b0e0b13315a5844dc0e
  - model db796148a5425a1f678b001f60a6e5787177844d84121a202ac4c257f912d91d
  - Normal.cfg 540bf167f1ef2749a3efdeb0f469a905e70503baf2e1d2cfda51ea3152cafab0
  - checker 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 pinned yes tla2tools 1.7.4
  - property 1d9deb327f7307880c2860f2e7d4bfdbafbfeb5058c0a94f855543d026ee2c33
- Negative controls:
  - (none)
- Evidence: monotonic-gate-convergence.guards.evidence/KI-20/20261215T025036Z-001
- Coverage:
  - repo synced 144cb99f HEAD 144cb99f
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:6689 record_lane_iteration attesting current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:6845 assign_lane_attest reattest current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:7019 assign_lane_attest flag_misses current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:7077 record_lane_attest first miss current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:7100 record_lane_attest FIXED demotions current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:7194 record_lane_attest notesOnly current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:7227 record_lane_attest unconfirmedPartial current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:7246 record_lane_attest closure current
- Review: 5 steps: 5 Real bug (basis judgment), 0 Unverified, 0 Model artifact
  - 1 Iterate plugins/spec-workflow/review-tracker/server/impl.mjs:6689 Real bug: The lane records an iteration; the integrity pass flags a test edit on the new head (J-1). The task has no agreed review rule.
  - 2 AssignAttest plugins/spec-workflow/review-tracker/server/impl.mjs:7019 Real bug: The attestation is assigned with flag_misses 0.
  - 3 FirstMiss plugins/spec-workflow/review-tracker/server/impl.mjs:7077 Real bug: The attester leaves J-1 unanswered; nothing is recorded and the lane must re-attest.
  - 4 AssignAttest plugins/spec-workflow/review-tracker/server/impl.mjs:6845 Real bug: The re-attestation on the same head carries flag_misses 1.
  - 5 Record plugins/spec-workflow/review-tracker/server/impl.mjs:7100 Real bug: The attester says FIXED and leaves J-1 unanswered again. The demotion to PARTIAL needs task.review_rule, which this task lacks, so FIXED stands and line 7248 sets the task done with the flag unanswered.
  - Not modeled: reproduction storage and container credit (the container check at impl.mjs:7111 demotes FIXED only for a verified reproduction without credit, not for an unanswered flag), runtime claims, resolve_task, KI-20 R-2 and R-3.
  - Bounds: one task, one lane, up to 2 iterations, one test-integrity flag per head, answers OK, PROBLEM or none, verdicts FIXED, PARTIAL, NOT-FIXED, with or without an agreed review rule.
- Trace:

```
State 1: [Init] flagged = FALSE /\ taskStatus = "open" /\ reviewRule = FALSE /\ misses = 0 /\ repeatMiss = FALSE /\ needsReattest = FALSE /\ laneStatus = "ch...
State 2: [Iterate] flagged = TRUE /\ laneStatus = "attesting" /\ iter = 1
State 3: [AssignAttest] assigned = TRUE
State 4: [FirstMiss] misses = 1 /\ needsReattest = TRUE /\ assigned = FALSE
State 5: [AssignAttest] needsReattest = FALSE /\ assigned = TRUE
State 6: [Record] taskStatus = "done" /\ repeatMiss = TRUE /\ laneStatus = "done" /\ assigned = FALSE /\ lastUnanswered = TRUE
```
- History: none
<!-- guard:KI-20:end -->

<!-- guard:KI-14:begin -->
## KI-14
- Entry: KI-14
- Property: On a flagged run with container reproductions, a task never closes done while a reproduction verified in an earlier attestation has no credited passing run on the lane's current head.
- Rule: NoCloseWithoutCredit: NoCloseWithoutCredit == (taskStatus = "done" /\ verified) => credit = "pass"
- Bounds:
  - `CONSTANTS`
  - `MaxIter = 3`
  - `NotesCredit = TRUE`
- Checks: safety invariant(s) within the stated bounds; a pass does not establish liveness
- Current result: pass
- Disposition: none
- Evidence classes:
  - model checker: model checked
  - counterexample replay: not run
  - implementation verifier: unavailable (no implementation verifier configured)
  - model and code: agreed with the code at 86e9c5def291 in 120 runs (replay 20261227T135042Z-001)
  - mutation: complete (53 caught, 3 equivalent, 0 harmless by review; 85 not readable by the checker)
- Date: 2026-12-27
- Binding:
  - build head 86e9c5def29177720ba46e788504617c10ab1517
  - HEAD 86e9c5def29177720ba46e788504617c10ab1517
  - model ac5d1a54f502639d7acde1e2de582ff4611cb56aed487e4b8d7b92ee75c7fb65
  - Normal.cfg 8c59b612cd90ae38ddfe815367620776c20b796ce46eb6bfceee9df2ad6d200a
  - checker 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 pinned yes tla2tools 1.7.4
  - property 98e82209c4744647483c8eb1726b888a1141f620f64d5f89921608ab298f884f
- Negative controls:
  - NoCloseWithoutCredit <- Broken.cfg (constant NotesCredit)
- Evidence: monotonic-gate-convergence.guards.evidence/KI-14/20261227T135320Z-001
- Coverage:
  - repo synced 05f10505 HEAD 86e9c5de
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:4848 closeTask reproductions handed over current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:4910 laneBehindMergeTest current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:4916 openTests current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:4920 whyTestsWouldNotRun current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:4950 testsLostByHandOver current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:7316 isConvergeableUnconfirmed current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:7318 creditOnHead current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:7323 priorVerifiedPass current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:7336 carriedConvergeable current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:8582 record_lane_iteration fix runs current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:8693 record_lane_iteration reproduction failures current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:8758 record_lane_iteration lane status current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:9351 record_lane_attest container FIXED demotion current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:9437 record_lane_attest convergence inputs current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:9457 record_lane_attest unconfirmedPartial current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:9502 record_lane_attest closure current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:9554 record_lane_attest stored reproductions current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:12975 resolve_task hand-over refusal current
  - repo plugins/spec-workflow/review-tracker/server/orchestration.mjs:262 priorHistoryStatus current
- History:
  - 20261215T025037Z-001 pass stale
<!-- guard:KI-14:end -->

<!-- guard:KI-2:begin -->
## KI-2
- Entry: KI-2
- Property: On a flagged run, a production MAJOR (not test-hardening, coverage or outside-diff) that no settlement recorded is never capped: its defect stays must-fix and the gate HELD, whichever way it was linked to a settled defect.
- Rule: NoSilencedBlocker: NoSilencedBlocker == \A x \in reports : (x.cls = "production" /\ x.seq \notin AllKeys) => (MustFix(Root(x.on)) /\ Gate = "HELD")
- Bounds:
  - `CONSTANTS`
  - `NF = 4`
  - `MaxSeq = 5`
  - `LaterOriginals = TRUE`
- Checks: safety invariant(s) within the stated bounds; a pass does not establish liveness
- Current result: pass
- Disposition: none
- Evidence classes:
  - model checker: model checked
  - counterexample replay: not run
  - implementation verifier: unavailable (no implementation verifier configured)
  - model and code: agreed with the code at 4cede399a95c in 105 runs (replay 20261227T222207Z-001)
  - mutation: not run
- Date: 2026-12-27
- Binding:
  - build head 4cede399a95c26a6bdc1321ac9cfe962c99d5410
  - HEAD 4cede399a95c26a6bdc1321ac9cfe962c99d5410
  - model 5e32be03cdb042229f5e7520a82655fdc75114fceec752da6bf4a48d8c1eeb30
  - Normal.cfg 7d5b8526964dbe84a6b048add209f3bfdbd59be75e1ba9e9d030771229dbe54c
  - checker 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 pinned yes tla2tools 1.7.4
  - property 795c1a6cd697a95aa39645ce7b80973ffe9b70201d422dc5b2f86fdb4cefc7dd
- Negative controls:
  - NoSilencedBlocker <- Broken.cfg (constant LaterOriginals)
- Evidence: monotonic-gate-convergence.guards.evidence/KI-2/20261227T222207Z-001
- Coverage:
  - repo synced 05f10505 HEAD 4cede399
  - repo plugins/spec-workflow/review-tracker/server/gate-model.mjs:182 recordMerge current
  - repo plugins/spec-workflow/review-tracker/server/gate-model.mjs:252 reportsOfMember current
  - repo plugins/spec-workflow/review-tracker/server/gate-model.mjs:284 reportKey current
  - repo plugins/spec-workflow/review-tracker/server/gate-model.mjs:286 settlementsOf current
  - repo plugins/spec-workflow/review-tracker/server/gate-model.mjs:288 isCappableReport current
  - repo plugins/spec-workflow/review-tracker/server/gate-model.mjs:290 capOf current
  - repo plugins/spec-workflow/review-tracker/server/gate-model.mjs:344 buildDefect capped severity current
  - repo plugins/spec-workflow/review-tracker/server/gate-model.mjs:370 buildDefect mustFix current
  - repo plugins/spec-workflow/review-tracker/server/impl.mjs:10868 settleCapped current
  - repo plugins/spec-workflow/review-tracker/server/review-tracker.mjs:5504 link_duplicate refusals current
  - repo plugins/spec-workflow/review-tracker/server/review-tracker.mjs:965 gate verdict current
  - repo plugins/spec-workflow/review-tracker/server/gate-model.mjs:572 gateHolds unadjudicated current
  - repo plugins/spec-workflow/review-tracker/server/review-tracker.mjs:833 gate unadjudicated hold current
- History:
  - 20261215T025039Z-001 pass stale
<!-- guard:KI-2:end -->

