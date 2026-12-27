------------------------------- MODULE Rules -------------------------------
EXTENDS Build
\* P2: no gate opens, no task is done and no build completes without its evidence (machine/model.mjs, the P2 properties)
P2Done == \A i \in Ids(s) : s.tasks[i].st = "done" => s.tasks[i].lane.by # None
P2Gate == s.w.gate = "OPEN" => s.review \in {"ship", None}
P2Finding == s.w.gate = "OPEN" => s.unowned # "waived" /\ \A i \in Ids(s) : s.tasks[i].fo = 1 => ~Open(s.tasks[i])
P2Complete == s.run = "complete" => /\ s.w.mg.ok = 1 /\ s.dirty = 0 /\ s.w.gate = "OPEN"
                                    /\ \A i \in Ids(s) : Landed(s.tasks[i])
                                    /\ s.bad = 0 \/ (s.bad = 2 /\ ~ClaimsDue(s))
\* a build that completes although a verification had to be run again
Witness == s.run = "complete" /\ s.w.att = 1 /\ s.review = "ship"
=============================================================================
