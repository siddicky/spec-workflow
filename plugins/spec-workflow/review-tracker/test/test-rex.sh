#!/bin/zsh
# v1.19.0 contract test: lanes as live CLI sessions in Rex blocks (companions/_shared/rex-lane.mjs, server/rex.mjs).
# Usage: zsh test-rex.sh
# Offline: a fake rex (fixtures/rex/rex) "runs" blocks in the background, fake claude/codex (fixtures/rex/fake-cli.mjs)
# answer through the same turn-end hooks the real TUIs use. Checks that a lane in Rex prints the same answer, banner and
# exit code as the headless run, shares one tab per run, falls back to headless whenever Rex is unusable, and that the
# tracker writes lane metadata only inside a live Rex (byte-identical commands outside it).
set -u
TD=${RT_TD:-${0:A:h}}
export REVIEW_TRACKER_COMPANION_ROOT=${REVIEW_TRACKER_COMPANION_ROOT:-$TD/../companions}
NODE=${NODE:-$(command -v node)}
T=/tmp/rt-rex
FX=$TD/fixtures/rex
CC=$TD/../companions/claude/2.1.0/scripts/claude-companion.mjs
CX=$TD/../companions/codex/2.1.0/scripts/codex-companion.mjs
rm -rf $T && mkdir -p $T/wt $T/state $T/rex
git -C $T/wt init -q
export CLAUDE_BIN=$FX/claude CODEX_BIN=$FX/codex REX_BIN=$FX/rex FAKE_REX_DIR=$T/rex FAKE_CLI_LOG=$T/cli.log
export CLAUDE_PLUGIN_STATE_DIR=$T/state/claude CODEX_PLUGIN_STATE_DIR=$T/state/codex CODEX_HOME=$T/codex-home
export REX_SESSION=session:live REVIEW_TRACKER_REX=1
unset SPEC_RALPH_CHILD_PIDFILE
source $TD/rt-persist.zsh
pass=0; fail=0
cleanup() { for p in $T/rex/blocks/*.pid(N); do kill -KILL -- -$(cat $p) 2>/dev/null; done; rt_stop 2>/dev/null; }
trap cleanup EXIT

# mkmeta <meta file> <lane key> <output file> [tab dir]
mkmeta() { jq -nc --arg k $2 --arg s $3.rex.json --arg t ${4:-$T/tabs/review-x} '{label:("lane " + $k), tab:"review x", tab_dir:$t, lane_key:$k, sidecar:$s}' > $1; }
keys() { [[ -f $T/rex/keys.log ]] && wc -l < $T/rex/keys.log | tr -d ' ' || print 0; }
calls() { grep -c "^$1 " $T/rex/calls.log 2>/dev/null || print 0; }

print "== 1. a claude lane in Rex answers exactly as the headless run"
cd $T/wt
OUT_H=$(REVIEW_TRACKER_REX=0 node $CC task --read-only "review it" 2>$T/h.err); RC_H=$?
mkmeta $T/m1.json lane-a $T/a.md
OUT_R=$(SPEC_LANE_META=$T/m1.json node $CC task --read-only "review it" 2>$T/r.err); RC_R=$?
checkeq "headless control answers" 0 "$RC_H"
checkeq "same answer on stdout" "$OUT_H" "$OUT_R"
checkeq "same exit code" "$RC_H" "$RC_R"
checkeq "same first banner line" "$(head -1 $T/h.err)" "$(head -1 $T/r.err)"
check "stderr names the block" 'rex: live session in block block:fake-' "$(cat $T/r.err)"
check "the sidecar records the block" 'block:fake-' "$(jq -r .block_id $T/a.md.rex.json)"
check "…and the claude session id" '-' "$(jq -r .cli_session_id $T/a.md.rex.json)"
checkeq "…outcome answered" answered "$(jq -r .outcome $T/a.md.rex.json)"
checkeq "the CLI ran interactively (no -p) with lane metadata" 'false true' "$(tail -1 $T/cli.log | jq -r '[(.args | index("-p") != null), .rex] | join(" ")')"
checkeq "a live lane skips permission prompts (no plan mode), edit tools and the prompts still denied" 'true false Edit,Write,NotebookEdit,ExitPlanMode,AskUserQuestion' "$(tail -1 $T/cli.log | jq -r '.args as $a | [($a | index("--dangerously-skip-permissions") != null), ($a | index("--permission-mode") != null), $a[($a | index("--disallowed-tools")) + 1]] | map(tostring) | join(" ")')"
mkmeta $T/m1b.json lane-flags $T/a-flags.md $T/tabs/flags
CLAUDE_CODE_CHILD_SESSION=1 SPEC_LANE_CLAUDE_FLAGS= SPEC_LANE_META=$T/m1b.json node $CC task --read-only "review it" >/dev/null 2>&1
checkeq "SPEC_LANE_CLAUDE_FLAGS='' keeps plan mode on a read-only lane" 'false plan' "$(tail -1 $T/cli.log | jq -r '.args as $a | [($a | index("--dangerously-skip-permissions") != null), $a[($a | index("--permission-mode")) + 1]] | map(tostring) | join(" ")')"
checkeq "the parent session's CLAUDE_CODE_CHILD_SESSION does not reach the lane session" null "$(tail -1 $T/cli.log | jq -r .child)"
checkeq "the session stays open after the answer" alive "$(kill -0 $(cut -d' ' -f1 $T/a.md.rex.d/child.pid) 2>/dev/null && print alive || print gone)"
checkeq "the tab was opened with rex run" 2 "$(calls run)"

print "== 2. lanes of one run share a tab; a lane's next attempt replaces its pane"
mkmeta $T/m2.json lane-b $T/b.md
mkmeta $T/m3.json lane-c $T/c.md
( SPEC_LANE_META=$T/m2.json node $CC task --read-only "review b" > $T/b.md 2>$T/b.err ) &
( SPEC_LANE_META=$T/m3.json node $CC task --read-only "review c" > $T/c.md 2>$T/c.err ) &
wait
checkeq "both concurrent lanes answered" "$OUT_H|$OUT_H" "$(cat $T/b.md)|$(cat $T/c.md)"
checkeq "no second window: the run's tab was split (one more window: the flags check's own tab)" "2 2" "$(calls run) $(calls split)"
checkeq "the tab holds three lane blocks" 3 "$(jq '.blocks | length' $T/tabs/review-x/tab.json)"
OLD=$(jq -r '.blocks[] | select(.key == "lane-a") | .block_id' $T/tabs/review-x/tab.json)
SPEC_LANE_META=$T/m1.json node $CC task --read-only "review again" > $T/a2.md 2>/dev/null
NEW=$(jq -r '.blocks[] | select(.key == "lane-a") | .block_id' $T/tabs/review-x/tab.json)
checknot "the retry got a new block" "$OLD" "$NEW"
check "…and the old pane was closed" "block close $OLD" "$(cat $T/rex/calls.log)"
checkeq "…still three blocks" 3 "$(jq '.blocks | length' $T/tabs/review-x/tab.json)"

print "== 3. headless whenever Rex is unusable"
mkmeta $T/m4.json lane-d $T/d.md $T/tabs/other
before=$(calls run)
checkeq "stale REX_SESSION" "$OUT_H" "$(REX_SESSION=session:stale SPEC_LANE_META=$T/m4.json node $CC task --read-only "review it" 2>/dev/null)"
checkeq "REVIEW_TRACKER_REX=0" "$OUT_H" "$(REVIEW_TRACKER_REX=0 SPEC_LANE_META=$T/m4.json node $CC task --read-only "review it" 2>/dev/null)"
checkeq "no rex on PATH" "$OUT_H" "$(REX_BIN=$T/nonexistent SPEC_LANE_META=$T/m4.json node $CC task --read-only "review it" 2>/dev/null)"
checkeq "no lane metadata" "$OUT_H" "$(node $CC task --read-only "review it" 2>/dev/null)"
checkeq "none of them opened a block" "$before" "$(calls run)"
checkeq "…or wrote a sidecar" no "$([[ -e $T/d.md.rex.json ]] && print yes || print no)"

print "== 4. a session that ends, hangs or loses its pane fails the lane like a dead headless run"
mkmeta $T/m5.json lane-e $T/e.md $T/tabs/fail
FAKE_MODE=exit SPEC_LANE_META=$T/m5.json node $CC task --read-only "review it" > /dev/null 2>$T/e.err; RC=$?
checknot "exit before an answer is non-zero" 0 "$RC"
check "…with the reason" 'before it answered' "$(cat $T/e.err)"
FAKE_MODE=hang SPEC_LANE_META=$T/m5.json node $CC task --read-only --timeout-sec 3 "review it" > /dev/null 2>$T/e2.err; RC=$?
checkeq "a hung session times out with 124" 124 "$RC"
check "…reported as a timeout" 'timed out after 3s' "$(cat $T/e2.err)"
checkeq "…and its CLI is stopped" gone "$(kill -0 $(cut -d' ' -f1 $T/e.md.rex.d/child.pid) 2>/dev/null && print alive || print gone)"
( FAKE_MODE=hang SPEC_LANE_META=$T/m5.json node $CC task --read-only "review it" > /dev/null 2>$T/e3.err; print $? > $T/e3.rc ) &
for i in {1..50}; do [[ -s $T/e.md.rex.json ]] && [[ $(jq -r .outcome $T/e.md.rex.json) == null ]] && break; sleep 0.2; done
$FX/rex block close "$(jq -r .block_id $T/e.md.rex.json)"
wait
checknot "a closed pane fails the lane" 0 "$(cat $T/e3.rc)"
check "…naming the closed block" 'was closed before' "$(cat $T/e3.err)"

print "== 5. a codex lane in Rex: the session-title turn is never the answer"
OUT_CH=$(REVIEW_TRACKER_REX=0 node $CX task --read-only "review it" 2>/dev/null)
mkmeta $T/m6.json lane-x $T/x.md $T/tabs/codex
OUT_CR=$(SPEC_LANE_META=$T/m6.json node $CX task --read-only "review it" 2>$T/x.err); RC=$?
checkeq "codex answers as headless" "$OUT_CH" "$OUT_CR"
checkeq "…exit 0" 0 "$RC"
checkeq "…thread id in the sidecar" t-live "$(jq -r .cli_session_id $T/x.md.rex.json)"
check "…read-only sandbox, approvals never, folder trusted for this run" 'sandbox_mode="read-only" never' "$(tail -1 $T/cli.log | jq -r '.args | [.[1], .[3]] | join(" ")')"

print "== 6. a session under a clauth profile starts its lanes with clauth start <profile>"
cd $T/wt
mkmeta $T/m7.json lane-p $T/p.md $T/tabs/clauth
OUT=$(env -u CLAUDE_BIN CLAUTH_BIN=$FX/clauth FAKE_CLAUTH_LOG=$T/clauth.log CLAUDE_CONFIG_DIR=$T/home/.clauth/profiles/iwc/runtime-7-0 SPEC_LANE_META=$T/m7.json node $CC task --read-only "review it" 2>$T/p.err); RC=$?
checkeq "an iwc session's lane answers" "0 $OUT_H" "$RC $OUT"
checkeq "…started with clauth start iwc" "start iwc" "$(cat $T/clauth.log)"
check "…and says so" 'starting the session with clauth start iwc' "$(cat $T/p.err)"
env -u CLAUDE_BIN CLAUTH_BIN=$FX/clauth FAKE_CLAUTH_LOG=$T/clauth.log CLAUDE_CONFIG_DIR=$T/home/.clauth/profiles/personal/runtime-7-0 SPEC_LANE_META=$T/m7.json node $CC task --read-only "review it" >/dev/null 2>&1
checkeq "a personal session's lane: clauth start personal" "start personal" "$(tail -1 $T/clauth.log)"
env -u CLAUDE_BIN CLAUTH_BIN=$FX/clauth FAKE_CLAUTH_LOG=$T/clauth.log CLAUDE_CONFIG_DIR=$T/home/.clauth/profiles/personal/runtime-7-0 SPEC_LANE_CLAUTH_PROFILE=iwc SPEC_LANE_META=$T/m7.json node $CC task --read-only "review it" >/dev/null 2>&1
checkeq "SPEC_LANE_CLAUTH_PROFILE picks another profile" "start iwc" "$(tail -1 $T/clauth.log)"
checkeq "an explicit CLAUDE_BIN starts claude directly" 3 "$(CLAUTH_BIN=$FX/clauth FAKE_CLAUTH_LOG=$T/clauth.log CLAUDE_CONFIG_DIR=$T/home/.clauth/profiles/iwc/runtime-7-0 SPEC_LANE_META=$T/m7.json node $CC task --read-only "review it" >/dev/null 2>&1; wc -l < $T/clauth.log | tr -d ' ')"

print "== 7. review fixes: trust prompt, flaky Rex calls, uncertain launch, codex rollout fallback"
cd $T/wt
mkmeta $T/m8.json lane-t $T/t.md $T/tabs/trust
# a dialog for another folder whose path starts with the lane's: never answered
print -- "Folder access\n$(pwd -P)-other\nTrust this folder? Codex can read files here." > $T/rex/screen
FAKE_DELAY_MS=2500 SPEC_LANE_META=$T/m8.json node $CX task --read-only "review it" >/dev/null 2>&1
checkeq "a trust dialog for a sibling folder is not answered" 0 "$(keys)"
# the lane's own dialog, still on screen after the answer: answered exactly once
print -- "Folder access\n$(pwd -P)\nTrust this folder? Codex can read files here." > $T/rex/screen
OUT=$(FAKE_DELAY_MS=3000 SPEC_LANE_META=$T/m8.json node $CX task --read-only "review it" 2>/dev/null)
checkeq "the lane's own dialog is answered once" "1 enter" "$(keys) $(tail -1 $T/rex/keys.log 2>/dev/null)"
checkeq "…and the lane still answers" "$OUT_CH" "$OUT"
rm -f $T/rex/screen
# one failed block inspect (a lost connection) is not a closed pane
touch $T/rex/flaky
OUT=$(FAKE_DELAY_MS=2000 SPEC_LANE_META=$T/m8.json node $CC task --read-only "review it" 2>$T/f.err); RC=$?
checkeq "a transient Rex failure does not fail the lane" "0 $OUT_H" "$RC $OUT"
# rex run reports failure but the block started: the lane fails, it is never also run headless
mkmeta $T/m9.json lane-u $T/u.md $T/tabs/uncertain
heads=$(grep -c '"-p"' $T/cli.log)
FAKE_DELAY_MS=60000 FAKE_REX_RUN_LIE=1 SPEC_LANE_META=$T/m9.json node $CC task --read-only "review it" >/dev/null 2>$T/u.err; RC=$?
checknot "an uncertain launch fails the lane" 0 "$RC"
check "…saying the session started" 'but the lane' "$(cat $T/u.err)"
checkeq "…and runs no headless copy" "$heads" "$(grep -c '"-p"' $T/cli.log)"
# codex: no notify for the real turn, Rex reports done -> the answer of this thread, from this turn
mkmeta $T/m10.json lane-r $T/r.md $T/tabs/rollout
print done > $T/rex/state
OUT=$(FAKE_MODE=nonotify SPEC_LANE_META=$T/m10.json node $CX task --read-only --timeout-sec 30 "review it" 2>$T/r.err); RC=$?
rm -f $T/rex/state
checkeq "codex rollout fallback: this thread's answer from this turn" "0 $OUT_CH" "$RC $OUT"

print "== 8. the tracker: lane metadata inside a live Rex only"
cd $T
rt_use_server $T/srv
rt_start $RT_SERVER $T/srv.err
RID=$(rt create_run '{"name":"rexrun","lanes":["claude"],"base_dir":"/tmp/rt-rex/run"}' | jq -r .run_id)
print "review prompt" > $T/run/p.md
A=$(rt assign_task "{\"run_id\":\"$RID\",\"lane\":\"claude\",\"prompt_file\":\"/tmp/rt-rex/run/p.md\"}")
CMD=$(print -r -- "$A" | jq -r .command)
OUTF=$(print -r -- "$A" | jq -r .output_file)
check "assign_task prefixes the lane metadata" "SPEC_LANE_META=" "$CMD"
checkeq "…and writes it beside the output" "review rexrun" "$(jq -r .tab $OUTF.lane.json)"
(cd $T/wt && zsh -c "$CMD"); RC=$?
checkeq "the command runs the lane in Rex" "0 $OUT_H" "$RC $(cat $OUTF)"
rt record_result "{\"run_id\":\"$RID\",\"lane\":\"claude\"}" > /dev/null
TRK=$T/run/review-run/tracker.json
check "record_result keeps the block on the result" 'block:fake-' "$(jq -r '.lanes.claude.results[-1].rex.block_id' $TRK)"
check "status shows it on the board" 'block:fake-' "$(rt status "{\"run_id\":\"$RID\"}")"
rt close_run "{\"run_id\":\"$RID\",\"reason\":\"test\",\"force\":true}" > /dev/null
check "close_run closes the run's tab" "window close $(jq -r .window_id $OUTF.rex.json)" "$(cat $T/rex/calls.log)"
rt_stop
export REVIEW_TRACKER_REX=0
rt_start $RT_SERVER $T/srv.err
RID2=$(rt create_run '{"name":"plain","lanes":["claude"],"base_dir":"/tmp/rt-rex/run2"}' | jq -r .run_id)
mkdir -p $T/run2 && print "review prompt" > $T/run2/p.md
A2=$(rt assign_task "{\"run_id\":\"$RID2\",\"lane\":\"claude\",\"prompt_file\":\"/tmp/rt-rex/run2/p.md\"}")
CMD2=$(print -r -- "$A2" | jq -r .command)
checkeq "outside Rex the command is today's" "node '${REVIEW_TRACKER_COMPANION_ROOT:A}/claude/2.1.0/scripts/claude-companion.mjs' task --read-only" "${CMD2%% \"*}"
checkeq "…and no lane metadata is written" no "$([[ -e $(print -r -- "$A2" | jq -r .output_file).lane.json ]] && print yes || print no)"

#### FOOTER
print ""
print "$pass passed, $fail failed"
(( fail == 0 ))
