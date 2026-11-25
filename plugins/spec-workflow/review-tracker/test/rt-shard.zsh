#!/bin/zsh
# Run one test file, or some of its sections, isolated from every other run.
# Usage: zsh rt-shard.zsh <log dir> <shard name> <test file> <sections|all> [args for the test file...]
#   sections: "3,7-9" selects `print "== ` blocks by number (1-based); the lines before the first block (helpers, server
#   copy), the helper functions defined inside the other blocks, and everything from the `#### FOOTER` marker on always run.
#   Blocks that share variables (a run id built in one and used in the next) must be selected together.
# Isolation: the test runs in a copy whose fixed /tmp/rt-<name> paths point into a private mktemp -d root, in its own
# session (a test that kills a process group can only reach its own), with its own state dir (each test sets it under its
# root) and its own persistent server (rt-persist.zsh). The shard's output goes to <log dir>/<name>.log, its exit code to
# <log dir>/<name>.rc and its wall seconds to <log dir>/<name>.sec.
set -u
set -o pipefail
LOGDIR=$1 NAME=$2 FILE=$3 SECS=$4; shift 4
rm -f $LOGDIR/$NAME.{log,rc,sec,run}   # nothing from an earlier run can be read as this one's
export RT_TD=${0:A:h}
unset REVIEW_TRACKER_STATE_DIR
export REVIEW_TRACKER_COMPANION_ROOT=$RT_TD/../companions   # the isolated server copies sit outside the plugin, so point them at the vendored companions
export REVIEW_TRACKER_NO_FSYNC=1        # durability is not under test, and fsync cost grows with every shard writing at once
export REVIEW_TRACKER_REX=0             # a developer's Rex terminal must not turn lanes into live Rex sessions (test-rex.sh covers that path)
export REVIEW_TRACKER_NO_PORT_PROBE=1   # probing binds real host ports, so parallel shards would disturb "lowest free port"
zmodload zsh/datetime
t0=$EPOCHREALTIME
temp_root=$(cd -- "${TMPDIR:-/tmp}" && pwd -P) || exit 2
ROOT=$(mktemp -d "$temp_root/rt.XXXXXX") || exit 2
U=${ROOT:t}
# sections + path substitution
awk -v secs="$SECS" '
  BEGIN { n = split(secs, parts, ","); for (i = 1; i <= n; i++) { if (split(parts[i], r, "-") == 2) { for (k = r[1]; k <= r[2]; k++) want[k] = 1 } else want[parts[i]] = 1 } }
  /^print "== / { sec++ }
  /^#### FOOTER/ { foot = 1 }
  {
    keep = (secs == "all" || sec == 0 || foot || (sec in want))
    # a helper function defined inside a section nobody selected is still needed by the sections that call it
    if (!keep) {
      if (infn) { print; depth += gsub(/\{/, "{") - gsub(/\}/, "}"); if (depth <= 0) infn = 0; next }
      if ($0 ~ /^[A-Za-z_][A-Za-z0-9_]*\(\) *\{/) { print; depth = gsub(/\{/, "{") - gsub(/\}/, "}"); if (depth > 0) infn = 1; next }
    }
    if (keep) print
  }
' $RT_TD/$FILE | sed -E \
  -e "s#\\\$\\(cd /tmp && pwd -P\\)/rt-([A-Za-z0-9_-]+)#$ROOT/\\1#g" \
  -e "s#/tmp/rt-([A-Za-z0-9_-]+)#$ROOT/\\1#g" \
  -e "s#rt-(runners)#$U/\\1#g" > $ROOT/test.zsh
# the generation pipeline must have worked and produced a script: an unreadable file must not run as an empty one
gen=$?
if (( gen != 0 )) || [[ ! -s $ROOT/test.zsh ]]; then
  print -r -- "rt-shard: could not generate a script from $FILE (status $gen)" > $LOGDIR/$NAME.log
  print 2 > $LOGDIR/$NAME.rc; print 0 > $LOGDIR/$NAME.sec; print -r -- "${RT_RUN_ID:-}" > $LOGDIR/$NAME.run
  rm -rf $ROOT; exit 2
fi
env RT_ROOT=$ROOT perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' zsh $ROOT/test.zsh "$@" > $LOGDIR/$NAME.log 2>&1
rc=$?
print $rc > $LOGDIR/$NAME.rc
printf '%.0f\n' $((EPOCHREALTIME - t0)) > $LOGDIR/$NAME.sec
print -r -- "${RT_RUN_ID:-}" > $LOGDIR/$NAME.run
[[ -n ${RT_KEEP:-} && $rc -ne 0 ]] || rm -rf $ROOT
exit $rc
