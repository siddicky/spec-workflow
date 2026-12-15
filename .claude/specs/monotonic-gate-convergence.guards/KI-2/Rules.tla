---- MODULE Rules ----
EXTENDS Settle

AllKeys == UNION {findings[f].st.keys : f \in Findings}

\* Where the gate reads it: a production MAJOR that no settlement recorded leaves its defect must-fix, so the gate is HELD.
NoSilencedBlocker == \A x \in reports : (x.cls = "production" /\ x.seq \notin AllKeys) => (MustFix(Root(x.on)) /\ Gate = "HELD")

\* Both link directions happened: a later-cycle production finding linked into a settled root, and a settled finding linked into a later-cycle production root.
Witness == intoSettled /\ settledOut
====
