#!/bin/zsh
set -eu
TD=${RT_TD:-${0:A:h}}
node "$TD/workflow-preflight.mjs"
