------------------------------- MODULE Build -------------------------------
(* A whole build (one implement run) in TLA+: the rules of machine/model.mjs for its configuration `tiny`, written a second
   time by hand, not translated. gen.mjs writes the .cfg files from that configuration and compares the number of distinct
   states with the JavaScript checker's: a rule read differently on one side shows up as a difference.
   Left out because `tiny` leaves it out: dependencies, plan holds, pause, remote and contract holds, moved heads and
   branches, a stopped container runtime, empty diffs, operator acceptance and hand-over, the wave cap. *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Iters, Extra, MaxLanes,
          DropAttestVerdict, DropGateVerdict, DropGateFinding, DropCloseUnverified

VARIABLE s   \* the whole state, one record

None == "-"
NoLane == [st |-> None, it |-> 0, res |-> None, green |-> 0, att |-> None, by |-> None, cur |-> 0, merged |-> 0, inHead |-> 0]
NewLane == [NoLane EXCEPT !.st = "running", !.cur = 1]
Task(src) == [st |-> "pending", src |-> src, conf |-> 0, ac |-> 0, fo |-> 0, lane |-> NoLane]
NoAsg == [on |-> 0, lanes |-> {}, out |-> None, confs |-> {}, err |-> 0, def |-> 0, gone |-> 0]
NoMg == [on |-> 0, ok |-> 0, conf |-> 0, err |-> 0, def |-> 0, same |-> 0]
NoWave == [on |-> 0, picks |-> {}, asg |-> NoAsg, mg |-> NoMg, retry |-> 0, att |-> 0, sc |-> None, gate |-> None, landed |-> 0, last |-> 0]
Start == [run |-> "open", tasks |-> <<[Task("plan") EXCEPT !.ac = 1]>>, bad |-> 0, dirty |-> 0, runChecks |-> 0,
          unowned |-> None, review |-> None, w |-> NoWave]
Aborted == [Start EXCEPT !.run = "aborted"]

Ids(q) == 1..Len(q.tasks)
Open(t) == t.st \in {"pending", "active", "returned"}
HasLane(t) == t.lane.st # None
Landed(t) == t.st = "skipped" \/ (t.st = "done" /\ (~HasLane(t) \/ t.lane.merged = 1))
RECURSIVE HeldBack(_, _)
HeldBack(q, i) == \E j \in Ids(q) : LET r == q.tasks[j] IN
  r.conf = i /\ r.st # "skipped" /\ (r.st # "done" \/ (HasLane(r) /\ r.lane.merged = 0 /\ HeldBack(q, j)))
Mergeable(q) == {i \in Ids(q) : q.tasks[i].lane.st = "done" /\ q.tasks[i].lane.merged = 0 /\ ~HeldBack(q, i)}
Ready(q) == {i \in Ids(q) : q.tasks[i].st \in {"pending", "returned"}}
AnyOpen(q) == \E i \in Ids(q) : Open(q.tasks[i])
Unverified(q) == (q.w.on = 0 /\ ~AnyOpen(q)) \/ q.dirty = 1
EmptyWave(q) == Mergeable(q) # {} \/ (~AnyOpen(q) /\ Unverified(q))
Carried(q) == q.unowned = "on_base" \/ \E i \in Ids(q) : q.tasks[i].fo = 1 /\ q.tasks[i].st = "done"
FindingOpen(q) == q.unowned # None \/ \E i \in Ids(q) : q.tasks[i].fo = 1
ClaimsDue(q) == q.runChecks = 1 \/ \E i \in Ids(q) : q.tasks[i].ac = 1 /\ q.tasks[i].st = "done" /\ ~HeldBack(q, i)
Outdated(q) == q.w.sc = "none" /\ (q.w.landed = 1 \/ Carried(q))
\* places used by repair, finding and operator tasks
Taken(q) == (Len(q.tasks) - 1) + (IF q.unowned # None \/ (q.review = "finding" /\ ~FindingOpen(q)) THEN 1 ELSE 0)
Fits(q, n) == Taken(q) + n <= Extra
Repaired(q, i) == \E j \in Ids(q) : q.tasks[j].conf = i /\ q.tasks[j].st # "skipped"
OpenRepair(q) == \E j \in Ids(q) : q.tasks[j].src = "verification" /\ Open(q.tasks[j])
Bit(b) == IF b THEN 1 ELSE 0

----------------------------------------------------------------------------
\* Forget what nothing reads any more

Without(q, i) == LET at(j) == IF j > i THEN j - 1 ELSE j
                     all(S) == {at(j) : j \in S \ {i}} IN
  [q EXCEPT !.tasks = [k \in 1..(Len(q.tasks) - 1) |-> LET t == q.tasks[IF k >= i THEN k + 1 ELSE k] IN
                         [t EXCEPT !.conf = IF t.conf \in {0, i} THEN 0 ELSE at(t.conf)]],
            !.w.picks = all(@), !.w.asg.lanes = all(@), !.w.asg.confs = all(@)]
RECURSIVE DropFrom(_, _)
DropFrom(q, i) == IF i < 2 THEN q
  ELSE DropFrom(IF Landed(q.tasks[i]) /\ q.tasks[i].fo = 0 THEN Without(q, i) ELSE q, i - 1)
TidyLane(q, i) == LET t == q.tasks[i]  l == t.lane
                      ended == l.st \in {"done", "returned", "superseded"} IN
  IF ~HasLane(t) \/ t.st = "skipped" THEN NoLane
  ELSE [l EXCEPT !.it = IF ended THEN 0 ELSE @, !.res = IF ended THEN None ELSE @,
                 !.att = IF ended \/ l.st = "checking" THEN None ELSE @,
                 !.green = IF l.merged = 1 \/ l.st \notin {"done", "attesting"} THEN 0 ELSE @,
                 !.inHead = IF l.merged = 1 THEN 1 ELSE @]
Tidy(q0) ==
  LET q1 == DropFrom(q0, Len(q0.tasks))
      q2 == [q1 EXCEPT !.tasks = [i \in Ids(q1) |-> [q1.tasks[i] EXCEPT !.lane = TidyLane(q1, i)]]]
      q3 == IF q2.w.on = 1 /\ q2.w.asg.on = 0 /\ q2.w.mg.on = 0 THEN [q2 EXCEPT !.dirty = 0] ELSE q2
      q4 == IF q3.w.mg.on = 1
            THEN [q3 EXCEPT !.w.asg = NoAsg,
                            !.w.picks = {i \in @ : q3.tasks[i].st # "skipped" /\ (q3.tasks[i].st # "done" \/ q3.tasks[i].fo = 1)}]
            ELSE q3
  IN IF q4.w.on = 0 THEN q4
     ELSE [q4 EXCEPT !.tasks = [i \in Ids(q4) |-> IF i \in q4.w.picks THEN q4.tasks[i] ELSE [q4.tasks[i] EXCEPT !.lane.cur = 0]]]

To(q) == s' = Tidy(q)
Put(i, t) == [s EXCEPT !.tasks[i] = t]
OpenWave(q, picks) == [q EXCEPT !.tasks = [i \in Ids(q) |-> [q.tasks[i] EXCEPT !.lane.cur = 0]],
                                !.w = [NoWave EXCEPT !.on = 1, !.picks = picks]]

----------------------------------------------------------------------------
\* Tracker calls

BetweenWaves == s.w.on = 0 \/ (s.w.mg.on = 1 /\ s.w.gate # None)
Route == /\ BetweenWaves
         /\ \/ \E ids \in SUBSET Ready(s) : ids # {} /\ Cardinality(ids) <= MaxLanes /\ To(OpenWave(s, ids))
            \/ EmptyWave(s) /\ To(OpenWave(s, {}))
\* the model proposes new work only when nothing else is left to route
Propose == /\ s.w.on = 1 /\ BetweenWaves /\ Fits(s, 1) /\ ~AnyOpen(s) /\ ~EmptyWave(s)
           /\ To(OpenWave([s EXCEPT !.tasks = Append(@, Task("operator"))], {Len(s.tasks) + 1}))

AssignIteration(i) == LET t == s.tasks[i]  l == t.lane IN
  /\ s.w.on = 1 /\ i \in s.w.picks /\ s.w.mg.on = 0 /\ s.w.asg.on = 0
  /\ \/ /\ l.st \in {"interrupted", "checking"} /\ l.it < Iters
        /\ To(Put(i, [t EXCEPT !.st = "active", !.lane = [l EXCEPT !.st = "running", !.res = None, !.att = None, !.by = None]]))
     \/ /\ l.st \notin {"running", "interrupted", "checking", "attesting"} /\ t.st \in {"pending", "returned"}
        /\ To(Put(i, [t EXCEPT !.st = "active", !.lane = NewLane]))
RecordIteration(i) == LET t == s.tasks[i]  l == t.lane  n == l.it + 1  m == [l EXCEPT !.it = n, !.res = None] IN
  /\ l.st \in {"running", "interrupted"} /\ l.res \in {"pass", "fail"}
  /\ To(Put(i, IF l.res = "pass" THEN [t EXCEPT !.lane = [m EXCEPT !.st = "attesting", !.green = 1]]
               ELSE IF n >= Iters THEN [t EXCEPT !.st = "returned", !.lane = [m EXCEPT !.st = "returned", !.green = 0]]
               ELSE [t EXCEPT !.lane = [m EXCEPT !.st = "checking", !.green = 0]]))
Reset(i) == LET t == s.tasks[i]  l == t.lane IN
  \/ /\ l.st \in {"checking", "attesting"}
     /\ To(Put(i, [t EXCEPT !.st = "returned", !.lane.st = "returned"]))
  \/ /\ l.st \in {"running", "interrupted"} /\ l.res \notin {"pass", "fail"}
     /\ To(Put(i, [t EXCEPT !.lane = [l EXCEPT !.st = "interrupted", !.res = None]]))
AssignAttest(i) == s.tasks[i].lane.st = "attesting" /\ To([s EXCEPT !.tasks[i].lane.att = "assigned"])
RecordAttest(i) == LET t == s.tasks[i]  l == t.lane IN
  /\ l.st = "attesting" /\ l.att \in {"fixed", "partial"}
  /\ To(Put(i, IF l.att = "fixed" \/ DropAttestVerdict
                 THEN [t EXCEPT !.st = "done", !.lane = [l EXCEPT !.st = "done", !.by = IF l.att = "fixed" THEN "attester" ELSE None]]
               ELSE IF l.it >= Iters THEN [t EXCEPT !.st = "returned", !.lane.st = "returned"]
               ELSE [t EXCEPT !.lane.st = "checking"]))

\* closing a repair closes the done task whose branch it stood for
RECURSIVE Group(_, _)
Group(q, S) == LET more == {o \in Ids(q) : o \notin S /\ (\E g \in S : q.tasks[g].conf = o)
                                           /\ q.tasks[o].st = "done" /\ q.tasks[o].lane.st = "done" /\ q.tasks[o].lane.merged = 0} IN
  IF more = {} THEN S ELSE Group(q, S \cup more)
Resolve(i, kind) == LET t == s.tasks[i]  G == Group(s, {i})  hit == s.w.asg.lanes \cap G # {} IN
  /\ Open(t) /\ t.lane.st \notin {"running", "checking", "attesting"}
  /\ To([s EXCEPT !.tasks = [j \in Ids(s) |-> IF j \in G THEN [Task(s.tasks[j].src) EXCEPT !.st = "skipped"] ELSE s.tasks[j]],
                  !.runChecks = IF kind = "on_base" /\ (\E g \in G : s.tasks[g].ac = 1) THEN 1 ELSE @,
                  !.unowned = IF \E g \in G : s.tasks[g].fo = 1 THEN kind ELSE @,
                  !.w.asg.gone = IF hit THEN 1 ELSE @, !.w.asg.lanes = @ \ G, !.w.asg.confs = @ \ G,
                  !.dirty = 1])

LanesSettled(q) == \A i \in q.w.picks : LET t == q.tasks[i] IN
  IF t.lane.cur = 1 THEN t.lane.st \in {"done", "returned", "superseded"} ELSE t.st \in {"done", "skipped"}
Assigned(q) == [q EXCEPT !.dirty = 0, !.w.asg = [NoAsg EXCEPT !.on = 1, !.lanes = Mergeable(q),
  !.def = Bit(\E i \in Ids(q) : q.tasks[i].ac = 1 /\ (Open(q.tasks[i]) \/ (q.tasks[i].st = "done" /\ HeldBack(q, i))))]]
AssignMerge == s.w.on = 1 /\ s.w.mg.on = 0 /\ LanesSettled(s) /\ To(Assigned(s))

RECURSIVE AddRepairs(_, _)
AddRepairs(q, C) == IF C = {} THEN q
  ELSE LET i == CHOOSE x \in C : \A y \in C : x <= y IN
       AddRepairs(IF Repaired(q, i) THEN q ELSE [q EXCEPT !.tasks = Append(@, [Task("conflict") EXCEPT !.conf = i])], C \ {i})
RecordMerge == LET w == s.w  a == w.asg
                   partial == a.confs # {} \/ a.err = 1
                   failing == a.out # "ok" \/ (~partial /\ ClaimsDue(s) /\ s.bad = 2)
                   same == Bit(a.out = "same")
                   again == failing /\ ~partial /\ w.att < 2 /\ same = 0
                   q1 == [s EXCEPT !.tasks = [i \in Ids(s) |-> IF i \in a.lanes /\ s.tasks[i].lane.inHead = 1
                                                               THEN [s.tasks[i] EXCEPT !.lane.merged = 1] ELSE s.tasks[i]]]
                   q2 == AddRepairs(q1, a.confs)
                   q3 == IF failing /\ ~again /\ ~OpenRepair(q2) THEN [q2 EXCEPT !.tasks = Append(@, Task("verification"))] ELSE q2
                   late == \E i \in Ids(q3) : q3.tasks[i].ac = 1 /\ q3.tasks[i].st = "done" /\ ~Landed(q3.tasks[i]) IN
  /\ w.on = 1 /\ w.mg.on = 0 /\ a.on = 1 /\ a.out # None /\ a.gone = 0
  /\ To([q3 EXCEPT !.w.retry = Bit(again),
                   !.w.mg = [on |-> 1, ok |-> Bit(~failing), conf |-> Bit(a.confs # {}), err |-> a.err,
                             def |-> IF a.def = 1 \/ late THEN 1 ELSE 0, same |-> same]])
Retry == LET w == s.w
             q == [s EXCEPT !.w = [w EXCEPT !.att = @ + 1, !.last = 1, !.mg = NoMg, !.asg = NoAsg, !.gate = None, !.sc = None, !.retry = 0]] IN
  /\ w.on = 1 /\ w.mg.on = 1 /\ w.mg.ok = 0 /\ w.att < 2 /\ w.mg.same = 0 /\ ~(w.sc = "cycle" /\ s.review = "busy")
  /\ To(IF LanesSettled(q) THEN Assigned(q) ELSE q)   \* the old merge is archived before the assignment may refuse

OpenGate == /\ s.w.on = 1 /\ s.w.mg.on = 1 /\ s.w.retry = 0 /\ (s.w.sc = None \/ Outdated(s))
            /\ IF s.w.landed = 0 /\ ~Carried(s) THEN To([s EXCEPT !.w.sc = "none", !.w.gate = None])
               ELSE s.review # "busy" /\ To([s EXCEPT !.w.sc = "cycle", !.w.gate = None, !.review = "open"])
RecordGate ==
  LET ship == s.review = "ship"
      q1 == IF ship THEN [s EXCEPT !.tasks = [i \in Ids(s) |-> IF s.tasks[i].st = "done" THEN [s.tasks[i] EXCEPT !.fo = 0] ELSE s.tasks[i]],
                                   !.unowned = IF @ = "on_base" THEN None ELSE @] ELSE s
      verdict == IF DropGateVerdict \/ (ship /\ (~FindingOpen(q1) \/ DropGateFinding)) THEN "OPEN" ELSE "HELD"
      orphan == q1.unowned = "waived" \/ (s.review = "notfixed" /\ q1.unowned = "on_base") \/ (s.review = "finding" /\ ~FindingOpen(q1))
      q2 == IF s.review = "notfixed" THEN [q1 EXCEPT !.review = "finding",
                 !.tasks = [i \in Ids(q1) |-> IF q1.tasks[i].fo = 1 /\ q1.tasks[i].st = "done" THEN [q1.tasks[i] EXCEPT !.st = "returned"] ELSE q1.tasks[i]]] ELSE q1
      q3 == IF orphan THEN [q2 EXCEPT !.unowned = None, !.tasks = Append(@, [Task("finding") EXCEPT !.fo = 1])] ELSE q2
  IN /\ s.w.on = 1 /\ s.w.retry = 0 /\ s.w.sc # None /\ ~Outdated(s)
     /\ IF s.w.sc = "none" /\ s.review = None THEN To([s EXCEPT !.w.gate = "OPEN"]) ELSE To([q3 EXCEPT !.w.gate = verdict])

Complete == /\ s.w.on = 1 /\ s.w.mg.on = 1 /\ (~Unverified(s) \/ DropCloseUnverified)
            /\ s.w.mg.ok = 1 /\ s.w.mg.conf = 0 /\ s.w.mg.err = 0 /\ s.w.mg.def = 0 /\ s.w.gate = "OPEN"
            /\ \A i \in Ids(s) : s.tasks[i].lane.st \notin {"running", "checking", "attesting"} /\ ~Open(s.tasks[i])
            /\ To([s EXCEPT !.run = "complete"])
Abort == s' = Aborted

----------------------------------------------------------------------------
\* Workers

LaneFinishes(i, r) == s.tasks[i].lane.st = "running" /\ s.tasks[i].lane.res = None /\ To([s EXCEPT !.tasks[i].lane.res = r])
AttesterAnswers(i, r) == s.tasks[i].lane.st = "attesting" /\ s.tasks[i].lane.att = "assigned" /\ To([s EXCEPT !.tasks[i].lane.att = r])

\* what becomes of each branch: a repair's branch merges before the one it repairs, and carries it in or leaves it out
Fates == LET L == s.w.asg.lanes  rep(i) == {j \in L : s.tasks[j].conf = i} IN
  {f \in [L -> {"clean", "conflict", "error"}] : \A i \in L :
     IF s.tasks[i].lane.inHead = 1 THEN f[i] = "clean"
     ELSE rep(i) # {} => f[i] = (IF \E j \in rep(i) : f[j] # "clean" THEN "conflict" ELSE "clean")}
Outcomes(f) == LET L == DOMAIN f
                   lands == \E i \in L : s.tasks[i].lane.inHead = 0 /\ f[i] = "clean"
                   bads == IF lands THEN 0..2 ELSE {s.bad} IN
  {o \in [bad : bads, out : {"ok", "flake", "same"}] : (o.out = "ok" => o.bad # 1) /\ (o.out = "same" => o.bad = 1 /\ s.w.last = 1)}
Cost(f, o) == LET confs == {i \in DOMAIN f : f[i] = "conflict"}
                  whole == \A i \in DOMAIN f : f[i] = "clean"
                  failing == o.out # "ok" \/ o.bad = 2
                  again == failing /\ whole /\ s.w.att < 2 /\ o.out # "same" IN
  Cardinality({i \in confs : ~Repaired(s, i)}) + Bit(failing /\ ~again /\ ~OpenRepair(s))
Merged(f, o) == LET L == DOMAIN f
                    new == {i \in L : s.tasks[i].lane.inHead = 0 /\ f[i] = "clean"} IN
  [s EXCEPT !.bad = o.bad, !.w.landed = IF new # {} THEN 1 ELSE @,
            !.tasks = [i \in Ids(s) |-> IF i \in new THEN [s.tasks[i] EXCEPT !.lane.inHead = 1] ELSE s.tasks[i]],
            !.w.asg.out = o.out, !.w.asg.confs = {i \in L : f[i] = "conflict"}, !.w.asg.err = Bit(\E i \in L : f[i] = "error")]
MergeFinishes == /\ s.w.asg.on = 1 /\ s.w.asg.out = None /\ s.w.mg.on = 0
  /\ LET fit == {p \in Fates \X [bad : 0..2, out : {"ok", "flake", "same"}] : p[2] \in Outcomes(p[1]) /\ Fits(s, Cost(p[1], p[2]))} IN
     IF fit # {} THEN \E p \in fit : To(Merged(p[1], p[2]))
     ELSE To(Merged([i \in s.w.asg.lanes |-> "clean"], [bad |-> 0, out |-> "ok"]))

GateLaneStarts == s.w.on = 1 /\ s.w.sc # None /\ s.review \in {"open", "none"} /\ To([s EXCEPT !.review = "busy"])
GateReviewed == /\ s.review = "busy"
                /\ \/ To([s EXCEPT !.review = "ship"])
                   \/ To([s EXCEPT !.review = "none"])
                   \/ ~FindingOpen(s) /\ Fits(s, 1) /\ To([s EXCEPT !.review = "finding"])
                   \/ Carried(s) /\ To([s EXCEPT !.review = "notfixed"])

Step == \/ Route \/ Propose \/ AssignMerge \/ RecordMerge \/ Retry \/ OpenGate \/ RecordGate \/ Complete \/ Abort
        \/ MergeFinishes \/ GateLaneStarts \/ GateReviewed
        \/ \E i \in Ids(s) : \/ AssignIteration(i) \/ RecordIteration(i) \/ Reset(i) \/ AssignAttest(i) \/ RecordAttest(i)
                             \/ Resolve(i, "waived") \/ Resolve(i, "on_base")
                             \/ \E r \in {"pass", "fail", "crash"} : LaneFinishes(i, r)
                             \/ \E r \in {"fixed", "partial"} : AttesterAnswers(i, r)
Next == IF s.run = "open" THEN Step ELSE UNCHANGED s
Init == s = Start
Spec == Init /\ [][Next]_s
=============================================================================
