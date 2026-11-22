#!/bin/zsh
# The removed red-first phase: red_first refused, "## Pins" kept for the wave gate, "## Test runner" ignored, trackers with red data
# tolerated (closed) or refused (open), and the generic checks the red-first suite also held (operator guidance, protected paths).
# The node test prints its own "N passed, M failed" summary line.
TD=${RT_TD:-${0:A:h}}
node "$TD/red-removed.mjs" || exit 1
