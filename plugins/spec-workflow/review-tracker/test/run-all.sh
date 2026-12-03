#!/bin/zsh
# Run every review-tracker contract test against the packaged server (../server), in parallel.
# Usage: zsh run-all.sh
#   RT_JOBS=<n>   shards at once (default 50; RT_JOBS=1 runs them one after another, same shards, same checks)
#   RT_LOGS=<dir> where each shard's log, exit code and seconds go (default: a new temp dir, kept)
#   RT_ONLY=<text> only the shards whose name contains the text
#   RT_KEEP=1     keep the private root of a failing shard
# Each shard is a test file or a group of its sections (SHARDS below), run by rt-shard.zsh in a private temp root and its
# own session, so shards cannot collide on paths, state or process groups. One line per shard, then the failing lines.
# Exit code: 1 if any shard failed.
set -u
TD=${0:A:h}
export SPEC_ROUTING=${SPEC_ROUTING:-off}   # routing tests must never reach TypeSafe (model-routing plan step 2)
JOBS=${RT_JOBS:-50}
temp_root=$(cd -- "${TMPDIR:-/tmp}" && pwd -P) || exit 2
LOGS=${RT_LOGS:-$(mktemp -d "$temp_root/rt-logs.XXXXXX")}
mkdir -p $LOGS
zmodload zsh/datetime

# name | file | sections (all, or "3,7-9") | arguments of the test file
SHARDS=(
  # the long shards first: xargs starts them in this order
  "dispatch|test-dispatch.sh|all|"
  "repro-handoff|test-repro-handoff.sh|all|"
  "workspace-1-5|test-workspace.sh|1-5|"
  "workspace-6-7-11|test-workspace.sh|6-7,11|"
  "workspace-8-10|test-workspace.sh|8-10|"
  "v19|test-v19.sh|all|"
  "runners-12-16|test-runners.sh|12-16,19|"
  "runners-1-2-6|test-runners.sh|1,2,6,19|"
  "runners-3-5|test-runners.sh|3-5,19|"
  "runners-10-18|test-runners.sh|10-11,17-18,19|"
  "runners-7-9|test-runners.sh|7-9,19|"
  "impl-5-6_9-16|test-impl.sh|5-6,9-16|"
  "impl-7-8|test-impl.sh|7-8|"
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
  "orchestration|test-orchestration.sh|all|"
  "reliability|test-reliability.sh|all|"
  "gate-model|test-gate-model.sh|all|"
  "integration-wiring|test-integration-wiring.sh|all|"
  "ref-diffs|test-ref-diffs.sh|all|"
  "audit-fixes|test-audit-fixes.sh|all|"
  "env-dedupe|test-env-dedupe.sh|all|"
  "experiment|test-experiment.sh|all|"
  "vacuous-checks|test-vacuous-checks.sh|all|"
  "impl-seq|test-impl-seq.sh|all|"
  "mutants|test-mutants.sh|all|"
  "impl-v19|test-impl-v19.sh|all|"
  "executor-recovery|test-executor-recovery.sh|all|"
  "pins-and-lanes|test-pins-and-lanes.sh|all|"
  "escalation|test-escalation.sh|all|"
  "companions|companions.sh|all|"
  "edit-fallback|test-test-edit-fallback.sh|all|"
  "rex|test-rex.sh|all|"
  "v13|test-v13.sh|all|"
  "v14|test-v14.sh|all|"
  "v15|test-v15.sh|all|"
  "v16|test-v16.sh|all|"
  "close-run|test-close-run.sh|all|"
  "pr-stage|test-pr-stage.sh|all|"
  "launcher|launcher.sh|all|"
  "jev-integrity|test-jev-integrity.sh|all|"
  "ready-time|test-ready-time.sh|all|"
  "state-dir|state-dir.sh|all|"
  "node-tests|node-tests.sh|all|"
  "runner-selftest|run-all-selftest.sh|all|"
  "workflow-preflight|test-workflow-preflight.sh|all|"
  "tlc-check|test-tlc-check.sh|all|"
  "property-pins|test-property-pins.sh|all|"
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
