#!/bin/zsh
# The node:test tier runner over test/*.test.mjs. The node tier semantics live only here:
#   (no flag|--default)  DEFAULT: the essential list in default-node.txt beside the test dir
#                        (one path per line, #-comments allowed); every named file must exist.
#   --regression         every file the default, property and heavy tiers do not name — the light
#                        per-fault families, and any new file that names no tier lands here.
#   --heavy              the slow per-fault files listed in heavy-node.txt beside the test dir
#                        (5 s or more each when measured); kept out of --regression so that flag stays quick.
#   --property           the property-based and slow files (the NODE_PROPERTY globs below).
#   --all                the full test/*.test.mjs glob. The whole suite — run it only when
#                        explicitly required; a warning prints first.
# Every file runs in exactly one of the four named tiers, so --default + --regression + --heavy +
# --property cover the same files as --all. Without a default-node.txt beside the test dir (a
# synthetic fixture dir, as the s01 shard tests build one) every tier runs that directory's full
# glob — an ad-hoc directory has no tiers.
# Prints the runner's own "N passed, M failed" summary line. RT_NODE_TAP=<file> keeps the full,
# unfiltered TAP there; RT_NODE_VALIDATE=1 prints the tier's file selection and exits.
TD=${RT_TD:-${0:A:h}}
export SPEC_ROUTING=${SPEC_ROUTING:-off}   # routing tests must never reach TypeSafe (model-routing plan step 2)
HD=${0:A:h}; [[ -f $HD/helpers/todo-body-marker.mjs ]] || HD=$TD   # the helpers: beside this script, or (run by run-all.sh as a private copy, where $0 is the copy) in the test directory RT_TD names
# run-all's shard wrapper (rt-shard.zsh) exports RT_ROOT, its private temp root, to this script; the test files must not inherit it (P-6.7)
unset RT_ROOT
tier=default
for a in "$@"; do
  case $a in
    --default|--regression|--heavy|--property|--all) tier=${a#--} ;;
    *) print -r -- "node-tests: unknown argument: $a
usage: zsh node-tests.sh [--default|--regression|--heavy|--property|--all]   (no flag = default)
  --default      the essential list in default-node.txt
  --regression   everything outside default, property and heavy (new files land here)
  --heavy        the slow per-fault files in heavy-node.txt
  --property     the property-based and slow files
  --all          the full glob — only when explicitly required" >&2
       exit 2 ;;
  esac
done

# the property tier's files: one zsh glob per line; a pattern that matches nothing is a rename and fails the run
typeset -a NODE_PROPERTY=( 'zero-test-property.test.mjs' 'counterexample-replay.test.mjs' 'shrink-predicate.test.mjs' 'clean-controls.test.mjs' 'ordinary-cache.test.mjs' 'ordinary-executed-tests.test.mjs' 'test-mutants-sets.test.mjs' 'impl-seq-*.test.mjs' 'pbt-*.test.mjs' 'mutants-*.test.mjs' )

typeset -a files
if [[ ! -f $TD/default-node.txt ]]; then
  files=($TD/*.test.mjs(N))   # a synthetic fixture dir: its full glob, no tiers
  (( ${#files} )) || { print -r -- "node-tests: no test files in $TD" >&2; exit 2 }
  tier=fixture
else
  node_default=()
  while IFS= read -r line; do
    line="${line##[[:space:]]#}"; line="${line%%[[:space:]]#}"
    [[ -z $line || $line == \#* ]] && continue
    [[ -f $TD/$line ]] || { print -r -- "node-tests: default-node.txt names a missing file: $line" >&2; exit 2 }
    node_default+=($line)
  done < $TD/default-node.txt
  (( ${#node_default} )) || { print -r -- "node-tests: default-node.txt selected no files" >&2; exit 2 }

  node_prop=()
  for p in $NODE_PROPERTY; do
    m=($TD/${~p}(N))
    (( ${#m} )) || { print -r -- "node-tests: the property pattern matches nothing: $p" >&2; exit 2 }
    node_prop+=(${m:t})
  done
  typeset -U node_prop

  typeset -A in_prop in_def in_heavy
  for f in $node_prop; do in_prop[$f]=1; done
  for f in $node_default; do in_def[$f]=1; done

  # the heavy tier's files: heavy-node.txt beside the test dir (optional); each must exist and belong to no other tier
  node_heavy=()
  if [[ -f $TD/heavy-node.txt ]]; then
    while IFS= read -r line; do
      line="${line##[[:space:]]#}"; line="${line%%[[:space:]]#}"
      [[ -z $line || $line == \#* ]] && continue
      [[ -f $TD/$line ]] || { print -r -- "node-tests: heavy-node.txt names a missing file: $line" >&2; exit 2 }
      [[ -n ${in_def[$line]:-} || -n ${in_prop[$line]:-} ]] && { print -r -- "node-tests: heavy-node.txt names a file of another tier: $line" >&2; exit 2 }
      node_heavy+=($line)
    done < $TD/heavy-node.txt
  fi
  typeset -U node_heavy
  for f in $node_heavy; do in_heavy[$f]=1; done

  node_all=($TD/*.test.mjs(:t))   # the full glob: what --all runs
  node_regression=()
  for f in $node_all; do
    [[ -n ${in_prop[$f]:-} || -n ${in_def[$f]:-} || -n ${in_heavy[$f]:-} ]] || node_regression+=($f)
  done

  case $tier in
    default)    for f in $node_default; do files+=($TD/$f); done ;;
    regression) for f in $node_regression; do files+=($TD/$f); done ;;
    heavy)      for f in $node_heavy; do files+=($TD/$f); done ;;
    property)   for f in $node_prop; do files+=($TD/$f); done ;;
    all)        for f in $node_all; do files+=($TD/$f); done ;;
  esac
fi

print -r -- "node-tests: tier $tier, ${#files} files"
if [[ -n ${RT_NODE_VALIDATE:-} ]]; then
  names=(${files:t})
  print -r -- "${(j:, :)names}"
  exit 0
fi
[[ $tier == all ]] && print -r -- "node-tests: --all runs the FULL node suite — run it only when explicitly required"

out=$(node --import "$HD/helpers/todo-body-marker.mjs" --test --test-reporter=tap $files 2>&1); rc=$?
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
