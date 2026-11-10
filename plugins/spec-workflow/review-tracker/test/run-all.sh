#!/bin/zsh
# Run every review-tracker contract test against the packaged server (../server).
# Usage: zsh run-all.sh [expected-version]     (default: the version in server/review-tracker.mjs)
set -u
TD=${0:A:h}
VER=${1:-$(sed -n 's/^const SERVER_VERSION = "\(.*\)";/\1/p' $TD/../server/review-tracker.mjs)}
unset REVIEW_TRACKER_STATE_DIR
export REVIEW_TRACKER_COMPANION_ROOT=$TD/../companions   # isolated server copies sit in /tmp, so point them at the vendored companions
rc=0
for t in test-v13.sh test-v14.sh "test-v15.sh $VER" "test-v16.sh $VER" "test-close-run.sh $VER" test-v19.sh test-gate-model.sh test-impl.sh test-impl-seq.sh test-red.sh test-impl-v19.sh test-runners.sh test-jev-integrity.sh state-dir.sh launcher.sh companions.sh; do
  print "== $t"
  out=$(zsh $TD/${=t} 2>&1); code=$?
  print -r -- "$out" | tail -1
  (( code == 0 )) || { rc=1; print -r -- "$out" | grep -v '^PASS' | tail -15; }
done
exit $rc
