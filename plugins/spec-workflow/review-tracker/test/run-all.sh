#!/bin/zsh
# Run the review-tracker contract tests against the packaged server (../server), in parallel.
# Usage: zsh run-all.sh [--regression|--heavy|--property|--integration|--live|--all]
#   (no flag)       DEFAULT tier: the essential node:test files (test/default-node.txt) and the fast
#                   contract shards — what every build's wave gate runs.
#   --regression    every node:test file outside the default, property and heavy tiers (the light
#                   per-fault families: guard-record-*, repro-merge-*, environment-import-*, node-*, study-*, ...).
#                   A new test file that names no tier lands here.
#   --heavy         the slow per-fault node files listed in test/heavy-node.txt (5 s or more each).
#   --property      the property-based and slow node files plus the corpus/mutant shards (impl-seq, mutants).
#   --integration   the server-spawning contract shards (test-impl.sh, test-v19.sh, test-dispatch.sh, ...).
#   --live          the real Java/Docker checks: runs test/tlc-live.sh directly, by hand.
#   --all           the full suite: every shell shard plus node-tests.sh over the whole test/*.test.mjs
#                   glob — run it only when explicitly required; a warning prints first.
# Every test/*.test.mjs file runs in exactly one of the four node tiers (default / property /
# regression / heavy — the semantics live only in node-tests.sh), so the tiered runs and --all's full-glob
# node shard cover the same files. RT_ONLY=<text> ignores the tiers and picks named shards from the
# full table below (an explicit selection; tier-generated node shards are not in it).
# Environment:
#   RT_JOBS=<n>   shards at once (default 50; RT_JOBS=1 runs them one after another, same shards, same checks)
#   RT_LOGS=<dir> where each shard's log, exit code and seconds go (default: a new temp dir, kept)
#   RT_ONLY=<text> only the shards whose name contains the text
#   RT_KEEP=1     keep the private root of a failing shard
#   RT_VALIDATE=1 print the tier's selection and exit without running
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
  "node-tests|node-tests.sh|all|--all"
  "runner-selftest|run-all-selftest.sh|all|"
  "workflow-preflight|test-workflow-preflight.sh|all|"
  "tlc-check|test-tlc-check.sh|all|"
  "property-pins|test-property-pins.sh|all|"
)

# ---- tier selection --------------------------------------------------------
# The node file tiers live only in node-tests.sh; this table maps a tier to its shell shards and
# hands node-tests.sh the same tier's flag. RT_ONLY=<text> overrides the tiering: the named
# shards are chosen from the full table, which is an explicit selection.
tier=default
for a in "$@"; do
  case $a in
    --regression|--heavy|--property|--integration|--live|--all) tier=${a#--} ;;
    *) { print -r -- "run-all: unknown argument: $a"
         print -r -- "usage: zsh run-all.sh [--regression|--heavy|--property|--integration|--live|--all]   (env: RT_JOBS, RT_LOGS, RT_ONLY, RT_KEEP, RT_VALIDATE)"
         print -r -- "  (no flag)       DEFAULT: essential node files (node-tests.sh --default) + fast contract shards"
         print -r -- "  --regression    node-tests.sh --regression (light per-fault families; new node files land here)"
         print -r -- "  --heavy         node-tests.sh --heavy (the slow per-fault files in heavy-node.txt)"
         print -r -- "  --property      node-tests.sh --property + the corpus/mutant shards (impl-seq, mutants)"
         print -r -- "  --integration   the server-spawning contract shards"
         print -r -- "  --live          the real Java/Docker checks (tlc-live.sh, run by hand)"
         print -r -- "  --all           the FULL suite — only when explicitly required; a warning prints first"
       } >&2
       exit 2 ;;
  esac
done

# the property tier's shell shards (its node files are node-tests.sh's NODE_PROPERTY globs)
typeset -a PROPERTY_SHELL_SHARDS=( impl-seq mutants )
# the default tier's fast shell shards (names must exist in the SHARDS table above; checked below)
typeset -a DEFAULT_SHELL_SHARDS=( v13 v14 v15 v16 close-run pr-stage state-dir ready-time workflow-preflight pins-and-lanes env-dedupe impl-1-4 audit-fixes vacuous-checks property-pins ref-diffs escalation edit-fallback )

typeset -A shard_of
for sh in $SHARDS; do shard_of[${sh%%|*}]=$sh; done

typeset -a tier_shards
node_flag=""
node_desc="none (the node tiers cover the files)"
if [[ -n ${RT_SHARDS:-} ]]; then
  SHARDS=(${(f)RT_SHARDS})   # the runner's own self-test supplies its shards: no tiering, today's behavior
  tier=rt_shards
  node_desc="as supplied"
  tier_shards=($SHARDS)
else
  case $tier in
    default)
      for n in $DEFAULT_SHELL_SHARDS; do
        [[ -n ${shard_of[$n]:-} ]] || { print -r -- "run-all: the default tier names an unknown shard: $n" >&2; exit 2 }
        tier_shards+=(${shard_of[$n]})
      done
      node_flag=--default
      tier_shards+=("node-default|node-tests.sh|all|--default") ;;
    regression)
      node_flag=--regression
      tier_shards+=("node-regression|node-tests.sh|all|--regression") ;;
    heavy)
      node_flag=--heavy
      tier_shards+=("node-heavy|node-tests.sh|all|--heavy") ;;
    property)
      for n in $PROPERTY_SHELL_SHARDS; do
        [[ -n ${shard_of[$n]:-} ]] || { print -r -- "run-all: the property tier names an unknown shard: $n" >&2; exit 2 }
        tier_shards+=(${shard_of[$n]})
      done
      node_flag=--property
      tier_shards+=("node-property|node-tests.sh|all|--property") ;;
    integration)
      # every shell shard except the fast default ones, the property ones, and node-tests.sh:
      # the whole-glob node run belongs to --all, and the node tiers cover the same files
      for sh in $SHARDS; do
        n=${sh%%|*}
        [[ $n == node-tests ]] && continue
        [[ ${PROPERTY_SHELL_SHARDS[(Ie)$n]} -gt 0 ]] && continue
        [[ ${DEFAULT_SHELL_SHARDS[(Ie)$n]} -gt 0 ]] && continue
        tier_shards+=($sh)
      done ;;
    live)
      if [[ -n ${RT_VALIDATE:-} ]]; then
        print -r -- "run-all: tier live: tlc-live.sh (direct, by hand: needs Java 11+ or Docker and the pinned jar)"
        exit 0
      fi
      print -r -- "run-all: tier live — running tlc-live.sh directly (needs Java 11+ or Docker and the pinned jar)"
      zsh $TD/tlc-live.sh
      exit $? ;;
    all)
      print -r -- "run-all: --all runs the FULL suite — run it only when explicitly required"
      node_desc="node-tests.sh, the full glob"
      tier_shards=($SHARDS) ;;
  esac
fi
[[ -n $node_flag ]] && node_desc="node-tests.sh $node_flag"

print -r -- "run-all: tier $tier, ${#tier_shards} shards, node: $node_desc, RT_JOBS=$JOBS, logs in $LOGS"
if [[ -n ${RT_VALIDATE:-} ]]; then
  [[ -n $node_flag ]] && RT_NODE_VALIDATE=1 zsh $TD/node-tests.sh $node_flag
  print -rl -- $tier_shards
  exit 0
fi
t0=$EPOCHREALTIME
typeset -a todo
if [[ -n ${RT_ONLY:-} ]]; then
  # an explicit shard selection: the named shards come from the full table, not the tier's subset
  for sh in $SHARDS; do
    name=${sh%%|*}
    [[ $name == *${RT_ONLY}* ]] && todo+=("$sh")
  done
else
  todo=($tier_shards)
fi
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
