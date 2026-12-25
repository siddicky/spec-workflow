---- MODULE Rules ----
EXTENDS C
Safe == n < 50
Witness == hit
Small == n < 3
Stop == IF n = 3 THEN TLCSet("exit", TRUE) ELSE TRUE
====
