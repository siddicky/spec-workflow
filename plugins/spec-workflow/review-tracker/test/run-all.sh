#!/bin/zsh
# Run every review-tracker contract test against the packaged server (../server), in parallel.
# Usage: zsh run-all.sh [expected-version]     (default: the version in server/review-tracker.mjs)
#   RT_JOBS=<n>   shards at once (default 50; RT_JOBS=1 runs them one after another, same shards, same checks)
#   RT_LOGS=<dir> where each shard's log, exit code and seconds go (default: a new temp dir, kept)
#   RT_ONLY=<text> only the shards whose name contains the text
#   RT_KEEP=1     keep the private root of a failing shard
# Each shard is a test file or a group of its sections (SHARDS below), run by rt-shard.zsh in a private temp root and its
# own session, so shards cannot collide on paths, state or process groups. One line per shard, then the failing lines.
# Exit code: 1 if any shard failed.
set -u
TD=${0:A:h}
VER=${1:-$(sed -n 's/^const SERVER_VERSION = "\(.*\)";/\1/p' $TD/../server/review-tracker.mjs)}
JOBS=${RT_JOBS:-50}
LOGS=${RT_LOGS:-$(mktemp -d /private/tmp/rt-logs.XXXXXX)}
mkdir -p $LOGS
zmodload zsh/datetime

# name | file | sections (all, or "3,7-9") | arguments of the test file
SHARDS=(
  # the long shards first: xargs starts them in this order
  "impl-5-16|test-impl.sh|5-16|"
  "impl-38|test-impl.sh|38|"
  "impl-39|test-impl.sh|39|"
  "impl-18-23|test-impl.sh|18-23|"
  "impl-35-37|test-impl.sh|35-37|"
  "impl-32-34|test-impl.sh|32-34|"
  "impl-30-31|test-impl.sh|30-31|"
  "impl-27-29|test-impl.sh|27-29|"
  "impl-24-26|test-impl.sh|24-26|"
  "impl-40-41|test-impl.sh|40-41|"
  "impl-1-4|test-impl.sh|1-4|"
  "impl-17|test-impl.sh|17|"
  "runners-12-19|test-runners.sh|1,12-16,21|"
  "runners-1-6|test-runners.sh|1-6,21|"
  "runners-17-19|test-runners.sh|1,12,17-19,21|"
  "runners-10-11|test-runners.sh|1,10-11,21|"
  "runners-7-9|test-runners.sh|1,5,7-9,21|"
  "runners-20|test-runners.sh|1,20,21|"
  "v19|test-v19.sh|all|"
  "experiment|test-experiment.sh|all|"
  "reliability|test-reliability.sh|all|"
  "audit-fixes|test-audit-fixes.sh|all|"
  "executor-recovery|test-executor-recovery.sh|all|"
  "red-provenance|test-red-provenance.sh|all|"
  "red-4-6|test-red.sh|4-6|"
  "red-11-13|test-red.sh|11-13|"
  "red-7-8|test-red.sh|7-8|"
  "red-9-10|test-red.sh|9-10|"
  "red-1|test-red.sh|1|"
  "red-16-18|test-red.sh|16-18|"
  "red-14-15|test-red.sh|14-15|"
  "red-19-20|test-red.sh|19-20|"
  "red-2-3|test-red.sh|2-3|"
  "red-21-24|test-red.sh|21-24|"
  "red-25-29|test-red.sh|25-29|"
  "red-recovery|test-red.sh|30|"
  "gate-model|test-gate-model.sh|all|"
  "impl-seq|test-impl-seq.sh|all|"
  "impl-v19|test-impl-v19.sh|all|"
  "workspace|test-workspace.sh|all|"
  "validation-kit|test-validation-kit.sh|all|"
  "v13|test-v13.sh|all|"
  "v14|test-v14.sh|all|"
  "v15|test-v15.sh|all|$VER"
  "v16|test-v16.sh|all|$VER"
  "close-run|test-close-run.sh|all|$VER"
  "companions|companions.sh|all|"
  "launcher|launcher.sh|all|"
  "jev-integrity|test-jev-integrity.sh|all|"
  "vacuous-checks|test-vacuous-checks.sh|all|"
  "edit-fallback|test-test-edit-fallback.sh|all|"
  "ref-diffs|test-ref-diffs.sh|all|"
  "env-dedupe|test-env-dedupe.sh|all|"
  "integration-wiring|test-integration-wiring.sh|all|"
  "state-dir|state-dir.sh|all|"
  "runner-selftest|run-all-selftest.sh|all|"
)

[[ -n ${RT_SHARDS:-} ]] && SHARDS=(${(f)RT_SHARDS})   # the runner's own self-test supplies its shards
print -r -- "run-all: ${#SHARDS} shards, RT_JOBS=$JOBS, logs in $LOGS"
t0=$EPOCHREALTIME
typeset -a todo
for sh in $SHARDS; do
  name=${sh%%|*}
  [[ -z ${RT_ONLY:-} || $name == *${RT_ONLY}* ]] && todo+=("$sh")
done
export RT_RUN_ID=$$.$EPOCHREALTIME
for sh in $todo; do rm -f $LOGS/${sh%%|*}.{log,rc,sec,run}; done   # only results written by this invocation count
print -rl -- $todo | xargs -P $JOBS -I{} zsh -c '
  IFS="|" read -r name file secs args <<< "$1"
  zsh '"${(q)TD}"'/rt-shard.zsh '"${(q)LOGS}"' $name $file $secs ${=args}
' _ {} > /dev/null 2>&1
dispatch=$?
rc=0
(( dispatch >= 124 )) && { rc=1; print -r -- "run-all: the dispatcher failed (xargs status $dispatch)"; }   # 123 only says some shard failed; each is judged below
for sh in $todo; do
  name=${sh%%|*}
  r=$(cat $LOGS/$name.rc 2>/dev/null || print 99)
  # the summary is the last non-empty line of the log, and the whole line: "N passed, M failed" (a test that redefines print
  # shows its leading \\n literally). A line that only quotes one in a diagnostic is not a summary.
  last=$(grep -av '^[[:space:]]*$' $LOGS/$name.log 2>/dev/null | tail -1)
  # a shard passes only if it exited 0, ran in THIS invocation, and printed "N passed, 0 failed" with N > 0
  why=""
  if [[ "$(cat $LOGS/$name.run 2>/dev/null)" != "$RT_RUN_ID" ]]; then why="no result from this run"
  elif (( r != 0 )); then why="exit $r"
  elif [[ $last =~ '^(\\n)?([0-9]+) passed, ([0-9]+) failed$' ]]; then (( match[2] > 0 && match[3] == 0 )) || why="summary: $last"
  else why="no summary line"; fi
  printf '%-14s %-4s %5ss  %s\n' $name $([[ -z $why ]] && print ok || print FAIL) "$(cat $LOGS/$name.sec 2>/dev/null || print '?')" "${last:-$why}"
  if [[ -n $why ]]; then rc=1; print -r -- "    [$name] $why"; grep -a -v '^PASS' $LOGS/$name.log 2>/dev/null | tail -15 | sed "s/^/    [$name] /"; fi
done
printf 'wall %.0f s\n' $((EPOCHREALTIME - t0))
exit $rc
