---- MODULE C ----
EXTENDS Naturals, TLC
CONSTANTS Max, Guard
VARIABLES n, hit
vars == <<n, hit>>
Init == n = 0 /\ hit = FALSE
Inc == n < Max /\ n' = n + 1 /\ hit' = (hit \/ n = 1)
Reset == ~Guard /\ n = 1 /\ n' = 99 /\ UNCHANGED hit
Bad == n = 3 /\ n' = 50 /\ UNCHANGED hit
Done == n >= Max /\ UNCHANGED vars
Next == Inc \/ Reset \/ Bad \/ Done
Spec == Init /\ [][Next]_vars
====
