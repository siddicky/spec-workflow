#!/bin/zsh
# impl.mjs wiring of vacuous base checks, TypeSafe availability and the heuristic test-edit fallback.
# The node test prints its own "N passed, M failed" summary line.
TD=${RT_TD:-${0:A:h}}
node "$TD/integration-wiring.mjs" || exit 1
