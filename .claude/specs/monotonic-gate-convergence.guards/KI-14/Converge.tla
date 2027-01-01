\* bound: 05f1050566acf267f1ba986904c46835e3984836
---- MODULE Converge ----
EXTENDS Naturals

CONSTANTS MaxIter, NotesCredit

\* One task worked by one lane on a flagged run with container reproductions.
\* Beyond Bounds and Not modeled of Property.md, this model covers a confirmed reproduction taken over from
\* another task while this one is open, more than one reproduction as one combined credit, and a reproduction
\* whose own container run ended in an error. Property.md follows at the next recording.
\* iter: iterations the lane recorded (each a new head). laneStatus, taskStatus: as named.
\* verified: the task holds a reproduction the container confirmed in an earlier attestation, of this
\* task or of a task it took over.
\* credit: that reproduction's container fix run on the lane's current head: "pass", "fail"
\* (it ran and failed, or was not credited) or "none" (no run on this head). When the task holds more
\* than one, "none" when one of them has no run on this head, else "fail" when one has no pass.
\* unsettled: the task holds a reproduction whose own container run ended in an error, so it is neither
\* confirmed nor convergeable.
\* earlierFinding: a review recorded since the last FIXED found a defect (its recorded verdict is PARTIAL or
\* NOT-FIXED; a FIXED recorded as PARTIAL is a PARTIAL).
\* notesHeld: history flag, set when a notes-only PARTIAL is kept open for missing credit.
\* NotesCredit: the notes-only closure requires every earlier verified reproduction to have
\* a credited pass on the current head (allVerifiedPass in its condition).
VARIABLES iter, laneStatus, taskStatus, verified, unsettled, credit, earlierFinding, notesHeld
vars == <<iter, laneStatus, taskStatus, verified, unsettled, credit, earlierFinding, notesHeld>>

Verdicts == {"FIXED", "PARTIAL", "NOT-FIXED"}
\* The reproduction blocks of a verdict: none, all filed as notes, one stored that the container
\* confirms (verified), one stored that stays unconfirmed and convergeable, or one stored whose
\* container run ends in an error (unsettled).
Blocks == {"none", "filed", "stored_confirmed", "stored_unconfirmed", "stored_unsettled"}

Init == /\ iter = 0
        /\ laneStatus = "checking"
        /\ taskStatus = "open"
        /\ verified = FALSE
        /\ unsettled = FALSE
        /\ credit = "none"
        /\ earlierFinding = FALSE
        /\ notesHeld = FALSE

\* record_lane_iteration: the container runs every verified reproduction on the new head. The lane is
\* attested only when each of them passed. An iteration that fails, for that or another reason, leaves it
\* checking, or returned at the cap.
Iterate == /\ laneStatus = "checking"
           /\ iter < MaxIter
           /\ iter' = iter + 1
           /\ credit' \in (IF verified THEN {"pass", "fail", "none"} ELSE {"none"})
           /\ laneStatus' \in ((IF ~verified \/ credit' = "pass" THEN {"attesting"} ELSE {})
                               \cup {IF iter' >= MaxIter THEN "returned" ELSE "checking"})
           /\ UNCHANGED <<taskStatus, verified, unsettled, earlierFinding, notesHeld>>
           \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:9132 "const reproRuns = fixTarget ? await runRepros(pre, preTask, fixTarget, verifiedRepros(preTask), "fix", attempt, preLane.out_dir) : [];"
           \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:9261 "else reproFailures.push({ id: rep.id, class: run?.class ?? "unresolved", reason, evidence_id: run?.evidence_id, log_file: run?.log_file });"
           \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:9339 "} else if (allPassed && !failing.length) {"

\* resolve_task superseded_by this task, while it is open: the confirmed reproductions of the task it
\* replaces move here as they are, also while this lane waits for its attestation. None of them has a run
\* on this lane's head.
\* For a task that is done the tracker refuses the call, with superseded_by or landed_by, when a confirmed
\* reproduction that no merge runs would move with it.
TakeOver == /\ taskStatus = "open"
            /\ verified' = TRUE
            /\ credit' = "none"
            /\ UNCHANGED <<iter, laneStatus, taskStatus, unsettled, earlierFinding, notesHeld>>
            \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:5147 "by.repros.push({ ...rep, id, moved_from: `${g.id}/${rep.id}` });"

\* record_lane_attest. others: the remaining closure conditions this model does not track
\* (runtime claims ready, every earlier finding answered FIXED, no blocked convergence), taken as
\* one choice. Without an earlier finding none is left unanswered; a PARTIAL that brings no note then
\* stays open all the same, because unconfirmed asks for an earlier finding. An unsettled reproduction,
\* new or carried, keeps every PARTIAL open. The blocks of a FIXED are ignored, those of a FIXED recorded
\* as PARTIAL are not.
\* A reproduction the container confirms now has no fix run on this head yet.
Record(v, b, others) ==
  LET allPass == ~verified \/ credit = "pass"
      contradiction == v = "FIXED" /\ ~allPass
      stance == IF contradiction THEN "PARTIAL" ELSE v
      blocks == IF stance = "FIXED" THEN "none" ELSE b
      notesOnly == stance = "PARTIAL" /\ ~contradiction /\ blocks = "filed" /\ others /\ ~unsettled /\
                   (~NotesCredit \/ allPass)
      unconfirmed == ~notesOnly /\ stance = "PARTIAL" /\ ~contradiction /\ earlierFinding /\ others /\
                     ~unsettled /\ allPass /\ blocks \in {"none", "stored_unconfirmed"}
      closes == stance = "FIXED" \/ notesOnly \/ unconfirmed
  IN /\ laneStatus = "attesting"
     /\ v \in Verdicts
     /\ verified' = (verified \/ blocks = "stored_confirmed")
     /\ unsettled' = (unsettled \/ blocks = "stored_unsettled")
     /\ taskStatus' = IF closes THEN "done" ELSE taskStatus
     /\ laneStatus' = IF closes THEN "done" ELSE IF iter >= MaxIter THEN "returned" ELSE "checking"
     /\ notesHeld' = (notesHeld \/ (stance = "PARTIAL" /\ ~contradiction /\ blocks = "filed" /\ others /\ ~unsettled /\ ~allPass /\ ~closes))
     /\ credit' = IF blocks = "stored_confirmed" THEN "none" ELSE credit
     /\ earlierFinding' = (stance # "FIXED")
     /\ UNCHANGED iter
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10018 "if (s.repro_container?.on && stance === "FIXED") {"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10226 "const ro = reproOn(s) ? storeRepros(s, lane, task, text, { notesOnly: stance === "FIXED" }) : null;"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10243 "rep.status = "verified";"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10253 "if (s.monotonic_gate === true) rep.unresolved_kind = reason ? "infra" : run.unresolved_kind ?? "infra";"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10111 "const carriedReady = monotonicContainer && carriedConvergeable(task, fresh);"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:7756 "return verifiedRepros(task).filter((rep) => !fresh.has(rep)).every(creditOnHead(s, lane, task));"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:7752 "return (rep) => !reproCredit(s, task, rep, target, "fix", fixAttempt(lane, headIter));"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10108 "const allVerifiedPass = monotonicContainer && priorVerifiedPass(s, lane, task, fresh);"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10112 "const notesOnly = lane.attest.stance !== "FIXED" && !contradiction && !problems.length && !unanswered.length && !unconfirmed.length &&"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10125 "const unconfirmedPartial = !notesOnly && monotonicContainer && lane.attest.stance === "PARTIAL" && !contradiction && !problems.length &&"
     \* mirrors: plugins/spec-workflow/review-tracker/server/orchestration.mjs:270 "all_fixed: earlier.length > 0 && earlier.every((e) => e.status === "fixed"),"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10116 "(priorHist.earlier_count === 0 || priorHist.all_fixed)));"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10174 "if (lane.attest.stance === "FIXED" || notesOnly || unconfirmedPartial) {"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10176 "task.status = "done";"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10184 "} else if (lane.iterations >= s.lane_iter_cap) {"

\* A finished lane stays finished. The stutter is gated on the terminal state.
Done == /\ laneStatus \in {"done", "returned"} /\ UNCHANGED vars

Next == \/ Iterate
        \/ TakeOver
        \/ \E v \in Verdicts, b \in Blocks, o \in BOOLEAN : Record(v, b, o)
        \/ Done

Spec == Init /\ [][Next]_vars
====
