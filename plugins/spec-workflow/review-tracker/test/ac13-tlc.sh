#!/bin/zsh
# AC-13 in one command, run from the repository root:  zsh plugins/spec-workflow/review-tracker/test/ac13-tlc.sh
#   1. test-tlc-check.sh --only all: every case of the runner's contract test (skipped with AC13_SKIP_SHARD=1, which only the
#      test of this script uses, so its own case inside that test never re-enters the shard)
#   2. run-all.sh with RT_ONLY=tlc-check (AC13_RT_ONLY replaces the filter, for that same test): the tlc-check shard must report
#      "ok" with a positive pass count and no failure, and the dispatcher must exit 0
# Exit 0 and "ac13-tlc: ok" only when both hold. The dispatcher's own output is always printed.
unset RT_TD RT_RUNNER RT_SHARDS RT_ONLY TLC_CMD TLA2TOOLS_JAR TLC_FORCE_CONTAINER
TD=${0:A:h}
# the repository root: git's answer, else (a copy whose .git is missing or points nowhere) four levels above this directory
ROOT=$(git -C $TD rev-parse --show-toplevel 2>/dev/null) || ROOT=${TD:h:h:h:h}
[[ -d $ROOT/plugins/spec-workflow ]] || { print "ac13-tlc: $TD is not inside the repository"; exit 1 }
RUNNER=$TD/../../skills/spec-guard/scripts/tlc-check.sh
RUNNER=${RUNNER:A}
if [[ $RUNNER != ${ROOT:A}/* || ! -f $RUNNER ]]; then
  print "ac13-tlc: the runner test-tlc-check.sh would use ($RUNNER) is not a file inside ${ROOT:A}"
  exit 1
fi
if [[ -z ${AC13_SKIP_SHARD:-} ]]; then
  zsh $TD/test-tlc-check.sh --only all || { print "ac13-tlc: test-tlc-check.sh --only all failed"; exit 1 }
fi
out=$(env RT_ONLY=${AC13_RT_ONLY:-tlc-check} zsh $TD/run-all.sh 2>&1); st=$?
print -r -- "$out"
(( st == 0 )) || { print "ac13-tlc: run-all.sh exited $st"; exit 1 }
if ! print -r -- "$out" | grep -Eq '^tlc-check +ok .* [1-9][0-9]* passed, 0 failed$'; then
  print "ac13-tlc: no tlc-check ok row with a positive pass count"
  exit 1
fi
print "ac13-tlc: ok"
