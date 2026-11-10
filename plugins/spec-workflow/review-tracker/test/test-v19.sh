#!/bin/zsh
# v1.9 contract test: self-resolving gate rules.
#  - hard cycle cap (next_cycle refuses; close_run carries the residue)
#  - a cycle that adopted new CRITICAL/MAJOR holds for a confirmation cycle
#  - a CRITICAL fixed this cycle must be attested on the gated revision (MAJOR warns)
#  - not converging -> the next cycle switches to the propose strategy automatically
#  - adopting a must-fix needs evidence; a repro outranks votes
#  - lens coverage that moved in-session is listed on the gate
#  - convergence_check=false (spec-ralph's per-wave gate run) skips the review-only rules
# Usage: zsh test-v19.sh      (isolated: copies the server to $T; lives OUTSIDE $T)
set -u
TD=${0:A:h}
export REVIEW_TRACKER_COMPANION_ROOT=${REVIEW_TRACKER_COMPANION_ROOT:-$TD/../companions}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
SRC=${SRC:-$TD/../server/review-tracker.mjs}
T=/tmp/rt-v19
rm -rf $T && mkdir -p $T/p1 $T/p2 $T/p3
cp "$SRC" $T/server.mjs
cp "$(dirname $SRC)/jev.mjs" "$(dirname $SRC)/impl.mjs" "$(dirname $SRC)/prompts.mjs" "$(dirname $SRC)/jev-integrity.mjs" $T/
ln -s "$(dirname $SRC)/node_modules" $T/node_modules
echo '{}' > $T/runs-index.json

rt() {
  local tool=$1 args=$2
  ( printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}'
    sleep 0.15
    printf '%s\n' "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"$tool\",\"arguments\":$args}}"
    sleep 0.3 ) | "$NODE" $T/server.mjs 2>>$T/stderr.log \
    | jq -r 'select(.id==2) | if .error then "JSONRPC-ERROR: \(.error.message)" elif .result.isError then "TOOL-ERROR: \(.result.content[0].text)" else .result.content[0].text end'
}
pass=0; fail=0
check() { if [[ "$3" == *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  want: $2\n  got: ${3:0:500}"; fi }
checknot() { if [[ "$3" != *"$2"* ]]; then pass=$((pass+1)); print "PASS: $1"; else fail=$((fail+1)); print "FAIL: $1\n  must NOT contain: $2\n  got: ${3:0:500}"; fi }

RID=$(rt create_run '{"name":"v19","lanes":["claude",{"lane":"codex","role":"verify"},{"lane":"muse","role":"discover"},{"lane":"grok","role":"discover"}],"base_dir":"/tmp/rt-v19/p1","cycle_cap":3,"snapshot":"s1"}' | jq -r .run_id)
check "run created" "r-" "$RID"
L() { rt ledger_add "$(jq -nc --arg r $RID --arg s "$1" --arg d "$2" --arg l "$3" --argjson x "${4:-{\}}" '{run_id:$r,severity:$s,description:$d,lane:$l} + $x')"; }
AT() { rt attest "$(jq -nc --arg r $RID --arg l "$1" --argjson a "$2" '{run_id:$r,lane:$l,attestations:$a}')"; }
G() { rt gate_status "{\"run_id\":\"$RID\"${1:+,\"snapshot\":\"$1\"}}"; }

print "== adopting a must-fix needs evidence; a repro outranks votes =="
L CRITICAL "lock bypass" claude >/dev/null                                                   # F-001
L MAJOR "cache never filled" muse '{"repro":"curl -s localhost/edu | grep -c stale"}' >/dev/null # F-002
L MAJOR "phantom race" grok '{"repro":"pytest tests/test_race.py"}' >/dev/null                 # F-003
L MINOR "naming" claude >/dev/null                                                           # F-004
check "uncorroborated CRITICAL cannot be adopted bare" 'no evidenced corroboration' "$(rt adjudicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\"}")"
check "…adopted with what the operator checked" '"adoption_evidence": "reproduced at lock.py:40"' "$(rt adjudicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"evidence\":\"reproduced at lock.py:40\"}")"
AT claude '[{"finding_id":"F-003","stance":"REFUTE","evidence":"race guarded by the mutex at q.py:12"}]' >/dev/null
AT codex '[{"finding_id":"F-003","stance":"REFUTE","evidence":"q.py:12 serialises it"}]' >/dev/null
OUT=$(rt apply_consensus "{\"run_id\":\"$RID\"}")
check "a repro'd MAJOR is adopted without votes" '"F-002"' "$(print -r -- "$OUT" | jq -c .adopted)"
checknot "two refutations do not invalidate a repro'd finding" 'F-003' "$(print -r -- "$OUT" | jq -c .adjudicated_invalid)"
check "…it goes to whoever runs the repro" 'F-003: has a repro but' "$OUT"
check "a MINOR still adopts on agreement (unchanged)" 'uncorroborated' "$OUT"
rt adjudicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-003\",\"disposition\":\"ADJUDICATED-INVALID\",\"note\":\"ran the repro: passes\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-004\",\"disposition\":\"STALE\"}" >/dev/null

print "== fixes this cycle: attested on the gated revision; new must-fixes hold for a confirmation cycle =="
for l in claude codex muse grok; do print "p $l" > $T/p1/$l.md; rt assign_task "{\"run_id\":\"$RID\",\"lane\":\"$l\",\"prompt_file\":\"/tmp/rt-v19/p1/$l.md\"}" >/dev/null; done
mkdir -p $T/p1/review-run/c1
for l in claude codex muse; do print "found things\nVERDICT: FIX-FIRST (1 must-fix)" > $T/p1/review-run/c1/$l-a1.md; rt record_result "{\"run_id\":\"$RID\",\"lane\":\"$l\"}" >/dev/null; done
rt record_result "{\"run_id\":\"$RID\",\"lane\":\"grok\",\"dead\":true}" >/dev/null
check "grok's lens moved in-session" '"status": "dead"' "$(rt abandon_lane "{\"run_id\":\"$RID\",\"lane\":\"grok\",\"note\":\"died twice\"}")"
rt adjudicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"cycle_fixed\":1,\"force\":true,\"note\":\"fixed in s1b\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$RID\",\"finding_id\":\"F-002\",\"disposition\":\"ADOPTED\",\"cycle_fixed\":1,\"force\":true,\"note\":\"fixed in s1b\"}" >/dev/null
AT muse '[{"finding_id":"F-001","stance":"FIXED","evidence":"lock held","snapshot":"s1b"},{"finding_id":"F-002","stance":"FIXED","evidence":"filled","snapshot":"s1b"}]' >/dev/null
OUT=$(G s1c)
check "gate HELD" '"gate": "HELD"' "$OUT"
check "a CRITICAL fixed this cycle must be re-attested on the gated revision" 'F-001(FIXED on s1b, gated revision is s1c) — re-attest on the gated revision' "$OUT"
check "a MAJOR fixed this cycle only warns" 'MAJOR fixes from this cycle attested on an earlier revision: F-002(FIXED on s1b, gated revision is s1c)' "$OUT"
check "the gated revision is recorded" '"gated_snapshot": "s1c"' "$OUT"
check "new must-fixes this cycle hold for a confirmation round" 'cycle 1 adopted 2 new CRITICAL/MAJOR (F-001, F-002): their fixes have had no blind review — next_cycle for a confirmation round' "$OUT"
check "in-session lens coverage is listed" 'coverage not independent this cycle' "$OUT"
check "…naming the lane" '"grok(discover' "$(print -r -- "$OUT" | jq -c .coverage_not_independent)"
AT codex '[{"finding_id":"F-001","stance":"FIXED","evidence":"lock held on s1c"}]' >/dev/null
OUT=$(G)
checknot "re-attesting on the gated revision (the default snapshot now) clears it" 're-attest on the gated revision' "$OUT"
check "…the confirmation-cycle hold remains" 'next_cycle for a confirmation round' "$OUT"

print "== cycle 2: confirmation round; not converging switches to propose =="
OUT=$(rt next_cycle "{\"run_id\":\"$RID\",\"snapshot\":\"s2\"}")
check "cycle 2 is a normal review cycle" '"strategy": "review"' "$OUT"
check "cycle 1 counted 3 new must-fix" '"new_must_fix_findings": 3' "$OUT"
L MAJOR "new issue a" muse '{"repro":"x"}' >/dev/null   # F-005
L MAJOR "new issue b" codex '{"repro":"y"}' >/dev/null  # F-006
L CRITICAL "new issue c" claude '{"repro":"z"}' >/dev/null # F-007
rt apply_consensus "{\"run_id\":\"$RID\"}" >/dev/null
OUT=$(rt next_cycle "{\"run_id\":\"$RID\",\"snapshot\":\"s3\"}")
check "3 new vs 3 before: the next cycle runs the propose strategy" '"strategy": "propose"' "$OUT"
check "…for every open must-fix" '["F-005","F-006","F-007"]' "$(print -r -- "$OUT" | jq -c .propose_for)"
check "…the verify lane stays and one discover lane stays" '["grok"]' "$(print -r -- "$OUT" | jq -c .sat_out)"
check "…the claude lane (verify by default in adversary mode) is kept" 'unassigned' "$(rt status "{\"run_id\":\"$RID\"}" | jq -r '.lanes.claude.status')"
check "sat-out lanes are not reported as lost coverage" '[]' "$(G | jq -c .coverage_not_independent)"
check "this is the last cycle" 'last allowed by cap 3' "$OUT"

print "== the cap is hard: no cycle 4; close_run carries the residue =="
check "next_cycle refuses past the cap" 'cycle 3 is the last allowed by cycle_cap 3' "$(rt next_cycle "{\"run_id\":\"$RID\"}")"
check "…even with force" 'last allowed by cycle_cap 3' "$(rt next_cycle "{\"run_id\":\"$RID\",\"force\":true}")"
check "the gate says how it ends" 'close_run with the unresolved findings as residue' "$(G)"
OUT=$(rt close_run "{\"run_id\":\"$RID\",\"reason\":\"cap reached; residue F-005 F-006 F-007\"}")
check "closed HELD with the residue recorded" '"gate": "HELD"' "$OUT"
check "…unresolved must-fix kept on the record" 'F-007' "$(print -r -- "$OUT" | jq -c .gate_at_close.unresolved_must_fix)"

print "== convergence_check=false (spec-ralph's per-wave gate run) =="
WID=$(rt create_run '{"name":"waves","mode":"combo","lanes":[{"lane":"codex","role":"verify"},{"lane":"grok","role":"attack"}],"base_dir":"/tmp/rt-v19/p2","cycle_cap":4,"snapshot":"w1","convergence_check":false}' | jq -r .run_id)
rt ledger_add "{\"run_id\":\"$WID\",\"severity\":\"MAJOR\",\"description\":\"d\",\"lane\":\"codex\",\"repro\":\"r\"}" >/dev/null
rt apply_consensus "{\"run_id\":\"$WID\"}" >/dev/null
checknot "no confirmation-cycle hold" 'no blind review' "$(rt gate_status "{\"run_id\":\"$WID\"}")"
rt next_cycle "{\"run_id\":\"$WID\",\"snapshot\":\"w2\"}" >/dev/null
rt ledger_add "{\"run_id\":\"$WID\",\"severity\":\"MAJOR\",\"description\":\"e\",\"lane\":\"codex\"}" >/dev/null
check "no propose switch" '"strategy": "review"' "$(rt next_cycle "{\"run_id\":\"$WID\",\"snapshot\":\"w3\"}")"
MID=$(rt create_run '{"name":"spec-ralph-gate-i-old","mode":"combo","lanes":[{"lane":"codex","role":"verify"},{"lane":"grok","role":"attack"}],"base_dir":"/tmp/rt-v19/p3"}' | jq -r .run_id)
jq 'del(.convergence_check)' $T/p3/review-run/tracker.json > $T/p3/t.json && mv $T/p3/t.json $T/p3/review-run/tracker.json
check "a pre-1.9 spec-ralph gate run migrates to convergence_check=false" 'false' "$(rt get_run "{\"run_id\":\"$MID\"}" | jq -r .convergence_check)"

print "== a lane that fails twice in a cycle fails over to its backup =="
FID=$(rt create_run '{"name":"failover","mode":"combo","lanes":[{"lane":"codex","role":"verify"},{"lane":"grok","role":"attack","backup":{"lane":"codex-attack","effort":"high"}}],"base_dir":"/tmp/rt-v19/p4"}' | jq -r .run_id)
check "a backup that is already a lane is refused" 'already a lane' "$(rt create_run '{"name":"x","lanes":[{"lane":"codex","role":"verify","backup":"muse"},"muse"],"base_dir":"/tmp/rt-v19/p5"}')"
mkdir -p $T/p4; print "attack" > $T/p4/g.md
rt assign_task "{\"run_id\":\"$FID\",\"lane\":\"grok\",\"prompt_file\":\"/tmp/rt-v19/p4/g.md\"}" >/dev/null
OUT=$(rt record_result "{\"run_id\":\"$FID\",\"lane\":\"grok\",\"dead\":true}")
check "first death: re-assign, and the note names the backup" 'hands the lens to codex-attack automatically' "$OUT"
checknot "…no failover yet" '"failover"' "$OUT"
rt assign_task "{\"run_id\":\"$FID\",\"lane\":\"grok\",\"prompt_file\":\"/tmp/rt-v19/p4/g.md\"}" >/dev/null
OUT=$(rt record_result "{\"run_id\":\"$FID\",\"lane\":\"grok\",\"exit_code\":1}")
check "second death: failed over to the backup" '"to": "codex-attack"' "$OUT"
check "…same role" '"role": "attack"' "$OUT"
check "…with its prompt skeleton" 'prompt_skeleton' "$OUT"
check "the backup lane exists with the same lens and its tuning" '{"role":"attack","effort":"high","backup_for":"grok"}' "$(rt get_run "{\"run_id\":\"$FID\"}" | jq -c '.lanes["codex-attack"] | {role,effort,backup_for}')"
check "the primary is retired" 'failed over to codex-attack, which holds this lens now' "$(rt assign_task "{\"run_id\":\"$FID\",\"lane\":\"grok\",\"prompt_file\":\"/tmp/rt-v19/p4/g.md\"}")"
check "failover is not lost coverage" '[]' "$(rt gate_status "{\"run_id\":\"$FID\"}" | jq -c .coverage_not_independent)"
check "the backup is pending on the gate" 'codex-attack' "$(rt gate_status "{\"run_id\":\"$FID\"}" | jq -c .reasons)"
print "attack (backup)" > $T/p4/ca.md
CA=$(rt assign_task "{\"run_id\":\"$FID\",\"lane\":\"codex-attack\",\"prompt_file\":\"/tmp/rt-v19/p4/ca.md\"}")
check "the companion command carries the idle heartbeat for codex" "--idle-timeout-sec 900" "$CA"
check "…grok gets none (silent reasoning)" 'false' "$(rt get_run "{\"run_id\":\"$FID\"}" | jq -r '.lanes.grok.results[0].task.command | contains("idle-timeout")')"
rt record_result "{\"run_id\":\"$FID\",\"lane\":\"codex-attack\",\"dead\":true}" >/dev/null
rt record_result "{\"run_id\":\"$FID\",\"lane\":\"codex\",\"dead\":true}" >/dev/null 2>&1
rt next_cycle "{\"run_id\":\"$FID\",\"force\":true}" >/dev/null
check "the retired primary sits out the next cycle" 'retired: codex-attack holds this lens' "$(rt get_run "{\"run_id\":\"$FID\"}" | jq -r '.lanes.grok.results[-1].verdict_source')"

print "== next_action drives a run end to end (no prose to interpret) =="
NID=$(rt create_run '{"name":"driven","lanes":[{"lane":"claude","role":"verify"},{"lane":"muse","role":"discover"}],"base_dir":"/tmp/rt-v19/p6","cycle_cap":2,"snapshot":"n1"}' | jq -r .run_id)
NA() { rt next_action "{\"run_id\":\"$NID\"}"; }
OUT=$(NA)
check "cycle 1: review phase" '"phase": "review"' "$OUT"
check "…assign both lanes now" '["claude","muse"]' "$(print -r -- "$OUT" | jq -c '[.now[]|select(.tool=="assign_task")|.args.lane]')"
mkdir -p $T/p6/review-run/c1
for l in claude muse; do print "p $l" > $T/p6/$l.md; rt assign_task "{\"run_id\":\"$NID\",\"lane\":\"$l\",\"prompt_file\":\"/tmp/rt-v19/p6/$l.md\"}" >/dev/null; done
check "in flight: wait, then record_result" '[{"tool":"record_result","args":{"run_id":"'$NID'","lane":"claude"}},{"tool":"record_result","args":{"run_id":"'$NID'","lane":"muse"}}]' "$(NA | jq -c '[.waiting[].then]')"
for l in claude muse; do print "x\nVERDICT: FIX-FIRST (1 must-fix)" > $T/p6/review-run/c1/$l-a1.md; rt record_result "{\"run_id\":\"$NID\",\"lane\":\"$l\"}" >/dev/null; done
rt ledger_add "{\"run_id\":\"$NID\",\"severity\":\"MAJOR\",\"description\":\"gap\",\"lane\":\"muse\"}" >/dev/null
OUT=$(NA)
check "an uncorroborated MAJOR: cross-examine it with another lane" '{"tool":"assign_task","args":{"run_id":"'$NID'","lane":"claude","kind":"attest","finding_ids":["F-001"]}' "$(print -r -- "$OUT" | jq -c '.now[0]')"
rt attest "{\"run_id\":\"$NID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"CONFIRM\",\"evidence\":\"plan:12 has no rollback\"}]}" >/dev/null
check "an evidenced CONFIRM: apply_consensus" '"tool": "apply_consensus"' "$(NA)"
rt apply_consensus "{\"run_id\":\"$NID\"}" >/dev/null
OUT=$(NA)
check "adopted: fix it, then record the fix" '"phase": "fix"' "$OUT"
check "…the record call is spelled out" '"cycle_fixed": 1' "$OUT"
rt adjudicate "{\"run_id\":\"$NID\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":1,\"note\":\"fix landed\"}" >/dev/null
check "fixed: a FIXED attestation is next" '"kind":"attest","finding_ids":["F-001"]' "$(NA | jq -c '.now[0].args')"
rt attest "{\"run_id\":\"$NID\",\"lane\":\"claude\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"rollback added\"}],\"force\":true}" >/dev/null
OUT=$(NA)
check "gate HELD by the new must-fix: next_cycle (a confirmation round)" '"tool": "next_cycle"' "$OUT"
rt next_cycle "{\"run_id\":\"$NID\",\"snapshot\":\"n2\"}" >/dev/null
mkdir -p $T/p6/review-run/c2
for l in claude muse; do print "p2 $l" > $T/p6/$l-2.md; rt assign_task "{\"run_id\":\"$NID\",\"lane\":\"$l\",\"prompt_file\":\"/tmp/rt-v19/p6/$l-2.md\"}" >/dev/null; print "clean\nVERDICT: SHIP" > $T/p6/review-run/c2/$l-a1.md; rt record_result "{\"run_id\":\"$NID\",\"lane\":\"$l\"}" >/dev/null; done
OUT=$(NA)
check "a clean confirmation round: gate OPEN, close" '"tool": "close_run"' "$OUT"
check "…with the gate shown" '"gate": "OPEN"' "$OUT"
NID2=$(rt create_run '{"name":"capped","lanes":[{"lane":"claude","role":"verify"}],"base_dir":"/tmp/rt-v19/p7","cycle_cap":1}' | jq -r .run_id)
mkdir -p $T/p7/review-run/c1; print p > $T/p7/c.md
rt assign_task "{\"run_id\":\"$NID2\",\"lane\":\"claude\",\"prompt_file\":\"/tmp/rt-v19/p7/c.md\"}" >/dev/null; print "x\nVERDICT: FIX-FIRST (1 must-fix)" > $T/p7/review-run/c1/claude-a1.md; rt record_result "{\"run_id\":\"$NID2\",\"lane\":\"claude\"}" >/dev/null
rt ledger_add "{\"run_id\":\"$NID2\",\"severity\":\"CRITICAL\",\"description\":\"c\",\"lane\":\"claude\",\"repro\":\"r\"}" >/dev/null
rt apply_consensus "{\"run_id\":\"$NID2\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$NID2\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":1,\"note\":\"fixed\"}" >/dev/null
rt add_lane "{\"run_id\":\"$NID2\",\"lane\":\"codex\",\"role\":\"verify\"}" >/dev/null
rt abandon_lane "{\"run_id\":\"$NID2\",\"lane\":\"codex\"}" >/dev/null
rt attest "{\"run_id\":\"$NID2\",\"lane\":\"codex\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"ok\"}]}" >/dev/null
OUT=$(rt next_action "{\"run_id\":\"$NID2\"}")
check "at the cap and still HELD: close_run with the residue" 'cycle cap 1 reached, gate HELD; residue: F-001' "$OUT"

print "== next_action: advisory runs attack again while a cycle adopts must-fixes =="
AVID=$(rt create_run '{"name":"adv","mode":"advisory","lanes":[{"lane":"grok","role":"attack"}],"base_dir":"/tmp/rt-v19/p8","cycle_cap":2}' | jq -r .run_id)
mkdir -p $T/p8/review-run/c1; print p > $T/p8/g.md
rt assign_task "{\"run_id\":\"$AVID\",\"lane\":\"grok\",\"prompt_file\":\"/tmp/rt-v19/p8/g.md\"}" >/dev/null; print "attacks" > $T/p8/review-run/c1/grok-a1.md; rt record_result "{\"run_id\":\"$AVID\",\"lane\":\"grok\"}" >/dev/null
rt ledger_add "{\"run_id\":\"$AVID\",\"severity\":\"MAJOR\",\"description\":\"a\",\"lane\":\"grok\"}" >/dev/null
rt adjudicate "{\"run_id\":\"$AVID\",\"finding_id\":\"F-001\",\"disposition\":\"ADOPTED\",\"cycle_fixed\":1,\"evidence\":\"plan:3\"}" >/dev/null
check "advisory: a cycle that adopted a must-fix gets another attack round" '"tool": "next_cycle"' "$(rt next_action "{\"run_id\":\"$AVID\"}")"
checknot "…no FIXED attestation asked for (no gate)" '"kind": "attest"' "$(rt next_action "{\"run_id\":\"$AVID\"}")"

print "== next_action never loops: a contested finding goes to cross-examination, then adjudication =="
CID=$(rt create_run '{"name":"contested","lanes":[{"lane":"claude","role":"verify"},{"lane":"muse","role":"discover"},{"lane":"codex","role":"discover"}],"base_dir":"/tmp/rt-v19/p9"}' | jq -r .run_id)
for l in claude muse codex; do rt abandon_lane "{\"run_id\":\"$CID\",\"lane\":\"$l\"}" >/dev/null; done
rt ledger_add "{\"run_id\":\"$CID\",\"severity\":\"MAJOR\",\"description\":\"x\",\"lane\":\"claude\"}" >/dev/null
rt ledger_add "{\"run_id\":\"$CID\",\"severity\":\"MAJOR\",\"description\":\"x again\",\"lane\":\"muse\",\"duplicate_of\":\"F-001\"}" >/dev/null
rt attest "{\"run_id\":\"$CID\",\"lane\":\"codex\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"REFUTE\",\"evidence\":\"guarded at q.py:9\"}]}" >/dev/null
O1=$(rt next_action "{\"run_id\":\"$CID\"}" | jq -c '[.now[].tool]'); O2=$(rt next_action "{\"run_id\":\"$CID\"}" | jq -c '[.now[].tool]')
checknot "contested (re-discovered and refuted): not sent to apply_consensus" 'apply_consensus' "$O1"
check "…stable across calls" "$O1" "$O2"
check "…cross-examined by the lane that has not weighed in" '"lane":"muse","kind":"attest"' "$(rt next_action "{\"run_id\":\"$CID\"}" | jq -c '.now[0].args')"
rt attest "{\"run_id\":\"$CID\",\"lane\":\"muse\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"CONFIRM\",\"evidence\":\"still reachable via r.py:4\"}]}" >/dev/null
check "every lane has weighed in: adjudicate" '"tool":"adjudicate"' "$(rt next_action "{\"run_id\":\"$CID\"}" | jq -c '.now[0]')"

print "== next_action in a propose cycle: fixes first, then the narrow review =="
PID=$(rt create_run '{"name":"prop","lanes":[{"lane":"claude","role":"verify"},{"lane":"muse","role":"discover"},{"lane":"grok","role":"discover"}],"base_dir":"/tmp/rt-v19/p10","cycle_cap":4}' | jq -r .run_id)
rt ledger_add "{\"run_id\":\"$PID\",\"severity\":\"MAJOR\",\"description\":\"a\",\"lane\":\"muse\",\"repro\":\"r1\"}" >/dev/null; rt apply_consensus "{\"run_id\":\"$PID\"}" >/dev/null
rt next_cycle "{\"run_id\":\"$PID\"}" >/dev/null
rt ledger_add "{\"run_id\":\"$PID\",\"severity\":\"MAJOR\",\"description\":\"b\",\"lane\":\"grok\",\"repro\":\"r2\"}" >/dev/null; rt apply_consensus "{\"run_id\":\"$PID\"}" >/dev/null
check "cycle 3 runs the propose strategy" '"strategy": "propose"' "$(rt next_cycle "{\"run_id\":\"$PID\"}")"
OUT=$(rt next_action "{\"run_id\":\"$PID\"}")
check "propose phase" '"phase": "propose"' "$OUT"
check "…a proposal per open must-fix" '["F-001","F-002"]' "$(print -r -- "$OUT" | jq -c '[.now[]|select(.args.kind=="propose")|.args.finding_ids[]]')"
checknot "…no review lane is assigned before the fixes exist" '"kind":null' "$(print -r -- "$OUT" | jq -c '[.now[]|{kind:.args.kind}]')"
mkdir -p $T/p10; print "propose" > $T/p10/pp.md
for f in F-001 F-002; do
  PT=$(rt assign_task "{\"run_id\":\"$PID\",\"lane\":\"claude\",\"prompt_file\":\"/tmp/rt-v19/p10/pp.md\",\"kind\":\"propose\",\"finding_ids\":[\"$f\"]}")
  print "patch for $f" > $(print -r -- "$PT" | jq -r .output_file)
  rt record_result "{\"run_id\":\"$PID\",\"lane\":\"claude\",\"kind\":\"propose\",\"task_id\":\"$(print -r -- "$PT" | jq -r .task_id)\"}" >/dev/null
done
check "proposals in: apply them, then record the fix" '"cycle_fixed":3' "$(rt next_action "{\"run_id\":\"$PID\"}" | jq -c '.now[0].then.args')"
for f in F-001 F-002; do rt adjudicate "{\"run_id\":\"$PID\",\"finding_id\":\"$f\",\"disposition\":\"ADOPTED\",\"force\":true,\"cycle_fixed\":3,\"note\":\"proposal applied\"}" >/dev/null; done
OUT=$(rt next_action "{\"run_id\":\"$PID\"}")
check "applied: a lane other than the proposer attests" '{"lane":"muse","kind":"attest"' "$(print -r -- "$OUT" | jq -c '.now[0].args | {lane,kind}')"
rt attest "{\"run_id\":\"$PID\",\"lane\":\"muse\",\"attestations\":[{\"finding_id\":\"F-001\",\"stance\":\"FIXED\",\"evidence\":\"ok\"},{\"finding_id\":\"F-002\",\"stance\":\"FIXED\",\"evidence\":\"ok\"}]}" >/dev/null
OUT=$(rt next_action "{\"run_id\":\"$PID\"}")
check "fixes attested: now the narrow review (verify + one discover)" '["claude","muse"]' "$(print -r -- "$OUT" | jq -c '[.now[]|select(.tool=="assign_task")|.args.lane]')"

print "== min_server_version: refuse an outdated server; review runs store server_version =="
VER=$(sed -n 's/^const SERVER_VERSION = "\(.*\)";/\1/p' "$SRC")
check "create_run refuses an older server" "is $VER, older than min_server_version 99.0.0" "$(rt create_run '{"name":"v","lanes":["claude"],"base_dir":"/tmp/rt-v19/p20","min_server_version":"99.0.0"}')"
check "…and says a new session picks up the reinstalled plugin" 'start a new Claude Code session' "$(rt create_run '{"name":"v","lanes":["claude"],"base_dir":"/tmp/rt-v19/p20","min_server_version":"99.0.0"}')"
check "…creating nothing" 'false' "$( [[ -e $T/p20/review-run/tracker.json ]] && print true || print false)"
check "a malformed version is refused" 'min_server_version must be a version string' "$(rt create_run '{"name":"v","lanes":["claude"],"base_dir":"/tmp/rt-v19/p20","min_server_version":"latest"}')"
check "create_impl_run refuses an older server before reading anything" "older than min_server_version 99.1" "$(rt create_impl_run '{"plan_path":"/nonexistent/p.plan.md","repo":"/nonexistent","path_env":"/usr/bin","min_server_version":"99.1"}')"
OUT=$(rt create_run '{"name":"v","lanes":["claude"],"base_dir":"/tmp/rt-v19/p20","min_server_version":"1.0.0"}')
VID=$(print -r -- "$OUT" | jq -r .run_id)
check "an older minimum passes" 'r-' "$VID"
check "the run stores the server version it was created under" "$VER" "$(rt get_run "{\"run_id\":\"$VID\"}" | jq -r .server_version)"

print "== stderr must be clean =="
check "no server stderr" '0' "$(grep -vc '^$' $T/stderr.log 2>/dev/null || echo 0)"
print "\n$pass passed, $fail failed"
[[ $fail -eq 0 ]]
