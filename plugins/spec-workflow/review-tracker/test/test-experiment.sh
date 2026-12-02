#!/bin/zsh
# The experiment shard: experiment.mjs, then the study's node:test files (test/study-*.test.mjs) when there are any.
# run-all.sh accepts a shard only on exit 0 with the last non-empty output line exactly "N passed, M failed" (N > 0, M == 0), so this
# script ends with one such line counting both runs: experiment.mjs's own summary plus the executed/failed tests of the node --test report.
TD=${RT_TD:-${0:A:h}}
HD=${0:A:h}; [[ -f $HD/helpers/todo-body-marker.mjs ]] || HD=$TD   # the helpers: beside this script, or in the test directory RT_TD names

pass=0 fail=0

# run 1: experiment.mjs prints its own "N passed, M failed" as its last line
eout=$(node "$TD/experiment.mjs" 2>&1); rc=$?
print -r -- "$eout"
elast=$(print -r -- "$eout" | grep -av '^[[:space:]]*$' | tail -1)
if [[ $elast =~ '^(\\n)?([0-9]+) passed, ([0-9]+) failed$' ]]; then
  (( pass += match[2], fail += match[3] ))
else
  (( fail += 1 ))   # no summary: never counted as a pass
fi
(( rc != 0 && fail == 0 )) && (( fail += 1 ))

# run 2: the study's node:test files that exist; counts come from the TAP report (the shared counter in helpers/node-report.mjs)
study=($TD/study-*.test.mjs(N))
if (( ${#study} > 0 )); then
  sout=$(env -u RT_ROOT node --import "$HD/helpers/todo-body-marker.mjs" --test --test-reporter=tap $study 2>&1); src=$?
  print -r -- "$sout"
  read -r spass sfail <<< "$(print -r -- "$sout" | node --input-type=module -e '
import { tapCounts, executedCount } from "'$HD'/helpers/node-report.mjs";
let s = ""; process.stdin.setEncoding("utf8");
for await (const c of process.stdin) s += c;
const k = tapCounts(s), e = executedCount(k);
console.log(Number.isNaN(e) || e === 0 ? "0 1" : `${e - k.fail} ${k.fail}`);   // no counted report, or zero executed tests: a failure
')"
  (( pass += ${spass:-0}, fail += ${sfail:-1} ))
  (( src != 0 )) && (( sfail == 0 )) && (( fail += 1 ))
  (( rc == 0 )) && rc=$src
fi

print -r -- "$pass passed, $fail failed"
(( fail > 0 && rc == 0 )) && rc=1   # the summary reports failures: never exit 0 on it
exit $rc
