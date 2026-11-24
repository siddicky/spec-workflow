#!/bin/zsh
# Contract test: generated operation sequences against spec-ralph build runs (impl-seq.mjs), with the state
# invariants of impl-invariants.mjs checked after every tool call and impl_status.next[0] issued at every step.
# The bulk runs in-process against the tool handlers of impl.mjs (run state, files and git in memory); a sample
# runs the same driver against a real review-tracker server process (real gate run, tracker files, git).
# Deterministic: fixed seeds. Usage: zsh test-impl-seq.sh      (lives OUTSIDE $T — the script wipes $T)
set -u
TD=${RT_TD:-${0:A:h}}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
SERVER=$TD/../server
T=$(cd /tmp && pwd -P)/rt-impl-seq   # real path: the tracker records realpaths
rm -rf $T && mkdir -p $T/srv $T/state $T/work
cp $SERVER/review-tracker.mjs $SERVER/jev.mjs $SERVER/impl.mjs $SERVER/prompts.mjs $SERVER/jev-integrity.mjs $SERVER/test-paths.mjs $SERVER/gate-model.mjs $SERVER/workspace.mjs $SERVER/ports.mjs $SERVER/experiment.mjs $SERVER/ready-time.mjs $SERVER/orchestration.mjs $SERVER/orbstack.mjs $SERVER/rex.mjs $SERVER/schema.mjs $T/srv/ && ln -s $SERVER/node_modules $T/srv/node_modules
export REVIEW_TRACKER_JEV_FAKE=1 REVIEW_TRACKER_STATE_DIR=$T/state REVIEW_TRACKER_COMPANION_ROOT=$TD/../companions SPEC_RALPH_SERVER_ROOT=$TD/..
unset SPEC_RALPH_EXECUTOR_CMD
INPROC=${SEQ_INPROC:-400}   # sequences in-process (seeds 1..)
# sequences through a real server: three short ones that between them resolve chains, close a repair with its
# original, move findings, and need a verification wave (picked from an in-process run of seeds 5001..5120)
REAL=(${=SEQ_REAL:-5081 5084 5090})

pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:1500}"; fi }
num() { print -r -- "$1" | jq -r "$2"; }

# One driver process per slice, all side by side: a sequence depends on its seed alone, so the slices (and the
# seeds that once failed, and each real-server sequence with a state dir of its own) give what one long run gave.
SEQOUT=$T/seq-out; mkdir -p $SEQOUT
CHUNK=$(( (INPROC + 3) / 4 ))
for k in 0 1 2 3; do
  from=$((1 + k * CHUNK)); count=$((INPROC - k * CHUNK)); (( count > CHUNK )) && count=$CHUNK
  (( count > 0 )) && "$NODE" $TD/impl-seq.mjs --server $T/srv --work $T/work --mode inproc --from $from --count $count > $SEQOUT/inproc-$k.txt 2>&1 &
done
"$NODE" $TD/impl-seq.mjs --server $T/srv --work $T/work --mode inproc --seeds 12684,1199 > $SEQOUT/seeds.txt 2>&1 &
for sd in $REAL; do
  mkdir -p $T/state-$sd
  REVIEW_TRACKER_STATE_DIR=$T/state-$sd "$NODE" $TD/impl-seq.mjs --server $T/srv --work $T/work --mode real --seeds $sd > $SEQOUT/real-$sd.txt 2>&1 &
done
wait
# the SUMMARY lines of one or more driver outputs, added up
sumof() { sed -n 's/^SUMMARY //p' | jq -sc '{sequences:(map(.sequences)|add),failed:(map(.failed)|add),steps:(map(.steps)|add),calls:(map(.calls)|add),refused:(map(.refused)|add),complete:(map(.complete)|add),wave_cap:(map(.wave_cap)|add),seconds:(map(.seconds)|max)}'; }

print "== $INPROC generated sequences in-process =="
OUT=$(cat $SEQOUT/inproc-*.txt)
SUM=$(print -r -- "$OUT" | sumof)
FAILS=$(print -r -- "$OUT" | grep -v '^COVER\|^SUMMARY' | head -60)
check "every sequence ran: the invariants held after every call, a refused call changed nothing, next[0] was issued at every step and never refused, and every run closed complete or wave_cap" "\"sequences\":$INPROC,\"failed\":0," "$SUM ${FAILS:+
$FAILS}"
check "most of them reach close_impl_run complete on impl_status.next alone" 'yes' "$( (( $(num "$SUM" .complete) * 10 >= INPROC * 8 )) && print yes || print "no: $(num "$SUM" .complete) of $INPROC")"
check "…and some end at the wave cap" 'yes' "$( (( $(num "$SUM" .wave_cap) > 0 )) && print yes || print no)"
# what the sequences must have exercised (COVER lines: count, then the name)
for want in \
  "resolve_task on_base" "resolve_task waived" "resolve_task superseded_by" "resolve_task landed_by" \
  "hand-over: checks moved" "hand-over: findings moved" "hand-over: dependents re-pointed or released" \
  "hand-over: a chain (the closed task held what another had handed it)" \
  "hand-over: a dependency of by_task on the closed task dropped" \
  "hand-over: the original closed with its repair" \
  "refused: a cycle through other tasks" "refused: by_task is closed" \
  "refused: by_task is closed and its work is with the task itself" \
  "refused: the original cannot stand for its repair" \
  "refused: a proposal depends on a closed task" \
  "refused: covers_findings would split or double an owner" \
  "refused: complete while a change is newer than the latest merge" \
  "refused: complete while a task is open" \
  "proposal with covers_findings accepted" "proposal with depends_on accepted" \
  "wave: routed" "wave: verification (no lanes)" "wave: merge-only retry" "route_wave: nothing ready, no wave" \
  "lane: empty diff" "lane: failing check" "lane: returned to routing" "lane: the runner failed" \
  "attest: FIXED" "attest: PARTIAL" "attest: NOT-FIXED" "reset_lane -> interrupted" "reset_lane -> returned" \
  "resolve_task of a task whose lane was interrupted" \
  "merge: clean" "merge: conflict" "merge: branch error" "merge: failing check" "merge: deferred AC check" "merge: the runner failed" \
  "gate: OPEN" "gate: HELD" "gate: OPEN (no review)" "gate: HELD (no review)" "gate: new finding task" "gate: bundle task" \
  "gate: done owner reopened" "gate: finding task closed by the gate" \
  "gate: unowned finding (on_base / waived) gets work again" "gate: finding followed to the task that took it over" \
  "closed complete" "closed wave_cap"; do
  n=$(print -r -- "$OUT" | awk -v w="$want" '$1=="COVER" { k=$0; sub(/^COVER +[0-9]+  /, "", k); if (k==w) s += $2 } END { print s + 0 }')
  check "exercised: $want (${n:-0} times)" 'yes' "$( (( ${n:-0} > 0 )) && print yes || print no)"
done
print "in-process: $(num "$SUM" '"\(.sequences) sequences, \(.steps) steps, \(.calls) tool calls (\(.refused) refused), \(.complete) complete, \(.wave_cap) wave_cap, \(.seconds) s"')"

# seeds that once failed: 12684 (a finding task reopened, then closed by the gate: its check had not run as its
# local check when complete was offered), 1199 (a task reopened after its branch failed to merge, then resolved:
# the next merge took the branch of the closed task; seen with that rule switched off)
OUT=$(cat $SEQOUT/seeds.txt)
check "the seeds that found a defect pass" '"sequences":2,"failed":0,' "$(print -r -- "$OUT" | sumof) $(print -r -- "$OUT" | grep -v '^COVER\|^SUMMARY' | head -20)"

print "== ${#REAL} generated sequences through a real server process =="
OUT=$(cat $SEQOUT/real-*.txt)
SUM=$(print -r -- "$OUT" | sumof)
FAILS=$(print -r -- "$OUT" | grep -v '^COVER\|^SUMMARY' | head -60)
check "the same driver against the real tools: invariants, next[0] and the close hold there too" "\"sequences\":${#REAL},\"failed\":0," "$SUM ${FAILS:+
$FAILS}"
check "…and runs reach complete through the real gate run" 'yes' "$( (( $(num "$SUM" .complete) > 0 )) && print yes || print no)"
print "real server: $(num "$SUM" '"\(.sequences) sequences, \(.steps) steps, \(.calls) tool calls (\(.refused) refused), \(.complete) complete, \(.wave_cap) wave_cap, \(.seconds) s"')"

print "\n$pass passed, $fail failed"; [[ $fail -eq 0 ]]
