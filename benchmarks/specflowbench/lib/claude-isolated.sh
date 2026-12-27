#!/bin/bash
# Runs the real claude CLI for one episode in its own mount and PID namespace. CLAUDE_BIN points here for every arm, so the
# plain CLI, the tracker's executor companion and every reviewer get the same isolation, tools and settings.
#   SFB_EPISODE  the episode's directory: the only benchmark path that stays visible
#   SFB_HIDE     colon-separated directories replaced by empty ones
#   SFB_CALLS    directory outside the episode that receives one raw result per model call
set -euo pipefail
: "${SFB_EPISODE:?}" "${SFB_HIDE:?}" "${SFB_CALLS:?}" "${SFB_CLAUDE:?}"
mkdir -p "$SFB_CALLS"
# The launcher starts read-only reviewers in plan mode, where a headless session waits for an approval nobody can give. The product's
# default lane mode skips permission prompts and keeps the edit tools denied; the same is done here.
args=("$@")
for i in "${!args[@]}"; do if [ "${args[$i]}" = "--permission-mode" ] && [ "${args[$((i+1))]:-}" = "plan" ]; then args[$((i+1))]=bypassPermissions; fi; done
set -- "${args[@]}"
call="$SFB_CALLS/$(date +%s%N)-$$"
printf '%s\0' "$@" > "$call.args"
date +%s.%N > "$call.start"
cwd="$PWD"
set +e
unshare -m -p -f --kill-child --mount-proc bash -c '
  set -e
  mount --make-rprivate /
  keep=$(mktemp -d /tmp/sfb-keep-XXXXXX); mount --bind "$SFB_EPISODE" "$keep"
  IFS=: read -ra hide <<< "$SFB_HIDE"
  for h in "${hide[@]}"; do [ -d "$h" ] && mount -t tmpfs none "$h"; done
  mkdir -p "$SFB_EPISODE"; mount --move "$keep" "$SFB_EPISODE"; rmdir "$keep" 2>/dev/null || true
  cd "$1"; shift
  bin="$SFB_CLAUDE"
  for v in $(compgen -e); do case "$v" in
    SFB_*|GH_*|GITHUB_*|AWS_*|CLOUDSDK_*|GCP_*|GOOGLE_*|DOCUMENTS_MCP_*|GIT_ASKPASS|REVIEW_TRACKER_*|CLAUDE_CODE_USER_EMAIL) unset "$v";; esac; done
  exec "$bin" "$@"
' sfb "$cwd" "$@" --setting-sources "" --strict-mcp-config --tools "Bash,Read,Edit,Write,Glob,Grep" --no-session-persistence ${SFB_CALL_USD:+--max-budget-usd "$SFB_CALL_USD"} > "$call.out" 2> "$call.err"
code=$?
date +%s.%N > "$call.end"; echo "$code" > "$call.exit"
cat "$call.out"; cat "$call.err" >&2
exit "$code"
