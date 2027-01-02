\* bound: 05f1050566acf267f1ba986904c46835e3984836
---- MODULE Attest ----
EXTENDS Naturals

CONSTANTS MaxIter, DemoteUnanswered

\* One task worked by one lane on a flagged run. iter: iterations the lane recorded
\* (each is a new head). laneStatus: the lane's status. taskStatus: the task's status.
\* flagged: the current head carries one test-integrity flag (J-1) the attester must answer.
\* assigned: an attestation is in flight. misses: that attestation's flag_misses.
\* needsReattest: the last attestation was not recorded because J-1 went unanswered.
\* reviewRule: the task has an agreed review rule (chosen once, at the start).
\* lastUnanswered: the attestation recorded last left J-1 unanswered.
\* repeatMiss: history flag, set when an attestation is recorded with J-1 unanswered.
\* DemoteUnanswered: when a FIXED verdict with an unanswered flag is recorded as PARTIAL:
\* "always" (on every flagged run, as record_lane_attest does), "review_rule" (only on a task
\* with an agreed review rule), or "never" (the guard removed).
VARIABLES iter, laneStatus, taskStatus, flagged, assigned, misses, needsReattest,
          reviewRule, lastUnanswered, repeatMiss
vars == <<iter, laneStatus, taskStatus, flagged, assigned, misses, needsReattest,
          reviewRule, lastUnanswered, repeatMiss>>

Verdicts == {"FIXED", "PARTIAL", "NOT-FIXED"}
Answers == {"OK", "PROBLEM", "NONE"}

Init == /\ iter = 0
        /\ laneStatus = "checking"
        /\ taskStatus = "open"
        /\ flagged = FALSE
        /\ assigned = FALSE
        /\ misses = 0
        /\ needsReattest = FALSE
        /\ reviewRule \in BOOLEAN
        /\ lastUnanswered = FALSE
        /\ repeatMiss = FALSE

\* The executor records an iteration: a new head, which the integrity pass may flag.
\* The lane keeps its last attestation, so misses stays as it was until assign_lane_attest replaces it.
Iterate == /\ laneStatus = "checking"
           /\ iter < MaxIter
           /\ iter' = iter + 1
           /\ laneStatus' = "attesting"
           /\ flagged' \in BOOLEAN
           /\ assigned' = FALSE
           /\ needsReattest' = FALSE
           /\ UNCHANGED <<taskStatus, misses, reviewRule, lastUnanswered, repeatMiss>>
           \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:9462 "lane.status = "attesting";"
           \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:9937 "lane.attest = {" (assign_lane_attest: no iteration resets it)

\* assign_lane_attest: a re-attestation on the same head carries the miss count. It is also taken while
\* an attestation is in flight, and replaces that one. The new one has no re-attest mark, so a second
\* assignment after a first miss starts again at 0.
AssignAttest == /\ laneStatus = "attesting"
                /\ assigned' = TRUE
                /\ misses' = IF needsReattest THEN 1 ELSE 0
                /\ needsReattest' = FALSE
                /\ UNCHANGED <<iter, laneStatus, taskStatus, flagged, reviewRule, lastUnanswered, repeatMiss>>
                \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:9692 "if (lane.status !== "attesting") throw new ToolError(`lane ${lane.id} is ${lane.status}; only an 'attesting' lane is attested`);"
                \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:9737 "const reattest = prev?.needs_reattest && prev.snapshot === lane.last_head_sha ? prev.needs_reattest : null;"
                \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:9937 "lane.attest = {"
                \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:9956 "flag_misses: reattest ? prev.flag_misses ?? 1 : planReattest || twinReattest || claimReattest ? prev.flag_misses ?? 0 : 0,"

\* The first unanswered miss on a head: nothing is recorded, re-attest.
FirstMiss(v) == /\ laneStatus = "attesting"
                /\ assigned
                /\ flagged
                /\ misses < 1
                /\ v \in Verdicts
                /\ assigned' = FALSE
                /\ needsReattest' = TRUE
                /\ misses' = 1
                /\ UNCHANGED <<iter, laneStatus, taskStatus, flagged, reviewRule, lastUnanswered, repeatMiss>>
                \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10059 "const flagReattest = unanswered.length > 0 && !(lane.attest.flag_misses >= 1);"

\* record_lane_attest records the verdict. converges: the PARTIAL meets the notes-only or
\* unconfirmed-PARTIAL conditions this model does not track (notes filed, repro classes).
Record(v, a, converges) ==
  LET unanswered == flagged /\ a = "NONE"
      problem == flagged /\ a = "PROBLEM"
      demoteUnanswered == v = "FIXED" /\ unanswered /\
                          (DemoteUnanswered = "always" \/ (DemoteUnanswered = "review_rule" /\ reviewRule))
      demoteProblem == v = "FIXED" /\ problem
      contradiction == demoteUnanswered \/ demoteProblem
      stance == IF contradiction THEN "PARTIAL" ELSE v
      closes == stance = "FIXED" \/
                (stance = "PARTIAL" /\ converges /\ ~contradiction /\ ~problem /\ ~unanswered)
  IN /\ laneStatus = "attesting"
     /\ assigned
     /\ ~(unanswered /\ misses < 1)
     /\ assigned' = FALSE
     /\ lastUnanswered' = unanswered
     /\ repeatMiss' = (repeatMiss \/ unanswered)
     /\ taskStatus' = IF closes THEN "done" ELSE taskStatus
     /\ laneStatus' = IF closes THEN "done" ELSE IF iter >= MaxIter THEN "returned" ELSE "checking"
     /\ UNCHANGED <<iter, flagged, misses, needsReattest, reviewRule>>
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10114 "if (stance === "FIXED" && unanswered.length && (task.review_rule || s.monotonic_gate === true)) {"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10121 "if (stance === "FIXED" && problems.length) {"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10234 "const notesOnly = lane.attest.stance !== "FIXED" && !contradiction && !problems.length && !unanswered.length &&"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10247 "const unconfirmedPartial = !notesOnly && monotonicContainer && lane.attest.stance === "PARTIAL" && !contradiction && !problems.length &&"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10296 "if (lane.attest.stance === "FIXED" || notesOnly || unconfirmedPartial) {"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10298 "task.status = "done";"
     \* mirrors: plugins/spec-workflow/review-tracker/server/impl.mjs:10306 "} else if (lane.iterations >= s.lane_iter_cap) {"

\* A finished lane stays finished. The stutter is gated on the terminal state.
Done == /\ laneStatus \in {"done", "returned"} /\ UNCHANGED vars

Next == \/ Iterate
        \/ AssignAttest
        \/ \E v \in Verdicts : FirstMiss(v)
        \/ \E v \in Verdicts, a \in Answers, c \in BOOLEAN : Record(v, a, c)
        \/ Done

Spec == Init /\ [][Next]_vars
====
