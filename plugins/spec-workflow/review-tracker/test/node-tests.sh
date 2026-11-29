#!/bin/zsh
# The node:test files (test/*.test.mjs), as one shard. Prints the runner's own "N passed, M failed" summary line.
TD=${RT_TD:-${0:A:h}}
out=$(node --import "${0:A:h}/helpers/todo-body-marker.mjs" --test --test-reporter=tap $TD/*.test.mjs 2>&1); rc=$?
print -r -- "$out" | grep -v '^#' | grep -E '^(not )?ok|^ *not ok|Error|assert' | tail -40
# R-exec: the count is the shared executed counter (helpers/node-report.mjs): pass + fail + a todo whose body ran (the preload above marks it);
# a skip and a bodyless todo count zero.
read -r pass fail <<< "$(print -r -- "$out" | node --input-type=module -e '
import { tapCounts, executedCount } from "'${0:A:h}'/helpers/node-report.mjs";
let s = ""; process.stdin.setEncoding("utf8");
for await (const c of process.stdin) s += c;
const k = tapCounts(s), e = executedCount(k);
console.log(Number.isNaN(e) ? "0 1" : `${e - k.fail} ${k.fail}`);
')"
print -r -- "${pass:-0} passed, ${fail:-1} failed"
exit $rc
