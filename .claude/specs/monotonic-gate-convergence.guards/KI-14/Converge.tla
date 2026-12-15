\* bound: 144cb99f46de8201fc7c3b0e0b13315a5844dc0e
---- MODULE Converge ----
EXTENDS Naturals

CONSTANTS MaxIter, NotesCredit

\* One task worked by one lane on a flagged run with container reproductions.
\* iter: iterations the lane recorded (each a new head). laneStatus, taskStatus: as named.
\* verified: the task holds a reproduction the container confirmed in an earlier attestation.
\* credit: that reproduction's container fix run on the lane's current head: "pass", "fail"
\* (it ran and failed, or was not credited) or "none" (no run on this head).
\* notesHeld: history flag, set when a notes-only PARTIAL is kept open for missing credit.
\* NotesCredit: the notes-only closure requires every earlier verified reproduction to have
\* a credited pass on the current head (allVerifiedPass in its condition).
VARIABLES iter, laneStatus, taskStatus, verified, credit, notesHeld
vars == <<iter, laneStatus, taskStatus, verified, credit, notesHeld>>

Verdicts == {"FIXED", "PARTIAL", "NOT-FIXED"}
\* The reproduction blocks of a verdict: none, all filed as notes, one stored that the container
\* confirms (verified), or one stored that stays unconfirmed and convergeable.
Blocks == {"none", "filed", "stored_confirmed", "stored_unconfirmed"}

Init == /\ iter = 0
        /\ laneStatus = "checking"
        /\ taskStatus = "open"
        /\ verified = FALSE
        /\ credit = "none"
        /\ notesHeld = FALSE

\* record_lane_iteration: the container runs every verified reproduction on the new head.
Iterate == /\ laneStatus = "checking"
           /\ iter < MaxIter
           /\ iter' = iter + 1
           /\ laneStatus' = "attesting"
           /\ credit' \in (IF verified THEN {"pass", "fail", "none"} ELSE {"none"})
           /\ UNCHANGED <<taskStatus, verified, notesHeld>>
           \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:6549 "const reproRuns = fixTarget ? await runRepros(pre, preTask, fixTarget, verifiedRepros(preTask), "fix", attempt, preLane.out_dir) : [];"

\* record_lane_attest. others: the remaining closure conditions this model does not track
\* (runtime claims ready, carried reproductions convergeable, the full PRIOR streak answered
\* FIXED, no blocked convergence), taken as one choice.
Record(v, b, others) ==
  LET allPass == ~verified \/ credit = "pass"
      blocks == IF v = "FIXED" THEN "none" ELSE b
      contradiction == v = "FIXED" /\ ~allPass
      stance == IF contradiction THEN "PARTIAL" ELSE v
      notesOnly == stance = "PARTIAL" /\ ~contradiction /\ blocks = "filed" /\ others /\
                   (~NotesCredit \/ allPass)
      unconfirmed == ~notesOnly /\ stance = "PARTIAL" /\ ~contradiction /\ others /\ allPass /\
                     blocks \in {"none", "stored_unconfirmed"}
      closes == stance = "FIXED" \/ notesOnly \/ unconfirmed
  IN /\ laneStatus = "attesting"
     /\ v \in Verdicts
     /\ verified' = (verified \/ blocks = "stored_confirmed")
     /\ taskStatus' = IF closes THEN "done" ELSE taskStatus
     /\ laneStatus' = IF closes THEN "done" ELSE IF iter >= MaxIter THEN "returned" ELSE "checking"
     /\ notesHeld' = (notesHeld \/ (stance = "PARTIAL" /\ blocks = "filed" /\ others /\ ~allPass /\ ~closes))
     /\ UNCHANGED <<iter, credit>>
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:7111 "if (s.repro_container?.on && stance === "FIXED") {"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:7304 "rep.status = "verified";"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:5432 "return verifiedRepros(task).filter((rep) => !fresh.has(rep)).every((rep) => !reproCredit(s, task, rep, target, "fix", fixAttempt(lane, headIter)));"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:7190 "const allVerifiedPass = monotonicContainer && priorVerifiedPass(s, lane, task, fresh);"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:7194 "const notesOnly = lane.attest.stance !== "FIXED" && !contradiction && !problems.length && !unanswered.length &&"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:7227 "const unconfirmedPartial = !notesOnly && monotonicContainer && lane.attest.stance === "PARTIAL" && !contradiction && !problems.length &&"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:7246 "if (lane.attest.stance === "FIXED" || notesOnly || unconfirmedPartial) {"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:7248 "task.status = "done";"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:7256 "} else if (lane.iterations >= s.lane_iter_cap) {"

\* A finished lane stays finished. The stutter is gated on the terminal state.
Done == /\ laneStatus \in {"done", "returned"} /\ UNCHANGED vars

Next == \/ Iterate
        \/ \E v \in Verdicts, b \in Blocks, o \in BOOLEAN : Record(v, b, o)
        \/ Done

Spec == Init /\ [][Next]_vars
====
