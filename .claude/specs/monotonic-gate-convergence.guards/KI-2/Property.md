# Property

On a flagged run, a production MAJOR (not test-hardening, coverage or outside-diff) that no settlement recorded is never capped: its defect stays must-fix and the gate HELD, whichever way it was linked to a settled defect.

Bounds: four findings and up to five reports (originals and re-reports) over review cycles 1 and 2, each cycle ending in its wave gate, which settles every capped defect; links in both directions (a new finding into a settled root, a settled finding into a new root); every report a MAJOR, either test-hardening or production.
Assumptions: findings are recorded in a fixed order (f1 first; any order gives the same states up to renaming); no report is dismissed or adjudicated away (every report is live); report sequence numbers are unique, so a settlement key names one report; a defect is capped through test-hardening or a settlement; the fix-lock cap, carried, gate-defect and Stakes reports are left out (each only removes a cap or needs an outside-diff or coverage report, which the rule excludes).
Not modeled: fixes and attestations (a report after a fix only reopens the defect), adjudication, CRITICAL, MINOR and NOTE reports, more than two cycles; KI-16 N-1 (two settled defects merged keep a cap) concerns reports a settlement recorded and is outside this rule.
Rules: NoSilencedBlocker
