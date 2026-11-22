#!/bin/zsh
# The finding-to-test handoff: REPRO blocks in an attester's PARTIAL / NOT-FIXED output are parsed and stored on the task, verified on
# the reviewed commit by the real lane-iter before the next executor runs, kept as a check that must pass, protected lightly (an edit
# or deletion reaches the attester as a FLAG J-n), and turned into merge checks by the real wave-merge when their lane merges.
# The node test prints its own "N passed, M failed" summary line.
TD=${RT_TD:-${0:A:h}}
node "$TD/repro-handoff.mjs" || exit 1
