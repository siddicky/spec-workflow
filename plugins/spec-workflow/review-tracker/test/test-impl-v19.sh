#!/bin/zsh
# v1.9 contract test for spec-ralph (impl.mjs): rule routing defers tasks that declare the same file and
# holds tasks whose dependencies are open, gates small or test/doc-only waves with the verify lane alone
# (full gate otherwise; a carried gate finding no longer forces a full gate, and a sat-out lane attests it
# when the verify lane reported it), and records an AC check that passes on the run's original base as
# plan-defect residue without stopping the run. Real git commits stand in for merged heads.
# Usage: zsh test-impl-v19.sh      (lives OUTSIDE $T)
set -u
TD=${RT_TD:-${0:A:h}}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
SERVER=$TD/../server
T=$(cd /tmp && pwd -P)/rt-impl19
rm -rf $T && mkdir -p $T/srv $T/state $T/plans
cp $SERVER/review-tracker.mjs $SERVER/jev.mjs $SERVER/impl.mjs $SERVER/prompts.mjs $SERVER/jev-integrity.mjs $SERVER/test-paths.mjs $SERVER/gate-model.mjs $SERVER/workspace.mjs $SERVER/ports.mjs $SERVER/experiment.mjs $SERVER/ready-time.mjs $SERVER/orchestration.mjs $SERVER/orbstack.mjs $T/srv/ && ln -s $SERVER/node_modules $T/srv/node_modules
export REVIEW_TRACKER_JEV_FAKE=1 REVIEW_TRACKER_STATE_DIR=$T/state REVIEW_TRACKER_COMPANION_ROOT=$TD/../companions SPEC_RALPH_SERVER_ROOT=$TD/..
unset SPEC_RALPH_EXECUTOR_CMD
PATHENV="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
source $TD/rt-persist.zsh
rt_start $T/srv/review-tracker.mjs $T/stderr.log
trap rt_stop EXIT
pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:700}"; fi }
checknot() { if [[ "$3" != *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  must NOT contain: $2\n  got: ${3:0:700}"; fi }

R=$T/repo
mkdir -p $R && git -C $R init -q -b main && git -C $R config user.email t@t && git -C $R config user.name t
print x > $R/README.md; git -C $R add -A; git -C $R commit -qm init
cat > $T/plans/r.plan.md <<'PLAN'
# routing plan
> Status: APPROVED by user on 2026-11-07

## Steps

1. **Write a.** Create `src/a.py`.
   Depends on: none
2. **Write b.** Create `src/b.py`.
   Depends on: none
3. **Edit a again.** Extend `src/a.py` with a helper.
   Depends on: none
4. **Write c.** Create `src/c.py`.
   Depends on: step 3

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | `test -f README.md` |
| AC-2 | 2 | `test -f src/b.py` |
| AC-3 | 3 | `test -f src/a.py` |
| AC-4 | 4 | `test -f src/c.py` |

## Verification

- `test -f README.md` exists.
PLAN
RAW=$(rt create_impl_run "$(jq -nc --arg p $T/plans/r.plan.md --arg r $R --arg pe "$PATHENV" '{plan_path:$p,repo:$r,path_env:$pe}')")
RID=$(print -r -- "$RAW" | jq -r '.run_id // empty')
check "run created" "i-" "$RID"
BASE=$(git -C $R rev-parse HEAD)

print "== routing: plan order, declared-file overlap, dependency wait =="
OUT=$(rt route_wave "{\"run_id\":\"$RID\",\"candidates\":[{\"task_id\":\"T-1\"},{\"task_id\":\"T-2\"},{\"task_id\":\"T-3\"},{\"task_id\":\"T-4\"}]}")
check "T-1 and T-2 picked; T-3 declares src/a.py like T-1: deferred" '["T-1","T-2"]' "$(print -r -- "$OUT" | jq -c .picked)"
ROUTE=$(jq -c '.waves[0].route.candidates' $R/.spec-ralph/tracker.json)
check "…with the shared file named" 'declares the same file(s) as T-1: src/a.py' "$ROUTE"
check "T-4 waits on T-3" '"task_id":"T-4","outcome":"not_ready","reason":"waits on T-3 (pending)"' "$ROUTE"

print "== plan defect: an AC check that passes on the run's base =="
L=$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"T-1\"}"); OD=$(print -r -- "$L" | jq -r .out_dir); LID=$(print -r -- "$L" | jq -r .lane_id)
jq -n --arg h $BASE '{iter:1,executor_exit:0,committed:true,base_sha:"b",head_sha:$h,checks:[{ac:"AC-1",cmd:"test -f README.md",exit:0,timed_out:false,log:"/dev/null"}],all_passed:true,setup:[],base_checks:[{ac:"AC-1",cmd:"test -f README.md",exit:0}]}' > $OD/result.json
OUT=$(rt record_lane_iteration "{\"run_id\":\"$RID\",\"lane_id\":\"$LID\"}")
checknot "the run is not stopped" 'TOOL-ERROR' "$OUT"
check "recorded as plan-defect residue" '"ac": "AC-1"' "$(rt impl_status "{\"run_id\":\"$RID\"}" | jq '.plan_defects')"
L2=$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"T-2\"}"); OD2=$(print -r -- "$L2" | jq -r .out_dir); LID2=$(print -r -- "$L2" | jq -r .lane_id)
jq -n --arg h $BASE '{iter:1,executor_exit:0,committed:true,base_sha:"b",head_sha:$h,checks:[],all_passed:true,setup:[],base_checks:[{ac:"AC-2",cmd:"test -f src/b.py",exit:1}]}' > $OD2/result.json
rt record_lane_iteration "{\"run_id\":\"$RID\",\"lane_id\":\"$LID2\"}" >/dev/null
check "a check that fails on base is not a defect" '1' "$(rt impl_status "{\"run_id\":\"$RID\"}" | jq '.plan_defects|length')"

print "== light gate: a small wave gets the verify lane alone =="
for l in $LID $LID2; do
  at=$(rt assign_lane_attest "{\"run_id\":\"$RID\",\"lane_id\":\"$l\"}"); t=$(jq -r ".lanes[]|select(.id==\"$l\")|.task_id" $R/.spec-ralph/tracker.json)
  print "ATTEST $t: FIXED — evidence" > $(print -r -- "$at" | jq -r .output_file); rt record_lane_attest "{\"run_id\":\"$RID\",\"lane_id\":\"$l\"}" >/dev/null
done
git -C $R checkout -q -b w1side; mkdir -p $R/src; print 'def a(): return 1' > $R/src/a.py; print 'def b(): return 2' > $R/src/b.py; git -C $R add -A; git -C $R commit -qm w1; H1=$(git -C $R rev-parse HEAD); git -C $R checkout -q main
M=$(rt assign_wave_merge "{\"run_id\":\"$RID\"}")
jq -n --arg h $H1 '{wave:1,base_sha:"b",head_sha:$h,merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$M" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RID\"}" >/dev/null
G=$(rt open_wave_gate "{\"run_id\":\"$RID\"}"); GATE_ID=$(print -r -- "$G" | jq -r .gate_run_id)
check "2 changed lines: light gate" '"scope": "light"' "$G"
check "…only the verify lane is handed out" '["codex"]' "$(print -r -- "$G" | jq -c '[.gate_lanes[].lane]')"
check "…the others sit out on the gate run" '"dead"' "$(rt status "{\"run_id\":\"$GATE_ID\"}" | jq -c '.lanes["claude-blind"].status')"

print "== full gate when the diff is large =="
WS=$T/ws; git -C $R checkout -q -b w2side $H1; for i in $(seq 1 200); do print "line $i" >> $R/src/big.py; done; git -C $R add -A; git -C $R commit -qm big; H2=$(git -C $R rev-parse HEAD); git -C $R checkout -q main
print '<!-- spec-workflow:skeleton v1 role=verify -->\nverify' > $T/gp.md
rt assign_task "{\"run_id\":\"$GATE_ID\",\"lane\":\"codex\",\"prompt_file\":\"$T/gp.md\",\"command\":\"true\",\"output_file\":\"$T/ship1.md\"}" >/dev/null
sleep 1.1; print 'VERDICT: SHIP' > $T/ship1.md; rt record_result "{\"run_id\":\"$GATE_ID\",\"lane\":\"codex\",\"exit_code\":0}" >/dev/null
check "wave 1 light gate opens on the verify lane's SHIP" '"gate": "OPEN"' "$(rt record_wave_gate "{\"run_id\":\"$RID\"}")"
rt route_wave "{\"run_id\":\"$RID\",\"candidates\":[{\"task_id\":\"T-3\"}]}" >/dev/null
L3=$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"T-3\"}"); OD3=$(print -r -- "$L3" | jq -r .out_dir); LID3=$(print -r -- "$L3" | jq -r .lane_id)
jq -n --arg h $H2 '{iter:1,executor_exit:0,committed:true,base_sha:"b",head_sha:$h,checks:[],all_passed:true,setup:[]}' > $OD3/result.json
rt record_lane_iteration "{\"run_id\":\"$RID\",\"lane_id\":\"$LID3\"}" >/dev/null
at=$(rt assign_lane_attest "{\"run_id\":\"$RID\",\"lane_id\":\"$LID3\"}"); print "ATTEST T-3: FIXED — evidence" > $(print -r -- "$at" | jq -r .output_file); rt record_lane_attest "{\"run_id\":\"$RID\",\"lane_id\":\"$LID3\"}" >/dev/null
M=$(rt assign_wave_merge "{\"run_id\":\"$RID\"}")
jq -n --arg h $H2 '{wave:2,base_sha:"b",head_sha:$h,merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$M" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RID\"}" >/dev/null
G=$(rt open_wave_gate "{\"run_id\":\"$RID\"}")
check "200 changed lines: full gate" '"scope": "full"' "$G"

print "== next_action on the gate run hands off to record_wave_gate (no in-cycle fix) =="
print '<!-- spec-workflow:skeleton v1 role=verify -->\nverify 2' > $T/gp2.md
rt assign_task "{\"run_id\":\"$GATE_ID\",\"lane\":\"codex\",\"prompt_file\":\"$T/gp2.md\",\"command\":\"true\",\"output_file\":\"$T/ship2.md\"}" >/dev/null
sleep 1.1; print 'VERDICT: FIX-FIRST (1 must-fix)' > $T/ship2.md; rt record_result "{\"run_id\":\"$GATE_ID\",\"lane\":\"codex\",\"exit_code\":0}" >/dev/null
rt abandon_lane "{\"run_id\":\"$GATE_ID\",\"lane\":\"claude-blind\"}" >/dev/null
rt ledger_add "{\"run_id\":\"$GATE_ID\",\"severity\":\"MAJOR\",\"description\":\"big.py leaks\",\"lane\":\"codex\",\"repro\":\"grep -c leak src/big.py\"}" >/dev/null
rt apply_consensus "{\"run_id\":\"$GATE_ID\"}" >/dev/null
OUT=$(rt next_action "{\"run_id\":\"$GATE_ID\"}")
check "handoff phase" '"phase": "handoff"' "$OUT"
check "…to record_wave_gate on the implementation run" "{\"tool\":\"record_wave_gate\",\"args\":{\"run_id\":\"$RID\"}" "$(print -r -- "$OUT" | jq -c '.now[0]')"

print "== a carried finding does not force a full gate; a sat-out lane attests the verify lane's finding =="
OUT=$(rt record_wave_gate "{\"run_id\":\"$RID\"}")
check "wave 2 gate HELD on the verify lane's adopted MAJOR" '"gate": "HELD"' "$OUT"
FT=$(print -r -- "$OUT" | jq -r '.new_tasks[0]')
check "wave 3 routes the gate-finding task" "[\"$FT\"]" "$(rt route_wave "{\"run_id\":\"$RID\",\"candidates\":[{\"task_id\":\"$FT\"}]}" | jq -c .picked)"
git -C $R checkout -q -b w3side $H1; print 'def a2(): return 3' >> $R/src/a.py; git -C $R commit -qam w3; H3=$(git -C $R rev-parse HEAD); git -C $R checkout -q main
L4=$(rt assign_lane_iteration "{\"run_id\":\"$RID\",\"task_id\":\"$FT\"}"); LID4=$(print -r -- "$L4" | jq -r .lane_id)
jq -n --arg h $H3 '{iter:1,executor_exit:0,committed:true,base_sha:"b",head_sha:$h,checks:[],all_passed:true,setup:[]}' > $(print -r -- "$L4" | jq -r .out_dir)/result.json
rt record_lane_iteration "{\"run_id\":\"$RID\",\"lane_id\":\"$LID4\"}" >/dev/null
at=$(rt assign_lane_attest "{\"run_id\":\"$RID\",\"lane_id\":\"$LID4\"}"); print "ATTEST $FT: FIXED — evidence" > $(print -r -- "$at" | jq -r .output_file)
check "the gate-finding task is done" '"task_status": "done"' "$(rt record_lane_attest "{\"run_id\":\"$RID\",\"lane_id\":\"$LID4\"}")"
M=$(rt assign_wave_merge "{\"run_id\":\"$RID\"}")
jq -n --arg h $H3 '{wave:3,base_sha:"b",head_sha:$h,merged:[],already:[],conflicts:[],errors:[],verification:[],merge_checks:[],local_checks:[],all_checks_passed:true}' > $(print -r -- "$M" | jq -r .result_path)
rt record_wave_merge "{\"run_id\":\"$RID\"}" >/dev/null
G=$(rt open_wave_gate "{\"run_id\":\"$RID\"}")
check "a done gate-finding task and a small diff: light gate" '"scope": "light"' "$G"
rt adjudicate "{\"run_id\":\"$GATE_ID\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"cycle_fixed\":3,\"force\":true,\"note\":\"landed by $FT in wave 3\"}" >/dev/null
print '<!-- spec-workflow:skeleton v1 role=verify -->\nverify 3' > $T/gp3.md
rt assign_task "{\"run_id\":\"$GATE_ID\",\"lane\":\"codex\",\"prompt_file\":\"$T/gp3.md\",\"command\":\"true\",\"output_file\":\"$T/ship3.md\"}" >/dev/null
sleep 1.1; print 'VERDICT: SHIP' > $T/ship3.md; rt record_result "{\"run_id\":\"$GATE_ID\",\"lane\":\"codex\",\"exit_code\":0}" >/dev/null
check "without the attest the gate holds" '"gate": "HELD"' "$(rt gate_status "{\"run_id\":\"$GATE_ID\"}")"
NA=$(rt next_action "{\"run_id\":\"$GATE_ID\"}" | jq -c '.now[0]')
check "next_action assigns the attest to a lane other than the reporter, though it sat out the review" '"lane":"claude-blind","kind":"attest","finding_ids":["F-001"]' "$NA"
print 'attest F-001 on the merged head' > $T/att3.md
rt assign_task "{\"run_id\":\"$GATE_ID\",\"lane\":\"claude-blind\",\"kind\":\"attest\",\"finding_ids\":[\"F-001\"],\"prompt_file\":\"$T/att3.md\",\"command\":\"true\",\"output_file\":\"$T/att3.out\"}" >/dev/null
sleep 1.1; print 'ATTEST F-001: FIXED — big.py no longer leaks' > $T/att3.out
check "the sat-out lane's attest result is recorded" '"F-001:FIXED"' "$(rt record_result "{\"run_id\":\"$GATE_ID\",\"lane\":\"claude-blind\",\"kind\":\"attest\",\"exit_code\":0}")"
check "the light gate opens" '"gate": "OPEN"' "$(rt gate_status "{\"run_id\":\"$GATE_ID\"}")"
OUT=$(rt record_wave_gate "{\"run_id\":\"$RID\"}")
check "wave 3 gate recorded OPEN, nothing reopened" '"OPEN" []' "$(print -r -- "$OUT" | jq -r '"\(.gate|tojson) \(.reopened|tojson)"')"
checknot "…and the finding is no longer carried" 'F-001' "$(rt open_wave_gate "{\"run_id\":\"$RID\"}" | jq -c .carried_findings)"

print "== a gate finding reported again after its fix reopens its done owner =="
rt ledger_add "{\"run_id\":\"$GATE_ID\",\"severity\":\"MAJOR\",\"description\":\"big.py leaks again\",\"lane\":\"claude-blind\",\"repro\":\"grep -c leak src/big.py\",\"duplicate_of\":\"F-001\"}" >/dev/null
OUT=$(rt record_wave_gate "{\"run_id\":\"$RID\"}")
check "the re-report holds the gate (the fix did not hold) and reopens its owner, so the gate has work to wait for" "[\"HELD\",[\"$FT\"]]" "$(print -r -- "$OUT" | jq -c '[.gate,.reopened]')"
check "…the owner is back in routing" 'returned' "$(jq -r --arg t $FT '.tasks[]|select(.id==$t)|.status' $R/.spec-ralph/tracker.json)"

print "== a reopen a 1.9.0 tracker recorded (cycle_fixed cleared, no later report) reopens the done owner too =="
# FT is done again, and the gate run's F-001 reads as 1.9.0 left it: an earlier fix in the history, cycle_fixed null
jq --arg t $FT '(.tasks[]|select(.id==$t)).status="done"' $R/.spec-ralph/tracker.json > $T/tr.tmp && mv $T/tr.tmp $R/.spec-ralph/tracker.json
GT=$(rt get_run "{\"run_id\":\"$GATE_ID\"}" | jq -r .tracker_file)
[[ -f $GT ]] || GT=$(print -r -- $R/.spec-ralph/*/gate/review-run/tracker.json)
jq '(.findings[]|select(.id=="F-001")) |= (.independent_reports=[] | .reopens=[{cycle:3,by:"grok (re-report)"}] | .cycle_fixed=null | .fix_log=(.fix_log + [{seq:((.fix_log|map(.seq)|max)+1),cycle:null}])) | .event_seq=(.event_seq+1)' $GT > $T/gt.tmp && mv $T/gt.tmp $GT
OUT=$(rt record_wave_gate "{\"run_id\":\"$RID\"}")
check "the legacy-shaped re-report holds the gate and reopens the owner" "[\"HELD\",[\"$FT\"]]" "$(print -r -- "$OUT" | jq -c '[.gate,.reopened]')"

print "== hand-over keeps the stricter of two checks on one command =="
# the reopened gate-finding task holds the plan's Verification command as a baseline-delta check (delta_of); T-4's
# acceptance check is the same command and must still exit 0 once T-4 is closed in favour of it
jq --arg t $FT '.verification[0].cmd="test -f src/c.py" | (.tasks[]|select(.id==$t)|.local_checks) += [{ac:"verification",cmd:"test -f src/c.py",delta_of:0}]' $R/.spec-ralph/tracker.json > $T/tr.tmp && mv $T/tr.tmp $R/.spec-ralph/tracker.json
rt resolve_task "{\"run_id\":\"$RID\",\"task_id\":\"T-4\",\"resolution\":\"superseded_by\",\"by_task\":\"$FT\",\"reason\":\"folded in\"}" >/dev/null
check "T-4's ordinary check replaces the weaker delta check on the same command: one check, exit 0 required" '[false]' "$(jq -c --arg t $FT '[.tasks[]|select(.id==$t)|.local_checks[]|select(.cmd=="test -f src/c.py")|has("delta_of")]' $R/.spec-ralph/tracker.json)"

print "== report and close carry the plan defects =="
OUT=$(rt close_impl_run "{\"run_id\":\"$RID\",\"outcome\":\"aborted\",\"reason\":\"test\"}")
check "close returns the plan defects" '"ac": "AC-1"' "$OUT"

print "== stderr must be clean =="
check "no server stderr" '0' "$(grep -vc '^$' $T/stderr.log 2>/dev/null || echo 0)"
print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
