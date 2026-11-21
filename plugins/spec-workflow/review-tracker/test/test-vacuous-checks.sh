#!/bin/zsh
# bin/lane-iter.mjs: a [new] test check that exits 0 while the test files it names do not exist (the runner skipped them).
# The node test prints its own "N passed, M failed" summary line.
TD=${RT_TD:-${0:A:h}}
node "$TD/vacuous-checks.mjs" || exit 1
