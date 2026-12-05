---- MODULE Rules ----
EXTENDS Publication

NoMasquerade == (status = "guarded" \/ section = "pass") => LatestIsPersistedPass

Witness == witnessed
====
