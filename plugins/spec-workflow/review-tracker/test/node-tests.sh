#!/bin/zsh
# The node:test files (test/*.test.mjs), as one shard. Prints the runner's own "N passed, M failed" summary line.
TD=${RT_TD:-${0:A:h}}
export SPEC_ROUTING=${SPEC_ROUTING:-off}   # routing tests must never reach TypeSafe (model-routing plan step 2)
HD=${0:A:h}; [[ -f $HD/helpers/todo-body-marker.mjs ]] || HD=$TD   # the helpers: beside this script, or (run by run-all.sh as a private copy, where $0 is the copy) in the test directory RT_TD names
# run-all's shard wrapper (rt-shard.zsh) exports RT_ROOT, its private temp root, to this script; the test files must not inherit it (P-6.7)
unset RT_ROOT
out=$(node --import "$HD/helpers/todo-body-marker.mjs" --test --test-reporter=tap $TD/*.test.mjs 2>&1); rc=$?
# RT_NODE_TAP=<file>: also keep the full, unfiltered TAP there (the ordinary-suite driver reads failure identities from it); what is printed and the exit code do not change
[[ -n ${RT_NODE_TAP:-} ]] && print -r -- "$out" > "$RT_NODE_TAP"
print -r -- "$out" | grep -v '^#' | grep -E '^(not )?ok|^ *not ok|Error|assert' | tail -40
# R-exec: the count is the shared executed counter (helpers/node-report.mjs): pass + fail + a todo whose body ran (the preload above marks it);
# a skip and a bodyless todo count zero.
read -r pass fail <<< "$(print -r -- "$out" | node --input-type=module -e '
import { tapCounts, executedCount } from "'$HD'/helpers/node-report.mjs";
let s = ""; process.stdin.setEncoding("utf8");
for await (const c of process.stdin) s += c;
const k = tapCounts(s), e = executedCount(k);
console.log(Number.isNaN(e) ? "0 1" : `${e - k.fail} ${k.fail}`);
')"
print -r -- "${pass:-0} passed, ${fail:-1} failed"
exit $rc
