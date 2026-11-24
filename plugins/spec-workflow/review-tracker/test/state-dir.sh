#!/bin/zsh
# v1.6.1: REVIEW_TRACKER_STATE_DIR isolates the run index; unset keeps the legacy "beside the server" default.
set -u
TD=${RT_TD:-${0:A:h}}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
SERVER=$TD/../server
T=/tmp/rt-state; rm -rf $T && mkdir -p $T/srv $T/state $T/p1 $T/p2
cp $SERVER/review-tracker.mjs $SERVER/jev.mjs $SERVER/impl.mjs $SERVER/prompts.mjs $SERVER/jev-integrity.mjs $SERVER/test-paths.mjs $SERVER/gate-model.mjs $SERVER/workspace.mjs $SERVER/ports.mjs $SERVER/experiment.mjs $SERVER/ready-time.mjs $SERVER/orchestration.mjs $SERVER/orbstack.mjs $SERVER/rex.mjs $SERVER/schema.mjs $T/srv/ && ln -s $SERVER/node_modules $T/srv/node_modules && echo '{}' > $T/srv/runs-index.json
pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:300}"; fi }
call() { # call <tool> <json> [ENV=val ...]
  local tool=$1 args=$2; shift 2
  ( printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'
    printf '%s\n' "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"$tool\",\"arguments\":$args}}" ) \
    | env "$@" "$NODE" $T/srv/review-tracker.mjs 2>>$T/stderr.log | jq -r 'select(.id==2)|.result.content[0].text'
}
RID=$(call create_run '{"name":"s","lanes":["claude"],"base_dir":"/tmp/rt-state/p1"}' REVIEW_TRACKER_STATE_DIR=$T/state | jq -r .run_id)
check "run created with a state dir" "r-" "$RID"
check "index written to the state dir" "$RID" "$(cat $T/state/runs-index.json 2>/dev/null)"
check "legacy index beside the server untouched" "{}" "$(tr -d ' \n' < $T/srv/runs-index.json)"
check "list_runs reads the state-dir index" "$RID" "$(call list_runs '{}' REVIEW_TRACKER_STATE_DIR=$T/state)"
RID2=$(call create_run '{"name":"legacy","lanes":["claude"],"base_dir":"/tmp/rt-state/p2"}' | jq -r .run_id)
check "without the env var the index stays beside the server" "$RID2" "$(cat $T/srv/runs-index.json)"
check "the two indexes are independent" "0" "$(grep -c "$RID2" $T/state/runs-index.json)"
check "a missing state dir is created" "r-" "$(call create_run '{"name":"s3","lanes":["claude"],"base_dir":"/tmp/rt-state/p3"}' REVIEW_TRACKER_STATE_DIR=$T/new/deep/state | jq -r .run_id)"
check "…and holds its index" "runs-index.json" "$(ls $T/new/deep/state)"
check "no stderr" "0" "$(grep -vc '^$' $T/stderr.log 2>/dev/null || echo 0)"
print "\n$pass passed, $fail failed"; [[ $fail -eq 0 ]]
