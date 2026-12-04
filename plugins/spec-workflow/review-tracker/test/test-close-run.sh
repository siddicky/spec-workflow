#!/bin/zsh
# v1.2.1 contract test: close_run as cleanup path for vanished-state runs.
# Usage: zsh test-close-run.sh
# Runs the packaged server in place with a private run index under $T (rt_use_server). Lives OUTSIDE $T: the script wipes $T.
set -u
TD=${RT_TD:-${0:A:h}}   # this test dir; the server under test is ../server
export SPEC_ROUTING=${SPEC_ROUTING:-off}   # routing tests must never reach TypeSafe (model-routing plan step 2)
export REVIEW_TRACKER_COMPANION_ROOT=${REVIEW_TRACKER_COMPANION_ROOT:-$TD/../companions}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
T=/tmp/rt-v121

rm -rf $T && mkdir -p $T/real
RT_GOT_W=2000
source $TD/rt-persist.zsh
rt_use_server $T

# Seed index: r-gone (open, vanished), r-gone-closed (closed, vanished), r-denied (open, unreadable).
mkdir -p $T/vanished/review-run
printf 'not json' > $T/denied.json && chmod 000 $T/denied.json
cat > $RT_INDEX <<'EOF'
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

rt_start $RT_SERVER $T/stderr.log
trap rt_stop EXIT
pass=0; fail=0

GONE_OUT=$(rt close_run '{"run_id":"r-gone","reason":"test"}')
check "vanished-state run closes (status)" '"status": "closed"' "$GONE_OUT"
check "vanished-state run closes (missing flag)" '"state_file_missing": true' "$GONE_OUT"
check "closed+vanished refused up front" 'run r-gone-closed is closed' "$(rt close_run '{"run_id":"r-gone-closed","reason":"test"}')"
check "non-ENOENT read failure still hard error" 'state file unreadable for r-denied' "$(rt close_run '{"run_id":"r-denied","reason":"test"}')"

RID=$(rt create_run '{"name":"regression","lanes":["claude","codex"],"base_dir":"/tmp/rt-v121/real"}' | jq -r '.run_id')
check "normal path: close still works" '"status": "closed"' "$(rt close_run "{\"run_id\":\"$RID\",\"reason\":\"done\"}")"
check "close reason kept on the run" "done" "$(jq -r '.close_reason' $T/real/review-run/tracker.json)"
check "gate state at close kept" '"gate":"HELD"' "$(jq -c '.gate_at_close' $T/real/review-run/tracker.json)"

print "== close needs a reason; empty and smoke runs are hidden from list_runs =="
RID2=$(rt create_run '{"name":"needs-reason","lanes":["claude"],"base_dir":"/tmp/rt-v121/r2"}' | jq -r '.run_id')
check "close_run without reason refused" 'reason: required' "$(rt close_run "{\"run_id\":\"$RID2\"}")"
check "never-assigned run closes as empty" '"empty": true' "$(rt close_run "{\"run_id\":\"$RID2\",\"reason\":\"smoke check\"}")"
RID3=$(rt create_run '{"name":"tagged","lanes":["claude"],"base_dir":"/tmp/rt-v121/r3","tags":["smoke"]}' | jq -r '.run_id')
LIST=$(rt list_runs '{}')
checknot "empty run hidden by default" "$RID2" "$LIST"
checknot "smoke-tagged run hidden by default" "$RID3" "$LIST"
check "list_runs reports how many are hidden" 'include_hidden=true lists them' "$LIST"
check "an open run is listed" "$RID3" "$(rt list_runs '{"include_hidden":true}')"
check "a Claude Code scratchpad base_dir is refused" 'session scratchpad' "$(rt create_run '{"name":"s","lanes":["claude"],"base_dir":"/tmp/rt-v121/claude-501/-Users-x-proj/0a1b2c3d/scratchpad/run"}')"
check "…unless ephemeral" 'r-' "$(rt create_run '{"name":"s","lanes":["claude"],"base_dir":"/tmp/rt-v121/claude-501/-Users-x-proj/0a1b2c3d/scratchpad/run","ephemeral":true}' | jq -r .run_id)"

print "\n$pass passed, $fail failed"
chmod 644 $T/denied.json 2>/dev/null
[[ $fail -eq 0 ]]
