#!/bin/zsh
# Live test, kept OUT of run-all (like tlc-live.sh): deploys a throwaway two-commit git repo through the deployment store
# (server/orbstack.mjs) on real Docker and runs three revision-bound scenarios (compiler, git, evidence); see
# verification-live.mjs for what it prints. Exits 2 with `LIVE blocked: docker unavailable` when `docker info` fails,
# 1 when any scenario fails, 0 only when all three passed.
#   zsh test/verification-live.sh > "${TMPDIR:-/tmp}/live.txt"
#   node test/verification-live.mjs --verify "${TMPDIR:-/tmp}/live.txt" <integration head>
set -u
if ! docker info >/dev/null 2>&1; then
  print -r -- "LIVE blocked: docker unavailable"
  exit 2
fi
exec node ${0:A:h}/verification-live.mjs
