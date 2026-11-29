#!/bin/zsh
# Negative controls for the property suites (mutants-run.mjs): every tuning mutant in mutants/ is applied to a private copy of
# the tracker and must end as its `expect` says: killed by the named test or by a failing sequence with the expected message
# (a kill must also replay: from its counterexample tape, or by re-running the named test alone), or survive under the named
# suite. A failure that matches no expectation, a crash, a suite that did not start, a `find` that does not match exactly once
# and a malformed file are each an error and fail the shard. The clean copy must pass every suite first. Then every history mutant
# (one per fixed defect, the reverse of its fix, each citing the fix commit) is applied the same way and none may survive: a history
# mutant that no suite kills is a failure, never a declared gap. The held-out set is not run here: it is for measuring the suites
# (test/bench), not for tuning them. The node script prints the summary line.
set -u
TD=${RT_TD:-${0:A:h}}
node "$TD/mutants-run.mjs" --set tuning || exit 1
node "$TD/mutants-run.mjs" --set history || exit 1
