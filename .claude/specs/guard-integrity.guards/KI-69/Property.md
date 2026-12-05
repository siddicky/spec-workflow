# Property

For one entry, the Status reads guarded and the section's current result reads pass only when the latest attempt on disk is a credited pass under the pinned checker.

Bounds: two recorders, one recording each; four outcomes (pass, failed, blocked, stale); one crash.
Assumptions: renaming a file into place is atomic, and a killed recorder loses only the writes it had not made.
Not modeled: a failed write that is not a crash, CRLF and section markers, the checker itself, more than two recorders.
Rules: NoMasquerade
