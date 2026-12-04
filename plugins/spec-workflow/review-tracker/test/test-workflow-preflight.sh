#!/bin/zsh
set -eu
TD=${RT_TD:-${0:A:h}}
export SPEC_ROUTING=${SPEC_ROUTING:-off}   # routing tests must never reach TypeSafe (model-routing plan step 2)
node "$TD/workflow-preflight.mjs"
