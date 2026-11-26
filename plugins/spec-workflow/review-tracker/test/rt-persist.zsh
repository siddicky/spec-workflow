# Shared by the slow review-run tests: `rt <tool> <json args>` against ONE long-lived server process instead of a new
# node process per call (node + module load is ~1 s per call on a loaded machine; the file made ~460 calls).
# The server keeps no state between calls (every handler re-reads the tracker and the index from disk), so tests that
# edit those files between calls behave exactly as with a process per call. A call whose environment differs from the
# one the server started with (REVIEW_TRACKER_JEV_FAKE etc.) falls back to a one-shot process.
# Usage: source this after NODE and T are set, then `rt_use_server $T` (the packaged server in place, a private run index),
# `rt_start $RT_SERVER <stderr log>` and (at top level, not in a
# function: zsh runs a function-scoped EXIT trap when the function returns) `trap rt_stop EXIT`; `rt` as before.
RT_SRV=""; RT_ERR=""; RT_PID=""; RT_ENVSIG=""
# Every server these tests start goes through this wrapper, which switches old-rules creation on first (PD-1): the suites create
# builds with no `runtime` and no recipe. The path is fixed when this file is sourced, whatever TD holds then.
RT_LEGACY=${${(%):-%x}:A:h}/legacy-server.mjs
_rt_envsig() { print -r -- "${REVIEW_TRACKER_JEV_FAKE:-}|${REVIEW_TRACKER_STATE_DIR:-}|${REVIEW_TRACKER_NO_STDIO:-}|${REVIEW_TRACKER_COMPANION_ROOT:-}|${HOME:-}|${TYPESAFE_API_KEY:-}|${SPEC_RALPH_SERVER_ROOT:-}"; }
_rt_init='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'

# rt_use_server <dir>: run the packaged server where it is (it needs nothing beside it: no copy of its modules) with a
# private run index in <dir>/state, seeded with {}. Sets REVIEW_TRACKER_STATE_DIR (exported, so call this BEFORE rt_start),
# RT_INDEX (the index file a test may edit between calls) and RT_SERVER (the server to start). $SERVER, when set, names
# another server directory. Needs TD (the test directory).
rt_use_server() {
  export REVIEW_TRACKER_STATE_DIR=$1/state
  mkdir -p $REVIEW_TRACKER_STATE_DIR
  RT_INDEX=$REVIEW_TRACKER_STATE_DIR/runs-index.json
  print -r -- '{}' > $RT_INDEX
  export RT_SERVER=${SERVER:-$TD/../server}/review-tracker.mjs
}

# The pass/fail helpers the tests share. Each test keeps its own `pass=0; fail=0`. RT_GOT_W is how much of the actual
# value a failure prints; a test whose values are long sets it before its first check.
RT_GOT_W=${RT_GOT_W:-500}
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print -r -- "PASS: $1"; else fail=$((fail+1)); print -r -- "FAIL: $1"; print -r -- "  want: $2"; print -r -- "  got: ${3:0:$RT_GOT_W}"; fi }
checknot() { if [[ "$3" != *"$2"* ]]; then pass=$((pass+1)); print -r -- "PASS: $1"; else fail=$((fail+1)); print -r -- "FAIL: $1"; print -r -- "  must NOT contain: $2"; print -r -- "  got: ${3:0:$RT_GOT_W}"; fi }
checkeq() { if [[ "$3" == "$2" ]]; then pass=$((pass+1)); print -r -- "PASS: $1"; else fail=$((fail+1)); print -r -- "FAIL: $1"; print -r -- "  want exactly: $2"; print -r -- "  got: ${3:0:$RT_GOT_W}"; fi }

rt_start() {
  RT_SRV=$1; RT_ERR=$2; RT_ENVSIG=$(_rt_envsig)
  RT_DIR=$(mktemp -d /tmp/rt-persist.XXXXXX)
  mkfifo $RT_DIR/in $RT_DIR/out $RT_DIR/jin $RT_DIR/jout
  "$NODE" $RT_LEGACY $RT_SRV < $RT_DIR/in > $RT_DIR/out 2>>$RT_ERR &
  RT_PID=$!
  # one long-lived jq turns each response into the tool's text; NUL ends a reply (a fork per call is the slow part here)
  jq -j --unbuffered 'select(.id==2) | (if .error then "JSONRPC-ERROR: \(.error.message)" elif .result.isError then "TOOL-ERROR: \(.result.content[0].text)" else .result.content[0].text end), "\u0001"' < $RT_DIR/jin > $RT_DIR/jout &
  RT_JQ=$!
  exec 8>$RT_DIR/in 9<$RT_DIR/out 6>$RT_DIR/jin 7<$RT_DIR/jout
  print -r -u8 -- "$_rt_init"
  local l; read -r -t 60 -u9 l
}
rt_stop() { [[ -n $RT_PID ]] && kill $RT_PID $RT_JQ 2>/dev/null; RT_PID=""; exec 8>&- 9<&- 6>&- 7<&- 2>/dev/null; [[ -n ${RT_DIR:-} ]] && rm -rf $RT_DIR; }
_rt_fmt() { jq -r 'select(.id==2) | if .error then "JSONRPC-ERROR: \(.error.message)" elif .result.isError then "TOOL-ERROR: \(.result.content[0].text)" else .result.content[0].text end'; }
rt() {
  local tool=$1 args=$2 line req out
  if [[ $tool == create_run || $tool == create_impl_run ]]; then args=$(print -r -- "$args" | jq -c '{review_contract_version:0} + .'); fi
  req="{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"$tool\",\"arguments\":$args}}"
  if [[ "${REVIEW_TRACKER_JEV_FAKE:-}|${REVIEW_TRACKER_STATE_DIR:-}|${REVIEW_TRACKER_NO_STDIO:-}|${REVIEW_TRACKER_COMPANION_ROOT:-}|${HOME:-}|${TYPESAFE_API_KEY:-}|${SPEC_RALPH_SERVER_ROOT:-}" != $RT_ENVSIG ]]; then
    # a one-shot process: the server answers every line it was sent before it exits on end of input, so no pause is needed
    { print -r -- "$_rt_init"; print -r -- "$req" } | "$NODE" $RT_LEGACY $RT_SRV 2>>$RT_ERR | _rt_fmt
    return
  fi
  print -r -u8 -- "$req"
  while :; do
    read -r -t 120 -u9 line || { print "RT-NO-RESPONSE: $tool"; return; }
    [[ $line == *'"id":2'* ]] && break
  done
  print -r -u6 -- "$line"
  read -r -t 30 -d $'\001' -u7 out
  print -r -- "$out"
}
