---- MODULE Rules ----
EXTENDS Converge

\* What the task record shows: a done task holds no verified reproduction without a credited pass on the closing head.
NoCloseWithoutCredit == (taskStatus = "done" /\ verified) => credit = "pass"

\* A notes-only PARTIAL was kept open because an earlier verified reproduction had no credited pass.
Witness == notesHeld
====
