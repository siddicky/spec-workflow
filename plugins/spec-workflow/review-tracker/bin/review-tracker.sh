#!/bin/sh
# Launch the review-tracker MCP server (stdio). Finds Node >= 22, keeps the run index in a
# persistent state dir (the plugin install dir is replaced on update), then execs the server.
#   REVIEW_TRACKER_NODE       explicit node binary
#   REVIEW_TRACKER_STATE_DIR  index/lock dir (default ${XDG_STATE_HOME:-~/.local/state}/review-tracker)
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)

find_node() {
  if [ -n "${REVIEW_TRACKER_NODE:-}" ]; then
    [ -x "$REVIEW_TRACKER_NODE" ] && printf '%s\n' "$REVIEW_TRACKER_NODE"
    return
  fi
  if command -v node >/dev/null 2>&1; then command -v node; return; fi
  best=""
  for c in "$HOME"/.nvm/versions/node/*/bin/node /opt/homebrew/bin/node /usr/local/bin/node; do
    [ -x "$c" ] && best=$c
  done
  [ -n "$best" ] && printf '%s\n' "$best"
}

NODE=$(find_node)
if [ -z "$NODE" ]; then
  echo "review-tracker: Node >= 22 not found; install it or set REVIEW_TRACKER_NODE" >&2
  exit 127
fi
if ! "$NODE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null; then
  echo "review-tracker: $NODE is too old (need Node >= 22)" >&2
  exit 127
fi

STATE=${REVIEW_TRACKER_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/review-tracker}
mkdir -p "$STATE" || { echo "review-tracker: cannot create state dir $STATE" >&2; exit 1; }
export REVIEW_TRACKER_STATE_DIR="$STATE"
exec "$NODE" "$ROOT/server/review-tracker.mjs" "$@"
