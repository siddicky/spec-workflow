---- MODULE Rules ----
EXTENDS EarlierFlag

\* Where the damage shows: the flag no longer holds its clauses, so some landed review has to say OK itself.
NoClearWithoutOwnOk == Cleared => \E l \in Lanes : lane[l] = "landed" /\ own[l] = "OK"

\* A review landed that only quotes the OK line in an image description and gives no answer of its own.
Witness == \E l \in Lanes : lane[l] = "landed" /\ own[l] = "NONE" /\ quote[l] = "image"
====
