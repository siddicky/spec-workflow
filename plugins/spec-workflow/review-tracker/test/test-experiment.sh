#!/bin/zsh
TD=${RT_TD:-${0:A:h}}
node "$TD/experiment.mjs"
rc=$?
# the study's node:test files (test/study-*.test.mjs), when there are any
study=($TD/study-*.test.mjs(N))
if (( ${#study} > 0 )); then
  node --test $study
  src=$?
  (( rc == 0 )) && rc=$src
fi
exit $rc
