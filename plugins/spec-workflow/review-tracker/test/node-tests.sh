#!/bin/zsh
# The node:test files (test/*.test.mjs), as one shard. Prints the runner's own "N passed, M failed" summary line.
TD=${RT_TD:-${0:A:h}}
out=$(node --test --test-reporter=tap $TD/*.test.mjs 2>&1); rc=$?
print -r -- "$out" | grep -v '^#' | grep -E '^(not )?ok|^ *not ok|Error|assert' | tail -40
pass=$(print -r -- "$out" | sed -n 's/^# pass //p' | tail -1)
fail=$(print -r -- "$out" | sed -n 's/^# fail //p' | tail -1)
print -r -- "${pass:-0} passed, ${fail:-1} failed"
exit $rc
