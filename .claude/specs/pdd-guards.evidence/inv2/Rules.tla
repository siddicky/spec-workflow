---- MODULE Rules ----
EXTENDS C
Safe == n < 50 /\ (n = 3 => TLCSet("exit", TRUE))
Witness == hit
Small == n < 3
====
