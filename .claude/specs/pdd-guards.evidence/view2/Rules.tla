---- MODULE Rules ----
EXTENDS C
Safe == n < 50
Witness == hit
VV == IF n > 2 THEN 9 ELSE n
====
