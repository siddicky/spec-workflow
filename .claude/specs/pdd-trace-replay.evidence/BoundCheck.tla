---- MODULE BoundCheck ----
EXTENDS Attest, Sequences, TLC
CONSTANT Pick, Extra
VARIABLES i, tr
O(it, ls, ts, fl, mi, lu, rr) == [iter |-> it, laneStatus |-> ls, taskStatus |-> ts, flagged |-> fl, misses |-> mi, lastUnanswered |-> lu, reviewRule |-> rr]
View == [iter |-> iter, laneStatus |-> laneStatus, taskStatus |-> taskStatus, flagged |-> flagged, misses |-> misses, lastUnanswered |-> lastUnanswered, reviewRule |-> reviewRule]
\* what the code does since the KI-20 fix, on a task WITHOUT a review rule: a second unanswered FIXED is kept open
Fixed == << [a |-> "Init", o |-> O(0,"checking","open",FALSE,0,FALSE,FALSE)],
  [a |-> "Iterate", o |-> O(1,"attesting","open",TRUE,0,FALSE,FALSE)],
  [a |-> "AssignAttest", o |-> O(1,"attesting","open",TRUE,0,FALSE,FALSE)],
  [a |-> "FirstMiss", v |-> "FIXED", o |-> O(1,"attesting","open",TRUE,1,FALSE,FALSE)],
  [a |-> "AssignAttest", o |-> O(1,"attesting","open",TRUE,1,FALSE,FALSE)],
  [a |-> "Record", v |-> "FIXED", an |-> "NONE", c |-> FALSE, o |-> O(1,"checking","open",TRUE,1,TRUE,FALSE)] >>
Logs == [k \in 1..Extra |-> IF Pick = "mix" /\ k % 2 = 0 THEN [Fixed EXCEPT ![6].o.flagged = FALSE] ELSE Fixed]
Log == Logs[tr]
Act(e) == CASE e.a = "Iterate" -> Iterate [] e.a = "AssignAttest" -> AssignAttest
            [] e.a = "FirstMiss" -> FirstMiss(e.v) [] e.a = "Record" -> Record(e.v, e.an, e.c) [] OTHER -> FALSE
TInit == tr \in 1..Extra /\ i = 1 /\ Init /\ View = Log[1].o
TNext == /\ i < Len(Log) /\ Act(Log[i+1]) /\ View' = Log[i+1].o /\ i' = i + 1 /\ tr' = tr
         /\ IF i' = Len(Log) THEN PrintT(<<"ACCEPTED", tr>>) ELSE TRUE
TSpec == TInit /\ [][TNext]_<<vars, i, tr>>
====
