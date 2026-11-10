#!/bin/zsh
# v1.2.1 contract test: close_run as cleanup path for vanished-state runs.
# Usage: rt-v121-test.sh <expected-server-version>
# Isolated: copies the server to $T and runs it there (INDEX_PATH follows the file).
# Lives OUTSIDE $T — the script wipes $T on startup.
set -u
TD=${0:A:h}   # this test dir; the server under test is ../server
export REVIEW_TRACKER_COMPANION_ROOT=${REVIEW_TRACKER_COMPANION_ROOT:-$TD/../companions}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
SRC=$TD/../server/review-tracker.mjs
T=/tmp/rt-v121
WANTVER=${1:?usage: rt-v121-test.sh <expected-version>}

rm -rf $T && mkdir -p $T/real
cp "$SRC" $T/server.mjs
cp "$(dirname $SRC)/jev.mjs" $T/jev.mjs && cp "$(dirname $SRC)/impl.mjs" $T/impl.mjs && cp "$(dirname $SRC)/prompts.mjs" "$(dirname $SRC)/jev-integrity.mjs" "$(dirname $SRC)/router.mjs" "$(dirname $SRC)/glm.mjs" $T/   # sibling modules (jev v1.4+, impl v1.7)
ln -s "$(dirname $SRC)/node_modules" $T/node_modules

# Seed index: r-gone (open, vanished), r-gone-closed (closed, vanished), r-denied (open, unreadable).
mkdir -p $T/vanished/review-run
printf 'not json' > $T/denied.json && chmod 000 $T/denied.json
cat > $T/runs-index.json <<'EOF'
{
  "r-gone": {
    "name": "tmp smoke", "mode": "adversary",
    "base_dir": "/tmp/rt-v121/vanished",
    "state_path": "/tmp/rt-v121/vanished/review-run/tracker.json",
    "created_at": "2026-10-14T21:00:00.000Z", "status": "open"
  },
  "r-gone-closed": {
    "name": "tmp smoke", "mode": "adversary",
    "base_dir": "/tmp/rt-v121/vanished",
    "state_path": "/tmp/rt-v121/vanished/review-run/tracker.json",
    "created_at": "2026-10-14T21:00:00.000Z", "status": "closed"
  },
  "r-denied": {
    "name": "tmp smoke", "mode": "adversary",
    "base_dir": "/tmp/rt-v121",
    "state_path": "/tmp/rt-v121/denied.json",
    "created_at": "2026-10-14T21:00:00.000Z", "status": "open"
  }
}
EOF

rt() { # rt <tool> <json-args> -> tool result text (TOOL-ERROR:/JSONRPC-ERROR: prefixed on failure)
  local tool=$1 args=$2
  ( printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'
    sleep 0.15
    printf '%s\n' "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"$tool\",\"arguments\":$args}}"
    sleep 0.25 ) | "$NODE" $T/server.mjs \
    | jq -r 'select(.id==2) | if .error then "JSONRPC-ERROR: \(.error.message)" elif .result.isError then "TOOL-ERROR: \(.result.content[0].text)" else .result.content[0].text end'
}

pass=0; fail=0
check() { # check <desc> <want-substring> <got>
  if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"
  else fail=$((fail+1)); print "FAIL: $1\n  want substring: $2\n  got: $3"; fi
}
checknot() { # checknot <desc> <unwanted-substring> <got>
  if [[ "$3" != *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"
  else fail=$((fail+1)); print "FAIL: $1\n  must NOT contain: $2\n  got: ${3:0:400}"; fi
}

VER=$(( printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'; sleep 0.15 ) \
  | "$NODE" $T/server.mjs | jq -r 'select(.id==1).result.serverInfo.version')
check "handshake version" "$WANTVER" "$VER"

check "unknown run_id still errors" 'unknown run_id "r-unknown"' "$(rt close_run '{"run_id":"r-unknown","reason":"test"}')"

GONE_OUT=$(rt close_run '{"run_id":"r-gone","reason":"test"}')
check "vanished-state run closes (status)" '"status": "closed"' "$GONE_OUT"
check "vanished-state run closes (missing flag)" '"state_file_missing": true' "$GONE_OUT"
IDXSTATUS=$(jq -r '.["r-gone"].status' $T/runs-index.json)
check "index entry flipped to closed" "closed" "$IDXSTATUS"
check "re-close of vanished+closed refused" 'run r-gone is closed' "$(rt close_run '{"run_id":"r-gone","reason":"test"}')"
check "closed+vanished refused up front" 'run r-gone-closed is closed' "$(rt close_run '{"run_id":"r-gone-closed","reason":"test"}')"
check "non-ENOENT read failure still hard error" 'state file unreadable for r-denied' "$(rt close_run '{"run_id":"r-denied","reason":"test"}')"

RID=$(rt create_run '{"name":"regression","lanes":["claude","codex"],"base_dir":"/tmp/rt-v121/real"}' | jq -r '.run_id')
check "normal path: create_run succeeded" "r-" "$RID"
check "normal path: close still works" '"status": "closed"' "$(rt close_run "{\"run_id\":\"$RID\",\"reason\":\"done\"}")"
TRK=$(jq -r '.status' $T/real/review-run/tracker.json)
check "normal path: tracker.json closed" "closed" "$TRK"
EVT=$(jq -r '.events[-1].what' $T/real/review-run/tracker.json)
check "normal path: close event recorded" "run closed" "$EVT"
check "close reason kept on the run" "done" "$(jq -r '.close_reason' $T/real/review-run/tracker.json)"
check "gate state at close kept" '"gate":"HELD"' "$(jq -c '.gate_at_close' $T/real/review-run/tracker.json)"

print "== close needs a reason; empty and smoke runs are hidden from list_runs =="
RID2=$(rt create_run '{"name":"needs-reason","lanes":["claude"],"base_dir":"/tmp/rt-v121/r2"}' | jq -r '.run_id')
check "close_run without reason refused" 'reason must be a non-empty string' "$(rt close_run "{\"run_id\":\"$RID2\"}")"
check "never-assigned run closes as empty" '"empty": true' "$(rt close_run "{\"run_id\":\"$RID2\",\"reason\":\"smoke check\"}")"
RID3=$(rt create_run '{"name":"tagged","lanes":["claude"],"base_dir":"/tmp/rt-v121/r3","tags":["smoke"]}' | jq -r '.run_id')
LIST=$(rt list_runs '{}')
checknot "empty run hidden by default" "$RID2" "$LIST"
checknot "smoke-tagged run hidden by default" "$RID3" "$LIST"
check "list_runs reports how many are hidden" 'include_hidden=true lists them' "$LIST"
checknot "a closed run that assigned nothing is hidden too" "$RID" "$LIST"
check "an open run is listed" "$RID3" "$(rt list_runs '{"include_hidden":true}')"
check "include_hidden shows them" "$RID3" "$(rt list_runs '{"include_hidden":true}')"
check "a Claude Code scratchpad base_dir is refused" 'session scratchpad' "$(rt create_run '{"name":"s","lanes":["claude"],"base_dir":"/tmp/rt-v121/claude-501/-Users-x-proj/0a1b2c3d/scratchpad/run"}')"
check "…unless ephemeral" 'r-' "$(rt create_run '{"name":"s","lanes":["claude"],"base_dir":"/tmp/rt-v121/claude-501/-Users-x-proj/0a1b2c3d/scratchpad/run","ephemeral":true}' | jq -r .run_id)"

print "\n$pass passed, $fail failed"
chmod 644 $T/denied.json 2>/dev/null
[[ $fail -eq 0 ]]
