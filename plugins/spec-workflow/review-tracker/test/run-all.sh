#!/bin/zsh
# Simple runner for the review-tracker node:test suites.
# Usage:
#   zsh run-all.sh                            # run all *.test.mjs files
#   zsh run-all.sh workspace.test.mjs ...     # run specific files
set -eu
TD=${0:A:h}
export SPEC_ROUTING=${SPEC_ROUTING:-off}
unset TYPESAFE_API_KEY

typeset -a files
if (( $# > 0 )); then
  for arg in "$@"; do
    if [[ -f "$arg" ]]; then files+=("$arg")
    else files+=("$TD/$arg")
    fi
  done
else
  files=("$TD"/*.test.mjs)
fi

export RT_TEST_CONCURRENCY=${RT_TEST_CONCURRENCY:-8}
exec node --test --test-concurrency="$RT_TEST_CONCURRENCY" "${files[@]}"
