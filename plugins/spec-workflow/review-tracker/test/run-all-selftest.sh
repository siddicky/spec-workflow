#!/bin/zsh
# Self-test of the parallel runner: a shard that cannot be trusted must make run-all exit 1.
#   good        a test that prints a passing summary            -> exit 0
#   no summary  exits 0, prints no "N passed, M failed" line    -> exit 1
#   zero checks prints "0 passed, 0 failed"                     -> exit 1
#   failing     prints "1 passed, 1 failed", exits 1            -> exit 1
#   diagnostic  only output: FAIL: ... expected "1 passed, 0 failed" -> exit 1 (a summary is a whole line)
#   trailing    a passing summary followed by more output       -> exit 1 (it must be the last line)
#   unreadable  the test file does not exist (empty script)     -> exit 1
#   stale       a previous run left a passing result for a shard that now crashes -> exit 1
# Usage: zsh run-all-selftest.sh      (runs in its own temp dir; touches nothing else)
set -u
TD=${RT_TD:-${0:A:h}}
temp_root=$(cd -- "${TMPDIR:-/tmp}" && pwd -P) || exit 2
W=$(mktemp -d "$temp_root/rt.XXXXXX"); trap 'rm -rf $W' EXIT
mkdir -p $W/test $W/server
cp $TD/run-all.sh $TD/rt-shard.zsh $W/test/
print 'const SERVER_VERSION = "0.0.0";' > $W/server/review-tracker.mjs
print 'print "PASS: a"; print "\n1 passed, 0 failed"' > $W/test/t-good.sh
print 'print "PASS: a"' > $W/test/t-nosummary.sh
print 'print "\n0 passed, 0 failed"' > $W/test/t-zero.sh
print 'print "FAIL: a"; print "\n1 passed, 1 failed"; exit 1' > $W/test/t-failing.sh
print 'print "FAIL: summary mismatch; expected \"1 passed, 0 failed\""' > $W/test/t-diag.sh
print 'print "\n1 passed, 0 failed"; print "cleanup noise"' > $W/test/t-trailing.sh
pass=0; fail=0
expect() { # expect <name> <want exit> <shards (newline separated)> [setup command]
  local name=$1 want=$2 shards=$3 got
  rm -rf $W/logs; mkdir -p $W/logs
  [[ -n ${4:-} ]] && eval "$4"
  RT_SHARDS=$shards RT_LOGS=$W/logs RT_JOBS=4 zsh $W/test/run-all.sh > $W/out.txt 2>&1; got=$?
  if (( got == want )); then pass=$((pass+1)); print "PASS: $name"; else fail=$((fail+1)); print "FAIL: $name: run-all exited $got, wanted $want"; sed 's/^/    /' $W/out.txt | tail -8; fi
}
expect "a passing shard: exit 0" 0 'good|t-good.sh|all|'
expect "no summary line: exit 1" 1 $'good|t-good.sh|all|\nnosum|t-nosummary.sh|all|'
expect "a summary with zero checks: exit 1" 1 'zero|t-zero.sh|all|'
expect "a failing shard: exit 1" 1 'failing|t-failing.sh|all|'
expect "a diagnostic that merely quotes a summary is not a summary: exit 1" 1 'diag|t-diag.sh|all|'
expect "a summary that is not the last line: exit 1" 1 'trailing|t-trailing.sh|all|'
expect "an unreadable test file (empty script): exit 1" 1 'gone|t-missing.sh|all|'
expect "a stale passing result must not hide a crashed shard: exit 1" 1 'stale|t-missing.sh|all|' 'print 0 > $W/logs/stale.rc; print "\n9 passed, 0 failed" > $W/logs/stale.log; print old > $W/logs/stale.run'
print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
