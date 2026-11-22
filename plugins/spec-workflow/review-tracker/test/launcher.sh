#!/bin/zsh
# bin/review-tracker.sh: node discovery, version guard, persistent state dir (XDG default, no legacy carry-over),
# and the real .mcp.json spawn contract (initialize, tool discovery, no stderr).
set -u
unset XDG_STATE_HOME REVIEW_TRACKER_STATE_DIR
TD=${RT_TD:-${0:A:h}}
SRV=$TD/..                  # review-tracker/ inside the plugin
PLUGIN=$TD/../..            # plugin root: holds .mcp.json
LAUNCH=$SRV/bin/review-tracker.sh
T=/tmp/rt-launch; rm -rf $T && mkdir -p $T/home
pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:300}"; fi }
list() { ( printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'; sleep 0.3
  printf '%s\n' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'; sleep 0.4 ) | HOME=$T/home CLAUDE_PLUGIN_ROOT=$PLUGIN sh -c "$1" 2>$T/stderr.log | jq -c 'if .id==1 then .result.serverInfo.version else (.result.tools|length) end' | tr '\n' ' '; }
# the exact command/args the manifest declares
CMD=$(jq -r '.mcpServers["review-tracker"] | .command + " " + (.args|join(" "))' $PLUGIN/.mcp.json | sed 's#${CLAUDE_PLUGIN_ROOT}#'"$PLUGIN"'#')
check ".mcp.json uses the plugin-root token" 'CLAUDE_PLUGIN_ROOT' "$(jq -c . $PLUGIN/.mcp.json)"
OUT=$(list "$CMD")
WANT=$(sed -n 's/^const SERVER_VERSION = "\(.*\)";/\1/p' $SRV/server/review-tracker.mjs)
check "spawn via the manifest command: version" "\"$WANT\"" "$OUT"
check "OrbStack tools registered" " 53" "$OUT"
ORBCMD=$(jq -r '.mcpServers.orbstack | .command + " " + (.args|join(" "))' $PLUGIN/.mcp.json | sed 's#${CLAUDE_PLUGIN_ROOT}#'"$PLUGIN"'#')
check "bundled OrbStack server exposes its four deployment tools" "\"$WANT\" 4" "$(list "$ORBCMD")"
check "state dir defaults to \$HOME/.local/state/review-tracker" "yes" "$([[ -d $T/home/.local/state/review-tracker ]] && echo yes || echo no)"
check "no ~/.zcode state created" "no" "$([[ -e $T/home/.zcode ]] && echo yes || echo no)"
print -r -- '{"mine":{}}' > $T/home/.local/state/review-tracker/runs-index.json
list "$CMD" >/dev/null
check "existing index never overwritten" "mine" "$(cat $T/home/.local/state/review-tracker/runs-index.json)"
XD=$T/xdg; mkdir -p $XD
XDG_STATE_HOME=$XD list "$CMD" >/dev/null
check "XDG_STATE_HOME relocates the state dir" "yes" "$([[ -d $XD/review-tracker ]] && echo yes || echo no)"
check "no stderr from a clean start" "0" "$(grep -vc '^$' $T/stderr.log || echo 0)"
# node discovery / guards
printf '#!/bin/sh\nexit 1\n' > $T/oldnode; chmod +x $T/oldnode
ERR=$(HOME=$T/home REVIEW_TRACKER_NODE=$T/oldnode sh $LAUNCH 2>&1 </dev/null); RC=$?
check "too-old node is refused with a clear message" "need Node >= 22" "$ERR"
check "…exit code 127" "127" "$RC"
ERR=$(HOME=$T/home REVIEW_TRACKER_NODE=$T/does-not-exist sh $LAUNCH 2>&1 </dev/null); RC=$?
check "explicit missing node is reported" "Node >= 22 not found" "$ERR"
check "explicit REVIEW_TRACKER_STATE_DIR wins" "yes" "$(HOME=$T/home REVIEW_TRACKER_STATE_DIR=$T/custom sh -c "( printf '%s\n' '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2024-11-05\",\"capabilities\":{},\"clientInfo\":{\"name\":\"t\",\"version\":\"0\"}}}'; sleep 0.4 ) | sh $LAUNCH >/dev/null 2>&1; [ -d $T/custom ] && echo yes || echo no")"
print "\n$pass passed, $fail failed"; [[ $fail -eq 0 ]]
