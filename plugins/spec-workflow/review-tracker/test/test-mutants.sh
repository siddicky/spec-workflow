#!/bin/zsh
# Negative controls for the property suites (mutants-run.mjs): every tuning mutant in mutants/ is applied to a private copy of
# the tracker and must end as its `expect` says: killed by the named test or by a failing sequence with the expected message
# (a kill must also replay: from its counterexample tape, or by re-running the named test alone), or survive under the named
# suite. A failure that matches no expectation, a crash, a suite that did not start, a `find` that does not match exactly once
# and a malformed file are each an error and fail the shard. The clean copy must pass every suite first. Then every history mutant
# (one per fixed defect, the reverse of its fix, each citing the fix commit) is applied the same way and none may survive: a history
# mutant that no suite kills is a failure, never a declared gap. The held-out set is not run here: it is for measuring the suites
# (test/bench), not for tuning them. Each set is credited on its own
# summary: it must exit 0 and end with "N passed, 0 failed" with N > 0, so a set that ran no test fails the shard whatever the other
# set did. Only then is the aggregate line printed (run-all.sh credits the shard from it).
set -u
TD=${RT_TD:-${0:A:h}}
# the last non-empty line of $1 must be "N passed, 0 failed" with N > 0: prints N, or the reason on stderr and returns 1
check_set() {
  local name=$1 rc=$2 out=$3 last
  last=$(print -r -- "$out" | grep -av '^[[:space:]]*$' | tail -1)
  if (( rc != 0 )); then print -r -- "test-mutants: the $name set exited $rc" >&2; return 1; fi
  if [[ $last =~ '^([0-9]+) passed, ([0-9]+) failed$' ]]; then
    (( match[1] > 0 && match[2] == 0 )) && { print -r -- ${match[1]}; return 0; }
    print -r -- "test-mutants: the $name set summary is \"$last\": it needs at least one pass and no failure" >&2; return 1
  fi
  print -r -- "test-mutants: the $name set printed no \"N passed, M failed\" summary" >&2; return 1
}
tuning_out=$(node "$TD/mutants-run.mjs" --set tuning 2>&1); tuning_rc=$?
print -r -- "$tuning_out"
tuning_n=$(check_set tuning $tuning_rc "$tuning_out") || exit 1
history_out=$(node "$TD/mutants-run.mjs" --set history 2>&1); history_rc=$?
print -r -- "$history_out"
history_n=$(check_set history $history_rc "$history_out") || exit 1
printf '\n%d passed, 0 failed\n' $(( tuning_n + history_n ))
